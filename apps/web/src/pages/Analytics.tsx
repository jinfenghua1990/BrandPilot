import { useEffect, useState } from 'react';
import { api } from '../api';
import { useStore } from '../store';

const STATUS_LABELS: Record<string, string> = {
  draft: '草稿', generating: '生成中', review: '待审核', approved: '已批准',
  scheduled: '已排期', publishing: '发布中', published: '已发布', failed: '异常',
};
const PLATFORM_LABELS: Record<string, string> = { xiaohongshu: '小红书', wechat_public: '公众号', douyin: '抖音' };

export function Analytics() {
  const { me } = useStore() as any;
  const role = me?.role || '';
  const canWrite = ['owner', 'admin', 'editor'].includes(role);
  const [list, setList] = useState<any[]>([]);
  const [detail, setDetail] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 导入表单
  const [impContent, setImpContent] = useState('');
  const [impPlatform, setImpPlatform] = useState('xiaohongshu');
  const [imp, setImp] = useState({ impressions: '', likes: '', comments: '', shares: '', followers: '' });
  const [saving, setSaving] = useState(false);

  const loadList = () => api.listContentMetrics().then(setList).catch((e) => setErr(e.message));
  useEffect(() => { loadList(); }, []);

  const openDetail = (id: string) => {
    api.contentMetricDetail(id).then(setDetail).catch((e) => setErr(e.message));
  };
  const flash = (msg: string) => { setNotice(msg); setTimeout(() => setNotice(null), 3000); };

  const submit = async () => {
    if (!impContent) return flash('请先选择内容');
    setSaving(true);
    try {
      await api.importMetrics([{
        content_id: impContent, platform: impPlatform,
        impressions: imp.impressions || 0, likes: imp.likes || 0, comments: imp.comments || 0,
        shares: imp.shares || 0, followers_gained: imp.followers || 0,
      }]);
      flash('已导入该内容的平台数据');
      setImp({ impressions: '', likes: '', comments: '', shares: '', followers: '' });
      if (detail && detail.content) {
        openDetail(detail.content.id);
      }
      await loadList();
    } catch (e: any) { flash(e.message); }
    finally { setSaving(false); }
  };

  // 详情视图
  if (detail) {
    const { content, latest, trend, suggestions } = detail;
    const fmt = (n: number | null | undefined) => (n == null ? '—' : (n as number).toLocaleString());
    const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
    const maxImp = Math.max(1, ...(trend || []).map((t: any) => t.impressions || 0));
    return (
      <div className="stage-page">
        <div className="page-subhead">
          <button className="btn btn-sm" onClick={() => setDetail(null)}>← 返回列表</button>
          {notice && <span className="notice info" style={{ margin: 0 }}>{notice}</span>}
        </div>

        <div className="form-card">
          <div className="form-card-title">{content.title}</div>
          <div className="detail-meta-row">
            <span className={`st-tag st-${content.status}`}>{STATUS_LABELS[content.status] || content.status}</span>
            <span>{(content.platforms || []).map((p: string) => PLATFORM_LABELS[p] || p).join(' / ') || '未指定渠道'}</span>
            {content.topic && <span className="mono">主题：{content.topic}</span>}
          </div>
          <div className="kpi-row" style={{ marginTop: 12 }}>
            <div className="kpi-card"><span className="kpi-label">曝光</span><b className="kpi-num">{fmt(latest?.impressions)}</b></div>
            <div className="kpi-card"><span className="kpi-label">点赞</span><b className="kpi-num">{fmt(latest?.likes)}</b></div>
            <div className="kpi-card"><span className="kpi-label">评论</span><b className="kpi-num">{fmt(latest?.comments)}</b></div>
            <div className="kpi-card"><span className="kpi-label">分享</span><b className="kpi-num">{fmt(latest?.shares)}</b></div>
            <div className="kpi-card"><span className="kpi-label">涨粉</span><b className="kpi-num">{fmt(latest?.followers_gained)}</b></div>
            <div className="kpi-card"><span className="kpi-label">互动率</span><b className="kpi-num">{pct(latest?.engagement_rate)}</b></div>
          </div>
        </div>

        <div className="overview-grid">
          <div className="form-card">
            <div className="form-card-title">数据趋势（每次回填一条）</div>
            {!trend || trend.length === 0 ? <div className="empty-inline">还没有平台数据。使用右侧表单导入。绝不虚构数据。</div> : (
              <div className="trend-list">
                {trend.map((t: any) => (
                  <div className="trend-item" key={t.id}>
                    <span className="trend-date">{new Date(t.recorded_at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
                    <span className="trend-bar"><i style={{ width: `${Math.max(3, (t.impressions / maxImp) * 100)}%` }} title={`曝光 ${t.impressions}`} /></span>
                    <span className="trend-num">{t.impressions.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="form-card">
            <div className="form-card-title">AI 操作建议</div>
            <div className="suggest-list">
              {(suggestions || []).map((s: any, i: number) => (
                <div className={`suggest s-${s.level}`} key={i}>
                  <span className="suggest-dot" />{s.text}
                </div>
              ))}
            </div>
          </div>
        </div>

        {canWrite && (
          <div className="form-card">
            <div className="form-card-title">回填/导入平台数据</div>
            <div className="account-add">
              <div className="form-row">
                <label className="field-label">平台</label>
                <select value={impPlatform} onChange={(e) => setImpPlatform(e.target.value)}>
                  <option value="xiaohongshu">小红书</option><option value="wechat_public">公众号</option><option value="douyin">抖音</option>
                </select>
              </div>
              <div className="form-row"><label className="field-label">曝光</label><input type="number" min="0" value={imp.impressions} onChange={(e) => setImp({ ...imp, impressions: e.target.value })} placeholder="0" /></div>
              <div className="form-row"><label className="field-label">点赞</label><input type="number" min="0" value={imp.likes} onChange={(e) => setImp({ ...imp, likes: e.target.value })} placeholder="0" /></div>
              <div className="form-row"><label className="field-label">评论</label><input type="number" min="0" value={imp.comments} onChange={(e) => setImp({ ...imp, comments: e.target.value })} placeholder="0" /></div>
              <div className="form-row"><label className="field-label">分享</label><input type="number" min="0" value={imp.shares} onChange={(e) => setImp({ ...imp, shares: e.target.value })} placeholder="0" /></div>
              <div className="form-row"><label className="field-label">涨粉</label><input type="number" value={imp.followers} onChange={(e) => setImp({ ...imp, followers: e.target.value })} placeholder="可负" /></div>
              <button className="btn btn-primary" onClick={submit} disabled={saving}>{saving ? '保存中…' : '导入'}</button>
            </div>
          </div>
        )}
        {err && <div className="notice error">{err}</div>}
      </div>
    );
  }

  // 列表视图
  return (
    <div className="stage-page">
      <div className="page-subhead"><span className="stage-hint">单条内容的平台表现与操作建议。选择内容查看详情、回填数据。</span></div>
      {notice && <div className="notice info">{notice}</div>}
      {err && <div className="notice error">{err}</div>}

      <div className="form-card">
        <div className="form-card-title">内容数据（{list.length} 条）</div>
        {list.length === 0 ? <div className="empty-inline">暂无内容，先到工作台创建内容。</div> : (
          <div className="content-table analytics-table">
            <div className="table-header">
              <span className="col-title">标题</span><span className="col-platform">渠道</span>
              <span className="col-status">状态</span><span className="col-num">曝光</span><span className="col-num">点赞</span>
              <span className="col-num">互动率</span><span className="col-actions">操作</span>
            </div>
            {list.map((c) => (
              <div className="table-row" key={c.id}>
                <span className="col-title" title={c.title}>{c.title}</span>
                <span className="col-platform">{(c.platforms || []).map((p: string) => PLATFORM_LABELS[p] || p).join(', ') || '未指定'}</span>
                <span className="col-status"><span className={`st-tag st-${c.status}`}>{STATUS_LABELS[c.status] || c.status}</span></span>
                <span className="col-num">{c.metrics ? c.metrics.impressions.toLocaleString() : '—'}</span>
                <span className="col-num">{c.metrics ? c.metrics.likes.toLocaleString() : '—'}</span>
                <span className="col-num">{c.metrics?.engagement_rate != null ? `${(c.metrics.engagement_rate * 100).toFixed(1)}%` : '—'}</span>
                <span className="col-actions">
                  <button className="btn btn-sm" onClick={() => openDetail(c.id)}>详情</button>
                  {canWrite && <button className="btn btn-sm" onClick={() => { setImpContent(c.id); openDetail(c.id); }}>分析</button>}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
