import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** The only requests a fleet signature can stand in for the operator token on. */
export const FLEET_ROUTES = new Set(['POST /api/send', 'GET /api/sessions', 'GET /api/capture']);

const WINDOW_SEC = 300;                 // legacy: maw-js federation-auth.ts:39, maw-rs auth_contract.rs:13
const FROM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;   // oracle:node

/**
 * Legacy fleet-token request signature: HMAC-SHA256 hex over `METHOD:path:timestamp`
 * (v1) or `METHOD:path:timestamp:sha256(body)` (v2), path including any query
 * (maw-rs request_verify.rs). v3 stacks a v1 fleet signature, so v1 then v2 are
 * tried (request_verify.rs:140-148). Shared secret: it proves the sender holds
 * the fleet token, not which machine sent it; X-Maw-From is a claim.
 * A browser request (any Origin header) is never accepted here.
 */
export function verifyFleetSignature(request: Request, pathAndQuery: string, body: Uint8Array | undefined, token: string, nowMs = Date.now()): boolean {
  if (token.length < 16 || request.headers.has('origin')) return false;
  if (!FLEET_ROUTES.has(`${request.method} ${pathAndQuery.split('?')[0]}`)) return false;
  const h = (name: string) => (request.headers.get(name) ?? '').trim();
  const from = h('x-maw-from'), stamp = h('x-maw-timestamp'), signature = h('x-maw-signature');
  const version = h('x-maw-auth-version').toLowerCase();
  if (!FROM.test(from) || !/^[0-9]{1,12}$/.test(stamp) || !/^[0-9a-fA-F]{64}$/.test(signature)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(stamp)) > WINDOW_SEC) return false;
  if (!['', 'v1', 'v2', 'v3'].includes(version)) return false;
  const base = `${request.method}:${pathAndQuery}:${Number(stamp)}`;
  const payloads: string[] = [];
  if (version !== 'v2') payloads.push(base);
  if ((version === 'v2' || version === 'v3') && body && body.length) payloads.push(`${base}:${createHash('sha256').update(body).digest('hex')}`);
  const given = Buffer.from(signature, 'hex');
  let matched = false;
  for (const payload of payloads) {
    const expected = createHmac('sha256', token).update(payload).digest();
    if (timingSafeEqual(expected, given)) matched = true;
  }
  return matched;
}
