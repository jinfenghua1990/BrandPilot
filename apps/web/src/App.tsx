import { useEffect, useState } from 'react';
import { api } from './api';
import { useStore } from './store';
import { Workbench } from './pages/Workbench';
import { Settings } from './pages/Settings';
import { Overview } from './pages/Overview';
import { Analytics } from './pages/Analytics';
import { ConfirmHost } from './components/ConfirmDialog';

const navigation = [
  { id: 'overview', label: '总览', icon: '📋' },
  { id: 'workbench', label: '工作台', icon: '📊' },
  { id: 'analytics', label: '数据分析', icon: '📈' },
  { id: 'settings', label: '系统设置', icon: '⚙️' },
] as const;

export function App() {
  const { view, setView, setBrand, setAssets, setContents, setPublishJobs, theme } = useStore();
  // 登录门：null=校验中，false=未认证（显示登录表单），true=已认证
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    api.me().then(() => setAuthed(true)).catch(() => setAuthed(false));
  }, []);

  useEffect(() => {
    if (!authed) return;
    api.listBrands().then((brands) => { if (brands.length > 0) setBrand(brands[0]); }).catch(console.error);
    api.listAssets().then(setAssets).catch(console.error);
    api.listContents().then(setContents).catch(console.error);
    api.listPublishJobs().then(setPublishJobs).catch(console.error);
  }, [authed, setBrand, setAssets, setContents, setPublishJobs]);

  if (authed === null) {
    return <div className={`app theme-${theme}`}><div className="loading">正在校验登录状态…</div></div>;
  }
  if (!authed) return <div className={`app theme-${theme}`}><LoginGate onOk={() => setAuthed(true)} /></div>;

  const renderPage = () => {
    switch (view) {
      case 'overview': return <Overview />;
      case 'workbench': return <Workbench />;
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
          <span className="subtitle">品牌自动化软文推广</span>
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
