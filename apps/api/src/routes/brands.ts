import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { brands, platformAccounts } from '../db/schema.js';
import { BrandCreateSchema, BrandUpdateSchema, PlatformAccountCreateSchema } from '@brandpilot/contracts';
import { requirePermission } from '../lib/rbac.js';

export const brandRoutes = new Hono()
  .get('/', async (c) => {
    const result = await db.select().from(brands).orderBy(brands.created_at);
    return c.json(result);
  })
  .get('/:id', async (c) => {
    const result = await db.select().from(brands).where(eq(brands.id, c.req.param('id'))).limit(1);
    if (!result.length) return c.json({ error: '未找到品牌' }, 404);
    return c.json(result[0]);
  })
  .post('/', requirePermission('manage'), zValidator('json', BrandCreateSchema), async (c) => {
    const data = c.req.valid('json');
    const result = await db.insert(brands).values(data).returning();
    return c.json(result[0], 201);
  })
  .patch('/:id', requirePermission('manage'), zValidator('json', BrandUpdateSchema), async (c) => {
    const data = c.req.valid('json');
    const result = await db.update(brands).set({ ...data, updated_at: new Date() }).where(eq(brands.id, c.req.param('id'))).returning();
    if (!result.length) return c.json({ error: '未找到品牌' }, 404);
    return c.json(result[0]);
  })
  .delete('/:id', requirePermission('manage'), async (c) => {
    await db.delete(brands).where(eq(brands.id, c.req.param('id')));
    return c.json({ ok: true });
  })
  .get('/:id/accounts', async (c) => {
    const result = await db.select().from(platformAccounts).where(eq(platformAccounts.brand_id, c.req.param('id')));
    return c.json(result);
  })
  .post('/:id/accounts', requirePermission('manage'), zValidator('json', PlatformAccountCreateSchema), async (c) => {
    const data = c.req.valid('json');
    const result = await db.insert(platformAccounts).values(data).returning();
    return c.json(result[0], 201);
  })
  .delete('/:id/accounts/:accountId', requirePermission('manage'), async (c) => {
    await db.delete(platformAccounts).where(eq(platformAccounts.id, c.req.param('accountId')));
    return c.json({ ok: true });
  });
