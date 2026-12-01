import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { SyncScanSchema } from '@brandpilot/contracts';
import { requireAuth, requirePermission } from '../lib/rbac.js';
import { scanLocalFolder, listSyncJobs } from '../services/localSync.js';
import { pullR2Assets, r2Configured, r2Status } from '../services/r2Sync.js';
import { invalidateWorkbenchCache } from './workflow.js';

export const syncRoutes = new Hono()
  .get('/r2/status', requireAuth, (c) => c.json(r2Status()))
  .post('/r2/pull', requireAuth, requirePermission('create'), async (c) => {
    const body = await c.req.json().catch(() => ({})) as { brandName?: string; prefix?: string };
    const options = {
      brandName: typeof body.brandName === 'string' && body.brandName.trim() ? body.brandName.trim() : undefined,
      prefix: typeof body.prefix === 'string' ? body.prefix : undefined,
    };
    const result = await pullR2Assets(options);
    if (result.status === 'ok' || result.status === 'empty') invalidateWorkbenchCache();
    return c.json(result, result.status === 'failed' ? 502 : 200);
  })
  .get('/jobs', async (c) => {
    const brandId = c.req.query('brand_id');
    const limit = Math.min(200, Number(c.req.query('limit') || 50));
    return c.json(await listSyncJobs(brandId || undefined, limit));
  })
  .post('/scan', requirePermission('create'), zValidator('json', SyncScanSchema), async (c) => {
    const data = c.req.valid('json');
    try {
      const result = await scanLocalFolder({
        brandId: data.brand_id,
        sourcePath: data.source_path,
        targetCategory: data.target_category,
        copyToNas: data.copy_to_nas,
      });
      invalidateWorkbenchCache();
      return c.json(result);
    } catch (e: any) {
      return c.json({ error: e?.message || '扫描失败' }, 400);
    }
  });
