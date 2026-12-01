import { create } from 'zustand';

interface BrandPilotState {
  brand: any | null;
  brands: any[];
  assets: any[];
  contents: any[];
  publishJobs: any[];
  loading: boolean;
  error: string | null;
  view: string;
  setBrand: (brand: any | null) => void;
  setBrands: (brands: any[]) => void;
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
  brand: null, brands: [], assets: [], contents: [], publishJobs: [],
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
  // 品牌切换：持久化 active brand id，刷新后保持
  setBrand: (brand) => {
    try {
      if (brand?.id) localStorage.setItem('bp_brand_id', brand.id);
      else localStorage.removeItem('bp_brand_id');
    } catch { /* ignore */ }
    set({ brand });
  },
  setBrands: (brands) => set({ brands }),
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

/** 读取持久化的品牌 id（供 App 初始化选择）；无则用第一个品牌。 */
export function getPersistedBrandId(): string | null {
  try { return localStorage.getItem('bp_brand_id'); } catch { return null; }
}
