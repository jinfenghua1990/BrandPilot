import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { getPersistedBrandId, useStore } from './store';
import { Workbench } from './pages/Workbench';
import { Settings } from './pages/Settings';
import { Overview } from './pages/Overview';
import { Analytics } from './pages/Analytics';
import { ReviewCenter } from './pages/ReviewCenter';
import { SyncCenter } from './pages/SyncCenter';
import { ConfirmHost } from './components/ConfirmDialog';

const navigation = [
  { id: 'overview', label: '总览', icon: '📋' },
  { id: 'workbench', label: '工作台', icon: '📊' },
  { id: 'review', label: 'AI 评审中心', icon: '🔍' },
  { id: 'sync', label: '素材同步', icon: '🔄' },
  { id: 'analytics', label: '数据分析', icon: '📈' },
  { id: 'settings', label: '系统设置', icon: '⚙️' },
] as const;

export function App() {
  const { view, setView, brand, brands, setBrand, setBrands, setAssets, setContents, setPublishJobs, theme } = useStore();
  // 登录门：null=校验中，false=未认证（显示登录表单），true=已认证
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    api.me().then(() => setAuthed(true)).catch(() => setAuthed(false));
  }, []);

  // 加载品牌列表一次；优先恢复上次选中的品牌，否则用第一个
  useEffect(() => {
    if (!authed) return;
    api.listBrands().then((list) => {
      setBrands(list);
      if (!list.length) return;
      const persisted = getPersistedBrandId();
      const chosen = list.find((b) => b.id === persisted) || list[0];
      setBrand(chosen);
    }).catch(console.error);
  }, [authed, setBrands, setBrand]);

  // 按当前品牌加载隔离数据
  const loadBrandData = useCallback(() => {
    if (!brand?.id) return;
    const id = brand.id;
    api.listAssets(id).then(setAssets).catch(console.error);
    api.listContents({ brand_id: id }).then(setContents).catch(console.error);
    api.listPublishJobs(id).then(setPublishJobs).catch(console.error);
  }, [brand?.id, setAssets, setContents, setPublishJobs]);

  useEffect(() => { loadBrandData(); }, [loadBrandData]);

  const switchBrand = (id: string) => {
    const next = brands.find((b) => b.id === id);
    if (next) setBrand(next);
  };

  if (authed === null) {
    return <div className={`app theme-${theme}`}><div className="loading">正在校验登录状态…</div></div>;
  }
  if (!authed) return <div className={`app theme-${theme}`}><LoginGate onOk={() => setAuthed(true)} /></div>;

  const renderPage = () => {
    switch (view) {
      case 'overview': return <Overview />;
      case 'workbench': return <Workbench />;
      case 'review': return <ReviewCenter />;
      case 'sync': return <SyncCenter />;
      case 'analytics': return <Analytics />;
      case 'settings': return <Settings />;
      default: return <Workbench />;
    }
  };

  return (
    <div className={`app theme-${theme}`}>
      <aside className="side-bar">
        <div className="side-brand">
          <span className="logo">BrandPilot</span>
          <span className="subtitle">多品牌 AI 内容生产与分发</span>
        </div>
        {/* 品牌切换器：同一套七阶段工作流，不同品牌数据完全隔离 */}
        <div className="brand-switcher" style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
          <div className="field-label" style={{ marginBottom: 6, fontSize: 11, opacity: 0.7 }}>当前品牌工作空间</div>
          <select value={brand?.id || ''} onChange={(e) => switchBrand(e.target.value)} style={{ width: '100%' }}>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>{b.emoji || '🏷️'} {b.name}</option>
            ))}
          </select>
          {brand?.industry && <div style={{ fontSize: 11, opacity: 0.6, marginTop: 6 }}>{brand.industry}</div>}
        </div>
        <nav className="side-nav">
          {navigation.map((n) => (
            <button key={n.id} className={`nav-btn ${view === n.id ? 'active' : ''}`} onClick={() => setView(n.id)}>
              <span className="nav-icon">{n.icon}</span>
              <span className="nav-label">{n.label}</span>
            </button>
          ))}
        </nav>
      </aside>
      <main className="main-content">{renderPage()}</main>
      <ConfirmHost />
    </div>
  );
}

/** 显式登录门：密码来自服务端 ADMIN_PASSWORD（无默认回退，失败 5 次限流 5 分钟）。 */
function LoginGate({ onOk }: { onOk: () => void }) {
  const [pwd, setPwd] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!pwd) return setErr('请输入访问密码');
    setBusy(true); setErr('');
    try { await api.login(pwd); onOk(); }
    catch (e: any) { setErr(e?.message || '登录失败'); }
    finally { setBusy(false); }
  };
  return (
    <div className="app" style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}>
      <div className="modal centered" style={{ position: 'static', maxWidth: 380, width: '92%' }}>
        <h2 style={{ marginTop: 0 }}>BrandPilot 登录</h2>
        <div className="form-row">
          <label className="field-label">访问密码</label>
          <input
            type="password" value={pwd} autoFocus
            onChange={(e) => setPwd(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            placeholder="服务端 ADMIN_PASSWORD"
          />
        </div>
        {err && <div className="notice error">{err}</div>}
        <div className="modal-actions">
          <button className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? '登录中…' : '登录'}</button>
        </div>
      </div>
    </div>
  );
}
