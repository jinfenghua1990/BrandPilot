/**
 * Mac 本地 AI 生成 → 自动归档同步服务
 *
 * 流程：扫描本地工作目录 → 计算 SHA-256 去重 → 复制到 BrandPilot 素材库（origin=AI_GENERATED,
 * review_status=PENDING）→ 可选复制到 Synology NAS 归档目录 → 写 sync_jobs 记录。
 *
 * 说明：NAS 归档按「本地挂载路径」处理（Synology Drive Client 同步目录 / SMB 挂载点），
 * 本服务不直接实现 SMB 协议；路径可写即归档，未挂载则如实报错，不伪造成功。
 */
import { createHash } from 'crypto';
import { copyFile, mkdir, readdir, readFile, stat } from 'fs/promises';
import { existsSync } from 'fs';
import { basename, extname, join, resolve } from 'path';
import { db } from '../db/index.js';
import { assets, syncJobs, auditLogs, brands } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import { getConfig } from '../config.js';

const ASSET_DIR = resolve(getConfig().ASSET_STORAGE_DIR);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm']);

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function mimeFor(ext: string): string {
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.webm') return 'video/webm';
  return 'application/octet-stream';
}

export type ScanResult = {
  jobId: string;
  source_path: string;
  status: string;
  detected: number;
  imported: number;
  deduped: number;
  failed: number;
  nas_archived: number;
  nas_error: string;
  files: { name: string; action: string; asset_id?: string; reason?: string }[];
};

export async function scanLocalFolder(opts: {
  brandId: string;
  sourcePath: string;
  targetCategory?: string;
  batchId?: string;
  copyToNas?: boolean;
}): Promise<ScanResult> {
  const source = resolve(opts.sourcePath);
  if (!existsSync(source)) throw new Error(`本地目录不存在：${source}`);

  const [job] = await db.insert(syncJobs).values({
    brand_id: opts.brandId,
    source_path: source,
    target_category: opts.targetCategory || '',
    status: 'RUNNING',
  }).returning();

  const [brand] = await db.select().from(brands).where(eq(brands.id, opts.brandId)).limit(1);
  const storage = (brand?.storage_config || {}) as Record<string, any>;
  const nasArchive = storage.nas_archive ? resolve(String(storage.nas_archive)) : '';
  const canArchive = Boolean(opts.copyToNas && nasArchive && existsSync(nasArchive));
  let nasArchived = 0;
  let nasError = '';
  if (opts.copyToNas && !nasArchive) nasError = '未配置 NAS 归档目录（品牌 storage_config.nas_archive）';
  else if (opts.copyToNas && nasArchive && !existsSync(nasArchive)) nasError = `NAS 归档目录不可访问：${nasArchive}（请确认 Synology Drive / SMB 已挂载）`;

  // 递归列文件
  const walk = async (dir: string): Promise<string[]> => {
    const entries = await readdir(dir, { withFileTypes: true });
    const out: string[] = [];
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) out.push(...await walk(p));
      else if (e.isFile()) out.push(p);
    }
    return out;
  };

  const allFiles = await walk(source);
  const imageFiles = allFiles.filter((f) => {
    const ext = extname(f).toLowerCase();
    return IMAGE_EXT.has(ext) || VIDEO_EXT.has(ext);
  });

  // 现有素材 SHA 指纹（file_key 命名前缀 wb-/sync- 之外也覆盖，用 source_path 去重优先）
  const existing = await db.select({ id: assets.id, source_path: assets.source_path, file_key: assets.file_key }).from(assets);
  const sourceSet = new Set(existing.map((a) => a.source_path).filter(Boolean));

  const targetDir = join(ASSET_DIR, 'ai', opts.targetCategory || '未分类');
  await mkdir(targetDir, { recursive: true });

  let imported = 0; let deduped = 0; let failed = 0;
  const files: ScanResult['files'] = [];

  for (const file of imageFiles) {
    try {
      if (sourceSet.has(file)) {
        deduped++;
        files.push({ name: basename(file), action: 'DEDUP' });
        continue;
      }
      const buf = await readFile(file);
      const hash = sha256(buf);
      const keyPrefix = `sync-${hash.slice(0, 20)}`;
      const existingByHash = await db.select({ id: assets.id }).from(assets)
        .where(eq(assets.file_key, `${keyPrefix}${extname(file).toLowerCase()}`)).limit(1);
      if (existingByHash.length) {
        deduped++;
        files.push({ name: basename(file), action: 'DEDUP_HASH' });
        continue;
      }

      const ext = extname(file).toLowerCase();
      const fileKey = `${keyPrefix}${ext}`;
      const dest = join(targetDir, fileKey);
      await copyFile(file, dest);
      if (canArchive) {
        const nasDir = join(nasArchive, opts.targetCategory || '未分类');
        await mkdir(nasDir, { recursive: true });
        await copyFile(file, join(nasDir, fileKey));
        nasArchived++;
      }

      const [row] = await db.insert(assets).values({
        brand_id: opts.brandId,
        name: basename(file),
        mime_type: mimeFor(ext),
        file_key: `ai/${opts.targetCategory || '未分类'}/${fileKey}`,
        file_size_bytes: buf.length,
        origin: 'AI_GENERATED',
        category: opts.targetCategory || '',
        batch_id: opts.batchId || null,
        source_path: file,
        synced_at: new Date(),
        review_status: 'PENDING',
        fingerprint: hash, // 初始用内容哈希；评分后替换为 dHash 视觉指纹
      }).returning();
      imported++;
      sourceSet.add(file);
      files.push({ name: basename(file), action: 'IMPORTED', asset_id: row.id });
    } catch (e: any) {
      failed++;
      files.push({ name: basename(file), action: 'FAILED', reason: e?.message || 'unknown' });
    }
  }

  const status = failed ? (imported ? 'PARTIAL' : 'FAILED') : 'SUCCESS';
  await db.update(syncJobs).set({
    status, detected: imageFiles.length, imported, deduped, failed,
    error: nasError, finished_at: new Date(),
  }).where(eq(syncJobs.id, job.id));

  await db.insert(auditLogs).values({
    action: 'LOCAL_SYNC', entity: 'sync_job', entity_id: job.id,
    detail: `扫描 ${source}：检测 ${imageFiles.length}，导入 ${imported}，去重 ${deduped}，失败 ${failed}${canArchive ? `，NAS 归档 ${nasArchived}` : ''}`,
  });

  return {
    jobId: job.id, source_path: source, status,
    detected: imageFiles.length, imported, deduped, failed,
    nas_archived: nasArchived, nas_error: nasError, files,
  };
}

export async function listSyncJobs(brandId?: string, limit = 50) {
  const base = await db.select().from(syncJobs).orderBy(syncJobs.created_at).limit(limit);
  return brandId ? base.filter((j) => j.brand_id === brandId) : base;
}
