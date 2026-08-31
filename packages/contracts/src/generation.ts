import { z } from 'zod';

export const GenerationTaskStatus = z.enum(['pending', 'running', 'completed', 'failed']);
export const GenerationType = z.enum(['copy', 'image', 'script']);

export const GenerationTaskSchema = z.object({
  id: z.string().uuid(),
  content_id: z.string().uuid(),
  generation_type: GenerationType,
  status: GenerationTaskStatus.default('pending'),
  provider: z.string().max(80).default(''),
  model: z.string().max(120).default(''),
  prompt: z.string().default(''),
  result: z.string().default(''),
  error: z.string().default(''),
  retry_count: z.number().int().nonnegative().default(0),
  started_at: z.string().datetime().nullable(),
  completed_at: z.string().datetime().nullable(),
  created_at: z.string().datetime(),
});

export type GenerationTask = z.infer<typeof GenerationTaskSchema>;
export type GenerationTaskStatusType = z.infer<typeof GenerationTaskStatus>;
export type GenerationTypeType = z.infer<typeof GenerationType>;