import { Hono } from 'hono';
import { syncWorkbuddy, workbuddyPlan, workbuddyStatus } from '../services/workbuddy.js';
import { requirePermission } from '../lib/rbac.js';

export const automationRoutes = new Hono()
  .get('/workbuddy/plan', async (c) => c.json(await workbuddyPlan()))
  .get('/workbuddy/status', async (c) => c.json(await workbuddyStatus()))
  .post('/workbuddy/sync', requirePermission('manage'), async (c) => c.json(await syncWorkbuddy()));
