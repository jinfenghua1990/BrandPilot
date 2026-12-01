import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import { createReadStream, existsSync } from 'fs';
import { mkdir, rename, unlink, writeFile } from 'fs/promises';
import { basename, dirname, extname, join, resolve, relative, isAbsolute } from 'path';
import { randomUUID } from 'crypto';
import { db } from '../db/index.js';
import { assets, auditLogs, contentItems } from '../db/schema.js';
import { getConfig } from '../config.js';
import { invalidateWorkbenchCache } from './workflow.js';
import { requirePermission } from '../lib/rbac.js';

const ASSET_DIR = resolve(getConfig().ASSET_STORAGE_DIR);
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const ORIGINS = new Set(['USER_ORIGINAL', 'AI_GENERATED', 'HISTORICAL_ARCHIVE', 'NEEDS_REVIEW']);

export const assetRoutes = new Hono()
  .get('/', async (c) => {
    const brandId = c.req.query('brand_id');
    const conditions: any[] = [eq(assets.is_trashed, false)];
    if (brandId) conditions.push(eq(assets.brand_id, brandId));
    const result = await db.select().from(assets).where(and(...conditions)).orderBy(assets.created_at);
    return c.json(result);
  })
  .get('/trash', async (c) => {
    const result = await db.select().from(assets).where(eq(assets.is_trashed, true)).orderBy(assets.trashed_at);
    return c.json(result);
  })
  .post('/upload', requirePermission('create'), async (c) => {
    const body = await c.req.parseBody();
    const file = body['file'] as File | undefined;
    if (!file) return c.json({ error: '请选择文件' }, 400);
    const brand_id = (body['brand_id'] as string) || null;
    const origin = (body['origin'] as string) || 'USER_ORIGINAL';
    const category = (body['category'] as string) || '';

    const buffer = Buffer.from(await file.arrayBuffer());
    if (!buffer.length) return c.json({ error: '文件不能为空' }, 400);
    if (buffer.length > MAX_UPLOAD_BYTES) return c.json({ error: '文件不能超过 50MB' }, 400);
    if (!ORIGINS.has(origin)) return c.json({ error: '素材来源不合法' }, 400);
    const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'bin';
    const fileKey = `${randomUUID()}.${ext}`;

    if (!existsSync(ASSET_DIR)) await mkdir(ASSET_DIR, { recursive: true });
    await writeFile(join(ASSET_DIR, fileKey), buffer);

    const result = await db.insert(assets).values({
      name: file.name, mime_type: file.type || 'application/octet-stream',
      file_key: fileKey, file_size_bytes: buffer.length,
      origin, category, brand_id,
    }).returning();
    invalidateWorkbenchCache();
    return c.json(result[0], 201);
  })
  .get('/:id/file', async (c) => {
    const asset = await db.select().from(assets).where(eq(assets.id, c.req.param('id'))).limit(1);
    if (!asset.length || asset[0].is_trashed) return c.json({ error: '文件不存在' }, 404);
    const a = asset[0];
    const filePath = resolve(ASSET_DIR, a.file_key);
    const rel = relative(ASSET_DIR, filePath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return c.json({ error: '路径不安全' }, 400);
    if (!existsSync(filePath)) return c.json({ error: '文件不存在' }, 404);
    return new Response(createReadStream(filePath) as any, {
      headers: {
        'Content-Type': a.mime_type,
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(a.name)}`,
        'Cache-Control': 'public, max-age=86400', // 原图浏览器缓存一天，减少重复拉取
      },
    });
  })
  // 缩略图：卡片列表用，sharp 压到 400px WebP，磁盘缓存（缩略图目录 thumb/）
  .get('/:id/thumb', async (c) => {
    const asset = await db.select().from(assets).where(eq(assets.id, c.req.param('id'))).limit(1);
    if (!asset.length || asset[0].is_trashed) return c.json({ error: '文件不存在' }, 404);
    const a = asset[0];
    if (!a.mime_type?.startsWith('image/')) return c.json({ error: '非图片素材' }, 400);
    const filePath = resolve(ASSET_DIR, a.file_key);
    const rel = relative(ASSET_DIR, filePath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return c.json({ error: '路径不安全' }, 400);
    if (!existsSync(filePath)) return c.json({ error: '文件不存在' }, 404);
    // 缓存命中直接返回（key 带更新时间，源文件变了自动失效）
    const thumbPath = resolve(ASSET_DIR, 'thumb', `${a.id}-${new Date(a.updated_at).getTime()}.webp`);
    if (!existsSync(thumbPath)) {
      const sharp = (await import('sharp')).default;
      const { mkdir } = await import('fs/promises');
      await mkdir(dirname(thumbPath), { recursive: true });
      await sharp(filePath).rotate().resize(400, 400, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 }).toFile(thumbPath);
    }
    const { readFile } = await import('fs/promises');
    const buf = await readFile(thumbPath);
    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'public, max-age=86400, immutable', // 内容寻址式命名，可永久缓存
      },
    });
  })
  .delete('/:id', requirePermission('create'), async (c) => {
    await db.update(assets).set({ is_trashed: true, trashed_at: new Date() }).where(eq(assets.id, c.req.param('id')));
    invalidateWorkbenchCache();
    return c.json({ ok: true });
  })
  .patch('/:id', requirePermission('create'), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const name = typeof body.name === 'string' ? body.name.trim() : undefined;
    const category = typeof body.category === 'string' ? body.category.trim() : undefined;
    const origin = typeof body.origin === 'string' ? body.origin : undefined;
    const purpose = typeof body.purpose === 'string' && ['MALL', 'MARKETING'].includes(body.purpose) ? body.purpose : undefined;
    const review_status = typeof body.review_status === 'string' ? body.review_status.trim() : undefined;
    const batch_id = typeof body.batch_id === 'string' ? body.batch_id : undefined;
    if (name === undefined && category === undefined && origin === undefined && purpose === undefined && review_status === undefined && batch_id === undefined)
      return c.json({ error: '没有可更新的字段' }, 400);
    const [existing] = await db.select().from(assets).where(eq(assets.id, c.req.param('id'))).limit(1);
    if (!existing) return c.json({ error: '素材不存在' }, 404);
    if (origin !== undefined && !ORIGINS.has(origin)) return c.json({ error: '素材来源不合法' }, 400);
    const nextName = name ?? existing.name;
    const nextCategory = category ?? existing.category;
    // 改名/改分类在只读旧源之上的工作台本地副本进行，旧系统原文件保持只读不改写
    const [result] = await db.update(assets)
      .set({
        name: nextName, category: nextCategory, origin: origin ?? existing.origin,
        purpose: purpose ?? existing.purpose,
        review_status: review_status ?? existing.review_status,
        batch_id: batch_id !== undefined ? batch_id : existing.batch_id,
        updated_at: new Date(),
      })
      .where(eq(assets.id, c.req.param('id'))).returning();
    const changed = [];
    if (name !== undefined && name !== existing.name) changed.push(`名称: ${existing.name} → ${name}`);
    if (category !== undefined && category !== existing.category) changed.push(`分类: ${existing.category || '未分类'} → ${category}`);
    if (changed.length) {
      await db.insert(auditLogs).values({
        action: 'ASSET_UPDATE', entity: 'asset', entity_id: existing.id,
        detail: changed.join('；') + (existing.origin !== 'USER_ORIGINAL' ? '（旧源副本归档保留，未改写原文件）' : ''),
      });
    }
    invalidateWorkbenchCache();
    return c.json(result);
  })
  .post('/:id/move', requirePermission('create'), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const category = typeof body.category === 'string' ? body.category.trim() : '';
    if (!category) return c.json({ error: '请提供目标分类' }, 400);
    const [existing] = await db.select().from(assets).where(eq(assets.id, c.req.param('id'))).limit(1);
    if (!existing) return c.json({ error: '素材不存在' }, 404);
    // 「移到 AI 库」语义：文件一律落到 ai/<分类>/，origin 统一升格为 AI_GENERATED
    const scope = 'ai';
    const nextOrigin = 'AI_GENERATED';
    const targetDir = resolve(ASSET_DIR, scope, category);
    let fileName = basename(existing.file_key);
    // 同 scope 同分类时文件名要避免冲突：加 -N 后缀
    if (existsSync(targetDir) && existsSync(join(targetDir, fileName)) && join(targetDir, fileName) !== resolve(ASSET_DIR, existing.file_key)) {
      const ext = extname(fileName);
      const base = fileName.slice(0, fileName.length - ext.length);
      let i = 2;
      while (existsSync(join(targetDir, `${base}-${i}${ext}`))) i += 1;
      fileName = `${base}-${i}${ext}`;
    }
    const newKey = `${scope}/${category}/${fileName}`;
    const src = resolve(ASSET_DIR, existing.file_key);
    const dst = resolve(ASSET_DIR, newKey);
    if (existsSync(src) && src !== dst) {
      await mkdir(targetDir, { recursive: true });
      await rename(src, dst);
    }
    const [result] = await db.update(assets)
      .set({ category, file_key: newKey, origin: nextOrigin, updated_at: new Date() })
      .where(eq(assets.id, existing.id)).returning();
    await db.insert(auditLogs).values({
      action: 'ASSET_MOVE', entity: 'asset', entity_id: existing.id,
      detail: `移动归档: ${existing.file_key} → ${newKey}（origin 升级为 AI_GENERATED）`,
    });
    invalidateWorkbenchCache();
    return c.json(result);
  })
  .post('/:id/restore', requirePermission('create'), async (c) => {
    await db.update(assets).set({ is_trashed: false, trashed_at: null }).where(eq(assets.id, c.req.param('id')));
    invalidateWorkbenchCache();
    return c.json({ ok: true });
  })
  .post('/:id/regenerate', requirePermission('create'), async (c) => {
    const { getImageAdapter } = await import('@brandpilot/adapters');
    const adapter = getImageAdapter();
    const [existing] = await db.select().from(assets).where(eq(assets.id, c.req.param('id'))).limit(1);
    if (!existing) return c.json({ error: '素材不存在' }, 404);
    const body = await c.req.json().catch(() => ({}));
    const prompt = typeof body.prompt === 'string' && body.prompt.trim()
      ? body.prompt.trim()
      : `基于 ${existing.category || '素材'}「${existing.name}」重新生成一张营销图片`;
    const results = await adapter.generateImage(prompt, 1);
    if (!results.length) {
      // 可能是 stub 配置，返回明确错误
      const config = getConfig();
      if (!config.IMAGE_GEN_PROVIDER && !config.IMAGE_GEN_BASE_URL && !config.IMAGE_GEN_API_KEY) {
        return c.json({ error: '未配置图片生成服务（IMAGE_GEN_PROVIDER / BASE_URL / API_KEY）' }, 503);
      }
      return c.json({ error: '图片生成未返回结果' }, 502);
    }
    const img = results[0];
    const category = existing.category || '未分类';
    const scope = 'ai';
    const fileName = `regenerated-${randomUUID()}.${img.extension || 'png'}`;
    const targetDir = resolve(ASSET_DIR, scope, category);
    await mkdir(targetDir, { recursive: true });
    const fileKey = `${scope}/${category}/${fileName}`;
    await writeFile(resolve(ASSET_DIR, fileKey), img.data);
    const [result] = await db.insert(assets).values({
      name: `${existing.name}（回炉重绘）`,
      mime_type: img.mimeType || 'image/png',
      file_key: fileKey,
      file_size_bytes: img.data.length,
      origin: 'AI_GENERATED',
      category,
      brand_id: existing.brand_id,
    }).returning();
    await db.insert(auditLogs).values({
      action: 'ASSET_REGENERATE', entity: 'asset', entity_id: existing.id,
      detail: `回炉重绘: ${existing.file_key} → ${fileKey}，prompt: ${prompt.slice(0, 200)}`,
    });
    invalidateWorkbenchCache();
    return c.json(result, 201);
  })
  .post('/:id/purge', requirePermission('manage'), async (c) => {
    const id = c.req.param('id');
    const asset = await db.select().from(assets).where(eq(assets.id, id)).limit(1);
    if (!asset.length) return c.json({ error: '素材不存在' }, 404);
    // asset_ids 是 jsonb、无外键：直接删行会让引用它的内容出现悬空素材（列表静默空白、发布时静默丢图）
    const referencing = await db.select({ id: contentItems.id, title: contentItems.title, asset_ids: contentItems.asset_ids }).from(contentItems);
    const usedBy = referencing.filter((ct) => Array.isArray(ct.asset_ids) && (ct.asset_ids as string[]).includes(id));
    if (usedBy.length) {
      return c.json({
        error: `该素材仍被 ${usedBy.length} 条内容引用，不能物理删除`,
        used_by: usedBy.slice(0, 20).map((ct) => ({ id: ct.id, title: ct.title })),
      }, 409);
    }
    const filePath = resolve(ASSET_DIR, asset[0].file_key);
    if (existsSync(filePath)) await unlink(filePath);
    await db.delete(assets).where(eq(assets.id, asset[0].id));
    invalidateWorkbenchCache();
    return c.json({ ok: true });
  });
