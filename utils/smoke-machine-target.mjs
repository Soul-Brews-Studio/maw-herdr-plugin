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
// SMOKE_KEEP_GOING=1 lists every failing check instead of stopping at the first (used to prove new checks fail on old code).
const failures = [];
const ok = (cond, msg) => {
  if (process.env.SMOKE_KEEP_GOING) { if (!cond) failures.push(String(msg).split('\n')[0].slice(0, 160)); checks++; return; }
  assert.ok(cond, msg); checks++;
};

const ESC = '\x1b';
const agents = {
  'boxb-teamx': [
    { pane_id: 'w1:p1', terminal_title_stripped: 'neo-oracle', workspace_id: 'w1', cwd: '/srv/code/neo-oracle', agent_status: 'idle' },
    { pane_id: 'w1:p2', terminal_title_stripped: 'twin', workspace_id: 'w1', cwd: '/srv/code/twin-a', agent_status: 'idle' },
    { pane_id: 'w2:p1', terminal_title_stripped: `evil${ESC}[31m${ESC}]0;pwned\x07‮gnp.exe​`, workspace_id: 'w2', cwd: '/srv/code/hostile', agent_status: 'idle' },
    { pane_id: 'w3:p1', terminal_title_stripped: 'by-cwd', workspace_id: 'w3', cwd: '/srv/code/sage-oracle', agent_status: 'idle' },
  ],
  'boxb-teamy': [{ pane_id: 'w1:p1', terminal_title_stripped: 'twin', workspace_id: 'w1', cwd: '/srv/code/twin-b', agent_status: 'idle' }],
  'boxd': [
    { pane_id: 'w6:p1\u202e', terminal_title_stripped: 'ctl', cwd: '/x/ctl', agent_status: 'idle' },
    { pane_id: '--session', terminal_title_stripped: 'optpane', cwd: '/x/optpane', agent_status: 'idle' },
    { pane_id: '', terminal_title_stripped: 'emptypane', cwd: '/x/emptypane', agent_status: 'idle' },
    { pane_id: 'w6:p2', terminal_title_stripped: 'fine', cwd: '/x/fine', agent_status: 'idle' },
  ],
  'boxe-a': [{ pane_id: 'w1:p1', terminal_title_stripped: 'neo', cwd: '/x/neo', agent_status: 'idle' }],
  'boxe-b': [{ pane_id: 'w1:p1', terminal_title_stripped: 'neo', cwd: '/x/neo', agent_status: 'idle' }],
  'boxg': [null, 5, 'str', [], { pane_id: 'w1:p1', terminal_title_stripped: 'tough', cwd: 42, agent_status: 7 }],
  'boxh': Array.from({ length: 60 }, (_, i) => ({ pane_id: 'w1:p' + i, terminal_title_stripped: 'many' + i, cwd: '/x/m' + i, agent_status: 'idle' })),
  'boxz': [{ pane_id: 'w1:p1', terminal_title_stripped: 'samey', cwd: '/x/s1', agent_status: 'idle' }, { pane_id: 'w1:p2', terminal_title_stripped: 'sa\u200bmey', cwd: '/x/s2', agent_status: 'idle' }],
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
  console.log('id1\\tboxb-teamx\\tuser@host-x\\tdefault\\tenabled\\nid2\\tboxb-teamy\\tuser@host-y\\tdefault\\tenabled\\nid3\\tboxc\\tuser@host-c\\tdefault\\tenabled\\nid4\\t-evil\\tu@h\\tdefault\\tenabled\\nid5\\tboxc\\tu@h\\tdefault\\tenabled\\nid6\\tboxd\\tu@h\\tdefault\\tenabled\\nid7\\tboxe-a\\tu@h\\tdefault\\tenabled\\nid8\\tboxe-b\\tu@h\\tdefault\\tenabled\\nid9\\tboxf\\tu@h\\tdefault\\tenabled\\nid10\\tboxg\\tu@h\\tdefault\\tenabled\\nid11\\tboxh\\tu@h\\tdefault\\tenabled\\nid12\\tboxb-teamy\\tu@h\\tdefault\\tenabled\\nid4\\toff-box\\tuser@host-o\\tdefault\\tdisabled\\nid99\\tboxz\\tu@h\\tdefault\\tenabled');
} else if (argv[0] === '--machine') {
  const m = argv[1], verb = argv.slice(2, 4).join(' ');
  if (process.env.FAKE_HANG === m) {
    if (process.env.FAKE_CHILD) { const { spawn } = await import('node:child_process'); const c = spawn('sleep', ['60'], { stdio: 'ignore' }); appendFileSync(process.env.FAKE_CHILD, c.pid + '\\n'); }
    setInterval(() => {}, 1000);
  }
  else if (m === 'boxf' && verb === 'agent list') j({ result: { agents: { not: 'an array' } } });
  else if (process.env.FAKE_NULL === m && verb === 'agent list') j(null);
  else if (process.env.FAKE_HANG_AFTER_LIST === m && verb !== 'agent list') setInterval(() => {}, 1000);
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

// message arrives as one unchanged argv element: no `--` (herdr agent prompt has no terminator; real
// herdr reads `prompt p1 -- hello` as "unknown option: hello"). Dash-leading text herdr accepts is sent as is.
for (const msg of ['hello "world" it\'s $(touch /tmp/x) `id` ; &&  two  spaces', '-rf --dangerous', '--', '-x y', '--wait', '--until', '--timeout', '--json', '--session x', '$HOME *']) {
  r = maw(['hey', 'boxc:solo', msg]);
  const s = sent()[0];
  ok(r.code === 0 && s && JSON.stringify(s) === JSON.stringify(['--machine', 'boxc', 'agent', 'prompt', 'w9:p9', msg]), `[1] no -- terminator, text unchanged for ${JSON.stringify(msg)}: ${JSON.stringify(s)} ${r.all}`);
}
// messages herdr itself would consume as a global option (probed) are refused by maw, exit 2, nothing run
for (const msg of ['--remote', '--session=x', '--remote=x']) {
  r = maw(['hey', 'boxc:solo', msg]);
  ok(r.code === 2 && calls().every(c => c[0] !== '--machine') && r.err.split('\n')[0].includes(JSON.stringify(msg)) && r.err.trim().split('\n').length <= 2, `[1] refused ${msg}: code ${r.code} ${JSON.stringify(r.all)} ${JSON.stringify(calls())}`);
}

// [2][3] pane ids and labels are validated where the list is parsed; shown == sent
r = maw(['hey', 'boxd:fine', 'hi']);
ok(r.code === 0 && sent()[0][4] === 'w6:p2', `[2] valid pane next to invalid ones: ${r.all}`);
for (const t of ['ctl', 'optpane', 'emptypane']) {
  r = maw(['hey', `boxd:${t}`, 'hi']);
  ok(r.code !== 0 && sent().length === 0 && /3 agents with an invalid pane id ignored/.test(r.all), `[2] invalid pane never sent (${t}): ${r.all}`);
}
r = maw(['hey', 'boxd:--session', 'hi']);
ok(r.code !== 0 && sent().length === 0, '[2] --session as a pane id is not a target');
r = maw(['hey', '-evil:x', 'hi']);
ok(!calls().some(c => c[0] === '--machine' && c[1].startsWith('-')), `[2] label -evil never reaches --machine: ${JSON.stringify(calls())}`);
r = maw(['hey', 'boxd:fine', 'hi', '--dry']);
const shownPane = (r.out.match(/agent prompt (\S+)/) || [])[1];
ok(r.code === 0 && /1 agents? with an invalid pane id ignored|3 agents with an invalid pane id ignored/.test(r.all), `[2][4] dry mentions ignored agents: ${r.all}`);
r = maw(['hey', 'boxd:fine', 'hi']);
ok(shownPane === sent()[0][4], `[3] displayed pane equals sent pane: ${shownPane} vs ${JSON.stringify(sent()[0])}`);
r = maw(['peek', 'boxd:ctl']);
ok(r.code !== 0 && sent().length === 0, '[3] hostile pane id is never read');

// [4] dry would-run line: JSON-quoted message, every element printed from the validated argv
r = maw(['hey', 'boxc:solo', 'a "q" \u202eb\x07', '--dry']);
ok(r.code === 0 && r.out.includes('would run: herdr --machine boxc agent prompt w9:p9 "a \\"q\\" b"') && !/[\u202e\x07]/.test(r.out), `[4] dry line quoting: ${JSON.stringify(r.out)}`);

// [5] prefix + a failed sibling: refuse, name it, offer the exact label; exact label unaffected
r = maw(['hey', 'boxe:neo', 'hi'], { FAKE_HANG: 'boxe-b', MAW_HERDR_MACHINE_TIMEOUT_MS: '600' });
ok(r.code === 1 && sent().length === 0 && r.err.includes('boxe-b') && r.err.includes('maw herdr hey boxe-a:neo'), `[5] prefix refuses with a failed sibling: ${r.all}`);
r = maw(['peek', 'boxe:neo'], { FAKE_HANG: 'boxe-b', MAW_HERDR_MACHINE_TIMEOUT_MS: '600' });
ok(r.code === 1 && sent().length === 0 && r.err.includes('maw herdr peek boxe-a:neo'), `[5] prefix peek refuses too: ${r.all}`);
r = maw(['hey', 'boxe-a:neo', 'hi'], { FAKE_HANG: 'boxe-b', MAW_HERDR_MACHINE_TIMEOUT_MS: '600' });
ok(r.code === 0 && sent().length === 1 && sent()[0][1] === 'boxe-a', `[5] exact label still works: ${r.all}`);

// [6] the by-hand hint is the full command; the message is never echoed
{
  const hang = (arr) => maw(arr, { FAKE_HANG_AFTER_LIST: 'boxc', MAW_HERDR_MACHINE_TIMEOUT_MS: '600' });
  r = hang(['hey', 'boxc:solo', 'secret words']);
  ok(r.code !== 0 && r.err.includes('try it by hand: herdr --machine boxc agent prompt w9:p9 "<message>"') && !r.err.includes('secret'), `[6] prompt hint: ${r.all}`);
  r = hang(['peek', 'boxc:solo']);
  ok(r.code !== 0 && r.err.includes('try it by hand: herdr --machine boxc agent read w9:p9 --source visible --lines 40 --format text'), `[6] read hint: ${r.all}`);
}

// [7] malformed lists: one clear line, no internal error text, odd field types tolerated
r = maw(['hey', 'boxf:x', 'hi']);
ok(r.code !== 0 && r.err.includes('machine boxf: unexpected agent list') && !/is not a function|is not an object|undefined|null/.test(r.err), `[7] non-array agents: ${r.all}`);
r = maw(['hey', 'boxc:solo', 'hi'], { FAKE_NULL: 'boxc' });
ok(r.code !== 0 && r.err.includes('machine boxc: unexpected agent list') && !/is not a function|is not an object|null/.test(r.err), `[7] null answer: ${r.all}`);
r = maw(['hey', 'boxg:tough', 'hi']);
ok(r.code === 0 && sent()[0][4] === 'w1:p1', `[7] junk entries dropped, numeric cwd/status coerced: ${r.all}`);

// [8] clean(): the module itself
{
  const { clean } = await import(join(root, 'src/cli/mod.machineTarget.mjs'));
  const cases = [
    ['a\u00adb', 'ab'], ['a\u2028b\u2029c', 'abc'], ['a\u{e0041}\u{e007f}b', 'ab'], ['a\ufe0fb\ufe00', 'ab'],
    ['a\x9dtitle;pwned\x9cb', 'ab'], ['a\x9dpwned\x07b', 'ab'], ['a\x9dpwned\x1b\\b', 'ab'],
    ['a\x90dcs\x9cb', 'ab'], ['a\x9fapc\x9cb', 'ab'], ['a\x9epm\x9cb', 'ab'],
    ['a\x1b]0;t\x07b', 'ab'], ['a\x1bPdcs\x1b\\b', 'ab'], ['a\x1b_apc\x1b\\b', 'ab'],
  ];
  for (const [i, o] of cases) ok(clean(i) === o, `[8] clean ${JSON.stringify(i)} -> ${JSON.stringify(clean(i))}, want ${JSON.stringify(o)}`);
  ok(clean('keep\x1b]0;unterminated\nnext line', true) === 'keep\nnext line', `[8] unterminated ESC OSC stops at end of line: ${JSON.stringify(clean('keep\x1b]0;unterminated\nnext line', true))}`);
  ok(clean('keep\x9dunterminated\nnext line', true) === 'keep\nnext line', `[8] unterminated C1 OSC stops at end of line: ${JSON.stringify(clean('keep\x9dunterminated\nnext line', true))}`);
  ok(clean('k\x1bPunterminated\nnext', true) === 'k\nnext', '[8] unterminated DCS stops at end of line');
  ok(clean('a\x9b31mb') === 'ab', '[8] C1 CSI parameters go with it');
}

// [9] duplicate labels are asked once; long listings are capped at 50 rows
r = maw(['hey', 'boxc:solo', 'hi']);
r = maw(['hey', 'boxb:twin-b', 'hi']);
ok(r.code === 0 && sent().length === 1 && calls().filter(c => c[1] === 'boxb-teamy' && c[3] === 'list').length === 1, `[9] duplicate label asked once, no doubled hits: ${r.all} ${JSON.stringify(calls())}`);
r = maw(['hey', 'boxh:nobody', 'hi']);
ok(r.code !== 0 && r.err.split('\n').filter(l => /^  boxh:w1:p\d+ /.test(l)).length === 50 && r.err.includes('… 10 more'), `[9] cap at 50 rows: ${r.err}`);

// process group: a child the killed herdr spawned (ssh in real life) must not survive the timeout
{
  const pidFile = join(tmp, 'children');
  writeFileSync(pidFile, '');
  r = maw(['peek', 'boxc:solo'], { FAKE_HANG: 'boxc', FAKE_CHILD: pidFile, MAW_HERDR_MACHINE_TIMEOUT_MS: '800' });
  await new Promise(res => setTimeout(res, 500));
  const pids = readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number);
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  ok(pids.length >= 1 && pids.every(p => !alive(p)), `[pgroup] child of a timed-out herdr is gone: ${pids} alive=${pids.map(alive)}`);
  for (const p of pids) try { process.kill(p, 'SIGKILL'); } catch {}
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

// --- second review ---
// [r2-1] clean() must stay linear on a long run of C1 string openers (a hostile title or pane text up to the 4 MiB cap)
{
  const { clean } = await import(join(root, 'src/cli/mod.machineTarget.mjs'));
  for (const [name, text] of [['0x9d run', '\x9d'.repeat(300_000)], ['0x90a run', '\x90a'.repeat(150_000)], ['ESC ] run', '\x1b]'.repeat(150_000)]]) {
    const t = Date.now(); const out = clean(text); const ms = Date.now() - t;
    ok(ms < 2000 && !/[\x80-\x9f\x1b]/.test(out), `[r2-1] clean ${name}: ${ms} ms`);
  }
  ok(clean('a\x9d0;evil\x9cb') === 'ab' && clean('a\x9dno end\nnext', true) === 'a\nnext', '[r2-1] C1 OSC still removed with its payload; unterminated ends at its line');
}
// [r2-2] Ctrl-C / SIGTERM on maw must not leave the detached herdr (and its ssh child) running
for (const sig of ['SIGINT', 'SIGTERM']) {
  const { spawn } = await import('node:child_process');
  const pidFile = join(tmp, 'children-' + sig);
  writeFileSync(pidFile, '');
  const child = spawn(process.execPath, [entry, 'peek', 'boxc:solo'], { stdio: 'ignore', env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: tmp, FAKE_HANG: 'boxc', FAKE_CHILD: pidFile, MAW_HERDR_MACHINE_TIMEOUT_MS: '30000' } });
  const exited = new Promise(res => child.on('exit', (code, signal) => res({ code, signal })));
  for (let i = 0; i < 50 && !readFileSync(pidFile, 'utf8').trim(); i++) await new Promise(res => setTimeout(res, 100));
  child.kill(sig);
  const how = await Promise.race([exited, new Promise(res => setTimeout(() => res(null), 5000))]);
  await new Promise(res => setTimeout(res, 400));
  const pids = readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number);
  const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
  ok(how !== null && pids.length >= 1 && pids.every(p => !alive(p)), `[r2-2] ${sig}: maw ended (${JSON.stringify(how)}) and herdr's child is gone: ${pids} alive=${pids.map(alive)}`);
  for (const p of pids) try { process.kill(p, 'SIGKILL'); } catch {}
  if (how === null) child.kill('SIGKILL');
}
// [r2-3] two titles that read the same once cleaned are an ambiguity, not a silent pick
r = maw(['hey', 'boxz:samey', 'hi']);
ok(r.code !== 0 && sent().length === 0 && /matches 2 agents/.test(r.err), `[r2-3] look-alike titles are ambiguous: ${r.all}`);
// [r2-4] the "by pane id" hint names the verb that was typed
ok(/by pane id: maw herdr hey boxz:w1:p1 "…"/.test(r.err), `[r2-4] hey hint: ${r.err}`);
r = maw(['peek', 'boxz:samey']);
ok(r.code !== 0 && /by pane id: maw herdr peek boxz:w1:p1$/m.test(r.err), `[r2-4] peek hint: ${r.err}`);

if (failures.length) { console.log(failures.map(f => 'FAIL ' + f).join('\n')); console.log(`${failures.length} failing of ${checks}`); process.exit(1); }
console.log(`PASS smoke-machine-target (${checks} checks)`);
