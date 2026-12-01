import { z } from 'zod';

export const BrandCategorySchema = z.object({
  name: z.string().min(1),
  desc: z.string().default(''),
  usage: z.enum(['MALL', 'MARKETING', 'BOTH']).default('BOTH'),
});

export const PromptTemplateSchema = z.object({
  name: z.string().min(1),
  prompt: z.string().default(''),
});

export const ReviewWeightsSchema = z.object({
  authenticity: z.number().min(0).max(100).default(30),
  brand_fit: z.number().min(0).max(100).default(20),
  quality: z.number().min(0).max(100).default(20),
  composition: z.number().min(0).max(100).default(15),
  platform_fit: z.number().min(0).max(100).default(15),
});

export const StorageConfigSchema = z.object({
  watch_dir: z.string().default(''),
  nas_archive: z.string().default(''),
  r2_prefix: z.string().default(''),
});

export const BrandSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(120),
  industry: z.string().max(80).default(''),
  strategy: z.string().default(''),
  tone: z.string().default(''),
  slug: z.string().default(''),
  emoji: z.string().default('🏷️'),
  accent: z.string().default('#6c5ce7'),
  categories: z.array(BrandCategorySchema).default([]),
  prompt_templates: z.array(PromptTemplateSchema).default([]),
  storage_config: StorageConfigSchema.default({ watch_dir: '', nas_archive: '', r2_prefix: '' }),
  review_weights: ReviewWeightsSchema.default({ authenticity: 30, brand_fit: 20, quality: 20, composition: 15, platform_fit: 15 }),
  hard_gate_rules: z.array(z.string()).default([]),
  is_active: z.boolean().default(true),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});

export const BrandCreateSchema = z.object({
  name: z.string().min(1).max(120),
  industry: z.string().max(80).default(''),
  strategy: z.string().default(''),
  tone: z.string().default(''),
  slug: z.string().default(''),
  emoji: z.string().default('🏷️'),
  accent: z.string().default('#6c5ce7'),
  categories: z.array(BrandCategorySchema).default([]),
  prompt_templates: z.array(PromptTemplateSchema).default([]),
  storage_config: StorageConfigSchema.default({ watch_dir: '', nas_archive: '', r2_prefix: '' }),
  review_weights: ReviewWeightsSchema.default({ authenticity: 30, brand_fit: 20, quality: 20, composition: 15, platform_fit: 15 }),
  hard_gate_rules: z.array(z.string()).default([]),
});

export const PlatformEnum = z.enum([
  'xiaohongshu', 'wechat_public', 'douyin',
  'instagram', 'facebook', 'youtube', 'tiktok',
]);

export const PlatformAccountSchema = z.object({
  id: z.string().uuid(),
  brand_id: z.string().uuid(),
  platform: PlatformEnum,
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
  slug: z.string().optional(),
  emoji: z.string().optional(),
  accent: z.string().optional(),
  categories: z.array(BrandCategorySchema).optional(),
  prompt_templates: z.array(PromptTemplateSchema).optional(),
  storage_config: StorageConfigSchema.optional(),
  review_weights: ReviewWeightsSchema.optional(),
  hard_gate_rules: z.array(z.string()).optional(),
  is_active: z.boolean().optional(),
});

export const PlatformAccountCreateSchema = z.object({
  brand_id: z.string().uuid(),
  platform: PlatformEnum,
  account_name: z.string().max(120),
  cookie_store_path: z.string().default(''),
});

export type Brand = z.infer<typeof BrandSchema>;
export type BrandCreate = z.infer<typeof BrandCreateSchema>;
export type BrandUpdate = z.infer<typeof BrandUpdateSchema>;
export type PlatformAccount = z.infer<typeof PlatformAccountSchema>;
export type PlatformAccountCreate = z.infer<typeof PlatformAccountCreateSchema>;
export type Platform = 'xiaohongshu' | 'wechat_public' | 'douyin';

// 多平台宣发渠道（公域分发）
export const CHANNELS = [
  { id: 'xiaohongshu', label: '小红书', region: 'CN', mode: 'api' },
  { id: 'wechat_public', label: '微信公众号', region: 'CN', mode: 'api' },
  { id: 'douyin', label: '抖音', region: 'CN', mode: 'api' },
  { id: 'instagram', label: 'Instagram', region: 'GLOBAL', mode: 'export' },
  { id: 'facebook', label: 'Facebook', region: 'GLOBAL', mode: 'api' },
  { id: 'youtube', label: 'YouTube', region: 'GLOBAL', mode: 'export' },
  { id: 'tiktok', label: 'TikTok', region: 'GLOBAL', mode: 'export' },
] as const;