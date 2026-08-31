-- 外键级联修复：
-- 1) content_items.brand_id：brands 删除时由 CASCADE 改为 RESTRICT，
--    防止误删品牌导致全部内容被连带清空。
-- 2) publish_jobs.platform_account_id：补 ON DELETE RESTRICT，
--    防止误删发布账号留下指向空账号的发布任务。
-- 注意：本迁移为手工 SQL，无 drizzle 快照，后续 db:generate 需注意快照漂移。

ALTER TABLE "content_items" DROP CONSTRAINT IF EXISTS "content_items_brand_id_brands_id_fk";
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "publish_jobs" DROP CONSTRAINT IF EXISTS "publish_jobs_platform_account_id_platform_accounts_id_fk";
ALTER TABLE "publish_jobs" ADD CONSTRAINT "publish_jobs_platform_account_id_platform_accounts_id_fk" FOREIGN KEY ("platform_account_id") REFERENCES "public"."platform_accounts"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
