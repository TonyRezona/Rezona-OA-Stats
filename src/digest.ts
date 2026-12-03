// Daily digest for a daily hub (the Hush hub's contract: Hush-Daily-Centralized docs/DIGEST.md).
//
// The daily card's numbers, POSTed to DIGEST_URL so the hub can merge the
// official accounts with other bots into one Lark card.
// This bot fills the card's "Official accounts" section. The contract is
// docs/DIGEST.md in the hub's repo.
//
// Off unless DIGEST_URL is set. Never throws: the hub being down never stops
// or delays the daily card.
//
// The digest also carries this bot's own daily card. When the hub posts it in
// the merged card's thread it answers cardAccepted: true and the bot skips its
// own post; otherwise the bot posts it itself, as before.

import { PlatformRow, engagementOf, redeemsIn } from './report';
import { PLATFORM_LABEL, PLATFORMS } from './types';

const DAY = 86_400_000;

// A field left out was not measured (the hub's card shows "—"); 0 or [] was
// measured and is zero.
export interface Digest {
  version: 1;
  source: 'oa';
  date: string;
  window: { start: string; end: string };
  generatedAt: string;
  feeds?: Array<{ label: string; status: 'failed'; note: string }>;
  data: {
    followers: Array<{ label: string; total: number; delta?: number }>;
    posts: Array<{ platform: string; title?: string; url?: string; views?: number; engagementPct?: number }>;
    /** Redemptions of each channel's invite codes on the day (left out when no codes are set). */
    codes?: Array<{ label: string; count: number }>;
  };
  cards?: object[];
}

export interface DigestResult {
  sent: boolean;          // the hub stored it
  cardAccepted: boolean;  // the hub will post `cards`: don't post them to Lark again
}

/**
 * `day` is the day reported (YYYY-MM-DD, GMT+7): its posts, and followers on
 * the latest snapshot vs the one before that day. `today` is the report date.
 */
export function buildDigest(rows: PlatformRow[], opts: { day: string; today: string; now?: Date }): Digest {
  const start = new Date(`${opts.day}T00:00:00+07:00`);
  const ordered = [...rows].sort((a, b) => PLATFORMS.indexOf(a.platform) - PLATFORMS.indexOf(b.platform));

  // Only the platforms with a problem: a ✅ for each of eight platforms would crowd the card's Sources line.
  const stale = ordered.filter(r => r.lastCollected < opts.today);

  // A platform not collected today shows its last known total with no change: the change on its
  // last snapshot is an older day's (or several days'), and would read as today's.
  const followers = ordered
    .filter(r => r.followers !== null)
    .map(r => ({
      label: PLATFORM_LABEL[r.platform],
      total: r.followers!,
      ...(r.followersBefore !== null && r.lastCollected >= opts.today ? { delta: r.followers! - r.followersBefore } : {}),
    }));

  // Most viewed first, as in the bot's own card.
  const posts = ordered
    .flatMap(r => r.posts.map(p => ({ r, p })))
    .sort((a, b) => (b.p.views ?? -1) - (a.p.views ?? -1) || engagementOf(b.p) - engagementOf(a.p))
    .map(({ r, p }) => ({
      platform: PLATFORM_LABEL[r.platform],
      ...(p.title ? { title: p.title.replace(/\s+/g, ' ').trim().slice(0, 120) } : {}),
      ...(p.url ? { url: p.url } : {}),
      ...(p.views !== null ? { views: p.views } : {}),
      ...(p.views ? { engagementPct: Math.round((engagementOf(p) / p.views) * 1000) / 10 } : {}),
    }));

  // Channel codes: only the channels with codes set (OA_INVITE_CODES), 0 included.
  const codes = ordered.filter(r => r.redeems).map(r => ({ label: PLATFORM_LABEL[r.platform], count: redeemsIn(r.redeems!, opts.day, opts.day) }));

  return {
    version: 1,
    source: 'oa',
    date: opts.today,
    window: { start: start.toISOString(), end: new Date(start.getTime() + DAY).toISOString() },
    generatedAt: (opts.now ?? new Date()).toISOString(),
    ...(stale.length ? { feeds: stale.map(r => ({ label: PLATFORM_LABEL[r.platform], status: 'failed' as const, note: 'not collected today' })) } : {}),
    data: { followers, posts, ...(codes.length ? { codes } : {}) },
  };
}

export async function publishDigest(digest: Digest, attempts = 3, retryMs = 5000): Promise<DigestResult> {
  const none: DigestResult = { sent: false, cardAccepted: false };
  const url = (process.env.DIGEST_URL || '').trim();
  if (!url) return none;
  const body = JSON.stringify(digest);
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${(process.env.DIGEST_TOKEN || '').trim()}` },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const reply: any = await res.json().catch(() => ({}));
        const cardAccepted = reply?.cardAccepted === true;
        if (reply?.warnings?.length) console.warn(`[digest] hub warnings: ${reply.warnings.join('; ')}`);
        console.log(`[digest] sent${cardAccepted ? '; the hub posts the card in its thread' : ''}`);
        return { sent: true, cardAccepted };
      }
      const text = (await res.text().catch(() => '')).slice(0, 300);
      if (res.status < 500) {   // retrying won't fix a refusal
        console.error(`[digest] refused (${res.status}): ${text}`);
        return none;
      }
      throw new Error(`HTTP ${res.status} ${text}`);
    } catch (err: any) {
      console.warn(`[digest] attempt ${i}/${attempts} failed: ${err?.message || err}`);
      if (i < attempts) await new Promise(r => setTimeout(r, retryMs * i));
    }
  }
  return none;
}
