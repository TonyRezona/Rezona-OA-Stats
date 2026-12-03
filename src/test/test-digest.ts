// The Hush daily hub digest: building it (pure) and sending it (a fake hub on localhost).
//   npm test

import assert from 'assert';
import { createServer } from 'http';
import { buildDigest, publishDigest } from '../digest';
import { PlatformRow } from '../report';
import { PostStats } from '../types';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) { await fn(); passed++; console.log(`  ✓ ${name}`); }

function post(over: Partial<PostStats> = {}): PostStats {
  return {
    postId: 'p1', url: 'https://example.com/p1', title: 'A post', publishedAt: new Date('2026-11-24T10:00:00+07:00'),
    views: 1000, likes: 30, comments: 8, shares: 2, saves: 2, ...over,
  };
}
function row(over: Partial<PlatformRow>): PlatformRow {
  return { platform: 'tiktok', handle: 'h', followers: 100, followersBefore: 90, lastCollected: '2026-11-25', postsSupported: true, posts: [], ...over };
}

const DAY = { day: '2026-11-24', today: '2026-11-25', now: new Date('2026-11-25T02:00:00Z') };

async function main() {
  await test('envelope: source oa, report date today, window = the day reported (GMT+7)', () => {
    const d = buildDigest([row({})], DAY);
    assert.strictEqual(d.version, 1);
    assert.strictEqual(d.source, 'oa');
    assert.strictEqual(d.date, '2026-11-25');
    assert.deepStrictEqual(d.window, { start: '2026-11-23T17:00:00.000Z', end: '2026-11-24T17:00:00.000Z' });
    assert.strictEqual(d.generatedAt, '2026-11-25T02:00:00.000Z');
  });

  await test('followers in report order, delta only when the day before is known', () => {
    const d = buildDigest([
      row({ platform: 'x', followers: 85, followersBefore: 84 }),
      row({ platform: 'tiktok', followers: 120, followersBefore: 125 }),
      row({ platform: 'threads', followers: 22, followersBefore: null }),
      row({ platform: 'linkedin', followers: null, followersBefore: null, postsSupported: false }),
    ], DAY);
    assert.deepStrictEqual(d.data.followers, [
      { label: 'TikTok', total: 120, delta: -5 },
      { label: 'Threads', total: 22 },
      { label: 'X', total: 85, delta: 1 },
    ]);
  });

  await test('channel codes: the redemptions on the day of each channel with codes set, 0 included', () => {
    const r = { codes: ['HUSHTT'], days: [{ date: '2026-11-24', count: 3 }, { date: '2026-11-23', count: 9 }], total: 12, lastRead: '2026-11-25' };
    const d = buildDigest([
      row({ platform: 'instagram', redeems: { ...r, codes: ['HUSHIG'], days: [] } }),
      row({ platform: 'tiktok', redeems: r }),
      row({ platform: 'facebook' }),
    ], DAY);
    assert.deepStrictEqual(d.data.codes, [{ label: 'TikTok', count: 3 }, { label: 'Instagram', count: 0 }]);
    assert.ok(!('codes' in buildDigest([row({})], DAY).data));
  });

  await test('posts: most viewed first, engagement as a percent of views, nothing invented', () => {
    const d = buildDigest([
      row({ platform: 'tiktok', posts: [post({ postId: 'a', title: 'Pick  a\ndoor', views: 2100, likes: 80, comments: 8, shares: 0, saves: 0 })] }),
      row({ platform: 'facebook', posts: [post({ postId: 'b', title: null, url: null, views: null, likes: 5 })] }),
      row({ platform: 'youtube', posts: [post({ postId: 'c', views: 0, likes: 0, comments: 0, shares: 0, saves: 0 })] }),
    ], DAY);
    assert.deepStrictEqual(d.data.posts, [
      { platform: 'TikTok', title: 'Pick a door', url: 'https://example.com/p1', views: 2100, engagementPct: 4.2 },
      { platform: 'YouTube', title: 'A post', url: 'https://example.com/p1', views: 0 },
      { platform: 'Facebook' },
    ]);
  });

  await test('no posts that day: an empty list (measured, zero), not left out', () => {
    assert.deepStrictEqual(buildDigest([row({})], DAY).data.posts, []);
  });

  await test('feeds: only the platforms not collected today', () => {
    assert.strictEqual(buildDigest([row({})], DAY).feeds, undefined);
    const d = buildDigest([row({}), row({ platform: 'instagram', lastCollected: '2026-11-23' })], DAY);
    assert.deepStrictEqual(d.feeds, [{ label: 'Instagram', status: 'failed', note: 'not collected today' }]);
  });

  await test('a platform not collected today: last known total, no change (it would be an older day\'s)', () => {
    const d = buildDigest([
      row({ platform: 'tiktok', followers: 230, followersBefore: 193, lastCollected: '2026-11-25' }),
      row({ platform: 'instagram', followers: 330, followersBefore: 287, lastCollected: '2026-11-24' }),
    ], DAY);
    assert.deepStrictEqual(d.data.followers, [
      { label: 'TikTok', total: 230, delta: 37 },
      { label: 'Instagram', total: 330 },
    ]);
    assert.deepStrictEqual(d.feeds, [{ label: 'Instagram', status: 'failed', note: 'not collected today' }]);
  });

  // ── sending ──
  const replies: Array<{ status: number; body: object }> = [];
  const seen: Array<{ auth?: string; body: any }> = [];
  const hub = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      seen.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
      const r = replies.shift() ?? { status: 202, body: { ok: true, cardAccepted: false } };
      res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>(r => hub.listen(0, '127.0.0.1', r));
  const port = (hub.address() as any).port;
  const digest = { ...buildDigest([row({})], DAY), cards: [{ header: {}, elements: [] }] };

  try {
    await test('off while DIGEST_URL is empty', async () => {
      delete process.env.DIGEST_URL;
      assert.deepStrictEqual(await publishDigest(digest, 1, 0), { sent: false, cardAccepted: false });
      assert.strictEqual(seen.length, 0);
    });

    process.env.DIGEST_URL = `http://127.0.0.1:${port}/v1/digests`;
    process.env.DIGEST_TOKEN = 'tok';

    await test('sent with the token and the card; cardAccepted passed on', async () => {
      replies.push({ status: 202, body: { ok: true, cardAccepted: true, warnings: [] } });
      assert.deepStrictEqual(await publishDigest(digest, 1, 0), { sent: true, cardAccepted: true });
      assert.strictEqual(seen[0].auth, 'Bearer tok');
      assert.strictEqual(seen[0].body.source, 'oa');
      assert.strictEqual(seen[0].body.cards.length, 1);
    });

    await test('a refusal is not retried, and the bot posts its own card', async () => {
      seen.length = 0;
      replies.push({ status: 400, body: { ok: false, errors: ['x'] } });
      assert.deepStrictEqual(await publishDigest(digest, 3, 0), { sent: false, cardAccepted: false });
      assert.strictEqual(seen.length, 1);
    });

    await test('a hub error is retried, then given up on', async () => {
      seen.length = 0;
      replies.push({ status: 503, body: {} }, { status: 503, body: {} }, { status: 503, body: {} });
      assert.deepStrictEqual(await publishDigest(digest, 3, 0), { sent: false, cardAccepted: false });
      assert.strictEqual(seen.length, 3);
    });

    await test('an unreachable hub never throws', async () => {
      process.env.DIGEST_URL = 'http://127.0.0.1:1/v1/digests';
      assert.deepStrictEqual(await publishDigest(digest, 2, 0), { sent: false, cardAccepted: false });
    });
  } finally {
    hub.close();
  }

  console.log(`\n${passed} passed`);
}

main().catch(err => { console.error(err); process.exitCode = 1; });
