#!/usr/bin/env bun
// POST /api/lifecycle through the actual server process, against a FAKE herdr that
// records every argv and hosts fake agent processes. Never a real pane or session.
// The route runs the plugin's own CLI (restart, kill, close), so the herdr argv asserted
// here is what `maw herdr <verb>` sends, not something the server made up.
// Run: bun utils/smoke-lifecycle-serve.mjs    (MAW_LIFECYCLE_SERVE_ENTRY=<bundle> for the bundle)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'maw-lifecycle-serve-')));
const runtime = process.execPath;
const entry = resolve(process.env.MAW_LIFECYCLE_SERVE_ENTRY || join(root, 'index.mjs'));
const stateFile = join(tmp, 'state.json'), log = join(tmp, 'calls.jsonl');
let checks = 0;
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };
const ok = (c, msg) => { assert.ok(c, msg); checks++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const servers = [];

try {
  // --- git fixture, fake ghq, fake agent, fake herdr ---------------------------------
  const ghqRoot = join(tmp, 'ghq');
  const repo = join(ghqRoot, 'github.com', 'example', 'demo-oracle');
  mkdirSync(repo, { recursive: true });
  const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...a) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', '-C', repo, ...a], { env: gitEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'fixture');
  const NAMES = ['feat-a', 'pair', 'killme', 'closer', 'shell'];
  const wt = Object.fromEntries(NAMES.map(n => { const p = join(repo, 'wt', n); git('worktree', 'add', '-q', p, '-b', n); return [n, p]; }));
  const bin = join(tmp, 'bin'), agentsDir = join(tmp, 'agents'), home = join(tmp, 'home');
  for (const d of [bin, agentsDir, home]) mkdirSync(d, { recursive: true });
  // An agent ignores the first ctrl+c (mid-turn) and exits on the second.
  writeFileSync(join(agentsDir, 'claude'), `let n = 0; process.on('SIGINT', () => { if (++n >= 2) process.exit(0); }); setInterval(() => {}, 1 << 30);\n`);
  const fake = join(bin, 'herdr');
  writeFileSync(fake, `#!${runtime}
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const STATE = ${JSON.stringify(stateFile)}, AGENTS = ${JSON.stringify(agentsDir)}, RUNTIME = ${JSON.stringify(runtime)};
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const load = () => JSON.parse(readFileSync(STATE, 'utf8'));
const save = s => { writeFileSync(STATE + '.tmp', JSON.stringify(s)); renameSync(STATE + '.tmp', STATE); };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const session = args[0] === '--session' ? args[1] : 'default';
const rest = args[0] === '--session' ? args.slice(2) : args;
const verb = rest.slice(0, 2).join(' ');
const out = v => console.log(JSON.stringify(v));
const die = (m, c = 1) => { console.error(m); process.exit(c); };
let s = load();
const live = p => s.procs[p] && alive(s.procs[p].pid) ? s.procs[p] : null;
if (session !== 'default') die('fake herdr: no session ' + session);
if (verb === 'session list') out({ sessions: [{ name: 'default', running: true, default: true }] });
else if (verb === 'agent list') {
  const agents = s.panes.filter(p => live(p.pane_id)).map(p => ({ pane_id: p.pane_id, agent: 'claude', name: s.names[p.pane_id] ?? null, agent_session: s.agentSession[p.pane_id] ? { agent: 'claude', kind: 'id', value: s.agentSession[p.pane_id] } : null }));
  out({ id: 'cli:agent:list', result: { agents } });
} else if (verb === 'api snapshot') {
  const panes = s.panes.map(p => ({ ...p, agent: live(p.pane_id) ? 'claude' : null, agent_status: live(p.pane_id) ? 'idle' : 'unknown' }));
  const agents = panes.filter(p => p.agent && s.names[p.pane_id]).map(p => ({ pane_id: p.pane_id, name: s.names[p.pane_id] }));
  out({ id: 1, result: { snapshot: { workspaces: s.workspaces, panes, agents } } });
} else if (verb === 'pane process-info') {
  const pane = rest[rest.indexOf('--pane') + 1], a = live(pane), rt = RUNTIME.split('/').pop();
  const procs = a ? [{ pid: a.pid, argv: a.argv, argv0: rt, name: rt, cmdline: a.argv.join(' ') }] : [{ pid: 999999, argv: ['-zsh'], argv0: '-zsh', name: 'zsh' }];
  out({ result: { process_info: { pane_id: pane, shell_pid: 999999, foreground_process_group_id: a ? a.pid : 999999, foreground_processes: procs } } });
} else if (verb === 'pane get') out({ result: { pane: { pane_id: rest[2], agent_session: s.agentSession[rest[2]] ? { agent: 'claude', kind: 'id', value: s.agentSession[rest[2]] } : null } } });
else if (verb === 'pane send-keys') { const a = live(rest[2]); if (rest[3] === 'ctrl+c' && a) process.kill(a.pid, 'SIGINT'); out({ ok: true }); }
else if (verb === 'pane read') process.stdout.write('fake viewport\\n');
else if (verb === 'agent start') {
  const name = rest[2], pane = rest[rest.indexOf('--pane') + 1], dd = rest.indexOf('--');
  const extra = dd === -1 ? [] : rest.slice(dd + 1);
  if (live(pane)) die(JSON.stringify({ error: { code: 'agent_pane_busy' } }));
  const argv = [AGENTS + '/claude', ...extra];
  const child = spawn(RUNTIME, argv, { detached: true, stdio: 'ignore' }); child.unref();
  const i = extra.indexOf('--resume');
  s.procs[pane] = { pid: child.pid, argv: [RUNTIME, ...argv] }; s.names[pane] = name; s.agentSession[pane] = i === -1 ? null : extra[i + 1];
  save(s); out({ result: { agent: { name, pane_id: pane } } });
} else if (verb === 'workspace close') {
  const id = rest[2];
  for (const p of s.panes.filter(p => p.workspace_id === id)) { const a = live(p.pane_id); if (a) process.kill(a.pid, 'SIGKILL'); }
  s.workspaces = s.workspaces.filter(w => w.workspace_id !== id); s.panes = s.panes.filter(p => p.workspace_id !== id);
  save(s); out({ ok: true });
} else die('fake herdr: unexpected ' + JSON.stringify(args), 8);
`);
  chmodSync(fake, 0o700);
  writeFileSync(join(bin, 'ghq'), `#!/bin/sh\n[ "$1" = root ] && echo ${JSON.stringify(ghqRoot)}\n`);
  chmodSync(join(bin, 'ghq'), 0o700);
  const W = (id, name) => ({ workspace_id: id, label: name, number: 1, agent_status: 'idle', focused: false, active_tab_id: `${id}:t1`, worktree: { checkout_path: wt[name], repo_name: 'demo-oracle', repo_root: repo, is_linked_worktree: true } });
  const P = (id, name) => ({ pane_id: id, workspace_id: id.split(':')[0], tab_id: `${id.split(':')[0]}:t1`, cwd: wt[name], focused: false });
  writeFileSync(stateFile, JSON.stringify({
    workspaces: [W('wA', 'feat-a'), W('wB', 'pair'), W('wC', 'killme'), W('wD', 'closer'), W('wE', 'shell')],
    panes: [P('wA:p1', 'feat-a'), P('wB:p1', 'pair'), P('wB:p2', 'pair'), P('wC:p1', 'killme'), P('wD:p1', 'closer'), P('wE:p1', 'shell')],
    procs: {}, names: {}, agentSession: {},
  }));
  const baseEnv = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, NO_COLOR: '1', GIT_CONFIG_NOSYSTEM: '1' };
  const startAgent = (pane, name, id) => execFileSync(fake, ['agent', 'start', name, '--kind', 'claude', '--pane', pane, '--', '--resume', id], { env: baseEnv });
  startAgent('wA:p1', 'feat-a-bot', 'feat-1'); startAgent('wB:p1', 'pair-left', 'left-1'); startAgent('wB:p2', 'pair-right', 'right-1');
  startAgent('wC:p1', 'kill-bot', 'kill-1'); startAgent('wD:p1', 'close-bot', 'close-1');
  const state = () => JSON.parse(readFileSync(stateFile, 'utf8'));
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  const READS = new Set(['session list', 'api snapshot', 'pane process-info', 'pane get', 'pane read', 'agent list']);
  const verbOf = a => (a[0] === '--session' ? a.slice(2) : a).slice(0, 2).join(' ');
  const mutationsSince = n => calls().slice(n).filter(a => !READS.has(verbOf(a)));
  const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

  // --- the server ---------------------------------------------------------------------
  const tokenFile = join(tmp, 'token');
  const token = 'lifecycle-smoke-token-0123456789';
  writeFileSync(tokenFile, token, { mode: 0o600 });
  const launch = async extra => {
    const env = { ...baseEnv };
    const child = spawn(runtime, [entry, 'serve', '--token-file', tokenFile, '--listen', '127.0.0.1:0', '--herdr', fake, '--data-dir', join(tmp, 'data'), ...extra], { env, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
    servers.push(child);
    let text = '';
    const url = await new Promise((done, fail) => {
      const t = setTimeout(() => fail(new Error('startup timed out: ' + text)), 10_000);
      child.stderr.on('data', d => { text += d; const m = text.match(/http:\/\/127\.0\.0\.1:\d+/); if (m) { clearTimeout(t); done(m[0]); } });
      child.once('exit', () => { clearTimeout(t); fail(new Error(text)); });
    });
    return { url, child };
  };
  const post = (url, path, body, { auth = true, origin, type = 'application/json' } = {}) => fetch(url + path, {
    method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': type, ...(auth ? { Authorization: `Bearer ${token}` } : {}), ...(origin ? { Origin: origin } : {}) },
  });
  const json = async res => ({ status: res.status, body: await res.json() });

  // --- 1. default: the route is off -------------------------------------------------
  {
    const { url, child } = await launch([]);
    let n = calls().length;
    eq((await post(url, '/api/lifecycle', { action: 'kill', target: 'wC:p1' }, { auth: false })).status, 401, 'no token: 401');
    const off = await json(await post(url, '/api/lifecycle', { action: 'kill', target: 'wC:p1' }));
    eq(off.status, 403, 'flag off: 403');
    ok(off.body.detail.includes('--allow-lifecycle') && off.body.error === 'lifecycle_disabled', JSON.stringify(off.body));
    eq(mutationsSince(n), [], 'flag off: herdr is not called');
    eq(calls().length, n, 'flag off: not even a read');
    child.kill('SIGTERM');
  }
  // the flag cannot ride on a tokenless demo
  {
    const r = spawn(runtime, [entry, 'serve', '--demo', '--allow-lifecycle'], { env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = ''; r.stderr.on('data', d => { err += d; }); r.stdout.on('data', d => { err += d; });
    const code = await new Promise(done => r.once('exit', done));
    ok(code !== 0 && err.includes('--allow-lifecycle needs the operator token'), `demo + lifecycle refused: ${err}`);
  }

  // --- 2. with --allow-lifecycle -------------------------------------------------------
  const { url, child } = await launch(['--allow-lifecycle']);
  const L = (body, opts) => post(url, '/api/lifecycle', body, opts);
  let n = calls().length;
  eq((await L({ action: 'kill', target: 'wC:p1' }, { auth: false })).status, 401, 'flag on, no token: 401');
  eq((await fetch(url + '/api/lifecycle', { headers: { Authorization: `Bearer ${token}` } })).status, 405, 'GET is not allowed');
  // a foreign page is refused exactly as /api/send refuses it
  const send = await json(await post(url, '/api/send', { target: 'wC:p1', text: 'hi' }, { origin: 'https://evil.example' }));
  const cross = await json(await L({ action: 'kill', target: 'wC:p1' }, { origin: 'https://evil.example' }));
  eq([cross.status, cross.body], [send.status, send.body], 'cross-origin: same refusal as /api/send');
  eq(cross.status, 403); eq(cross.body.error, 'origin_not_allowed');
  eq((await L('{"action":"kill","target":"wC:p1"}', { type: 'text/plain' })).status, 415, 'JSON only');
  eq((await L('{nope')).status, 400, 'bad JSON');
  eq((await L({ action: 'kill', target: 'wC:p1', extra: 1 })).status, 400, 'unknown key');
  eq((await L({ action: 'kill', target: 'wC:p1', force: 'yes' })).status, 400, 'force is a boolean');
  eq((await L({ action: 'kill' })).status, 400, 'target required');
  eq((await L({ target: 'wC:p1' })).status, 400, 'action required');
  eq((await L('x'.repeat(9000))).status, 400, 'body size cap');
  const bad = await json(await L({ action: 'explode', target: 'wC:p1' }));
  eq([bad.status, bad.body.error], [400, 'invalid_action'], 'unknown action');
  for (const action of ['sleep', 'stop']) {
    const r = await json(await L({ action, target: 'wC:p1' }));
    eq([r.status, r.body.error], [400, 'action_not_supported'], `${action} has no CLI verb`);
  }
  eq((await L({ action: 'kill', target: 'self' })).status, 400, 'self refused');
  eq((await L({ action: 'kill', target: '--force' })).status, 400, 'flag-shaped target refused');
  eq((await L({ action: 'kill', target: 'wC:p1', force: true })).status, 400, 'kill has no --force');
  eq(mutationsSince(n), [], 'refusals so far ran nothing');

  // never a substring, and ambiguity or absence runs nothing
  n = calls().length;
  for (const target of ['kill', 'feat', 'clos', 'wC']) {
    const r = await json(await L({ action: 'kill', target }));
    ok(r.status === 404 || r.status === 409, `substring '${target}' refused, got ${r.status} ${JSON.stringify(r.body)}`);
  }
  const amb = await json(await L({ action: 'kill', target: 'pair' }));
  eq(amb.status, 409, JSON.stringify(amb.body)); ok(amb.body.detail.includes('wB:p1') && amb.body.detail.includes('wB:p2'), amb.body.detail);
  eq((await json(await L({ action: 'restart', target: 'no-such-agent' }))).status, 404, 'unknown target');
  eq(mutationsSince(n), [], 'substring, ambiguous and unknown targets ran nothing');

  // kill: the CLI's ctrl+c loop, the pane stays
  const S = ['--session', 'default'];
  const killedPid = state().procs['wC:p1'].pid;
  n = calls().length;
  const killed = await json(await L({ action: 'kill', target: 'wC:p1' }, { origin: url }));
  eq(killed.status, 200, JSON.stringify(killed.body));
  eq([killed.body.ok, killed.body.action, killed.body.target, killed.body.result], [true, 'kill', 'wC:p1', 'done']);
  eq(mutationsSince(n), [[...S, 'pane', 'send-keys', 'wC:p1', 'ctrl+c'], [...S, 'pane', 'send-keys', 'wC:p1', 'ctrl+c']], 'kill sends the CLI ctrl+c');
  ok(!alive(killedPid), 'the killed agent is gone');

  // restart by exact worktree name: quit, then relaunch in the same pane under the same name with the pinned session
  const oldPid = state().procs['wA:p1'].pid;
  n = calls().length;
  const restarted = await json(await L({ action: 'restart', target: 'feat-a' }));
  eq(restarted.status, 200, JSON.stringify(restarted.body));
  eq(restarted.body.result, 'done');
  eq(mutationsSince(n), [
    [...S, 'pane', 'send-keys', 'wA:p1', 'ctrl+c'], [...S, 'pane', 'send-keys', 'wA:p1', 'ctrl+c'],
    [...S, 'agent', 'start', 'feat-a-bot', '--kind', 'claude', '--pane', 'wA:p1', '--timeout', '120000', '--', '--resume', 'feat-1'],
  ], 'restart quits and relaunches with the CLI argv');
  ok(!alive(oldPid) && alive(state().procs['wA:p1'].pid), 'restart replaced the process');

  // close: a live agent needs force, exactly as the CLI says
  n = calls().length;
  const held = await json(await L({ action: 'close', target: 'wD:p1' }));
  eq(held.status, 409, JSON.stringify(held.body)); ok(held.body.detail.includes('--force'), held.body.detail);
  eq(mutationsSince(n), [], 'close without --force ran nothing');
  const closed = await json(await L({ action: 'close', target: 'wD:p1', force: true }));
  eq(closed.status, 200, JSON.stringify(closed.body));
  eq(mutationsSince(n), [[...S, 'workspace', 'close', 'wD']], 'close --force closes the space');
  n = calls().length;
  eq((await json(await L({ action: 'close', target: 'wE:p1' }))).status, 200, 'a bare shell space closes without force');
  eq(mutationsSince(n), [[...S, 'workspace', 'close', 'wE']]);

  // every call is on the feed with action, target, result and origin
  const feed = (await (await fetch(url + '/api/feed', { headers: { Authorization: `Bearer ${token}` } })).json()).events.filter(e => e.route === 'lifecycle');
  const row = (text) => feed.find(e => e.text === text);
  ok(row('kill wC:p1')?.state === 'done' && row('kill wC:p1').from === `origin:${url}`, JSON.stringify(feed));
  ok(row('restart feat-a')?.state === 'done' && row('restart feat-a').from === 'origin:none');
  ok(row('close wD:p1 --force')?.state === 'done');
  ok(row('close wD:p1')?.state === 'failed' && row('kill pair')?.state === 'failed', 'refusals are recorded too');
  ok(feed.every(e => e.kind === 'lifecycle' && e.target), 'every record names its target');
  ok(!JSON.stringify(feed).includes(token), 'the token is never recorded');

  child.kill('SIGTERM');
  console.log(`PASS lifecycle serve: ${checks} checks (off by default, auth/origin as /api/send, kill/restart/close argv, substring/ambiguous/unknown refused, feed)`);
} finally {
  for (const s of servers) s.kill('SIGKILL');
  try { for (const p of Object.values(JSON.parse(readFileSync(stateFile, 'utf8')).procs)) { try { process.kill(p.pid, 'SIGKILL'); } catch {} } } catch {}
  rmSync(tmp, { recursive: true, force: true });
}
