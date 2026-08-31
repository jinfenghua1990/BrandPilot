import { z } from 'zod';

export const BrandSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  industry: z.string().max(80).default(''),
  strategy: z.string().default(''),
  tone: z.string().default(''),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});

export const BrandCreateSchema = z.object({
  name: z.string().min(1).max(120),
  industry: z.string().max(80).default(''),
  strategy: z.string().default(''),
  tone: z.string().default(''),
});

export const PlatformAccountSchema = z.object({
  id: z.string().uuid(),
  brand_id: z.string().uuid(),
  platform: z.enum(['xiaohongshu', 'wechat_public', 'douyin']),
  account_name: z.string().max(120),
  cookie_store_path: z.string().default(''),
  is_active: z.boolean().default(true),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});

export const BrandUpdateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  industry: z.string().max(80).optional(),
  strategy: z.string().optional(),
  tone: z.string().optional(),
});

export const PlatformAccountCreateSchema = z.object({
  brand_id: z.string().uuid(),
  platform: z.enum(['xiaohongshu', 'wechat_public', 'douyin']),
  account_name: z.string().max(120),
  cookie_store_path: z.string().default(''),
});

export type Brand = z.infer<typeof BrandSchema>;
export type BrandCreate = z.infer<typeof BrandCreateSchema>;
export type BrandUpdate = z.infer<typeof BrandUpdateSchema>;
export type PlatformAccount = z.infer<typeof PlatformAccountSchema>;
export type PlatformAccountCreate = z.infer<typeof PlatformAccountCreateSchema>;
export type Platform = 'xiaohongshu' | 'wechat_public' | 'douyin';