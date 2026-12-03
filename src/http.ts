// fetch with a timeout, JSON parsing and errors that never print secrets.

export class HttpError extends Error {
  constructor(public status: number, message: string, public body: any = null) {
    super(message);
  }
}

/** Hide tokens in URLs before they reach a log. */
export function redact(url: string): string {
  return url
    .replace(/([?&](?:access_token|key|token|client_secret)=)[^&]+/gi, '$1***')
    .replace(/\/bot\d+:[\w-]+/g, '/bot***');
}

export async function getJson(url: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) {
    throw new HttpError(res.status, `HTTP ${res.status} ${init.method || 'GET'} ${redact(url)}: ${text.slice(0, 300)}`, data);
  }
  return data;
}

/** A count from an API field (number or numeric string), else null. */
export function num(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export function env(name: string): string {
  return (process.env[name] || '').trim();
}
