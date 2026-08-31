import { create } from 'zustand';

interface BrandPilotState {
  brand: any | null;
  assets: any[];
  contents: any[];
  publishJobs: any[];
  loading: boolean;
  error: string | null;
  view: string;
  setBrand: (brand: any | null) => void;
  setAssets: (assets: any[]) => void;
  setContents: (contents: any[]) => void;
  setPublishJobs: (jobs: any[]) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setView: (view: string) => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
}

export const useStore = create<BrandPilotState>((set) => ({
  brand: null, assets: [], contents: [], publishJobs: [],
  loading: false, error: null,
  // 位置持久化：刷新后停留在上次的页面
  view: (() => {
    try { const v = localStorage.getItem('bp_view'); return v || 'workbench'; } catch { return 'workbench'; }
  })(),
  // 日夜模式：持久化，默认跟随系统偏好
  theme: (() => {
    try {
      const t = localStorage.getItem('bp_theme');
      if (t === 'light' || t === 'dark') return t;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch { return 'light'; }
  })(),
  toggleTheme: () => {
    const next = (useStore.getState().theme === 'dark') ? 'light' : 'dark';
    try { localStorage.setItem('bp_theme', next); } catch { /* ignore */ }
    set({ theme: next });
  },
  setBrand: (brand) => set({ brand }),
  setAssets: (assets) => set({ assets }),
  setContents: (contents) => set({ contents }),
  setPublishJobs: (publishJobs) => set({ publishJobs }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
  setView: (view) => {
    try { localStorage.setItem('bp_view', view); } catch { /* ignore */ }
    set({ view });
  },
}));