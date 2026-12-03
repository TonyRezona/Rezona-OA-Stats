// A Buffer web sign-in kept alive by the bot, the way Buffer's own web app keeps it alive.
//
// The web app's access token (cookie buffer_access_token) lives only minutes: before it runs out the app
// POSTs callbacks.buffer.com/auth/oidc/refresh with its session cookie (_oidc_session), and Buffer answers
// with a new access token (Set-Cookie) and { expires_in }. The bot does the same with a session of its own:
//   BUFFER_SESSION  the _oidc_session cookie of a browser window signed in to Buffer only for the bot
//                   (sign in in a private window, copy the cookie, close the window WITHOUT signing out:
//                   signing out, or that window refreshing the same session, ends or competes with it)
// If Buffer sends a new _oidc_session back, it is kept in the database (buffer_session) and used from then
// on; a new BUFFER_SESSION in the env replaces it. The daemon refreshes every few hours (OA_BUFFER_REFRESH_CRON)
// so the session never sits idle long.

import { pool } from './db';
import { env } from './http';

const REFRESH_URL = () => env('BUFFER_REFRESH_URL') || 'https://callbacks.buffer.com/auth/oidc/refresh';
/** Refresh this long before the token runs out. */
const MARGIN_MS = 60_000;

let cached: { token: string; expiresAt: number } | null = null;

export function sessionConfigured(): boolean {
  return !!env('BUFFER_SESSION');
}

/** The session to use: the one Buffer last sent back, unless BUFFER_SESSION was changed since. */
async function currentSession(): Promise<string> {
  const seed = env('BUFFER_SESSION');
  const r = await pool.query('SELECT session, seed FROM buffer_session WHERE id = 1');
  const row = r.rows[0];
  return row && row.seed === seed ? row.session : seed;
}

async function saveSession(session: string): Promise<void> {
  await pool.query(
    `INSERT INTO buffer_session (id, session, seed, updated_at) VALUES (1, $1, $2, now())
     ON CONFLICT (id) DO UPDATE SET session = EXCLUDED.session, seed = EXCLUDED.seed, updated_at = now()`,
    [session, env('BUFFER_SESSION')],
  );
}

/** The value of cookie `name` in a list of Set-Cookie headers, or null. */
export function cookieValue(setCookies: string[], name: string): string | null {
  for (const c of setCookies) {
    const m = c.match(new RegExp(`^\\s*${name}=([^;]*)`));
    if (m && m[1]) return decodeURIComponent(m[1]);
  }
  return null;
}

/** Asks Buffer for a new access token with the session; keeps a new session if Buffer sends one. */
export async function refreshSession(): Promise<{ token: string; expiresIn: number }> {
  const session = await currentSession();
  const res = await fetch(REFRESH_URL(), {
    method: 'POST',
    headers: { cookie: `_oidc_session=${session}`, origin: 'https://publish.buffer.com', referer: 'https://publish.buffer.com/' },
    signal: AbortSignal.timeout(30_000),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const why = body?.error === 'no_refresh_token' ? 'the session has ended (signed out or expired): set a new BUFFER_SESSION'
      : body?.error || `HTTP ${res.status}`;
    throw new Error(`Buffer refresh refused: ${why}`);
  }
  const cookies = res.headers.getSetCookie?.() ?? [];
  const token = cookieValue(cookies, 'buffer_access_token');
  if (!token) throw new Error('Buffer refresh: no buffer_access_token in the answer');
  const next = cookieValue(cookies, '_oidc_session');
  if (next && next !== session) await saveSession(next);
  else if (!next) await saveSession(session);           // remember which seed it is
  const expiresIn = typeof body?.expires_in === 'number' ? body.expires_in : 600;
  cached = { token, expiresAt: Date.now() + expiresIn * 1000 };
  return { token, expiresIn };
}

/** A valid access token: the cached one, or a fresh one. */
export async function sessionToken(): Promise<string> {
  if (cached && cached.expiresAt - MARGIN_MS > Date.now()) return cached.token;
  return (await refreshSession()).token;
}

/** Forget the cached token (after Buffer refused it). */
export function dropSessionToken(): void { cached = null; }
