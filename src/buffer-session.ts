// A Buffer web sign-in kept alive by the bot, the way Buffer's own web app keeps it alive.
//
// The web app's access token (cookie buffer_access_token) lives an hour: before it runs out the app POSTs
// callbacks.buffer.com/auth/oidc/refresh, which carries the cookie buffer_refresh_token (Domain
// callbacks.buffer.com, Path /auth/oidc, a year), and Buffer answers with a new access token and a new
// refresh token (Set-Cookie) and { expires_in }. The bot does the same:
//   BUFFER_REFRESH_TOKEN  the buffer_refresh_token cookie of a browser signed in to Buffer, as stored
//                         (URL-encoded: "rt-v1%2F…"). DevTools → Application → Cookies →
//                         https://callbacks.buffer.com. Signing out of Buffer in that browser ends it.
// Each refresh brings a new refresh token: it is kept in the database (buffer_session) and used from then on;
// a new BUFFER_REFRESH_TOKEN in the env replaces it. The daemon refreshes every few hours
// (OA_BUFFER_REFRESH_CRON) so the sign-in never sits idle.

import { pool } from './db';
import { env } from './http';
import { recordFailure, recordOk } from './health';

const REFRESH_URL = () => env('BUFFER_REFRESH_URL') || 'https://callbacks.buffer.com/auth/oidc/refresh';
/** Refresh this long before the token runs out. */
const MARGIN_MS = 60_000;

let cached: { token: string; expiresAt: number } | null = null;

export function sessionConfigured(): boolean {
  return !!env('BUFFER_REFRESH_TOKEN');
}

/** The refresh token to use: the one Buffer last sent back, unless BUFFER_REFRESH_TOKEN was changed since. */
async function currentSession(): Promise<string> {
  const seed = env('BUFFER_REFRESH_TOKEN');
  const r = await pool.query('SELECT session, seed FROM buffer_session WHERE id = 1');
  const row = r.rows[0];
  return row && row.seed === seed ? row.session : seed;
}

async function saveSession(session: string): Promise<void> {
  await pool.query(
    `INSERT INTO buffer_session (id, session, seed, updated_at) VALUES (1, $1, $2, now())
     ON CONFLICT (id) DO UPDATE SET session = EXCLUDED.session, seed = EXCLUDED.seed, updated_at = now()`,
    [session, env('BUFFER_REFRESH_TOKEN')],
  );
}

/** The value of cookie `name` in a list of Set-Cookie headers, or null. */
export function cookieValue(setCookies: string[], name: string): string | null {
  for (const c of setCookies) {
    const m = c.match(new RegExp(`^\\s*${name}=([^;]*)`));
    if (m && m[1]) return m[1];                       // as sent: cookies go back exactly as they came
  }
  return null;
}

/** Asks Buffer for a new access token with the refresh token; keeps the new refresh token Buffer sends. */
export async function refreshSession(): Promise<{ token: string; expiresIn: number }> {
  const session = await currentSession();
  const res = await fetch(REFRESH_URL(), {
    method: 'POST',
    headers: { cookie: `buffer_refresh_token=${session}`, origin: 'https://publish.buffer.com', referer: 'https://publish.buffer.com/' },
    signal: AbortSignal.timeout(30_000),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const why = body?.error === 'no_refresh_token' ? 'the refresh token is no longer valid (signed out or expired): set a new BUFFER_REFRESH_TOKEN'
      : body?.error || `HTTP ${res.status}`;
    throw new Error(`Buffer refresh refused: ${why}`);
  }
  const cookies = res.headers.getSetCookie?.() ?? [];
  const token = cookieValue(cookies, 'buffer_access_token');
  if (!token) throw new Error('Buffer refresh: no buffer_access_token in the answer');
  const next = cookieValue(cookies, 'buffer_refresh_token');
  if (next && next !== session) await saveSession(next);
  else if (!next) await saveSession(session);           // remember which seed it is
  const expiresIn = typeof body?.expires_in === 'number' ? body.expires_in : 600;
  cached = { token, expiresAt: Date.now() + expiresIn * 1000 };
  return { token, expiresIn };
}

/** Waits between attempts when Buffer refuses a refresh: it may only be a passing failure on its side. */
export const RETRY_WAITS_MS = [60_000, 180_000];
/** After a refresh failed every attempt, fail at once for this long (a collect asks once per platform). */
const FAIL_FAST_MS = 10 * 60_000;
let failedAt = 0;
let failure = '';
let inFlight: Promise<{ token: string; expiresIn: number }> | null = null;

/**
 * refreshSession, tried again after RETRY_WAITS_MS before giving up. The outcome is recorded
 * (src/health.ts): a failure alerts OA_ALERT_CHAT once, and the next success says it works again.
 */
export function refreshWithRetry(waits = RETRY_WAITS_MS): Promise<{ token: string; expiresIn: number }> {
  if (failedAt && Date.now() - failedAt < FAIL_FAST_MS) return Promise.reject(new Error(failure));
  inFlight ??= (async () => {
    let last: any;
    for (let i = 0; i <= waits.length; i++) {
      if (i) {
        console.warn(`[buffer] ${last?.message || last}; trying again in ${Math.round(waits[i - 1] / 1000)}s`);
        await new Promise(r => setTimeout(r, waits[i - 1]));
      }
      try {
        const r = await refreshSession();
        failedAt = 0;
        await recordOk().catch(err => console.warn(`[buffer] health not saved: ${err?.message || err}`));
        return r;
      } catch (err) {
        last = err;
      }
    }
    failedAt = Date.now();
    failure = last?.message || String(last);
    await recordFailure(failure).catch(err => console.warn(`[buffer] health not saved: ${err?.message || err}`));
    throw last;
  })().finally(() => { inFlight = null; });
  return inFlight;
}

/** A valid access token: the cached one, or a fresh one. */
export async function sessionToken(): Promise<string> {
  if (cached && cached.expiresAt - MARGIN_MS > Date.now()) return cached.token;
  return (await refreshWithRetry()).token;
}

/** Forget the cached token (after Buffer refused it). */
export function dropSessionToken(): void { cached = null; }
