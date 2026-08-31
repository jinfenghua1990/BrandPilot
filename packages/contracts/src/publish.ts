import { z } from 'zod';

export const PublishJobStatus = z.enum(['pending', 'drafting', 'draft_saved', 'publishing', 'published', 'failed']);

export const PublishJobSchema = z.object({
  id: z.string().uuid(),
  content_id: z.string().uuid(),
  platform_account_id: z.string().uuid(),
  status: PublishJobStatus.default('pending'),
  draft_url: z.string().max(1000).default(''),
  platform_post_id: z.string().max(255).default(''),
  error: z.string().default(''),
  attempt_count: z.number().int().nonnegative().default(0),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
});

export const PublishJobCreateSchema = z.object({
  content_id: z.string().uuid(),
  platform_account_id: z.string().uuid(),
});

export const PublishRunSchema = z.object({
  id: z.string().uuid(),
  publish_job_id: z.string().uuid(),
  step: z.string().max(80).default(''),
  status: z.string().max(40).default(''),
  screenshot_key: z.string().max(500).default(''),
  log: z.string().default(''),
  created_at: z.string().datetime(),
});

export type PublishJob = z.infer<typeof PublishJobSchema>;
export type PublishJobCreate = z.infer<typeof PublishJobCreateSchema>;
export type PublishJobStatusType = z.infer<typeof PublishJobStatus>;
export type PublishRun = z.infer<typeof PublishRunSchema>;