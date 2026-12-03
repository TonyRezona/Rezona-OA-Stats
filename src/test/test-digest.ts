// The Rezona daily hub digest: building it (pure) and sending it (a fake hub on localhost).
//   npm test

import assert from 'assert';
import { createServer } from 'http';
import { buildDigest, publishDigest } from '../digest';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) { await fn(); passed++; console.log(`  ✓ ${name}`); }

async function main() {
  const CARD = { schema: '2.0', header: { title: { tag: 'plain_text', content: 'Rezona Official Accounts · Daily' } }, body: { elements: [] } };

  await test('daily: platform oa, report date today, window = the day reported (GMT+7), the card as is', () => {
    const d = buildDigest(CARD, { period: 'daily', from: '2026-11-24', today: '2026-11-25', now: new Date('2026-11-25T02:00:00Z') });
    assert.deepStrictEqual(d, {
      version: 1, platform: 'oa', period: 'daily', date: '2026-11-25',
      window: { start: '2026-11-23T17:00:00.000Z', end: '2026-11-24T17:00:00.000Z' },
      generatedAt: '2026-11-25T02:00:00.000Z', card: CARD,
    });
  });

  await test('weekly: the 7 days up to the report date\'s midnight', () => {
    const d = buildDigest(CARD, { period: 'weekly', from: '2026-11-23', today: '2026-11-30' });
    assert.strictEqual(d.period, 'weekly');
    assert.strictEqual(d.date, '2026-11-30');
    assert.deepStrictEqual(d.window, { start: '2026-11-22T17:00:00.000Z', end: '2026-11-29T17:00:00.000Z' });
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
  const digest = buildDigest(CARD, { period: 'daily', from: '2026-11-24', today: '2026-11-25' });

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
      assert.strictEqual(seen[0].body.platform, 'oa');
      assert.deepStrictEqual(seen[0].body.card, CARD);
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
