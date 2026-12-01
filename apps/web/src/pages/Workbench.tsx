import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useStore } from '../store';
import { MoveAssetModal } from '../components/MoveAssetModal';
import { confirmDialog } from '../components/ConfirmDialog';
import { BATCH_CATS, categoriesOf, CHANNEL_LABELS } from '../constants';

const STAGES = [
  { id: 'raw', label: '⓪ 原始库' },
  { id: 'materials', label: '① AI 素材库' },
  { id: 'creation', label: '② 创作素材库' },
  { id: 'synthesis', label: '③ 自动合成中心' },
  { id: 'review', label: '④ 审核中心' },
  { id: 'confirm', label: '⑤ 最终确认' },
  { id: 'publish', label: '⑥ 发布队列' },
] as const;

const CONTENT_STATUS: Record<string, string> = {
  draft: '草稿', generating: '生成中', review: '待审核', approved: '已批准',
  scheduled: '已排期', publishing: '发布中', published: '已发布', failed: '异常',
};
const TASK_STATUS: Record<string, string> = { pending: '排队中', running: '创作中', completed: '已完成', failed: '失败' };
const PUBLISH_STATUS: Record<string, string> = {
  scheduled: '已排期', pending: '等待中', drafting: '存草稿中', draft_saved: '草稿已保存',
  publishing: '发布中', published: '已发布', failed: '失败', cancelled: '已取消',
};
const PLATFORM_LABELS: Record<string, string> = CHANNEL_LABELS;
const ORIGIN_LABELS: Record<string, string> = {
  USER_ORIGINAL: '原始素材', AI_GENERATED: 'AI 生成', HISTORICAL_ARCHIVE: '历史归档', NEEDS_REVIEW: '待归类',
};
const AUDIT_TYPES = [
  { value: '广告法', label: '广告法' },
  { value: '平台规则', label: '平台规则' },
  { value: '品牌规范', label: '品牌规范' },
  { value: 'OCR', label: 'OCR 图片扫描' },
];
// 角色与权限矩阵：与服务端 rbac.ts ROLE_PERMISSIONS 严格对齐，勿在两处各改一份
const ROLES = [
  { value: 'owner', label: '所有者', desc: '全部权限：管理、创作、审核、发布' },
  { value: 'editor', label: '内容编辑', desc: '可创作与合成内容包（create），不可审核/发布/管理' },
  { value: 'reviewer', label: '审核员', desc: '可运行审核（review），不可创作/发布/管理' },
  { value: 'publisher', label: '发布员', desc: '可执行发布（publish），不可创作/审核/管理' },
] as const;
const EMPTY_PERMS = { create: false, review: false, publish: false, manage: false };
const PERMISSION_MATRIX: Record<string, { create: boolean; review: boolean; publish: boolean; manage: boolean }> = {
  owner: { create: true, review: true, publish: true, manage: true },
  editor: { create: true, review: false, publish: false, manage: false },
  reviewer: { create: false, review: true, publish: false, manage: false },
  publisher: { create: false, review: false, publish: true, manage: false },
};

type CF = any;

export function Workbench() {
  const { brand, setLoading, loading, setError, theme, toggleTheme } = useStore();
  const [stage, setStage] = useState<string>(() => {
    const s = typeof localStorage !== 'undefined' ? localStorage.getItem('bp_stage') : null;
    return s && STAGES.some((x) => x.id === s) ? s : 'materials';
  });
  useEffect(() => { try { localStorage.setItem('bp_stage', stage); } catch { /* ignore */ } }, [stage]);
  const [data, setData] = useState<CF>({ contents: [], assets: [], publishJobs: [], audits: [], steps: {} });
  const [notice, setNotice] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // 素材库
  const [catFilter, setCatFilter] = useState('ALL');
  const [preview, setPreview] = useState<CF>(null);
  const [rename, setRename] = useState<CF>(null);
  const [showTrash, setShowTrash] = useState(false);
  // 内容详情弹窗（整合原内容工坊的详情查看能力）
  const [contentDetail, setContentDetail] = useState<CF>(null);
  // 原始库（WorkBuddy raw-material-library，未处理原图，二次创作取图来源）→ 工作台 ⓪ 阶段
  const [rawCats, setRawCats] = useState<any[]>([]);
  const [rawActive, setRawActive] = useState('ALL');
  const [rawTrashMode, setRawTrashMode] = useState(false);
  const [rawTrash, setRawTrash] = useState<any[]>([]);
  const [rawUploadCat, setRawUploadCat] = useState('');
  // 单图移动的目标分类预选（持久化，跨弹窗复用）：从工具栏下拉选择
  const [rawMoveCat, setRawMoveCat] = useState(() => {
    try { return localStorage.getItem('bp_raw_move_cat') || ''; } catch { return ''; }
  });
  useEffect(() => { try { localStorage.setItem('bp_raw_move_cat', rawMoveCat); } catch { /* ignore */ } }, [rawMoveCat]);
  const rawFileRef = useRef<HTMLInputElement>(null);
  // 原始库移动调整 + 全选批量移动（对齐 AI 素材库交互，操作均需 manage 权限）
  const [movingRaw, setMovingRaw] = useState<{ category: string; name: string } | null>(null);
  const [previewRaw, setPreviewRaw] = useState<{ cat: string; name: string } | null>(null);
  const [selRaw, setSelRaw] = useState<string[]>([]);
  const [rawBatchCat, setRawBatchCat] = useState('');
  // 批量移动双维度：目标库（原始库 / AI 素材库）
  const [rawBatchLib, setRawBatchLib] = useState<'原始库' | 'AI 素材库'>('原始库');
  const [rawBusy, setRawBusy] = useState(false);
  const toggleSelRaw = (name: string) => setSelRaw((s) => (s.includes(name) ? s.filter((x) => x !== name) : [...s, name]));
  // 批量归类（素材库视图）
  const [selAssets, setSelAssets] = useState<string[]>([]);
  const [batchCat, setBatchCat] = useState('挂耳咖啡');
  const toggleSelAsset = (id: string) => setSelAssets((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  // 手动移动归档（文件同步移到 ai/<分类>/ 或 lib/<分类>/）
  const [moving, setMoving] = useState<CF>(null);
  const [regen, setRegen] = useState<CF>(null);
  const doMoveWithCat = async (cat: string) => {
    if (!moving) return;
    try { await api.moveAsset(moving.id, cat); setMoving(null); await refresh(); toast(`已移动到「${cat}」，文件同步归档`); }
    catch (e: any) { flashErr(e.message); }
  };
  const applyBatchCat = async () => {
    const n = selAssets.length;
    if (!n || !(await confirmDialog({ title: '批量归类', message: `把 ${n} 张素材归为「${batchCat}」？` }))) return;
    try {
      await Promise.all(selAssets.map((id) => api.updateAsset(id, { category: batchCat })));
      setSelAssets([]);
      await refresh();
      toast(`已把 ${n} 张素材归为「${batchCat}」`);
    } catch (e: any) { flashErr(e.message); }
  };
  // 创作
  const [tasksMap, setTasksMap] = useState<Record<string, any[]>>({});
  const [newTask, setNewTask] = useState(false);
  // 合成/审核/确认
  const [auditTypes, setAuditTypes] = useState(['广告法', '平台规则', '品牌规范', 'OCR']);
  const [strictMode, setStrictMode] = useState(false);
  const [busy, setBusy] = useState(false);
  // 发布
  const [queueState, setQueueState] = useState<CF>(null);
  const [accounts, setAccounts] = useState<CF[]>([]);
  const [pubSelAcc, setPubSelAcc] = useState<string[]>([]);
  const [selContent, setSelContent] = useState<string>('');
  const [jobDetail, setJobDetail] = useState<CF>(null);
  // Esc 关闭任意弹窗（键盘可达性）：统一在组件层监听，避免每个弹窗重复注册
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setPreview(null); setPreviewRaw(null); setRename(null); setMoving(null);
      setMovingRaw(null); setRegen(null); setContentDetail(null); setShowConnectors(false); setNewTask(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // 权限：完全由服务端登录身份（me.role）驱动，前端不再有本地角色切换
  const [members, setMembers] = useState<CF[]>([]);
  const [me, setMe] = useState<CF>(null);
  const role = (me?.role as string) || '';
  const perms = PERMISSION_MATRIX[role] || EMPTY_PERMS;
  // 连接器管理弹窗
  const [showConnectors, setShowConnectors] = useState(false);

  const load = useCallback(async () => {
    try { const wb = await api.workbench(brand?.id); setData(wb); }
    catch (e) { setError((e as any)?.message); }
  }, [setError, brand?.id]);

  useEffect(() => {
    setLoading(true);
    Promise.all([load(), api.publishQueueState().then(setQueueState).catch(() => setQueueState(null))])
      .finally(() => setLoading(false));
  }, [load, setLoading]);
  useEffect(() => { if (brand) api.listAccounts(brand.id).then(setAccounts).catch(console.error); }, [brand]);
  useEffect(() => {
    api.me().then(setMe).catch(() => setMe(null));
    api.members().then(setMembers).catch(() => setMembers([]));
  }, []);
  const serverSwitchRole = async (mid: string, r: string) => {
    try { await api.updateMemberRole(mid, r); toast('角色已保存到服务端'); await api.members().then(setMembers); }
    catch (e) { flashErr((e as any).message); }
  };

  useEffect(() => {
    (data.contents || [])
      .filter((c: CF) => !c.content_pack && ['draft', 'generating', 'failed'].includes(c.status))
      .forEach(async (c: CF) => {
        try { const t = await api.contentTasks(c.id); setTasksMap((m) => ({ ...m, [c.id]: t })); } catch { /* ignore */ }
      });
  }, [data.contents]);

  const flashErr = (msg: string) => { setErr(msg); setTimeout(() => setErr(null), 6000); };
  const toast = (msg: string) => { setNotice(msg); setTimeout(() => setNotice(null), 3000); };
  const refresh = async () => {
    await load();
    try { setQueueState(await api.publishQueueState()); } catch { /* ignore */ }
  };

  // 原始库：列表与上传（直接落盘 WorkBuddy raw-material-library/<分类>/）
  const loadRaw = () => {
    api.listRawAssets()
      .then((d) => {
        setRawCats(d.categories || []);
        setRawActive((p) => (p === 'ALL' || (d.categories || []).some((c: any) => c.name === p) ? p : 'ALL'));
      })
      .catch((e) => { console.error(e); flashErr('原始库加载失败: ' + (e?.message || '')); });
  };
  useEffect(() => { if (stage === 'raw') loadRaw(); }, [stage]);
  // 切换原始库分类时清空选择，避免批量移动取错源目录
  useEffect(() => { setSelRaw([]); }, [rawActive]);
  // 原始库回收站：进入时拉取
  useEffect(() => {
    if (rawTrashMode) api.rawTrashList().then((d: any) => setRawTrash(d.categories || [])).catch(console.error);
  }, [rawTrashMode, data.assets]);
  // 批量移动目标分类：默认选第一个非当前分类
  useEffect(() => {
    const others = rawCats.map((c: any) => c.name).filter((n: string) => n !== rawActive);
    setRawBatchCat((p) => (p && others.includes(p) ? p : others[0] || ''));
  }, [rawCats, rawActive]);
  // ALL 模式上传目标分类：默认第一个
  useEffect(() => {
    if (rawActive !== 'ALL') return;
    setRawUploadCat((p) => (p && rawCats.some((c: any) => c.name === p) ? p : rawCats[0]?.name || ''));
  }, [rawCats, rawActive]);
  // 挂载即预取原始库数据，切换到 ⓪ 阶段时立即可见
  useEffect(() => { loadRaw(); }, []);
  // 吸顶联动：动态测量 .top-sticky 底沿在 main-content 滚动坐标系中的位置，作为 stage-sticky 的 sticky top。
  // 滚动容器坐标系：以 main-content 的 content-box 顶为 0。tsBottom/mainTop 都是视口坐标，
  // 必须减去 mainTop 再减去 main 的 padding-top，才能换算到正确的滚动容器坐标。
  useEffect(() => {
    const update = () => {
      const ts = document.querySelector('.top-sticky');
      const main = document.querySelector('.main-content');
      if (!ts || !main) return;
      const tsBottom = ts.getBoundingClientRect().bottom;
      const mainTop = main.getBoundingClientRect().top;
      const mainPad = parseFloat(window.getComputedStyle(main).paddingTop) || 0;
      // 顶部区底沿到 main content-box 顶的距离（工具栏与顶部固定区融合，不留额外间隙）
      const offset = Math.round(tsBottom - mainTop - mainPad);
      document.documentElement.style.setProperty('--ts-h', `${offset}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    const ts = document.querySelector('.top-sticky');
    if (ts) ro.observe(ts);
    window.addEventListener('resize', update);
    // 阶段切换后 DOM 高度可能变化（如阶段汇总条），延迟再测一次
    const t = setTimeout(update, 100);
    return () => { ro.disconnect(); window.removeEventListener('resize', update); clearTimeout(t); };
  }, [stage, notice, err]);
  const handleRawUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const target = rawActive === 'ALL' ? rawUploadCat : rawActive;
    if (!file || !target) return;
    try { await api.uploadRawAsset(file, target); loadRaw(); toast('已上传到原始库'); }
    catch (e: any) { flashErr(e.message); }
    if (rawFileRef.current) rawFileRef.current.value = '';
  };
  const activeRaw = rawCats.find((c: any) => c.name === rawActive);
  // 展示列表：ALL 模式聚合所有分类，单分类模式取当前分类；key = cat/name 复合键
  const shownRawFiles: { key: string; cat: string; name: string }[] = rawActive === 'ALL'
    ? rawCats.flatMap((c: any) => (c.files || []).map((name: string) => ({ key: `${c.name}/${name}`, cat: c.name, name })))
    : (activeRaw?.files || []).map((name: string) => ({ key: `${rawActive}/${name}`, cat: rawActive, name }));
  // 回炉重绘：基于素材重新生成一张新图，保留原图，新图进入 AI 素材库
  const doRegenerate = async () => {
    if (!regen) return;
    setRegen((r: CF) => ({ ...r, busy: true }));
    try {
      await api.regenerateAsset(regen.id, regen.prompt);
      setRegen(null);
      await refresh();
      toast('回炉重绘完成，新图已加入 AI 素材库');
    } catch (e: any) {
      flashErr(e.message);
      setRegen((r: CF) => ({ ...r, busy: false }));
    }
  };
  // AI 库 → 原始库：文件从 assets/ai/<分类>/ 移回 raw-material-library/<分类>/
  const moveAIToRaw = async (assetId: string, cat: string, name: string) => {
    if (!(await confirmDialog({ title: '移回原始库', message: `把 ${name} 移回原始库「${cat}」？它将从 AI 素材库移出。` }))) return;
    try { await api.moveAssetToRaw(assetId, cat); refresh(); toast(`已移回原始库「${cat}」`); }
    catch (e: any) { flashErr(e.message); }
  };
  // 原始库删除（文件真删，index.json 计数同步）
  const deleteRawAsset = async (cat: string, name: string) => {
    if (!(await confirmDialog({ title: '删除原始图', danger: true, message: `删除原始图 ${name}？文件将从磁盘移除，不可恢复。` }))) return;
    try { await api.deleteRawAsset(cat, name); loadRaw(); toast('已删除'); }
    catch (e: any) { flashErr(e.message); }
  };
  // 原始库统一移动（双维度）：类型=目标库（原始库/AI 素材库），地方=目标分类
  const doMoveRaw = async (target: string, lib?: string) => {
    if (!movingRaw) return;
    if (lib === 'AI 素材库') {
      // → AI 素材库：文件按目标分类落位到 assets/ai/<分类>/
      if (!(await confirmDialog({ title: '移入 AI 素材库', message: `把 ${movingRaw.name} 移入 AI 素材库「${target}」？文件将从原始库移出。` }))) return;
      try { await api.moveRawToAI(movingRaw.category, movingRaw.name, target); setMovingRaw(null); loadRaw(); await refresh(); toast(`已移入 AI 素材库「${target}」`); }
      catch (e: any) { flashErr(e.message); }
      return;
    }
    if (target === movingRaw.category) { setMovingRaw(null); toast('已在当前分类，未移动'); return; }
    try { await api.moveRawAsset(movingRaw.category, movingRaw.name, target); setMovingRaw(null); loadRaw(); toast(`已移动到「${target}」，文件同步归档`); }
    catch (e: any) { flashErr(e.message); }
  };
  // 批量移动：逐张串行执行，避免 index.json 并发写冲突
  const batchMoveRaw = async () => {
    if (!selRaw.length) return;
    if (!rawBatchCat) return flashErr('请选择目标分类');
    const n = selRaw.length;
    const toAI = rawBatchLib === 'AI 素材库';
    if (!(await confirmDialog(toAI
      ? { title: '批量移入 AI 素材库', message: `把 ${n} 张原始图移入 AI 素材库「${rawBatchCat}」？文件将从原始库移出。` }
      : { title: '批量移动', message: `把 ${n} 张原始图移动到「${rawBatchCat}」？文件将从当前分类移出。` }))) return;
    setRawBusy(true);
    try {
      let moved = 0;
      for (const key of selRaw) {
        const srcCat = key.slice(0, key.indexOf('/'));
        const name = key.slice(key.indexOf('/') + 1);
        try {
          if (toAI) { await api.moveRawToAI(srcCat, name, rawBatchCat); }
          else { await api.moveRawAsset(srcCat, name, rawBatchCat); }
          moved += 1;
        } catch (e) { console.error('移动失败:', name, e); }
      }
      setSelRaw([]);
      loadRaw();
      if (toAI) await refresh();
      if (moved === 0) return flashErr('批量移动失败，请重试');
      toast(moved < n ? `已移动 ${moved}/${n} 张，其余失败（详见控制台）` : (toAI ? `已把 ${n} 张移入 AI 素材库「${rawBatchCat}」` : `已把 ${n} 张原始图移动到「${rawBatchCat}」`));
    } finally { setRawBusy(false); }
  };

  // 素材库：品牌分类体系优先，合并已在用的分类
  const brandCats = useMemo<string[]>(() => categoriesOf(brand), [brand]);
  const categories = useMemo<string[]>(() => Array.from(new Set([
    ...brandCats,
    ...(showTrash ? [] : data.assets).filter((a: CF) => a.category).map((a: CF) => String(a.category)),
  ])), [brandCats, data.assets, showTrash]);
  // 切换品牌后批量分类下拉重置到该品牌第一个分类，避免残留上一品牌的分类
  useEffect(() => { if (brandCats.length && !brandCats.includes(batchCat)) setBatchCat(brandCats[0]); }, [brandCats]);
  // ①AI 素材库：唯一素材库（按分类筛选）
  const shownAssets = (showTrash ? [] : data.assets).filter((a: CF) => catFilter === 'ALL' || a.category === catFilter);
  const saveRename = async () => {
    if (!rename?.name.trim()) return flashErr('名称不能为空');
    try { await api.updateAsset(rename.id, { name: rename.name.trim(), category: rename.category }); toast('已更名/分类，旧源副本归档保留'); setRename(null); refresh(); }
    catch (e) { flashErr((e as any).message); }
  };
  // 创作
  const taskState = (tasks: any[]) => {
    if (!tasks?.length) return { state: 'new', label: '未创作', error: '' };
    const latest = tasks[0];
    return { state: latest.status, label: TASK_STATUS[latest.status] || latest.status, error: latest.error };
  };
  const drafted = (data.contents || []).filter((c: CF) => !c.content_pack && ['draft', 'generating', 'failed'].includes(c.status));
  // 可审核/可退回：已合成内容包且处于审核、已批准、已排期或失败状态
  const reviewable = (data.contents || []).filter((c: CF) => c.content_pack && ['review', 'approved', 'scheduled', 'failed'].includes(c.status));
  const confirmable = (data.contents || []).filter((c: CF) => c.status === 'review');
  // 补合成队列：历史数据曾以 review 态且无内容包直接入库，既进不了合成台也进不了审核台，构成死锁；
  // 后端 synthesize 已放开该场景，这里把它们纳入合成台展示。
  const pendingSynth = (data.contents || []).filter((c: CF) => !c.content_pack && c.status === 'review');
  const synthesizable = [...drafted.filter((c: CF) => c.status === 'draft'), ...pendingSynth];
  // 实时创作进度（worker job.updateProgress → /workflow/generate/progress/:id）
  const [genProgress, setGenProgress] = useState<Record<string, number | null>>({});
  useEffect(() => {
    const generating = (data.contents || []).filter((c: CF) => c.status === 'generating');
    if (!generating.length) { setGenProgress({}); return; }
    let cancelled = false;
    const tick = async () => {
      const next: Record<string, number | null> = {};
      await Promise.all(generating.map(async (c: CF) => {
        try { const p = await api.generateProgress(c.id); next[c.id] = p.progress; }
        catch { next[c.id] = null; }
      }));
      if (!cancelled) setGenProgress((prev) => ({ ...prev, ...next }));
    };
    tick();
    const timer = setInterval(tick, 3000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [data.contents]);

  const submitNewTask = async (d: CF) => {
    try { await api.generateContent(d); toast('创作任务已提交（结果取决于 LLM 网关；未配置会如实标记失败）'); setNewTask(false); refresh(); }
    catch (e) { flashErr('提交失败：' + (e as any).message); }
  };
  const retryGenerate = async (id: string) => {
    try { await api.retryGenerate(id); toast('已重新触发创作'); refresh(); }
    catch (e) { flashErr((e as any).message); }
  };
  const synthesize = async (id: string) => {
    setBusy(true);
    try { const r = await api.synthesizeContent(id); toast(`已生成内容包 v${r.version}，进入待审核`); refresh(); }
    catch (e) { flashErr('无法合成：' + (e as any).message); }
    finally { setBusy(false); }
  };
  const runAudit = async (id: string) => {
    if (!auditTypes.length) return flashErr('请至少选择一种审核项');
    setBusy(true);
    try { const r = await api.auditContent(id, auditTypes, strictMode); toast(`审核完成 → ${r.passed ? '通过' : '未通过'}：${r.summary}`); refresh(); }
    catch (e) { flashErr((e as any).message); }
    finally { setBusy(false); }
  };
  const confirmValidation = (c: CF) => {
    const hasAssets = Array.isArray(c.asset_ids) && c.asset_ids.length > 0;
    const hasPack = !!c.content_pack && !!(c.title && c.body);
    const passed = (data.audits || []).some((a: CF) => a.content_id === c.id && a.status === 'passed');
    return { hasAssets, hasPack, passed, ready: hasAssets && hasPack && passed };
  };
  const doConfirm = async (id: string) => {
    setBusy(true);
    try { await api.confirmContent(id); toast('内容已锁定，可进入发布'); refresh(); }
    catch (e) { flashErr((e as any).message); }
    finally { setBusy(false); }
  };
  const returnToDraft = async (id: string) => {
    if (!(await confirmDialog({ title: '退回草稿', message: '退回草稿后可重新合成/审核；已排期的发布任务会自动取消，确定？' }))) return;
    setBusy(true);
    try { const r = await api.returnToDraft(id); toast(`已退回草稿${r.cancelled_jobs ? `，自动取消 ${r.cancelled_jobs} 个发布任务` : ''}`); refresh(); }
    catch (e) { flashErr((e as any).message); }
    finally { setBusy(false); }
  };
  const confirmPublished = async (id: string) => {
    if (!(await confirmDialog({ title: '确认发布', message: '已在平台确认发布成功？（系统不会伪造发布，需人工复核后确认）' }))) return;
    setBusy(true);
    try { await api.confirmPublished(id); toast('已确认发布'); refresh(); }
    catch (e) { flashErr((e as any).message); }
    finally { setBusy(false); }
  };
  // ---- 批量操作：对当前台面可见条目一键执行，逐条独立、失败明细汇总展示 ----
  const summarizeBatch = (r: { ok: number; failed: { id: string; error: string }[] }) => {
    toast(`完成：成功 ${r.ok}，失败 ${r.failed.length}`);
    if (r.failed.length) flashErr(r.failed.map((f) => f.error).slice(0, 3).join('；'));
    refresh();
  };
  const batchSynthesizeAll = async () => {
    const ids = synthesizable.map((c: CF) => c.id);
    if (!ids.length || !(await confirmDialog({ title: '批量合成', message: `为 ${ids.length} 条内容生成内容包？` }))) return;
    setBusy(true);
    try { summarizeBatch(await api.batchSynthesize(ids)); } catch (e) { flashErr((e as any).message); } finally { setBusy(false); }
  };
  const batchAuditAll = async () => {
    const ids = reviewable.filter((c: CF) => c.status === 'review').map((c: CF) => c.id);
    if (!ids.length) return flashErr('没有处于待审核状态的内容');
    if (!(await confirmDialog({ title: '批量审核', message: `对 ${ids.length} 条内容运行审核（${auditTypes.join('/')}${strictMode ? '，严格模式' : ''}）？` }))) return;
    setBusy(true);
    try { summarizeBatch(await api.batchAudit(ids, auditTypes, strictMode)); } catch (e) { flashErr((e as any).message); } finally { setBusy(false); }
  };
  const batchConfirmAll = async () => {
    const ids = confirmable.filter((c: CF) => confirmValidation(c).ready).map((c: CF) => c.id);
    if (!ids.length) return flashErr('没有同时满足「素材+合成+审核」的内容可锁定');
    if (!(await confirmDialog({ title: '批量锁定', message: `锁定并确认 ${ids.length} 条已就绪的内容？` }))) return;
    setBusy(true);
    try { summarizeBatch(await api.batchConfirm(ids)); } catch (e) { flashErr((e as any).message); } finally { setBusy(false); }
  };
  // 待人工确认：草稿已保存到平台、等待复核确认的内容
  const awaitingConfirm = (data.contents || []).filter((c: CF) => c.status === 'publishing');
  const publishable = (data.contents || []).filter((c: CF) => ['review', 'approved'].includes(c.status));
  const [scheduleAt, setScheduleAt] = useState<string>('');
  const createPublish = async () => {
    if (!selContent || !pubSelAcc.length) return flashErr('请选择内容和发布账号');
    if (scheduleAt) {
      const t = Date.parse(scheduleAt);
      if (Number.isNaN(t)) return flashErr('排期时间格式不正确');
      if (t <= Date.now()) return flashErr('排期时间必须晚于当前时间（不填则立即发布）');
    }
    setBusy(true);
    try {
      await api.createPublishJob({ content_id: selContent, platform_account_ids: pubSelAcc, ...(scheduleAt ? { scheduled_at: new Date(scheduleAt).toISOString() } : {}) });
      toast(scheduleAt ? `已定时发布（${new Date(scheduleAt).toLocaleString()}，到点自动执行）` : `已加入发布队列（${pubSelAcc.length} 个账号）`);
      setPubSelAcc([]); setSelContent(''); setScheduleAt(''); refresh();
    }
    catch (e) { flashErr((e as any).message); }
    finally { setBusy(false); }
  };
  const toggleAcc = (id: string) => setPubSelAcc((p) => p.includes(id) ? p.filter((x) => x !== id) : [...p, id]);

  const renderRawStage = () => (
    <div className="stage-page">
      <div className="stage-sticky">
      <div className="page-subhead">
        <div className="filter-bar">
          <span className="sum-head" title="WorkBuddy/ContentOS/raw-material-library/（未处理原图，WorkBuddy 二次创作从此取图）"><i className="sum-bar" />原始库</span>
          <span className="sum-chip">{rawActive === 'ALL' ? '素材合计' : '当前分类'} <b>{rawActive === 'ALL' ? rawCats.reduce((s: number, c: any) => s + (c.count || 0), 0) : activeRaw?.count ?? 0}</b></span>
          <i className="v-div" />
          <button className={`filter-chip ${rawActive === 'ALL' ? 'active' : ''}`} onClick={() => setRawActive('ALL')}>全部分类</button>
          {rawCats.map((c: any) => <button key={c.name} className={`filter-chip ${rawActive === c.name ? 'active' : ''}`} onClick={() => setRawActive(c.name)}>{c.name}</button>)}
          <div className="header-actions header-actions-inline">
            {/* 上传组：分类选择 + 上传按钮（常用操作靠左） */}
            {perms.manage && !rawTrashMode && rawActive === 'ALL' && rawCats.length > 0 && (
              <select value={rawUploadCat} onChange={(e) => setRawUploadCat(e.target.value)} aria-label="上传目标分类" title="上传目标分类">
                {rawCats.map((c: any) => <option key={c.name} value={c.name}>上传到：{c.name}</option>)}
              </select>
            )}
            {perms.manage && !rawTrashMode && (
              <label className="btn btn-sm btn-primary upload-btn">📤 上传原始图<input ref={rawFileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleRawUpload} /></label>
            )}
            {/* 全选开关：勾选状态才出现（与批量操作绑定），不显示数量 */}
            {perms.manage && !rawTrashMode && shownRawFiles.length > 0 && (
              <button className="btn btn-sm" onClick={() => {
                const all = shownRawFiles.map((f) => f.key);
                setSelRaw(all.every((k) => selRaw.includes(k)) ? [] : all);
              }}>{shownRawFiles.every((f) => selRaw.includes(f.key)) ? '取消全选' : '全选'}</button>
            )}
            {/* 批量移动：勾选时出现的独立胶囊 */}
            {selRaw.length > 0 && perms.manage && (
              <>
                <i className="v-div" />
                <span className="batch-inline">
                  <span className="batch-inline-label">已选 <b>{selRaw.length}</b></span>
                  <i className="batch-arrow">→</i>
                  <span className="batch-lib-group">
                    <button type="button" className={`batch-lib-chip ${rawBatchLib === '原始库' ? 'active' : ''}`} onClick={() => { setRawBatchLib('原始库'); setRawBatchCat(rawCats.find((c: any) => c.name !== rawActive)?.name || ''); }}>原始库</button>
                    <button type="button" className={`batch-lib-chip ${rawBatchLib === 'AI 素材库' ? 'active' : ''}`} onClick={() => { setRawBatchLib('AI 素材库'); setRawBatchCat((categories[0] as string) || ''); }}>AI 素材库</button>
                  </span>
                  <select value={rawBatchCat} onChange={(e) => setRawBatchCat(e.target.value)} aria-label="批量移动目标分类">
                    {(rawBatchLib === '原始库'
                      ? rawCats.filter((c: any) => c.name !== rawActive).map((c: any) => c.name)
                      : categories
                    ).map((c: string) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <button className="btn btn-sm btn-primary" disabled={rawBusy || !rawBatchCat} onClick={batchMoveRaw}>{rawBusy ? '移动中…' : '批量移动'}</button>
                  <button className="btn btn-sm btn-ghost" onClick={() => setSelRaw([])}>取消</button>
                </span>
              </>
            )}
            {/* 视图切换（图片库 / 回收站）：低频操作，整行最右端 */}
            <span className="view-switch">
              <button className={`btn btn-sm ${!rawTrashMode ? 'btn-primary' : ''}`} onClick={() => setRawTrashMode(false)}>图片库</button>
              {perms.manage && <button className={`btn btn-sm ${rawTrashMode ? 'btn-primary' : ''}`} onClick={() => setRawTrashMode(true)}>回收站</button>}
            </span>
          </div>
        </div>
      </div>
      </div>
      {rawTrashMode ? (
        <div className="asset-grid">
          {rawTrash.length === 0 ? <div className="empty">回收站为空</div> : rawTrash.flatMap((t: any) => t.files.map((name: string) => (
            <div key={`${t.name}/${name}`} className="asset-card">
              <img className="asset-thumb-click" src={api.getRawTrashUrl(t.name, name)} alt={name} loading="lazy" />
              <span className="origin-badge origin-USER_ORIGINAL">{t.name}</span>
              <div className="asset-info">
                <div className="asset-name" title={name}>{name}</div>
                <div className="asset-meta"><span className="cat-tag">回收站</span></div>
                {perms.manage && (
                  <div className="asset-actions">
                    <button onClick={async () => { try { await api.rawRestore(t.name, name); toast('已恢复到原分类'); api.rawTrashList().then((d: any) => setRawTrash(d.categories || [])); loadRaw(); } catch (e: any) { flashErr(e.message); } }}>恢复</button>
                    <button className="danger" onClick={async () => { if (!(await confirmDialog({ title: '彻底删除', danger: true, message: `彻底删除 ${name}？不可恢复。` }))) return; try { await api.rawPurge(t.name, name); toast('已彻底删除'); api.rawTrashList().then((d: any) => setRawTrash(d.categories || [])); } catch (e: any) { flashErr(e.message); } }}>彻底删除</button>
                  </div>
                )}
              </div>
            </div>
          )))}
          {perms.manage && rawTrash.length > 0 && (
            <div className="trash-clear-bar">
              <span className="stage-hint">回收站共 {rawTrash.reduce((s: number, t: any) => s + t.files.length, 0)} 张</span>
              <button className="btn btn-sm btn-danger" onClick={async () => { if (!(await confirmDialog({ title: '清空回收站', danger: true, message: '清空回收站？所有文件将彻底删除，不可恢复。' }))) return; try { await api.rawTrashClear(); setRawTrash([]); toast('回收站已清空'); } catch (e: any) { flashErr(e.message); } }}>清空回收站</button>
            </div>
          )}
        </div>
      ) : (
      <div className="asset-grid">
        {shownRawFiles.length === 0 ? <div className="empty">{perms.manage ? '该分类为空，点击「上传原始图」添加' : '原始库为空'}</div> : shownRawFiles.map((f) => (
          <div key={f.key} className="asset-card">
            {perms.manage && (
              <label className="asset-check" title="选择此原始图">
                <input type="checkbox" checked={selRaw.includes(f.key)} onChange={() => toggleSelRaw(f.key)} />
              </label>
            )}
            <img className="asset-thumb-click" src={api.getRawAssetUrl(f.cat, f.name)} alt={f.name} loading="lazy" onClick={() => setPreviewRaw(f)} />
            {rawActive === 'ALL' && <span className="origin-badge origin-USER_ORIGINAL">{f.cat}</span>}
            <div className="asset-info">
              <div className="asset-name" title={f.name}>{f.name}</div>
              <div className="asset-meta"><span className="cat-tag">未处理原图</span></div>
              {perms.manage && (
                <div className="asset-actions">
                  <button onClick={() => setMovingRaw({ category: f.cat, name: f.name })}>移动</button>
                  <button className="danger" onClick={() => deleteRawAsset(f.cat, f.name)}>删除</button>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      )}
      {previewRaw && (
        <div className="modal-overlay" onClick={() => setPreviewRaw(null)}>
          <div className="modal detail-modal" onClick={(e) => e.stopPropagation()}>
            <div className="detail-modal-body">
              <div className="detail-modal-img-wrap">
                <img className="detail-modal-img" src={api.getRawAssetUrl(previewRaw.cat, previewRaw.name)} alt={previewRaw.name} />
              </div>
              <div className="detail-modal-side">
                <h3 className="detail-modal-title">{previewRaw.name}</h3>
                <div className="detail-meta">
                  <div><label>分类</label><span className="cat-tag">{previewRaw.cat}</span></div>
                  <div><label>来源</label><span className="origin-badge origin-USER_ORIGINAL">原始图</span></div>
                  <div><label>路径</label><span className="mono">raw-material-library/{previewRaw.cat}/{previewRaw.name}</span></div>
                </div>
                {perms.manage && (
                  <div className="detail-actions">
                    <button className="btn btn-sm" onClick={() => { setMovingRaw({ category: previewRaw.cat, name: previewRaw.name }); setPreviewRaw(null); }}>移动</button>
                    <button className="btn btn-sm btn-danger" onClick={() => { deleteRawAsset(previewRaw.cat, previewRaw.name); setPreviewRaw(null); }}>删除</button>
                  </div>
                )}
              </div>
            </div>
            <button className="detail-modal-close" aria-label="关闭弹窗" onClick={() => setPreviewRaw(null)}>×</button>
          </div>
        </div>
      )}
      {movingRaw && (
        <MoveAssetModal
          title="移动原始图"
          hint={`${movingRaw.name}：先选移到哪个库，再选目标分类`}
          defaultValue={rawMoveCat && rawMoveCat !== 'AI 素材库' ? rawMoveCat : movingRaw.category}
          groups={[
            { lib: '原始库', cats: rawCats.map((c: any) => c.name) },
            { lib: 'AI 素材库', cats: categories },
          ]}
          confirmLabel="移动归档"
          onConfirm={doMoveRaw}
          onClose={() => setMovingRaw(null)}
        />
      )}
    </div>
  );

  const renderAssetStage = () => {
    const live = (data.assets || []).filter((a: CF) => !a.is_trashed);
    return (
    <div className="stage-page">
      <div className="stage-sticky">
      <div className="page-subhead">
        <div className="filter-bar">
          <span className="sum-head" title="AI / WorkBuddy 等智能体生成的素材统一在这里管理"><i className="sum-bar sum-bar-2" />AI 素材库</span>
          <span className="sum-chip">素材合计 <b>{live.length}</b></span>
          {(data.steps?.failed ?? 0) > 0 && <span className="sum-alert">异常 <b>{data.steps?.failed}</b></span>}
          <i className="v-div" />
          <button className={`filter-chip ${catFilter === 'ALL' ? 'active' : ''}`} onClick={() => setCatFilter('ALL')}>全部分类</button>
          {categories.map((c) => <button key={c} className={`filter-chip ${catFilter === c ? 'active' : ''}`} onClick={() => setCatFilter(c)}>{c}</button>)}
          <div className="header-actions header-actions-inline">
            {!showTrash && perms.manage && shownAssets.length > 0 && (
              <button className="btn btn-sm" onClick={() => {
                const allIds = shownAssets.map((a: CF) => a.id);
                const allSelected = allIds.every((id: string) => selAssets.includes(id));
                setSelAssets(allSelected ? [] : allIds);
              }}>{shownAssets.length > 0 && shownAssets.every((a: CF) => selAssets.includes(a.id)) ? '取消全选' : `全选（${shownAssets.length}）`}</button>
            )}
            {/* 视图切换（图片库 / 回收站）：低频操作，整行最右端 */}
            <span className="view-switch">
              <button className={`btn btn-sm ${!showTrash ? 'btn-primary' : ''}`} onClick={() => setShowTrash(false)}>图片库</button>
              {perms.manage && <button className="btn btn-sm" onClick={() => setShowTrash(true)}>回收站</button>}
            </span>
          </div>
        </div>
      </div>
      {selAssets.length > 0 && !showTrash && perms.manage && (
        <div className="batch-bar">
          <span className="batch-label">已选 <b>{selAssets.length}</b></span>
          <i className="batch-arrow">→</i>
          <select value={batchCat} onChange={(e) => setBatchCat(e.target.value)}>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <button className="btn btn-primary" onClick={applyBatchCat}>批量归类</button>
          <button className="btn btn-ghost" onClick={() => setSelAssets([])}>取消</button>
        </div>
      )}
      </div>
      {loading ? <div className="loading">加载中…</div> : (
        <div className="asset-grid">
          {shownAssets.length === 0 ? <div className="empty">{showTrash ? '回收站为空' : '暂无素材'}</div> : shownAssets.map((a: CF) => (
            <div key={a.id} className="asset-card">
              {!showTrash && perms.manage && (
                <label className="asset-check" title="选择此素材">
                  <input type="checkbox" checked={selAssets.includes(a.id)} onChange={() => toggleSelAsset(a.id)} />
                </label>
              )}
              {a.mime_type?.startsWith('image/')
                ? <img className="asset-thumb-click" src={api.getAssetThumbUrl(a.id)} alt={a.name} onClick={() => setPreview(a)} loading="lazy" decoding="async" />
                : <div className="asset-icon-placeholder">📄</div>}
              {a.origin === 'AI_GENERATED' && (a as any).file_key?.startsWith('wb-')
                ? <span className="origin-badge origin-AI_GENERATED">WorkBuddy 产出</span>
                : <span className={`origin-badge origin-${a.origin}`}>{ORIGIN_LABELS[a.origin] || a.origin}</span>}
              <div className="asset-info">
                <div className="asset-name" title={a.name}>{a.name}</div>
                <div className="asset-meta">
                  <span className="cat-tag">{a.category || '未分类'}</span>
                </div>
                <div className="asset-actions">
                  {showTrash
                    ? <><button onClick={async () => { await api.restoreAsset(a.id); refresh(); }}>恢复</button>{perms.manage && <button className="danger" onClick={async () => { if (await confirmDialog({ title: '彻底删除', danger: true, message: '彻底删除该素材？不可恢复。' })) { await api.purgeAsset(a.id); refresh(); } }}>彻底删除</button>}</>
                    : (perms.manage && <><button onClick={() => setRename({ id: a.id, name: a.name, category: a.category || '' })}>改名</button><button onClick={() => setRegen({ id: a.id, name: a.name, prompt: `基于 ${a.category || '素材'}「${a.name}」重新生成一张营销图片` })}>回炉</button><button onClick={() => moveAIToRaw(a.id, a.category || '未分类', a.name)}>回原始库</button><button onClick={() => setMoving(a)}>移动</button><button className="danger" onClick={async () => { if (await confirmDialog({ title: '移入回收站', danger: true, message: '把该素材移入回收站？' })) { await api.deleteAsset(a.id); refresh(); } }}>删除</button></>)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {preview && (
        <div className="modal-overlay" onClick={() => setPreview(null)}>
          <div className="modal detail-modal" onClick={(e) => e.stopPropagation()}>
            <div className="detail-modal-body">
              <div className="detail-modal-img-wrap">
                <img className="detail-modal-img" src={api.getAssetUrl(preview.id)} alt={preview.name} />
              </div>
              <div className="detail-modal-side">
                <h3 className="detail-modal-title">{preview.name}</h3>
                <div className="detail-meta">
                  <div><label>分类</label><span className="cat-tag">{preview.category || '未分类'}</span></div>
                  <div><label>来源</label><span className="origin-badge origin-{preview.origin || 'USER_ORIGINAL'}">{ORIGIN_LABELS[preview.origin] || preview.origin || '未知'}</span></div>
                  <div><label>ID</label><span className="mono">{preview.id}</span></div>
                </div>
                {perms.manage && (
                  <div className="detail-actions">
                    <button className="btn btn-sm" onClick={() => { setRename({ id: preview.id, name: preview.name, category: preview.category || '' }); setPreview(null); }}>改名</button>
                    <button className="btn btn-sm" onClick={() => { setRegen({ id: preview.id, name: preview.name, prompt: `基于 ${preview.category || '素材'}「${preview.name}」重新生成一张营销图片` }); setPreview(null); }}>回炉</button>
                    <button className="btn btn-sm" onClick={() => { setMoving(preview); setPreview(null); }}>移动</button>
                    <button className="btn btn-sm" onClick={() => { moveAIToRaw(preview.id, preview.category || '未分类', preview.name); setPreview(null); }}>回原始库</button>
                    <button className="btn btn-sm btn-danger" onClick={async () => { if (await confirmDialog({ title: '移入回收站', danger: true, message: '把该素材移入回收站？' })) { api.deleteAsset(preview.id).then(() => { setPreview(null); refresh(); }); } }}>删除</button>
                  </div>
                )}
              </div>
            </div>
            <button className="detail-modal-close" aria-label="关闭弹窗" onClick={() => setPreview(null)}>×</button>
          </div>
        </div>
      )}
      {rename && (
        <div className="modal-overlay" onClick={() => setRename(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>修改素材</h2>
            <div className="form-row"><label className="field-label">名称</label><input value={rename.name} onChange={(e) => setRename({ ...rename, name: e.target.value })} /></div>
            <div className="form-row"><label className="field-label">分类</label><input value={rename.category} onChange={(e) => setRename({ ...rename, category: e.target.value })} placeholder="如：产品图、场景图" /></div>
            <div className="modal-actions"><button className="btn" onClick={() => setRename(null)}>取消</button><button className="btn btn-primary" onClick={saveRename}>保存</button></div>
          </div>
        </div>
      )}
      {moving && (
        <MoveAssetModal
          title="移动素材"
          hint={`${moving.name}：文件将移动到目标分类文件夹，界面与磁盘同步归档`}
          defaultValue={moving.category || '挂耳咖啡'}
          confirmLabel="移动归档"
          onConfirm={async (cat) => { await doMoveWithCat(cat); }}
          onClose={() => setMoving(null)}
        />
      )}
      {regen && (
        <div className="modal-overlay" onClick={() => setRegen(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>回炉重绘</h2>
            <div className="form-row">
              <label className="field-label">素材</label>
              <span className="field-static">{regen.name}</span>
            </div>
            <div className="form-row">
              <label className="field-label">提示词</label>
              <textarea rows={4} value={regen.prompt} onChange={(e) => setRegen({ ...regen, prompt: e.target.value })} placeholder="描述你想要重新生成什么样的图..." />
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setRegen(null)} disabled={regen.busy}>取消</button>
              <button className="btn btn-primary" onClick={doRegenerate} disabled={regen.busy}>{regen.busy ? '生成中…' : '重新生成'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
    );
  };

  const renderCreationStage = () => (
    <div className="stage-page">
      <div className="page-subhead">
        <span className="stage-hint">创作产物由 AI/LLM 网关真实生成并持久化状态；未配置网关时如实标记失败，绝不虚构结果。</span>
        {perms.create && <button className="btn btn-primary" onClick={() => setNewTask(true)}>＋ 新建任务</button>}
      </div>
      {drafted.length === 0 ? <div className="empty">尚无创作任务。点击「新建任务」选择主题、渠道与参考素材发起创作。</div> : (
        <div className="content-table">
          <div className="table-header">
            <span className="col-title">标题</span><span className="col-platform">渠道</span>
            <span className="col-status">状态</span><span className="col-draft">产物</span><span className="col-actions">操作</span>
          </div>
          {drafted.map((c: CF) => {
            const t = taskState(tasksMap[c.id] || []);
            return (
              <div key={c.id} className="table-row">
                <span className="col-title" style={{ cursor: 'pointer', color: 'var(--primary)' }} onClick={() => setContentDetail(c)}>{c.title}</span>
                <span className="col-platform">{(Array.isArray(c.platforms) ? c.platforms : []).map((p: string) => PLATFORM_LABELS[p] || p).join('、') || '—'}</span>
                <span className={`col-status status-${c.status}`}>
                  {CONTENT_STATUS[c.status] || c.status}
                  {c.status === 'generating' && genProgress[c.id] != null && <span className="hint-inline"> {genProgress[c.id]}%</span>}
                </span>
                <span className={`col-draft status-${c.status}`}>{t.label}</span>
                <span className="col-actions">
                  <button className="btn btn-sm" onClick={() => setContentDetail(c)}>详情</button>
                  {t.error && <span className="err-text" title={t.error}>失败</span>}
                  {(t.state === 'failed' || c.status === 'failed') && perms.create && <button className="btn btn-sm" onClick={() => retryGenerate(c.id)}>重试创作</button>}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {newTask && <NewTaskModal defaultTopic="" onClose={() => setNewTask(false)} onSubmit={submitNewTask} assets={data.assets} />}
      {contentDetail && (
        <div className="modal-overlay" onClick={() => setContentDetail(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{contentDetail.title}</h2>
            <div className="modal-body">
              <div className="field"><label>发布渠道</label><div>{(Array.isArray(contentDetail.platforms) ? contentDetail.platforms : []).map((p: string) => PLATFORM_LABELS[p] || p).join('、')}</div></div>
              <div className="field"><label>状态</label><div>{CONTENT_STATUS[contentDetail.status] || contentDetail.status}</div></div>
              <div className="field"><label>正文</label><pre>{contentDetail.body || '（尚未生成）'}</pre></div>
              {contentDetail.script && <div className="field"><label>视频脚本</label><pre>{contentDetail.script}</pre></div>}
              {!!contentDetail.asset_ids?.length && (
                <div className="field"><label>关联素材</label>
                  <div className="content-assets">{contentDetail.asset_ids.map((id: string) => {
                    const a = (data.assets || []).find((item: CF) => item.id === id);
                    return a ? <div key={id} className="content-asset"><img src={api.getAssetUrl(id)} alt={a.name} /><span>{a.origin === 'AI_GENERATED' ? 'AI 生成' : '原始素材'} · {a.name}</span></div> : null;
                  })}</div>
                </div>
              )}
            </div>
            <div className="modal-actions"><button className="btn" onClick={() => setContentDetail(null)}>关闭</button></div>
          </div>
        </div>
      )}
    </div>
  );

  const renderSynthesisStage = () => (
    <div className="stage-page">
      <div className="page-subhead">
        <span className="stage-hint">将创作产物 + 素材 + 渠道组合为内容包，版本号自动递增（不再写死 V4）。</span>
        {perms.create && synthesizable.length > 1 && <button className="btn" disabled={busy} onClick={batchSynthesizeAll}>批量合成（{synthesizable.length}）</button>}
      </div>
      {synthesizable.length === 0 ? <div className="empty">暂无待合成内容。请先在「创作素材库」完成创作。</div> : (
        <div className="content-table">
          <div className="table-header">
            <span className="col-title">标题</span><span className="col-platform">渠道</span><span className="col-status">状态</span><span className="col-actions">操作</span>
          </div>
          {synthesizable.map((c: CF) => (
            <div key={c.id} className="table-row">
              <span className="col-title">{c.title}</span>
              <span className="col-platform">{(Array.isArray(c.platforms) ? c.platforms : []).map((p: string) => PLATFORM_LABELS[p] || p).join('、') || '—'}</span>
              <span className={`col-status status-${c.status}`}>{CONTENT_STATUS[c.status] || c.status}(v{c.version || 0})</span>
              <span className="col-actions">
                {perms.create && <button className="btn btn-sm" disabled={busy} onClick={() => synthesize(c.id)}>合成内容包</button>}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderReviewStage = () => (
    <div className="stage-page">
      <div className="page-subhead">
        <div className="header-actions">
          {AUDIT_TYPES.map((t) => (
            <label key={t.value} className="filter-chip checkbox" style={{ padding: '6px 12px' }}>
              <input type="checkbox" checked={auditTypes.includes(t.value)} onChange={(e) => setAuditTypes((p) => e.target.checked ? [...p, t.value] : p.filter((x) => x !== t.value))} /> {t.label}
            </label>
          ))}
          <label className="filter-chip checkbox" style={{ padding: '6px 12px' }}>
            <input type="checkbox" checked={strictMode} onChange={(e) => setStrictMode(e.target.checked)} /> 严格模式（建议也阻塞）
          </label>
          {perms.review && <button className="btn btn-sm" disabled={busy} onClick={batchAuditAll}>批量审核</button>}
        </div>
      </div>
      {reviewable.length === 0 ? <div className="empty">暂无待审核内容。请先在「自动合成中心」生成内容包。</div> : (
        <div className="content-table">
          <div className="table-header">
            <span className="col-title">标题</span><span className="col-status">状态</span><span className="col-draft">审核记录</span><span className="col-actions">操作</span>
          </div>
          {reviewable.map((c: CF) => {
            const audits = (data.audits || []).filter((a: CF) => a.content_id === c.id).slice(0, 2);
            return (
              <div key={c.id} className="table-row">
                <span className="col-title">{c.title} <span className="hint-inline">v{c.version || 0}</span></span>
                <span className={`col-status status-${c.status}`}>{CONTENT_STATUS[c.status] || c.status}</span>
                <span className="col-draft">
                  {audits.length === 0 ? '—' : audits.map((a: CF) => <div key={a.id} className={`audit-eye audit-${a.status}`} title={a.summary}>{a.audit_type} → {a.status}</div>)}
                </span>
                <span className="col-actions">
                  {perms.review && <button className="btn btn-sm" disabled={busy} onClick={() => runAudit(c.id)}>运行审核</button>}
                  {perms.create && <button className="btn btn-sm" disabled={busy} onClick={() => returnToDraft(c.id)} title="退回草稿重新编辑/合成；已排期任务自动取消">退回草稿</button>}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const renderConfirmStage = () => (
    <div className="stage-page">
      <div className="page-subhead">
        <span className="stage-hint">锁定前会强制校验素材、合成内容包、审核三者是否全部完成。</span>
        {perms.manage && confirmable.some((c: CF) => confirmValidation(c).ready) && (
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={batchConfirmAll}>批量锁定</button>
        )}
      </div>
      {confirmable.length === 0 ? <div className="empty">暂无待确认内容（处于待审核状态）。</div> : (
        <div className="content-table">
          <div className="table-header">
            <span className="col-title">标题</span><span className="col-status">校验</span><span className="col-actions">操作</span>
          </div>
          {confirmable.map((c: CF) => {
            const v = confirmValidation(c);
            return (
              <div key={c.id} className="table-row">
                <span className="col-title">{c.title} <span className="hint-inline">v{c.version || 0}</span></span>
                <span className="col-status">
                  <span className={`check-item ${v.hasAssets ? 'pass' : 'fail'}`}>素材{v.hasAssets ? '✓' : '✗'}</span>
                  <span className={`check-item ${v.hasPack ? 'pass' : 'fail'}`}>合成{v.hasPack ? '✓' : '✗'}</span>
                  <span className={`check-item ${v.passed ? 'pass' : 'fail'}`}>审核{v.passed ? '✓' : '✗'}</span>
                </span>
                <span className="col-actions">
                  <button className="btn btn-sm btn-primary" disabled={busy || !perms.manage || !v.ready} onClick={() => doConfirm(c.id)}>锁定并确认</button>
                  {perms.create && <button className="btn btn-sm" disabled={busy} onClick={() => returnToDraft(c.id)} title="退回草稿重新编辑/合成">退回草稿</button>}
                  {!v.ready && <span className="err-text">前置未完成</span>}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const renderPublishStage = () => (
    <div className="stage-page">
      <div className="queue-bar">
        <div className="queue-state">
          <span>等待 <b>{queueState?.waiting ?? '—'}</b></span>
          <span>进行中 <b>{queueState?.active ?? '—'}</b></span>
          <span>延迟 <b>{queueState?.delayed ?? '—'}</b></span>
          <span>失败 <b className={queueState?.failed ? 'danger' : ''}>{queueState?.failed ?? '—'}</b></span>
          <span>完成 <b>{queueState?.completed ?? '—'}</b></span>
          <span className={`tag ${queueState?.paused ? 'tag-warn' : 'tag-ok'}`}>{queueState?.paused ? '已暂停' : '运行中'}</span>
        </div>
        <div className="header-actions">
          {perms.manage && !queueState?.paused && <button className="btn btn-sm" disabled={busy} onClick={async () => { await api.publishPauseAll(); refresh(); }}>暂停全部发布</button>}
          {perms.manage && queueState?.paused && <button className="btn btn-sm btn-primary" onClick={async () => { await api.publishResumeAll(); refresh(); }}>恢复全部发布</button>}
        </div>
      </div>

      <div className="publish-form">
        <div className="form-row">
          <select onChange={(e) => setSelContent(e.target.value)} value={selContent}>
            <option value="">选择内容发布（待审核/已批准均可，与后端规则一致）</option>
            {publishable.map((c: CF) => <option key={c.id} value={c.id} disabled={!['review', 'approved'].includes(c.status)}>{c.title}（{CONTENT_STATUS[c.status]}）</option>)}
          </select>
        </div>
        {accounts.length > 0 && (
          <div className="form-row">
            <label className="field-label">发布账号（可多选）：</label>
            <div className="checkbox-group">
              {accounts.map((a: CF) => (
                <label key={a.id} className="checkbox-label">
                  <input type="checkbox" checked={pubSelAcc.includes(a.id)} onChange={() => toggleAcc(a.id)} />
                  {PLATFORM_LABELS[a.platform] || a.platform} - {a.account_name}
                </label>
              ))}
            </div>
          </div>
        )}
        {accounts.length === 0 && <div className="empty-inline">暂无平台账号，请在「系统设置」中添加。</div>}
        <div className="form-row">
          <label className="field-label">定时发布（可选，留空立即发布）</label>
          <input type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} />
        </div>
        <button className="btn btn-primary" disabled={busy || !selContent || !pubSelAcc.length || !perms.publish} onClick={createPublish}>{scheduleAt ? `定时发布（${pubSelAcc.length} 个账号）` : `投递发布（${pubSelAcc.length} 个账号）`}</button>
      </div>

      {awaitingConfirm.length > 0 && (
        <div className="stage-subhead" style={{ marginTop: 16 }}>
          <span className="stage-hint">以下内容已进入平台草稿、等待人工复核确认（系统不自动伪造发布成功）：</span>
        </div>
      )}
      {awaitingConfirm.length > 0 && (
        <div className="content-table" style={{ marginTop: 8 }}>
          <div className="table-header">
            <span className="col-title">内容</span><span className="col-status">状态</span><span className="col-actions">操作</span>
          </div>
          {awaitingConfirm.map((c: CF) => (
            <div key={c.id} className="table-row">
              <span className="col-title">{c.title} <span className="hint-inline">v{c.version || 0}</span></span>
              <span className="col-status">发布中（草稿已保存）</span>
              <span className="col-actions">
                {perms.publish && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => confirmPublished(c.id)}>确认已发布</button>}
                {perms.create && <button className="btn btn-sm" disabled={busy} onClick={() => returnToDraft(c.id)}>退回草稿</button>}
              </span>
            </div>
          ))}
        </div>
      )}

      {(data.publishJobs || []).length === 0 ? <div className="empty">发布队列为空</div> : (
        <div className="content-table">
          <div className="table-header">
            <span className="col-title">内容</span><span className="col-platform">状态</span><span className="col-draft">草稿链接</span><span className="col-actions">操作</span>
          </div>
          {(data.publishJobs || []).map((j: CF) => {
            const content = (data.contents || []).find((c: CF) => c.id === j.content_id);
            return (
              <div key={j.id} className="table-row">
                <span className="col-title">{content?.title || j.content_id}{j.scheduled_at && <span className="hint-inline">排期 {new Date(j.scheduled_at).toLocaleString()}</span>}</span>
                <span className={`col-status status-${j.status}`}>{PUBLISH_STATUS[j.status] || j.status}</span>
                <span className="col-draft">{j.draft_url ? <a href={j.draft_url} target="_blank" rel="noreferrer">查看草稿</a> : '—'}</span>
                <span className="col-actions">
                  <button className="btn btn-sm" onClick={() => api.publishDetail(j.id).then(setJobDetail).catch((e: any) => flashErr(e.message))}>详情</button>
                  {(j.status === 'failed' || j.status === 'cancelled') && perms.publish && <button className="btn btn-sm" onClick={async () => { try { await api.publishRetry(j.id); toast('已重新入队'); refresh(); } catch (e) { flashErr((e as any).message); } }}>重试</button>}
                  {!['published', 'draft_saved'].includes(j.status) && perms.publish && <button className="btn btn-sm danger" onClick={async () => { if (await confirmDialog({ title: '取消发布任务', danger: true, message: '取消该发布任务？' })) { try { await api.publishCancel(j.id); refresh(); } catch (e) { flashErr((e as any).message); } } }}>取消</button>}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {jobDetail && (
        <div className="modal-overlay" onClick={() => setJobDetail(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>发布任务详情</h2>
            <div className="modal-body">
              <div className="field"><label>内容</label><pre>{jobDetail.content?.title || '—'}</pre></div>
              <div className="field"><label>状态 / 尝试次数</label><div>{PUBLISH_STATUS[jobDetail.job?.status] || jobDetail.job?.status} · 尝试 {jobDetail.job?.attempt_count ?? 0} 次</div></div>
              <div className="field"><label>错误</label><pre>{jobDetail.job?.error || '无'}</pre></div>
              <div className="field"><label>执行步骤</label>{(jobDetail.runs?.length ? jobDetail.runs.map((r: CF, i: number) => <div key={i} className="run-line">{r.step}: {r.status} {r.screenshot_key ? '【截图】' : ''}</div>) : '—')}</div>
            </div>
            <div className="modal-actions"><button className="btn" onClick={() => setJobDetail(null)}>关闭</button></div>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="workbench">
      <div className="top-sticky">
        <div className="page-header">
          <h1>七阶段工作台 {brand ? `· ${brand.name}` : ''}</h1>
          <div className="header-actions">
            <button className="btn" onClick={() => setShowConnectors(true)}>连接器管理</button>
            <button className="btn" onClick={() => setStage('logs')}>运行日志</button>
            <button className="btn" onClick={() => setStage('permissions')}>权限</button>
            <button className="btn" onClick={() => { setStage('raw'); setRawTrashMode(true); }}>回收站</button>
            <button className="btn theme-toggle" onClick={toggleTheme} aria-label="切换白天黑夜" title="切换白天黑夜">{theme === 'dark' ? '☀️ 白天' : '🌙 黑夜'}</button>
          </div>
        </div>

        <div className="stage-tabs">
          {STAGES.map((s) => <button key={s.id} className={`stage-tab ${stage === s.id ? 'active' : ''}`} onClick={() => setStage(s.id)}>{s.label}</button>)}
        </div>

        {['creation', 'synthesis', 'review', 'confirm', 'publish'].includes(stage) && (
          <div className="stage-summary">
            {stage === 'creation' && <span>创作中 <b>{data.steps?.creation ?? 0}</b></span>}
            {stage === 'synthesis' && <span>草稿 <b>{data.steps?.drafted ?? 0}</b></span>}
            {stage === 'review' && <span>待审核 <b>{data.steps?.review ?? 0}</b></span>}
            {stage === 'confirm' && <span>已批准 <b>{data.steps?.confirmed ?? 0}</b></span>}
            {stage === 'publish' && <span>发布中/已发布 <b>{data.steps?.publishing ?? 0}</b></span>}
          </div>
        )}
      </div>

      {notice && <div className="notice info">{notice}</div>}
      {err && <div className="notice error">{err}</div>}

      <div className="stage-body">
        {stage === 'raw' && renderRawStage()}
        {stage === 'materials' && renderAssetStage()}
        {stage === 'creation' && renderCreationStage()}
        {stage === 'synthesis' && renderSynthesisStage()}
        {stage === 'review' && renderReviewStage()}
        {stage === 'confirm' && renderConfirmStage()}
        {stage === 'publish' && renderPublishStage()}
        {stage === 'logs' && <LogsSection role={role} />}
        {stage === 'permissions' && renderPermissionStage()}
      </div>

      {showConnectors && (
        <ConnectorsModal
          canManage={perms.manage}
          onClose={() => setShowConnectors(false)}
          onToast={toast}
          onError={flashErr}
        />
      )}
    </div>
  );

  function renderPermissionStage() {
    const activeAcc = me?.id || 'panel-admin';
    return (
      <div className="stage-page">
        <div className="page-subhead"><span className="stage-hint">服务端 RBAC 已启用：创作(create)/审核(review)/最终确认与管理(manage)/发布(publish)均在 API 层强制校验；界面权限由当前登录身份（{me?.role || '加载中'}）驱动，前端不再提供角色切换演示。</span></div>
        <div className="content-table">
          <div className="table-header"><span className="col-title">成员</span><span className="col-status">角色</span><span className="col-draft">当前</span><span className="col-actions">操作</span></div>
          {members.length === 0 && (
            <div className="empty-inline">尚无服务端成员记录（加载中或接口未通）</div>
          )}
          {members.map((m) => (
            <div key={m.id} className={`table-row ${activeAcc === m.id ? 'row-active' : ''}`}>
              <span className="col-title">{m.display_name || m.id}</span>
              <span className="col-status">{m.role}</span>
              <span className="col-draft">{activeAcc === m.id ? '当前账号' : '—'}</span>
              <span className="col-actions">
                {activeAcc === m.id
                  ? <span className="tag tag-ok">登录身份</span>
                  : <select
                      value={m.role}
                      disabled={!perms.manage}
                      title={perms.manage ? '调整成员角色' : '仅所有者（manage）可调整成员角色'}
                      onChange={(e) => serverSwitchRole(m.id, e.target.value)}
                    >
                      {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                    </select>}
              </span>
            </div>
          ))}
        </div>
        <div className="empty-inline" style={{ marginTop: 12, opacity: 0.8 }}>
          当前登录账号：<b>{me?.display_name || me?.id || 'panel-admin'}</b>（角色 <b>{me?.role || '…'}</b>）。下方矩阵为服务端权限的真实映射，只读展示。
        </div>
        <div className="content-table" style={{ marginTop: 16 }}>
          <div className="table-header"><span className="col-title">角色矩阵（服务端对齐）</span><span className="col-status">创作/合成</span><span className="col-draft">审核</span><span className="col-actions">发布 · 管理</span></div>
          {ROLES.map((r) => {
            const active = role === r.value;
            const p = PERMISSION_MATRIX[r.value] || EMPTY_PERMS;
            return (
              <div key={r.value} className={`table-row ${active ? 'row-active' : ''}`}>
                <span className="col-title">{r.label} <span className="hint-inline">{r.desc}</span></span>
                <span className="col-status">{p.create ? '✓' : '✗'}</span>
                <span className="col-draft">{p.review ? '✓' : '✗'}</span>
                <span className="col-actions">
                  {p.publish ? '✓' : '✗'} · {p.manage ? '✓' : '✗'}
                  {active && <span className="tag tag-ok" style={{ marginLeft: 8 }}>当前角色</span>}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }
}

/** 连接器管理：健康状态 + 管理端配置（仅 owner 可保存；api_key 只写不回显）+ 试运行。 */
function ConnectorsModal({ canManage, onClose, onToast, onError }: { canManage: boolean; onClose: () => void; onToast: (m: string) => void; onError: (m: string) => void }) {
  const [list, setList] = useState<CF[]>([]);
  const [editing, setEditing] = useState<CF>(null);
  const [form, setForm] = useState({ base_url: '', api_key: '', model: '' });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<CF>(null);
  const load = useCallback(() => { api.connectors().then(setList).catch((e) => onError(e.message)); }, [onError]);
  useEffect(() => { load(); }, [load]);
  const CONFIGURABLE = new Set(['tool-image', 'tool-video']);
  const startEdit = (conn: CF) => {
    setEditing(conn);
    setForm({ base_url: conn.config?.base_url || '', api_key: '', model: conn.config?.model || '' });
  };
  const save = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      await api.saveConnectorConfig(editing.id, {
        base_url: form.base_url.trim(),
        api_key: form.api_key.trim(),
        model: form.model.trim(),
      });
      onToast(`${editing.name} 配置已保存（密钥不回显）`);
      setEditing(null);
      load();
    } catch (e) { onError((e as any).message); }
    finally { setBusy(false); }
  };
  return (
    <>
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 760 }}>
        <h2>连接器管理</h2>
        <div className="empty-inline" style={{ marginBottom: 8 }}>
          未配置的连接器不会虚构执行结果；配置保存到服务端数据库，api_key 仅写入、不回显明文。
        </div>
        <div className="content-table">
          <div className="table-header">
            <span className="col-title">连接器</span><span className="col-platform">能力</span>
            <span className="col-status">健康</span><span className="col-actions">配置</span>
          </div>
          {list.map((conn) => (
            <div key={conn.id} className="table-row">
              <span className="col-title">{conn.name} <span className="hint-inline">{conn.id}</span></span>
              <span className="col-platform" style={{ fontSize: 12 }}>{(conn.capabilities || []).join('、')}</span>
              <span className="col-status">
                <span className={`tag ${conn.health?.status === 'healthy' ? 'tag-ok' : conn.health?.status === 'unconfigured' ? '' : 'tag-warn'}`} title={conn.health?.message}>
                  {conn.health?.status || '—'}
                </span>
                {conn.configured && <span className="tag tag-ok" style={{ marginLeft: 4 }}>已配置</span>}
              </span>
              <span className="col-actions">
                {CONFIGURABLE.has(conn.id)
                  ? (canManage
                      ? <button className="btn btn-sm" onClick={() => startEdit(conn)}>{conn.configured ? '修改配置' : '配置'}</button>
                      : <span className="hint-inline">仅所有者可配置</span>)
                  : <span className="hint-inline">{conn.id.startsWith('publisher') ? '凭据在「系统设置」平台账号中' : '—'}</span>}
                <button className="btn btn-sm" style={{ marginLeft: 6 }} onClick={() => setTesting(conn)} title="直接调用一次该连接器，验证链路">试运行</button>
              </span>
            </div>
          ))}
        </div>
        {editing && (
          <div style={{ marginTop: 12 }}>
            <h3 style={{ margin: '4px 0 8px' }}>配置 {editing.name}</h3>
            <div className="form-row"><label className="field-label">服务地址（base_url）</label><input value={form.base_url} onChange={(e) => setForm({ ...form, base_url: e.target.value })} placeholder="如 https://api.example.com/v1（留空清除）" /></div>
            <div className="form-row"><label className="field-label">API Key</label><input type="password" value={form.api_key} onChange={(e) => setForm({ ...form, api_key: e.target.value })} placeholder={editing.config?.api_key ? '已设置（留空保持不变）' : '未设置'} /></div>
            <div className="form-row"><label className="field-label">模型（可选）</label><input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="如 gpt-image-1" /></div>
            <div className="modal-actions">
              <button className="btn" onClick={() => setEditing(null)}>取消</button>
              <button className="btn btn-primary" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存配置'}</button>
            </div>
          </div>
        )}
        {testing && <ConnectorTestModal connector={testing} onClose={() => setTesting(null)} onToast={onToast} onError={onError} />}
        <div className="modal-actions" style={{ marginTop: 8 }}>
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
    </>
  );
}

/** 试运行：直接调用 POST /connectors/:id/execute，按连接器类型构造最小合法 payload，结果如实展示。 */
function ConnectorTestModal({ connector, onClose, onToast, onError }: { connector: CF; onClose: () => void; onToast: (m: string) => void; onError: (m: string) => void }) {
  const [input, setInput] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [result, setResult] = useState<CF>(null);
  const [busy, setBusy] = useState(false);
  const id = String(connector.id || '');
  const needsPrompt = id === 'tool-image';
  const needsTopic = id === 'tool-copy';
  const needsText = id === 'tool-review' || id.startsWith('publisher-');

  const buildPayload = () => {
    if (needsPrompt) return { prompt: input.trim() };
    if (needsTopic) return { topic: input.trim(), platform: 'xiaohongshu' };
    if (id.startsWith('publisher-')) return { platform: 'xiaohongshu', title: input.trim(), body: bodyText.trim() };
    return { title: input.trim(), body: bodyText.trim() };
  };

  const run = async () => {
    setBusy(true); setResult(null);
    try {
      const r = await api.runConnector(id, {
        taskId: 'test-run',
        inputAssetIds: [],
        idempotencyKey: `test-${id}-${Date.now()}`,
        payload: buildPayload(),
      });
      setResult(r);
      onToast(`试运行完成：${r.status}`);
    } catch (e) { onError((e as any).message); }
    finally { setBusy(false); }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 640 }}>
        <h2>试运行 · {connector.name}</h2>
        <div className="empty-inline" style={{ marginBottom: 8 }}>
          直接调用一次该连接器（{id}）。未配置的连接器会如实返回 requires_configuration，不会虚构结果。
        </div>
        {(needsPrompt || needsTopic || needsText) && (
          <div className="form-row">
            <label className="field-label">{needsPrompt ? '图像描述（prompt）' : needsTopic ? '内容主题' : '标题'}</label>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={needsPrompt ? '如：一杯挂耳咖啡的温暖特写' : needsTopic ? '如：秋季新品咖啡推荐' : '测试标题'} />
          </div>
        )}
        {needsText && (
          <div className="form-row">
            <label className="field-label">正文</label>
            <textarea rows={4} value={bodyText} onChange={(e) => setBodyText(e.target.value)} placeholder="测试正文（发布连接器需要平台登录态才会真正保存草稿）" />
          </div>
        )}
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>关闭</button>
          <button className="btn btn-primary" disabled={busy || ((needsPrompt || needsTopic) && !input.trim())} onClick={run}>{busy ? '执行中…' : '执行'}</button>
        </div>
        {result && (
          <div className="notice info" style={{ marginTop: 12, whiteSpace: 'pre-wrap' }}>
            <div><b>状态：</b>{String(result.status)}</div>
            <div><b>消息：</b>{String(result.message || '—')}</div>
            {Array.isArray(result.outputs) && result.outputs.length > 0 && (
              <div><b>产物：</b>{result.outputs.map((o: CF, i: number) => <span key={i}>{o.name || o.kind}{i < result.outputs.length - 1 ? '、' : ''}</span>)}</div>
            )}
            {Array.isArray(result.findings) && result.findings.length > 0 && (
              <div style={{ marginTop: 4 }}><b>审核发现：</b>{result.findings.map((f: CF, i: number) => <div key={i}>· [{f.severity}] {f.message}</div>)}</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function NewTaskModal({ defaultTopic, onClose, onSubmit, assets }: { defaultTopic: string; onClose: () => void; onSubmit: (d: CF) => void; assets: CF[] }) {
  const { brand } = useStore();
  const [topic, setTopic] = useState(defaultTopic);
  const [platforms, setPlatforms] = useState<string[]>([]);
  const [assetIds, setAssetIds] = useState<string[]>([]);
  const [includeImage, setIncludeImage] = useState(true);
  const [includeScript, setIncludeScript] = useState(true);
  const [errMsg, setErrMsg] = useState<string>('');
  const images = (assets || []).filter((a: CF) => !a.is_trashed && a.mime_type?.startsWith('image/'));
  const toggleP = (v: string) => setPlatforms((p) => p.includes(v) ? p.filter((x) => x !== v) : [...p, v]);
  const toggleA = (id: string) => setAssetIds((p) => p.includes(id) ? p.filter((x) => x !== id) : [...p, id]);
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal create-modal" onClick={(e) => e.stopPropagation()}>
        <h2>新建创作任务</h2>
        {errMsg && <div className="notice error">{errMsg}</div>}
        <div className="form-row"><label className="field-label">内容主题</label><input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="如：秋季新品咖啡推荐" /></div>
        <div className="form-row"><label className="field-label">发布渠道（可多选）</label>
          <div className="checkbox-group">{[['xiaohongshu', '小红书'], ['wechat_public', '公众号'], ['douyin', '抖音']].map(([v, l]) => <label key={v} className="checkbox-label"><input type="checkbox" checked={platforms.includes(v)} onChange={() => toggleP(v)} />{l}</label>)}</div>
        </div>
        <div className="form-row options">
          <label><input type="checkbox" checked={includeImage} onChange={(e) => setIncludeImage(e.target.checked)} /> 生成配图</label>
          <label><input type="checkbox" checked={includeScript} onChange={(e) => setIncludeScript(e.target.checked)} /> 生成视频脚本</label>
        </div>
        <div className="form-row">
          <label className="field-label">AI 原始参考素材（可多选）</label>
          {images.length === 0 ? <div className="empty-inline">请先在素材库上传或导入素材</div> : (
            <div className="reference-assets">
              {images.map((a: CF) => (
                <label key={a.id} className={`reference-asset ${assetIds.includes(a.id) ? 'selected' : ''}`}>
                  <input type="checkbox" checked={assetIds.includes(a.id)} onChange={() => toggleA(a.id)} />
                  <img src={api.getAssetUrl(a.id)} alt={a.name} loading="lazy" /><span title={a.name}>{a.name}</span>
                </label>
              ))}
            </div>
          )}
        </div>
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={() => {
            if (!brand) return setErrMsg('请先选择品牌');
            if (!topic.trim()) return setErrMsg('请先输入内容主题');
            if (!platforms.length) return setErrMsg('请至少选择一个发布渠道');
            onSubmit({ brand_id: brand.id, topic: topic.trim(), platforms, asset_ids: assetIds, include_image: includeImage, include_script: includeScript });
          }}>发起创作</button>
        </div>
      </div>
    </div>
  );
}

function LogsSection({ role }: { role: string }) {
  const canExport = ['owner', 'editor'].includes(role);
  const [logs, setLogs] = useState<CF[]>([]);
  const [filter, setFilter] = useState('ALL');
  useEffect(() => { api.logs({ limit: 300 }).then(setLogs).catch(console.error); }, []);
  const visible = logs.filter((l: CF) => filter === 'ALL' || l.entity === filter);
  const exportLogs = () => {
    const blob = new Blob([JSON.stringify(visible, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = `brandpilot-logs-${new Date().toISOString().slice(0, 10)}.json`; a.click(); URL.revokeObjectURL(url);
  };
  return (
    <div className="stage-page">
      <div className="page-subhead">
        <div className="filter-bar">
          <button className={`filter-chip ${filter === 'ALL' ? 'active' : ''}`} onClick={() => setFilter('ALL')}>全部</button>
          {['asset', 'content', 'publish_job'].map((e) => <button key={e} className={`filter-chip ${filter === e ? 'active' : ''}`} onClick={() => setFilter(e)}>{e}</button>)}
        </div>
        {canExport && <button className="btn" onClick={exportLogs}>导出日志</button>}
      </div>
      {logs.length === 0 ? <div className="empty">暂无日志</div> : (
        <div className="content-table log-table">
          {visible.map((l: CF) => (
            <div key={l.id} className="table-row log-row">
              <span className="log-time">{new Date(l.created_at).toLocaleString()}</span>
              <span className="log-action">{l.action}</span>
              <span className="log-entity">{l.entity}</span>
              <span className="log-detail">{l.detail}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}