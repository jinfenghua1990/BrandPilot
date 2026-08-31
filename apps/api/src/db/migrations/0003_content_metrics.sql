CREATE TABLE IF NOT EXISTS "content_metrics" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "content_id" uuid NOT NULL REFERENCES "content_items"("id") ON DELETE CASCADE,
  "platform" varchar(40) NOT NULL DEFAULT 'xiaohongshu',
  "impressions" integer NOT NULL DEFAULT 0,
  "likes" integer NOT NULL DEFAULT 0,
  "comments" integer NOT NULL DEFAULT 0,
  "shares" integer NOT NULL DEFAULT 0,
  "followers_gained" integer NOT NULL DEFAULT 0,
  "recorded_at" timestamptz NOT NULL DEFAULT now(),
  "created_at" timestamptz NOT NULL DEFAULT now()
);
