import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { useStore } from '../store';
import { categoriesOf } from '../constants';

export function SyncCenter() {
  const { brand } = useStore();
  const [jobs, setJobs] = useState<any[]>([]);
  const [sourcePath, setSourcePath] = useState('');
  const [category, setCategory] = useState('');
  const [copyToNas, setCopyToNas] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [result, setResult] = useState<any>(null);

  const categories = categoriesOf(brand);
  const storage = (brand?.storage_config as Record<string, string>) || {};
  const flash = (type: 'ok' | 'err', msg: string) => {
    setNotice({ type, msg });
    setTimeout(() => setNotice(null), 5000);
  };

  const load = useCallback(async () => {
    if (!brand?.id) return;
    try { setJobs(await api.syncJobs(brand.id)); }
    catch (e: any) { flash('err', e.message); }
  }, [brand?.id]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (storage.watch_dir && !sourcePath) setSourcePath(storage.watch_dir);
    if (categories.length && !category) setCategory(categories[0]);
  }, [brand?.id]);

  const runScan = async () => {
    if (!brand?.id) return flash('err', '请先选择品牌');
    if (!sourcePath.trim()) return flash('err', '请填写本地生成目录');
    setBusy(true); setResult(null);
    try {
      const res = await api.syncScan({
        brand_id: brand.id,
        source_path: sourcePath.trim(),
        target_category: category,
        copy_to_nas: copyToNas,
      });
      if (res.error) flash('err', res.error);
      else {
        flash('ok', `同步完成：检测 ${res.detected}，导入 ${res.imported}，去重 ${res.deduped}，失败 ${res.failed}`);
        setResult(res);
      }
      await load();
    } catch (e: any) { flash('err', e.message); }
    finally { setBusy(false); }
  };

  if (!brand) return <div className="loading">加载中…</div>;

  return (
    <div className="sync-page">
      <div className="page-header">
        <h1>素材同步 · {brand.emoji} {brand.name}</h1>
        <p style={{ margin: '6px 0 0', opacity: 0.7, fontSize: 13 }}>
          Mac 本地 AI 生成 → 自动归档到 BrandPilot → 可选同步到 Synology NAS → AI 评审 → 公域分发。
        </p>
      </div>

      {notice && <div className={`notice ${notice.type === 'ok' ? 'info' : 'error'}`}>{notice.msg}</div>}

      {/* 数据流示意 */}
      <div className="pipeline-flow">
        {[
          { icon: '💻', label: 'Mac 本地生成', sub: 'ComfyUI / 本地 AI' },
          { icon: '📥', label: '自动归档', sub: 'SHA-256 去重导入' },
          { icon: '🖥️', label: 'Synology NAS', sub: storage.nas_archive || '未配置归档目录' },
          { icon: '🔍', label: 'AI 评审中心', sub: '评分 + 人工确认' },
          { icon: '📣', label: '公域分发', sub: 'R2 / CDN + 社交平台' },
        ].map((s, i) => (
          <div key={i} className="pipeline-node">
            <div className="pipeline-icon">{s.icon}</div>
            <div className="pipeline-label">{s.label}</div>
            <div className="pipeline-sub">{s.sub}</div>
            {i < 4 && <div className="pipeline-arrow">→</div>}
          </div>
        ))}
      </div>

      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar" />扫描并导入本地生成目录</span>
          <span className="settings-conclusion">仅导入图片/视频；按内容哈希去重，不重复入库</span>
        </div>
        <div className="form-card">
          <div className="sync-form">
            <div className="form-row">
              <label className="field-label">本地工作目录（Mac 绝对路径）</label>
              <input
                value={sourcePath} onChange={(e) => setSourcePath(e.target.value)}
                placeholder={storage.watch_dir || '/Users/gino/Pictures/AI生成/ALSVID'}
              />
              <small style={{ opacity: 0.6 }}>
                品牌配置目录：{storage.watch_dir || '（未配置，可在系统设置填写）'}
              </small>
            </div>
            <div className="form-row">
              <label className="field-label">归入分类</label>
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="form-row">
              <label className="field-label">NAS 归档</label>
              <label className="check-label">
                <input type="checkbox" checked={copyToNas} onChange={(e) => setCopyToNas(e.target.checked)} />
                同步复制一份到 NAS 归档目录
              </label>
              <small style={{ opacity: 0.6 }}>
                归档目录：{storage.nas_archive || '（未配置）'}
                {copyToNas && !storage.nas_archive && ' · ⚠️ 未配置将无法归档'}
              </small>
            </div>
            <button className="btn btn-primary" disabled={busy} onClick={runScan}>
              {busy ? '扫描中…' : '🔄 扫描并导入'}
            </button>
          </div>
          {result && (
            <div className="sync-result">
              <b>导入明细</b>
              <div className="result-summary">
                检测 {result.detected} · 导入 {result.imported} · 去重 {result.deduped} · 失败 {result.failed}
                {result.nas_archived > 0 && ` · NAS 归档 ${result.nas_archived}`}
              </div>
              {result.nas_error && <div className="notice error">{result.nas_error}</div>}
              <div className="result-files">
                {(result.files || []).slice(0, 30).map((f: any, i: number) => (
                  <div key={i} className={`result-file action-${f.action.toLowerCase()}`}>
                    <span>{f.name}</span><span>{f.action}{f.reason ? ` · ${f.reason}` : ''}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar sum-bar-2" />同步历史</span>
          <span className="settings-conclusion">共 {jobs.length} 次任务</span>
        </div>
        <div className="form-card">
          {jobs.length === 0 ? <div className="empty-inline">暂无同步记录。</div> : (
            <table className="data-table">
              <thead><tr><th>时间</th><th>来源目录</th><th>分类</th><th>检测</th><th>导入</th><th>去重</th><th>失败</th><th>状态</th></tr></thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td>{new Date(j.created_at).toLocaleString('zh-CN')}</td>
                    <td title={j.source_path}>{j.source_path.split('/').slice(-2).join('/')}</td>
                    <td>{j.target_category || '未分类'}</td>
                    <td>{j.detected}</td>
                    <td>{j.imported}</td>
                    <td>{j.deduped}</td>
                    <td>{j.failed}</td>
                    <td><span className={`sync-status status-${j.status.toLowerCase()}`}>{j.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
