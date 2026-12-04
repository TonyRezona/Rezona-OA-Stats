// Pure parts of src/report.ts: no database, no network.
//   npm test

import assert from 'assert';
import { summarize, compact, fmtChange, fmtEr, buildCard, PlatformRow, redeemsIn, redeemSeries, Redeems, metaDayStartVn, accountViews, accountPeriod, daysFromTotals, fmtWatch, cleanUrl, MAX_CARD_BYTES, MAX_WEEKLY_CARD_BYTES } from '../report';
import { PostStats } from '../types';
import { daysFromSeries, mediaTypeOf, postFromNode } from '../collectors/buffer';
import { cookieValue } from '../buffer-session';
import { alertCard, vnTime } from '../health';

let passed = 0;
function test(name: string, fn: () => void) { fn(); passed++; console.log(`  ✓ ${name}`); }

/** Every element of a card, panels' contents included. */
function allEls(card: any): any[] {
  const out: any[] = [];
  const walk = (els: any[]) => { for (const e of els || []) { out.push(e); walk(e.elements); for (const c of e.columns || []) if (c.tag === 'column') walk(c.elements); } };
  walk(card.body.elements);
  return out;
}
/** The English half's panels (the Chinese half repeats them after the hr). */
const panels = (card: any) => { const els = card.body.elements; const hr = els.findIndex((e: any) => e.tag === 'hr'); return els.slice(0, hr).filter((e: any) => e.tag === 'collapsible_panel'); };

function post(over: Partial<PostStats> = {}): PostStats {
  return {
    postId: 'p1', url: 'https://example.com/p1', title: 'A post', publishedAt: new Date('2026-11-18T10:00:00Z'),
    views: 1000, likes: 50, comments: 10, shares: 5, saves: 5, ...over,
  };
}

test('ER is engagement over views', () => {
  const s = summarize({ followers: 500, posts: [post(), post({ postId: 'p2', views: 3000, likes: 130, comments: 0, shares: 0, saves: 0 })] });
  assert.strictEqual(s.posts, 2);
  assert.strictEqual(s.views, 4000);
  assert.strictEqual(s.engagement, 200);
  assert.strictEqual(s.er, 0.05);
  assert.strictEqual(s.erBasis, 'views');
});

test('ER ignores the engagement of posts without views', () => {
  const s = summarize({ followers: 500, posts: [post(), post({ postId: 'p2', views: null, likes: 999 })] });
  assert.strictEqual(s.er, 70 / 1000);
});

test('no views: ER per post per follower', () => {
  const s = summarize({ followers: 1000, posts: [post({ views: null }), post({ postId: 'p2', views: null, likes: 130, comments: 0, shares: 0, saves: 0 })] });
  assert.strictEqual(s.erBasis, 'followers');
  assert.strictEqual(s.er, 200 / 2 / 1000);
  assert.strictEqual(fmtEr(s), '10.0%¹');
});

test('no posts: no ER', () => {
  const s = summarize({ followers: 1000, posts: [] });
  assert.strictEqual(s.er, null);
  assert.strictEqual(fmtEr(s), '–');
});

test('compact numbers', () => {
  assert.strictEqual(compact(null), '–');
  assert.strictEqual(compact(950), '950');
  assert.strictEqual(compact(9_999), '9,999');
  assert.strictEqual(compact(12_340), '12.3K');
  assert.strictEqual(compact(250_000), '250K');
  assert.strictEqual(compact(1_500_000), '1.5M');
  assert.strictEqual(compact(2_000_000), '2M');
});

test('follower change', () => {
  assert.strictEqual(fmtChange(120, 100), '🟢 +20');
  assert.strictEqual(fmtChange(90, 100), '🔴 −10');
  assert.strictEqual(fmtChange(100, 100), '→ 0');
  assert.strictEqual(fmtChange(100, null), '–');
});

test('card: rows in report order, total, stale marker, top posts', () => {
  const rows: PlatformRow[] = [
    { platform: 'linkedin', handle: '@hush', followers: 300, followersBefore: 280, lastCollected: '2026-11-19', postsSupported: false, posts: [] },
    { platform: 'tiktok', handle: 'Hush', followers: 1000, followersBefore: 900, lastCollected: '2026-11-18', postsSupported: true,
      posts: [post({ title: 'Best [clip]' }), post({ postId: 'p2', likes: 1 })] },
  ];
  const card: any = buildCard(rows, { from: '2026-11-12', to: '2026-11-19', today: '2026-11-19' });
  assert.strictEqual(card.schema, '2.0');
  // English, then a rule, then the same report in Chinese.
  const els = card.body.elements, hr = els.findIndex((e: any) => e.tag === 'hr');
  assert.ok(hr > 0 && JSON.stringify(els.slice(hr)).includes('Rezona 官方账号 · 周报'));
  // Lark caps a card's tables and refuses them in panels: the overview only, one per language.
  assert.strictEqual(els.filter((e: any) => e.tag === 'table').length, 2);
  assert.strictEqual(els.filter((e: any) => e.tag === 'table')[1].columns[0].display_name, '渠道');
  const table = card.body.elements.find((e: any) => e.tag === 'table');
  assert.ok(table.rows[0].channel.startsWith('**TikTok**'));
  assert.ok(table.rows[0].channel.includes('⚠️'));
  assert.strictEqual(table.rows[0].change, '–');                // stale: its change is an older day's
  assert.strictEqual(table.rows[1].change, '🟢 +20');
  assert.strictEqual(table.rows[1].posts, '–');                 // telegram: no per-post data
  const total = table.rows[2];
  assert.strictEqual(total.followers, '**1,300**');
  assert.strictEqual(total.change, '🟢 +20');                   // only the platforms collected today
  assert.strictEqual(total.posts, '2');
  // The posts sit in their channel's panel.
  const tiktok = panels(card).find((e: any) => e.header.title.content.includes('TikTok'));
  assert.ok(tiktok.header.title.content.startsWith("<text_tag color='neutral'>TikTok</text_tag>"));
  assert.ok(tiktok.header.title.content.includes('2 new posts'));
  assert.ok(tiktok.elements[0].content.startsWith('[Best \\[clip\\]](https://example.com/p1)\n'));
  assert.ok(tiktok.elements[0].content.includes("<font color='grey'>👁 1,000 · 💬 70</font>"));   // no reach / watch given
});

test('daily card: vs yesterday, posted yesterday, visitors footnote, no-post list', () => {
  const card: any = buildCard([
    { platform: 'tiktok', handle: '@hush.ai_chat', followers: 192, followersBefore: 174, lastCollected: '2026-11-23',
      postsSupported: true, posts: [post({ title: 'Pick a door', views: 2100 })] },
    { platform: 'instagram', handle: '@hush.ai.chat', followers: 287, followersBefore: 285, lastCollected: '2026-11-23',
      postsSupported: true, posts: [] },
    { platform: 'x', handle: '@HushAI_Chat', followers: 91, followersBefore: null, lastCollected: '2026-11-23',
      postsSupported: true, posts: [] },
  ], { from: '2026-11-22', to: '2026-11-22', today: '2026-11-23', period: 'daily' });
  const text = JSON.stringify(card);
  assert.ok(text.includes('Rezona Official Accounts · Daily'));
  assert.ok(text.includes('Sun 22/11/2026'));
  assert.ok(text.includes('vs yesterday'));
  assert.ok(text.includes('📝 POSTED YESTERDAY') && text.includes('Pick a door'));
  assert.ok(text.includes('No post yesterday: Instagram, X'));     // no post and nothing else to show: no panel
  assert.ok(text.includes('昨日无发布：Instagram, X') && text.includes('📝 昨日发布') && text.includes('2026年11月22日（周日）'));
  assert.ok(text.includes('**X**') && !text.includes('@HushAI_Chat') && !text.includes('²'));
});

test('table rows only use the column names (Lark refuses others)', () => {
  for (const period of ['weekly', 'daily'] as const) {
    const card: any = buildCard([
      { platform: 'x', handle: '@HushAI_Chat', followers: 85, followersBefore: 84, lastCollected: '2026-11-23', postsSupported: true, posts: [post()] },
      { platform: 'facebook', handle: 'Hush AI', followers: 8, followersBefore: 8, lastCollected: '2026-11-23', postsSupported: true, posts: [post(), post({ postId: 'p2' })] },
      { platform: 'instagram', handle: 'hush', followers: 8, followersBefore: 8, lastCollected: '2026-11-23', postsSupported: true, posts: [post()] },
      { platform: 'youtube', handle: 'hush', followers: 8, followersBefore: 8, lastCollected: '2026-11-23', postsSupported: true, posts: [post()] },
    ], { from: '2026-11-22', to: '2026-11-22', today: '2026-11-23', period });
    for (const table of allEls(card).filter(e => e.tag === 'table')) {
      const names = new Set(table.columns.map((c: any) => c.name));
      for (const row of table.rows) for (const k of Object.keys(row)) assert.ok(names.has(k), `${period}: row field "${k}" has no column`);
    }
  }
});

test('channel panel: posts most viewed first with reach and watch time, followers chart, no ER', () => {
  const card: any = buildCard([
    { platform: 'facebook', handle: 'Hush AI', followers: 8, followersBefore: 8, lastCollected: '2026-11-23', postsSupported: true,
      history: [{ date: '2026-11-21', followers: 7 }, { date: '2026-11-22', followers: 8 }, { date: '2026-11-23', followers: 8 }],
      posts: [post({ postId: 'p2', title: 'Old crawl', views: 3, likes: 0, comments: 0, shares: 0, saves: null }),
        post({ title: 'Tried to leave', views: 200, likes: 4, comments: 1, shares: 1, saves: null, mediaType: 'reel', reach: 150, avgWatchSec: 13.76, follows: 2 })] },
  ], { from: '2026-11-22', to: '2026-11-22', today: '2026-11-23', period: 'daily' });
  const fb = panels(card)[0];
  assert.strictEqual(fb.header.title.content, "<text_tag color='blue'>Facebook</text_tag>\n<font color='grey'>2 new posts, 203 views</font>");
  const md = fb.elements[0].content.split('\n');
  assert.strictEqual(md[0], '🎬 [Tried to leave](https://example.com/p1)');                 // most viewed first
  assert.strictEqual(md[1], "<font color='grey'>👁 200 · 👥 150 · 💬 6 · ⏱ 14s · 👤 +2 follows</font>");
  assert.strictEqual(md[2], '');                                                             // a gap between posts
  assert.strictEqual(md[4], "<font color='grey'>👁 3 · 💬 0</font>");
  assert.ok(!/\bER\b/.test(JSON.stringify(card)));
  assert.strictEqual(card.body.elements.filter((e: any) => e.tag === 'table').length, 2);
  const chart = fb.elements.find((e: any) => e.tag === 'chart');
  assert.strictEqual(chart.chart_spec.type, 'line');
  assert.deepStrictEqual(chart.chart_spec.data.values.map((v: any) => v.d), ['21/11', '22/11', '23/11']);
});

test('card made smaller when over the size cap', () => {
  const long = (i: number) => post({ postId: `p${i}`, views: 1000 - i, url: `https://example.com/${'x'.repeat(150)}/${i}`, title: 'y'.repeat(120) });
  const days = Array.from({ length: 14 }, (_, i) => ({ date: `2026-11-${String(10 + i).padStart(2, '0')}`, views: 100 + i, viewers: 50, newFollowers: i, profileViews: 3 }));
  const rows: PlatformRow[] = (['tiktok', 'youtube', 'instagram', 'facebook', 'threads'] as const).map(platform => ({
    platform, handle: 'h', followers: 10, followersBefore: 9, lastCollected: '2026-11-24', postsSupported: true,
    posts: Array.from({ length: 6 }, (_, i) => long(i)), days }));
  const card: any = buildCard(rows, { from: '2026-11-17', to: '2026-11-23', today: '2026-11-24' });
  assert.ok(Buffer.byteLength(JSON.stringify(card)) <= MAX_WEEKLY_CARD_BYTES);
  assert.ok(panels(card)[0].elements[0].content.includes('more'));      // fewer posts listed
});

test('links lose their utm_* parameters only', () => {
  assert.strictEqual(cleanUrl('https://www.tiktok.com/@h/video/1?utm_campaign=tt4d_open_api&utm_source=abc'), 'https://www.tiktok.com/@h/video/1');
  assert.strictEqual(cleanUrl('https://www.youtube.com/watch?v=abc&utm_source=x'), 'https://www.youtube.com/watch?v=abc');
  assert.strictEqual(cleanUrl('not a url'), 'not a url');
});

test('watch time', () => {
  assert.strictEqual(fmtWatch(null), '–');
  assert.strictEqual(fmtWatch(6.08), '6.1s');
  assert.strictEqual(fmtWatch(13.76), '14s');
  assert.strictEqual(fmtWatch(65), '1m 05s');
});

test('account period: daily the latest counted day, weekly sums (no weekly reach)', () => {
  const days = [
    { date: '2026-11-24', views: 100, viewers: 80, newFollowers: 3, profileViews: 10 },
    { date: '2026-11-25', views: 200, viewers: 150, newFollowers: 5, profileViews: null },
    { date: '2026-11-26', views: null, viewers: null },
  ];
  assert.deepStrictEqual(accountPeriod(days, { from: '2026-11-26', to: '2026-11-26', today: '2026-11-27', period: 'daily' }),
    { views: 200, viewers: 150, newFollowers: 5, profileViews: null, day: '2026-11-25' });
  assert.deepStrictEqual(accountPeriod(days, { from: '2026-11-20', to: '2026-11-26', today: '2026-11-27' }),
    { views: 300, viewers: null, newFollowers: 8, profileViews: 10, daysCounted: 2 });
  // Threads: profile views only.
  assert.deepStrictEqual(accountPeriod([{ date: '2026-11-25', views: null, viewers: null, profileViews: 17 }],
    { from: '2026-11-26', to: '2026-11-26', today: '2026-11-27', period: 'daily' }),
    { views: null, viewers: null, newFollowers: null, profileViews: 17, day: '2026-11-25' });
});

test('account views: the latest counted day up to the day reported; weekly sums the week', () => {
  const days = [
    { date: '2026-11-24', views: 8868, viewers: 4034 },
    { date: '2026-11-25', views: 10308, viewers: 5306 },
    { date: '2026-11-26', views: null, viewers: null },
  ];
  assert.deepStrictEqual(accountViews(days, { from: '2026-11-26', to: '2026-11-26', today: '2026-11-27', period: 'daily' }), { views: 10308, day: '2026-11-25' });
  assert.deepStrictEqual(accountViews(days, { from: '2026-11-20', to: '2026-11-26', today: '2026-11-27' }), { views: 19176, daysCounted: 2 });
  assert.strictEqual(accountViews([], { from: '2026-11-26', to: '2026-11-26', today: '2026-11-27', period: 'daily' }), null);
});

test('account views in the panel title and a views-per-day chart', () => {
  const card: any = buildCard([
    { platform: 'facebook', handle: 'Hush AI', followers: 8, followersBefore: 8, lastCollected: '2026-11-27', postsSupported: true,
      days: [{ date: '2026-11-24', views: 8868, viewers: 4034 }, { date: '2026-11-25', views: 10308, viewers: 5306 }],
      posts: [post({ views: 18, likes: 0, comments: 0, shares: 0, saves: null })] },
  ], { from: '2026-11-26', to: '2026-11-26', today: '2026-11-27', period: 'daily' });
  const fb = panels(card)[0];
  assert.strictEqual(fb.header.title.content, "<text_tag color='blue'>Facebook</text_tag>\n<font color='grey'>Account 10.3K views on 25/11 · 1 new post, 18 views</font>");
  const bar = fb.elements.find((e: any) => e.tag === 'chart' && e.chart_spec.type === 'bar');
  assert.deepStrictEqual(bar.chart_spec.data.values, [{ d: '24/11', v: 8868 }, { d: '25/11', v: 10308 }]);
  // The post, a rule, the tiles and their day, a rule, the chart.
  assert.deepStrictEqual(fb.elements.map((e: any) => e.tag), ['markdown', 'hr', 'column_set', 'markdown', 'hr', 'chart']);
  assert.deepStrictEqual(fb.elements[2].columns.map((c: any) => c.elements[0].content),
    ["**10.3K**\n<font color='grey'>Account views</font>", "**5,306**\n<font color='grey'>People reached</font>"]);
  assert.ok(JSON.stringify(card).includes('账号 25/11 观看 10.3K'));
});

test('YouTube daily views from lifetime totals, skipping missed days', () => {
  assert.deepStrictEqual(daysFromTotals([
    { date: '2026-11-20', total: 100 }, { date: '2026-11-21', total: 130 }, { date: '2026-11-23', total: 200 }, { date: '2026-11-24', total: 210 },
  ]), [{ date: '2026-11-20', views: 30, viewers: null }, { date: '2026-11-23', views: 10, viewers: null }]);
});

const red = (over: Partial<Redeems> = {}): Redeems => ({
  codes: ['HUSHTT'], days: [{ date: '2026-11-28', count: 4 }, { date: '2026-11-30', count: 4 }], total: 12, lastRead: '2026-12-01', ...over,
});

test('redeems: a day, a week, and a series with no gaps', () => {
  assert.strictEqual(redeemsIn(red(), '2026-11-30', '2026-11-30'), 4);
  assert.strictEqual(redeemsIn(red(), '2026-11-29', '2026-11-29'), 0);
  assert.strictEqual(redeemsIn(red(), '2026-11-24', '2026-11-30'), 8);
  assert.deepStrictEqual(redeemSeries(red(), '2026-11-30', 3), [
    { date: '2026-11-28', count: 4 }, { date: '2026-11-29', count: 0 }, { date: '2026-11-30', count: 4 }]);
});

test('card: code redeems column, tiles and chart in the channel panel, stale note', () => {
  const rows = (lastRead: string): PlatformRow[] => [
    { platform: 'tiktok', handle: 'h', followers: 200, followersBefore: 190, lastCollected: '2026-12-01', postsSupported: true, posts: [], redeems: red({ lastRead }) },
    { platform: 'x', handle: 'x', followers: 40, followersBefore: 40, lastCollected: '2026-12-01', postsSupported: true, posts: [], redeems: red({ codes: ['HUSHX'], days: [], total: 0, lastRead }) },
    { platform: 'linkedin', handle: 't', followers: 90, followersBefore: 90, lastCollected: '2026-12-01', postsSupported: true, posts: [] },
  ];
  const opts = { from: '2026-11-30', to: '2026-11-30', today: '2026-12-01', period: 'daily' as const };
  const card: any = buildCard(rows('2026-12-01'), opts);
  const table = allEls(card).find((e: any) => e.tag === 'table');
  assert.ok(table.columns.some((c: any) => c.name === 'redeems' && c.display_name === 'Code redeems'));
  assert.deepStrictEqual(table.rows.map((r: any) => r.redeems), ['4', '0', '–', '**4**']);
  const p = panels(card);
  assert.strictEqual(p.length, 1);                               // TikTok; X has never been redeemed: no panel
  const text = JSON.stringify(p[0]);
  assert.ok(text.includes('**4**') && text.includes('Code redeems') && text.includes('**12**') && text.includes('HUSHTT'));
  assert.ok(text.includes('🎟 Code redeems per day · last 7 days'));
  assert.ok(!JSON.stringify(card).includes('last read'));
  assert.ok(JSON.stringify(buildCard(rows('2026-11-29'), opts)).includes('Code redeems last read 29/11'));
  // No codes set: no column.
  const plain: any = buildCard(rows('2026-12-01').map(r => ({ ...r, redeems: undefined })), opts);
  assert.ok(!allEls(plain).find((e: any) => e.tag === 'table').columns.some((c: any) => c.name === 'redeems'));
});

test('Buffer series: views and reach per UTC day, new followers from the total, uncounted days left out', () => {
  const days = daysFromSeries({
    followers: [{ date: '2026-12-01T00:00:00.000Z', value: 6080 }, { date: '2026-12-02T00:00:00.000Z', value: 6074 }, { date: '2026-12-03T00:00:00.000Z', value: 6077 }],
    reach: [{ date: '2026-12-02T00:00:00.000Z', value: 131 }, { date: '2026-12-03T00:00:00.000Z', value: null }],
    views: [{ date: '2026-12-02T00:00:00.000Z', value: 287 }, { date: '2026-12-03T00:00:00.000Z', value: null }],
  });
  assert.deepStrictEqual(days, [
    { date: '2026-12-02', views: 287, viewers: 131, newFollowers: -6 },
    { date: '2026-12-03', views: null, viewers: null, newFollowers: 3 },
  ]);
  // A missing day: no new followers across the gap.
  assert.deepStrictEqual(daysFromSeries({ followers: [{ date: '2026-12-01T00:00:00Z', value: 1 }, { date: '2026-12-03T00:00:00Z', value: 5 }] }), []);
});

test('Buffer post: metrics by type, title from the metadata, kind of post', () => {
  const p = postFromNode('youtube', {
    id: 'b1', text: 'desc', sentAt: '2026-12-01T15:18:56.975Z', externalLink: 'https://youtube.com/shorts/x',
    metadata: { __typename: 'YoutubePostMetadata', type: 'short', title: 'One more pump #Shorts' },
    metrics: [{ type: 'views', value: 52 }, { type: 'reactions', value: 4 }, { type: 'comments', value: 0 }, { type: 'averageTimeWatched', value: 3.34 }],
  });
  assert.strictEqual(p.title, 'One more pump #Shorts');
  assert.strictEqual(p.mediaType, 'short');
  assert.deepStrictEqual([p.views, p.likes, p.comments, p.shares, p.reach, p.avgWatchSec], [52, 4, 0, null, null, 3.34]);
  assert.strictEqual(p.publishedAt.toISOString(), '2026-12-01T15:18:56.975Z');
  assert.strictEqual(mediaTypeOf('instagram', 'reel'), 'reel');
  assert.strictEqual(mediaTypeOf('tiktok', 'post'), 'video');
  assert.strictEqual(mediaTypeOf('youtube', 'post'), 'video');
  assert.strictEqual(mediaTypeOf('instagram', 'carousel'), 'carousel');
});

test('Buffer refresh: the cookies read from Set-Cookie headers', () => {
  const set = [
    'AWSALB=x; Expires=Thu, 10 Dec 2026 08:05:16 GMT; Path=/',
    'buffer_access_token=abc%2Bdef; Domain=.buffer.com; Path=/; HttpOnly; Secure; SameSite=Lax',
    'buffer_refresh_token=rt-v1%2Fx.y; Max-Age=31536000; Domain=callbacks.buffer.com; Path=/auth/oidc',
  ];
  assert.strictEqual(cookieValue(set, 'buffer_access_token'), 'abc%2Bdef');            // as sent, not decoded
  assert.strictEqual(cookieValue(set, 'buffer_refresh_token'), 'rt-v1%2Fx.y');
  assert.strictEqual(cookieValue(set, 'missing'), null);
  assert.strictEqual(cookieValue(['buffer_access_token=; Max-Age=0'], 'buffer_access_token'), null);
});

test('Buffer sign-in failing: a red line under the overview, in both languages; none when it works', () => {
  const rows: PlatformRow[] = [{ platform: 'tiktok', handle: 'h', followers: 100, followersBefore: 90, lastCollected: '2026-12-03', postsSupported: true, posts: [] }];
  const opts = { from: '2026-12-03', to: '2026-12-03', today: '2026-12-04', period: 'daily' as const };
  const card = JSON.stringify(buildCard(rows, { ...opts, sourceIssue: { since: '03/12 21:10', lastOk: '03/12 18:10' } }));
  assert.ok(card.includes('Buffer could not be read since 03/12 21:10') && card.includes('read 03/12 18:10'));
  assert.ok(card.includes('自 03/12 21:10（GMT+7）起无法读取 Buffer'));
  assert.ok(!JSON.stringify(buildCard(rows, opts)).includes('could not be read'));
});

test('alerts: GMT+7 time, how to fix on failure, a green card when it works again', () => {
  assert.strictEqual(vnTime(new Date('2026-12-03T14:10:01Z')), '03/12 21:10');
  const down = JSON.stringify(alertCard('down', { since: new Date('2026-12-03T14:10:01Z'), error: 'Buffer refresh refused: refresh_failed', lastOkAt: new Date('2026-12-03T11:10:01Z') }));
  assert.ok(down.includes('"red"') && down.includes('03/12 21:10') && down.includes('03/12 18:10') && down.includes('BUFFER_REFRESH_TOKEN'));
  assert.ok(JSON.stringify(alertCard('up', { since: new Date() })).includes('"green"'));
});

console.log(`\n${passed} passed`);
