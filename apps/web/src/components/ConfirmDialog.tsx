import { useEffect, useState } from 'react';

export type ConfirmOptions = { title: string; message: string; danger?: boolean; confirmText?: string };

let ask: ((o: ConfirmOptions) => Promise<boolean>) | null = null;

/**
 * 全局确认弹窗（替代原生 window.confirm，与页内 notice 体系统一视觉）。
 * 返回 Promise<boolean>；宿主未挂载时回退原生 confirm。
 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return ask ? ask(opts) : Promise.resolve(window.confirm(opts.message));
}

type State = ConfirmOptions & { resolve: (v: boolean) => void };

export function ConfirmHost() {
  const [state, setState] = useState<State | null>(null);

  useEffect(() => {
    ask = (opts) => new Promise<boolean>((resolve) => setState({ ...opts, resolve }));
    return () => { ask = null; };
  }, []);

  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };

  // Esc=取消 / Enter=确定。捕获阶段监听并阻断冒泡，
  // 避免页面层（如工作台）的 Esc 处理器同时关闭底下的弹窗。
  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(false); }
      else if (e.key === 'Enter') { e.stopPropagation(); close(true); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [state]);

  if (!state) return null;
  return (
    <div className="modal-overlay confirm-overlay" onClick={() => close(false)}>
      <div className="modal confirm-modal" onClick={(e) => e.stopPropagation()}>
        <h3 className="confirm-title">{state.title}</h3>
        <p className="confirm-message">{state.message}</p>
        <div className="modal-actions">
          <button className="btn" onClick={() => close(false)}>取消</button>
          <button className={`btn ${state.danger ? 'btn-danger' : 'btn-primary'}`} autoFocus onClick={() => close(true)}>
            {state.confirmText || '确定'}
          </button>
        </div>
      </div>
    </div>
  );
}
