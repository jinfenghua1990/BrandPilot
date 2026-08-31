import { join, resolve } from 'path';
import type { ConnectionOptions } from 'bullmq';

// 与 apps/api/src/config.ts 保持同一套默认值；worker 的 cwd 是 apps/worker，
// 所以素材目录默认回落到 apps/api/data/assets，不能用 config.ts 的 process.cwd() 兜底。
export const redisConnection: ConnectionOptions = { url: process.env.REDIS_URL || 'redis://localhost:6379' };
export const assetDir = resolve(process.env.ASSET_STORAGE_DIR || join(process.cwd(), '../api/data/assets'));
