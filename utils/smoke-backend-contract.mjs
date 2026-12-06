// The backend contract (MAW_BACKEND_CONTRACT=1), through the real CLI process against a FAKE herdr first on PATH.
// No real herdr, no real machine, a temp HOME. Run: node utils/smoke-backend-contract.mjs   (MAW_CONTRACT_ENTRY overrides index.mjs)
// SMOKE_KEEP_GOING=1 lists every failing check instead of stopping at the first.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = process.env.MAW_CONTRACT_ENTRY || join(root, 'index.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'maw-backend-contract-'));
let checks = 0;
const failures = [];
const ok = (cond, msg) => {
  checks++;
  if (process.env.SMOKE_KEEP_GOING) { if (!cond) failures.push(String(msg).split('\n')[0].slice(0, 160)); return; }
  assert.ok(cond, msg);
};

const ESC = '\x1b';
const hostile = `evil${ESC}[31m${ESC}]0;pwned\x07‮gnp.exe​`;
const snap = {
  workspaces: [
    { workspace_id: 'w1', label: 'alpha' },
    { workspace_id: 'w2', label: 'twin-a' },
    { workspace_id: 'w3', label: 'twin-b' },
    { workspace_id: 'w4', label: hostile },
    { workspace_id: 'w5', label: 'plain-shell' },
  ],
  tabs: [],
  agents: [{ pane_id: 'w1:p1', name: 'neo' }, { pane_id: 'w4:p1', name: hostile }],
  panes: [
    { pane_id: 'w1:p1', workspace_id: 'w1', agent: 'claude', agent_status: 'idle', cwd: '/srv/code/alpha' },
    { pane_id: 'w2:p1', workspace_id: 'w2', agent: 'codex', agent_status: 'working', cwd: '/srv/code/twin-a' },
    { pane_id: 'w3:p1', workspace_id: 'w3', agent: 'claude', agent_status: 'idle', cwd: '/srv/code/twin-b' },
    { pane_id: 'w4:p1', workspace_id: 'w4', agent: 'claude', agent_status: 'idle', cwd: `/srv/${hostile}` },
    { pane_id: 'w5:p1', workspace_id: 'w5', agent: null, cwd: '/srv/code/shell' },
  ],
};
const machineAgents = {
  boxc: [
    { pane_id: 'w9:p9', terminal_title_stripped: 'solo', workspace_id: 'w9', cwd: '/x/solo', agent_status: 'working' },
    { pane_id: 'w9:p8', terminal_title_stripped: `ctl${ESC}[31m${ESC}]0;x\x07name`, workspace_id: 'w9', cwd: '/x/ctl', agent_status: 'idle' },
  ],
};

const bin = join(tmp, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'herdr'), `#!${process.execPath}
const argv = process.argv.slice(2);
const snap = ${JSON.stringify(snap)};
const machineAgents = ${JSON.stringify(machineAgents)};
const j = o => console.log(JSON.stringify(o));
if (argv.join(' ') === 'machine list') console.log('id1\\tboxc\\tu@h\\tdefault\\tenabled\\nid2\\tboxd\\tu@h\\tdefault\\tenabled');
else if (argv[0] === '--machine') {
  const m = argv[1], verb = argv.slice(2, 4).join(' ');
  if (m === 'boxd') { console.error('fake: connection refused'); process.exit(255); }
  else if (verb === 'agent list') j({ result: { agents: machineAgents[m] ?? [] } });
  else { console.error('fake: unexpected ' + argv.join(' ')); process.exit(2); }
} else if (argv.join(' ') === 'session list --json') j({ sessions: [{ name: 's1', running: true, default: true }] });
else if (argv.slice(0, 4).join(' ') === '--session s1 api snapshot') j({ result: { snapshot: snap } });
else { console.error('fake: unexpected ' + argv.join(' ')); process.exit(2); }
`);
chmodSync(join(bin, 'herdr'), 0o755);

const maw = (args, env = {}) => {
  const r = spawnSync(process.execPath, [entry, ...args], {
    encoding: 'utf8', timeout: 60_000,
    env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: tmp, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
const C = { MAW_BACKEND_CONTRACT: '1' };
/** stdout must be exactly one JSON document and nothing else. */
const one = out => { try { const v = JSON.parse(out); return out.trim() === out.replace(/\n$/, '') && out.endsWith('\n') ? v : undefined; } catch { return undefined; } };
// no escape, control, bidi or zero-width character anywhere on stdout
const dirty = s => /[\x00-\x08\x0b-\x1f\x7f-\x9f‪-‮​-‏]/.test(s.replace(/\n$/, ''));

// a fake federation node on loopback (own process: spawnSync blocks this one)
const fed = spawn(process.execPath, ['-e', `
const body = JSON.stringify({ node: 'hub1', members: [{ pane: 'wH:p1', handle: 'hubagent' }], peers: [{ name: 'peer1' }], peerMembers: { peer1: [{ pane: 'wP:p2', handle: 'peeragent' }] }, relayed: { peer1: { via: 'hub1' } } });
const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(body, { headers: { 'content-type': 'application/json' } }) });
console.log(s.port);
`], { stdio: ['ignore', 'pipe', 'inherit'] });
const fedPort = await new Promise(res => fed.stdout.once('data', d => res(String(d).trim())));
process.on('exit', () => fed.kill());
const F = { ...C, HERDR_FED_URL: `http://127.0.0.1:${fedPort}` };
let fr = maw(['resolve', 'peer1:peeragent', '--json'], F);
ok(fr.code === 0 && fr.out === JSON.stringify({ matches: [{ id: 'peer1/wP:p2', name: 'peeragent', node: 'peer1', pane: 'wP:p2', via: 'hub1' }] }) + '\n', `fleet hit: ${fr.out} ${fr.err}`);
fr = maw(['resolve', 'hub1:wH:p1', '--json'], F);
ok(one(fr.out)?.matches?.[0]?.id === 'hub1/wH:p1' && one(fr.out).matches[0].name === 'hubagent' && !('via' in one(fr.out).matches[0]), `fleet hit on the node itself: ${fr.out}`);
fr = maw(['resolve', 'unknownnode:x', '--json'], F);
ok(fr.code === 0 && fr.out === '{"matches":[]}\n', `a prefix that is no node falls through to local: ${fr.out} ${fr.err}`);
fr = maw(['resolve', 'neo', '--json'], F);
ok(one(fr.out)?.matches?.[0]?.id === 's1/w1:p1', `a plain target never asks the federation: ${fr.out}`);
// configured but nothing listening: hey falls through to local (and the machine fallback), so does resolve
fr = maw(['resolve', 'boxc:solo', '--json'], { ...C, HERDR_FED_URL: 'http://127.0.0.1:9' });
ok(fr.code === 0 && one(fr.out)?.matches?.[0]?.id === 'boxc/w9:p9', `federation unreachable falls through: ${fr.out} ${fr.err}`);
ok(!dirty(fr.out) && !dirty(maw(['resolve', 'peer1:peeragent', '--json'], F).out), 'fleet rows carry no control characters');

// ls: the contract shape
for (const args of [['ls', '--json'], ['ls', '--agents', '--json']]) {
  const r = maw(args, C);
  const v = one(r.out);
  ok(r.code === 0 && Array.isArray(v), `${args.join(' ')} contract: a JSON list on stdout: ${r.out.slice(0, 200)} ${r.err}`);
  ok(Array.isArray(v) && v.length === 4 && v.every(x => typeof x.id === 'string' && x.id && typeof x.name === 'string'), `${args.join(' ')} contract: 4 agent panes (the bare shell is not one), each with id and name`);
  ok(Array.isArray(v) && v.every(x => ['id', 'name', 'session', 'pane', 'workspace', 'kind', 'status', 'cwd'].every(k => typeof x[k] === 'string')), `${args.join(' ')} contract: every field is a string`);
  const alpha = Array.isArray(v) ? v.find(x => x.pane === 'w1:p1') : null;
  ok(JSON.stringify(alpha) === JSON.stringify({ id: 's1/w1:p1', name: 'neo', session: 's1', pane: 'w1:p1', workspace: 'alpha', kind: 'claude', status: 'idle', cwd: '/srv/code/alpha' }), `ls row: ${JSON.stringify(alpha)}`);
  const noName = Array.isArray(v) ? v.find(x => x.pane === 'w2:p1') : null;
  ok(noName?.name === 'twin-a', `name falls back to the workspace: ${JSON.stringify(noName)}`);
  ok(!dirty(r.out), `${args.join(' ')} contract: no control characters on stdout`);
}
let r = maw(['ls', '--json'], C);
ok(JSON.parse(r.out)?.find?.(x => x.pane === 'w4:p1')?.name === 'evilgnp.exe', `hostile agent name is cleaned: ${r.out.slice(0, 300)}`);

// ls: without the variable the output is what it always was
r = maw(['ls', '--agents', '--json']);
const expectedAgents = snap.panes.filter(p => p.agent).map(p => {
  const space = snap.workspaces.find(w => w.workspace_id === p.workspace_id);
  return { session: 's1', pane: p.pane_id, agent: p.agent, name: snap.agents.find(a => a.pane_id === p.pane_id)?.name ?? null, status: p.agent_status, workspace: space.label, tabLabel: null, focused: false, cwd: p.cwd };
});
ok(r.code === 0 && r.out === JSON.stringify({ command: 'ls', mode: 'agents', scope: 'herdr', json: true, agents: expectedAgents }) + '\n', `plain ls --agents --json unchanged: ${r.out.slice(0, 300)}`);
const plain = maw(["ls", "--json"]);
ok(plain.code === 0 && !Array.isArray(JSON.parse(plain.out)), `plain ls --json is not the contract list: ${plain.out.slice(0, 200)}`);
ok(maw(['ls', '--json'], { MAW_BACKEND_CONTRACT: '0' }).out === plain.out && maw(['ls', '--json'], { MAW_BACKEND_CONTRACT: 'true' }).out === plain.out, 'only the value 1 switches contract mode on');
r = maw(['ls', '--agents'], C);
ok(r.code === 0 && r.out.includes('agent pane') && !r.out.startsWith('['), `human ls --agents (no --json) keeps its text even in contract mode: ${r.out.slice(0, 100)}`);

// resolve: a hit
r = maw(['resolve', 'neo', '--json'], C);
let v = one(r.out);
ok(r.code === 0 && Array.isArray(v?.matches) && v.matches.length === 1, `resolve hit: ${r.out} ${r.err}`);
ok(JSON.stringify(v?.matches?.[0]) === JSON.stringify({ id: 's1/w1:p1', name: 'neo', session: 's1', pane: 'w1:p1', kind: 'claude', status: 'idle', cwd: '/srv/code/alpha' }), `resolve hit row: ${r.out}`);
r = maw(['resolve', 'w2:p1', '--json'], C);
ok(one(r.out)?.matches?.[0]?.id === 's1/w2:p1', `resolve by pane id: ${r.out}`);
// a miss
r = maw(['resolve', 'nobody-here', '--json'], C);
ok(r.code === 0 && r.out === '{"matches":[]}\n', `resolve miss: code ${r.code} out ${r.out} err ${r.err}`);
// a path with no live pane (a closed worktree)
r = maw(['resolve', join(tmp, 'closed-worktree'), '--json'], C);
ok(r.code === 0 && r.out === '{"matches":[]}\n', `resolve closed worktree: code ${r.code} out ${r.out} err ${r.err}`);
// ambiguous: every candidate
r = maw(['resolve', 'twin', '--json'], C);
v = one(r.out);
ok(r.code === 0 && v?.matches?.length === 2 && v.matches.map(m => m.pane).sort().join() === 'w2:p1,w3:p1', `resolve ambiguous lists both panes: ${r.out} ${r.err}`);
// remote
r = maw(['resolve', 'boxc:solo', '--json'], C);
ok(r.code === 0 && r.out === JSON.stringify({ matches: [{ id: 'boxc/w9:p9', name: 'solo', machine: 'boxc', pane: 'w9:p9' }] }) + '\n', `resolve remote hit: ${r.out} ${r.err}`);
r = maw(['resolve', 'boxc:nobody', '--json'], C);
ok(r.code === 0 && r.out === '{"matches":[]}\n', `resolve remote miss: ${r.out} ${r.err}`);
r = maw(['resolve', 'boxd:anything', '--json'], C);
ok(r.code !== 0 && r.out === '' && r.err.trim().split('\n').length === 1 && r.err.includes('boxd'), `resolve remote lookup failure: code ${r.code} out ${r.out} err ${r.err}`);
r = maw(['resolve', 'boxc:solo', '--json'], { ...C, MAW_HERDR_MACHINE_TIMEOUT_MS: '300', PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` });
// missing target
r = maw(['resolve', '--json'], C);
ok(r.code === 2 && r.out === '' && r.err.includes('resolve'), `resolve without a target: code ${r.code} out ${r.out} err ${r.err}`);
// control characters never reach stdout
r = maw(['resolve', 'boxc:ctl', '--json'], C);
ok(!dirty(r.out) && one(r.out)?.matches?.[0]?.name === 'ctlname', `remote title is cleaned: ${JSON.stringify(r.out)}`);
r = maw(['resolve', 'w4:p1', '--json'], C);
ok(!dirty(r.out) && one(r.out)?.matches?.[0]?.name === 'evilgnp.exe' && !r.out.includes('pwned'), `local name is cleaned: ${JSON.stringify(r.out)}`);
// without the variable resolve keeps its own shape
r = maw(['resolve', 'neo', '--json']);
ok(!r.out.includes('"matches"'), `plain resolve --json keeps its own shape (no matches list): ${r.out.slice(0, 200)}`);

if (failures.length) { console.log(failures.map(f => 'FAIL ' + f).join('\n')); console.log(`${failures.length} failing of ${checks}`); fed.kill(); process.exit(1); }
console.log(`PASS smoke-backend-contract (${checks} checks)`);
fed.kill();
process.exit(0);
