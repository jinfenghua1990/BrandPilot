import { and, eq, inArray } from 'drizzle-orm';
import { createGenerateWorker } from './generate.js';
import { createPublishWorker } from './publish.js';
import { db, publishJobs, contentItems, platformAccounts, assets } from './db.js';
import { publishQueue } from '../../api/src/queue/index.js';

console.log('BrandPilot Worker starting...');

/**
 * 启动补偿：定时发布此前只依赖 Redis 的 delayed 任务，Redis 丢数据或 worker 重启后，
 * publishJobs 会永久停在 scheduled/pending。启动时把「库里在等待、队列里没有」的任务重新入队；
 * scheduled_at 未到期的按剩余延迟重新排期，已到期的立即执行。
 */
async function reconcileScheduledPublishJobs() {
  try {
    const rows = await db.select().from(publishJobs).where(inArray(publishJobs.status, ['pending', 'scheduled']));
    if (!rows.length) return;
    let requeued = 0;
    for (const job of rows) {
      try {
        const existing = await publishQueue.getJob(job.id);
        if (existing) continue;
        const [content] = await db.select().from(contentItems).where(eq(contentItems.id, job.content_id)).limit(1);
        if (!content) continue;
        const [account] = await db.select().from(platformAccounts).where(eq(platformAccounts.id, job.platform_account_id)).limit(1);
        if (!account) continue;
        const assetIds = Array.isArray(content.asset_ids) ? (content.asset_ids as string[]) : [];
        const assetRows = assetIds.length
          ? await db.select({ file_key: assets.file_key }).from(assets).where(and(inArray(assets.id, assetIds), eq(assets.is_trashed, false)))
          : [];
        const delayMs = job.scheduled_at ? Math.max(0, job.scheduled_at.getTime() - Date.now()) : 0;
        await publishQueue.add('publish', {
          publishJobId: job.id, contentId: content.id,
          platform: account.platform, platformAccountId: account.id,
          cookieStorePath: account.cookie_store_path || '',
          title: content.title, body: content.body,
          assetFileKeys: assetRows.map((r) => r.file_key).filter(Boolean),
        }, { jobId: job.id, ...(delayMs > 0 ? { delay: delayMs } : {}) });
        requeued++;
      } catch (e) {
        console.error('[reconcile] 单个任务补偿失败:', job.id, e);
      }
    }
    if (requeued) console.log(`[reconcile] 已补偿 ${requeued}/${rows.length} 个滞留的发布任务`);
    else console.log(`[reconcile] ${rows.length} 个等待中的任务均已在队列，无需补偿`);
  } catch (e) {
    console.error('[reconcile] 启动补偿失败:', e);
  }
}

const generateWorker = createGenerateWorker();
const publishWorker = createPublishWorker();
console.log('Workers listening: generate, publish');

reconcileScheduledPublishJobs();

process.on('SIGTERM', async () => {
  await Promise.all([generateWorker.close(), publishWorker.close()]);
  process.exit(0);
});
process.on('SIGINT', async () => {
  await Promise.all([generateWorker.close(), publishWorker.close()]);
  process.exit(0);
});
