-- Rezona OA stats. Idempotent: applied by the `migrate` service on every start.

-- One row per platform per day (GMT+7): the account's totals that day.
CREATE TABLE IF NOT EXISTS oa_account_snapshots (
  platform       TEXT        NOT NULL,
  snapshot_date  DATE        NOT NULL,
  handle         TEXT        NOT NULL,
  followers      BIGINT,               -- NULL when the platform did not return it
  posts_total    BIGINT,
  collected_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (platform, snapshot_date)
);

-- One row per post per day: its cumulative counts that day. Only recent
-- posts (OA_POST_WINDOW_DAYS) are re-read, so a post's last row holds its
-- latest numbers.
CREATE TABLE IF NOT EXISTS oa_post_stats (
  platform       TEXT        NOT NULL,
  post_id        TEXT        NOT NULL,
  snapshot_date  DATE        NOT NULL,
  url            TEXT,
  title          TEXT,
  published_at   TIMESTAMPTZ NOT NULL,
  views          BIGINT,
  likes          BIGINT,
  comments       BIGINT,
  shares         BIGINT,
  saves          BIGINT,
  PRIMARY KEY (platform, post_id, snapshot_date)
);

-- false when the source gives no per-post numbers (Telegram, crawled
-- Instagram / Facebook / TikTok): the report shows "–", not "0 posts".
ALTER TABLE oa_account_snapshots ADD COLUMN IF NOT EXISTS posts_supported BOOLEAN NOT NULL DEFAULT true;

-- reel / video / photo / album / carousel / link / text (API sources only).
ALTER TABLE oa_post_stats ADD COLUMN IF NOT EXISTS media_type TEXT;

CREATE INDEX IF NOT EXISTS idx_oa_post_stats_published ON oa_post_stats (platform, published_at DESC);

-- Lifetime views of the whole account (YouTube channel): the change between two days is that day's views.
ALTER TABLE oa_account_snapshots ADD COLUMN IF NOT EXISTS views_total BIGINT;

-- Views of the whole account per day (old posts included), as the platform counts days: Facebook and
-- Instagram days are US Pacific (Meta insights). Re-read every run, so late numbers settle.
CREATE TABLE IF NOT EXISTS oa_account_days (
  platform      TEXT        NOT NULL,
  day           DATE        NOT NULL,
  views         BIGINT,
  viewers       BIGINT,                -- Facebook viewers, Instagram reach
  collected_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (platform, day)
);

-- Deeper numbers where the API gives them (NULL elsewhere):
--   per post: reach (distinct accounts), average watch time (reels / videos), follows and profile visits it brought;
--   per account day: new followers, profile / Page visits.
ALTER TABLE oa_post_stats ADD COLUMN IF NOT EXISTS reach BIGINT;
ALTER TABLE oa_post_stats ADD COLUMN IF NOT EXISTS avg_watch_sec NUMERIC(10,2);
ALTER TABLE oa_post_stats ADD COLUMN IF NOT EXISTS follows BIGINT;
ALTER TABLE oa_post_stats ADD COLUMN IF NOT EXISTS profile_visits BIGINT;
ALTER TABLE oa_account_days ADD COLUMN IF NOT EXISTS new_followers BIGINT;
ALTER TABLE oa_account_days ADD COLUMN IF NOT EXISTS profile_views BIGINT;

-- The Buffer web refresh token (src/buffer-session.ts): the latest one Buffer sent back, and the
-- BUFFER_REFRESH_TOKEN it started from (a new one in the env replaces it).
CREATE TABLE IF NOT EXISTS buffer_session (
  id          INT         PRIMARY KEY,
  session     TEXT        NOT NULL,
  seed        TEXT        NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Whether the Buffer sign-in works (src/health.ts): when it last did, since when it fails, and when the
-- alert went out (one alert per failure, one when it works again).
CREATE TABLE IF NOT EXISTS oa_source_health (
  source         TEXT        PRIMARY KEY,
  last_ok_at     TIMESTAMPTZ,
  failing_since  TIMESTAMPTZ,
  last_error     TEXT,
  alerted_at     TIMESTAMPTZ
);
