// Post a card to Lark / Feishu: app bot (LARK_APP_ID + LARK_APP_SECRET +
// LARK_CHAT_ID) when configured, else a group webhook (LARK_WEBHOOK_URL).
// Never throws: returns false and logs when nothing was delivered.

import { createHmac } from 'crypto';
import { env } from './http';

/**
 * Signature of a custom-bot webhook with "Signature verification" on
 * (LARK_WEBHOOK_SECRET): HMAC-SHA256 keyed with "<timestamp>, newline, <secret>" over
 * an empty message, base64.
 */
export function webhookSign(secret: string, timestamp: number): string {
  return createHmac('sha256', `${timestamp}\n${secret}`).update('').digest('base64');
}

function apiBase(): string {
  if (env('LARK_API_BASE')) return env('LARK_API_BASE').replace(/\/$/, '');
  return env('LARK_DOMAIN').toLowerCase() === 'feishu'
    ? 'https://open.feishu.cn/open-apis'
    : 'https://open.larksuite.com/open-apis';
}

let cached: { token: string; expiresAt: number } | null = null;

async function tenantToken(): Promise<string | null> {
  if (cached && Date.now() < cached.expiresAt - 5 * 60_000) return cached.token;
  const res = await fetch(`${apiBase()}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: env('LARK_APP_ID'), app_secret: env('LARK_APP_SECRET') }),
    signal: AbortSignal.timeout(10_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (data.code !== 0 || !data.tenant_access_token) {
    console.error(`[LARK] Token refused: code=${data.code} msg=${data.msg}`);
    return null;
  }
  cached = { token: data.tenant_access_token, expiresAt: Date.now() + (data.expire ?? 7200) * 1000 };
  return cached.token;
}

export function larkConfigured(): boolean {
  return !!((env('LARK_APP_ID') && env('LARK_APP_SECRET') && env('LARK_CHAT_ID')) || env('LARK_WEBHOOK_URL'));
}

/**
 * `to` overrides LARK_CHAT_ID (app bot only): a chat id (oc_…), an email or
 * an open id (ou_…). Used to send a test card to one person.
 */
export async function sendCard(card: object, to?: string): Promise<boolean> {
  try {
    const receiveId = to || env('LARK_CHAT_ID');
    if (env('LARK_APP_ID') && env('LARK_APP_SECRET') && receiveId) {
      const idType = receiveId.startsWith('oc_') ? 'chat_id' : receiveId.includes('@') ? 'email' : receiveId.startsWith('ou_') ? 'open_id' : 'chat_id';
      const token = await tenantToken();
      if (!token) return false;
      const res = await fetch(`${apiBase()}/im/v1/messages?receive_id_type=${idType}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ receive_id: receiveId, msg_type: 'interactive', content: JSON.stringify(card) }),
        signal: AbortSignal.timeout(15_000),
      });
      const data: any = await res.json().catch(() => ({}));
      if (data.code === 0) return true;
      console.error(`[LARK] Message refused: HTTP ${res.status} code=${data.code} msg=${data.msg}`);
      return false;
    }
    if (env('LARK_WEBHOOK_URL')) {
      // 11232 "frequency limited": at 09:00 several bots post at once. Wait and try again.
      const waits = [0, 5_000, 20_000, 60_000];
      for (let i = 0; i < waits.length; i++) {
        if (waits[i]) await new Promise(r => setTimeout(r, waits[i]));
        const res = await fetch(env('LARK_WEBHOOK_URL'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(env('LARK_WEBHOOK_SECRET')
            ? (() => { const ts = Math.floor(Date.now() / 1000); return { timestamp: String(ts), sign: webhookSign(env('LARK_WEBHOOK_SECRET'), ts), msg_type: 'interactive', card }; })()
            : { msg_type: 'interactive', card }),
          signal: AbortSignal.timeout(15_000),
        });
        const data: any = await res.json().catch(() => ({}));
        const code = data.code ?? data.StatusCode;
        if (res.ok && (code === undefined || code === 0)) return true;
        const limited = code === 11232 || res.status === 429;
        if (limited && i < waits.length - 1) {
          console.warn(`[LARK] Webhook frequency limited, trying again in ${waits[i + 1] / 1000}s`);
          continue;
        }
        console.error(`[LARK] Webhook refused: HTTP ${res.status} code=${code} msg=${data.msg ?? data.StatusMessage}`);
        return false;
      }
      return false;
    }
    console.warn('[LARK] Not configured (LARK_APP_ID + LARK_APP_SECRET + LARK_CHAT_ID, or LARK_WEBHOOK_URL): not sent');
    return false;
  } catch (err: any) {
    console.error('[LARK] Send error:', err?.message || err);
    return false;
  }
}
