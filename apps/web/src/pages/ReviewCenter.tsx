import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { useStore } from '../store';
import {
  REVIEW_LABELS, REVIEW_STATUS_LABELS, RECOMMEND_LABELS, REVIEW_WEIGHTS_DEFAULT,
} from '../constants';

type Row = any;

export function ReviewCenter() {
  const { brand } = useStore();
  const [queue, setQueue] = useState<Row[]>([]);
  const [reviews, setReviews] = useState<Row[]>([]);
  const [batches, setBatches] = useState<Row[]>([]);
  const [duplicates, setDuplicates] = useState<any>({ groups: [], scanned: 0 });
  const [tab, setTab] = useState<'queue' | 'results' | 'duplicates'>('queue');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [preview, setPreview] = useState<Row | null>(null);
  const [decisionNote, setDecisionNote] = useState('');

  const weights: Record<string, number> = {
    ...REVIEW_WEIGHTS_DEFAULT,
    ...((brand?.review_weights as Record<string, number>) || {}),
  };
  const gateRules: string[] = Array.isArray(brand?.hard_gate_rules) ? brand.hard_gate_rules : [];

  const flash = (type: 'ok' | 'err', msg: string) => {
    setNotice({ type, msg });
    setTimeout(() => setNotice(null), 4000);
  };

  const load = useCallback(async () => {
    if (!brand?.id) return;
    setBusy(true);
    try {
      const [q, r, b, d] = await Promise.all([
        api.reviewQueue(brand.id, statusFilter === 'ALL' ? undefined : statusFilter),
        api.reviewList(brand.id),
        api.reviewBatches(brand.id),
        api.reviewDuplicates(brand.id),
      ]);
      setQueue(q); setReviews(r); setBatches(b); setDuplicates(d);
    } catch (e: any) { flash('err', '加载失败：' + e.message); }
    finally { setBusy(false); }
  }, [brand?.id, statusFilter]);

  useEffect(() => { load(); }, [load]);

  const toggleSel = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const doScore = async () => {
    if (!selected.length) return flash('err', '请先勾选要评分的素材');
    setBusy(true);
    try {
      const res = await api.scoreAssets(selected);
      const ok = res.results.filter((r: any) => r.review).length;
      const fail = res.results.filter((r: any) => r.error).length;
      flash('ok', `评分完成：成功 ${ok} 张${fail ? `，失败 ${fail} 张` : ''}`);
      setSelected([]);
      await load();
    } catch (e: any) { flash('err', '评分失败：' + e.message); }
    finally { setBusy(false); }
  };

  const decide = async (reviewId: string, decision: 'APPROVED' | 'REJECTED', note = '') => {
    try {
      await api.reviewDecision(reviewId, decision, note);
      flash('ok', decision === 'APPROVED' ? '已通过并正式入库' : '已驳回');
      setPreview(null); setDecisionNote('');
      await load();
    } catch (e: any) { flash('err', e.message); }
  };

  const createBatch = async () => {
    if (!brand?.id) return;
    const name = window.prompt('批次名称（如：ALSVID 碳纤维车架 8月第3批）');
    if (!name?.trim()) return;
    try {
      await api.createReviewBatch({ brand_id: brand.id, name: name.trim(), source: 'LOCAL' });
      flash('ok', '批次已创建');
      await load();
    } catch (e: any) { flash('err', e.message); }
  };

  const pendingCount = queue.filter((a) => !a.review).length;
  const shortlistCount = reviews.filter((r) => r.recommendation === 'SHORTLIST' && r.status !== 'REJECTED').length;

  if (!brand) return <div className="loading">加载中…</div>;

  return (
    <div className="review-page">
      <div className="page-header">
        <h1>AI 素材评审中心 · {brand.emoji} {brand.name}</h1>
        <p style={{ margin: '6px 0 0', opacity: 0.7, fontSize: 13 }}>
          本地生成 → 自动归档 → AI 评分 → 人工确认。评分权重与产品真实性硬性闸门按品牌配置。
        </p>
      </div>

      {notice && <div className={`notice ${notice.type === 'ok' ? 'info' : 'error'}`}>{notice.msg}</div>}

      {/* 概览统计 */}
      <div className="stat-grid" style={{ marginBottom: 16 }}>
        <div className="stat-card"><div className="stat-label">待评分素材</div><div className="stat-value">{pendingCount}</div></div>
        <div className="stat-card"><div className="stat-label">已有评审</div><div className="stat-value">{reviews.length}</div></div>
        <div className="stat-card"><div className="stat-label">优质推荐</div><div className="stat-value">{shortlistCount}</div></div>
        <div className="stat-card"><div className="stat-label">重复组</div><div className="stat-value">{duplicates.groups?.length || 0}</div></div>
      </div>

      {/* 评分权重 + 硬性闸门 */}
      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar" />评分模型（{brand.name}）</span>
          <span className="settings-conclusion">总分 = 各维度加权平均；权重可在「系统设置」调整</span>
        </div>
        <div className="form-card">
          <div className="weight-row">
            {Object.keys(REVIEW_LABELS).map((k) => (
              <span key={k} className="weight-chip">{REVIEW_LABELS[k]} <b>{weights[k]}%</b></span>
            ))}
          </div>
          <div className="gate-box">
            <div className="gate-title">⛔ 产品真实性硬性闸门（不可被美观分数覆盖）</div>
            {gateRules.length ? (
              <ul>{gateRules.map((r, i) => <li key={i}>{r}</li>)}</ul>
            ) : <div style={{ opacity: 0.7 }}>未配置专属规则，使用通用结构核对。</div>}
            <div className="gate-note">AI 只能标记嫌疑；若闸门未过，图片即使总分很高也不能直接通过，必须人工复核备注后方可强制通过。</div>
          </div>
        </div>
      </div>

      {/* 标签切换 */}
      <div className="review-tabs">
        <button className={tab === 'queue' ? 'active' : ''} onClick={() => setTab('queue')}>待评素材</button>
        <button className={tab === 'results' ? 'active' : ''} onClick={() => setTab('results')}>评审结果</button>
        <button className={tab === 'duplicates' ? 'active' : ''} onClick={() => setTab('duplicates')}>重复检测</button>
      </div>

      {tab === 'queue' && (
        <div className="form-card">
          <div className="review-toolbar">
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="ALL">全部状态</option>
              <option value="PENDING">待评分</option>
              <option value="AI_SCORED">AI 已评分</option>
              <option value="APPROVED">已通过</option>
              <option value="REJECTED">已驳回</option>
            </select>
            <button className="btn btn-ghost" onClick={createBatch}>+ 新建批次</button>
            <span className="batch-inline-label">已选 <b>{selected.length}</b></span>
            <button className="btn btn-primary" disabled={busy || !selected.length} onClick={doScore}>
              {busy ? '评分中…' : '🔍 AI 评分所选'}
            </button>
            {batches.length > 0 && (
              <select defaultValue="" onChange={(e) => {
                if (!e.target.value) return;
                const b = batches.find((x) => x.id === e.target.value);
                if (b) { setStatusFilter('ALL'); setQueue((prev) => prev); window.alert(`批次「${b.name}」${b.created_at.slice(0, 10)}`); }
              }}>
                <option value="">选择批次查看</option>
                {batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            )}
          </div>
          {queue.length === 0 ? (
            <div className="empty-inline">当前品牌暂无素材。请到「素材同步」扫描本地生成目录导入。</div>
          ) : (
            <div className="review-grid">
              {queue.map((a) => {
                const r = a.review;
                return (
                  <div key={a.id} className={`review-card ${selected.includes(a.id) ? 'selected' : ''}`}>
                    <label className="review-check">
                      <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggleSel(a.id)} />
                    </label>
                    <img src={api.getAssetThumbUrl(a.id)} alt={a.name} onClick={() => setPreview(a)} />
                    <div className="review-card-body">
                      <div className="review-card-name" title={a.name}>{a.name}</div>
                      <div className="review-card-meta">{a.category || '未分类'} · {a.origin}</div>
                      {r ? (
                        <>
                          <div className="score-line"><span>总分</span><b className={r.total_score >= 80 ? 'score-high' : ''}>{r.total_score}</b></div>
                          <div className={`rec-badge rec-${String(r.recommendation).toLowerCase()}`}>{RECOMMEND_LABELS[r.recommendation] || r.recommendation}</div>
                          {!r.hard_gate_passed && <div className="gate-flag">⛔ 闸门未过·需人工</div>}
                          <button className="btn btn-sm btn-ghost" style={{ marginTop: 6 }} onClick={() => setPreview(a)}>查看评分 / 确认</button>
                        </>
                      ) : (
                        <div className="pending-badge">待评分</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'results' && (
        <div className="form-card">
          {reviews.length === 0 ? <div className="empty-inline">暂无评审结果。先在「待评素材」中勾选并运行 AI 评分。</div> : (
            <table className="data-table">
              <thead><tr><th>素材</th><th>总分</th><th>真实性</th><th>品牌一致</th><th>质量</th><th>构图</th><th>平台适配</th><th>闸门</th><th>推荐</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {reviews.map((r) => (
                  <tr key={r.id}>
                    <td><img src={api.getAssetThumbUrl(r.asset_id)} style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 4 }} /> {r.asset?.name || r.asset_id.slice(0, 8)}</td>
                    <td><b>{r.total_score}</b></td>
                    <td>{r.authenticity_score ?? '—'}</td>
                    <td>{r.brand_fit_score ?? '—'}</td>
                    <td>{r.quality_score ?? '—'}</td>
                    <td>{r.composition_score ?? '—'}</td>
                    <td>{r.platform_fit_score ?? '—'}</td>
                    <td>{r.hard_gate_passed ? '✅' : '⛔'}</td>
                    <td>{RECOMMEND_LABELS[r.recommendation] || r.recommendation}</td>
                    <td>{REVIEW_STATUS_LABELS[r.status] || r.status}</td>
                    <td>
                      <button className="btn btn-sm btn-ghost" onClick={() => setPreview({ ...(r.asset || {}), id: r.asset_id, review: r })}>详情</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'duplicates' && (
        <div className="form-card">
          <p style={{ opacity: 0.7, fontSize: 13 }}>基于感知哈希（dHash）检测相似图片，避免重复入库。已扫描 {duplicates.scanned} 张。</p>
          {!duplicates.groups?.length ? <div className="empty-inline">未发现重复图片。</div> : (
            duplicates.groups.map((g: any, i: number) => (
              <div key={i} className="dup-group">
                <div className="dup-title">重复组 {i + 1} · 指纹 {g.fingerprint} · {g.assets.length} 张</div>
                <div className="dup-grid">
                  {g.assets.map((a: any) => (
                    <div key={a.id} className="dup-item">
                      <img src={api.getAssetThumbUrl(a.id)} alt={a.name} />
                      <span title={a.name}>{a.name.slice(0, 18)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* 详情 / 人工确认弹窗 */}
      {preview && (
        <div className="modal-overlay" onClick={() => setPreview(null)}>
          <div className="modal centered" style={{ maxWidth: 860 }} onClick={(e) => e.stopPropagation()}>
            <div className="review-detail">
              <div className="review-detail-img">
                <img src={api.getAssetThumbUrl(preview.id)} alt={preview.name} />
              </div>
              <div className="review-detail-info">
                <h3>{preview.name}</h3>
                {preview.review ? (
                  <>
                    <div className="score-total">总分 <b>{preview.review.total_score}</b> · {RECOMMEND_LABELS[preview.review.recommendation] || preview.review.recommendation}</div>
                    <div className="score-bars">
                      {(Object.keys(REVIEW_LABELS)).map((k) => {
                        const map: Record<string, string> = { authenticity: 'authenticity_score', brand_fit: 'brand_fit_score', quality: 'quality_score', composition: 'composition_score', platform_fit: 'platform_fit_score' };
                        const v = preview.review[map[k]];
                        return (
                          <div key={k} className="score-bar-row">
                            <span className="score-bar-label">{REVIEW_LABELS[k]} <small>{weights[k]}%</small></span>
                            <div className="score-bar-track"><div className="score-bar-fill" style={{ width: `${v ?? 0}%` }} /></div>
                            <span className="score-bar-val">{v ?? '—'}</span>
                          </div>
                        );
                      })}
                    </div>
                    <div className="reason-box"><b>AI 评语：</b>{preview.review.ai_reasoning || '（无）'}</div>
                    <div className={`gate-box ${preview.review.hard_gate_passed ? 'gate-ok' : 'gate-fail'}`}>
                      <div className="gate-title">{preview.review.hard_gate_passed ? '✅ 产品真实性闸门通过' : '⛔ 产品真实性闸门未通过'}</div>
                      <div>{preview.review.hard_gate_reason || '无异常标记。'}</div>
                    </div>
                    {preview.review.reviewer_note && <div className="reason-box"><b>人工备注：</b>{preview.review.reviewer_note}</div>}
                    {preview.review.status !== 'APPROVED' && preview.review.status !== 'REJECTED' && (
                      <div className="decision-area">
                        <textarea
                          placeholder="人工复核备注（闸门未过时强制通过必填）"
                          value={decisionNote} onChange={(e) => setDecisionNote(e.target.value)}
                          rows={2}
                        />
                        <div className="modal-actions">
                          <button className="btn btn-ghost" onClick={() => decide(preview.review.id, 'REJECTED', decisionNote)}>驳回</button>
                          <button className="btn btn-primary" onClick={() => decide(preview.review.id, 'APPROVED', decisionNote)}>通过并入库</button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="empty-inline">此素材尚未评分。返回「待评素材」勾选后运行 AI 评分。</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
