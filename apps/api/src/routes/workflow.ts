import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { and, eq, desc, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  contentItems, generationTasks, contentAudits, assets, brands, auditLogs, publishJobs,
} from '../db/schema.js';
import { generateQueue, publishQueue, removeQueuedPublishJob } from '../queue/index.js';
import { runAudit } from '../services/auditEngine.js';
import { requireAuth, requirePermission } from '../lib/rbac.js';

function nonEmptyIds(arr: unknown): boolean { return Array.isArray(arr) && arr.length > 0; }

const BatchIdsSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(50) });

// ---- 读取侧性能卸载：/workbench 是读多写少，用短 TTL 缓存避免每次请求都跑 6 个查询 ----
// 按品牌分键缓存，保证多品牌数据隔离。
const workbenchCache = new Map<string, { data: unknown; at: number }>();
const WB_TTL_MS = 3000;

/** 写操作后主动失效，避免 3s TTL 内读到旧数据。发布/素材/内容路由也会调用。 */
export function invalidateWorkbenchCache() {
  workbenchCache.clear();
}

async function loadContent(id: string) {
  const found = await db.select().from(contentItems).where(eq(contentItems.id, id)).limit(1);
  return found[0] ?? null;
}

/** 取该内容最近一次审核结果。确认与前端展示共用同一口径，避免「审核记录被截断」导致的假阴性。 */
async function latestAudit(contentId: string) {
  const rows = await db.select({ id: contentAudits.id, status: contentAudits.status, summary: contentAudits.summary })
    .from(contentAudits)
    .where(eq(contentAudits.content_id, contentId))
    .orderBy(desc(contentAudits.created_at))
    .limit(1);
  return rows[0] ?? null;
}

type OpResult<T = Record<string, unknown>> = { ok: true; id: string; data: T } | { ok: false; id: string; error: string };

/** 合成内容包。放开「review 且无内容包」补合成，解锁历史数据直接以 review 入库造成的死锁。 */
async function doSynthesize(id: string): Promise<OpResult<{ version: number }>> {
  const content = await loadContent(id);
  if (!content) return { ok: false, id, error: '内容不存在' };
  const problems: string[] = [];
  const canSynthesize = content.status === 'draft' || (content.status === 'review' && !content.content_pack);
  if (!canSynthesize) problems.push('仅草稿、或缺内容包的待审核内容可合成内容包');
  if (!content.title || !content.body) problems.push('缺少创作正文');
  const hasCopyTask = await countTask(id, 'copy', 'completed');
  if (!hasCopyTask && !content.body) problems.push('尚无完成的 AI 创作产物');
  if (problems.length) return { ok: false, id, error: '无法合成：' + problems.join('、') };

  const nextVersion = (content.version || 0) + 1;
  const pack = {
    version: nextVersion,
    title: content.title, body: content.body, script: content.script || '',
    platforms: content.platforms || [], figureAssetIds: content.asset_ids || [],
    synthesizedAt: new Date().toISOString(),
    sourceGenerationId: content.generation_id,
  };
  await db.update(contentItems).set({
    content_pack: pack, version: nextVersion, status: 'review',
    synthesized_at: new Date(), updated_at: new Date(),
  }).where(eq(contentItems.id, id));
  await db.insert(auditLogs).values({
    action: 'SYNTHESIZE', entity: 'content', entity_id: id,
    detail: `合成内容包 v${nextVersion}（${(pack.platforms as string[]).join('/') || '未选渠道'}）`,
  });
  return { ok: true, id, data: { version: nextVersion } };
}

async function doAudit(id: string, types: string[], strictMode: boolean): Promise<OpResult<Record<string, unknown>>> {
  const content = await loadContent(id);
  if (!content) return { ok: false, id, error: '内容不存在' };
  if (!['review', 'draft', 'approved'].includes(content.status)) return { ok: false, id, error: '仅已合成待审核的内容可运行审核' };

  const brand = content.brand_id
    ? await db.select({ name: brands.name }).from(brands).where(eq(brands.id, content.brand_id)).limit(1)
    : [];
  let assetFileKeys: string[] = [];
  const assetIds = (content.asset_ids as string[]) || [];
  if (assetIds.length) {
    const rows = await db.select({ file_key: assets.file_key })
      .from(assets)
      .where(and(eq(assets.is_trashed, false), inArray(assets.id, assetIds)));
    assetFileKeys = rows.map((r) => r.file_key).filter(Boolean);
  }
  const result = await runAudit({
    title: content.title, body: content.body, script: content.script || '',
    assetFileKeys, auditTypes: types, strictMode, brandName: brand[0]?.name ?? null,
  });
  const [audit] = await db.insert(contentAudits).values({
    content_id: id, audit_type: types.join('+'), status: result.status,
    strict_mode: strictMode, summary: result.summary, rules: result.rules, detail: result.detail,
  }).returning();
  await db.insert(auditLogs).values({
    action: 'AUDIT', entity: 'content', entity_id: id,
    detail: `审核(${types.join('/')}) → ${result.status}：${result.summary}`,
  });
  return { ok: true, id, data: { auditId: audit.id, passed: result.status === 'passed', status: result.status, summary: result.summary } };
}

async function doConfirm(id: string): Promise<OpResult<{ status: string }>> {
  const content = await loadContent(id);
  if (!content) return { ok: false, id, error: '内容不存在' };
  const problems: string[] = [];
  if (!nonEmptyIds(content.asset_ids)) problems.push('缺少创作素材');
  if (!content.title || !content.body || !content.content_pack) problems.push('未完成自动合成（无内容包）');
  if (content.status !== 'review') problems.push('未处于待确认状态');
  const latest = await latestAudit(id);
  if (!latest) problems.push('尚未运行审核');
  else if (latest.status !== 'passed') problems.push(`最近一次审核未通过（${latest.status}）`);
  if (problems.length) return { ok: false, id, error: '锁定失败：' + problems.join('、') };

  await db.update(contentItems).set({
    status: 'approved', confirmed_at: new Date(), updated_at: new Date(), error: '',
  }).where(eq(contentItems.id, id));
  await db.insert(auditLogs).values({ action: 'CONFIRM', entity: 'content', entity_id: id, detail: `最终确认并锁定内容 v${content.version || 0}` });
  return { ok: true, id, data: { status: 'approved' } };
}

async function doReturnToDraft(id: string): Promise<OpResult<{ cancelled_jobs: number }>> {
  const content = await loadContent(id);
  if (!content) return { ok: false, id, error: '内容不存在' };
  const allowed = ['review', 'approved', 'scheduled', 'publishing', 'failed'];
  if (!allowed.includes(content.status)) {
    return { ok: false, id, error: `当前状态（${content.status}）不可退回草稿，仅审核/已批准/已排期/发布中/失败可退回` };
  }
  const openJobs = await db.select({ id: publishJobs.id }).from(publishJobs)
    .where(and(eq(publishJobs.content_id, id), inArray(publishJobs.status, ['pending', 'scheduled', 'drafting', 'publishing', 'draft_saved'])));
  for (const job of openJobs) {
    await removeQueuedPublishJob(job.id);
    await db.update(publishJobs).set({ status: 'cancelled', error: '内容已退回草稿，任务自动取消', updated_at: new Date() }).where(eq(publishJobs.id, job.id));
  }
  await db.update(contentItems).set({ status: 'draft', error: '', updated_at: new Date() }).where(eq(contentItems.id, id));
  await db.insert(auditLogs).values({
    action: 'RETURN_TO_DRAFT', entity: 'content', entity_id: id,
    detail: `从 ${content.status} 退回草稿${openJobs.length ? `，自动取消 ${openJobs.length} 个发布任务` : ''}`,
  });
  return { ok: true, id, data: { cancelled_jobs: openJobs.length } };
}

async function countTask(contentId: string, type: string, status: string) {
  const rows = await db
    .select({ id: generationTasks.id })
    .from(generationTasks)
    .where(and(eq(generationTasks.content_id, contentId), eq(generationTasks.generation_type, type), eq(generationTasks.status, status)));
  return rows.length;
}

export const workflowRoutes = new Hono({ strict: false })
  // ---- 创作素材库：任务状态（真实持久化，不虚构）----
  .get('/contents/:id/tasks', async (c) => {
    const rows = await db.select().from(generationTasks)
      .where(eq(generationTasks.content_id, c.req.param('id')))
      .orderBy(desc(generationTasks.created_at));
    return c.json(rows);
  })
  .post('/contents/:id/generate/retry', requireAuth, requirePermission('create'), async (c) => {
    const content = await loadContent(c.req.param('id'));
    if (!content) return c.json({ error: '内容不存在' }, 404);
    if (!['failed', 'draft'].includes(content.status)) return c.json({ error: '当前状态不可重试创作' }, 400);
    const brand = content.brand_id
      ? await db.select({ name: brands.name }).from(brands).where(eq(brands.id, content.brand_id)).limit(1)
      : [];
    const [task] = await db.insert(generationTasks).values({
      content_id: content.id, generation_type: 'content', status: 'pending', retry_count: 0,
      prompt: content.topic || content.title, started_at: new Date(),
    }).returning();
    await db.update(contentItems).set({ status: 'generating', error: '', updated_at: new Date() }).where(eq(contentItems.id, content.id));
    { const _old = await generateQueue.getJob(`gen:${content.id}`); if (_old) await _old.remove().catch(() => {}); }
    await generateQueue.add('generate', {
      contentId: content.id, brandId: content.brand_id, brandName: brand[0]?.name || '未知品牌',
      topic: content.topic, platform: (Array.isArray(content.platforms) && content.platforms[0]) ? content.platforms[0] : 'xiaohongshu',
      assetIds: content.asset_ids || [], includeImage: true, includeScript: !!content.script,
    }, { jobId: `gen:${content.id}` });
    invalidateWorkbenchCache();
    return c.json({ taskId: task.id, id: content.id, status: 'generating' }, 202);
  })

  // ---- 自动合成中心：真正生成内容包 + 动态版本号 ----
  .post('/contents/:id/synthesize', requireAuth, requirePermission('create'), async (c) => {
    const id = c.req.param('id');
    const r = await doSynthesize(id);
    if (!r.ok) return c.json({ error: r.error }, r.error === '内容不存在' ? 404 : 400);
    invalidateWorkbenchCache();
    return c.json({ id, ...r.data, status: 'review' });
  })

  // ---- 审核中心：真正触发 广告法 / 平台规则 / 品牌规范 / OCR ----
  .post('/contents/:id/audit', requireAuth, requirePermission('review'), zValidator('json', z.object({
    types: z.array(z.string()).min(1),
    strict_mode: z.boolean().default(false),
  })), async (c) => {
    const body = c.req.valid('json');
    const r = await doAudit(c.req.param('id'), body.types, body.strict_mode);
    if (!r.ok) return c.json({ error: r.error }, r.error === '内容不存在' ? 404 : 400);
    invalidateWorkbenchCache();
    return c.json(r.data);
  })
  .get('/contents/:id/audits', async (c) => {
    const rows = await db.select().from(contentAudits)
      .where(eq(contentAudits.content_id, c.req.param('id')))
      .orderBy(desc(contentAudits.created_at));
    return c.json(rows);
  })

  // ---- 最终确认：锁定空内容校验（素材 + 合成 + 审核必须完成）----
  .post('/contents/:id/confirm', requireAuth, requirePermission('manage'), async (c) => {
    const id = c.req.param('id');
    const r = await doConfirm(id);
    if (!r.ok) return c.json({ error: r.error }, r.error === '内容不存在' ? 404 : 400);
    invalidateWorkbenchCache();
    return c.json({ id, ...r.data, confirmed_at: new Date() });
  })

  // ---- 退回草稿（自 5174 RETURN_TO_DRAFT 语义迁移）：审核/已批准/已排期/发布中/失败均可退回重做 ----
  .post('/contents/:id/return-to-draft', requireAuth, requirePermission('create'), async (c) => {
    const id = c.req.param('id');
    const r = await doReturnToDraft(id);
    if (!r.ok) return c.json({ error: r.error }, r.error === '内容不存在' ? 404 : 409);
    invalidateWorkbenchCache();
    return c.json({ id, status: 'draft', ...r.data });
  })

  // ---- 批量操作：逐条独立执行，单条失败不影响其余，返回成功/失败明细 ----
  .post('/batch/synthesize', requireAuth, requirePermission('create'), zValidator('json', BatchIdsSchema), async (c) => {
    const { ids } = c.req.valid('json');
    const succeeded: Record<string, unknown>[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const id of ids) {
      const r = await doSynthesize(id);
      if (r.ok) succeeded.push({ id, ...r.data }); else failed.push({ id, error: r.error });
    }
    invalidateWorkbenchCache();
    return c.json({ ok: succeeded.length, succeeded, failed });
  })
  .post('/batch/audit', requireAuth, requirePermission('review'), zValidator('json', BatchIdsSchema.extend({
    types: z.array(z.string()).min(1),
    strict_mode: z.boolean().default(false),
  })), async (c) => {
    const { ids, types, strict_mode } = c.req.valid('json');
    const succeeded: Record<string, unknown>[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const id of ids) {
      const r = await doAudit(id, types, strict_mode);
      if (r.ok) succeeded.push({ id, ...r.data }); else failed.push({ id, error: r.error });
    }
    invalidateWorkbenchCache();
    return c.json({ ok: succeeded.length, succeeded, failed });
  })
  .post('/batch/confirm', requireAuth, requirePermission('manage'), zValidator('json', BatchIdsSchema), async (c) => {
    const { ids } = c.req.valid('json');
    const succeeded: Record<string, unknown>[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const id of ids) {
      const r = await doConfirm(id);
      if (r.ok) succeeded.push({ id, ...r.data }); else failed.push({ id, error: r.error });
    }
    invalidateWorkbenchCache();
    return c.json({ ok: succeeded.length, succeeded, failed });
  })
  .post('/batch/return-to-draft', requireAuth, requirePermission('create'), zValidator('json', BatchIdsSchema), async (c) => {
    const { ids } = c.req.valid('json');
    const succeeded: Record<string, unknown>[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const id of ids) {
      const r = await doReturnToDraft(id);
      if (r.ok) succeeded.push({ id, ...r.data }); else failed.push({ id, error: r.error });
    }
    invalidateWorkbenchCache();
    return c.json({ ok: succeeded.length, succeeded, failed });
  })

  // ---- 确认已发布（自 5174 CONFIRM_PUBLISHED 语义迁移）：草稿保存后由人工复核确认，不伪造发布成功 ----
  .post('/contents/:id/confirm-published', requireAuth, requirePermission('publish'), async (c) => {
    const content = await loadContent(c.req.param('id'));
    if (!content) return c.json({ error: '内容不存在' }, 404);
    if (content.status !== 'publishing') {
      return c.json({ error: `当前状态（${content.status}）不可确认发布，需处于发布中（草稿已保存待复核）` }, 409);
    }
    const draftSaved = await db.select({ id: publishJobs.id }).from(publishJobs)
      .where(and(eq(publishJobs.content_id, content.id), inArray(publishJobs.status, ['draft_saved', 'published']))).limit(1);
    if (!draftSaved.length) return c.json({ error: '尚无已保存草稿的发布任务，不能确认发布' }, 409);
    await db.update(contentItems).set({ status: 'published', updated_at: new Date() }).where(eq(contentItems.id, content.id));
    await db.insert(auditLogs).values({ action: 'CONFIRM_PUBLISHED', entity: 'content', entity_id: content.id, detail: '人工复核确认已发布' });
    invalidateWorkbenchCache();
    return c.json({ id: content.id, status: 'published' });
  })

  // ---- 实时创作进度：入队时固定 jobId=gen:<contentId>，worker 的 updateProgress 在此直接读取 ----
  .get('/generate/progress/:contentId', async (c) => {
    const contentId = c.req.param('contentId');
    const job = await generateQueue.getJob(`gen:${contentId}`);
    if (!job) return c.json({ active: false, progress: null, state: null, failReason: null });
    const state = await job.getState().catch(() => null);
    const raw = job.progress;
    const progress = typeof raw === 'number' ? raw : (raw && typeof raw === 'object' ? (raw as Record<string, number>).percent ?? null : null);
    return c.json({
      active: state === 'active' || state === 'waiting' || state === 'delayed',
      progress, state, failReason: job.failedReason || null,
    });
  })

  // ---- 日志：完整历史 ----
  .get('/logs', async (c) => {
    const limit = Math.min(Math.max(Number(c.req.query('limit') || 200), 1), 1000);
    const offset = Math.max(Number(c.req.query('offset') || 0), 0);
    const entity = c.req.query('entity');
    const rows = await db.select().from(auditLogs)
      .where(entity ? eq(auditLogs.entity, entity) : undefined)
      .orderBy(desc(auditLogs.created_at))
      .limit(limit).offset(offset);
    return c.json(rows);
  })

  // ---- 六阶段工作台概览（供前端一次加载）----
  .get('/workbench', async (c) => {
    const now = Date.now();
    const brandId = c.req.query('brand_id') || '__all__';
    const cached = workbenchCache.get(brandId);
    if (cached && now - cached.at < WB_TTL_MS) {
      c.header('Cache-Control', 'max-age=2');
      return c.json(cached.data);
    }
    const assetConds: any[] = [eq(assets.is_trashed, false)];
    if (brandId !== '__all__') assetConds.push(eq(assets.brand_id, brandId));
    const assetsRows = await db.select().from(assets).where(and(...assetConds)).orderBy(desc(assets.created_at));
    const contents = brandId !== '__all__'
      ? await db.select().from(contentItems).where(eq(contentItems.brand_id, brandId)).orderBy(desc(contentItems.created_at))
      : await db.select().from(contentItems).orderBy(desc(contentItems.created_at));
    const jobRows = await db.select().from(publishJobs).orderBy(desc(publishJobs.created_at)).limit(100);
    // 只保留当前品牌内容关联的发布任务
    const contentIdSet = new Set(contents.map((s) => s.id));
    const scopedJobs = brandId === '__all__' ? jobRows : jobRows.filter((j) => contentIdSet.has(j.content_id));
    // 取每条内容各自的最新审核结果：此前固定 limit 50，审核记录变多后旧内容的最新结果会被截掉，
    // 前端据此判断「审核✓」会出现永久假阴性。
    const recentAudits = await db.select().from(contentAudits).orderBy(desc(contentAudits.created_at)).limit(1000);
    const scopedAudits = brandId === '__all__' ? recentAudits : recentAudits.filter((a) => contentIdSet.has(a.content_id));
    const audits = [...new Map(scopedAudits.map((a) => [a.content_id, a])).values()];
    const review = contents.filter((s) => s.status === 'review');
    const payload = {
      contents,
      assets: assetsRows,
      publishJobs: scopedJobs,
      audits,
      steps: {
        assets: assetsRows.length,
        creation: contents.filter((s) => s.status === 'generating').length,
        drafted: contents.filter((s) => s.status === 'draft').length,
        synthesis: review.filter((s) => s.content_pack).length,
        review: review.filter((s) => !s.content_pack).length,
        confirmed: contents.filter((s) => s.status === 'approved').length,
        publishing: contents.filter((s) => ['scheduled', 'publishing', 'published'].includes(s.status)).length,
        failed: contents.filter((s) => s.status === 'failed').length,
      },
    };
    workbenchCache.set(brandId, { data: payload, at: now });
    c.header('Cache-Control', 'max-age=2');
    return c.json(payload);
  });