ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "scheduled_at" timestamp with time zone;
