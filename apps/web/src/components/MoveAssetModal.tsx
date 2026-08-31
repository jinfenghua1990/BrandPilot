import { useState } from 'react';
import { BATCH_CATS } from '../constants';

interface MoveAssetModalProps {
  title: string;
  hint: string;
  defaultValue?: string;
  confirmLabel?: string;
  /** 可选目标分类列表（默认素材库 BATCH_CATS；原始库传 rawCats 分类名） */
  categories?: string[];
  /** 双维度模式：目标库（类型）+ 目标分类（地方）。传入后忽略 categories 平铺列表 */
  groups?: { lib: string; cats: string[] }[];
  onConfirm: (category: string, lib?: string) => Promise<void>;
  onClose: () => void;
}

/** 素材移动归档公共弹窗：支持「类型（库）+ 地方（分类）」双维度选择 */
export function MoveAssetModal({ title, hint, defaultValue = '挂耳咖啡', confirmLabel = '移动', categories, groups, onConfirm, onClose }: MoveAssetModalProps) {
  if (groups?.length) {
    return (
      <GroupedMoveModal title={title} hint={hint} confirmLabel={confirmLabel} groups={groups} defaultValue={defaultValue} onConfirm={onConfirm} onClose={onClose} />
    );
  }
  const cats = categories?.length ? categories : BATCH_CATS;
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        <p style={{ fontSize: 13, color: 'var(--text-2, #666)', margin: '0 0 10px' }}>{hint}</p>
        <div className="form-row">
          <label className="field-label">目标分类</label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%' }}>
            <select defaultValue={defaultValue} id="move-asset-cat" style={{ flex: 1 }}>
              {cats.map((c: string) => <option key={c} value={c}>{c}</option>)}
            </select>
            <div className="modal-actions" style={{ margin: 0 }}>
              <button className="btn" onClick={onClose}>取消</button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  const cat = (document.getElementById('move-asset-cat') as HTMLSelectElement)?.value || defaultValue;
                  await onConfirm(cat);
                }}
              >{confirmLabel}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 双维度选择：类型（目标库）→ 地方（目标分类） */
function GroupedMoveModal({ title, hint, groups, defaultValue, confirmLabel, onConfirm, onClose }: {
  title: string; hint: string; groups: { lib: string; cats: string[] }[]; defaultValue: string;
  confirmLabel: string; onConfirm: (category: string, lib?: string) => Promise<void>; onClose: () => void;
}) {
  // 初始分类落在哪个库就默认选哪个
  const initLib = groups.find((g) => g.cats.includes(defaultValue))?.lib || groups[0].lib;
  const [lib, setLib] = useState(initLib);
  const activeCats = groups.find((g) => g.lib === lib)?.cats || [];
  const [cat, setCat] = useState(activeCats.includes(defaultValue) ? defaultValue : activeCats[0] || defaultValue);
  const [busy, setBusy] = useState(false);

  const switchLib = (l: string) => {
    setLib(l);
    const cs = groups.find((g) => g.lib === l)?.cats || [];
    setCat(cs[0] || '');
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        <p style={{ fontSize: 13, color: 'var(--text-2, #666)', margin: '0 0 10px' }}>{hint}</p>
        <div className="form-row">
          <label className="field-label">类型（移到哪个库）</label>
          <div className="lib-select-row">
            {groups.map((g) => (
              <button key={g.lib} type="button" className={`lib-chip ${lib === g.lib ? 'active' : ''}`} onClick={() => switchLib(g.lib)}>
                {g.lib}
              </button>
            ))}
          </div>
        </div>
        <div className="form-row">
          <label className="field-label">地方（目标分类）</label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', width: '100%' }}>
            <select value={cat} onChange={(e) => setCat(e.target.value)} style={{ flex: 1 }} disabled={activeCats.length === 0}>
              {activeCats.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <div className="modal-actions" style={{ margin: 0 }}>
              <button className="btn" onClick={onClose}>取消</button>
              <button
                className="btn btn-primary" disabled={busy || !cat}
                onClick={async () => { setBusy(true); try { await onConfirm(cat, lib); } finally { setBusy(false); } }}
              >{busy ? '移动中…' : confirmLabel}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
