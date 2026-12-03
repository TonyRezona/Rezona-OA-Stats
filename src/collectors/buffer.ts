// Every channel connected to Rezona's Buffer organization, read from Buffer's GraphQL.
//
// The public API (api.buffer.com) has no followers and no account numbers per day, so this reads
// graph.buffer.com, the API Buffer's own web app (publish.buffer.com → Insights) uses:
//   allChannelsPostInsights  followers now, and per day followers / reach / views (what the Insights page shows)
//   topPosts                 the posts of a period with their numbers (views, reach, reactions, watch time…)
// It is not documented and may change: a failing query is logged and that channel shows ⚠️ on the card.
//
// Sign-in, one of:
//   BUFFER_REFRESH_TOKEN  Buffer's web refresh token; the bot gets its own access tokens (src/buffer-session.ts)
//   BUFFER_TOKEN   a buffer_access_token cookie, sent as "Authorization: Bearer …": lives only minutes (tests)
//   BUFFER_COOKIE  a whole Cookie header from a signed-in browser: the same (tests)
// A personal API key is refused the insights (FORBIDDEN).
// BUFFER_ORG_ID: the organization; default the account's first one.

import { AccountDay, Collector, CollectResult, Platform, PostStats } from '../types';
import { env, HttpError, num } from '../http';
import { dropSessionToken, sessionConfigured, sessionToken } from '../buffer-session';

const GRAPH = () => env('BUFFER_GRAPH_URL') || 'https://graph.buffer.com/';
const DAY = 86_400_000;
/** Account numbers per day: the card's charts show up to 14 days. */
const SERIES_DAYS = 15;

/** Buffer's channel service → the report's platform. Other services are skipped. */
export const SERVICE_PLATFORM: Record<string, Platform> = {
  tiktok: 'tiktok', youtube: 'youtube', instagram: 'instagram', facebook: 'facebook',
  threads: 'threads', twitter: 'x', linkedin: 'linkedin',
};

export function bufferConfigured(): boolean {
  return !!(sessionConfigured() || env('BUFFER_TOKEN') || env('BUFFER_COOKIE'));
}

async function gql(operation: string, query: string, variables: object = {}, retried = false): Promise<any> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (sessionConfigured()) headers.authorization = `Bearer ${await sessionToken()}`;
  else if (env('BUFFER_TOKEN')) headers.authorization = `Bearer ${env('BUFFER_TOKEN')}`;
  // Cookies are only taken from Buffer's own web origin.
  else if (env('BUFFER_COOKIE')) { headers.cookie = env('BUFFER_COOKIE'); headers.origin = 'https://publish.buffer.com'; }
  const res = await fetch(`${GRAPH()}?_o=${operation}`, {
    method: 'POST', headers, body: JSON.stringify({ operationName: operation, query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  const authError = data?.errors?.find((e: any) => e?.extensions?.code === 'UNAUTHENTICATED');
  if (res.status === 401 || authError) {
    // The session's token may have been replaced (e.g. by a browser on the same session): one fresh try.
    if (sessionConfigured() && !retried) { dropSessionToken(); return gql(operation, query, variables, true); }
    throw new HttpError(401, `Buffer ${operation}: not signed in (BUFFER_REFRESH_TOKEN / BUFFER_TOKEN / BUFFER_COOKIE refused or expired)`, data);
  }
  if (!res.ok || !data) throw new HttpError(res.status, `Buffer ${operation}: HTTP ${res.status} ${text.slice(0, 300)}`, data);
  if (data.errors?.length) throw new Error(`Buffer ${operation}: ${data.errors.map((e: any) => e.message).join('; ')}`);
  return data.data;
}

export interface BufferChannel { id: string; name: string; displayName: string | null; service: string; externalLink: string | null }

/** The organization and its channels, read once per run (every platform's collector shares them). */
let channelsOnce: Promise<{ orgId: string; channels: BufferChannel[] }> | null = null;
export function loadChannels(): Promise<{ orgId: string; channels: BufferChannel[] }> {
  channelsOnce ??= (async () => {
    let orgId = env('BUFFER_ORG_ID');
    if (!orgId) {
      const a = await gql('GetAccount', 'query GetAccount { account { organizations { id name } } }');
      orgId = a?.account?.organizations?.[0]?.id;
      if (!orgId) throw new Error('Buffer: the account has no organization');
    }
    const c = await gql('GetChannels', `query GetChannels($input: ChannelsInput!) {
      channels(input: $input) { id name displayName service externalLink isDisconnected } }`, { input: { organizationId: orgId } });
    return { orgId, channels: (c?.channels ?? []).filter((x: any) => !x.isDisconnected) };
  })();
  // A failure is not kept: the next run tries again.
  channelsOnce.catch(() => { channelsOnce = null; });
  return channelsOnce;
}

/** Forget the channels read: each collect starts fresh (a channel connected since is seen). */
export function resetBuffer(): void { channelsOnce = null; }

const INSIGHTS = `query AllChannelsPostInsights($input: AllChannelsPostInsightsInput!) {
  allChannelsPostInsights(input: $input) {
    summary { type value }
    channelTimeSeries {
      channel { id }
      primary {
        followers { date value }
        reach { date value }
        views { date value }
      }
    }
  }
}`;

const TOP_POSTS = `query TopPosts($input: TopPostsInput!, $first: Int, $after: String) {
  topPosts(input: $input, first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    edges { node {
      id text sentAt externalLink
      metadata {
        __typename
        ... on InstagramPostMetadata { type }
        ... on YoutubePostMetadata { type title }
        ... on TiktokPostMetadata { type title }
        ... on FacebookPostMetadata { type title }
      }
      metrics { type value }
    } }
  }
}`;

type Point = { date: string; value: number | null };

/**
 * Account numbers per day from Buffer's series (dated by UTC day). New followers = the change of the
 * follower total from the day before; a day not counted yet (null) is left out.
 */
export function daysFromSeries(s: { followers?: Point[]; reach?: Point[]; views?: Point[] }): AccountDay[] {
  const by = new Map<string, AccountDay>();
  const day = (iso: string) => {
    const d = iso.slice(0, 10);
    if (!by.has(d)) by.set(d, { date: d, views: null, viewers: null, newFollowers: null });
    return by.get(d)!;
  };
  for (const p of s.views ?? []) day(p.date).views = num(p.value);
  for (const p of s.reach ?? []) day(p.date).viewers = num(p.value);
  const f = (s.followers ?? []).map(p => ({ date: p.date.slice(0, 10), value: num(p.value) }));
  for (let i = 1; i < f.length; i++) {
    const gap = (Date.parse(f[i].date) - Date.parse(f[i - 1].date)) / DAY;
    if (gap === 1 && f[i].value !== null && f[i - 1].value !== null) day(f[i].date).newFollowers = f[i].value! - f[i - 1].value!;
  }
  return [...by.values()]
    .filter(d => d.views !== null || d.viewers !== null || d.newFollowers !== null)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** reel / short / video / photo / carousel / story / text, from the post's metadata type and service. */
export function mediaTypeOf(service: string, type: string | null | undefined): string | null {
  switch (type) {
    case 'reel': return 'reel';
    case 'short': return 'short';
    case 'story': return 'story';
    case 'carousel': return 'carousel';
    case 'regularVideo': return 'video';
    case 'thread': return 'text';
  }
  if (service === 'tiktok') return 'video';
  if (service === 'youtube') return 'video';
  if (type === 'post' && service === 'instagram') return 'photo';
  return null;
}

export function postFromNode(service: string, n: any): PostStats {
  const m = new Map<string, number | null>((n.metrics ?? []).map((x: any) => [x.type, num(x.value)]));
  const get = (k: string) => (m.has(k) ? m.get(k)! : null);
  const title = n.metadata?.title || n.text || null;
  return {
    postId: n.id,
    url: n.externalLink ?? null,
    title: title ? String(title).replace(/\s+/g, ' ').trim().slice(0, 120) : null,
    publishedAt: new Date(n.sentAt),
    views: get('views'),
    likes: get('reactions'),
    comments: get('comments'),
    shares: get('shares'),
    saves: get('saves'),
    mediaType: mediaTypeOf(service, n.metadata?.type),
    reach: get('reach'),
    avgWatchSec: get('averageTimeWatched'),
    follows: get('follows'),
  };
}

async function collectChannel(orgId: string, ch: BufferChannel, since: Date): Promise<CollectResult> {
  const now = new Date();
  const seriesStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - SERIES_DAYS * DAY);

  const ins = await gql('AllChannelsPostInsights', INSIGHTS, {
    input: { organizationId: orgId, channelIds: [ch.id], startDate: seriesStart.toISOString(), endDate: now.toISOString() },
  });
  const a = ins?.allChannelsPostInsights;
  const series = (a?.channelTimeSeries ?? []).find((t: any) => t.channel?.id === ch.id)?.primary ?? {};
  const followerPoints: Point[] = (series.followers ?? []).filter((p: Point) => p.value !== null);
  const followers = num(a?.summary?.find((x: any) => x.type === 'followers')?.value) ?? num(followerPoints.at(-1)?.value);

  const posts: PostStats[] = [];
  let after: string | null = null;
  for (let page = 0; page < 10; page++) {
    const r: any = await gql('TopPosts', TOP_POSTS, {
      input: {
        filter: { organizationId: orgId, channelIds: [ch.id], startDate: since.toISOString(), endDate: now.toISOString() },
        sort: { field: 'views', direction: 'desc' },
      },
      first: 100, after,
    });
    for (const e of r?.topPosts?.edges ?? []) if (e?.node?.sentAt) posts.push(postFromNode(ch.service, e.node));
    if (!r?.topPosts?.pageInfo?.hasNextPage) break;
    after = r.topPosts.pageInfo.endCursor;
  }

  const name = ch.displayName || ch.name;
  return {
    account: { handle: ['instagram', 'tiktok', 'threads', 'twitter'].includes(ch.service) ? `@${name.replace(/^@/, '')}` : name, followers, postsTotal: null },
    posts,
    postsSupported: true,
    days: daysFromSeries(series),
  };
}

/** One collector per platform: the Buffer channel of that service (the first one, if several). */
export function bufferCollector(platform: Platform): Collector {
  return {
    platform,
    enabled: bufferConfigured,
    async collect(since) {
      const { orgId, channels } = await loadChannels();
      const mine = channels.filter(c => SERVICE_PLATFORM[c.service] === platform);
      if (!mine.length) return null;
      if (mine.length > 1) console.warn(`[buffer] ${mine.length} ${platform} channels: reading only "${mine[0].name}"`);
      return collectChannel(orgId, mine[0], since);
    },
  };
}
