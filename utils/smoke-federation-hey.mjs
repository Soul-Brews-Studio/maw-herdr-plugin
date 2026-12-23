#!/usr/bin/env bun
// Cross-machine `maw herdr hey|peek <node>:<agent>` through peers.json and the shared fleet token.
// Two real `maw herdr serve` processes (box1, box2) on 127.0.0.1, each with its own scratch HOME, config,
// peers.json and a fake herdr that logs every call. The token below is a fixture. Nothing real is touched.
//   MAW_FEDHEY_ENTRY=<bundle>         runs the CLI and servers from a built bundle instead of index.mjs.
//   MAW_FEDHEY_SERVER_ENTRY=<index>   runs only the servers from another checkout (to see what an older server refuses).
//   MAW_FEDHEY_KEEP_GOING=1           records failed checks and carries on, then lists them (diagnosis, exits 1).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const entry = resolve(process.env.MAW_FEDHEY_ENTRY || 'index.mjs');
const serverEntry = resolve(process.env.MAW_FEDHEY_SERVER_ENTRY || entry);
const keepGoing = process.env.MAW_FEDHEY_KEEP_GOING === '1', failures = [];
const root = realpathSync(mkdtempSync(join(tmpdir(), 'maw-fedhey-')));
const fleet = 'fixture-fleet-secret-0123456789';
let checks = 0;
const count = fn => { try { fn(); } catch (error) { if (!keepGoing) throw error; failures.push(String(error.message).split('\n')[0]); } checks++; };
const ok = (value, message) => count(() => assert.ok(value, message));
const eq = (a, b, message) => count(() => assert.deepEqual(a, b, message));

const rule = '─'.repeat(30);
const screen = ['PEEK-MARK box2 first line', 'second line', '', `${rule} ultracode ─`, '❯ ', rule, '  🖥  fixture footer', '  🌱 repo line'].join('\n');
const pane = { pane_id: 'wD:p4', workspace_id: 'wD', agent: 'claude', label: 'neo', title: 'claude', cwd: root, focused: true, agent_status: 'idle' };
const fakeHerdr = (dir, calls, panes) => {
  const file = join(dir, 'herdr');
  writeFileSync(file, `#!${process.execPath}
const fs=require('node:fs');let a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(a)+'\\n');
if(a[0]==='session'){console.log(JSON.stringify({result:{sessions:[{name:'main',running:true}]}}));process.exit(0)}
if(a[0]==='--session')a=a.slice(2);
if(a[0]==='api'&&a[1]==='snapshot'){console.log(JSON.stringify({result:{snapshot:{protocol:22,workspaces:[{workspace_id:'wD',label:'demo'}],panes:${JSON.stringify(panes)}}}}));process.exit(0)}
if(a[0]==='pane'&&a[1]==='read'){process.stdout.write(${JSON.stringify(screen)});process.exit(0)}
if(a[0]==='agent'&&a[1]==='prompt'){console.log('{"ok":true}');process.exit(0)}
console.error('unexpected',a);process.exit(3);
`, { mode: 0o700 });
  return file;
};

// One scratch machine: home, config (node + oracle), peers.json, fake herdr.
const machine = (name, node, oracle, panes) => {
  const home = join(root, name); mkdirSync(join(home, 'config'), { recursive: true });
  writeFileSync(join(home, 'config', 'maw.config.50.json'), JSON.stringify({ node, oracle }));
  writeFileSync(join(home, 'token'), 'fixture-operator-token-' + name, { mode: 0o600 });
  const calls = join(home, 'calls'); writeFileSync(calls, '');
  return { name, node, home, calls, peers: join(home, 'peers.json'), bearer: 'fixture-operator-token-' + name, herdr: fakeHerdr(home, calls, panes),
    log: () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) };
};
const box1 = machine('box1', 'box1', 'neo', []);
const box2 = machine('box2', 'box2', 'mika', [pane]);
const prompts = m => m.log().filter(c => c[2] === 'agent' && c[3] === 'prompt');

const baseEnv = m => {
  const env = { PATH: `${m.home}:/usr/bin:/bin`, HOME: m.home, XDG_CONFIG_HOME: join(m.home, 'xdg'), XDG_STATE_HOME: join(m.home, 'xdg'), NO_COLOR: '1' };
  return Object.assign(env, { MAW_CONFIG_DIR: join(m.home, 'config'), MAW_TEST_MODE: '1', PEERS_FILE: m.peers, HERDR_BIN_PATH: m.herdr, HERDR_FED_URL: 'http://127.0.0.1:9' });
};
const children = [];
const bun = spawnSync('sh', ['-c', 'command -v bun'], { encoding: 'utf8' }).stdout.trim() || 'bun';
const deadline = (p, label, ms = 15000) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(Error(label + ' timeout')), ms); })]).finally(() => clearTimeout(t)); };
async function serve(m, { token = fleet } = {}) {
  const env = baseEnv(m); if (token) env.MAW_FEDERATION_TOKEN = token;
  const child = spawn(bun, [serverEntry, 'serve', '--token-file', join(m.home, 'token'), '--listen', '127.0.0.1:0', '--herdr', m.herdr, '--data-dir', join(m.home, 'ui')], { cwd: m.home, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.resume(); children.push(child);
  let output = '';
  const url = await deadline(new Promise((done, fail) => { child.stderr.on('data', d => { output += d; const x = output.match(/http:\/\/[^\s]+/); if (x) done(x[0]); }); child.once('exit', () => fail(Error(output))); }), 'startup');
  return { child, url, stop: () => new Promise(done => { child.once('exit', done); child.kill('SIGTERM'); }) };
}
const peersTo = (m, entries) => writeFileSync(m.peers, JSON.stringify({ version: 1, peers: entries }));
const cli = (m, args, extra = {}) => {
  const env = { ...baseEnv(m), MAW_FEDERATION_TOKEN: fleet, ...extra };
  const r = spawnSync(bun, [entry, ...args], { env, cwd: m.home, encoding: 'utf8', timeout: 30000 });
  return { code: r.status, out: r.stdout, err: r.stderr, text: r.stdout + r.stderr };
};

// An independent signer: the legacy header set, written from the rule rather than imported from the CLI.
const signed = (method, path, { body, token = fleet, ts = Math.floor(Date.now() / 1000), from = 'neo:box1', version = body ? 'v2' : 'v1', headers = {}, signPath = path, signMethod = method, signBody = body } = {}) => {
  const payload = `${signMethod}:${signPath}:${ts}${version === 'v2' || (version === 'v3' && signBody) ? (signBody ? ':' + createHash('sha256').update(signBody).digest('hex') : '') : ''}`;
  return { method, body, headers: { 'X-Maw-From': from, 'X-Maw-Timestamp': String(ts), 'X-Maw-Auth-Version': version, 'X-Maw-Signature': createHmac('sha256', token).update(payload).digest('hex'),
    ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } };
};
const hit = async (base, path, req) => { const r = await fetch(base + path, { method: req.method, headers: req.headers, body: req.body, redirect: 'manual', signal: AbortSignal.timeout(15000) }); let json = null; try { json = await r.json(); } catch {} return { status: r.status, json }; };
const target = Buffer.from('main').toString('base64url') + '/' + Buffer.from('wD').toString('base64url') + ':4';

let a, b;
try {
  a = await serve(box1); b = await serve(box2);
  peersTo(box1, { box2: { url: b.url, node: 'box2' } });
  peersTo(box2, { box1: { url: a.url, node: 'box1' } });

  // --- A -> B, through the CLI --------------------------------------------------
  const texts = ['hello from box1', 'it\'s a "quoted"   line with  spaces', 'cost is $(echo hacked) and `id` and $HOME', '-n --dry-not-a-flag', 'สวัสดีครับ ทดสอบข้อความภาษาไทย', 'tab\there'];
  for (const text of texts) {
    const before = prompts(box2).length;
    const r = cli(box1, ['hey', 'box2:neo', text]);
    eq(r.out, 'sent to box2:neo (delivered)\n', r.text); eq(r.code, 0);
    const sent = prompts(box2);
    eq(sent.length, before + 1);
    eq(sent.at(-1), ['--session', 'main', 'agent', 'prompt', 'wD:p4', '[box1:neo] ' + text], 'text reaches the fake herdr byte for byte, behind the sender tag');
  }
  { const r = cli(box1, ['hey', 'BOX2:Neo', 'many', 'words', 'unquoted']); eq(r.out, 'sent to BOX2:Neo (delivered)\n', r.text); eq(prompts(box2).at(-1)?.at(-1), '[box1:neo] many words unquoted', 'alias and agent match without case'); }
  { const r = cli(box1, ['peek', 'box2:neo']); ok(r.out.includes('PEEK-MARK box2 first line'), r.text); ok(r.out.includes('second line')); eq(r.code, 0); }
  { const r = cli(box1, ['peek', 'box2:neo', '--lines', '2']); eq(r.out, '  🖥  fixture footer\n  🌱 repo line\n', r.text); }
  { // a peer is found by its node as well as its alias
    peersTo(box1, { second: { url: b.url, node: 'box2' } });
    const r = cli(box1, ['hey', 'box2:neo', 'by node']); eq(r.out, 'sent to box2:neo (delivered)\n', r.text);
    const s = cli(box1, ['hey', 'second:neo', 'by alias']); eq(s.out, 'sent to second:neo (delivered)\n', s.text);
    peersTo(box1, { box2: { url: b.url, node: 'box2' } });
  }

  // --- failures read as one short line plus the command that helps --------------
  { const n = prompts(box2).length;
    const r = cli(box1, ['hey', 'box2:neo', 'nope'], { MAW_FEDERATION_TOKEN: 'a-different-secret-0123456789' });
    ok(/^not sent: box2 refused the signature \(401\)/.test(r.out), r.text); eq(r.out.trim().split('\n').length, 2, 'one reason line and one fix line'); ok(/^  grep -l federationToken /m.test(r.out)); eq(r.code, 1);
    ok(!r.text.includes('a-different-secret'), 'token never printed'); eq(prompts(box2).length, n); }
  { const r = cli(box1, ['hey', 'box2:ghost', 'x']); ok(/^not sent: box2 has no agent named ghost \(it has: neo\)\n  maw herdr peek box2:neo\n$/.test(r.out), r.text); }
  { const r = cli(box1, ['hey', 'box2:neo', 'x'], { MAW_FEDERATION_TOKEN: '' }); ok(/^not sent: no fleet token configured here\n  grep -l federationToken /.test(r.out), r.text); }
  { peersTo(box1, { box2: { url: 'http://127.0.0.1:9', node: 'box2' } });
    const r = cli(box1, ['hey', 'box2:neo', 'x']); ok(/^not sent: box2 cannot connect \(http:\/\/127\.0\.0\.1:9\)\n  curl /.test(r.out), r.text);
    peersTo(box1, { box2: { url: b.url, node: 'box2' } }); }
  { const r = cli(box1, ['peek', 'box2:neo'], { MAW_FEDERATION_TOKEN: 'a-different-secret-0123456789' }); ok(/^not read: box2 refused the signature \(401\)/.test(r.out), r.text); }

  // --- --dry sends nothing and prints no secret ------------------------------------
  { const n = box2.log().length;
    const r = cli(box1, ['hey', 'box2:neo', 'dry words', '--dry']);
    ok(r.out.includes(`would POST ${b.url}/api/send`) && r.out.includes('from neo:box1') && r.out.includes('"text":"dry words"'), r.text);
    ok(!r.text.includes(fleet) && !/signature/i.test(r.text) && !/[0-9a-f]{64}/.test(r.text), 'no token, no signature');
    eq(box2.log().length, n, 'dry made no request that reached box2');
    const p = cli(box1, ['peek', 'box2:neo', '--dry']); ok(p.out.includes(`would GET ${b.url}/api/sessions`), p.text); eq(box2.log().length, n); }

  // --- everything that is not a peer behaves as before ------------------------------
  { const n = box2.log().length;
    const own = cli(box1, ['hey', 'box1:neo', 'to myself']); ok(!/sent to|not sent:/.test(own.out) && own.code !== 0, 'own node stays local: ' + own.text);
    const unknown = cli(box1, ['hey', 'nowhere:neo', 'x']); ok(!/sent to|not sent:/.test(unknown.out) && unknown.code !== 0, 'unknown node stays local: ' + unknown.text);
    ok(/no agent|not found|nothing/i.test(unknown.text), 'unknown node gives the local resolver message: ' + unknown.text);
    eq(box2.log().length, n, 'neither reached box2'); }

  // --- the server: a fleet signature is an alternative to Bearer on three routes only --
  const path = '/api/send';
  const body = JSON.stringify({ target, text: 'raw signed' });
  { const ts = Math.floor(Date.now() / 1000) - 5; const n = prompts(box2).length;
    const r = await hit(b.url, path, signed('POST', path, { body, ts })); eq(r.status, 200, JSON.stringify(r.json)); eq(r.json?.state, 'delivered');
    eq(prompts(box2).length, n + 1);
    // replay: the very same signed request inside the window delivers once
    const again = await hit(b.url, path, signed('POST', path, { body, ts })); eq(again.status, 200); eq(again.json?.deduped, true, 'replay is deduplicated'); eq(prompts(box2).length, n + 1, 'replay delivered nothing'); }
  { const n = prompts(box2).length; const ts = Math.floor(Date.now() / 1000) - 11;
    const v1 = await hit(b.url, path, signed('POST', path, { body, ts, version: 'v1' })); eq(v1.status, 200, 'legacy v1 (body unsigned) is accepted');
    const v3 = await hit(b.url, path, signed('POST', path, { body: JSON.stringify({ target, text: 'v3 stacked' }), ts: ts - 1, version: 'v3', signBody: '', headers: { 'X-Maw-Signature-V3': 'ab'.repeat(32) } })); eq(v3.status, 200, 'v3 stacked over the fleet signature is accepted');
    eq(prompts(box2).length, n + 2); }
  { const n = prompts(box2).length; const now = Math.floor(Date.now() / 1000);
    for (const ts of [now - 301 - 2, now + 301 + 2]) eq((await hit(b.url, path, signed('POST', path, { body, ts }))).status, 401, 'stale or future timestamp ' + ts);
    eq((await hit(b.url, path, signed('POST', path, { body, token: 'a-different-secret-0123456789' }))).status, 401, 'wrong token');
    eq((await hit(b.url, path, signed('POST', path, { body, signMethod: 'GET' }))).status, 401, 'signed for another method');
    eq((await hit(b.url, path, signed('POST', path, { body, signPath: '/api/wake' }))).status, 401, 'signed for another path');
    eq((await hit(b.url, path, signed('POST', path, { body, signBody: JSON.stringify({ target, text: 'something else' }) }))).status, 401, 'v2 signature is bound to the body');
    eq((await hit(b.url, path, signed('POST', path, { body, from: 'no-colon' }))).status, 401, 'X-Maw-From must be oracle:node');
    eq((await hit(b.url, path, signed('POST', path, { body, from: 'neo:box1 extra' }))).status, 401);
    eq((await hit(b.url, path, signed('POST', path, { body, version: 'v9' }))).status, 401, 'unknown auth version');
    const bad = signed('POST', path, { body }); bad.headers['X-Maw-Signature'] = bad.headers['X-Maw-Signature'].slice(0, 62) + (bad.headers['X-Maw-Signature'].endsWith('00') ? '11' : '00');
    eq((await hit(b.url, path, bad)).status, 401, 'flipped signature byte');
    eq(prompts(box2).length, n, 'nothing refused was delivered'); }
  { // reads: sessions and capture, signed
    const s = await hit(b.url, '/api/sessions', signed('GET', '/api/sessions')); eq(s.status, 200); ok(Array.isArray(s.json));
    const cap = `/api/capture?target=${encodeURIComponent(target)}`;
    const c = await hit(b.url, cap, signed('GET', cap)); eq(c.status, 200); ok(String(c.json?.content).includes('PEEK-MARK'));
    eq((await hit(b.url, cap, signed('GET', cap, { signPath: '/api/capture' }))).status, 401, 'the query is part of the signed path');
    eq((await hit(b.url, cap, signed('GET', cap, { signPath: '/api/sessions' }))).status, 401, 'signed for sessions, used on capture');
    eq((await hit(b.url, '/api/sessions', signed('GET', '/api/sessions', { ts: Math.floor(Date.now() / 1000) - 400 }))).status, 401); }
  { // browsers gain nothing: any Origin header, even a matching host, is refused
    for (const origin of ['http://evil.example', b.url, 'null']) {
      // a foreign origin is stopped even earlier (403); the allowed same-origin one must be stopped by the signature rule itself (401)
      const want = origin === b.url ? 401 : [401, 403];
      const check = status => Array.isArray(want) ? ok(want.includes(status), 'status ' + status) : eq(status, want, 'signed + Origin ' + origin);
      check((await hit(b.url, path, signed('POST', path, { body: JSON.stringify({ target, text: 'from a page' }), headers: { Origin: origin } }))).status);
      check((await hit(b.url, '/api/sessions', signed('GET', '/api/sessions', { headers: { Origin: origin } }))).status); }
    eq(prompts(box2).filter(c => c.at(-1).includes('from a page')).length, 0); }
  { // nothing outside the three routes
    const n = box2.log().length;
    const wakeBody = JSON.stringify({ target });
    for (const [method, p, rawBody] of [['POST', '/api/wake', wakeBody], ['GET', '/api/feed'], ['GET', '/api/config'], ['GET', '/api/identity'], ['GET', '/api/captures'], ['GET', '/api/health'], ['GET', '/api/federation/status'],
      ['POST', '/api/auth/ws-ticket', '{"path":"/ws/pty"}'], ['POST', '/api/worktrees/cleanup', '{}'], ['POST', '/mcp', '{}'], ['GET', '/ws/pty'], ['GET', '/ws'], ['POST', '/api/sessions', '{}'], ['GET', '/api/send']]) {
      const r = await hit(b.url, p, signed(method, p, { body: rawBody, version: rawBody ? 'v2' : 'v1' })); // websockets are decided before any auth (no ticket: 400 or 401); every other route must say 401
      if (p.startsWith('/ws')) ok([400, 401].includes(r.status), `${p} got ${r.status}`); else eq(r.status, 401, `${method} ${p} must not accept a fleet signature (got ${r.status})`); }
    eq(box2.log().length, n, 'no refused route reached herdr'); }
  { // Bearer still works, on the same routes and others
    const r = await fetch(b.url + '/api/sessions', { headers: { Authorization: 'Bearer ' + box2.bearer } }); eq(r.status, 200);
    const s = await fetch(b.url + '/api/send', { method: 'POST', headers: { Authorization: 'Bearer ' + box2.bearer, 'Content-Type': 'application/json' }, body: JSON.stringify({ target, text: 'bearer' }) }); eq(s.status, 200); }

  // --- no fleet token on box2: the signature opens nothing ---------------------------
  for (const token of ['', 'short-secret']) {
    await b.stop(); b = await serve(box2, { token }); peersTo(box1, { box2: { url: b.url, node: 'box2' } });
    const n = prompts(box2).length;
    const body2 = JSON.stringify({ target, text: 'no fleet token' });
    eq((await hit(b.url, path, signed('POST', path, { body: body2, token: token || fleet }))).status, 401, `signed send refused with fleet token "${token}"`);
    eq((await hit(b.url, '/api/sessions', signed('GET', '/api/sessions', { token: token || fleet }))).status, 401);
    const r = cli(box1, ['hey', 'box2:neo', 'x']); ok(/^not sent: box2 refused the signature \(401\)/.test(r.out), r.text);
    eq(prompts(box2).length, n);
    const bearer = await fetch(b.url + '/api/send', { method: 'POST', headers: { Authorization: 'Bearer ' + box2.bearer, 'Content-Type': 'application/json' }, body: body2 }); eq(bearer.status, 200, 'Bearer still works');
  }
  if (failures.length) { console.log(`federation hey smoke: ${failures.length} of ${checks} checks FAILED`); for (const f of failures) console.log('  - ' + f); process.exitCode = 1; }
  else console.log(`federation hey smoke: ${checks} checks passed`);
} finally {
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  rmSync(root, { recursive: true, force: true });
}
