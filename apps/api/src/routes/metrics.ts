import { Hono } from 'hono';
import { eq, desc } from 'drizzle-orm';
import { db } from '../db/index.js';
import { contentItems, contentMetrics, assets } from '../db/schema.js';
import { requirePermission } from '../lib/rbac.js';

// 指标建议生成：基于最新一条数据，输出可执行的操作建议（绝不虚构数据，只做规则推导）
function buildSuggestions(m: typeof contentMetrics.$inferSelect | null) {
  if (!m) return [{
    level: 'info', text: '还没有该内容的平台数据。发布后在平台后台查数据回填，或在「数据分析」页手动导入。',
  }];
  const { impressions, likes, comments, shares, followers_gained } = m;
  const out: { level: 'good' | 'warn' | 'info'; text: string }[] = [];
  if (impressions <= 0) {
    out.push({ level: 'warn', text: '该内容暂无曝光数据，请确认是否已成功发布；若已发布超过 3 天仍无曝光，建议检查平台审核状态或发布时间。' });
  } else {
    const er = (likes + comments + shares) / impressions;
    if (er < 0.02) out.push({ level: 'warn', text: `互动率偏低（${(er * 100).toFixed(1)}%），建议强化开头 3 秒钩子、优化话题标签，并尝试参与平台流量活动。` });
    else if (er < 0.05) out.push({ level: 'info', text: `互动率中等（${(er * 100).toFixed(1)}%），可在结尾加入提问式引导，鼓励评论互动。` });
    else out.push({ level: 'good', text: `互动率优秀（${(er * 100).toFixed(1)}%），建议保持该选题方向，追加同主题系列内容。` });
    if (likes > 0 && comments === 0) out.push({ level: 'info', text: '有点赞但零评论，可主动回复置顶评论或发布引导评论的补充说明。' });
    if (shares > likes && shares > 0) out.push({ level: 'good', text: `转发量（${shares}）超过点赞量，内容具备传播力，可考虑增加系列化产出。` });
  }
  if (followers_gained > 0) out.push({ level: 'good', text: `涨粉 +${followers_gained}，表现积极；可考虑将高曝光内容置顶或做成合集。` });
  if (impressions > 0 && followers_gained < 0) out.push({ level: 'warn', text: '该内容发布后掉粉，建议复盘内容调性与受众是否匹配。' });
  return out.slice(0, 5);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const metricsRoutes = new Hono()
  // 汇总别名：此前 /summary 会落到 /:id，拿 "summary" 去查 uuid 字段导致 500
  .get('/summary', async (c) => {
    const allMetrics = await db.select().from(contentMetrics);
    const byContent = new Map<string, typeof contentMetrics.$inferSelect>();
    for (const m of allMetrics) {
      const prev = byContent.get(m.content_id);
      if (!prev || m.recorded_at > prev.recorded_at) byContent.set(m.content_id, m);
    }
    const latestArr = [...byContent.values()];
    const sum = (k: 'impressions' | 'likes' | 'comments' | 'shares' | 'followers_gained') => latestArr.reduce((s, m) => s + m[k], 0);
    const impressions = sum('impressions');
    const engagements = sum('likes') + sum('comments') + sum('shares');
    return c.json({
      contents_with_data: latestArr.filter((m) => m.impressions > 0).length,
      records_total: allMetrics.length,
      total_impressions: impressions,
      total_engagements: engagements,
      avg_engagement_rate: impressions > 0 ? engagements / impressions : 0,
      total_likes: sum('likes'),
      total_comments: sum('comments'),
      total_shares: sum('shares'),
      total_followers_gained: sum('followers_gained'),
    });
  })
  // 总览：内容/素材/发布概况 + 全部内容的最新数据汇总
  .get('/overview', async (c) => {
    const contents = await db.select().from(contentItems).orderBy(desc(contentItems.created_at));
    const assetRows = await db.select().from(assets).where(eq(assets.is_trashed, false));
    const allMetrics = await db.select().from(contentMetrics);
    const byContent = new Map<string, typeof contentMetrics.$inferSelect>();
    for (const m of allMetrics) {
      const prev = byContent.get(m.content_id);
      if (!prev || m.recorded_at > prev.recorded_at) byContent.set(m.content_id, m);
    }
    const latestArr = [...byContent.values()];
    const sum = (k: 'impressions' | 'likes' | 'comments' | 'shares' | 'followers_gained') => latestArr.reduce((s, m) => s + m[k], 0);
    const withData = latestArr.filter((m) => m.impressions > 0).length;
    const totalEngagements = sum('likes') + sum('comments') + sum('shares');
    const impressions = sum('impressions');
    const statusCounts: Record<string, number> = {};
    for (const ct of contents) statusCounts[ct.status] = (statusCounts[ct.status] || 0) + 1;
    return c.json({
      contents_total: contents.length,
      status_counts: statusCounts,
      assets_total: assetRows.length,
      metrics: {
        contents_with_data: withData,
        total_impressions: impressions,
        total_engagements: totalEngagements,
        avg_engagement_rate: impressions > 0 ? totalEngagements / impressions : 0,
        total_likes: sum('likes'),
        total_comments: sum('comments'),
        total_shares: sum('shares'),
        total_followers_gained: sum('followers_gained'),
      },
    });
  })
  // 内容清单 + 最新指标
  .get('/', async (c) => {
    const contents = await db.select().from(contentItems).orderBy(desc(contentItems.created_at));
    const allMetrics = await db.select().from(contentMetrics);
    const byContent = new Map<string, typeof contentMetrics.$inferSelect>();
    for (const m of allMetrics) {
      const prev = byContent.get(m.content_id);
      if (!prev || m.recorded_at > prev.recorded_at) byContent.set(m.content_id, m);
    }
    return c.json(contents.map((ct) => {
      const m = byContent.get(ct.id) ?? null;
      const er = m && m.impressions > 0 ? (m.likes + m.comments + m.shares) / m.impressions : null;
      return {
        id: ct.id, title: ct.title, status: ct.status,
        platforms: ct.platforms ?? [], topic: ct.topic, created_at: ct.created_at,
        published: ct.status === 'published',
        metrics: m ? {
          impressions: m.impressions, likes: m.likes, comments: m.comments,
          shares: m.shares, followers_gained: m.followers_gained,
          engagement_rate: er, recorded_at: m.recorded_at,
        } : null,
      };
    }));
  })
  // 单条详情：全量趋势 + 建议
  .get('/:id', async (c) => {
    const id = c.req.param('id');
    if (!UUID_RE.test(id)) return c.json({ error: '内容 id 格式不正确（需为 uuid）' }, 400);
    const [ct] = await db.select().from(contentItems).where(eq(contentItems.id, id)).limit(1);
    if (!ct) return c.json({ error: '内容不存在' }, 404);
    const trend = await db.select().from(contentMetrics)
      .where(eq(contentMetrics.content_id, id))
      .orderBy(desc(contentMetrics.recorded_at));
    const latest = trend[0] ?? null;
    return c.json({
      content: { id: ct.id, title: ct.title, status: ct.status, platforms: ct.platforms, topic: ct.topic, body: ct.body, created_at: ct.created_at },
      trend: trend.map((m) => ({ id: m.id, platform: m.platform, recorded_at: m.recorded_at, impressions: m.impressions, likes: m.likes, comments: m.comments, shares: m.shares, followers_gained: m.followers_gained })),
      latest: latest ? {
        impressions: latest.impressions, likes: latest.likes, comments: latest.comments,
        shares: latest.shares, followers_gained: latest.followers_gained,
        engagement_rate: latest.impressions > 0 ? (latest.likes + latest.comments + latest.shares) / latest.impressions : null,
      } : null,
      suggestions: buildSuggestions(latest),
    });
  })
  // 导入/回填一组指标
  .post('/import', requirePermission('create'), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const items = Array.isArray(body.items) ? body.items : [body];
    if (!items.length) return c.json({ error: '缺少导入数据' }, 400);
    const inserted = [];
    for (const it of items) {
      const content_id = String(it.content_id || '').trim();
      if (!content_id) continue;
      const [ct] = await db.select().from(contentItems).where(eq(contentItems.id, content_id)).limit(1);
      if (!ct) continue;
      const rec = await db.insert(contentMetrics).values({
        content_id,
        platform: String(it.platform || 'xiaohongshu'),
        impressions: Math.max(0, Number(it.impressions) || 0),
        likes: Math.max(0, Number(it.likes) || 0),
        comments: Math.max(0, Number(it.comments) || 0),
        shares: Math.max(0, Number(it.shares) || 0),
        followers_gained: Number(it.followers_gained) || 0,
        recorded_at: it.recorded_at ? new Date(it.recorded_at) : new Date(),
      }).returning();
      inserted.push(rec[0]);
    }
    if (!inserted.length) return c.json({ error: '没有可导入的有效内容（请检查 content_id）' }, 400);
    return c.json({ ok: true, inserted: inserted.length }, 201);
  });
