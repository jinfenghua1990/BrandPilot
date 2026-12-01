import { z } from 'zod';

export const ReviewStatus = z.enum(['PENDING', 'AI_SCORED', 'APPROVED', 'REJECTED']);
export const Recommendation = z.enum(['SHORTLIST', 'NORMAL', 'REJECT']);

export const AssetReviewSchema = z.object({
  id: z.string().uuid(),
  asset_id: z.string().uuid(),
  brand_id: z.string().uuid().nullable(),
  batch_id: z.string().uuid().nullable(),
  authenticity_score: z.number().nullable(),
  brand_fit_score: z.number().nullable(),
  quality_score: z.number().nullable(),
  composition_score: z.number().nullable(),
  platform_fit_score: z.number().nullable(),
  total_score: z.number(),
  hard_gate_passed: z.boolean(),
  hard_gate_reason: z.string(),
  ai_reasoning: z.string(),
  scoring_source: z.string(),
  recommendation: Recommendation.or(z.string()),
  status: ReviewStatus.or(z.string()),
  reviewer_note: z.string(),
  reviewed_by: z.string(),
  reviewed_at: z.string().datetime().nullable(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});

export const ScoreRequestSchema = z.object({
  asset_ids: z.array(z.string().uuid()).min(1),
  batch_id: z.string().uuid().optional(),
});

export const ReviewDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  note: z.string().default(''),
});

export const BatchCreateSchema = z.object({
  brand_id: z.string().uuid(),
  name: z.string().min(1).max(200),
  source: z.string().default('LOCAL'),
  note: z.string().default(''),
});

export const SyncScanSchema = z.object({
  brand_id: z.string().uuid(),
  source_path: z.string().min(1),
  target_category: z.string().default(''),
  batch_name: z.string().default(''),
  copy_to_nas: z.boolean().default(false),
});

export type AssetReview = z.infer<typeof AssetReviewSchema>;
export type ReviewWeights = { authenticity: number; brand_fit: number; quality: number; composition: number; platform_fit: number };
export type SyncScan = z.infer<typeof SyncScanSchema>;
