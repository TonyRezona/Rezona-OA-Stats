// Weekly OA report: pure card building (tested) + loading from the database.

import { AccountDay, Platform, PLATFORM_LABEL, PLATFORMS, PostStats } from './types';

export interface PlatformRow {
  platform: Platform;
  handle: string;
  followers: number | null;
  /** Followers on the snapshot ~7 days earlier; null when there is none yet. */
  followersBefore: number | null;
  /** Date of the latest snapshot (YYYY-MM-DD). */
  lastCollected: string;
  postsSupported: boolean;
  /** Posts published in the report window, with their latest counts. */
  posts: PostStats[];
  /** Followers per snapshot day, oldest first (the rich platforms' chart). */
  history?: Array<{ date: string; followers: number | null }>;
  /** Views of the whole account per day, oldest first (old posts included). */
  days?: AccountDay[];
  /** Redemptions of the invite codes posted on this channel (OA_INVITE_CODES); absent when it has none set. */
  redeems?: Redeems;
}

export interface Redeems {
  codes: string[];
  /** Redemptions per GMT+7 day, only days with some, oldest first (the last ~2 weeks). */
  days: Array<{ date: string; count: number }>;
  /** The same per US Pacific day (Meta's day), for the Meta channels' panels: their account numbers count those days. */
  pacificDays?: Array<{ date: string; count: number }>;
  /** Every redemption so far. */
  total: number;
  /** GMT+7 day the codes were last read (every channel's), null when never. */
  lastRead: string | null;
}

/** Channels whose account numbers come in Meta's days (US Pacific): their panels count redeems in the same days. */
// Buffer dates every channel's numbers by UTC day: none is counted in Meta's days here (kept for the redeems code).
export const META_DAYS: ReadonlySet<Platform> = new Set<Platform>();

/** Redemptions on the days from..to (YYYY-MM-DD, inclusive); `pacific`: Meta's days instead of GMT+7 ones. */
export function redeemsIn(r: Redeems, from: string, to: string, pacific = false): number {
  const days = pacific ? r.pacificDays ?? [] : r.days;
  return days.filter(d => d.date >= from && d.date <= to).reduce((n, d) => n + d.count, 0);
}

/** "15:00": the GMT+7 time a US Pacific day starts (14:00 in US summer time). */
export function metaDayStartVn(day: string): string {
  const off = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', timeZoneName: 'shortOffset' })
    .formatToParts(new Date(`${day}T12:00:00Z`)).find(p => p.type === 'timeZoneName')?.value ?? 'GMT-8';
  const h = Number(off.replace('GMT', '')) || -8;
  return `${String((7 - h + 24) % 24).padStart(2, '0')}:00`;
}

/** The `n` days ending `end`, a 0 for a day with none: the chart has no gaps. */
export function redeemSeries(r: Redeems, end: string, n: number, pacific = false): Array<{ date: string; count: number }> {
  const by = new Map((pacific ? r.pacificDays ?? [] : r.days).map(d => [d.date, d.count]));
  const endMs = Date.parse(`${end}T12:00:00Z`);
  return Array.from({ length: n }, (_, i) => {
    const date = new Date(endMs - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return { date, count: by.get(date) ?? 0 };
  });
}

export interface Summary {
  posts: number;
  views: number | null;
  engagement: number;
  /** Engagement rate 0–1, or null when there is nothing to divide by. */
  er: number | null;
  erBasis: 'views' | 'followers' | null;
}

export function engagementOf(p: PostStats): number {
  return (p.likes ?? 0) + (p.comments ?? 0) + (p.shares ?? 0) + (p.saves ?? 0);
}

// ER = engagement / views over the posts that report views. A platform with
// no views (Facebook) falls back to average engagement per post / followers.
export function summarize(row: Pick<PlatformRow, 'posts' | 'followers'>): Summary {
  const engagement = row.posts.reduce((s, p) => s + engagementOf(p), 0);
  const withViews = row.posts.filter(p => p.views !== null);
  const views = withViews.length ? withViews.reduce((s, p) => s + (p.views ?? 0), 0) : null;
  if (views && views > 0) {
    const eng = withViews.reduce((s, p) => s + engagementOf(p), 0);
    return { posts: row.posts.length, views, engagement, er: eng / views, erBasis: 'views' };
  }
  if (row.posts.length && row.followers) {
    return { posts: row.posts.length, views, engagement, er: engagement / row.posts.length / row.followers, erBasis: 'followers' };
  }
  return { posts: row.posts.length, views, engagement, er: null, erBasis: null };
}

export function compact(n: number | null): string {
  if (n === null) return '–';
  const a = Math.abs(n);
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (a >= 1e4) return `${(n / 1e3).toFixed(a >= 1e5 ? 0 : 1).replace(/\.0$/, '')}K`;
  return n.toLocaleString('en-US');
}

export function fmtChange(now: number | null, before: number | null): string {
  if (now === null || before === null) return '–';
  const d = now - before;
  if (d === 0) return '→ 0';
  return d > 0 ? `🟢 +${compact(d)}` : `🔴 −${compact(-d)}`;
}

export function fmtEr(s: Summary): string {
  if (s.er === null) return '–';
  const pct = `${(s.er * 100).toFixed(s.er < 0.1 ? 2 : 1)}%`;
  return s.erBasis === 'followers' ? `${pct}¹` : pct;
}

function escapeMd(s: string): string {
  return s.replace(/([\\\[\]()|*_~`])/g, '\\$1').replace(/\s+/g, ' ');
}

export type Lang = 'en' | 'zh';

/** Shown before a post's title: what kind of post it is. */
export const MEDIA_LABEL: Record<Lang, Record<string, string>> = {
  en: { reel: '🎬 Reel', short: '🎬 Short', video: '📹 Video', photo: '🖼️ Photo', album: '🖼️ Carousel', carousel: '🖼️ Carousel',
    link: '🔗 Link', text: '📝 Text', story: '⏳ Story' },
  zh: { reel: '🎬 Reels', short: '🎬 Shorts', video: '📹 视频', photo: '🖼️ 图片', album: '🖼️ 多图', carousel: '🖼️ 多图',
    link: '🔗 链接', text: '📝 文字', story: '⏳ 快拍' },
};

export interface CardOptions {
  from: string;
  to: string;
  today: string;
  /** weekly (default): 7 days, top 5 posts. daily: yesterday, every post of that day. */
  period?: 'weekly' | 'daily';
  /** The source cannot be read (Buffer sign-in): since when (dd/mm hh:mm GMT+7) and the last good read. */
  sourceIssue?: { since: string; lastOk: string | null };
}

/** "2026-11-22" → "Sun 22/11/2026". */
export function fmtDay(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  const [y, m, day] = iso.split('-');
  return `${wd} ${day}/${m}/${y}`;
}

/** "2026-11-22" → "2026年11月22日（周日）". */
export function fmtDayZh(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getUTCDay()];
  const [y, m, day] = iso.split('-');
  return `${y}年${Number(m)}月${Number(day)}日（周${wd}）`;
}

/** Every word on the card, per language. Platform names stay in English (brand names). */
const T = {
  en: {
    title: (daily: boolean) => `📈 Rezona Official Accounts · ${daily ? 'Daily' : 'Weekly'}`,
    dailyLine: (day: string) => `**${fmtDay(day)}** · followers now vs the day before · posts published that day`,
    weeklyLine: (from: string, to: string) => `**${from} → ${to}** · posts published in these 7 days`,
    overview: '📈 OVERVIEW',
    channel: 'Channel', followers: 'Followers', vsYesterday: 'vs yesterday', vs7d: 'vs 7d ago', posts: 'Posts', total: 'Total',
    when: (daily: boolean, isYesterday: boolean, day: string) => !daily ? 'this week' : isYesterday ? 'yesterday' : `on ${fmtDay(day)}`,
    postedBand: (daily: boolean, when: string) => daily ? `📝 POSTED ${when.toUpperCase()}` : '📝 POSTS THIS WEEK',
    noPost: (when: string) => `no post ${when}`,
    noPostLine: (when: string, names: string) => `No post ${when}: ${names}`,
    noPerPost: 'no per-post numbers',
    nPosts: (n: number) => `${n} post${n > 1 ? 's' : ''}`,
    nViews: (v: string) => `${v} views`,
    count: { likes: ['like', 'likes'], comments: ['comment', 'comments'], shares: ['share', 'shares'], saves: ['save', 'saves'] } as Record<string, [string, string]>,
    fmtCount: (n: number, w: [string, string]) => `${compact(n)} ${n === 1 ? w[0] : w[1]}`,
    viewsChart: '👁 Views per post',
    followersChart: (n: number) => `👥 Followers · last ${n} days`,
    viewsDayChart: (n: number) => `👁 Account views per day · last ${n} days`,
    acctDay: (v: string, day: string) => `Account ${v} views on ${day}`,
    acctWeek: (v: string, n: number) => `Account ${v} views in ${n === 7 ? '7 days' : `${n} of 7 days`}`,
    newPosts: (n: number, v: string | null) => `${n} new post${n > 1 ? 's' : ''}${v ? `, ${v} views` : ''}`,
    acctNote: 'Account numbers (views, people reached, new followers) as Buffer counts them, by UTC day; the latest day fills in a day later. Followers: Buffer’s count.',
    untitled: 'Untitled',
    notes: '– = not available from the platform. ⚠️ = not collected today (last known numbers). Views, likes, comments: totals so far.',
    views: 'Views',
    tileViews: 'Account views', tileReach: 'People reached', tileNewFollowers: 'New followers', tileProfile: 'Profile visits',
    tileWhen: (day: string | undefined, n: number | undefined) => (day ? `on ${day}` : n === 7 ? 'in 7 days' : `in ${n} of 7 days`),
    newFollowersChart: (n: number) => `👥 New followers per day · last ${n} days`,
    follows: (n: number) => `👤 +${n} follow${n > 1 ? 's' : ''}`,
    more: (n: number) => `+${n} more`,
    redeems: 'Code redeems',
    metaDay: (start: string) => `Meta day, ${start} → ${start} GMT+7`,
    tileRedeems: 'Code redeems', tileRedeemsTotal: 'Redeems all time',
    redeemsChart: (n: number) => `🎟 Code redeems per day · last ${n} days`,
    redeemsStale: (d: string | null) => `⚠️ Code redeems last read ${d ? ddmm(d) : 'never'}: the sign-in may have expired.`,
    redeemNote: 'Code redeems: redemptions of the invite code posted on that channel, by GMT+7 day; someone who got the code elsewhere still counts.',
    sourceDown: (since: string, lastOk: string | null) => `⚠️ **Buffer could not be read since ${since}** (GMT+7, sign-in failed): every number is the last known one${lastOk ? `, read ${lastOk}` : ''}. The team was alerted to sign in again.`,
    tableNote: 'Overview views: the posts published in the period. Posts: 👁 views · 👥 reach (distinct accounts that saw it) · 💬 engagement (likes + comments + shares + saves) · ⏱ average watch time (videos).',
  },
  zh: {
    title: (daily: boolean) => `📈 Rezona 官方账号 · ${daily ? '日报' : '周报'}`,
    dailyLine: (day: string) => `**${fmtDayZh(day)}** · 当前粉丝数对比前一天 · 当天发布的内容`,
    weeklyLine: (from: string, to: string) => `**${from} → ${to}** · 这 7 天内发布的内容`,
    overview: '📈 概览',
    channel: '渠道', followers: '粉丝', vsYesterday: '较昨日', vs7d: '较 7 天前', posts: '发布数', total: '合计',
    when: (daily: boolean, isYesterday: boolean, day: string) => !daily ? '本周' : isYesterday ? '昨日' : fmtDayZh(day),
    postedBand: (daily: boolean, when: string) => daily ? `📝 ${when}发布` : '📝 本周发布',
    noPost: (when: string) => `${when}无发布`,
    noPostLine: (when: string, names: string) => `${when}无发布：${names}`,
    noPerPost: '无单条数据',
    nPosts: (n: number) => `${n} 条`,
    nViews: (v: string) => `${v} 次观看`,
    count: { likes: ['赞', '赞'], comments: ['评论', '评论'], shares: ['分享', '分享'], saves: ['收藏', '收藏'] } as Record<string, [string, string]>,
    fmtCount: (n: number, w: [string, string]) => `${compact(n)} ${w[1]}`,
    viewsChart: '👁 各条内容观看数',
    followersChart: (n: number) => `👥 粉丝数 · 近 ${n} 天`,
    viewsDayChart: (n: number) => `👁 账号每日观看 · 近 ${n} 天`,
    acctDay: (v: string, day: string) => `账号 ${day} 观看 ${v}`,
    acctWeek: (v: string, n: number) => `账号${n === 7 ? ' 7 天' : `（7 天中的 ${n} 天）`}观看 ${v}`,
    newPosts: (n: number, v: string | null) => `新发布 ${n} 条${v ? `，${v} 次观看` : ''}`,
    acctNote: '账号数据（观看、触达、新增粉丝）取自 Buffer，按 UTC 计日，最新一天的数据次日才补齐。粉丝数为 Buffer 统计。',
    untitled: '无标题',
    notes: '– = 平台未提供。⚠️ = 今日未采集（显示最近一次数据）。观看、点赞、评论均为截至采集时的累计数。',
    views: '观看',
    tileViews: '账号观看', tileReach: '触达人数', tileNewFollowers: '新增粉丝', tileProfile: '主页访问',
    tileWhen: (day: string | undefined, n: number | undefined) => (day ? `${day}` : n === 7 ? '7 天' : `7 天中的 ${n} 天`),
    newFollowersChart: (n: number) => `👥 每日新增粉丝 · 近 ${n} 天`,
    follows: (n: number) => `👤 +${n} 关注`,
    more: (n: number) => `另有 ${n} 条`,
    redeems: '兑换码',
    metaDay: (start: string) => `Meta 日，越南时间 ${start} → ${start}`,
    tileRedeems: '兑换码使用', tileRedeemsTotal: '累计兑换',
    redeemsChart: (n: number) => `🎟 每日兑换码使用 · 近 ${n} 天`,
    redeemsStale: (d: string | null) => `⚠️ 兑换码数据最后读取于 ${d ? ddmm(d) : '—'}：登录可能已过期。`,
    redeemNote: '兑换码：该渠道发布的邀请码的兑换次数，按 GMT+7 计日；从其他地方拿到码的人也会计入。',
    sourceDown: (since: string, lastOk: string | null) => `⚠️ **自 ${since}（GMT+7）起无法读取 Buffer**（登录失效）：所有数字均为最近一次读取的数据${lastOk ? `（${lastOk}）` : ''}。已通知团队重新登录。`,
    tableNote: '概览中的观看：统计期内发布的内容。内容：👁 观看 · 👥 触达（看过的不重复账号数）· 💬 互动（点赞 + 评论 + 分享 + 收藏）· ⏱ 平均观看时长（视频）。',
  },
};

/** Lark text-tag colours closest to each brand (Unicode has no logo emoji; real logos need image upload). */
const PLATFORM_TAG: Record<Platform, string> = {
  youtube: 'red', tiktok: 'neutral', facebook: 'blue', instagram: 'carmine', x: 'neutral', threads: 'neutral', linkedin: 'wathet',
};
const platformTag = (p: Platform) => `<text_tag color='${PLATFORM_TAG[p]}'>${PLATFORM_LABEL[p]}</text_tag>`;

function byViews(a: PostStats, b: PostStats): number {
  return (b.views ?? -1) - (a.views ?? -1) || engagementOf(b) - engagementOf(a);
}

const col = (name: string, display_name: string, align: 'left' | 'right' = 'right', width = 'auto') =>
  ({ name, display_name, data_type: 'lark_md', width, horizontal_align: align });

function band(text: string, big = false): object {
  return {
    tag: 'column_set', margin: '8px 0px 0px 0px',
    columns: [{ tag: 'column', width: 'weighted', weight: 1, background_style: 'blue-50', padding: big ? '12px 12px 12px 12px' : '6px 12px 6px 12px',
      elements: [{ tag: 'markdown', content: `<font color='blue'>**${text}**</font>`, ...(big ? { text_size: 'heading-4' } : {}) }] }],
  };
}

function panel(title: string, elements: object[], expanded = false): object {
  return {
    tag: 'collapsible_panel', expanded,
    header: {
      title: { tag: 'markdown', content: title },
      icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
      icon_position: 'right', icon_expanded_angle: -180,
    },
    border: { color: 'grey', corner_radius: '5px' },
    vertical_spacing: '8px', padding: '8px 8px 8px 8px',
    elements,
  };
}

function postLink(p: PostStats, max: number, t: typeof T.en): string {
  const title = escapeMd((p.title || t.untitled).slice(0, max));
  return p.url ? `[${title}](${cleanUrl(p.url)})` : title;
}

/** Tracking parameters off (TikTok's share_url carries utm_*): the card's size is capped and every link appears twice. */
export function cleanUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (k.startsWith('utm_')) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return url;
  }
}

/** How much the card holds: a smaller size when the full one is over the cap (see buildCard). */
interface Size { maxPosts: number; span: number; charts: boolean; tiles: boolean }
// Posts go before the charts: the charts are what a list cannot show.
const SIZES: Size[] = [
  { maxPosts: 10, span: 14, charts: true, tiles: true },
  { maxPosts: 5, span: 14, charts: true, tiles: true },
  { maxPosts: 5, span: 7, charts: true, tiles: true },
  { maxPosts: 3, span: 7, charts: true, tiles: true },
  { maxPosts: 3, span: 7, charts: false, tiles: true },
  { maxPosts: 3, span: 7, charts: false, tiles: false },
];

interface Ctx { lang: Lang; t: typeof T.en; daily: boolean; noPostText: string; opts: CardOptions; size: Size }

/** "2 posts · 1.2K views", or "no post" in grey. */
function panelSummary(row: PlatformRow, s: Summary, c: Ctx): string {
  if (!row.postsSupported) return `<font color='grey'>${c.t.noPerPost}</font>`;
  if (!s.posts) return `<font color='grey'>${c.noPostText}</font>`;
  return [c.t.nPosts(s.posts), s.views !== null ? c.t.nViews(compact(s.views)) : null].filter(Boolean).join(' · ');
}

/** "dd/mm" of YYYY-MM-DD. */
const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

/**
 * The whole account's views for the report: daily, the latest counted day up to the day reported
 * (Meta's lag: usually the day before); weekly, the days of the week counted so far. null when none.
 */
export function accountViews(days: AccountDay[] | undefined, opts: CardOptions): { views: number; day?: string; daysCounted?: number } | null {
  const counted = (days ?? []).filter(d => d.views !== null);
  if (opts.period === 'daily') {
    const last = counted.filter(d => d.date <= opts.from).pop();
    return last ? { views: last.views!, day: last.date } : null;
  }
  const inWeek = counted.filter(d => d.date >= opts.from && d.date <= opts.to);
  return inWeek.length ? { views: inWeek.reduce((n, d) => n + d.views!, 0), daysCounted: inWeek.length } : null;
}

/** Rich panels: the account's views first, then the new posts. */
function richSummary(row: PlatformRow, s: Summary, c: Ctx, opts: CardOptions): string {
  const acct = accountViews(row.days, opts);
  const acctText = !acct ? null : acct.day ? c.t.acctDay(compact(acct.views), ddmm(acct.day)) : c.t.acctWeek(compact(acct.views), acct.daysCounted!);
  const postsText = s.posts ? c.t.newPosts(s.posts, s.views !== null ? compact(s.views) : null) : c.noPostText;
  return [acctText, postsText].filter(Boolean).join(' · ');
}

/** The tag on its own line, the summary below in grey: tags differ in width, so text after them never lines up. */
function panelTitle(row: PlatformRow, s: Summary, c: Ctx, sum = panelSummary(row, s, c)): string {
  return `${platformTag(row.platform)}\n${sum.startsWith('<font') ? sum : `<font color='grey'>${sum}</font>`}`;
}

/** The account's numbers over the card's period. Weekly reach is left out: daily reach does not add up (same people). */
export interface AccountPeriod {
  views: number | null; viewers: number | null; newFollowers: number | null; profileViews: number | null;
  /** Daily: the day shown (Meta's latest counted day). */ day?: string;
  /** Weekly: how many of the 7 days are counted. */ daysCounted?: number;
}

export function accountPeriod(days: AccountDay[] | undefined, opts: CardOptions): AccountPeriod | null {
  const val = (d: AccountDay, k: 'views' | 'viewers' | 'newFollowers' | 'profileViews') => d[k] ?? null;
  const counted = (days ?? []).filter(d => val(d, 'views') !== null || val(d, 'newFollowers') !== null || val(d, 'profileViews') !== null);
  if (opts.period === 'daily') {
    const d = counted.filter(x => x.date <= opts.from).pop();
    return d ? { views: val(d, 'views'), viewers: val(d, 'viewers'), newFollowers: val(d, 'newFollowers'), profileViews: val(d, 'profileViews'), day: d.date } : null;
  }
  const week = counted.filter(x => x.date >= opts.from && x.date <= opts.to);
  if (!week.length) return null;
  const sum = (k: 'views' | 'newFollowers' | 'profileViews') => {
    const v = week.map(d => val(d, k)).filter((x): x is number => x !== null);
    return v.length ? v.reduce((a, b) => a + b, 0) : null;
  };
  return { views: sum('views'), viewers: null, newFollowers: sum('newFollowers'), profileViews: sum('profileViews'), daysCounted: week.length };
}

/** Big numbers in grey boxes, two per row on a phone. Unknown numbers are left out. */
function tiles(items: Array<[string, number | null]>, when: string, boxes = true): object[] {
  const shown = items.filter(([, v]) => v !== null);
  if (!shown.length) return [];
  // The smallest card: one line instead of boxes.
  if (!boxes) return [{ tag: 'markdown', content: `${shown.map(([label, v]) => `**${compact(v)}** ${label}`).join(' · ')} <font color='grey'>(${when})</font>` }];
  return [
    {
      tag: 'column_set', flex_mode: 'bisect', horizontal_spacing: '8px',
      columns: shown.map(([label, v]) => ({
        tag: 'column', width: 'weighted', weight: 1, background_style: 'grey-100', padding: '6px 8px 6px 8px',
        elements: [{ tag: 'markdown', content: `**${compact(v)}**\n<font color='grey'>${label}</font>`, text_align: 'center' }],
      })),
    },
    { tag: 'markdown', content: `<font color='grey'>📅 ${when}</font>`, text_size: 'notation' },
  ];
}

/** Short keys (d, v) and labels only up to 7 bars: charts are most of the card's size. */
const barChart = (title: string, values: Array<{ d: string; v: number | null }>) => ({
  tag: 'chart', aspect_ratio: '16:9',
  chart_spec: { type: 'bar', title: { text: title }, data: { values }, xField: 'd', yField: 'v', ...(values.length <= 7 ? { label: { visible: true } } : {}) },
});

/**
 * The channel's posts of the period, most viewed first, in one markdown block (Lark refuses tables inside panels and
 * caps a card's elements): type + linked title, then 👁 views · 👥 reach · 💬 engagement · ⏱ watch time, the known ones.
 */
function postList(row: PlatformRow, c: Ctx): object | null {
  const posts = [...row.posts].sort(byViews).slice(0, c.size.maxPosts);
  if (!posts.length) return null;
  const lines = posts.map(p => {
    const type = p.mediaType ? `${(MEDIA_LABEL[c.lang][p.mediaType] ?? '').split(' ')[0]} ` : '';
    const nums = [
      p.views !== null ? `👁 ${compact(p.views)}` : null,
      (p.reach ?? null) !== null ? `👥 ${compact(p.reach!)}` : null,
      `💬 ${compact(engagementOf(p))}`,
      (p.avgWatchSec ?? null) !== null ? `⏱ ${fmtWatch(p.avgWatchSec)}` : null,
      p.follows ? c.t.follows(p.follows) : null,
    ].filter(Boolean).join(' · ');
    return `${type}${postLink(p, 60, c.t)}\n<font color='grey'>${nums}</font>`;
  });
  const more = row.posts.length > posts.length ? `\n\n<font color='grey'>${c.t.more(row.posts.length - posts.length)}</font>` : '';
  return { tag: 'markdown', content: lines.join('\n\n') + more };
}

/**
 * One channel: its posts of the period, its account numbers as tiles, then views per day and followers (new per day,
 * or the total) as charts. null when it has none of these (it goes to the "No post" line).
 */
function channelPanel(row: PlatformRow, s: Summary, c: Ctx): object | null {
  const blocks: object[][] = [];
  const list = postList(row, c);
  if (list) blocks.push([list]);
  const acct = accountPeriod(row.days, c.opts);
  const meta = META_DAYS.has(row.platform);
  const acctWhen = !acct ? '' : c.t.tileWhen(acct.day ? ddmm(acct.day) : undefined, acct.daysCounted)
    + (meta ? ` (${c.t.metaDay(metaDayStartVn(acct.day ?? c.opts.to))})` : '');
  if (acct) {
    const t = tiles([
      [c.t.tileViews, acct.views],
      [c.t.tileReach, acct.viewers],
      [c.t.tileNewFollowers, acct.newFollowers],
      [c.t.tileProfile, acct.profileViews],
    ], acctWhen, c.size.tiles);
    if (t.length) blocks.push(t);
  }
  // Redeems: a Meta channel's in the same Meta days as its account numbers above, so the two compare;
  // every other channel's (and the overview's) in GMT+7 days.
  const red = row.redeems;
  if (red && red.total > 0) {
    const pacific = Boolean(meta && acct);
    const from = pacific && c.daily ? acct!.day! : c.opts.from;
    const to = pacific && c.daily ? acct!.day! : c.opts.to;
    const n = redeemsIn(red, from, to, pacific);
    const when = pacific ? acctWhen : c.t.tileWhen(c.daily ? ddmm(c.opts.from) : undefined, 7);
    blocks.push(tiles([[c.t.tileRedeems, n], [c.t.tileRedeemsTotal, red.total]], `${when} · ${red.codes.join(', ')}`, c.size.tiles));
  }
  // Charts: a week on the daily card, two on the weekly one (the card's size: Lark and the hub cap it).
  const span = c.size.charts ? Math.min(c.size.span, c.daily ? 7 : 14) : 0;
  const vdays = span ? (row.days ?? []).filter(x => x.views !== null).slice(-span) : [];
  if (vdays.length >= 2) blocks.push([barChart(c.t.viewsDayChart(vdays.length), vdays.map(x => ({ d: ddmm(x.date), v: x.views })))]);
  const fdays = span ? (row.days ?? []).filter(x => (x.newFollowers ?? null) !== null).slice(-span) : [];
  const hist = span ? (row.history ?? []).filter(x => x.followers !== null).slice(-span) : [];
  if (fdays.length >= 2) {
    blocks.push([barChart(c.t.newFollowersChart(fdays.length), fdays.map(x => ({ d: ddmm(x.date), v: x.newFollowers! })))]);
  } else if (hist.length >= 2) {
    blocks.push([{
      tag: 'chart', aspect_ratio: '16:9',
      chart_spec: {
        type: 'line', title: { text: c.t.followersChart(hist.length) },
        data: { values: hist.map(x => ({ d: ddmm(x.date), v: x.followers })) },
        xField: 'd', yField: 'v', point: { visible: true }, ...(hist.length <= 7 ? { label: { visible: true } } : {}),
        axes: [{ orient: 'left', zero: false }],
      },
    }]);
  }
  if (red && span) {
    const pacific = Boolean(meta && acct);
    const series = redeemSeries(red, pacific && c.daily ? acct!.day! : c.opts.to, span, pacific);
    if (series.some(x => x.count > 0)) blocks.push([barChart(c.t.redeemsChart(span), series.map(x => ({ d: ddmm(x.date), v: x.count })))]);
  }
  if (!blocks.length) return null;
  // No post but numbers to show: say so first. A rule between the blocks so they do not run together.
  if (!list && row.postsSupported) blocks.unshift([{ tag: 'markdown', content: `<font color='grey'>${c.noPostText}</font>` }]);
  const els = blocks.flatMap((b, i) => (i ? [{ tag: 'hr' }, ...b] : b));
  return panel(panelTitle(row, s, c, richSummary(row, s, c, c.opts)), els);
}

/** "13.8s", "1m 05s". */
export function fmtWatch(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '–';
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
  const m = Math.floor(sec / 60), r = Math.round(sec % 60);
  return `${m}m ${String(r).padStart(2, '0')}s`;
}

/** One language's half of the card. */
function cardBody(rows: PlatformRow[], opts: CardOptions, lang: Lang, size: Size): object[] {
  const t = T[lang];
  const daily = opts.period === 'daily';
  const ordered = [...rows].sort((a, b) => PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform));
  const sums = ordered.map(r => ({ row: r, s: summarize(r) }));

  // Lark refuses a row field with no column: redeems only when some channel has codes set.
  const tracked = ordered.filter(r => r.redeems);
  const tableRows: Array<Record<string, string>> = sums.map(({ row, s }) => ({
    // The platform name only; ⚠️ when its data is not from today.
    channel: `**${PLATFORM_LABEL[row.platform]}**${row.lastCollected < opts.today ? ' ⚠️' : ''}`,
    followers: compact(row.followers),
    // Not collected today: the change on its last snapshot is an older day's, so none is shown.
    change: row.lastCollected < opts.today ? '–' : fmtChange(row.followers, row.followersBefore),
    posts: row.postsSupported ? String(s.posts) : '–',
    views: row.postsSupported && s.posts ? compact(s.views) : '–',
    ...(tracked.length ? { redeems: row.redeems ? String(redeemsIn(row.redeems, opts.from, opts.to)) : '–' } : {}),
  }));

  const totalFollowers = ordered.reduce((n, r) => n + (r.followers ?? 0), 0);
  const comparable = ordered.filter(r => r.followers !== null && r.followersBefore !== null && r.lastCollected >= opts.today);
  const totalBefore = comparable.length ? comparable.reduce((n, r) => n + r.followersBefore!, 0) : null;
  const totalNowComparable = comparable.reduce((n, r) => n + r.followers!, 0);
  const viewSums = sums.map(x => x.s.views).filter((v): v is number => v !== null);
  tableRows.push({
    channel: `**${t.total}**`,
    followers: `**${compact(totalFollowers)}**`,
    change: totalBefore === null ? '–' : fmtChange(totalNowComparable, totalBefore),
    posts: String(sums.reduce((n, x) => n + x.s.posts, 0)),
    views: viewSums.length ? compact(viewSums.reduce((a, b) => a + b, 0)) : '–',
    ...(tracked.length ? { redeems: `**${tracked.reduce((n, r) => n + redeemsIn(r.redeems!, opts.from, opts.to), 0)}**` } : {}),
  });

  // "yesterday" for the scheduled card, the date when another day is reported (--day).
  const isYesterday = new Date(`${opts.today}T12:00:00Z`).getTime() - new Date(`${opts.from}T12:00:00Z`).getTime() === 86_400_000;
  const when = t.when(daily, isYesterday, opts.from);
  const c: Ctx = { lang, t, daily, noPostText: t.noPost(when), opts, size };

  const elements: object[] = [
    { tag: 'markdown', content: daily ? t.dailyLine(opts.from) : t.weeklyLine(opts.from, opts.to) },
    band(t.overview),
    {
      tag: 'table', page_size: 10, row_height: 'low', header_style: { bold: true, background_style: 'grey' },
      columns: [
        col('channel', t.channel, 'left'),
        col('followers', t.followers),
        col('change', daily ? t.vsYesterday : t.vs7d),
        col('posts', t.posts),
        col('views', t.views),
        ...(tracked.length ? [col('redeems', t.redeems)] : []),
      ],
      rows: tableRows,
    },
  ];
  if (opts.sourceIssue) {
    elements.push({ tag: 'markdown', content: `<font color='red'>${t.sourceDown(opts.sourceIssue.since, opts.sourceIssue.lastOk)}</font>` });
  }
  const lastRead = tracked[0]?.redeems?.lastRead ?? null;
  if (tracked.length && (!lastRead || lastRead < opts.today)) {
    elements.push({ tag: 'markdown', content: `<font color='grey'>${t.redeemsStale(lastRead)}</font>`, text_size: 'notation' });
  }

  // Then a panel per channel: its posts, account numbers and charts. Channels with none of these: one "No post" line.
  elements.push(band(t.postedBand(daily, when)));
  const withPanel = sums.map(({ row, s }) => ({ row, panel: channelPanel(row, s, c) }));
  for (const x of withPanel) if (x.panel) elements.push(x.panel);
  const noPostOn = withPanel.filter(x => !x.panel && x.row.postsSupported && !x.row.posts.length).map(x => PLATFORM_LABEL[x.row.platform]);
  if (noPostOn.length) elements.push({ tag: 'markdown', content: `<font color='grey'>${t.noPostLine(when, noPostOn.join(', '))}</font>` });
  elements.push({ tag: 'markdown', content: `<font color='grey'>${t.notes} ${t.tableNote} ${t.acctNote}${tracked.length ? ` ${t.redeemNote}` : ''}</font>`, text_size: 'notation' });
  return elements;
}

/** Lark refuses a card over ~30 KB and the daily hub one over 28 KB: the card is made smaller until it fits. */
export const MAX_CARD_BYTES = 27 * 1024;
/** The weekly card does not go through the hub: only Lark's cap. */
export const MAX_WEEKLY_CARD_BYTES = 29 * 1024;

/** English first, then the same report in Chinese below a rule, in one card. */
export function buildCard(rows: PlatformRow[], opts: CardOptions): object {
  const daily = opts.period === 'daily';
  let card: object = {};
  for (const size of SIZES) {
    card = {
      schema: '2.0',
      config: { wide_screen_mode: true },
      header: { template: 'blue', title: { tag: 'plain_text', content: T.en.title(daily) } },
      body: {
        elements: [
          ...cardBody(rows, opts, 'en', size),
          { tag: 'hr' },
          band(T.zh.title(daily), true),
          ...cardBody(rows, opts, 'zh', size),
        ],
      },
    };
    if (Buffer.byteLength(JSON.stringify(card)) <= (daily ? MAX_CARD_BYTES : MAX_WEEKLY_CARD_BYTES)) break;
  }
  return card;
}

/**
 * Daily views from a lifetime total read each morning: the change between two consecutive days' snapshots,
 * dated the earlier day (the collection runs in the morning, so the change is mostly that day's views).
 */
export function daysFromTotals(snaps: Array<{ date: string; total: number }>): AccountDay[] {
  const out: AccountDay[] = [];
  for (let i = 1; i < snaps.length; i++) {
    const gap = (Date.parse(snaps[i].date) - Date.parse(snaps[i - 1].date)) / 86_400_000;
    if (gap !== 1) continue;                                   // a missed day: the change spans several
    out.push({ date: snaps[i - 1].date, views: Math.max(0, snaps[i].total - snaps[i - 1].total), viewers: null });
  }
  return out;
}

// ═══════════════════════════════════════
// FROM THE DATABASE
// ═══════════════════════════════════════

/** `before` = the snapshot to compare followers with; posts published in [since, until). */
export async function loadRows(today: string, beforeDate: string, since: Date, until?: Date): Promise<PlatformRow[]> {
  const { pool } = await import('./db');
  const toDate = (d: any) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d));

  const latest = await pool.query(
    `SELECT DISTINCT ON (platform) platform, handle, followers, posts_supported, snapshot_date::text AS d
       FROM oa_account_snapshots WHERE snapshot_date <= $1
      ORDER BY platform, snapshot_date DESC`, [today]);
  const before = await pool.query(
    `SELECT DISTINCT ON (platform) platform, followers
       FROM oa_account_snapshots WHERE snapshot_date <= $1
      ORDER BY platform, snapshot_date DESC`, [beforeDate]);
  const posts = await pool.query(
    `SELECT DISTINCT ON (platform, post_id) *
       FROM oa_post_stats WHERE published_at >= $1 AND published_at < $2
      ORDER BY platform, post_id, snapshot_date DESC`, [since, until ?? new Date('9999-01-01')]);

  const history = await pool.query(
    `SELECT platform, snapshot_date::text AS d, followers
       FROM oa_account_snapshots WHERE snapshot_date <= $1 AND snapshot_date > $1::date - 14
      ORDER BY platform, snapshot_date`, [today]);

  const acctDays = await pool.query(
    `SELECT platform, day::text AS d, views, viewers, new_followers, profile_views FROM oa_account_days
      WHERE day <= $1 AND day > $1::date - 15 ORDER BY platform, day`, [today]);
  // Platforms that only give a lifetime total (YouTube): a day's views = the change between two snapshots.
  const totals = await pool.query(
    `SELECT platform, snapshot_date::text AS d, views_total FROM oa_account_snapshots
      WHERE views_total IS NOT NULL AND snapshot_date <= $1 AND snapshot_date > $1::date - 16 ORDER BY platform, snapshot_date`, [today]);

  const beforeBy = new Map(before.rows.map(r => [r.platform, r.followers === null ? null : Number(r.followers)]));
  const n = (v: any) => (v === null || v === undefined ? null : Number(v));

  // Only the platforms the report knows: a dropped one keeps its old rows in the database.
  return latest.rows.filter(r => PLATFORMS.includes(r.platform)).map(r => ({
    platform: r.platform as Platform,
    handle: r.handle,
    followers: n(r.followers),
    followersBefore: beforeBy.get(r.platform) ?? null,
    lastCollected: toDate(r.d),
    postsSupported: r.posts_supported !== false,
    posts: posts.rows.filter(p => p.platform === r.platform).map(p => ({
      postId: p.post_id, url: p.url, title: p.title, publishedAt: p.published_at,
      views: n(p.views), likes: n(p.likes), comments: n(p.comments), shares: n(p.shares), saves: n(p.saves),
      mediaType: p.media_type ?? null,
      reach: n(p.reach), avgWatchSec: n(p.avg_watch_sec), follows: n(p.follows), profileVisits: n(p.profile_visits),
    })),
    history: history.rows.filter(h => h.platform === r.platform).map(h => ({ date: String(h.d), followers: n(h.followers) })),
    days: [
      ...acctDays.rows.filter(d => d.platform === r.platform).map(d => ({
        date: String(d.d), views: n(d.views), viewers: n(d.viewers), newFollowers: n(d.new_followers), profileViews: n(d.profile_views) })),
      ...daysFromTotals(totals.rows.filter(t => t.platform === r.platform).map(t => ({ date: String(t.d), total: Number(t.views_total) }))),
    ],
  }));
}
