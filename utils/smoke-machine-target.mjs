// hey/peek `<machine>:<target>` (#138), through the real CLI process against a FAKE herdr.
// The fake is first on PATH, answers `machine list`, `--machine X agent list|prompt|read` and a
// tiny local snapshot, and records every argv (one JSON line each) to a file. No real herdr,
// no real machine. Run: node utils/smoke-machine-target.mjs   (MAW_MACHINE_ENTRY overrides index.mjs)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = process.env.MAW_MACHINE_ENTRY || join(root, 'index.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'maw-machine-target-'));
const log = join(tmp, 'argv.jsonl');
writeFileSync(log, '');
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

const ESC = '\x1b';
const agents = {
  'boxb-teamx': [
    { pane_id: 'w1:p1', terminal_title_stripped: 'neo-oracle', workspace_id: 'w1', cwd: '/srv/code/neo-oracle', agent_status: 'idle' },
    { pane_id: 'w1:p2', terminal_title_stripped: 'twin', workspace_id: 'w1', cwd: '/srv/code/twin-a', agent_status: 'idle' },
    { pane_id: 'w2:p1', terminal_title_stripped: `evil${ESC}[31m${ESC}]0;pwned\x07‮gnp.exe​`, workspace_id: 'w2', cwd: '/srv/code/hostile', agent_status: 'idle' },
    { pane_id: 'w3:p1', terminal_title_stripped: 'by-cwd', workspace_id: 'w3', cwd: '/srv/code/sage-oracle', agent_status: 'idle' },
  ],
  'boxb-teamy': [{ pane_id: 'w1:p1', terminal_title_stripped: 'twin', workspace_id: 'w1', cwd: '/srv/code/twin-b', agent_status: 'idle' }],
  'boxc': [{ pane_id: 'w9:p9', terminal_title_stripped: 'solo', workspace_id: 'w9', cwd: '/x/solo', agent_status: 'working' }],
};
const localSnap = { workspaces: [{ workspace_id: 'wL', label: 'localws' }], tabs: [], agents: [], panes: [{ pane_id: 'wL:p1', workspace_id: 'wL', agent: 'claude', agent_status: 'idle' }] };

const bin = join(tmp, 'bin');
const fake = join(bin, 'herdr');
import { mkdirSync } from 'node:fs';
mkdirSync(bin);
writeFileSync(fake, `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + '\\n');
const agents = ${JSON.stringify(agents)};
const snap = ${JSON.stringify(localSnap)};
const j = o => console.log(JSON.stringify(o));
if (argv.join(' ') === 'machine list') {
  console.log('id1\\tboxb-teamx\\tuser@host-x\\tdefault\\tenabled\\nid2\\tboxb-teamy\\tuser@host-y\\tdefault\\tenabled\\nid3\\tboxc\\tuser@host-c\\tdefault\\tenabled\\nid4\\toff-box\\tuser@host-o\\tdefault\\tdisabled');
} else if (argv[0] === '--machine') {
  const m = argv[1], verb = argv.slice(2, 4).join(' ');
  if (process.env.FAKE_HANG === m) setInterval(() => {}, 1000);
  else if (verb === 'agent list') j({ result: { agents: agents[m] ?? [] } });
  else if (verb === 'agent prompt') j({ result: {} });
  else if (verb === 'agent read') process.stdout.write('line one\\n' + ${JSON.stringify(`${ESC}[2Jhello${ESC}]52;c;AAAA\x07 ‮world\tT\n\x07`)} + '\\n');
  else { console.error('fake: unexpected ' + argv.join(' ')); process.exit(2); }
} else if (argv.join(' ') === 'session list --json') j({ sessions: [{ name: 's1', running: true, default: true }] });
else if (argv.slice(0, 4).join(' ') === '--session s1 agent prompt') j({ result: {} });
else if (argv.slice(0, 3).join(' ') === '--session s1 api') j({ result: { snapshot: snap } });
else { console.error('fake: unexpected ' + argv.join(' ')); process.exit(2); }
`);
chmodSync(fake, 0o755);

const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const sent = () => calls().filter(c => c[0] === '--machine' && (c[3] === 'prompt' || c[3] === 'read'));
const maw = (args, env = {}) => {
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, [entry, ...args], {
    encoding: 'utf8', timeout: 60_000,
    env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: tmp, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
};

// label match: pane id, title, -oracle suffix both ways, cwd basename
let r = maw(['hey', 'boxc:solo', 'hello there']);
ok(r.code === 0 && sent().length === 1, `label hey: ${r.all}`);
ok(JSON.stringify(sent()[0]) === JSON.stringify(['--machine', 'boxc', 'agent', 'prompt', 'w9:p9', 'hello there']), JSON.stringify(sent()));
r = maw(['hey', 'boxc:w9:p9', 'by pane']);
ok(r.code === 0 && sent()[0][4] === 'w9:p9', `pane id target (it contains a colon): ${r.all}`);
r = maw(['hey', 'boxb-teamx:neo', 'x']);
ok(r.code === 0 && sent()[0][4] === 'w1:p1', `title + -oracle added: ${r.all}`);
r = maw(['hey', 'boxb-teamx:twin-a', 'x']);
ok(r.code === 0 && sent()[0][4] === 'w1:p2', `cwd basename: ${r.all}`);
r = maw(['hey', 'boxb-teamx:sage', 'x']);
ok(r.code === 0 && sent()[0][4] === 'w3:p1', `cwd basename, suffix rule: ${r.all}`);

// prefix across two machines: one match, and ambiguous
r = maw(['hey', 'boxb:neo-oracle', 'hi']);
ok(r.code === 0 && JSON.stringify(sent()[0].slice(0, 3)) === JSON.stringify(['--machine', 'boxb-teamx', 'agent']) && calls().filter(c => c[3] === 'list').length === 2, `prefix one match: ${r.all}`);
r = maw(['hey', 'boxb:twin', 'hi']);
ok(r.code !== 0 && sent().length === 0 && r.all.includes('boxb-teamx:w1:p2 twin') && r.all.includes('boxb-teamy:w1:p1 twin'), `ambiguous lists candidates, sends nothing: ${r.all}`);
r = maw(['peek', 'boxb:twin']);
ok(r.code !== 0 && sent().length === 0, 'ambiguous peek reads nothing');

// no such agent: lists that machine's agents
r = maw(['hey', 'boxc:nobody', 'hi']);
ok(r.code !== 0 && sent().length === 0 && r.all.includes('boxc:w9:p9 solo'), `no such agent: ${r.all}`);

// non-machine prefix and disabled machine keep today's error, and herdr is never called with --machine
const base = maw(['hey', 'nosuch:thing', 'hi']);
ok(base.code === 1 && base.err.includes("no agent 'nosuch:thing'") && !calls().some(c => c[0] === '--machine'), `non-machine prefix keeps the old error: ${base.all}`);
r = maw(['hey', 'off-box:x', 'hi']);
ok(r.code === 1 && r.err.includes("no agent 'off-box:x'") && !calls().some(c => c[0] === '--machine'), `disabled machine is not a machine: ${r.all}`);

// local wins: wL:p1 is a local pane id whose prefix "wL" is not a machine; and a local workspace named like a machine
r = maw(['hey', 'wL:p1', 'hi']);
ok(r.code === 0 && !calls().some(c => c[0] === '--machine'), `local pane resolves locally: ${r.all}`);
r = maw(['peek', 'localws', '--dry']);
ok(r.code === 0 && !calls().some(c => c[0] === '--machine' || (c[0] === 'machine')), 'local name never asks machine list');

// message arrives as one unchanged argv element
for (const msg of ['hello "world" it\'s $(touch /tmp/x) `id` ; &&  two  spaces', '-rf --dangerous', '--', '$HOME *']) {
  r = maw(['hey', 'boxc:solo', msg]);
  const s = sent()[0];
  ok(r.code === 0 && s && s[s.length - 1] === msg && s.length === (msg.startsWith('-') ? 7 : 6) && s.slice(0, 5).join(' ') === `--machine boxc agent prompt w9:p9`.split(' ').concat(msg.startsWith('-') ? ['--'] : []).slice(0, 5).join(' '), `argv for ${JSON.stringify(msg)}: ${JSON.stringify(s)} ${r.all}`);
}

// hostile title is printed clean
r = maw(['peek', 'boxb-teamx:w2:p1']);
ok(r.code === 0 && r.out.includes('evil') && !r.out.includes('pwned') && !r.out.includes('\x07') && !/‮|​/.test(r.out) && !/\x1b\](?!\[)/.test(r.out), `title clean: ${JSON.stringify(r.out)}`);
ok(!r.out.includes('31m') && !r.out.includes('2J') && !r.out.includes('52;c'), 'CSI/OSC parameters are removed with the sequence: ' + JSON.stringify(r.out));
ok(!r.out.replace(/\x1b\[[0-9;]*m/g, '').includes('\x1b'), 'no raw ESC left in peek output apart from our own colours');
ok(r.out.includes('line one') && r.out.includes('hello') && r.out.includes('world\tT') && !r.out.includes('AAAA'), `pane text kept, sequences gone: ${JSON.stringify(r.out)}`);
ok(JSON.stringify(sent()[0]) === JSON.stringify(['--machine', 'boxb-teamx', 'agent', 'read', 'w2:p1', '--source', 'visible', '--lines', '40', '--format', 'text']), JSON.stringify(sent()[0]));
r = maw(['peek', 'boxb-teamx:w2:p1', '--json', '--lines', '5']);
ok(r.code === 0 && sent()[0].includes('5') && !JSON.parse(r.out).title.includes('\x1b') && !JSON.parse(r.out).text.includes('\x07'), 'peek --json is clean too');
r = maw(['hey', 'boxb-teamx:w2:p1', 'x', '--dry']);
ok(r.code === 0 && !r.all.includes('pwned') && !/[‮​\x07]/.test(r.all), 'dry line with hostile title is clean');

// --dry sends and reads nothing
r = maw(['hey', 'boxc:solo', 'x'.repeat(300), '--dry']);
ok(r.code === 0 && sent().length === 0 && r.out.includes('boxc') && r.out.includes('w9:p9') && r.out.includes('nothing was sent') && r.out.includes('300 chars') && !r.out.includes('x'.repeat(100)), `hey --dry: ${r.all}`);
r = maw(['peek', 'boxc:solo', '--dry']);
ok(r.code === 0 && sent().length === 0 && r.out.includes('nothing was read'), `peek --dry: ${r.all}`);
ok(calls().every(c => c.join(' ') === 'machine list' || c.slice(0, 4).join(' ') === '--machine boxc agent list' || c[0] === 'session' || c[2] === 'api' || c[0] === '--session'), 'dry run only the read-only calls');

// timeout of a hanging machine: one clear line, bounded time
const t0 = Date.now();
r = maw(['peek', 'boxc:solo'], { FAKE_HANG: 'boxc', MAW_HERDR_MACHINE_TIMEOUT_MS: '600' });
ok(r.code !== 0 && /did not answer within/.test(r.err) && Date.now() - t0 < 20_000, `timeout: ${r.all}`);

console.log(`PASS smoke-machine-target (${checks} checks)`);
