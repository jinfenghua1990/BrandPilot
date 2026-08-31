import { z } from 'zod';

export const AuditAction = z.enum([
  'CREATE', 'UPDATE', 'DELETE', 'RESTORE',
  'GENERATE', 'PUBLISH', 'APPROVE', 'REJECT', 'FAIL',
]);

export const AuditLogSchema = z.object({
  id: z.string().uuid(),
  action: AuditAction,
  entity: z.string().max(80),
  entity_id: z.string().max(80),
  detail: z.string().default(''),
  actor: z.string().max(120).default('system'),
  created_at: z.string().datetime(),
});

export type AuditLog = z.infer<typeof AuditLogSchema>;
export type AuditActionType = z.infer<typeof AuditAction>;