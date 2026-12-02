import { cleanDisplay } from './mod.cleanDisplay.ts';
import { consentDirs } from './mod.consentDirs.ts';
import { isPeerTrusted } from './mod.isPeerTrusted.ts';
import { requestConsent } from './mod.requestConsent.ts';
import { shellQuote } from './mod.shellQuote.ts';
import { sweepConsent } from './mod.sweepConsent.ts';
import type { createDeliveryFeed } from './mod.createDeliveryFeed.ts';
import { consentPeerNames } from './mod.consentPeerNames.ts';
import { viaMcp } from './mod.viaMcp.ts';
import { HTTPError, type ServeConfig } from './serverTypes.ts';
import type { Backend } from './types.ts';

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
let lastTrustedSweep = 0;

/**
 * --require-consent: refuse an inbound delivery unless its sender node is
 * trusted, before anything is typed, queued or launched.
 *
 * The sender is the DECLARED `X-Maw-From: oracle:node`. It is an unauthenticated
 * claim written by whoever holds the operator token (docs/serve-peer-trust.md),
 * so this gate stops honest peers and mistakes, not a hostile token holder. Two
 * consequences are deliberate: a request with NO sender is refused (400
 * sender_required), because passing it would be the trivial bypass, and a
 * sender naming THIS server's own node gets no exemption, because anyone can
 * write that name. A local operator who wants to send declares a name and
 * trusts it once: `maw trust add <name> <this node>`.
 * Throws 400 sender_required / invalid_sender, 202 consent-required (request
 * written), or 429 when no slot is free. Returns when the sender is trusted.
 * `what` names the route for the approver ("hey" or "wake"); every held or
 * refused attempt gets a feed entry.
 */
export function gateConsent(request: Request, config: ServeConfig, call: { target: string; text: string; what: 'hey' | 'wake' }, history: ReturnType<typeof createDeliveryFeed> | undefined, backend: Backend): void {
  if (!config.requireConsent) return;
  const raw = (request.headers.get('X-Maw-From') ?? '').trim();
  const note = (state: string, decision: string) => history?.append({ timestamp: Math.floor(Date.now() / 1000), kind: 'message', direction: 'inbound', state, route: 'consent', event: 'consent', decision,
    from: cleanDisplay(raw, 200), to: '', target: cleanDisplay(call.target, 200), text: cleanDisplay(call.text, 200), oracle: '', source: 'herdr' });
  // The sender a local operator can use: never this node's own name (core's `maw trust add` refuses a self-pair).
  const sender = `operator:${`cli-${config.node}`.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 56)}`;
  const fix = () => {
    const auth = config.tokenFile ? ` -H "Authorization: Bearer $(cat ${shellQuote(config.tokenFile)})"` : '';
    const args = call.what === 'wake' ? { target: call.target, ...(call.text ? { task: call.text } : {}) } : { target: call.target, text: 'hello' };
    const trust = `maw trust add ${shellQuote(sender.slice(sender.indexOf(':') + 1))} ${shellQuote(config.node)}`;
    const head = `-H 'Content-Type: application/json' -H ${shellQuote(`X-Maw-From: ${sender}`)}`;
    if (viaMcp.has(request)) {   // the MCP route's own request carries no listen port: build it from the config
      const host = config.hostname.includes(':') ? `[${config.hostname}]` : config.hostname;
      const rpc = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: call.what === 'wake' ? 'herdr_wake' : 'herdr_send', arguments: args } };
      return `${trust} && curl -sS -X POST ${shellQuote(`http://${host}:${config.port}/mcp`)}${auth} ${head} -H 'Accept: application/json, text/event-stream' --data ${shellQuote(JSON.stringify(rpc))}`;
    }
    const host = config.hostname.includes(':') ? `[${config.hostname}]` : config.hostname;   // the listen address, never the caller's Host header
    return `${trust} && curl -sS -X POST ${shellQuote(`http://${host}:${config.port}${new URL(request.url).pathname}`)}${auth} ${head} --data ${shellQuote(JSON.stringify(args))}`;
  };
  const colon = raw.indexOf(':');
  if (!raw) {
    note('failed', 'sender_required');
    throw new HTTPError(400, 'sender_required', { ok: false, error: 'sender_required', state: 'failed',
      detail: 'this server runs with --require-consent: every delivery must declare a sender as X-Maw-From: oracle:node, and that node must be trusted',
      hint: fix() });
  }
  const oracle = raw.slice(0, colon), node = raw.slice(colon + 1);
  if (colon < 0 || !NAME.test(oracle) || !NAME.test(node)) {
    note('failed', 'invalid_sender');
    throw new HTTPError(400, 'invalid_sender', { ok: false, error: 'invalid_sender', state: 'failed',
      detail: 'X-Maw-From must be oracle:node, each 1..64 of letters, digits, dot, dash, underscore', hint: fix() });
  }
  if (isPeerTrusted(node, config.node)) {
    if (Date.now() - lastTrustedSweep > 5000) { lastTrustedSweep = Date.now(); sweepConsent(consentDirs().pendingDir); }
    return;
  }
  const made = requestConsent(node, config.node, call.what, call.target, call.text, consentPeerNames(config, backend));
  if (!made) {
    note('failed', 'consent_capacity_reached');
    throw new HTTPError(429, 'consent_capacity_reached', { ok: false, error: 'consent_capacity_reached', state: 'failed',
      detail: 'too many consent requests are waiting on this machine', hint: 'maw consent list' });
  }
  note('consent-required', 'consent-required');
  throw new HTTPError(202, 'consent-required', { ok: false, state: 'consent-required', requestId: made.id,
    approve: `maw consent approve ${made.id} <pin>`,
    detail: `${node} is not trusted by ${config.node}; nothing was delivered. A human on ${config.node} reads the PIN there and approves; then ${call.what === 'wake' ? 'wake' : 'send'} again.` });
}
