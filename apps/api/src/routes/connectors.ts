import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { and, eq } from 'drizzle-orm';
import { getConnector, listConnectors, getConnectorConfig, invalidateConnectorConfigCache } from '../lib/connectors/registry.js';
import { requireAuth, requirePermission } from '../lib/rbac.js';
import { db } from '../db/index.js';
import { auditLogs, connectorConfigs } from '../db/schema.js';

const executeSchema = z.object({
  taskId: z.string().min(1),
  inputAssetIds: z.array(z.string()).default([]),
  idempotencyKey: z.string().min(1),
  payload: z.record(z.string(), z.unknown()).optional(),
  connectorConfig: z.record(z.string(), z.unknown()).optional(),
});

const configSchema = z.object({
  base_url: z.string().url().optional(),
  api_key: z.string().max(500).optional(),
  model: z.string().max(120).optional(),
});

/** 秘钥脱敏：只暴露「已设置/未设置」，绝不回传明文。 */
function maskConfig(cfg: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...cfg };
  if (typeof out.api_key === 'string' && out.api_key) out.api_key = '已设置';
  return out;
}

async function configFor(id: string) {
  const cfg = await getConnectorConfig(id);
  return { config: maskConfig(cfg), configured: Object.keys(cfg).length > 0 };
}

/** 幂等的连接器路由：同一 idempotencyKey 只实际执行一次，重复请求返回已跑过的历史。 */
export const connectorRoutes = new Hono()
  .get('/', requireAuth, async (c) => {
    const withHealth = await Promise.all(
      listConnectors().map(async (conn) => ({
        id: conn.id, name: conn.name, implementation: conn.implementation, capabilities: conn.capabilities,
        health: await conn.healthCheck(), ...(await configFor(conn.id)),
      })),
    );
    return c.json(withHealth);
  })
  .get('/:id', requireAuth, async (c) => {
    const conn = getConnector(c.req.param('id'));
    if (!conn) return c.json({ error: '连接器不存在' }, 404);
    return c.json({
      id: conn.id, name: conn.name, implementation: conn.implementation, capabilities: conn.capabilities,
      health: await conn.healthCheck(), ...(await configFor(conn.id)),
    });
  })
  // ---- 管理端配置入口：仅 owner（manage）可保存；空字符串表示清除该配置项 ----
  .post('/:id/config', requirePermission('manage'), zValidator('json', configSchema), async (c) => {
    const connId = c.req.param('id');
    if (!getConnector(connId)) return c.json({ error: '连接器不存在' }, 404);
    const body = c.req.valid('json');
    const rows = await db.select().from(connectorConfigs).where(eq(connectorConfigs.id, connId)).limit(1);
    const merged: Record<string, unknown> = { ...((rows[0]?.config_json as Record<string, unknown>) ?? {}) };
    for (const [key, value] of Object.entries(body)) {
      if (typeof value === 'string' && value.trim() === '') delete merged[key];
      else merged[key] = value.trim();
    }
    await db.insert(connectorConfigs).values({ id: connId, config_json: merged, updated_at: new Date() })
      .onConflictDoUpdate({ target: connectorConfigs.id, set: { config_json: merged, updated_at: new Date() } });
    invalidateConnectorConfigCache(connId);
    await db.insert(auditLogs).values({
      action: 'CONNECTOR_CONFIG', entity: 'connector', entity_id: connId,
      detail: `更新连接器配置（${Object.keys(body).join('/')}）`,
    });
    return c.json({ id: connId, config: maskConfig(merged), configured: Object.keys(merged).length > 0 });
  })
  .post('/:id/execute', requireAuth, requirePermission('create'), zValidator('json', executeSchema), async (c) => {
    const conn = getConnector(c.req.param('id'));
    if (!conn) return c.json({ error: '连接器不存在' }, 404);
    const body = c.req.valid('json');
    const entityId = `${conn.id}:${body.idempotencyKey}`;

    const existing = await db.select({ detail: auditLogs.detail }).from(auditLogs)
      .where(and(eq(auditLogs.entity, 'connector'), eq(auditLogs.entity_id, entityId)));
    if (existing.length) {
      return c.json({ deduplicated: true, message: '该幂等键已执行过，返回历史结果', detail: existing[0].detail });
    }

    const result = await conn.execute({
      taskId: body.taskId,
      inputAssetIds: body.inputAssetIds,
      idempotencyKey: body.idempotencyKey,
      payload: body.payload,
      connectorConfig: body.connectorConfig,
    });
    await db.insert(auditLogs).values({
      action: 'CONNECTOR_RUN', entity: 'connector', entity_id: entityId,
      detail: `[${conn.name}] ${result.status}：${result.message}`,
    });
    return c.json(result);
  });
