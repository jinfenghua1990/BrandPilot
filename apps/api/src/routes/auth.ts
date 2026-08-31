import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { SignJWT } from 'jose';
import { getConfig } from '../config.js';
import { requireAuth, requirePermission, getWorkspaceMembers, updateMemberRole } from '../lib/rbac.js';

const loginSchema = z.object({ password: z.string().min(1) });
const roleSchema = z.object({ role: z.enum(['owner', 'editor', 'reviewer', 'publisher']) });

// 登录限流：同 IP 在 5 分钟窗口内失败超过 5 次即拒绝，成功登录后清零
const LOGIN_WINDOW_MS = 5 * 60_000;
const LOGIN_MAX_FAILS = 5;
const loginFails = new Map<string, { count: number; windowStart: number }>();

function clientIp(c: Context) {
  return (c.req.header('x-forwarded-for') || '').split(',')[0].trim() || 'local';
}

export const authRoutes = new Hono()
  .post('/login', zValidator('json', loginSchema), async (c) => {
    const { password } = c.req.valid('json');
    // 安全：不再提供默认密码回退，未显式配置即拒绝登录
    const adminPassword = process.env.ADMIN_PASSWORD;
    if (!adminPassword) return c.json({ error: '服务端未配置 ADMIN_PASSWORD，已拒绝登录（请在 .env 配置后重启 API）' }, 503);

    const ip = clientIp(c);
    const now = Date.now();
    // 惰性清理过期条目，避免 Map 无限增长
    for (const [key, value] of loginFails) {
      if (now - value.windowStart >= LOGIN_WINDOW_MS) loginFails.delete(key);
    }
    const rec = loginFails.get(ip);
    if (rec && now - rec.windowStart < LOGIN_WINDOW_MS && rec.count >= LOGIN_MAX_FAILS) {
      return c.json({ error: '尝试次数过多，请 5 分钟后再试' }, 429);
    }
    if (password !== adminPassword) {
      const cur = rec && now - rec.windowStart < LOGIN_WINDOW_MS ? rec : { count: 0, windowStart: now };
      cur.count += 1;
      loginFails.set(ip, cur);
      return c.json({ error: `密码错误（${cur.count}/${LOGIN_MAX_FAILS}）` }, 401);
    }
    loginFails.delete(ip);

    const secret = new TextEncoder().encode(getConfig().JWT_SECRET);
    const token = await new SignJWT({ sub: 'panel-admin' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('12h')
      .sign(secret);
    return c.json({ token });
  })
  .get('/me', requireAuth, async (c) => {
    const payload = (c.get('jwtPayload') ?? {}) as { sub?: string };
    const actor = await getWorkspaceMembers();
    const me = actor.find((m) => m.id === payload.sub) ?? null;
    return c.json({ id: me?.id ?? payload.sub, role: me?.role ?? null, display_name: me?.display_name ?? null });
  })
  .get('/members', requireAuth, requirePermission('manage'), async (c) => {
    return c.json(await getWorkspaceMembers());
  })
  .patch('/members/:id', requireAuth, requirePermission('manage'), zValidator('json', roleSchema), async (c) => {
    const target = await getWorkspaceMembers();
    const member = target.find((m) => m.id === c.req.param('id'));
    if (!member) return c.json({ error: '成员不存在' }, 404);
    if (member.id === 'panel-admin' && member.role === 'owner' && c.req.valid('json').role !== 'owner') {
      return c.json({ error: '不能降级唯一 owner' }, 400);
    }
    await updateMemberRole(member.id, c.req.valid('json').role);
    return c.json({ id: member.id, role: c.req.valid('json').role });
  });