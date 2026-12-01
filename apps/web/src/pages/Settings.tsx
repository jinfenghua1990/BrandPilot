import { useEffect, useState } from 'react';
import { api } from '../api';
import { confirmDialog } from '../components/ConfirmDialog';
import { useStore } from '../store';
import { CHANNELS, REVIEW_LABELS, REVIEW_WEIGHTS_DEFAULT } from '../constants';

const PLATFORM_LABELS: Record<string, string> = Object.fromEntries(CHANNELS.map((c) => [c.id, c.label]));

type Category = { name: string; desc?: string; usage?: string };

export function Settings() {
  const { brand, brands, setBrand, setBrands } = useStore();
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [strategy, setStrategy] = useState('');
  const [tone, setTone] = useState('');
  const [emoji, setEmoji] = useState('');
  const [accent, setAccent] = useState('#6c5ce7');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [accountPlatform, setAccountPlatform] = useState('xiaohongshu');
  const [accountName, setAccountName] = useState('');
  const [cookieStorePath, setCookieStorePath] = useState('');

  // 分类体系
  const [categories, setCategories] = useState<Category[]>([]);
  const [newCat, setNewCat] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [newCatUsage, setNewCatUsage] = useState('BOTH');
  // 存储路径
  const [watchDir, setWatchDir] = useState('');
  const [nasArchive, setNasArchive] = useState('');
  const [r2Prefix, setR2Prefix] = useState('');
  // 评分权重
  const [weights, setWeights] = useState<Record<string, number>>({ ...REVIEW_WEIGHTS_DEFAULT });
  const [gateRules, setGateRules] = useState<string[]>([]);
  const [newRule, setNewRule] = useState('');

  useEffect(() => {
    if (!brand) return;
    setName(brand.name || '');
    setIndustry(brand.industry || '');
    setStrategy(brand.strategy || '');
    setTone(brand.tone || '');
    setEmoji(brand.emoji || '🏷️');
    setAccent(brand.accent || '#6c5ce7');
    setCategories(Array.isArray(brand.categories) ? brand.categories : []);
    const st = (brand.storage_config as Record<string, string>) || {};
    setWatchDir(st.watch_dir || ''); setNasArchive(st.nas_archive || ''); setR2Prefix(st.r2_prefix || '');
    setWeights({ ...REVIEW_WEIGHTS_DEFAULT, ...((brand.review_weights as Record<string, number>) || {}) });
    setGateRules(Array.isArray(brand.hard_gate_rules) ? brand.hard_gate_rules : []);
  }, [brand]);

  useEffect(() => {
    if (brand) api.listAccounts(brand.id).then(setAccounts).catch(console.error);
  }, [brand]);

  const flash = (type: 'ok' | 'err', msg: string) => {
    setNotice({ type, msg });
    setTimeout(() => setNotice(null), 3500);
  };

  const refreshBrands = async (keepId?: string) => {
    const list = await api.listBrands();
    setBrands(list);
    const chosen = list.find((b) => b.id === (keepId || brand?.id)) || list[0];
    if (chosen) setBrand(chosen);
  };

  const handleSave = async () => {
    if (!brand || !name) return flash('err', '请输入品牌名称');
    const total = Object.values(weights).reduce((s, v) => s + (Number(v) || 0), 0);
    if (Math.abs(total - 100) > 0.1) return flash('err', `评分权重合计须为 100%（当前 ${total}%）`);
    setSaving(true);
    try {
      await api.updateBrand(brand.id, {
        name, industry, strategy, tone, emoji, accent,
        categories,
        storage_config: { watch_dir: watchDir, nas_archive: nasArchive, r2_prefix: r2Prefix },
        review_weights: weights,
        hard_gate_rules: gateRules,
      });
      await refreshBrands();
      flash('ok', '品牌配置已保存（含分类、存储、评分权重）');
    } catch (e: any) { flash('err', '保存失败: ' + e.message); }
    finally { setSaving(false); }
  };

  const addCategory = () => {
    if (!newCat.trim()) return;
    setCategories((prev) => [...prev, { name: newCat.trim(), desc: newCatDesc.trim(), usage: newCatUsage }]);
    setNewCat(''); setNewCatDesc('');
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

  const createBrand = async () => {
    const name = window.prompt('新品牌名称（如：第三个品牌）');
    if (!name?.trim()) return;
    try {
      const created = await api.createBrand({
        name: name.trim(), slug: name.trim().toLowerCase().replace(/\s+/g, '-'),
        emoji: '🏷️', industry: '', strategy: '', tone: '',
      });
      await refreshBrands(created.id);
      flash('ok', `品牌「${name.trim()}」已创建，已进入其独立工作空间`);
    } catch (e: any) { flash('err', '创建品牌失败：' + e.message); }
  };

  const deleteBrand = async () => {
    if (!brand || brands.length <= 1) return;
    if (!(await confirmDialog({ title: '删除品牌', danger: true, message: `确定删除品牌「${brand.name}」？其下内容需先清空，否则会被拒绝。` }))) return;
    try {
      await api.deleteBrand(brand.id);
      await refreshBrands();
      flash('ok', '品牌已删除');
    } catch (e: any) { flash('err', '删除失败：' + e.message); }
  };

  if (!brand) return <div className="loading">加载中...</div>;

  const weightTotal = Object.values(weights).reduce((s, v) => s + (Number(v) || 0), 0);

  return (
    <div className="settings-page">
      <div className="page-header"><h1>系统设置 · {brand.emoji} {brand.name}</h1></div>

      {notice && <div className={`notice ${notice.type === 'ok' ? 'info' : 'error'}`}>{notice.msg}</div>}

      {/* 品牌工作空间管理 */}
      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar" />品牌工作空间</span>
          <span className="settings-conclusion">共 {brands.length} 个品牌 · 数据、素材、账号完全隔离</span>
        </div>
        <div className="form-card">
          <div className="brand-workspace-list">
            {brands.map((b) => (
              <span key={b.id} className={`brand-chip ${b.id === brand.id ? 'active' : ''}`} onClick={() => setBrand(b)}>
                {b.emoji || '🏷️'} {b.name}
              </span>
            ))}
            <button className="btn btn-sm btn-ghost" onClick={createBrand}>+ 新建品牌</button>
            {brands.length > 1 && <button className="btn btn-sm btn-ghost danger" onClick={deleteBrand}>删除当前品牌</button>}
          </div>
        </div>
      </div>

      {/* 品牌信息 */}
      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar" />品牌信息</span>
          <span className="settings-conclusion">AI 创作的品牌人设依据</span>
        </div>
        <div className="form-card">
          <div className="settings-grid">
            <div className="form-row"><label className="field-label">品牌名称</label><input value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div className="form-row"><label className="field-label">图标 Emoji</label><input value={emoji} onChange={(e) => setEmoji(e.target.value)} maxLength={4} /></div>
            <div className="form-row"><label className="field-label">主题色</label><input value={accent} onChange={(e) => setAccent(e.target.value)} placeholder="#6c5ce7" /></div>
            <div className="form-row"><label className="field-label">所属行业</label><input value={industry} onChange={(e) => setIndustry(e.target.value)} placeholder="如：电动自行车 / 微出行" /></div>
            <div className="form-row"><label className="field-label">口吻风格</label><input value={tone} onChange={(e) => setTone(e.target.value)} placeholder="如：专业、克制、真实" /></div>
            <div className="form-row"><label className="field-label">品牌策略定位</label><input value={strategy} onChange={(e) => setStrategy(e.target.value)} placeholder="品牌定位与视觉规范" /></div>
          </div>
          <div className="settings-actions"><button className="btn btn-primary" onClick={handleSave} disabled={saving || !name}>{saving ? '保存中…' : '保存品牌信息'}</button></div>
        </div>
      </div>

      {/* 分类体系 */}
      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar sum-bar-2" />素材分类体系</span>
          <span className="settings-conclusion">商城运营 / 市场部共用生产能力，但素材归属分开</span>
        </div>
        <div className="form-card">
          <div className="cat-list">
            {categories.map((c, i) => (
              <div className="cat-item" key={i}>
                <span className="cat-name">{c.name}</span>
                <span className="cat-desc">{c.desc || '—'}</span>
                <span className="cat-usage">{c.usage === 'MALL' ? '商城运营' : c.usage === 'MARKETING' ? '市场部' : '共用'}</span>
                <button className="btn btn-sm btn-ghost danger" onClick={() => setCategories((prev) => prev.filter((_, j) => j !== i))}>删除</button>
              </div>
            ))}
            {!categories.length && <div className="empty-inline">暂无分类，下面添加。</div>}
          </div>
          <div className="cat-add">
            <input value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="分类名称，如：折叠结构细节" />
            <input value={newCatDesc} onChange={(e) => setNewCatDesc(e.target.value)} placeholder="说明（可选）" />
            <select value={newCatUsage} onChange={(e) => setNewCatUsage(e.target.value)}>
              <option value="BOTH">共用</option>
              <option value="MALL">商城运营</option>
              <option value="MARKETING">市场部</option>
            </select>
            <button className="btn btn-sm btn-primary" onClick={addCategory}>添加分类</button>
          </div>
        </div>
      </div>

      {/* 存储与归档 */}
      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar" />存储与归档路径</span>
          <span className="settings-conclusion">Mac 本地生成 → NAS 正式素材库 → R2/CDN 分发</span>
        </div>
        <div className="form-card">
          <div className="settings-grid">
            <div className="form-row"><label className="field-label">Mac 本地生成目录</label><input value={watchDir} onChange={(e) => setWatchDir(e.target.value)} placeholder="/Users/gino/Pictures/AI生成/品牌" /></div>
            <div className="form-row"><label className="field-label">Synology NAS 归档目录</label><input value={nasArchive} onChange={(e) => setNasArchive(e.target.value)} placeholder="/Volumes/DS1621+/素材库/品牌" /></div>
            <div className="form-row"><label className="field-label">R2 / CDN 分发前缀</label><input value={r2Prefix} onChange={(e) => setR2Prefix(e.target.value)} placeholder="alsvid/" /></div>
          </div>
          <div className="notice info" style={{ marginTop: 8 }}>NAS 为正式素材库；R2/CDN 用于对外分发，建议与备份空间分离，不要直接公开备份文件。</div>
        </div>
      </div>

      {/* 评分权重与硬性闸门 */}
      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar sum-bar-2" />AI 评审模型</span>
          <span className="settings-conclusion">权重合计须为 100%（当前 {weightTotal}%）</span>
        </div>
        <div className="form-card">
          <div className="weights-grid">
            {Object.keys(REVIEW_LABELS).map((k) => (
              <div className="form-row" key={k}>
                <label className="field-label">{REVIEW_LABELS[k]}（%）</label>
                <input type="number" min={0} max={100} value={weights[k]} onChange={(e) => setWeights((w) => ({ ...w, [k]: Number(e.target.value) }))} />
              </div>
            ))}
          </div>
          <div className="field-label" style={{ marginTop: 8 }}>产品真实性硬性闸门规则（逐条核对，命中则不得直接通过）</div>
          <div className="gate-rule-list">
            {gateRules.map((r, i) => (
              <div className="gate-rule" key={i}>
                <span>{i + 1}. {r}</span>
                <button className="btn btn-sm btn-ghost danger" onClick={() => setGateRules((prev) => prev.filter((_, j) => j !== i))}>删除</button>
              </div>
            ))}
          </div>
          <div className="cat-add">
            <input value={newRule} onChange={(e) => setNewRule(e.target.value)} placeholder="如：折叠结构是否真实存在且位置正确" />
            <button className="btn btn-sm btn-primary" onClick={() => { if (newRule.trim()) { setGateRules((p) => [...p, newRule.trim()]); setNewRule(''); } }}>添加规则</button>
          </div>
          <div className="settings-actions"><button className="btn btn-primary" onClick={handleSave} disabled={saving || Math.abs(weightTotal - 100) > 0.1}>{saving ? '保存中…' : '保存全部配置'}</button></div>
        </div>
      </div>

      {/* 发布账号 */}
      <div className="settings-section">
        <div className="settings-head">
          <span className="sum-head"><i className="sum-bar" />发布账号</span>
          <span className="settings-conclusion">已配置 <b>{accounts.length}</b> 个账号</span>
        </div>
        <div className="form-card">
          <div className="form-card-title">添加发布账号</div>
          <div className="account-add">
            <div className="form-row"><label className="field-label">平台</label>
              <select value={accountPlatform} onChange={(e) => setAccountPlatform(e.target.value)}>
                {CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}（{c.region === 'CN' ? '国内' : '海外'}）</option>)}
              </select>
            </div>
            <div className="form-row"><label className="field-label">账号名称</label><input value={accountName} onChange={(e) => setAccountName(e.target.value)} placeholder="例如：品牌官方号" /></div>
            <div className="form-row"><label className="field-label">登录态文件（可选）</label><input value={cookieStorePath} onChange={(e) => setCookieStorePath(e.target.value)} placeholder="Playwright JSON 文件绝对路径" /></div>
            <button className="btn btn-primary" onClick={addAccount} disabled={!accountName.trim()}>添加账号</button>
          </div>
        </div>
        <div className="form-card">
          <div className="form-card-title">已配置账号</div>
          {accounts.length === 0 ? (
            <div className="empty-inline">尚未配置发布账号。</div>
          ) : (
            <div className="acc-list">
              {accounts.map((a: any) => (
                <div className="acc-item" key={a.id}>
                  <span className="acc-platform">{PLATFORM_LABELS[a.platform] || a.platform}</span>
                  <span className="acc-name">{a.account_name}</span>
                  <span className={`acc-status ${a.cookie_store_path ? 'ok' : 'none'}`}><i className="dot" />{a.cookie_store_path ? '登录态已配置' : '未配置登录态'}</span>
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
