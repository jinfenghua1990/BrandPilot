import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { getConfig } from './config.js';
import { authRoutes } from './routes/auth.js';
import { brandRoutes } from './routes/brands.js';
import { assetRoutes } from './routes/assets.js';
import { rawAssetRoutes } from './routes/raw-assets.js';
import { contentRoutes } from './routes/contents.js';
import { publishRoutes } from './routes/publish.js';
import { automationRoutes } from './routes/automation.js';
import { workflowRoutes } from './routes/workflow.js';
import { connectorRoutes } from './routes/connectors.js';
import { metricsRoutes } from './routes/metrics.js';
import { reviewRoutes } from './routes/review.js';
import { syncRoutes } from './routes/sync.js';
import { syncWorkbuddy } from './services/workbuddy.js';
import { pullR2Assets, r2Configured } from './services/r2Sync.js';
import { ensureBrandSeeds } from './services/brandSeed.js';
import { ensureSchema } from './db/index.js';
import { ensureOwnerExists } from './lib/rbac.js';

const config = getConfig();
const app = new Hono();

// 统一错误兜底：此前没有 onError，任何异常（含把非 uuid 塞进 uuid 字段）都裸奔成 500
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  const message = err?.message || '';
  console.error(`[API] ${c.req.method} ${c.req.path} failed:`, err);
  const isBadInput = /invalid input syntax for type uuid|invalid input value for enum|invalid input syntax for type/i.test(message);
  if (isBadInput) return c.json({ error: '请求参数格式不正确', detail: message }, 400);
  return c.json({ error: '服务器内部错误', detail: message }, 500);
});

app.notFound((c) => c.json({ error: `接口不存在：${c.req.method} ${c.req.path}` }, 404));

app.use('*', cors({
  origin: (origin) => {
    if (!origin) return '';
    try {
      const host = new URL(origin).hostname;
      const isPrivateLan = host === 'localhost' || host === '127.0.0.1' || host.startsWith('10.') || host.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
      return isPrivateLan ? origin : '';
    } catch { return ''; }
  },
  credentials: true,
}));

app.route('/api/auth', authRoutes);
app.route('/api/brands', brandRoutes);
app.route('/api/assets', assetRoutes);
app.route('/api/raw-assets', rawAssetRoutes);
app.route('/api/contents', contentRoutes);
app.route('/api/publish', publishRoutes);
app.route('/api/automation', automationRoutes);
app.route('/api/workflow', workflowRoutes);
app.route('/api/connectors', connectorRoutes);
app.route('/api/metrics', metricsRoutes);
app.route('/api/review', reviewRoutes);
app.route('/api/sync', syncRoutes);

app.get('/health', (c) => c.json({ status: 'ok', version: '0.1.0' }));

// ---- 生产合并：单个端口同时服务前端静态产物与 API（Hono 兜底托管）----
// 前端已 build 到 apps/web/dist；相对路径 /api 同源访问，无需跨域。
// 程序一律从 apps/api 目录启动（dev 用 tsx 跑 src，prod 用 node 跑 dist），
// 故用 process.cwd() 锚定到 apps/web/dist，兼容两种运行方式。
const distDir = join(process.cwd(), '../web/dist');
if (!existsSync(distDir)) {
  console.warn(`[static] 未找到前端构建产物: ${distDir}（前端页面将不可用，仅 API 可访问）`);
} else {
  // 精确文件 → 直接返回；否则回退到 index.html（SPA 前端路由）
  app.get('/assets/*', serveStatic({ root: distDir }));
  app.get('*', serveStatic({ root: distDir, rewriteRequestPath: () => '/index.html' }));
  console.log(`[static] BrandPilot 前端已由本端口托管: ${distDir}`);
}

console.log(`BrandPilot API starting on port ${config.PORT}...`);
serve({ fetch: app.fetch, port: config.PORT });

// 启动时确保 RBAC 表存在，并保证至少一个 owner 账号
ensureSchema()
  .then(() => ensureOwnerExists())
  .then(() => ensureBrandSeeds())
  .then(() => console.log('[brands] 多品牌种子已就绪（卖咖啡的熊 / ALSVID）'))
  .catch((error) => console.error('[RBAC/brands] init failed:', error));

// WorkBuddy 只读扫描自己的完成批次；批次文件仍归 WorkBuddy 管理，新系统只复制并建立索引。
syncWorkbuddy().catch((error) => console.error('[WorkBuddy] initial sync failed:', error));
setInterval(() => syncWorkbuddy().catch((error) => console.error('[WorkBuddy] sync failed:', error)), 60_000).unref();

// R2 对象库拉取（可选）：R2_AUTO_SYNC=1 时按 R2_SYNC_INTERVAL_MS 定时拉取，默认只提供手动接口。
if (r2Configured() && (process.env.R2_AUTO_SYNC || '0') === '1') {
  const interval = Number(process.env.R2_SYNC_INTERVAL_MS || 3_600_000);
  console.log(`[R2] auto sync enabled, interval=${interval}ms`);
  pullR2Assets().then((r) => console.log('[R2] initial pull:', r.status, r.message)).catch((error) => console.error('[R2] initial pull failed:', error));
  setInterval(() => pullR2Assets().catch((error) => console.error('[R2] scheduled pull failed:', error)), interval).unref();
}
