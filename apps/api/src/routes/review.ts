import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { createReadStream, existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { resolve, relative, isAbsolute } from 'path';
import { db } from '../db/index.js';
import { assets, assetReviews, assetBatches, auditLogs } from '../db/schema.js';
import { getConfig } from '../config.js';
import { BatchCreateSchema, ScoreRequestSchema, ReviewDecisionSchema } from '@brandpilot/contracts';
import { requirePermission } from '../lib/rbac.js';
import { invalidateWorkbenchCache } from './workflow.js';
import { scoreImage, hammingDistance, type Weights } from '../services/imageScoring.js';

const ASSET_DIR = resolve(getConfig().ASSET_STORAGE_DIR);

function defaultWeights(): Weights {
  return { authenticity: 30, brand_fit: 20, quality: 20, composition: 15, platform_fit: 15 };
}

async function loadBrand(brandId: string) {
  const { brands } = await import('../db/schema.js');
  const [brand] = await db.select().from(brands).where(eq(brands.id, brandId)).limit(1);
  return brand;
}

export const reviewRoutes = new Hono()
  // 评审队列：待评分 / 已评分素材（含品牌隔离）
  .get('/queue', async (c) => {
    const brandId = c.req.query('brand_id');
    const status = c.req.query('status');
    const batchId = c.req.query('batch_id');
    const conditions: any[] = [eq(assets.is_trashed, false)];
    if (brandId) conditions.push(eq(assets.brand_id, brandId));
    if (batchId) conditions.push(eq(assets.batch_id, batchId));

    const rows = await db.select().from(assets).where(and(...conditions)).orderBy(desc(assets.created_at));
    const assetIds = rows.map((a) => a.id);
    const reviews = assetIds.length
      ? await db.select().from(assetReviews).where(inArray(assetReviews.asset_id, assetIds))
      : [];
    const latest = new Map<string, any>();
    for (const r of reviews) {
      const prev = latest.get(r.asset_id);
      if (!prev || new Date(r.created_at) > new Date(prev.created_at)) latest.set(r.asset_id, r);
    }
    let result = rows.map((a) => ({ ...a, review: latest.get(a.id) || null }));
    if (status === 'PENDING') result = result.filter((r) => !r.review);
    else if (status && status !== 'ALL') result = result.filter((r) => r.review?.status === status);
    return c.json(result);
  })

  // 评分：对选中素材做技术分析 + 可选 AI 视觉评分，落库 asset_reviews
  .post('/score', requirePermission('review'), zValidator('json', ScoreRequestSchema), async (c) => {
    const { asset_ids, batch_id } = c.req.valid('json');
    const rows = await db.select().from(assets).where(inArray(assets.id, asset_ids));
    if (!rows.length) return c.json({ error: '未找到素材' }, 404);
    const brand = rows[0].brand_id ? await loadBrand(rows[0].brand_id) : undefined;

    const brandCtx = {
      name: brand?.name || '品牌',
      strategy: String(brand?.strategy || ''),
      tone: String(brand?.tone || ''),
      categories: Array.isArray(brand?.categories) ? (brand.categories as any[]).map((x) => (typeof x === 'string' ? x : x.name)).filter(Boolean) : [],
      hardGateRules: Array.isArray(brand?.hard_gate_rules) ? (brand.hard_gate_rules as any[]).map(String) : [],
    };
    const weights: Weights = { ...defaultWeights(), ...((brand?.review_weights as any) || {}) };

    const results: any[] = [];
    for (const asset of rows) {
      const filePath = resolve(ASSET_DIR, asset.file_key);
      const rel = relative(ASSET_DIR, filePath);
      if (!rel || rel.startsWith('..') || isAbsolute(rel) || !existsSync(filePath)) {
        results.push({ asset_id: asset.id, error: '文件不存在' });
        continue;
      }
      try {
        const buffer = await readFile(filePath);
        const s = await scoreImage(buffer, asset.mime_type, { brand: brandCtx, weights, vision: true });

        const [review] = await db.insert(assetReviews).values({
          asset_id: asset.id,
          brand_id: asset.brand_id,
          batch_id: batch_id || asset.batch_id || null,
          authenticity_score: s.scores.authenticity,
          brand_fit_score: s.scores.brand_fit,
          quality_score: s.scores.quality,
          composition_score: s.scores.composition,
          platform_fit_score: s.scores.platform_fit,
          total_score: s.total,
          hard_gate_passed: s.hard_gate_passed,
          hard_gate_reason: s.hard_gate_reason,
          ai_reasoning: s.ai_reasoning,
          scoring_source: s.scoring_source,
          recommendation: s.recommendation,
          status: 'AI_SCORED',
        }).returning();

        await db.update(assets).set({
          quality_score: s.total,
          fingerprint: s.technical.fingerprint,
          review_status: s.recommendation === 'REJECT' ? 'REJECTED' : 'AI_SCORED',
          updated_at: new Date(),
        }).where(eq(assets.id, asset.id));

        results.push({ asset_id: asset.id, review, metrics: s.technical.metrics, total: s.total });
      } catch (e: any) {
        results.push({ asset_id: asset.id, error: e?.message || '评分失败' });
      }
    }
    await db.insert(auditLogs).values({
      action: 'AI_SCORE', entity: 'asset_review', entity_id: batch_id || 'batch',
      detail: `AI 图片评分 ${asset_ids.length} 张，成功 ${results.filter((r) => r.review).length} 张`,
    });
    invalidateWorkbenchCache();
    return c.json({ ok: true, results });
  })

  // 最新评审列表（品牌隔离）
  .get('/list', async (c) => {
    const brandId = c.req.query('brand_id');
    const limit = Math.min(500, Number(c.req.query('limit') || 200));
    const conditions: any[] = [];
    if (brandId) conditions.push(eq(assetReviews.brand_id, brandId));
    const rows = await db.select().from(assetReviews)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(assetReviews.created_at)).limit(limit);
    const assetIds = [...new Set(rows.map((r) => r.asset_id))];
    const assetRows = assetIds.length ? await db.select().from(assets).where(inArray(assets.id, assetIds)) : [];
    const assetMap = new Map(assetRows.map((a) => [a.id, a]));
    return c.json(rows.map((r) => ({ ...r, asset: assetMap.get(r.asset_id) || null })));
  })

  // 重复检测：同品牌内感知哈希汉明距离 <= 5 的分组
  .get('/duplicates', async (c) => {
    const brandId = c.req.query('brand_id');
    const conditions: any[] = [eq(assets.is_trashed, false)];
    if (brandId) conditions.push(eq(assets.brand_id, brandId));
    const rows = await db.select().from(assets).where(and(...conditions));
    const withHash = rows.filter((a) => a.fingerprint && a.fingerprint.length >= 16);
    const groups: any[] = [];
    const used = new Set<string>();
    for (let i = 0; i < withHash.length; i++) {
      if (used.has(withHash[i].id)) continue;
      const group = [withHash[i]];
      used.add(withHash[i].id);
      for (let j = i + 1; j < withHash.length; j++) {
        if (used.has(withHash[j].id)) continue;
        if (hammingDistance(withHash[i].fingerprint, withHash[j].fingerprint) <= 5) {
          group.push(withHash[j]);
          used.add(withHash[j].id);
        }
      }
      if (group.length > 1) groups.push({ fingerprint: group[0].fingerprint, assets: group });
    }
    return c.json({ groups, scanned: withHash.length });
  })

  // 人工确认：闸门未过需填写备注方可强制通过（最终决定权在人）
  .post('/:id/decision', requirePermission('review'), zValidator('json', ReviewDecisionSchema), async (c) => {
    const id = c.req.param('id');
    const { decision, note } = c.req.valid('json');
    const [review] = await db.select().from(assetReviews).where(eq(assetReviews.id, id)).limit(1);
    if (!review) return c.json({ error: '评审记录不存在' }, 404);
    if (decision === 'APPROVED' && !review.hard_gate_passed && !note.trim()) {
      return c.json({ error: '产品真实性闸门未通过，强制通过必须填写人工复核备注' }, 400);
    }
    const [result] = await db.update(assetReviews).set({
      status: decision,
      reviewer_note: note,
      reviewed_by: 'panel-admin',
      reviewed_at: new Date(),
      updated_at: new Date(),
    }).where(eq(assetReviews.id, id)).returning();
    if (review.asset_id) {
      await db.update(assets).set({
        review_status: decision === 'APPROVED' ? 'APPROVED' : 'REJECTED',
        updated_at: new Date(),
      }).where(eq(assets.id, review.asset_id));
    }
    await db.insert(auditLogs).values({
      action: decision === 'APPROVED' ? 'AI_REVIEW_APPROVE' : 'AI_REVIEW_REJECT',
      entity: 'asset_review', entity_id: id,
      detail: `${decision}${note ? ` · ${note.slice(0, 160)}` : ''}${!review.hard_gate_passed && decision === 'APPROVED' ? '（人工覆盖未通过的硬性闸门）' : ''}`,
    });
    invalidateWorkbenchCache();
    return c.json(result);
  })

  // 批次管理
  .get('/batches', async (c) => {
    const brandId = c.req.query('brand_id');
    const rows = brandId
      ? await db.select().from(assetBatches).where(eq(assetBatches.brand_id, brandId)).orderBy(desc(assetBatches.created_at))
      : await db.select().from(assetBatches).orderBy(desc(assetBatches.created_at));
    return c.json(rows);
  })
  .post('/batches', requirePermission('create'), zValidator('json', BatchCreateSchema), async (c) => {
    const data = c.req.valid('json');
    const [row] = await db.insert(assetBatches).values(data).returning();
    return c.json(row, 201);
  })

  // 评审记录中的原图（供大图对比）
  .get('/file/:id', async (c) => {
    const [asset] = await db.select().from(assets).where(eq(assets.id, c.req.param('id'))).limit(1);
    if (!asset || asset.is_trashed) return c.json({ error: '文件不存在' }, 404);
    const filePath = resolve(ASSET_DIR, asset.file_key);
    const rel = relative(ASSET_DIR, filePath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel) || !existsSync(filePath)) return c.json({ error: '文件不存在' }, 404);
    return new Response(createReadStream(filePath) as any, {
      headers: { 'Content-Type': asset.mime_type, 'Cache-Control': 'public, max-age=86400' },
    });
  });
