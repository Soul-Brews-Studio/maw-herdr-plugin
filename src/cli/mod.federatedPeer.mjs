/**
 * `maw herdr hey|peek <node>:<agent>` across machines, through the peers in peers.json.
 *
 * Each request is signed the legacy way (HMAC-SHA256 hex over METHOD:path:timestamp[:sha256(body)]
 * with the shared fleet token) and goes to the peer's own `maw herdr serve`. The fleet token is a
 * shared secret: it proves the sender holds it, not which machine sent; the sender name is a claim.
 * Plain node:fs/node:crypto, so index.mjs keeps running under node.
 */
import { createHash, createHmac } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } };

/** The maw config directory and its merged object (numbered layers in weight order, as maw does). */
function mawConfig(env) {
  const xdg = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.startsWith('/') ? env.XDG_CONFIG_HOME : join(homedir(), '.config');
  const dir = env.MAW_HOME ? join(env.MAW_HOME, 'config') : env.MAW_CONFIG_DIR || join(xdg, 'maw');
  let names = [];
  try { names = readdirSync(dir); } catch { /* no config */ }
  const layers = names.map(name => /^maw\.config\.([0-9]+)(\.local)?\.json$/.exec(name) ? { name, w: Number(RegExp.$1), local: !!RegExp.$2 } : name === 'maw.config.json' ? { name, w: 50, local: false } : null)
    .filter(Boolean).sort((a, b) => a.w - b.w || Number(a.local) - Number(b.local) || (a.name < b.name ? -1 : 1));
  const merged = {};
  for (const layer of layers) { const value = readJSON(join(dir, layer.name)); if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(merged, value); }
  return { dir, config: merged };
}

/** Peers, this machine's node and oracle, the fleet token. Never printed. */
export function federationSetup(env = process.env) {
  const { dir, config } = mawConfig(env);
  const home = homedir();
  const xdg = ['1', 'true', 'yes', 'on'].includes((env.MAW_XDG || '').toLowerCase());
  const state = env.MAW_HOME || env.MAW_STATE_DIR || (xdg ? join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'maw') : join(home, '.maw'));
  const peersFile = resolve(env.PEERS_FILE || join(state, 'peers.json'));
  const store = readJSON(peersFile);
  const peers = store && store.peers && typeof store.peers === 'object' ? Object.entries(store.peers)
    .filter(([, p]) => p && typeof p.url === 'string').map(([alias, p]) => ({ alias, url: p.url, node: typeof p.node === 'string' ? p.node : '' })) : [];
  const [senderNode = '', senderOracle = ''] = (env.MAW_SENDER ?? '').split(':');
  const node = (senderNode || (typeof config.node === 'string' ? config.node : '')).trim();
  const oracle = (senderOracle || (typeof config.oracle === 'string' ? config.oracle : '')).trim();
  const token = (env.MAW_FEDERATION_TOKEN || (typeof config.federationToken === 'string' ? config.federationToken : '')).trim();
  return { peers, node, oracle, token, peersFile, configDir: dir };
}

/** `<node>:<agent>` when the left side is a peer alias or node (any case) that is not this machine; else null. */
export function findPeer(raw, setup = federationSetup()) {
  const at = typeof raw === 'string' ? raw.indexOf(':') : -1;
  if (at < 1 || at === raw.length - 1) return null;
  const left = raw.slice(0, at).toLowerCase();
  if (setup.node && left === setup.node.toLowerCase()) return null;
  const peer = setup.peers.find(p => p.alias.toLowerCase() === left || p.node.toLowerCase() === left);
  if (!peer || (setup.node && peer.node && peer.node.toLowerCase() === setup.node.toLowerCase())) return null;
  return { peer, label: raw.slice(0, at), agent: raw.slice(at + 1), setup };
}

const sign = (token, method, path, stamp, body) => createHmac('sha256', token)
  .update(`${method}:${path}:${stamp}${body ? ':' + createHash('sha256').update(body).digest('hex') : ''}`).digest('hex');

/** The request, with headers; the token and signature live only in `headers`. */
export function buildRequest(hit, method, path, bodyObject) {
  const { setup, peer } = hit;
  const body = bodyObject === undefined ? undefined : JSON.stringify(bodyObject);
  const stamp = Math.floor(Date.now() / 1000);
  const from = `${setup.oracle}:${setup.node}`;
  const headers = { Accept: 'application/json', 'X-Maw-From': from, 'X-Maw-Timestamp': String(stamp), 'X-Maw-Auth-Version': body ? 'v2' : 'v1',
    'X-Maw-Signature': sign(setup.token, method, path, stamp, body), ...(body ? { 'Content-Type': 'application/json' } : {}) };
  return { method, url: peer.url.replace(/\/+$/, '') + path, from, body, headers };
}

class Refused extends Error { constructor(reason, fix) { super(reason); this.fix = fix; } }

async function call(hit, method, path, bodyObject) {
  const req = buildRequest(hit, method, path, bodyObject);
  let res;
  try { res = await fetch(req.url, { method, headers: req.headers, body: req.body, redirect: 'manual', signal: AbortSignal.timeout(10_000) }); }
  catch (error) {
    const why = error && error.name === 'TimeoutError' ? 'no answer in 10 s' : 'cannot connect';
    throw new Refused(`${hit.label} ${why} (${hit.peer.url})`, `curl -sS -m 5 ${hit.peer.url.replace(/\/+$/, '')}/api/identity`);
  }
  let json = null;
  try { json = await res.json(); } catch { /* not JSON */ }
  if (res.status >= 300 && res.status < 400) throw new Refused(`${hit.label} answered with a redirect, which is not followed`, `maw herdr fed`);
  if (res.status === 401) throw new Refused(`${hit.label} refused the signature (401); both machines need the same federationToken, 16+ characters`,
    `grep -l federationToken ${hit.setup.configDir}/maw.config*.json`);
  if (!res.ok) {
    const code = json && (json.error || json.detail) ? String(json.error || json.detail).slice(0, 120) : `HTTP ${res.status}`;
    throw new Refused(`${hit.label} said ${code}`, (json && json.hint) || `maw herdr peek ${hit.label}:${hit.agent}`);
  }
  return json;
}

function preflight(hit) {
  const { setup } = hit;
  if (!setup.token) throw new Refused('no fleet token configured here', `grep -l federationToken ${setup.configDir}/maw.config*.json`);
  if (setup.token.length < 16) throw new Refused('the fleet token is shorter than 16 characters', `grep -l federationToken ${setup.configDir}/maw.config*.json`);
  if (!setup.node || !setup.oracle) throw new Refused('this machine has no node and oracle name to send as', `MAW_SENDER=${setup.node || 'box1'}:${setup.oracle || 'neo'} maw herdr hey ${hit.label}:${hit.agent} --dry x`);
}

/** The server's pane target for `agent`: an exact roster target, or the one window with that name. */
async function resolveAgent(hit) {
  const sessions = await call(hit, 'GET', '/api/sessions');
  const rows = (Array.isArray(sessions) ? sessions : []).flatMap(s => (s.windows || []).map(w => ({ target: `${s.name}:${w.index}`, name: String(w.name || ''), agent: String(w.agent || '') })));
  const want = hit.agent.toLowerCase();
  const found = rows.filter(r => r.target === hit.agent || r.name.toLowerCase() === want || r.agent.toLowerCase() === want);
  if (found.length === 1) return found[0].target;
  const names = [...new Set(rows.map(r => r.name).filter(Boolean))];
  const example = names[0] ? `maw herdr peek ${hit.label}:${names[0]}` : `curl -sS -m 5 ${hit.peer.url.replace(/\/+$/, '')}/api/identity`;
  throw new Refused(found.length ? `${hit.label} has ${found.length} agents named ${hit.agent}` : `${hit.label} has no agent named ${hit.agent} (it has: ${names.slice(0, 8).join(', ') || 'none'})`, example);
}

function fail(prefix, error, io) {
  io.log(`${prefix}: ${error.message}`);
  if (error.fix) io.log(`  ${error.fix}`);
  io.fail();
}
const out = { log: line => console.log(line), fail: () => { process.exitCode = 1; } };

export async function federatedHey(hit, message, { dry = false } = {}, io = out) {
  try {
    if (dry) {
      const placeholder = { ...hit, setup: { ...hit.setup, token: 'x'.repeat(16) } };
      const req = buildRequest(placeholder, 'POST', '/api/send', { target: hit.agent, text: message });
      io.log(`would ${req.method} ${req.url}`);
      io.log(`from ${req.from}`);
      io.log(`body ${req.body}`);
      io.log('nothing was sent');
      return;
    }
    preflight(hit);
    const target = await resolveAgent(hit);
    const result = await call(hit, 'POST', '/api/send', { target, text: message });
    io.log(`sent to ${hit.label}:${hit.agent} (${result && result.state ? result.state : 'accepted'})`);
  } catch (error) { if (error instanceof Refused) fail('not sent', error, io); else throw error; }
}

export async function federatedPeek(hit, lines, { dry = false } = {}, io = out) {
  try {
    if (dry) {
      const req = buildRequest({ ...hit, setup: { ...hit.setup, token: 'x'.repeat(16) } }, 'GET', '/api/sessions');
      io.log(`would ${req.method} ${req.url}, then GET ${req.url.replace('/api/sessions', '/api/capture')}?target=<pane of ${hit.agent}>`);
      io.log(`from ${req.from}`);
      io.log('nothing was read');
      return;
    }
    preflight(hit);
    const target = await resolveAgent(hit);
    const result = await call(hit, 'GET', `/api/capture?target=${encodeURIComponent(target)}`);
    const text = String(result && result.content != null ? result.content : '').replace(/\n+$/, '');
    io.log(text.split('\n').slice(-lines).join('\n'));
  } catch (error) { if (error instanceof Refused) fail('not read', error, io); else throw error; }
}
