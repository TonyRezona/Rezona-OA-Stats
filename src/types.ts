// Shared types. No imports: safe to load from tests.

export type Platform = 'youtube' | 'tiktok' | 'facebook' | 'instagram' | 'x' | 'threads' | 'linkedin';

export const PLATFORM_LABEL: Record<Platform, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  facebook: 'Facebook',
  instagram: 'Instagram',
  x: 'X',
  threads: 'Threads',
  linkedin: 'LinkedIn',
};

/** Report order. */
export const PLATFORMS: Platform[] = ['tiktok', 'youtube', 'instagram', 'facebook', 'threads', 'x', 'linkedin'];

export interface AccountStats {
  handle: string;
  followers: number | null;
  postsTotal: number | null;
  /** Lifetime views of the whole account (YouTube channel): its daily change is the day's views. */
  viewsTotal?: number | null;
}

/** Views of the whole account on one day (every post, old ones included), as the platform counts days. */
export interface AccountDay {
  /** YYYY-MM-DD. Facebook / Instagram: a US Pacific day (Meta's insights day). */
  date: string;
  views: number | null;
  /** Distinct people (Facebook viewers, Instagram reach); null when not given. */
  viewers: number | null;
  /** New followers that day (Instagram follower_count, Facebook page_daily_follows_unique); absent when not given. */
  newFollowers?: number | null;
  /** Profile / Page visits that day (Instagram profile_views, Facebook page_views_total); absent when not given. */
  profileViews?: number | null;
}

/** Cumulative counts of one post at collection time. null = not provided by the platform. */
export interface PostStats {
  postId: string;
  url: string | null;
  title: string | null;
  publishedAt: Date;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  /** reel / video / photo / album / carousel / link / text; null or absent when unknown (crawled). */
  mediaType?: string | null;
  /** Distinct accounts that saw it (Instagram reach, Facebook post_total_media_view_unique). */
  reach?: number | null;
  /** Average watch time in seconds (Instagram reels, Facebook videos). */
  avgWatchSec?: number | null;
  /** Follows that came from it (Instagram feed posts only). */
  follows?: number | null;
  /** Profile visits that came from it (Instagram feed posts only). */
  profileVisits?: number | null;
}

export interface CollectResult {
  account: AccountStats;
  posts: PostStats[];
  /** false when the platform's API gives no per-post numbers (Telegram Bot API). */
  postsSupported: boolean;
  /** Account views per day, the last days the platform has finished counting (re-read each run: late numbers settle). */
  days?: AccountDay[];
}

export interface Collector {
  platform: Platform;
  /** Configured in the env. Disabled collectors are skipped silently. */
  enabled(): boolean;
  /** Account totals now, plus every post published since `since`. null: no such channel in Buffer (skipped). */
  collect(since: Date): Promise<CollectResult | null>;
}
