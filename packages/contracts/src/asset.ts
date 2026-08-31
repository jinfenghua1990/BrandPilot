import { z } from 'zod';

export const AssetOrigin = z.enum(['USER_ORIGINAL', 'AI_GENERATED', 'HISTORICAL_ARCHIVE', 'NEEDS_REVIEW']);

export const AssetSchema = z.object({
  id: z.string().uuid(),
  brand_id: z.string().uuid().nullable(),
  name: z.string().min(1).max(255),
  mime_type: z.string().max(80),
  file_key: z.string().max(500),
  file_size_bytes: z.number().int().nonnegative().default(0),
  origin: AssetOrigin.default('USER_ORIGINAL'),
  category: z.string().max(80).default(''),
  is_trashed: z.boolean().default(false),
  trashed_at: z.string().datetime().nullable(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});

export const AssetCreateSchema = z.object({
  brand_id: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(255),
  mime_type: z.string().max(80),
  file_key: z.string().max(500),
  file_size_bytes: z.number().int().nonnegative().default(0),
  origin: AssetOrigin.default('USER_ORIGINAL'),
  category: z.string().max(80).default(''),
});

export type Asset = z.infer<typeof AssetSchema>;
export type AssetCreate = z.infer<typeof AssetCreateSchema>;
export type AssetOriginType = z.infer<typeof AssetOrigin>;