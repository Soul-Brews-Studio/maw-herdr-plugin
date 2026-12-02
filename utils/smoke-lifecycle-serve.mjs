#!/usr/bin/env bun
// POST /api/lifecycle through the actual server process, against a FAKE herdr that
// records every argv and hosts fake agent processes. Never a real pane or session.
// The route runs the plugin's own CLI (restart, kill, close), so the herdr argv asserted
// here is what `maw herdr <verb>` sends, not something the server made up.
// Run: bun utils/smoke-lifecycle-serve.mjs    (MAW_LIFECYCLE_SERVE_ENTRY=<bundle> for the bundle)
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'maw-lifecycle-serve-')));
const runtime = process.execPath;
const entry = resolve(process.env.MAW_LIFECYCLE_SERVE_ENTRY || join(root, 'index.mjs'));
const stateFile = join(tmp, 'state.json'), log = join(tmp, 'calls.jsonl'), slowFile = join(tmp, 'slow-ms');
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
  // Extra spaces for the concurrency, timeout and shutdown cases: id wR<n>, one agent each, invented names.
  const EXTRA = ['aux1', 'aux2', 'aux3', 'aux4', 'aux5', 'lagger', 'sider', 'stopper', 'racer'];
  NAMES.push(...EXTRA);
  const wt = Object.fromEntries(NAMES.map(n => { const p = join(repo, 'wt', n); git('worktree', 'add', '-q', p, '-b', n); return [n, p]; }));
  const bin = join(tmp, 'bin'), agentsDir = join(tmp, 'agents'), home = join(tmp, 'home');
  for (const d of [bin, agentsDir, home]) mkdirSync(d, { recursive: true });
  // An agent ignores the first ctrl+c (mid-turn) and exits on the second.
  writeFileSync(join(agentsDir, 'claude'), `let n = 0; process.on('SIGINT', () => { if (++n >= 2) process.exit(0); }); setInterval(() => {}, 1 << 30);\n`);
  const fake = join(bin, 'herdr');
  writeFileSync(fake, `#!${runtime}
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const SLOW = ${JSON.stringify(slowFile)}, STATE = ${JSON.stringify(stateFile)}, AGENTS = ${JSON.stringify(agentsDir)}, RUNTIME = ${JSON.stringify(runtime)};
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
  const slow = existsSync(SLOW) ? readFileSync(SLOW, 'utf8').trim() : '';
  if (slow === 'die') process.kill(process.ppid, 'SIGKILL');   // the CLI that called this vanishes, as in a crash
  if (Number(slow) > 0) await new Promise(r => setTimeout(r, Number(slow)));
  const id = rest[2];
  for (const p of s.panes.filter(p => p.workspace_id === id)) { const a = live(p.pane_id); if (a) process.kill(a.pid, 'SIGKILL'); }
  s.workspaces = s.workspaces.filter(w => w.workspace_id !== id); s.panes = s.panes.filter(p => p.workspace_id !== id);
  save(s); out({ ok: true });
} else die('fake herdr: unexpected ' + JSON.stringify(args), 8);
`);
  chmodSync(fake, 0o700);
  writeFileSync(join(bin, 'ghq'), `#!/bin/sh\n[ "$1" = root ] && echo ${JSON.stringify(ghqRoot)}\n`);
  chmodSync(join(bin, 'ghq'), 0o700);
  const rid = n => 'wR' + (EXTRA.indexOf(n) + 1);
  const W = (id, name) => ({ workspace_id: id, label: name, number: 1, agent_status: 'idle', focused: false, active_tab_id: `${id}:t1`, worktree: { checkout_path: wt[name], repo_name: 'demo-oracle', repo_root: repo, is_linked_worktree: true } });
  const P = (id, name) => ({ pane_id: id, workspace_id: id.split(':')[0], tab_id: `${id.split(':')[0]}:t1`, cwd: wt[name], focused: false });
  writeFileSync(stateFile, JSON.stringify({
    workspaces: [W('wA', 'feat-a'), W('wB', 'pair'), W('wC', 'killme'), W('wD', 'closer'), W('wE', 'shell'), ...EXTRA.map(n => W(rid(n), n))],
    panes: [P('wA:p1', 'feat-a'), P('wB:p1', 'pair'), P('wB:p2', 'pair'), P('wC:p1', 'killme'), P('wD:p1', 'closer'), P('wE:p1', 'shell'), ...EXTRA.map(n => P(rid(n) + ':p1', n))],
    procs: {}, names: {}, agentSession: {},
  }));
  const baseEnv = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, NO_COLOR: '1', GIT_CONFIG_NOSYSTEM: '1' };
  const startAgent = (pane, name, id) => execFileSync(fake, ['agent', 'start', name, '--kind', 'claude', '--pane', pane, '--', '--resume', id], { env: baseEnv });
  startAgent('wA:p1', 'feat-a-bot', 'feat-1'); startAgent('wB:p1', 'pair-left', 'left-1'); startAgent('wB:p2', 'pair-right', 'right-1');
  startAgent('wC:p1', 'kill-bot', 'kill-1'); startAgent('wD:p1', 'close-bot', 'close-1');
  for (const n of EXTRA) startAgent(rid(n) + ':p1', n + '-bot', n + '-1');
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
  const launch = async (extra, more = {}, script = entry) => {
    const env = { ...baseEnv, ...more };
    const child = spawn(runtime, [script, 'serve', '--token-file', tokenFile, '--listen', '127.0.0.1:0', '--herdr', fake, '--data-dir', join(tmp, 'data'), ...extra], { env, cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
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

  // --- hardening: refused targets, safe feed text --------------------------------------
  n = calls().length;
  for (const target of ['.', '..', '~', './x', '../x', '~/x', 'a"b', "a'b", 'a`b', 'a\\b', '<img src=x onerror=alert(1)>', 'a&b']) {
    const r = await json(await L({ action: 'kill', target }));
    eq([r.status, r.body.error], [400, 'invalid_target'], `target ${JSON.stringify(target)} is refused before anything runs`);
    ok(!JSON.stringify(r.body).includes(target) || !/[<>"'`\\&]/.test(target), 'a refused target is not echoed back');
  }
  const wrongAction = await json(await L({ action: 'explode<b>x</b>', target: 'wC:p1' }));
  eq([wrongAction.status, wrongAction.body.error], [400, 'invalid_action']);
  eq(calls().length, n, 'refused targets did not even query herdr');
  {
    const feedNow = (await (await fetch(url + '/api/feed', { headers: { Authorization: `Bearer ${token}` } })).json()).events.filter(e => e.route === 'lifecycle');
    const unsafe = feedNow.filter(e => [e.text, e.target, e.from, e.error ?? ''].some(v => /[<>"'`\\&]/.test(v.replace(/^origin:/, '').replace(/\w+:\/\/[\w.:-]+/, ''))));
    eq(unsafe, [], 'no lifecycle feed record carries markup, quotes or backslashes');
    ok(feedNow.some(e => e.target === '(refused target)') && feedNow.some(e => e.text.startsWith('(refused action) ')), 'refusals are recorded under a safe placeholder');
  }

  // --- hardening: the CLI entry does not come from process.argv[1] --------------------
  {
    const host = join(tmp, 'host-wrapper.mjs');   // a launcher that serves but is NOT the plugin CLI
    writeFileSync(host, `if (process.argv[2] !== 'serve') { console.error('host wrapper: not the plugin CLI'); process.exit(3); }\nawait import(${JSON.stringify(entry)});\n`);
    const w = await launch(['--allow-lifecycle'], {}, host);
    const pid = state().procs[`${rid('aux1')}:p1`].pid;
    const r = await json(await post(w.url, '/api/lifecycle', { action: 'kill', target: `${rid('aux1')}:p1` }));
    eq([r.status, r.body.result], [200, 'done'], `served from a wrapper script: ${JSON.stringify(r.body)}`);
    ok(!alive(pid), 'the CLI ran from the module location, not from the wrapper');
    w.child.kill('SIGTERM');
  }

  // --- hardening: --herdr is the binary the lifecycle route uses ---------------------------
  {
    const decoyDir = join(tmp, 'decoy'), decoyLog = join(tmp, 'decoy.log');
    mkdirSync(decoyDir);
    writeFileSync(join(decoyDir, 'herdr'), `#!/bin/sh\necho "$@" >> ${decoyLog}\nexit 9\n`);
    chmodSync(join(decoyDir, 'herdr'), 0o700);
    const d = await launch(['--allow-lifecycle'], { PATH: `${decoyDir}:${bin}:/usr/bin:/bin` });
    const pane = `${rid('sider')}:p1`, pid = state().procs[pane].pid;
    const r = await json(await post(d.url, '/api/lifecycle', { action: 'kill', target: pane }));
    eq([r.status, r.body.result], [200, 'done'], `a decoy herdr first on PATH must lose to --herdr: ${JSON.stringify(r.body)}`);
    ok(!alive(pid), 'the agent was stopped through the --herdr binary');
    let decoyCalls = ''; try { decoyCalls = readFileSync(decoyLog, 'utf8'); } catch {}
    eq(decoyCalls, '', 'the decoy herdr on PATH was never run');
    d.child.kill('SIGTERM');
  }

  // --- hardening: one action per space, a cap on children, children die with the server -------
  const closing = `${tmp}/.*herdr --session default workspace close`;   // this run's herdr only (it runs as the shim link or the fake)
  const settle = async () => { for (let i = 0; i < 150; i++) { try { execFileSync('pgrep', ['-f', closing], { stdio: 'ignore' }); } catch { return; } await sleep(100); } };
  const running = pattern => { try { execFileSync('pgrep', ['-f', pattern], { stdio: 'ignore' }); return true; } catch { return false; } };
  const slowBody = target => ({ action: 'close', target, force: true });
  writeFileSync(slowFile, '3000');
  {
    const b = await launch(['--allow-lifecycle'], { MAW_TEST: '1', MAW_TEST_LIFECYCLE_RESPONSE_MS: '400', MAW_TEST_LIFECYCLE_CHILD_MS: '60000' });
    const B = body => post(b.url, '/api/lifecycle', body);
    const racer = `${rid('racer')}:p1`;
    const first = await json(await B(slowBody(racer)));
    eq([first.status, first.body.result], [200, 'running'], `a slow action answers 'running': ${JSON.stringify(first.body)}`);
    const twice = await json(await B(slowBody(racer)));
    eq([twice.status, twice.body.error], [409, 'lifecycle_busy'], 'a second request for the same space is busy');
    const other = await json(await B({ action: 'kill', target: racer }));
    eq([other.status, other.body.error], [409, 'lifecycle_busy'], 'a different action on the same space is busy too');
    eq(calls().filter(a => verbOf(a) === 'workspace close' && a.includes(rid('racer'))).length, 1, 'the busy requests ran nothing: herdr saw one close of the space');
    for (const name of ['aux2', 'aux3', 'aux4']) {
      const r = await json(await B(slowBody(`${rid(name)}:p1`)));
      eq([r.status, r.body.result], [200, 'running'], `${name} runs alongside (4 children is the cap)`);
    }
    const capped = await json(await B(slowBody(`${rid('aux5')}:p1`)));
    eq([capped.status, capped.body.error], [429, 'lifecycle_capacity'], 'the fifth child is refused');
    ok(running(`close ${racer} --session default --force`), 'the CLI child is running before shutdown');
    b.child.kill('SIGTERM');
    await new Promise(done => b.child.once('exit', done));
    await sleep(700);
    ok(!running(`close ${racer} --session default --force`), 'the CLI child was killed when the server shut down');
    ok(!running(closing), 'the herdr processes the CLI started died with the server');
    await settle();
  }

  // --- hardening: the 'running' path's late result, timeouts and crashes -----------------------
  {
    const c = await launch(['--allow-lifecycle'], { MAW_TEST: '1', MAW_TEST_LIFECYCLE_RESPONSE_MS: '300', MAW_TEST_LIFECYCLE_CHILD_MS: '1500' });
    const lag = `${rid('lagger')}:p1`;
    const r = await json(await post(c.url, '/api/lifecycle', slowBody(lag)));
    eq([r.status, r.body.result], [200, 'running']);
    await sleep(2200);
    const lateFeed = (await (await fetch(c.url + '/api/feed', { headers: { Authorization: `Bearer ${token}` } })).json()).events.filter(e => e.route === 'lifecycle');
    ok(lateFeed.some(e => e.state === 'running') && lateFeed.some(e => e.state === 'failed' && (e.error ?? '').startsWith('lifecycle_timeout')), `the late outcome reaches the feed: ${JSON.stringify(lateFeed)}`);
    const again = await json(await post(c.url, '/api/lifecycle', slowBody(lag)));
    ok(again.status !== 409 || again.body.error !== 'lifecycle_busy', 'the space is free again once the child ended');
    c.child.kill('SIGTERM');
    await settle();
    writeFileSync(slowFile, '');
  }
  {
    writeFileSync(slowFile, '3000');
    const t = await launch(['--allow-lifecycle'], { MAW_TEST: '1', MAW_TEST_LIFECYCLE_RESPONSE_MS: '6000', MAW_TEST_LIFECYCLE_CHILD_MS: '800' });
    const T = body => post(t.url, '/api/lifecycle', body);
    const started = Date.now();
    const slow = await json(await T(slowBody(`${rid('stopper')}:p1`)));
    eq([slow.status, slow.body.error], [504, 'lifecycle_timeout'], `a CLI past its limit is a 504: ${JSON.stringify(slow.body)}`);
    ok(Date.now() - started < 4000, 'the 504 came at the child limit, not at the response budget');
    ok(!running(closing), 'the herdr the CLI started was stopped with it, and the lock was released only after');
    ok(state().workspaces.some(w => w.workspace_id === rid('stopper')), 'the timed-out close never completed');
    await settle();
    writeFileSync(slowFile, 'die');
    const crash = await json(await T(slowBody(`${rid('aux5')}:p1`)));
    eq([crash.status, crash.body.error], [502, 'lifecycle_failed'], `a CLI that dies on a signal is a 502: ${JSON.stringify(crash.body)}`);
    await settle();
    // a fast action leaves no response timer behind: the server exits at once on SIGTERM
    writeFileSync(slowFile, '');
    const fast = await json(await T({ action: 'close', target: `${rid('lagger')}:p1`, force: true }));
    ok(fast.status === 200 || fast.status === 404 || fast.status === 409, `fast action answered ${fast.status}`);
    const stopped = Date.now();
    t.child.kill('SIGTERM');
    await new Promise(done => t.child.once('exit', done));
    ok(Date.now() - stopped < 3000, `the server exited promptly after a fast action (${Date.now() - stopped} ms)`);
  }

  // --- round 2: odd characters and long targets never reach the feed -----------------------
  for (const target of ['a‮b', 'a⁦b', 'a b', 'a​b', '﻿a', 'a\ud800b', '\udc00']) {
    const r = await json(await L(`{"action":"kill","target":${JSON.stringify(target).replace(/[\ud800-\udfff]/g, c => '\\u' + c.charCodeAt(0).toString(16))}}`));
    eq([r.status, r.body.error], [400, 'invalid_target'], `target ${JSON.stringify(target)} (bidi, separator, zero-width or lone surrogate) is refused`);
  }
  {
    const long = 'x'.repeat(1000);
    eq((await json(await L({ action: 'kill', target: long }))).status, 404, 'a long unknown target is refused by the resolver');
    const feedLong = (await (await fetch(url + '/api/feed', { headers: { Authorization: `Bearer ${token}` } })).json()).events.filter(e => e.route === 'lifecycle');
    ok(feedLong.every(e => [...e.target].length <= 120 && [...e.text].length <= 140), 'the feed records at most about 120 characters of a target');
    ok(feedLong.some(e => e.target.startsWith('xxxx')), 'the long target was recorded, shortened');
  }

  // --- round 2: limits, spawn failure, the herdr shim (direct, no server) --------------------------
  const src = f => join(root, 'src', 'serve', 'bun', f);
  const tryImport = async f => { try { return await import(src(f)); } catch { return null; } };
  {
    const { lifecycleLimits } = await tryImport('mod.lifecycleLimits.ts');
    const saved = { ...process.env };
    try {
      delete process.env.MAW_TEST; process.env.MAW_TEST_LIFECYCLE_RESPONSE_MS = '1'; process.env.MAW_TEST_LIFECYCLE_CHILD_MS = '5';
      eq([lifecycleLimits().responseMs, lifecycleLimits().childMs], [12_000, 180_000], 'the overrides are ignored without MAW_TEST=1');
      process.env.MAW_TEST = '1'; process.env.MAW_TEST_LIFECYCLE_RESPONSE_MS = '5000'; process.env.MAW_TEST_LIFECYCLE_CHILD_MS = '7000';
      eq([lifecycleLimits().responseMs, lifecycleLimits().childMs], [5000, 7000], 'the overrides apply with MAW_TEST=1');
      for (const bad of ['4000000000', '2147483648', '0', '-5', '1.5', 'abc']) {
        process.env.MAW_TEST_LIFECYCLE_RESPONSE_MS = bad;
        eq(lifecycleLimits().responseMs, 12_000, `override ${bad} falls back to the default`);
      }
      process.env.MAW_TEST_LIFECYCLE_RESPONSE_MS = '2147483647';
      eq(lifecycleLimits().responseMs, 2147483647, 'the largest legal timer value is accepted');
    } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
  }
  {
    const mod = await tryImport('mod.runLifecycleCLI.ts');
    const r = await mod.runLifecycleCLI(['kill', 'a\0b'], 5000).catch(e => ({ rejected: String(e) }));
    ok(r.spawnFailed === true && r.code === null, `a spawn that throws resolves as a spawn failure: ${JSON.stringify(r)}`);
  }
  {
    const shimMod = await tryImport('mod.installHerdrShim.ts'), removeMod = await tryImport('mod.removeHerdrShim.ts');
    ok(shimMod && removeMod, 'installHerdrShim and removeHerdrShim exist');
    const { installHerdrShim } = shimMod, removeHerdrShim = removeMod?.removeHerdrShim ?? (() => {});
    const { lstatSync, readlinkSync, readdirSync, symlinkSync, mkdirSync: mk, writeFileSync: wf, chmodSync: cm } = await import('node:fs');
    const sd = join(tmp, 'shimdata'); mk(sd);
    const bins = ['one', 'two'].map(n => { const p = join(tmp, `herdr-${n}`); wf(p, '#!/bin/sh\n'); cm(p, 0o755); return p; });
    const savedPath = process.env.PATH, savedCwd = process.cwd();
    try {
      // two servers on one data dir: separate private directories, neither overwrites the other
      const a = installHerdrShim(bins[0], sd), b = installHerdrShim(bins[1], sd);
      ok(a !== b && readlinkSync(join(a, 'herdr')) === bins[0] && readlinkSync(join(b, 'herdr')) === bins[1], 'two shims on one data dir do not overwrite each other');
      eq((lstatSync(a).mode & 0o077), 0, 'the shim directory is private (0700)');
      removeHerdrShim(a);
      eq(readdirSync(sd).filter(n => n.startsWith('lifecycle-bin-')).length, 1, 'removeHerdrShim removes only its own directory');
      removeHerdrShim(b);
      eq(readdirSync(sd), [], 'nothing is left behind');
      // a stale directory of a dead process is swept; a live one and an odd one are not
      const stale = join(sd, 'lifecycle-bin-2147483000-abcdef'), live = join(sd, `lifecycle-bin-${process.pid}-abcdef`), odd = join(sd, 'lifecycle-bin-2147483001-abcdef');
      for (const d of [stale, live, odd]) { mk(d); symlinkSync(bins[0], join(d, 'herdr')); }
      wf(join(odd, 'note'), 'x');
      const c = installHerdrShim(bins[0], sd);
      eq([lstatSync(stale, { throwIfNoEntry: false }) === undefined, lstatSync(live, { throwIfNoEntry: false }) !== undefined, lstatSync(odd, { throwIfNoEntry: false }) !== undefined], [true, true, true], 'stale shim dirs of dead pids are swept, live and odd ones are left');
      removeHerdrShim(c);
      // a directory is not a binary
      let msg = ''; try { installHerdrShim(join(tmp, 'agents'), sd); } catch (e) { msg = e.message; }
      ok(msg.includes('not an executable file'), '--herdr naming a directory is refused');
      eq(msg.split('\n').pop().trim().startsWith('maw herdr serve --herdr "$(command -v herdr)"'), true, 'the startup error ends with a copy-pasteable command');
      // a relative PATH entry plus a bare name gives an absolute link
      process.chdir(tmp); mk(join(tmp, 'relbin'), { recursive: true }); wf(join(tmp, 'relbin', 'herdr-rel'), '#!/bin/sh\n'); cm(join(tmp, 'relbin', 'herdr-rel'), 0o755);
      process.env.PATH = 'relbin';
      const d = installHerdrShim('herdr-rel', sd);
      process.chdir(savedCwd);
      ok(readlinkSync(join(d, 'herdr')).startsWith('/'), `the link target is absolute: ${readlinkSync(join(d, 'herdr'))}`);
      removeHerdrShim(d);
    } finally { process.chdir(savedCwd); process.env.PATH = savedPath; }
  }

  // --- round 2: a real server has a private shim dir that goes away with it ------------------------------
  {
    const listShims = () => readdirSync(join(tmp, 'data')).filter(n => n.startsWith('lifecycle-bin-'));
    const before = listShims().length;
    const s1 = await launch(['--allow-lifecycle']), s2 = await launch(['--allow-lifecycle']);
    eq(listShims().length - before, 2, 'each server has its own shim directory under the shared data dir');
    s1.child.kill('SIGTERM'); await new Promise(done => s1.child.once('exit', done));
    eq(listShims().length - before, 1, 'a stopped server removed its shim directory, the other kept its own');
    const r = await json(await post(s2.url, '/api/lifecycle', { action: 'kill', target: 'no-such-agent-here' }));
    eq(r.status, 404, 'the surviving server still resolves through its shim');
    s2.child.kill('SIGTERM'); await new Promise(done => s2.child.once('exit', done));
    eq(listShims().length, before, 'no shim directory is left after both servers stop');
    // round 3: a start that fails after the shim was made (the port is taken) leaves no shim directory
    const { createServer } = await import('node:net');
    const holder = createServer(); await new Promise(done => holder.listen(0, '127.0.0.1', done));
    const failed = spawn(runtime, [entry, 'serve', '--token-file', tokenFile, '--listen', `127.0.0.1:${holder.address().port}`, '--herdr', fake, '--data-dir', join(tmp, 'data'), '--allow-lifecycle'], { env: baseEnv, cwd: tmp, stdio: 'ignore' });
    const code = await new Promise(done => failed.once('exit', done));
    holder.close();
    ok(code !== 0, 'a server whose port is taken exits non-zero');
    eq(listShims().length, before, 'a failed start leaves no shim directory');
  }

  child.kill('SIGTERM');
  console.log(`PASS lifecycle serve: ${checks} checks (off by default, auth/origin as /api/send, kill/restart/close argv, substring/ambiguous/unknown refused, feed, busy/capacity/shutdown/timeout/crash, --herdr, entry path)`);
} finally {
  for (const s of servers) s.kill('SIGKILL');
  try { for (const p of Object.values(JSON.parse(readFileSync(stateFile, 'utf8')).procs)) { try { process.kill(p.pid, 'SIGKILL'); } catch {} } } catch {}
  rmSync(tmp, { recursive: true, force: true });
}
