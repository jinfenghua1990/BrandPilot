import { Hono } from 'hono';
import { createReadStream, existsSync } from 'fs';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'fs/promises';
import { extname, isAbsolute, join, relative, resolve } from 'path';
import { requirePermission } from '../lib/rbac.js';
import { getConfig } from '../config.js';
import { db } from '../db/index.js';
import { assets, auditLogs } from '../db/schema.js';
import { invalidateWorkbenchCache } from './workflow.js';

// WorkBuddy 原始素材库：二次创作取图的唯一来源（raw-material-library）。
// BrandPilot「原始库」直接管理该目录：上传即落盘到对应分类文件夹，并同步 index.json 的 count。
const RAW_ROOT = resolve(process.env.WORKBUDDY_RAW_MATERIAL_DIR || '/Users/gino/WorkBuddy/ContentOS/raw-material-library');
const INDEX_FILE = join(RAW_ROOT, 'index.json');
// 回收站：raw-material-library/.trash/<原分类>/ 文件软删除（可恢复/彻底删除），隐藏目录不进正常分类列表
const TRASH_ROOT = join(RAW_ROOT, '.trash');
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
};

function isImage(name: string) {
  return IMAGE_EXTS.has(extname(name).toLowerCase());
}

async function listCategories() {
  if (!existsSync(RAW_ROOT)) return [];
  const entries = await readdir(RAW_ROOT, { withFileTypes: true });
  const categories: { name: string; count: number; files: string[] }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === '.trash' || entry.name.startsWith('.')) continue;
    const files = (await readdir(join(RAW_ROOT, entry.name))).filter(isImage).sort();
    categories.push({ name: entry.name, count: files.length, files });
  }
  return categories;
}

/** 上传后同步 index.json 里对应产品的 count；索引缺失/损坏时不阻塞上传。 */
async function updateIndexCount(category: string) {
  if (!existsSync(INDEX_FILE)) return;
  try {
    const index = JSON.parse(await readFile(INDEX_FILE, 'utf8'));
    if (index.products?.[category]) {
      const dir = join(RAW_ROOT, category);
      index.products[category].count = (await readdir(dir)).filter(isImage).length;
      await writeFile(INDEX_FILE, JSON.stringify(index, null, 2) + '\n');
    }
  } catch { /* 忽略索引更新失败 */ }
}

export const rawAssetRoutes = new Hono()
  .get('/', async (c) => {
    return c.json({ root: RAW_ROOT, categories: await listCategories() });
  })
  .get('/file/:category/:name', async (c) => {
    const category = c.req.param('category');
    const name = c.req.param('name');
    if (!category || !name || category.includes('..') || name.includes('..') || name.includes('/') || name.includes('\\')) {
      return c.json({ error: '路径不安全' }, 400);
    }
    const filePath = resolve(RAW_ROOT, category, name);
    const rel = relative(RAW_ROOT, filePath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return c.json({ error: '路径不安全' }, 400);
    if (!existsSync(filePath)) return c.json({ error: '文件不存在' }, 404);
    return new Response(createReadStream(filePath) as any, {
      headers: { 'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream' },
    });
  })
  // 回收站缩略图：.trash/<分类>/<文件>
  .get('/trash-file/:category/:name', async (c) => {
    const category = c.req.param('category');
    const name = c.req.param('name');
    if (!category || !name || category.includes('..') || name.includes('..') || name.includes('/') || name.includes('\\')) {
      return c.json({ error: '路径不安全' }, 400);
    }
    const filePath = resolve(TRASH_ROOT, category, name);
    const rel = relative(TRASH_ROOT, filePath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return c.json({ error: '路径不安全' }, 400);
    if (!existsSync(filePath)) return c.json({ error: '文件不存在' }, 404);
    return new Response(createReadStream(filePath) as any, {
      headers: { 'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream' },
    });
  })
  .post('/upload', requirePermission('create'), async (c) => {
    const body = await c.req.parseBody();
    const file = body['file'] as File | undefined;
    const category = String(body['category'] || '').trim();
    if (!file) return c.json({ error: '请选择文件' }, 400);
    if (!category || category.includes('/') || category.includes('..')) return c.json({ error: '请选择分类' }, 400);
    const buffer = Buffer.from(await file.arrayBuffer());
    if (!buffer.length) return c.json({ error: '文件不能为空' }, 400);
    if (buffer.length > 50 * 1024 * 1024) return c.json({ error: '文件不能超过 50MB' }, 400);

    const dir = join(RAW_ROOT, category);
    await mkdir(dir, { recursive: true });
    let name = file.name.replace(/[/\\]/g, '_');
    if (existsSync(join(dir, name))) {
      // 重名自动加序号，避免覆盖 WorkBuddy 可能已引用的同名文件
      const ext = extname(name);
      const base = name.slice(0, name.length - ext.length);
      let i = 2;
      while (existsSync(join(dir, `${base}-${i}${ext}`))) i += 1;
      name = `${base}-${i}${ext}`;
    }
    await writeFile(join(dir, name), buffer);
    await updateIndexCount(category);
    return c.json({ ok: true, category, name }, 201);
  })
  .post('/move-to-ai', requirePermission('create'), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const category = String(body.category || '').trim();
    const name = String(body.name || '').trim();
    const target = String(body.target || '').trim() || category;
    if (!category || !name || !target || category.includes('..') || name.includes('/') || name.includes('\\')) {
      return c.json({ error: '参数不合法' }, 400);
    }
    const src = resolve(RAW_ROOT, category, name);
    const rel = relative(RAW_ROOT, src);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return c.json({ error: '路径不安全' }, 400);
    if (!existsSync(src)) return c.json({ error: '文件不存在' }, 404);

    // 移动到素材库 ai/<target>/，重名自动加序号
    const assetDir = resolve(getConfig().ASSET_STORAGE_DIR);
    const destDir = join(assetDir, 'ai', target);
    await mkdir(destDir, { recursive: true });
    let fileName = name;
    const ext = extname(name);
    const base = name.slice(0, name.length - ext.length);
    let i = 2;
    while (existsSync(join(destDir, fileName))) { fileName = `${base}-${i}${ext}`; i += 1; }
    const dest = join(destDir, fileName);
    await rename(src, dest);
    await updateIndexCount(category);

    const [asset] = await db.insert(assets).values({
      name, mime_type: MIME[ext.toLowerCase()] || 'application/octet-stream',
      file_key: `ai/${target}/${fileName}`, file_size_bytes: (await stat(dest)).size,
      origin: 'AI_GENERATED', category: target,
    }).returning();
    await db.insert(auditLogs).values({
      action: 'CREATE', entity: 'asset', entity_id: asset.id,
      detail: `原始库移入 AI 库: ${category}/${name} → ai/${target}/${fileName}`,
    });
    invalidateWorkbenchCache();
    return c.json({ ok: true, asset }, 201);
  })
  .post('/move', requirePermission('create'), async (c) => {
    // 原始库内分类间移动（对齐 AI 素材库「移动调整」）：文件落盘到目标分类，index.json 双向同步
    const body = await c.req.json().catch(() => ({}));
    const category = String(body.category || '').trim();
    const name = String(body.name || '').trim();
    const target = String(body.target || '').trim();
    if (!category || !name || !target
      || category.includes('..') || target.includes('..') || target.includes('/')
      || name.includes('/') || name.includes('\\')) {
      return c.json({ error: '参数不合法' }, 400);
    }
    if (target === category) return c.json({ error: '已在目标分类，无需移动' }, 400);
    const src = resolve(RAW_ROOT, category, name);
    const rel = relative(RAW_ROOT, src);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return c.json({ error: '路径不安全' }, 400);
    if (!existsSync(src)) return c.json({ error: '文件不存在' }, 404);

    const destDir = join(RAW_ROOT, target);
    await mkdir(destDir, { recursive: true });
    // 目标分类重名自动加序号，避免覆盖
    let fileName = name;
    const ext = extname(name);
    const base = name.slice(0, name.length - ext.length);
    let i = 2;
    while (existsSync(join(destDir, fileName))) { fileName = `${base}-${i}${ext}`; i += 1; }
    await rename(src, join(destDir, fileName));
    await updateIndexCount(category);
    await updateIndexCount(target);
    return c.json({ ok: true, category: target, name: fileName });
  })
  .post('/from-ai', requirePermission('create'), async (c) => {
    // AI 素材移回原始库：文件从 assets/ai/<分类>/ 移到 raw-material-library/<分类>/，
    // DB 素材记录删除（原始库不依赖 DB），index.json 计数同步
    const body = await c.req.json().catch(() => ({}));
    const assetId = String(body.assetId || '').trim();
    if (!assetId) return c.json({ error: '缺少素材 ID' }, 400);
    const { eq } = await import('drizzle-orm');
    const [asset] = await db.select().from(assets).where(eq(assets.id, assetId)).limit(1);
    if (!asset) return c.json({ error: '素材不存在' }, 404);
    const ASSET_DIR = getConfig().ASSET_STORAGE_DIR;
    const src = resolve(ASSET_DIR, asset.file_key);
    if (!existsSync(src)) return c.json({ error: '文件不存在: ' + asset.file_key }, 404);

    const target = String(body.target || asset.category || '').trim();
    if (!target || target.includes('..') || target.includes('/')) return c.json({ error: '目标分类不合法' }, 400);
    const destDir = join(RAW_ROOT, target);
    await mkdir(destDir, { recursive: true });
    // 重名自动加序号
    let fileName = asset.name;
    const ext = extname(fileName) || '.png';
    const base = fileName.slice(0, fileName.length - ext.length);
    let i = 2;
    while (existsSync(join(destDir, fileName))) { fileName = `${base}-${i}${ext}`; i += 1; }
    await rename(src, join(destDir, fileName));
    await db.delete(assets).where(eq(assets.id, asset.id));
    await updateIndexCount(target);
    // 清理可能残留的空目录
    const srcDir = src.slice(0, src.lastIndexOf('/'));
    try { if (existsSync(srcDir) && !(await readdir(srcDir)).length) await (await import('fs/promises')).rmdir(srcDir); } catch { /* ignore */ }
    await db.insert(auditLogs).values({
      action: 'ASSET_MOVE', entity: 'asset', entity_id: asset.id,
      detail: `AI 素材移回原始库: ${asset.file_key} → raw-material-library/${target}/${fileName}`,
    });
    invalidateWorkbenchCache();
    return c.json({ ok: true, category: target, name: fileName });
  })
  // 删除 = 移入回收站（软删：文件挪到 .trash/<原分类>/，可恢复）
  .post('/delete', requirePermission('manage'), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const category = String(body.category || '').trim();
    const name = String(body.name || '').trim();
    if (!category || !name || category.includes('..') || name.includes('/') || name.includes('\\')) {
      return c.json({ error: '参数不合法' }, 400);
    }
    const filePath = resolve(RAW_ROOT, category, name);
    const rel = relative(RAW_ROOT, filePath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return c.json({ error: '路径不安全' }, 400);
    if (!existsSync(filePath)) return c.json({ error: '文件不存在' }, 404);
    // 移入 .trash/<原分类>/，重名加序号
    const trashDir = join(TRASH_ROOT, category);
    await mkdir(trashDir, { recursive: true });
    let fileName = name;
    const ext = extname(name);
    const base = name.slice(0, name.length - ext.length);
    let i = 2;
    while (existsSync(join(trashDir, fileName))) { fileName = `${base}-${i}${ext}`; i += 1; }
    await rename(filePath, join(trashDir, fileName));
    await updateIndexCount(category);
    await db.insert(auditLogs).values({ action: 'DELETE', entity: 'raw_asset', entity_id: `${category}/${name}`, detail: `原始库移入回收站: ${category}/${name} → .trash/${category}/${fileName}` });
    return c.json({ ok: true });
  })
  // 回收站列表
  .get('/trash', requirePermission('manage'), async (c) => {
    if (!existsSync(TRASH_ROOT)) return c.json({ categories: [] });
    const entries = await readdir(TRASH_ROOT, { withFileTypes: true });
    const categories: { name: string; files: string[] }[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const files = (await readdir(join(TRASH_ROOT, entry.name))).filter(isImage).sort();
      if (files.length > 0) categories.push({ name: entry.name, files });
    }
    return c.json({ categories });
  })
  // 恢复：.trash/<分类>/<文件> → 原分类（重名加序号）
  .post('/restore', requirePermission('manage'), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const category = String(body.category || '').trim();
    const name = String(body.name || '').trim();
    if (!category || !name || category.includes('..') || name.includes('/') || name.includes('\\')) return c.json({ error: '参数不合法' }, 400);
    const src = resolve(TRASH_ROOT, category, name);
    if (!existsSync(src)) return c.json({ error: '回收站中不存在' }, 404);
    const destDir = join(RAW_ROOT, category);
    await mkdir(destDir, { recursive: true });
    let fileName = name;
    const ext = extname(name);
    const base = name.slice(0, name.length - ext.length);
    let i = 2;
    while (existsSync(join(destDir, fileName))) { fileName = `${base}-${i}${ext}`; i += 1; }
    await rename(src, join(destDir, fileName));
    await updateIndexCount(category);
    return c.json({ ok: true, category, name: fileName });
  })
  // 彻底删除（不可恢复）
  .post('/purge', requirePermission('manage'), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const category = String(body.category || '').trim();
    const name = String(body.name || '').trim();
    if (!category || !name || category.includes('..') || name.includes('/') || name.includes('\\')) return c.json({ error: '参数不合法' }, 400);
    const filePath = resolve(TRASH_ROOT, category, name);
    const rel = relative(TRASH_ROOT, filePath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return c.json({ error: '路径不安全' }, 400);
    if (!existsSync(filePath)) return c.json({ error: '文件不存在' }, 404);
    const { unlink } = await import('fs/promises');
    await unlink(filePath);
    return c.json({ ok: true });
  })
  // 清空回收站
  .post('/trash/clear', requirePermission('manage'), async (c) => {
    if (!existsSync(TRASH_ROOT)) return c.json({ ok: true, removed: 0 });
    const { rm } = await import('fs/promises');
    await rm(TRASH_ROOT, { recursive: true, force: true });
    return c.json({ ok: true });
  });
