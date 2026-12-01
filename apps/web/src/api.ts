const BASE = '/api';
const TOKEN_KEY = 'bp_token';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

function getToken(): string | null {
  return typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_KEY) : null;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(options?.headers as Record<string, string>) };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { headers, ...options });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new ApiError(res.status, body.error || '请求失败');
  }
  return res.json();
}

export const api = {
  /** 显式登录：成功后持久化 JWT（12h）。不再提供默认密码懒登录。 */
  async login(password: string) {
    const res = await fetch(`${BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, body.error || '登录失败');
    }
    const data = await res.json();
    if (data.token) localStorage.setItem(TOKEN_KEY, data.token);
    return data;
  },
  logout: () => localStorage.removeItem(TOKEN_KEY),
  hasToken: () => !!getToken(),

  listBrands: () => request<any[]>('/brands'),
  getBrand: (id: string) => request<any>(`/brands/${id}`),
  createBrand: (data: any) => request<any>('/brands', { method: 'POST', body: JSON.stringify(data) }),
  updateBrand: (id: string, data: any) => request<any>(`/brands/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteBrand: (id: string) => request<any>(`/brands/${id}`, { method: 'DELETE' }),
  listAccounts: (brandId: string) => request<any[]>(`/brands/${brandId}/accounts`),
  createAccount: (brandId: string, data: any) => request<any>(`/brands/${brandId}/accounts`, { method: 'POST', body: JSON.stringify({ ...data, brand_id: brandId }) }),
  deleteAccount: (brandId: string, accountId: string) => request<any>(`/brands/${brandId}/accounts/${accountId}`, { method: 'DELETE' }),

  listAssets: (brandId?: string) => request<any[]>(`/assets${brandId ? '?brand_id=' + encodeURIComponent(brandId) : ''}`),
  listTrash: () => request<any[]>('/assets/trash'),
  uploadAsset: async (file: File, brandId?: string, origin = 'USER_ORIGINAL', category = '') => {
    const form = new FormData();
    form.append('file', file);
    if (brandId) form.append('brand_id', brandId);
    form.append('origin', origin);
    if (category) form.append('category', category);
    const res = await fetch(`${BASE}/assets/upload`, { method: 'POST', body: form });
    if (!res.ok) throw new ApiError(res.status, '上传失败');
    return res.json();
  },
  getAssetUrl: (id: string) => `${BASE}/assets/${id}/file`,
  getAssetThumbUrl: (id: string) => `${BASE}/assets/${id}/thumb`,
  deleteAsset: (id: string) => request<any>(`/assets/${id}`, { method: 'DELETE' }),
  restoreAsset: (id: string) => request<any>(`/assets/${id}/restore`, { method: 'POST' }),
  purgeAsset: (id: string) => request<any>(`/assets/${id}/purge`, { method: 'POST' }),

  // 原始库：直接管理 WorkBuddy 原始素材库（raw-material-library）
  listRawAssets: () => request<{ root: string; categories: { name: string; count: number; files: string[] }[] }>('/raw-assets'),
  uploadRawAsset: async (file: File, category: string) => {
    const form = new FormData();
    form.append('file', file);
    form.append('category', category);
    const res = await fetch(`${BASE}/raw-assets/upload`, { method: 'POST', body: form });
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, body.error || '上传失败');
    }
    return res.json();
  },
  getRawAssetUrl: (category: string, name: string) => `${BASE}/raw-assets/file/${encodeURIComponent(category)}/${encodeURIComponent(name)}`,
  getRawTrashUrl: (category: string, name: string) => `${BASE}/raw-assets/trash-file/${encodeURIComponent(category)}/${encodeURIComponent(name)}`,
  moveRawToAI: (category: string, name: string, target: string) => request<any>('/raw-assets/move-to-ai', { method: 'POST', body: JSON.stringify({ category, name, target }) }),
  deleteRawAsset: (category: string, name: string) => request<any>('/raw-assets/delete', { method: 'POST', body: JSON.stringify({ category, name }) }),
  moveRawAsset: (category: string, name: string, target: string) => request<any>('/raw-assets/move', { method: 'POST', body: JSON.stringify({ category, name, target }) }),
  moveAssetToRaw: (assetId: string, target: string) => request<any>('/raw-assets/from-ai', { method: 'POST', body: JSON.stringify({ assetId, target }) }),
  rawTrashList: () => request<any>('/raw-assets/trash'),
  rawRestore: (category: string, name: string) => request<any>('/raw-assets/restore', { method: 'POST', body: JSON.stringify({ category, name }) }),
  rawPurge: (category: string, name: string) => request<any>('/raw-assets/purge', { method: 'POST', body: JSON.stringify({ category, name }) }),
  rawTrashClear: () => request<any>('/raw-assets/trash/clear', { method: 'POST' }),
  regenerateAsset: (assetId: string, prompt?: string) => request<any>(`/assets/${assetId}/regenerate`, { method: 'POST', body: JSON.stringify({ prompt }) }),

  listContents: (params?: { brand_id?: string; status?: string }) => {
    const q = new URLSearchParams(params ?? {}).toString();
    return request<any[]>(`/contents${q ? '?' + q : ''}`);
  },
  getContent: (id: string) => request<any>(`/contents/${id}`),
  createContent: (data: any) => request<any>('/contents', { method: 'POST', body: JSON.stringify(data) }),
  updateContent: (id: string, data: any) => request<any>(`/contents/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteContent: (id: string) => request<any>(`/contents/${id}`, { method: 'DELETE' }),
  generateContent: (data: any) => request<any>('/contents/generate', { method: 'POST', body: JSON.stringify(data) }),

  listPublishJobs: (brandId?: string) => request<any[]>(`/publish${brandId ? '?brand_id=' + encodeURIComponent(brandId) : ''}`),
  createPublishJob: (data: { content_id: string; platform_account_ids: string[]; scheduled_at?: string; target_country?: string; target_language?: string; mode?: string; copy_text?: string; hashtags?: string }) =>
    request<any>('/publish', { method: 'POST', body: JSON.stringify(data) }),
  getPublishRuns: (jobId: string) => request<any[]>(`/publish/${jobId}/runs`),
  listChannels: () => request<any[]>('/publish/channels'),
  updatePublishJob: (id: string, data: any) => request<any>(`/publish/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  getWorkbuddyStatus: () => request<any>('/automation/workbuddy/status'),
  getWorkbuddyPlan: () => request<any>('/automation/workbuddy/plan'),
  syncWorkbuddy: () => request<any>('/automation/workbuddy/sync', { method: 'POST' }),

  // 六阶段工作台接口
  updateAsset: (id: string, data: any) => request<any>(`/assets/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  moveAsset: (id: string, category: string) => request<any>(`/assets/${id}/move`, { method: 'POST', body: JSON.stringify({ category }) }),
  workbench: (brandId?: string) => request<any>(`/workflow/workbench${brandId ? '?brand_id=' + encodeURIComponent(brandId) : ''}`),
  contentTasks: (id: string) => request<any[]>(`/workflow/contents/${id}/tasks`),
  retryGenerate: (id: string) => request<any>(`/workflow/contents/${id}/generate/retry`, { method: 'POST' }),
  synthesizeContent: (id: string) => request<any>(`/workflow/contents/${id}/synthesize`, { method: 'POST' }),
  auditContent: (id: string, types: string[], strict_mode = false) =>
    request<any>(`/workflow/contents/${id}/audit`, { method: 'POST', body: JSON.stringify({ types, strict_mode }) }),
  contentAudits: (id: string) => request<any[]>(`/workflow/contents/${id}/audits`),
  confirmContent: (id: string) => request<any>(`/workflow/contents/${id}/confirm`, { method: 'POST' }),
  returnToDraft: (id: string) => request<any>(`/workflow/contents/${id}/return-to-draft`, { method: 'POST' }),
  confirmPublished: (id: string) => request<any>(`/workflow/contents/${id}/confirm-published`, { method: 'POST' }),
  generateProgress: (id: string) => request<{ active: boolean; progress: number | null; state: string | null; failReason: string | null }>(`/workflow/generate/progress/${id}`),
  batchSynthesize: (ids: string[]) => request<{ ok: number; succeeded: any[]; failed: { id: string; error: string }[] }>('/workflow/batch/synthesize', { method: 'POST', body: JSON.stringify({ ids }) }),
  batchAudit: (ids: string[], types: string[], strict_mode = false) =>
    request<{ ok: number; succeeded: any[]; failed: { id: string; error: string }[] }>('/workflow/batch/audit', { method: 'POST', body: JSON.stringify({ ids, types, strict_mode }) }),
  batchConfirm: (ids: string[]) => request<{ ok: number; succeeded: any[]; failed: { id: string; error: string }[] }>('/workflow/batch/confirm', { method: 'POST', body: JSON.stringify({ ids }) }),
  batchReturnToDraft: (ids: string[]) => request<{ ok: number; succeeded: any[]; failed: { id: string; error: string }[] }>('/workflow/batch/return-to-draft', { method: 'POST', body: JSON.stringify({ ids }) }),
  batchPublish: (content_ids: string[], platform_account_ids: string[], scheduled_at?: string) =>
    request<{ ok: number; succeeded: string[]; failed: { id: string; error: string }[] }>('/publish/batch', { method: 'POST', body: JSON.stringify({ content_ids, platform_account_ids, scheduled_at }) }),
  logs: (params?: { limit?: number; offset?: number; entity?: string }) => {
    const q = new URLSearchParams((params ?? {}) as any).toString();
    return request<any[]>(`/workflow/logs${q ? '?' + q : ''}`);
  },
  publishRetry: (id: string) => request<any>(`/publish/${id}/retry`, { method: 'POST' }),
  publishCancel: (id: string) => request<any>(`/publish/${id}/cancel`, { method: 'POST' }),
  publishPauseAll: () => request<any>('/publish/pause-all', { method: 'POST' }),
  publishResumeAll: () => request<any>('/publish/resume-all', { method: 'POST' }),
  publishDetail: (id: string) => request<any>(`/publish/${id}/detail`),
  publishQueueState: () => request<any>('/publish/queue-state'),

  // RBAC：服务端细粒度权限
  me: () => request<any>('/auth/me'),
  members: () => request<any[]>('/auth/members'),
  updateMemberRole: (id: string, role: string) => request<any>(`/auth/members/${id}`, { method: 'PATCH', body: JSON.stringify({ role }) }),

  // ContentConnector：类型化插件契约
  connectors: () => request<any[]>('/connectors'),
  connectorHealth: (id: string) => request<any>(`/connectors/${id}`),
  saveConnectorConfig: (id: string, config: { base_url?: string; api_key?: string; model?: string }) =>
    request<any>(`/connectors/${id}/config`, { method: 'POST', body: JSON.stringify(config) }),
  runConnector: (id: string, data: { taskId: string; inputAssetIds: string[]; idempotencyKey: string; payload?: any; connectorConfig?: any }) =>
    request<any>(`/connectors/${id}/execute`, { method: 'POST', body: JSON.stringify(data) }),

  // 数据总览 / 数据分析（content_metrics）
  metricsOverview: () => request<any>('/metrics/overview'),
  listContentMetrics: () => request<any[]>('/metrics'),
  contentMetricDetail: (id: string) => request<any>(`/metrics/${id}`),
  importMetrics: (items: any[]) => request<any>('/metrics/import', { method: 'POST', body: JSON.stringify({ items }) }),

  // ===== 多品牌 AI 评审中心 =====
  reviewQueue: (brandId?: string, status?: string, batchId?: string) => {
    const q = new URLSearchParams();
    if (brandId) q.set('brand_id', brandId);
    if (status) q.set('status', status);
    if (batchId) q.set('batch_id', batchId);
    return request<any[]>(`/review/queue${q.toString() ? '?' + q : ''}`);
  },
  scoreAssets: (assetIds: string[], batchId?: string) =>
    request<any>('/review/score', { method: 'POST', body: JSON.stringify({ asset_ids: assetIds, batch_id: batchId }) }),
  reviewList: (brandId?: string, limit = 200) =>
    request<any[]>(`/review/list${brandId ? '?brand_id=' + encodeURIComponent(brandId) + '&limit=' + limit : '?limit=' + limit}`),
  reviewDuplicates: (brandId?: string) =>
    request<any>(`/review/duplicates${brandId ? '?brand_id=' + encodeURIComponent(brandId) : ''}`),
  reviewDecision: (id: string, decision: 'APPROVED' | 'REJECTED', note = '') =>
    request<any>(`/review/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision, note }) }),
  reviewBatches: (brandId?: string) =>
    request<any[]>(`/review/batches${brandId ? '?brand_id=' + encodeURIComponent(brandId) : ''}`),
  createReviewBatch: (data: { brand_id: string; name: string; source?: string; note?: string }) =>
    request<any>('/review/batches', { method: 'POST', body: JSON.stringify(data) }),
  reviewFileUrl: (assetId: string) => `${BASE}/review/file/${assetId}`,

  // ===== 本地生成 → 自动同步 / NAS 归档 =====
  syncJobs: (brandId?: string, limit = 50) =>
    request<any[]>(`/sync/jobs${brandId ? '?brand_id=' + encodeURIComponent(brandId) + '&limit=' + limit : '?limit=' + limit}`),
  syncScan: (data: { brand_id: string; source_path: string; target_category?: string; batch_name?: string; copy_to_nas?: boolean }) =>
    request<any>('/sync/scan', { method: 'POST', body: JSON.stringify(data) }),
};
