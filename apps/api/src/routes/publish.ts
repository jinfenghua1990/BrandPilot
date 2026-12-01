import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { and, eq, desc, inArray } from 'drizzle-orm';
import { resolve } from 'path';
import { db } from '../db/index.js';
import { publishJobs, contentItems, platformAccounts, assets, publishRuns, auditLogs } from '../db/schema.js';
import { publishQueue, removeQueuedPublishJob } from '../queue/index.js';
import { getConfig } from '../config.js';
import { requirePermission } from '../lib/rbac.js';
import { invalidateWorkbenchCache } from './workflow.js';

const ASSET_DIR = resolve(getConfig().ASSET_STORAGE_DIR);

function nonEmptyIds(arr: unknown): boolean { return Array.isArray(arr) && arr.length > 0; }

/**
 * 入队时用 publishJobId 作为 BullMQ 的自定义 jobId，之后取消/退回可按 id 直接 O(1) 命中，
 * 不必 getJobs() 全量扫描队列再逐条比对 data。
 */
/** 批量取素材文件 key：此前是逐条 select 的 N+1。 */
async function loadAssetFileKeys(assetIds: unknown): Promise<string[]> {
  if (!Array.isArray(assetIds) || !assetIds.length) return [];
  const rows = await db.select({ id: assets.id, file_key: assets.file_key })
    .from(assets)
    .where(and(inArray(assets.id, assetIds as string[]), eq(assets.is_trashed, false)));
  return rows.map((r) => r.file_key).filter(Boolean);
}

/** 定时发布延迟计算（自 5174 SCHEDULE 语义迁移）：未来时间返回 delay 毫秒，否则 null 立即执行。 */
export function computePublishDelayMs(scheduledAt: string, now: number = Date.now()): number | null {
  const t = Date.parse(scheduledAt);
  if (Number.isNaN(t)) throw new Error('scheduled_at 不是有效时间');
  if (t <= now) return null;
  return t - now;
}

/** 单条内容的投递逻辑，供单条与批量发布共用。失败时抛 Error（message 可直接回给前端）。 */
export type PublishMeta = {
  target_country?: string;
  target_language?: string;
  mode?: string;
  copy_text?: string;
  hashtags?: string;
};

export async function enqueuePublish(content_id: string, platform_account_ids: string[], scheduledAt?: string, meta: PublishMeta = {}) {
  const delayMs = scheduledAt ? computePublishDelayMs(scheduledAt) : null;
  const [content] = await db.select().from(contentItems).where(eq(contentItems.id, content_id)).limit(1);
  if (!content) throw new Error('内容不存在');
  if (content.status !== 'review' && content.status !== 'approved') throw new Error('内容必须处于待审核或已批准状态才能发布');
  if (!nonEmptyIds(content.asset_ids)) throw new Error('缺少创作素材，无法发布');

  const accounts = await db.select().from(platformAccounts);
  const selectedAccounts = accounts.filter((a) => platform_account_ids.includes(a.id) && a.brand_id === content.brand_id && a.is_active);
  if (!selectedAccounts.length) throw new Error('未找到有效的平台账号');

  const assetFileKeys = await loadAssetFileKeys(content.asset_ids);
  const jobs = await db.transaction(async (tx) => {
    const created = [];
    for (const account of selectedAccounts) {
      const [job] = await tx.insert(publishJobs).values({
        content_id, platform_account_id: account.id,
        status: delayMs !== null ? 'scheduled' : 'pending',
        scheduled_at: scheduledAt ? new Date(Date.parse(scheduledAt)) : null,
        target_country: meta.target_country || '',
        target_language: meta.target_language || '',
        mode: meta.mode || 'api',
        copy_text: meta.copy_text || '',
        hashtags: meta.hashtags || '',
      }).returning();
      created.push(job);
    }
    for (const job of created) {
      const account = selectedAccounts.find((a) => a.id === job.platform_account_id)!;
      await publishQueue.add('publish', {
        publishJobId: job.id, contentId: content.id,
        platform: account.platform, platformAccountId: account.id,
        cookieStorePath: account.cookie_store_path,
        title: content.title, body: content.body, assetFileKeys,
      }, { jobId: job.id, ...(delayMs !== null ? { delay: delayMs } : {}) });
    }
    await tx.update(contentItems)
      .set({ status: delayMs !== null ? 'scheduled' : 'publishing', updated_at: new Date() })
      .where(eq(contentItems.id, content_id));
    return created;
  });
  await db.insert(auditLogs).values({
    action: 'PUBLISH_QUEUE', entity: 'content', entity_id: content_id,
    detail: delayMs !== null ? `定时发布已排期（${scheduledAt}，${selectedAccounts.length} 个账号）` : `投递发布（${selectedAccounts.length} 个账号）`,
  });
  return jobs;
}

export const publishRoutes = new Hono()
  .get('/', async (c) => {
    const brandId = c.req.query('brand_id');
    const all = await db.select().from(publishJobs).orderBy(desc(publishJobs.created_at));
    if (!brandId) return c.json(all);
    // 通过 content → brand 关联过滤，发布任务无直接 brand_id 列
    const brandContents = await db.select({ id: contentItems.id }).from(contentItems).where(eq(contentItems.brand_id, brandId));
    const idSet = new Set(brandContents.map((x) => x.id));
    return c.json(all.filter((j) => idSet.has(j.content_id)));
  })
  // 发布渠道清单（公域平台 + 发布方式）
  .get('/channels', async (c) => {
    const { CHANNELS } = await import('@brandpilot/contracts');
    return c.json(CHANNELS);
  })
  .post('/', requirePermission('publish'), zValidator('json', z.object({
    content_id: z.string().uuid(),
    platform_account_ids: z.array(z.string().uuid()).min(1),
    // 可选定时发布：ISO 时间戳，未来时间则入队 delayed
    scheduled_at: z.string().optional(),
    target_country: z.string().optional(),
    target_language: z.string().optional(),
    mode: z.string().optional(),
    copy_text: z.string().optional(),
    hashtags: z.string().optional(),
  })), async (c) => {
    const { content_id, platform_account_ids, scheduled_at, target_country, target_language, mode, copy_text, hashtags } = c.req.valid('json');
    try {
      const jobs = await enqueuePublish(content_id, platform_account_ids, scheduled_at, {
        target_country, target_language, mode, copy_text, hashtags,
      });
      invalidateWorkbenchCache();
      return c.json(jobs, 201);
    } catch (e) {
      const msg = (e as Error).message;
      return c.json({ error: msg }, msg === '内容不存在' ? 404 : 400);
    }
  })
  // 批量发布：一次把多条内容投递到同一批账号，逐条独立失败不影响其余
  .post('/batch', requirePermission('publish'), zValidator('json', z.object({
    content_ids: z.array(z.string().uuid()).min(1).max(50),
    platform_account_ids: z.array(z.string().uuid()).min(1),
    scheduled_at: z.string().optional(),
  })), async (c) => {
    const { content_ids, platform_account_ids, scheduled_at } = c.req.valid('json');
    const succeeded: string[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const id of content_ids) {
      try { await enqueuePublish(id, platform_account_ids, scheduled_at); succeeded.push(id); }
      catch (e) { failed.push({ id, error: (e as Error).message }); }
    }
    invalidateWorkbenchCache();
    return c.json({ ok: succeeded.length, succeeded, failed }, 201);
  })
  .get('/:id/runs', async (c) => {
    const result = await db.select().from(publishRuns).where(eq(publishRuns.publish_job_id, c.req.param('id'))).orderBy(publishRuns.created_at);
    return c.json(result);
  })
  // 回填发布链接 / 文案（人工发布后登记，供发布队列记录）
  .patch('/:id', requirePermission('publish'), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const patch: any = { updated_at: new Date() };
    for (const key of ['post_url', 'copy_text', 'hashtags', 'target_country', 'target_language']) {
      if (typeof body[key] === 'string') patch[key] = body[key];
    }
    const [row] = await db.update(publishJobs).set(patch)
      .where(eq(publishJobs.id, c.req.param('id'))).returning();
    if (!row) return c.json({ error: '发布任务不存在' }, 404);
    return c.json(row);
  })
  // ---- 发布队列管理 ----
  .get('/:id/detail', async (c) => {
    const jobId = c.req.param('id');
    const [job] = await db.select().from(publishJobs).where(eq(publishJobs.id, jobId)).limit(1);
    if (!job) return c.json({ error: '发布任务不存在' }, 404);
    const runs = await db.select().from(publishRuns).where(eq(publishRuns.publish_job_id, jobId)).orderBy(publishRuns.created_at);
    const [content] = await db.select().from(contentItems).where(eq(contentItems.id, job.content_id)).limit(1);
    return c.json({ job, runs, content });
  })
  .post('/:id/retry', requirePermission('publish'), async (c) => {
    const jobId = c.req.param('id');
    const [job] = await db.select().from(publishJobs).where(eq(publishJobs.id, jobId)).limit(1);
    if (!job) return c.json({ error: '发布任务不存在' }, 404);
    if (job.status !== 'failed' && job.status !== 'cancelled') return c.json({ error: '仅失败或已取消的任务可重试' }, 400);
    const [content] = await db.select().from(contentItems).where(eq(contentItems.id, job.content_id)).limit(1);
    const [account] = await db.select().from(platformAccounts).where(eq(platformAccounts.id, job.platform_account_id)).limit(1);
    const assetFileKeys = await loadAssetFileKeys(content?.asset_ids);
    // 清掉可能残留的旧队列任务，否则同 id 重新入队会被拒
    await removeQueuedPublishJob(jobId);
    await db.update(publishJobs).set({ status: 'pending', attempt_count: job.attempt_count + 1, error: '', updated_at: new Date() }).where(eq(publishJobs.id, jobId));
    await publishQueue.add('publish', {
      publishJobId: jobId, contentId: job.content_id,
      platform: account?.platform || '', platformAccountId: job.platform_account_id,
      cookieStorePath: account?.cookie_store_path || '',
      title: content?.title || '', body: content?.body || '', assetFileKeys,
    }, { jobId: jobId });
    invalidateWorkbenchCache();
    return c.json({ id: jobId, status: 'pending' });
  })
  .post('/:id/cancel', requirePermission('publish'), async (c) => {
    const jobId = c.req.param('id');
    const [job] = await db.select().from(publishJobs).where(eq(publishJobs.id, jobId)).limit(1);
    if (!job) return c.json({ error: '发布任务不存在' }, 404);
    if (['published', 'draft_saved'].includes(job.status)) return c.json({ error: '该任务已成功，无法取消' }, 400);
    if (job.status === 'cancelled') return c.json({ error: '任务已是取消状态' }, 400);
    // 从队列移除未消费任务（自定义 jobId = publishJobId，直接命中）
    await removeQueuedPublishJob(jobId);
    await db.update(publishJobs).set({ status: 'cancelled', error: '已由用户取消', updated_at: new Date() }).where(eq(publishJobs.id, jobId));
    // 该内容没有其他活跃发布任务时，内容状态回退 approved（scheduled→approved / publishing→approved），避免卡在中间态
    const [content] = await db.select({ id: contentItems.id, status: contentItems.status }).from(contentItems).where(eq(contentItems.id, job.content_id)).limit(1);
    if (content && ['scheduled', 'publishing'].includes(content.status)) {
      const remaining = await db.select({ id: publishJobs.id }).from(publishJobs)
        .where(and(eq(publishJobs.content_id, job.content_id), inArray(publishJobs.status, ['pending', 'scheduled', 'drafting', 'publishing', 'draft_saved'])));
      if (!remaining.length) {
        await db.update(contentItems).set({ status: 'approved', updated_at: new Date() }).where(eq(contentItems.id, job.content_id));
      }
    }
    await db.insert(auditLogs).values({ action: 'PUBLISH_CANCEL', entity: 'publish_job', entity_id: jobId, detail: `取消发布任务（${job.status}）` });
    invalidateWorkbenchCache();
    return c.json({ id: jobId, status: 'cancelled' });
  })
  .post('/pause-all', requirePermission('manage'), async (c) => {
    await publishQueue.pause();
    invalidateWorkbenchCache();
    return c.json({ paused: true });
  })
  .post('/resume-all', requirePermission('manage'), async (c) => {
    await publishQueue.resume();
    invalidateWorkbenchCache();
    return c.json({ paused: false });
  })
  .get('/queue-state', async (c) => {
    try {
      const [waiting, active, delayed, failed, completed] = await Promise.all([
        publishQueue.getWaitingCount(), publishQueue.getActiveCount(),
        publishQueue.getDelayedCount(), publishQueue.getFailedCount(), publishQueue.getCompletedCount(),
      ]);
      const isPaused = await publishQueue.isPaused();
      return c.json({ waiting, active, delayed, failed, completed, paused: isPaused });
    } catch (e: any) {
      return c.json({ error: '队列状态不可用: ' + e.message }, 503);
    }
  });
