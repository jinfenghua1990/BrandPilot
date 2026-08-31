import { useEffect, useState } from 'react';
import { api } from '../api';
import { useStore } from '../store';

const STATUS_LABELS: Record<string, string> = {
  draft: '草稿', generating: '生成中', review: '待审核', approved: '已批准',
  scheduled: '已排期', publishing: '发布中', published: '已发布', failed: '异常',
};
const PIPELINE_ORDER = ['draft', 'generating', 'review', 'approved', 'scheduled', 'publishing', 'published', 'failed'];

export function Overview() {
  const { setView } = useStore();
  const [data, setData] = useState<any>(null);
  const [contents, setContents] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);

  const load = () => {
    api.metricsOverview().then(setData).catch((e) => setErr(e.message));
    api.listContentMetrics().then(setContents).catch((e) => setErr(e.message));
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { const t = setInterval(load, 30000); return () => clearInterval(t); }, []);

  if (!data) return <div className="loading">总览加载中…</div>;

  const m = data.metrics || {};
  const er = m.avg_engagement_rate || 0;
  const pipeline = PIPELINE_ORDER
    .map((s) => ({ status: s, count: (data.status_counts || {})[s] || 0 }))
    .filter((x) => x.count > 0);
  const pipelineTotal = pipeline.reduce((s, x) => s + x.count, 0);

  return (
    <div className="stage-page">
      <div className="page-subhead"><span className="stage-hint">品牌内容与素材的总览：进展、清单、数据概况。指标来自各平台真实回填，未回填不虚构。</span></div>

      {/* KPI 行 */}
      <div className="kpi-row">
        <div className="kpi-card"><span className="kpi-label">内容总数</span><b className="kpi-num">{data.contents_total?.toLocaleString?.() ?? data.contents_total}</b><span className="kpi-sub">{pipelineTotal > 0 ? `含 ${pipelineTotal} 个进行中` : '暂无在途'}</span></div>
        <div className="kpi-card"><span className="kpi-label">素材总数</span><b className="kpi-num">{data.assets_total?.toLocaleString?.() ?? data.assets_total}</b><span className="kpi-sub">AI 素材库 + 上传</span></div>
        <div className="kpi-card"><span className="kpi-label">有数据内容</span><b className="kpi-num">{(m.contents_with_data ?? 0).toLocaleString?.() ?? 0}</b><span className="kpi-sub">已回填平台数据</span></div>
        <div className="kpi-card"><span className="kpi-label">平均互动率</span><b className="kpi-num">{(er * 100).toFixed(1)}%</b><span className="kpi-sub">{m.total_engagements ?? 0} 次互动 / {m.total_impressions ?? 0} 曝光</span></div>
      </div>

      <div className="overview-grid">
        {/* 流程进展 */}
        <div className="form-card">
          <div className="form-card-title">流程进展</div>
          {pipeline.length === 0 ? <div className="empty-inline">还没有内容。去「工作台 → ② 内容创作」新建任务。</div> : (
            <div className="pipeline">
              {pipeline.map((x) => (
                <div className="pl-item" key={x.status}>
                  <span className="pl-label">{STATUS_LABELS[x.status] || x.status}</span>
                  <span className="pl-bar"><i style={{ width: pipelineTotal ? `${(x.count / pipelineTotal) * 100}%` : '0%' }} /></span>
                  <b className="pl-count">{x.count}</b>
                </div>
              ))}
            </div>
          )}
          <button className="btn btn-sm" onClick={() => setView('workbench')}>去工作台继续流程 →</button>
        </div>

        {/* 数据概况 */}
        <div className="form-card">
          <div className="form-card-title">数据概况</div>
          <div className="metric-table">
            <div className="mt-row"><span>总曝光</span><b>{(m.total_impressions ?? 0).toLocaleString?.() ?? 0}</b></div>
            <div className="mt-row"><span>总互动</span><b>{(m.total_engagements ?? 0).toLocaleString?.() ?? 0}</b></div>
            <div className="mt-row"><span>点赞</span><b>{(m.total_likes ?? 0).toLocaleString?.() ?? 0}</b></div>
            <div className="mt-row"><span>评论</span><b>{(m.total_comments ?? 0).toLocaleString?.() ?? 0}</b></div>
            <div className="mt-row"><span>分享</span><b>{(m.total_shares ?? 0).toLocaleString?.() ?? 0}</b></div>
            <div className="mt-row"><span>涨粉</span><b>{(m.total_followers_gained ?? 0).toLocaleString?.() ?? 0}</b></div>
          </div>
          <button className="btn btn-sm" onClick={() => setView('analytics')}>查看数据明细 →</button>
        </div>
      </div>

      {/* 最近内容清单 */}
      <div className="form-card">
        <div className="form-card-title">最近内容清单</div>
        {contents.length === 0 ? <div className="empty-inline">暂无内容</div> : (
          <div className="content-table">
            <div className="table-header">
              <span className="col-title">标题</span><span className="col-platform">渠道</span>
              <span className="col-status">状态</span><span className="col-num">曝光</span><span className="col-num">互动率</span><span className="col-actions">操作</span>
            </div>
            {contents.slice(0, 8).map((c) => (
              <div className="table-row" key={c.id}>
                <span className="col-title" title={c.title}>{c.title}</span>
                <span className="col-platform">{(c.platforms || []).join(', ') || '未指定'}</span>
                <span className="col-status"><span className={`st-tag st-${c.status}`}>{STATUS_LABELS[c.status] || c.status}</span></span>
                <span className="col-num">{c.metrics ? c.metrics.impressions.toLocaleString() : '—'}</span>
                <span className="col-num">{c.metrics?.engagement_rate != null ? `${(c.metrics.engagement_rate * 100).toFixed(1)}%` : '—'}</span>
                <span className="col-actions"><button className="btn btn-sm" onClick={() => setView('analytics')}>数据分析</button></span>
              </div>
            ))}
          </div>
        )}
        {err && <div className="notice error" style={{ marginTop: 8 }}>{err}</div>}
      </div>
    </div>
  );
}
