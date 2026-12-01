import { pgTable, uuid, text, varchar, integer, boolean, timestamp, jsonb, real } from 'drizzle-orm/pg-core';

export const brands = pgTable('brands', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 120 }).notNull(),
  industry: varchar('industry', { length: 80 }).default('').notNull(),
  strategy: text('strategy').default('').notNull(),
  tone: text('tone').default('').notNull(),
  // 多品牌平台扩展
  slug: varchar('slug', { length: 80 }).default('').notNull(),
  emoji: varchar('emoji', { length: 16 }).default('🏷️').notNull(),
  accent: varchar('accent', { length: 24 }).default('#6c5ce7').notNull(),
  categories: jsonb('categories').default([]).notNull(),       // [{name, desc?, usage?}]
  prompt_templates: jsonb('prompt_templates').default([]).notNull(), // [{name, prompt}]
  storage_config: jsonb('storage_config').default({}).notNull(),     // {watch_dir, nas_archive, r2_prefix}
  review_weights: jsonb('review_weights').default({}).notNull(),     // {authenticity,brand_fit,quality,composition,platform_fit}
  hard_gate_rules: jsonb('hard_gate_rules').default([]).notNull(),    // string[]
  is_active: boolean('is_active').default(true).notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const platformAccounts = pgTable('platform_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  brand_id: uuid('brand_id').notNull().references(() => brands.id, { onDelete: 'cascade' }),
  platform: varchar('platform', { length: 40 }).notNull(),
  account_name: varchar('account_name', { length: 120 }).notNull(),
  cookie_store_path: text('cookie_store_path').default('').notNull(),
  is_active: boolean('is_active').default(true).notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const assets = pgTable('assets', {
  id: uuid('id').primaryKey().defaultRandom(),
  brand_id: uuid('brand_id').references(() => brands.id, { onDelete: 'set null' }),
  name: varchar('name', { length: 255 }).notNull(),
  mime_type: varchar('mime_type', { length: 80 }).notNull(),
  file_key: varchar('file_key', { length: 500 }).notNull(),
  file_size_bytes: integer('file_size_bytes').default(0).notNull(),
  origin: varchar('origin', { length: 40 }).default('USER_ORIGINAL').notNull(),
  category: varchar('category', { length: 80 }).default('').notNull(),
  // 多品牌 / 评审中心扩展
  batch_id: uuid('batch_id'),
  fingerprint: varchar('fingerprint', { length: 64 }).default('').notNull(),
  quality_score: real('quality_score').default(0).notNull(),
  review_status: varchar('review_status', { length: 24 }).default('PENDING').notNull(),
  purpose: varchar('purpose', { length: 24 }).default('MARKETING').notNull(), // MALL | MARKETING
  source_path: text('source_path').default('').notNull(),
  synced_at: timestamp('synced_at', { withTimezone: true }),
  is_trashed: boolean('is_trashed').default(false).notNull(),
  trashed_at: timestamp('trashed_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// AI 生成批次（同批对比 / 追溯本地生成任务）
export const assetBatches = pgTable('asset_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  brand_id: uuid('brand_id').references(() => brands.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 200 }).notNull(),
  source: varchar('source', { length: 40 }).default('LOCAL').notNull(),
  note: text('note').default('').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// AI 图片评审：五维加权评分 + 产品真实性硬性闸门 + 人工确认
export const assetReviews = pgTable('asset_reviews', {
  id: uuid('id').primaryKey().defaultRandom(),
  asset_id: uuid('asset_id').notNull().references(() => assets.id, { onDelete: 'cascade' }),
  brand_id: uuid('brand_id').references(() => brands.id, { onDelete: 'cascade' }),
  batch_id: uuid('batch_id'),
  authenticity_score: real('authenticity_score'),
  brand_fit_score: real('brand_fit_score'),
  quality_score: real('quality_score'),
  composition_score: real('composition_score'),
  platform_fit_score: real('platform_fit_score'),
  total_score: real('total_score').default(0).notNull(),
  hard_gate_passed: boolean('hard_gate_passed').default(true).notNull(),
  hard_gate_reason: text('hard_gate_reason').default('').notNull(),
  ai_reasoning: text('ai_reasoning').default('').notNull(),
  scoring_source: varchar('scoring_source', { length: 40 }).default('local').notNull(),
  recommendation: varchar('recommendation', { length: 24 }).default('NORMAL').notNull(),
  status: varchar('status', { length: 24 }).default('AI_SCORED').notNull(), // AI_SCORED | APPROVED | REJECTED
  reviewer_note: text('reviewer_note').default('').notNull(),
  reviewed_by: varchar('reviewed_by', { length: 120 }).default('').notNull(),
  reviewed_at: timestamp('reviewed_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 本地生成 → 自动归档 / NAS 同步任务记录
export const syncJobs = pgTable('sync_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  brand_id: uuid('brand_id').references(() => brands.id, { onDelete: 'cascade' }),
  source_path: text('source_path').notNull(),
  target_category: varchar('target_category', { length: 80 }).default('').notNull(),
  status: varchar('status', { length: 24 }).default('RUNNING').notNull(),
  detected: integer('detected').default(0).notNull(),
  imported: integer('imported').default(0).notNull(),
  deduped: integer('deduped').default(0).notNull(),
  failed: integer('failed').default(0).notNull(),
  error: text('error').default('').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  finished_at: timestamp('finished_at', { withTimezone: true }),
});

export const contentItems = pgTable('content_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  // restrict：删品牌不应静默级联清空该品牌全部内容，需先显式处理内容
  brand_id: uuid('brand_id').notNull().references(() => brands.id, { onDelete: 'restrict' }),
  title: varchar('title', { length: 255 }).notNull(),
  body: text('body').default('').notNull(),
  platforms: jsonb('platforms').default([]).notNull(),
  status: varchar('status', { length: 40 }).default('draft').notNull(),
  script: text('script').default('').notNull(),
  asset_ids: jsonb('asset_ids').default([]).notNull(),
  generation_id: uuid('generation_id'),
  // 六阶段工作台增强字段
  version: integer('version').default(0).notNull(),
  content_pack: jsonb('content_pack'),
  synthesized_at: timestamp('synthesized_at', { withTimezone: true }),
  confirmed_at: timestamp('confirmed_at', { withTimezone: true }),
  topic: text('topic').default('').notNull(),
  error: text('error').default('').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const contentAudits = pgTable('content_audits', {
  id: uuid('id').primaryKey().defaultRandom(),
  content_id: uuid('content_id').notNull().references(() => contentItems.id, { onDelete: 'cascade' }),
  audit_type: varchar('audit_type', { length: 40 }).notNull(),
  status: varchar('status', { length: 40 }).default('running').notNull(),
  strict_mode: boolean('strict_mode').default(false).notNull(),
  summary: text('summary').default('').notNull(),
  rules: jsonb('rules').default([]).notNull(),
  detail: text('detail').default('').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const generationTasks = pgTable('generation_tasks', {
  id: uuid('id').primaryKey().defaultRandom(),
  content_id: uuid('content_id').notNull().references(() => contentItems.id, { onDelete: 'cascade' }),
  generation_type: varchar('generation_type', { length: 20 }).notNull(),
  status: varchar('status', { length: 20 }).default('pending').notNull(),
  provider: varchar('provider', { length: 80 }).default('').notNull(),
  model: varchar('model', { length: 120 }).default('').notNull(),
  prompt: text('prompt').default('').notNull(),
  result: text('result').default('').notNull(),
  error: text('error').default('').notNull(),
  retry_count: integer('retry_count').default(0).notNull(),
  started_at: timestamp('started_at', { withTimezone: true }),
  completed_at: timestamp('completed_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const publishJobs = pgTable('publish_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  content_id: uuid('content_id').notNull().references(() => contentItems.id, { onDelete: 'cascade' }),
  // restrict：有历史发布任务的账号不可直接删除，否则删账号时 FK 违规 500
  platform_account_id: uuid('platform_account_id').notNull().references(() => platformAccounts.id, { onDelete: 'restrict' }),
  status: varchar('status', { length: 40 }).default('pending').notNull(),
  // 定时发布（自 5174 SCHEDULE 语义迁移）：未来时间则入队 delayed，到点自动执行
  scheduled_at: timestamp('scheduled_at', { withTimezone: true }),
  draft_url: text('draft_url').default('').notNull(),
  platform_post_id: varchar('platform_post_id', { length: 255 }).default('').notNull(),
  error: text('error').default('').notNull(),
  attempt_count: integer('attempt_count').default(0).notNull(),
  // 发布中心扩展
  target_country: varchar('target_country', { length: 80 }).default('').notNull(),
  target_language: varchar('target_language', { length: 40 }).default('').notNull(),
  mode: varchar('mode', { length: 16 }).default('api').notNull(),       // api | export
  copy_text: text('copy_text').default('').notNull(),
  hashtags: text('hashtags').default('').notNull(),
  post_url: text('post_url').default('').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const publishRuns = pgTable('publish_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  publish_job_id: uuid('publish_job_id').notNull().references(() => publishJobs.id, { onDelete: 'cascade' }),
  step: varchar('step', { length: 80 }).default('').notNull(),
  status: varchar('status', { length: 40 }).default('').notNull(),
  screenshot_key: varchar('screenshot_key', { length: 500 }).default('').notNull(),
  log: text('log').default('').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const auditLogs = pgTable('audit_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  action: varchar('action', { length: 40 }).notNull(),
  entity: varchar('entity', { length: 80 }).notNull(),
  entity_id: varchar('entity_id', { length: 80 }).notNull(),
  detail: text('detail').default('').notNull(),
  actor: varchar('actor', { length: 120 }).default('system').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const workspaceMembers = pgTable('workspace_members', {
  id: varchar('id', { length: 80 }).primaryKey(),
  display_name: varchar('display_name', { length: 120 }).notNull(),
  role: varchar('role', { length: 20 }).default('editor').notNull(),
  permissions_json: jsonb('permissions_json').default([]).notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const connectorConfigs = pgTable('connector_configs', {
  id: varchar('id', { length: 80 }).primaryKey(),
  config_json: jsonb('config_json').default({}).notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const workbuddyBatches = pgTable('workbuddy_batches', {
  id: uuid('id').primaryKey().defaultRandom(),
  brand_id: uuid('brand_id').notNull().references(() => brands.id, { onDelete: 'cascade' }),
  external_id: varchar('external_id', { length: 120 }).notNull().unique(),
  source_path: text('source_path').notNull(),
  schema_version: varchar('schema_version', { length: 80 }).notNull(),
  manifest_fingerprint: varchar('manifest_fingerprint', { length: 64 }).notNull(),
  status: varchar('status', { length: 40 }).default('IMPORTED').notNull(),
  available_items: integer('available_items').default(0).notNull(),
  imported_items: integer('imported_items').default(0).notNull(),
  failed_items: integer('failed_items').default(0).notNull(),
  generated_at: timestamp('generated_at', { withTimezone: true }),
  last_error: text('last_error').default('').notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 内容数据指标：单条内容在平台上的真实表现数据（总览 / 数据分析页数据源）
export const contentMetrics = pgTable('content_metrics', {
  id: uuid('id').primaryKey().defaultRandom(),
  content_id: uuid('content_id').notNull().references(() => contentItems.id, { onDelete: 'cascade' }),
  platform: varchar('platform', { length: 40 }).default('xiaohongshu').notNull(),
  impressions: integer('impressions').default(0).notNull(),
  likes: integer('likes').default(0).notNull(),
  comments: integer('comments').default(0).notNull(),
  shares: integer('shares').default(0).notNull(),
  followers_gained: integer('followers_gained').default(0).notNull(),
  recorded_at: timestamp('recorded_at', { withTimezone: true }).defaultNow().notNull(),
  created_at: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
