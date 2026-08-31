import type { Context, MiddlewareHandler } from 'hono';
import { jwt, verify } from 'hono/jwt';
import { getConfig } from '../config.js';
import { db } from '../db/index.js';
import { eq } from 'drizzle-orm';
import { workspaceMembers } from '../db/schema.js';

export type Role = 'owner' | 'editor' | 'reviewer' | 'publisher';
export type Permission = 'manage' | 'create' | 'review' | 'publish' | 'read';

const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: ['manage', 'create', 'review', 'publish', 'read'],
  editor: ['create', 'read'],
  reviewer: ['review', 'read'],
  publisher: ['publish', 'read'],
};

export function rolePermissions(role: Role): Permission[] {
  return ROLE_PERMISSIONS[role] ?? ['read'];
}

export async function getWorkspaceMembers() {
  return db.select().from(workspaceMembers).orderBy(workspaceMembers.created_at);
}

export async function updateMemberRole(id: string, role: Role) {
  await db.update(workspaceMembers).set({ role, permissions_json: rolePermissions(role) }).where(eq(workspaceMembers.id, id));
}

export async function ensureOwnerExists() {
  const existing = await db.select({ id: workspaceMembers.id }).from(workspaceMembers).limit(1);
  if (existing.length) return;
  await db.insert(workspaceMembers).values({
    id: 'panel-admin',
    display_name: '超级管理员',
    role: 'owner',
    permissions_json: rolePermissions('owner'),
    created_at: new Date(),
  });
}

/** 判断请求是否来自本机或局域网（回环 / 私网 IPv4）。来自代理（vite/8888）的请求表现为 127.0.0.1。 */
function isLanRequest(c: Context): boolean {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const addr = env?.incoming?.socket?.remoteAddress || '';
  if (!addr) return false;
  if (addr === '::1') return true;
  const v4 = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  return v4 === '127.0.0.1'
    || /^192\.168\./.test(v4)
    || /^10\./.test(v4)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(v4);
}

/** 校验 JWT（Bearer），校验失败返回 401。局域网/本机直连免登录，自动视为 owner。 */
export const requireAuth: MiddlewareHandler = (c, next) => {
  if (isLanRequest(c)) {
    c.set('jwtPayload', { sub: 'panel-admin' });
    return next();
  }
  const jwtMiddleware = jwt({ secret: getConfig().JWT_SECRET, alg: 'HS256' });
  return jwtMiddleware(c, next);
};

type Actor = { sub: string; role?: Role };

async function loadActor(sub: string): Promise<Actor | null> {
  const rows = await db.select().from(workspaceMembers).where(eq(workspaceMembers.id, sub)).limit(1);
  if (!rows.length) return null;
  return { sub: rows[0].id, role: rows[0].role as Role };
}

/** API 使用的中间件：解析 JWT 并从 DB 恢复成员角色。 */
export async function resolveActor(c: Context) {
  const payload = (c.get('jwtPayload') ?? {}) as { sub?: string };
  const sub = payload.sub;
  if (!sub) return null;
  return loadActor(sub);
}

export function hasPermission(actor: { role?: Role } | null, permission: Permission): boolean {
  if (!actor?.role) return false;
  return rolePermissions(actor.role).includes(permission);
}

/** 鉴权中间件：必须登录且具备指定权限（自包含 JWT 校验，可单独使用）。局域网/本机直连免登录。 */
export function requirePermission(permission: Permission): MiddlewareHandler {
  return async (c, next) => {
    if (isLanRequest(c)) {
      const lanActor = await loadActor('panel-admin');
      if (lanActor) {
        c.set('actor', lanActor);
        await next();
        return;
      }
    }
    const header = c.req.header('Authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    let sub = '';
    try {
      // hono 的 verify 对对称密钥只接受 string（内部按 utf8 转 raw key）；
      // 传 Uint8Array 会被误判为 JWK 对象而抛 DataError，导致所有受保护端点永远 401。
      const payload = await verify(token, getConfig().JWT_SECRET, 'HS256') as { sub?: string };
      sub = String(payload.sub ?? '');
    } catch {
      return c.json({ error: '未认证' }, 401);
    }
    const actor = await loadActor(sub);
    if (!actor) return c.json({ error: '未认证' }, 401);
    if (!hasPermission(actor, permission)) {
      // ROLE_PERMISSIONS 已定义 owner 拥有全部权限，此处无需角色特判，避免脏 role 数据绕过
      return c.json({ error: '权限不足：需要 ' + permission }, 403);
    }
    c.set('actor', actor);
    await next();
  };
}