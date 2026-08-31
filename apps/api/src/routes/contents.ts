import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { and, eq, desc, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { contentItems, auditLogs, brands, assets } from '../db/schema.js';
import { ContentCreateSchema, ContentUpdateSchema, GenerateRequestSchema } from '@brandpilot/contracts';
import { generateQueue } from '../queue/index.js';
import { invalidateWorkbenchCache } from './workflow.js';
import { requirePermission } from '../lib/rbac.js';

export const contentRoutes = new Hono()
  .get('/', async (c) => {
    const brandId = c.req.query('brand_id');
    const status = c.req.query('status');
    const limit = Math.min(Math.max(Number(c.req.query('limit') || 200), 1), 1000);
    // 条件下推到 SQL：此前先 select 全表再在 JS 里 filter
    const filters = [];
    if (brandId) filters.push(eq(contentItems.brand_id, brandId));
    if (status) filters.push(eq(contentItems.status, status));
    const result = await db.select().from(contentItems)
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(contentItems.created_at))
      .limit(limit);
    return c.json(result);
  })
  .get('/:id', async (c) => {
    const result = await db.select().from(contentItems).where(eq(contentItems.id, c.req.param('id'))).limit(1);
    if (!result.length) return c.json({ error: '未找到内容' }, 404);
    return c.json(result[0]);
  })
  .post('/', requirePermission('create'), zValidator('json', ContentCreateSchema), async (c) => {
    const data = c.req.valid('json');
    const result = await db.insert(contentItems).values(data).returning();
    await db.insert(auditLogs).values({ action: 'CREATE', entity: 'content', entity_id: result[0].id, detail: `创建内容: ${data.title}` });
    invalidateWorkbenchCache();
    return c.json(result[0], 201);
  })
  .patch('/:id', requirePermission('create'), zValidator('json', ContentUpdateSchema), async (c) => {
    const data = c.req.valid('json');
    // status 只能经工作流接口变更：此前一条 PATCH 就能把 draft 直接改成 published，绕过合成/审核/发布记录
    if (data.status !== undefined) {
      return c.json({ error: '状态不可通过此接口修改，请使用工作流接口（合成/审核/确认/退回草稿）' }, 400);
    }
    const result = await db.update(contentItems).set({ ...data, updated_at: new Date() }).where(eq(contentItems.id, c.req.param('id'))).returning();
    if (!result.length) return c.json({ error: '未找到内容' }, 404);
    invalidateWorkbenchCache();
    return c.json(result[0]);
  })
  .delete('/:id', requirePermission('manage'), async (c) => {
    const id = c.req.param('id');
    const result = await db.delete(contentItems).where(eq(contentItems.id, id)).returning({ id: contentItems.id, title: contentItems.title });
    if (!result.length) return c.json({ error: '未找到内容' }, 404);
    await db.insert(auditLogs).values({ action: 'DELETE', entity: 'content', entity_id: id, detail: `删除内容: ${result[0].title}` });
    invalidateWorkbenchCache();
    return c.json({ ok: true });
  })
  .post('/generate', requirePermission('create'), zValidator('json', GenerateRequestSchema), async (c) => {
    const data = c.req.valid('json');
    if (data.asset_ids.length) {
      const selectedAssets = await db.select({ id: assets.id }).from(assets)
        .where(and(inArray(assets.id, data.asset_ids), eq(assets.brand_id, data.brand_id), eq(assets.is_trashed, false)));
      if (selectedAssets.length !== data.asset_ids.length) return c.json({ error: '存在不可用的参考素材' }, 400);
    }
    const [content] = await db.insert(contentItems).values({
      brand_id: data.brand_id, title: `生成中: ${data.topic}`, platforms: data.platforms,
      asset_ids: data.asset_ids, status: 'draft',
    }).returning();
    const brand = await db.select().from(brands).where(eq(brands.id, data.brand_id)).limit(1);
    const brandName = brand.length ? brand[0].name : '未知品牌';
    // 自定义 jobId：进度查询与重试都能按 id 直接命中，避免全队列扫描
    { const _old = await generateQueue.getJob(`gen:${content.id}`); if (_old) await _old.remove().catch(() => {}); }
    // 生成时取第一个平台作为 LLM 的上下文，但内容标记所有平台
    await generateQueue.add('generate', {
      contentId: content.id, brandId: data.brand_id, brandName,
      topic: data.topic, platform: data.platforms[0], assetIds: data.asset_ids,
      includeImage: data.include_image, includeScript: data.include_script,
    }, { jobId: `gen:${content.id}` });
    invalidateWorkbenchCache();
    return c.json({ id: content.id, status: 'queued', platforms: data.platforms }, 202);
  });
