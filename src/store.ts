import { pool } from './db';
import { CollectResult, Platform } from './types';

/** Upsert one day's snapshot: re-running the same day overwrites it. */
export async function saveResult(platform: Platform, date: string, r: CollectResult): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO oa_account_snapshots (platform, snapshot_date, handle, followers, posts_total, posts_supported, views_total, collected_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (platform, snapshot_date) DO UPDATE SET
         handle = EXCLUDED.handle, followers = EXCLUDED.followers,
         posts_total = EXCLUDED.posts_total, posts_supported = EXCLUDED.posts_supported,
         views_total = COALESCE(EXCLUDED.views_total, oa_account_snapshots.views_total), collected_at = now()`,
      [platform, date, r.account.handle, r.account.followers, r.account.postsTotal, r.postsSupported, r.account.viewsTotal ?? null],
    );
    for (const p of r.posts) {
      await client.query(
        `INSERT INTO oa_post_stats
           (platform, post_id, snapshot_date, url, title, published_at, views, likes, comments, shares, saves, media_type,
            reach, avg_watch_sec, follows, profile_visits)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (platform, post_id, snapshot_date) DO UPDATE SET
           url = EXCLUDED.url, title = EXCLUDED.title, views = EXCLUDED.views, likes = EXCLUDED.likes,
           comments = EXCLUDED.comments, shares = EXCLUDED.shares, saves = EXCLUDED.saves,
           media_type = COALESCE(EXCLUDED.media_type, oa_post_stats.media_type),
           reach = COALESCE(EXCLUDED.reach, oa_post_stats.reach),
           avg_watch_sec = COALESCE(EXCLUDED.avg_watch_sec, oa_post_stats.avg_watch_sec),
           follows = COALESCE(EXCLUDED.follows, oa_post_stats.follows),
           profile_visits = COALESCE(EXCLUDED.profile_visits, oa_post_stats.profile_visits)`,
        [platform, p.postId, date, p.url, p.title, p.publishedAt, p.views, p.likes, p.comments, p.shares, p.saves, p.mediaType ?? null,
          p.reach ?? null, p.avgWatchSec ?? null, p.follows ?? null, p.profileVisits ?? null],
      );
    }
    for (const d of r.days ?? []) {
      await client.query(
        `INSERT INTO oa_account_days (platform, day, views, viewers, new_followers, profile_views, collected_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (platform, day) DO UPDATE SET views = EXCLUDED.views, viewers = EXCLUDED.viewers,
           new_followers = COALESCE(EXCLUDED.new_followers, oa_account_days.new_followers),
           profile_views = COALESCE(EXCLUDED.profile_views, oa_account_days.profile_views), collected_at = now()`,
        [platform, d.date, d.views, d.viewers, d.newFollowers ?? null, d.profileViews ?? null],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
