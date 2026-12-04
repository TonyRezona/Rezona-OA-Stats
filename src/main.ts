// Entry point.
//   node dist/main.js          daemon: daily snapshot + weekly Lark report (cron, GMT+7)
//   npm run collect            snapshot every configured platform now
//   npm run report             send the weekly report now
//   npm run dry-run            read the APIs and print, write nothing, send nothing
//   npm run digest             print the digest the daily card sends the daily hub (sends nothing)

import cron from 'node-cron';
import { pool, TZ, localDate } from './db';
import { COLLECTORS } from './collectors';
import { saveResult } from './store';
import { buildCard, loadRows, summarize, fmtEr, compact } from './report';
import { sendCard } from './lark';
import { buildDigest, publishDigest } from './digest';
import { env } from './http';
import { PLATFORM_LABEL } from './types';
import { resetBuffer } from './collectors/buffer';
import { refreshWithRetry, sessionConfigured } from './buffer-session';
import { readHealth, vnTime } from './health';

const DAY = 86_400_000;

async function collectAll(save: boolean): Promise<void> {
  const windowDays = Number(env('OA_POST_WINDOW_DAYS') || 30);
  const since = new Date(Date.now() - windowDays * DAY);
  const today = localDate();
  const enabled = COLLECTORS.filter(c => c.enabled());
  if (!enabled.length) console.log('[collect] Buffer sign-in not set (BUFFER_TOKEN or BUFFER_COOKIE): nothing to read');
  resetBuffer();

  for (const c of enabled) {
    const label = PLATFORM_LABEL[c.platform];
    try {
      const r = await c.collect(since);
      if (!r) continue;                     // no channel of this platform in Buffer
      if (save) await saveResult(c.platform, today, r);
      const s = summarize({ posts: r.posts.filter(p => p.publishedAt.getTime() >= Date.now() - 7 * DAY), followers: r.account.followers });
      console.log(`[collect] ${label} ${r.account.handle}: followers ${compact(r.account.followers)}, `
        + (r.postsSupported
          ? `${r.posts.length} posts in ${windowDays}d (7d: ${s.posts} posts, ${compact(s.views)} views, ${compact(s.engagement)} eng, ER ${fmtEr(s)})`
          : 'no per-post data'));
      if (!save) {
        for (const p of r.posts.slice(0, 5)) {
          console.log(`    ${p.publishedAt.toISOString().slice(0, 10)} ${compact(p.views)} views ${compact(p.likes)} likes  ${(p.title || '').slice(0, 50)}`);
        }
      }
    } catch (err: any) {
      console.error(`[collect] ${label} failed: ${err?.message || err}`);
    }
  }
}

/** The card's warning line while the Buffer sign-in fails (none when it works or the health is unknown). */
async function sourceIssue(): Promise<{ since: string; lastOk: string | null } | undefined> {
  const h = await readHealth().catch(() => null);
  if (!h?.failingSince) return undefined;
  return { since: vnTime(h.failingSince), lastOk: h.lastOkAt ? vnTime(h.lastOkAt) : null };
}

async function sendReport(opts: { to?: string; print?: boolean } = {}): Promise<void> {
  const now = new Date();
  const today = localDate(now);
  const weekAgo = localDate(new Date(now.getTime() - 7 * DAY));
  const yesterday = localDate(new Date(now.getTime() - DAY));
  // The 7 whole days before today (GMT+7), as the card's dates say: weekAgo 00:00 → today 00:00.
  const start = new Date(`${weekAgo}T00:00:00+07:00`);
  const end = new Date(`${today}T00:00:00+07:00`);
  const rows = await loadRows(today, weekAgo, start, end);
  if (!rows.length) { console.warn('[report] no snapshots yet: run a collect first'); return; }
  const card = buildCard(rows, { from: weekAgo, to: yesterday, today, sourceIssue: await sourceIssue() });
  // The weekly card goes in the thread of the hub's weekly merged card when the hub takes it.
  if (!opts.to && !opts.print) {
    const res = await publishDigest(buildDigest(card, { period: 'weekly', from: weekAgo, today }));
    if (res.cardAccepted) { console.log('[weekly] card handed to the daily hub; not posting it here'); return; }
  }
  await deliver(card, 'weekly', rows.length, opts);
}

/** Yesterday (GMT+7): followers now vs yesterday, and the posts published yesterday. */
// `day` (YYYY-MM-DD, default yesterday) is the day reported: its posts. Followers are
// always the latest snapshot vs the last one up to yesterday.
async function sendDaily(opts: { to?: string; print?: boolean; day?: string } = {}): Promise<void> {
  const today = localDate();
  const day = opts.day || localDate(new Date(Date.now() - DAY));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`--day "${day}": expected YYYY-MM-DD`);
  const start = new Date(`${day}T00:00:00+07:00`);
  const end = new Date(start.getTime() + DAY);
  // Followers: the latest snapshot vs the last one up to yesterday, so the change is one day's. (It used to be
  // the day before `day`, which made the scheduled card's "vs yesterday" a two-day change.)
  const before = localDate(new Date(Date.now() - DAY));
  const rows = await loadRows(today, before, start, end);
  if (!rows.length) { console.warn('[daily] no snapshots yet: run a collect first'); return; }
  const card = buildCard(rows, { from: day, to: day, today, period: 'daily', sourceIssue: await sourceIssue() });
  // The daily hub (DIGEST_URL) gets yesterday's numbers, with the card: when it takes the card (to post it in
  // its own card's thread) it is not posted here. Hub off, down or refusing → posted here, as before.
  // Not for another --day, a --to test or --print.
  const yesterday = localDate(new Date(Date.now() - DAY));
  if (day === yesterday && !opts.to && !opts.print) {
    const res = await publishDigest(buildDigest(card, { period: 'daily', from: day, today }));
    if (res.cardAccepted) { console.log('[daily] card handed to the daily hub; not posting it here'); return; }
  }
  await deliver(card, 'daily', rows.length, opts);
}

/** The digest yesterday's daily card would send the hub, printed: nothing is sent. */
async function printDigest(): Promise<void> {
  const today = localDate();
  const day = localDate(new Date(Date.now() - DAY));
  const start = new Date(`${day}T00:00:00+07:00`);
  const rows = await loadRows(today, day, start, new Date(start.getTime() + DAY));
  const card = buildCard(rows, { from: day, to: day, today, period: 'daily', sourceIssue: await sourceIssue() });
  console.log(JSON.stringify(buildDigest(card, { period: 'daily', from: day, today }), null, 2));
  console.log(process.env.DIGEST_URL ? `(sent with the daily card to ${process.env.DIGEST_URL})` : '(DIGEST_URL is not set: the daily card sends no digest)');
}

async function deliver(card: object, name: string, platforms: number, opts: { to?: string; print?: boolean; day?: string }) {
  if (opts.print) { console.log(JSON.stringify(card, null, 1)); return; }
  const ok = await sendCard(card, opts.to);
  console.log(ok ? `[${name}] sent (${platforms} platforms${opts.to ? `, to ${opts.to}` : ''})` : `[${name}] not sent`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--dry-run')) { await collectAll(false); return; }
  if (args.includes('--collect')) { await collectAll(true); return; }
  // --to <oc_chat | email | ou_open_id>: send to that one place (a test); --print: print the card JSON.
  const toArg = args.includes('--to') ? args[args.indexOf('--to') + 1] : undefined;
  const out = { to: toArg, print: args.includes('--print'), day: args.includes('--day') ? args[args.indexOf('--day') + 1] : undefined };
  if (args.includes('--report')) { await sendReport(out); return; }
  if (args.includes('--daily')) { await sendDaily(out); return; }
  if (args.includes('--digest')) { await printDigest(); return; }

  const collectCron = env('OA_COLLECT_CRON') || '30 8 * * *';   // daily 08:30
  const reportCron = env('OA_REPORT_CRON') || '0 10 * * 1';     // Monday 10:00
  const dailyCron = env('OA_DAILY_CRON') || '30 9 * * *';       // daily 09:30
  // "off" turns a schedule off (e.g. OA_REPORT_CRON=off: no weekly card).
  for (const [name, c] of [['OA_COLLECT_CRON', collectCron], ['OA_REPORT_CRON', reportCron], ['OA_DAILY_CRON', dailyCron]]) {
    if (c === 'off') continue;
    if (!cron.validate(c)) throw new Error(`Invalid ${name} "${c}"`);
  }
  let busy = false;
  const guarded = (fn: () => Promise<void>) => async () => {
    if (busy) { console.warn('[oa] previous run still going, skipped'); return; }
    busy = true;
    try { await fn(); } catch (err) { console.error('[oa] run failed:', err); } finally { busy = false; }
  };
  cron.schedule(collectCron, guarded(() => collectAll(true)), { timezone: TZ });
  // Keep the Buffer sign-in in use, so it never sits idle long enough to end.
  const keepAlive = env('OA_BUFFER_REFRESH_CRON') || '10 */3 * * *';
  if (sessionConfigured() && keepAlive !== 'off') {
    if (!cron.validate(keepAlive)) throw new Error(`Invalid OA_BUFFER_REFRESH_CRON "${keepAlive}"`);
    cron.schedule(keepAlive, async () => {
      try { const r = await refreshWithRetry(); console.log(`[buffer] session refreshed (token for ${r.expiresIn}s)`); }
      catch (err: any) { console.error(`[buffer] ${err?.message || err}`); }
    }, { timezone: TZ });
  }
  if (reportCron !== 'off') cron.schedule(reportCron, guarded(() => sendReport()), { timezone: TZ });
  if (dailyCron !== 'off') cron.schedule(dailyCron, guarded(() => sendDaily()), { timezone: TZ });
  console.log(`[oa] collect "${collectCron}", daily "${dailyCron}", weekly "${reportCron}" (${TZ}); first collect now`);
  await guarded(() => collectAll(true))();
}

const daemon = !process.argv.slice(2).some(a => a.startsWith('--'));
main()
  .catch(err => { console.error('[oa] fatal:', err); process.exitCode = 1; })
  .finally(() => { if (!daemon) pool.end(); });
