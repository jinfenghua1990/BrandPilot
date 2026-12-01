import { copyFile, mkdir, readFile, readdir } from 'fs/promises';
import { existsSync } from 'fs';
import { createHash } from 'crypto';
import { extname, join, relative, resolve } from 'path';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { assets, auditLogs, brands, contentItems, workbuddyBatches } from '../db/schema.js';
import { getConfig } from '../config.js';

const workbuddyRoot = resolve(process.env.WORKBUDDY_CONTENTOS_DIR || '/Users/gino/WorkBuddy/ContentOS');
const batchRoot = join(workbuddyRoot, 'content-library', 'batches');
const assetDirectory = resolve(getConfig().ASSET_STORAGE_DIR);

type ManifestItem = {
  id?: string; item_id?: string; external_id?: string; title?: string; body?: string;
  image?: string; images?: string[]; image_paths?: string[]; image_prompt?: string;
};

type Manifest = {
  schema_version?: string; batch_id?: string; brand_name?: string; generated_at?: string;
  topic?: string; theme?: string; items?: ManifestItem[];
};

function idFor(...parts: string[]) {
  const hex = createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 32).split('');
  hex[12] = '5'; hex[16] = ((Number.parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex.slice(12, 16).join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`;
}

function asDate(value?: string) {
  if (!value) return new Date();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function imagePaths(item: ManifestItem) {
  const raw = item.images || item.image_paths || (item.image ? [item.image] : []);
  return typeof raw === 'string' ? [raw] : raw;
}

/** 从批次主题/标题/正文/文件名推断产品分类，推断不出返回空串（未分类） */
function guessCategory(...texts: (string | undefined | null)[]): string {
  const text = texts.filter(Boolean).join(' ');
  if (text.includes('挂耳')) return '挂耳咖啡';
  if (text.includes('胶囊')) return '胶囊咖啡';
  return '';
}

async function importBatch(batchPath: string, brandId: string, manifest: Manifest, fingerprint: string) {
  const externalId = String(manifest.batch_id || batchPath.split('/').pop() || '');
  const existing = await db.select().from(workbuddyBatches).where(eq(workbuddyBatches.external_id, externalId)).limit(1);
  if (existing.length && existing[0].manifest_fingerprint === fingerprint) return { external_id: externalId, status: 'ALREADY_SYNCED', imported: existing[0].imported_items };
  if (existing.length) return { external_id: externalId, status: 'FAILED', error: '批次内容已变化，请使用新的 batch_id' };

  const [batch] = await db.insert(workbuddyBatches).values({
    brand_id: brandId, external_id: externalId, source_path: batchPath,
    schema_version: manifest.schema_version || 'contentos.workbuddy/v1', manifest_fingerprint: fingerprint,
    available_items: manifest.items?.length || 0, generated_at: asDate(manifest.generated_at), status: 'IMPORTING',
  }).returning();
  let imported = 0; let failed = 0;
  await mkdir(assetDirectory, { recursive: true });

  for (const [index, item] of (manifest.items || []).entries()) {
    const itemKey = String(item.id || item.item_id || item.external_id || `item-${index + 1}`);
    const title = String(item.title || '').trim();
    const body = String(item.body || '').trim();
    const paths = imagePaths(item);
    try {
      if (!title || !body || !paths.length) throw new Error('缺少标题、正文或图片');
      const linkedAssetIds: string[] = [];
      for (const imagePath of paths) {
        const source = resolve(batchPath, imagePath);
        const safe = relative(resolve(batchPath), source);
        if (!safe || safe.startsWith('..') || !existsSync(source)) throw new Error(`图片不存在: ${imagePath}`);
        const extension = extname(source).replace(/[^a-z0-9.]/gi, '').toLowerCase() || '.bin';
        const fileKey = `wb-${createHash('sha256').update(`${externalId}:${itemKey}:${safe}`).digest('hex').slice(0, 24)}${extension}`;
        const target = join(assetDirectory, fileKey);
        if (!existsSync(target)) await copyFile(source, target);
        const assetId = idFor('workbuddy-asset', externalId, itemKey, safe);
        const existingAsset = await db.select({ id: assets.id }).from(assets).where(eq(assets.id, assetId)).limit(1);
        if (!existingAsset.length) {
          await db.insert(assets).values({
            id: assetId, brand_id: brandId, name: source.split('/').pop() || fileKey,
            mime_type: source.toLowerCase().endsWith('.jpg') || source.toLowerCase().endsWith('.jpeg') ? 'image/jpeg' : 'image/png',
            file_key: fileKey, file_size_bytes: (await readFile(target)).length,
            origin: 'AI_GENERATED',
            category: guessCategory(manifest.topic, manifest.theme, title, body, source),
          });
        }
        linkedAssetIds.push(assetId);
      }
      const contentId = idFor('workbuddy-content', externalId, itemKey);
      const existingContent = await db.select({ id: contentItems.id }).from(contentItems).where(eq(contentItems.id, contentId)).limit(1);
      if (!existingContent.length) {
        await db.insert(contentItems).values({
          id: contentId, brand_id: brandId, title, body,
          platforms: ['xiaohongshu', 'wechat_public', 'douyin'], status: 'review', script: '', asset_ids: linkedAssetIds,
        });
        await db.insert(auditLogs).values({ action: 'CREATE', entity: 'content', entity_id: contentId, detail: `迁移 WorkBuddy 批次 ${externalId}：${title}` });
      }
      imported += 1;
    } catch (error: any) {
      failed += 1;
      await db.insert(auditLogs).values({ action: 'IMPORT_FAILED', entity: 'workbuddy_batch', entity_id: batch.id, detail: `${itemKey}: ${error.message}` });
    }
  }
  await db.update(workbuddyBatches).set({ status: failed ? (imported ? 'PARTIAL' : 'FAILED') : 'IMPORTED', imported_items: imported, failed_items: failed, last_error: failed ? '部分条目导入失败' : '', updated_at: new Date() }).where(eq(workbuddyBatches.id, batch.id));
  return { external_id: externalId, status: failed ? (imported ? 'PARTIAL' : 'FAILED') : 'IMPORTED', imported, failed };
}

export async function syncWorkbuddy(): Promise<{ available_batches: number; results: any[] }> {
  if (!existsSync(batchRoot)) return { available_batches: 0, results: [] };
  // 目标品牌可配置：manifest.brand_name 优先，其次环境变量，最后回退默认品牌；不再写死单一品牌。
  const configuredName = process.env.WORKBUDDY_BRAND_NAME || '卖咖啡的熊';
  const entries = await readdir(batchRoot, { withFileTypes: true });
  const ready = entries.filter((entry) => entry.isDirectory()).map((entry) => join(batchRoot, entry.name)).filter((path) => existsSync(join(path, 'manifest.json')) && (existsSync(join(path, '.complete')) || existsSync(join(path, '.ready'))));
  const results: any[] = [];
  for (const path of ready) {
    try {
      const raw = await readFile(join(path, 'manifest.json'));
      const rawText = raw.toString('utf8');
      const manifest = JSON.parse(rawText) as Manifest;
      const targetName = manifest.brand_name || configuredName;
      const [brand] = await db.select().from(brands).where(eq(brands.name, targetName)).limit(1);
      if (!brand) {
        results.push({ external_id: manifest.batch_id || path.split('/').pop(), status: 'FAILED', error: `未找到品牌：${targetName}（请先在品牌管理中创建，或设置 WORKBUDDY_BRAND_NAME）` });
        continue;
      }
      const fingerprint = createHash('sha256').update(rawText).digest('hex');
      results.push(await importBatch(path, brand.id, manifest, fingerprint));
    } catch (error: any) { results.push({ external_id: path.split('/').pop(), status: 'FAILED', error: error.message }); }
  }
  return { available_batches: ready.length, results };
}

export async function workbuddyStatus() {
  const batches = await db.select().from(workbuddyBatches).orderBy(workbuddyBatches.created_at);
  const available = existsSync(batchRoot) ? (await readdir(batchRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory() && existsSync(join(batchRoot, entry.name, 'manifest.json')) && (existsSync(join(batchRoot, entry.name, '.complete')) || existsSync(join(batchRoot, entry.name, '.ready')))).length : 0;
  return { mode: 'pull', source_path: batchRoot, interval_seconds: 60, available_batches: available, imported_batches: batches.filter((b) => b.status === 'IMPORTED').length, pending_batches: Math.max(0, available - batches.filter((b) => b.status === 'IMPORTED').length), batches };
}

export async function workbuddyPlan() {
  const path = process.env.WORKBUDDY_AUTOMATION_CONFIG || join(workbuddyRoot, 'automation-config.md');
  const raw = existsSync(path) ? await readFile(path, 'utf8') : '';
  return { source_path: path, exists: Boolean(raw), content: raw };
}
