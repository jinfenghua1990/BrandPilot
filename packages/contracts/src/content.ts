import { z } from 'zod';

export const ContentStatus = z.enum([
  'draft', 'generating', 'review', 'approved',
  'scheduled', 'publishing', 'published', 'failed',
]);

export const ContentPlatform = z.enum([
  'xiaohongshu', 'wechat_public', 'douyin',
  'instagram', 'facebook', 'youtube', 'tiktok',
]);
export const ContentPlatforms = z.array(ContentPlatform).min(1);

export const ContentSchema = z.object({
  id: z.string().uuid(),
  brand_id: z.string().uuid(),
  title: z.string().min(1).max(255),
  body: z.string().default(''),
  platforms: ContentPlatforms,
  status: ContentStatus.default('draft'),
  script: z.string().default(''),
  asset_ids: z.array(z.string().uuid()).default([]),
  generation_id: z.string().uuid().nullable(),
  error: z.string().default(''),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});

export const ContentCreateSchema = z.object({
  brand_id: z.string().uuid(),
  title: z.string().min(1).max(255),
  body: z.string().default(''),
  platforms: ContentPlatforms,
  script: z.string().default(''),
  asset_ids: z.array(z.string().uuid()).default([]),
});

export const ContentUpdateSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  body: z.string().optional(),
  script: z.string().optional(),
  asset_ids: z.array(z.string().uuid()).optional(),
  status: ContentStatus.optional(),
  platforms: ContentPlatforms.optional(),
});

export const GenerateRequestSchema = z.object({
  brand_id: z.string().uuid(),
  topic: z.string().min(1).max(500),
  platforms: ContentPlatforms,
  asset_ids: z.array(z.string().uuid()).default([]),
  include_image: z.boolean().default(true),
  include_script: z.boolean().default(true),
});

export type Content = z.infer<typeof ContentSchema>;
export type ContentCreate = z.infer<typeof ContentCreateSchema>;
export type ContentUpdate = z.infer<typeof ContentUpdateSchema>;
export type ContentStatusType = z.infer<typeof ContentStatus>;
export type ContentPlatformType = z.infer<typeof ContentPlatform>;
export type GenerateRequest = z.infer<typeof GenerateRequestSchema>;
