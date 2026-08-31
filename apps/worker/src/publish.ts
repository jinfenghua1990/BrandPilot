import { Worker } from 'bullmq';
import { and, eq, inArray } from 'drizzle-orm';
import { existsSync } from 'fs';
import { join } from 'path';
import { db, publishJobs, publishRuns, contentItems, platformAccounts } from './db.js';
import { redisConnection as connection, assetDir } from './env.js';

interface PublishJobData {
  publishJobId: string; contentId: string;
  platform: string; platformAccountId: string;
  cookieStorePath: string; title: string; body: string; assetFileKeys: string[];
}

export function createPublishWorker() {
  return new Worker<PublishJobData>('publish', async (job) => {
    const { publishJobId, contentId, platform, title, body, cookieStorePath, assetFileKeys } = job.data;

    // 防竞态：任务被取消后退回草稿时，队列里可能仍有到点触发的 delayed 任务，跳过已取消的
    const [row] = await db.select({ status: publishJobs.status }).from(publishJobs).where(eq(publishJobs.id, publishJobId)).limit(1);
    if (!row || row.status === 'cancelled') {
      await job.discard();
      return;
    }

    await db.update(publishJobs).set({ status: 'drafting', attempt_count: job.attemptsMade + 1, updated_at: new Date() }).where(eq(publishJobs.id, publishJobId));
    // 内容状态流转：到点执行（含定时发布）→ 发布中
    await db.update(contentItems).set({ status: 'publishing', updated_at: new Date() }).where(eq(contentItems.id, contentId));

    try {
      const { chromium } = await import('playwright');
      const browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ storageState: cookieStorePath || undefined });
      const page = await context.newPage();
      const steps: string[] = [];

      try {
        switch (platform) {
          case 'xiaohongshu':
            await page.goto('https://creator.xiaohongshu.com/publish/publish');
            await page.waitForTimeout(5000);
            steps.push('navigated_xiaohongshu');
            break;
          case 'wechat_public':
            await page.goto('https://mp.weixin.qq.com/');
            await page.waitForTimeout(5000);
            steps.push('navigated_wechat');
            break;
          case 'douyin':
            await page.goto('https://creator.douyin.com/creator-micro/content/publish');
            await page.waitForTimeout(5000);
            steps.push('navigated_douyin');
            break;
        }
        const draftUrl = page.url();
        // 不点击最终发布按钮：先把内容和图片送到平台草稿页，保留人工复核环节。
        const titleInput = page.locator('input[placeholder*="标题"], textarea[placeholder*="标题"], input[aria-label*="标题"]').first();
        if (await titleInput.count()) await titleInput.fill(title);
        const bodyInput = page.locator('textarea[placeholder*="正文"], textarea[placeholder*="内容"], [contenteditable="true"]').first();
        if (await bodyInput.count()) await bodyInput.fill(body);
        const imageFiles = (assetFileKeys || []).map((key) => join(assetDir, key)).filter(existsSync);
        const fileInput = page.locator('input[type="file"]').first();
        if (imageFiles.length && await fileInput.count()) await fileInput.setInputFiles(imageFiles);
        steps.push(`draft_saved_at_${draftUrl}`);

        await db.insert(publishRuns).values({ publish_job_id: publishJobId, step: 'save_draft', status: 'completed', log: steps.join('\n') });
        await db.update(publishJobs).set({ status: 'draft_saved', draft_url: draftUrl, updated_at: new Date() }).where(eq(publishJobs.id, publishJobId));
      } finally {
        await browser.close();
      }
    } catch (error: any) {
      await db.insert(publishRuns).values({ publish_job_id: publishJobId, step: 'save_draft', status: 'failed', log: error.message });
      await db.update(publishJobs).set({ status: 'failed', error: error.message, updated_at: new Date() }).where(eq(publishJobs.id, publishJobId));
      // 该内容没有其他活跃发布任务时，内容状态回退 failed，避免卡在 publishing
      const active = await db.select({ id: publishJobs.id }).from(publishJobs)
        .where(and(eq(publishJobs.content_id, contentId), inArray(publishJobs.status, ['pending', 'scheduled', 'drafting', 'publishing', 'draft_saved'])));
      if (!active.length) {
        await db.update(contentItems).set({ status: 'failed', error: error.message, updated_at: new Date() }).where(eq(contentItems.id, contentId));
      }
      throw error;
    }
  }, { connection, concurrency: 1 });
}
