// Whether the Buffer sign-in works, and an alert the moment it stops (and when it works again), so a
// broken sign-in is fixed the evening it breaks, not found on the next morning's card.
//   OA_ALERT_CHAT  where the alerts go: an oc_ chat id, an email or an ou_ open id (blank = no alert)

import { pool } from './db';
import { env } from './http';
import { sendCard } from './lark';

export interface SourceHealth { lastOkAt: Date | null; failingSince: Date | null; lastError: string | null }

const SOURCE = 'buffer';

export async function readHealth(): Promise<SourceHealth> {
  const r = await pool.query('SELECT last_ok_at, failing_since, last_error FROM oa_source_health WHERE source = $1', [SOURCE]);
  const row = r.rows[0];
  return { lastOkAt: row?.last_ok_at ?? null, failingSince: row?.failing_since ?? null, lastError: row?.last_error ?? null };
}

/** "04/12 21:10" in GMT+7. */
export function vnTime(d: Date): string {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(d).reduce((o, x) => ({ ...o, [x.type]: x.value }), {} as Record<string, string>);
  return `${p.day}/${p.month} ${p.hour}:${p.minute}`;
}

export function alertCard(kind: 'down' | 'up', h: { since: Date; error?: string; lastOkAt?: Date | null }): object {
  const down = kind === 'down';
  const text = down
    ? `**Buffer sign-in failed** at ${vnTime(h.since)} (GMT+7): ${h.error ?? 'unknown error'}.\n`
      + `Last good read: ${h.lastOkAt ? vnTime(h.lastOkAt) : 'never'}. Until it is fixed the OA card shows the last known numbers with ⚠️.\n`
      + `Fix: sign in to Buffer in a private window, copy the cookie buffer_refresh_token (DevTools → Application → Cookies → https://callbacks.buffer.com), close the window without signing out, and set BUFFER_REFRESH_TOKEN in ~/Rezona-OA-Stats/.env on the VM.`
    : `**Buffer sign-in works again** (${vnTime(h.since)} GMT+7). The next collect reads fresh numbers.`;
  return {
    schema: '2.0',
    header: { template: down ? 'red' : 'green', title: { tag: 'plain_text', content: down ? '⚠️ Rezona OA: Buffer sign-in failed' : '✅ Rezona OA: Buffer sign-in OK' } },
    body: { elements: [{ tag: 'markdown', content: text }] },
  };
}

async function alert(card: object): Promise<boolean> {
  const to = env('OA_ALERT_CHAT');
  if (!to) return false;
  return sendCard(card, to);
}

/** A read or refresh worked: clears the failure, and says so if one was alerted. */
export async function recordOk(now = new Date()): Promise<void> {
  const before = await pool.query('SELECT failing_since, alerted_at FROM oa_source_health WHERE source = $1', [SOURCE]);
  await pool.query(
    `INSERT INTO oa_source_health (source, last_ok_at) VALUES ($1, $2)
     ON CONFLICT (source) DO UPDATE SET last_ok_at = $2, failing_since = NULL, last_error = NULL, alerted_at = NULL`,
    [SOURCE, now],
  );
  if (before.rows[0]?.failing_since && before.rows[0]?.alerted_at) await alert(alertCard('up', { since: now })).catch(() => false);
}

/** The sign-in failed (after retries): keeps the first failure's time, alerts once per failure. */
export async function recordFailure(error: string, now = new Date()): Promise<void> {
  const r = await pool.query(
    `INSERT INTO oa_source_health (source, failing_since, last_error) VALUES ($1, $2, $3)
     ON CONFLICT (source) DO UPDATE SET failing_since = COALESCE(oa_source_health.failing_since, $2), last_error = $3
     RETURNING failing_since, alerted_at, last_ok_at`,
    [SOURCE, now, error.slice(0, 300)],
  );
  const row = r.rows[0];
  if (row.alerted_at) return;
  if (await alert(alertCard('down', { since: row.failing_since, error, lastOkAt: row.last_ok_at })).catch(() => false)) {
    await pool.query('UPDATE oa_source_health SET alerted_at = now() WHERE source = $1', [SOURCE]);
    console.warn(`[buffer] alert sent to ${env('OA_ALERT_CHAT')}`);
  }
}
