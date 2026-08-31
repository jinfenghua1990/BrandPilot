import { useEffect, useState } from 'react';
import { api } from '../api';
import { confirmDialog } from '../components/ConfirmDialog';
import { useStore } from '../store';

const PLATFORM_LABELS: Record<string, string> = {
  xiaohongshu: '小红书',
  wechat_public: '公众号',
  douyin: '抖音',
};

export function Settings() {
  const { brand, setBrand } = useStore();
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [strategy, setStrategy] = useState('');
  const [tone, setTone] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [accountPlatform, setAccountPlatform] = useState('xiaohongshu');
  const [accountName, setAccountName] = useState('');
  const [cookieStorePath, setCookieStorePath] = useState('');

  useEffect(() => {
    if (brand) {
      setName(brand.name || '');
      setIndustry(brand.industry || '');
      setStrategy(brand.strategy || '');
      setTone(brand.tone || '');
    }
  }, [brand]);

  useEffect(() => {
    if (brand) api.listAccounts(brand.id).then(setAccounts).catch(console.error);
  }, [brand]);

  const flash = (type: 'ok' | 'err', msg: string) => {
    setNotice({ type, msg });
    setTimeout(() => setNotice(null), 3500);
  };

  const handleSave = async () => {
    if (!brand || !name) return flash('err', '请输入品牌名称');
    setSaving(true);
    try {
      await api.updateBrand(brand.id, { name, industry, strategy, tone });
      const brands = await api.listBrands();
      if (brands.length > 0) setBrand(brands[0]);
      flash('ok', '品牌信息已保存');
    } catch (e: any) { flash('err', '保存失败: ' + e.message); }
    finally { setSaving(false); }
  };

  const addAccount = async () => {
    if (!brand || !accountName.trim()) return flash('err', '请输入账号名称');
    try {
      const account = await api.createAccount(brand.id, { platform: accountPlatform, account_name: accountName.trim(), cookie_store_path: cookieStorePath.trim() });
      setAccounts((prev) => [...prev, account]);
      setAccountName(''); setCookieStorePath('');
      flash('ok', `已添加发布账号：${PLATFORM_LABELS[accountPlatform] || accountPlatform} · ${accountName.trim()}`);
    } catch (e: any) { flash('err', '保存账号失败: ' + e.message); }
  };

  const removeAccount = async (id: string) => {
    if (!brand || !(await confirmDialog({ title: '删除发布账号', danger: true, message: '确定删除这个发布账号配置？' }))) return;
    try {
      await api.deleteAccount(brand.id, id);
      setAccounts((prev) => prev.filter((a) => a.id !== id));
      flash('ok', '发布账号已删除');
    } catch (e: any) { flash('err', '删除失败: ' + e.message); }
  };

  if (!brand) return <div className="loading">加载中...</div>;

  return (
    <div className="settings-page">
      <div className="page-header"><h1>系统设置</h1></div>

      {notice && <div className={`notice ${notice.type === 'ok' ? 'info' : 'error'}`}>{notice.msg}</div>}

      {/* 品牌信息 */}
      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar" />品牌信息</span>
          <span className="settings-conclusion">AI 创作的品牌人设依据</span>
        </div>
        <div className="form-card">
          <div className="settings-grid">
            <div className="form-row">
              <label className="field-label">品牌名称</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="如：卖咖啡的熊" />
            </div>
            <div className="form-row">
              <label className="field-label">所属行业</label>
              <input value={industry} onChange={(e) => setIndustry(e.target.value)} placeholder="如：食品饮料" />
            </div>
            <div className="form-row">
              <label className="field-label">口吻风格</label>
              <input value={tone} onChange={(e) => setTone(e.target.value)} placeholder="如：温暖、专业" />
            </div>
            <div className="form-row">
              <label className="field-label">品牌策略定位</label>
              <input value={strategy} onChange={(e) => setStrategy(e.target.value)} placeholder="如：精品咖啡品牌" />
            </div>
          </div>
          <div className="settings-actions">
            <button className="btn btn-primary" onClick={handleSave} disabled={saving || !name}>
              {saving ? '保存中…' : '保存品牌信息'}
            </button>
          </div>
        </div>
      </div>

      {/* 发布账号 */}
      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar sum-bar-2" />发布账号</span>
          <span className="settings-conclusion">已配置 <b>{accounts.length}</b> 个账号</span>
        </div>

        <div className="form-card">
          <div className="form-card-title">添加发布账号</div>
          <div className="account-add">
            <div className="form-row">
              <label className="field-label">平台</label>
              <select value={accountPlatform} onChange={(e) => setAccountPlatform(e.target.value)}>
                <option value="xiaohongshu">小红书</option>
                <option value="wechat_public">公众号</option>
                <option value="douyin">抖音</option>
              </select>
            </div>
            <div className="form-row">
              <label className="field-label">账号名称</label>
              <input value={accountName} onChange={(e) => setAccountName(e.target.value)} placeholder="例如：品牌官方号" />
            </div>
            <div className="form-row">
              <label className="field-label">登录态文件（可选）</label>
              <input value={cookieStorePath} onChange={(e) => setCookieStorePath(e.target.value)} placeholder="Playwright JSON 文件绝对路径" />
            </div>
            <button className="btn btn-primary" onClick={addAccount} disabled={!accountName.trim()}>添加账号</button>
          </div>
        </div>

        <div className="form-card">
          <div className="form-card-title">已配置账号</div>
          {accounts.length === 0 ? (
            <div className="empty-inline">尚未配置发布账号。发布前需要先登录并保存对应平台的登录态文件。</div>
          ) : (
            <div className="acc-list">
              {accounts.map((a: any) => (
                <div className="acc-item" key={a.id}>
                  <span className="acc-platform">{PLATFORM_LABELS[a.platform] || a.platform}</span>
                  <span className="acc-name">{a.account_name}</span>
                  <span className={`acc-status ${a.cookie_store_path ? 'ok' : 'none'}`}>
                    <i className="dot" />{a.cookie_store_path ? '登录态已配置' : '未配置登录态'}
                  </span>
                  <button className="btn btn-sm btn-ghost danger" onClick={() => removeAccount(a.id)}>删除</button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
