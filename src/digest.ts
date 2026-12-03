// The bot's card handed to the Rezona daily hub (Rezona-Daily-Centralized), which replies with it in the
// thread of its merged "Rezona Community" card. The hub takes this bot as a card-only source ("oa"): the
// digest carries the card and no numbers (contract: the hub's docs/DIGEST.md, "Card-only sources").
//
// Off unless DIGEST_URL is set. Never throws: the hub being down never stops or delays the card. When the
// hub takes the card it answers cardAccepted: true and the bot skips its own post; otherwise the bot posts
// it itself, as before.

const DAY = 86_400_000;

export interface Digest {
  version: 1;
  platform: 'oa';
  period: 'daily' | 'weekly';
  /** Report date (GMT+7). Weekly: the day the weekly card goes out. */
  date: string;
  window: { start: string; end: string };
  generatedAt: string;
  card: object;
}

export interface DigestResult {
  sent: boolean;          // the hub stored it
  cardAccepted: boolean;  // the hub will post the card: don't post it to Lark again
}

/**
 * Daily: `from` = the day reported, its 24 h (GMT+7); `today` = the report date.
 * Weekly: `from` = the first of the 7 days, `today` = the report date (the window ends at its midnight).
 */
export function buildDigest(card: object, opts: { period: 'daily' | 'weekly'; from: string; today: string; now?: Date }): Digest {
  const start = new Date(`${opts.from}T00:00:00+07:00`);
  const end = opts.period === 'daily' ? new Date(start.getTime() + DAY) : new Date(`${opts.today}T00:00:00+07:00`);
  return {
    version: 1,
    platform: 'oa',
    period: opts.period,
    date: opts.today,
    window: { start: start.toISOString(), end: end.toISOString() },
    generatedAt: (opts.now ?? new Date()).toISOString(),
    card,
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
