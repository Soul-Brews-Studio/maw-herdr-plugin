import { isPeerTrusted } from './mod.isPeerTrusted.ts';
import { requestConsent } from './mod.requestConsent.ts';
import { HTTPError, type ServeConfig } from './serverTypes.ts';

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * --require-consent: refuse an inbound send from an untrusted peer before
 * anything is delivered. The peer is the DECLARED sender (X-Maw-From,
 * `oracle:node`), which today is display metadata under operator auth, not a
 * verified identity, so this gate is advisory until peer signatures land
 * (docs/serve-peer-trust.md). A request with no sender, or from this server's
 * own node, is a local operator send and passes. Returns normally when the
 * send may proceed; throws 202 consent-required (nothing delivered), 400 for a
 * malformed sender, or 429 when too many requests are pending.
 */
export function gateConsent(request: Request, config: ServeConfig, target: string, text: string): void {
  if (!config.requireConsent) return;
  const raw = (request.headers.get('X-Maw-From') ?? '').trim();
  if (!raw) return;
  const colon = raw.indexOf(':');
  const oracle = raw.slice(0, colon), node = raw.slice(colon + 1);
  if (colon < 0 || !NAME.test(oracle) || !NAME.test(node)) {
    throw new HTTPError(400, 'invalid_sender', { ok: false, error: 'invalid_sender', state: 'failed',
      detail: 'X-Maw-From must be oracle:node, each 1..64 of letters, digits, dot, dash, underscore',
      hint: `curl -sS -X POST http://127.0.0.1:3457/api/send -H "Authorization: Bearer $(cat ~/.maw-herdr-token)" -H 'X-Maw-From: oracle:node' --data '{"target":"${target.replace(/[^A-Za-z0-9_:/=-]/g, '')}","text":"hello"}'` });
  }
  if (node === config.node || isPeerTrusted(node, config.node)) return;
  const summary = `hey ${target}: "${text.slice(0, 120)}"`.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ');
  const made = requestConsent(node, config.node, summary);
  if (!made) {
    throw new HTTPError(429, 'consent_capacity_reached', { ok: false, error: 'consent_capacity_reached', state: 'failed',
      detail: 'too many consent requests are waiting on this machine', hint: 'maw consent list' });
  }
  throw new HTTPError(202, 'consent-required', { ok: false, state: 'consent-required', requestId: made.id,
    approve: `maw consent approve ${made.id} <pin>`,
    detail: `${node} is not trusted by ${config.node}; nothing was delivered. A human on ${config.node} reads the PIN there and approves; then send again.` });
}
