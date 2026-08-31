import { Queue, ConnectionOptions } from 'bullmq';
import { getConfig } from '../config.js';

const config = getConfig();
const connection: ConnectionOptions = { url: config.REDIS_URL };

// 统一重试策略：此前入队未指定 attempts，BullMQ 默认 attempts=1，
// LLM/浏览器偶发失败即终态，只能人工点重试。
const defaultJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5000 },
  removeOnComplete: { count: 200 },
  removeOnFail: { count: 500 },
};

export const generateQueue = new Queue('generate', { connection, defaultJobOptions });
export const publishQueue = new Queue('publish', { connection, defaultJobOptions });

/**
 * 入队时用 publishJobId 作为 BullMQ 自定义 jobId，取消/退回即可按 id 直接 O(1) 命中，
 * 不必 getJobs() 全量扫描队列再逐条比对 data。
 */
export async function removeQueuedPublishJob(publishJobId: string) {
  try {
    const qjob = await publishQueue.getJob(publishJobId);
    if (qjob) await qjob.remove();
  } catch { /* 队列不可用也继续，数据库状态才是事实来源 */ }
}

export type GenerateJobData = {
  contentId: string; brandId: string; brandName: string;
  topic: string; platform: string;
  assetIds: string[];
  includeImage: boolean; includeScript: boolean;
};

export type PublishJobData = {
  publishJobId: string; contentId: string;
  platform: string; platformAccountId: string;
  cookieStorePath: string; title: string; body: string; assetFileKeys: string[];
};

