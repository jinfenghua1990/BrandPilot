-- 0007 BrandPilot 多品牌平台升级
-- 1) brands 扩展：品牌配置（分类体系 / 提示词 / 存储路径 / 评分权重 / 硬性闸门）
-- 2) assets 扩展：批次 / 视觉指纹 / 质量分 / 评审状态 / 用途 / 本地来源
-- 3) 新表 asset_batches / asset_reviews / sync_jobs
-- 4) publish_jobs 扩展：目标国家语言 / 模式 / 文案 / 标签 / 发布链接

-- ---- 1) brands ----
ALTER TABLE "brands" ADD COLUMN IF NOT EXISTS "slug" varchar(80) DEFAULT '' NOT NULL;
ALTER TABLE "brands" ADD COLUMN IF NOT EXISTS "emoji" varchar(16) DEFAULT '🏷️' NOT NULL;
ALTER TABLE "brands" ADD COLUMN IF NOT EXISTS "accent" varchar(24) DEFAULT '#6c5ce7' NOT NULL;
ALTER TABLE "brands" ADD COLUMN IF NOT EXISTS "categories" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "brands" ADD COLUMN IF NOT EXISTS "prompt_templates" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "brands" ADD COLUMN IF NOT EXISTS "storage_config" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "brands" ADD COLUMN IF NOT EXISTS "review_weights" jsonb DEFAULT '{}'::jsonb NOT NULL;
ALTER TABLE "brands" ADD COLUMN IF NOT EXISTS "hard_gate_rules" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "brands" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;

-- ---- 2) assets ----
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "batch_id" uuid;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "fingerprint" varchar(64) DEFAULT '' NOT NULL;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "quality_score" real DEFAULT 0 NOT NULL;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "review_status" varchar(24) DEFAULT 'PENDING' NOT NULL;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "purpose" varchar(24) DEFAULT 'MARKETING' NOT NULL;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "source_path" text DEFAULT '' NOT NULL;
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "synced_at" timestamp with time zone;

CREATE INDEX IF NOT EXISTS "assets_brand_review_idx" ON "assets" ("brand_id", "review_status");
CREATE INDEX IF NOT EXISTS "assets_fingerprint_idx" ON "assets" ("brand_id", "fingerprint");

-- ---- 3) 新表 ----
CREATE TABLE IF NOT EXISTS "asset_batches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid REFERENCES "brands"("id") ON DELETE cascade,
  "name" varchar(200) NOT NULL,
  "source" varchar(40) DEFAULT 'LOCAL' NOT NULL,
  "note" text DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "asset_reviews" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "asset_id" uuid NOT NULL REFERENCES "assets"("id") ON DELETE cascade,
  "brand_id" uuid REFERENCES "brands"("id") ON DELETE cascade,
  "batch_id" uuid,
  "authenticity_score" real,
  "brand_fit_score" real,
  "quality_score" real,
  "composition_score" real,
  "platform_fit_score" real,
  "total_score" real DEFAULT 0 NOT NULL,
  "hard_gate_passed" boolean DEFAULT true NOT NULL,
  "hard_gate_reason" text DEFAULT '' NOT NULL,
  "ai_reasoning" text DEFAULT '' NOT NULL,
  "scoring_source" varchar(40) DEFAULT 'local' NOT NULL,
  "recommendation" varchar(24) DEFAULT 'NORMAL' NOT NULL,
  "status" varchar(24) DEFAULT 'AI_SCORED' NOT NULL,
  "reviewer_note" text DEFAULT '' NOT NULL,
  "reviewed_by" varchar(120) DEFAULT '' NOT NULL,
  "reviewed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "asset_reviews_asset_idx" ON "asset_reviews" ("asset_id", "created_at");
CREATE INDEX IF NOT EXISTS "asset_reviews_brand_status_idx" ON "asset_reviews" ("brand_id", "status");

CREATE TABLE IF NOT EXISTS "sync_jobs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "brand_id" uuid REFERENCES "brands"("id") ON DELETE cascade,
  "source_path" text NOT NULL,
  "target_category" varchar(80) DEFAULT '' NOT NULL,
  "status" varchar(24) DEFAULT 'RUNNING' NOT NULL,
  "detected" integer DEFAULT 0 NOT NULL,
  "imported" integer DEFAULT 0 NOT NULL,
  "deduped" integer DEFAULT 0 NOT NULL,
  "failed" integer DEFAULT 0 NOT NULL,
  "error" text DEFAULT '' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);
CREATE INDEX IF NOT EXISTS "sync_jobs_brand_idx" ON "sync_jobs" ("brand_id", "created_at");

-- ---- 4) publish_jobs ----
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "target_country" varchar(80) DEFAULT '' NOT NULL;
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "target_language" varchar(40) DEFAULT '' NOT NULL;
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "mode" varchar(16) DEFAULT 'api' NOT NULL;
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "copy_text" text DEFAULT '' NOT NULL;
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "hashtags" text DEFAULT '' NOT NULL;
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "post_url" text DEFAULT '' NOT NULL;
