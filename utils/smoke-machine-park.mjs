// machine ls|park|restore|a (#144), through the real CLI process against a FAKE herdr.
// The fake is first on PATH, keeps its machine list in a JSON file, and records every argv (one JSON line each).
// HOME and the save folder are temporary. No real herdr, no real machine, no ssh.
// Run: bun utils/smoke-machine-park.mjs   (MAW_MACHINE_PARK_ENTRY overrides index.mjs)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = resolve(process.env.MAW_MACHINE_PARK_ENTRY || join(root, 'index.mjs'));
const tmp = mkdtempSync(join(tmpdir(), 'maw-machine-park-'));
const log = join(tmp, 'argv.jsonl');
const db = join(tmp, 'machines.json');
const state = join(tmp, 'state');
const bin = join(tmp, 'bin');
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

const START = [
  { id: 'aa01', label: 'boxa-teamx', target: 'user@host-a.example', session: 'teamx', enabled: true, selected: false },
  { id: 'aa02', label: 'boxa-teamy', target: 'user@host-a.example', session: 'teamy', enabled: true, selected: false },
  { id: 'aa03', label: 'boxb-teamx', target: 'boxb', session: 'teamx', enabled: true, selected: false },
  { id: 'aa04', label: 'boxc', target: 'boxc', session: 'default', enabled: false, selected: false },
];
const reset = rows => { writeFileSync(db, JSON.stringify(rows)); rmSync(state, { recursive: true, force: true }); };

mkdirSync(bin);
writeFileSync(join(bin, 'herdr'), `#!${process.execPath}
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, tty: !!process.stdin.isTTY }) + '\\n');
const db = ${JSON.stringify(db)};
let rows = JSON.parse(readFileSync(db, 'utf8'));
const save = () => writeFileSync(db, JSON.stringify(rows));
const flag = n => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
if (argv[0] !== 'machine') { console.error('fake: unexpected ' + argv.join(' ')); process.exit(2); }
if (argv[1] === 'list' && argv[2] === '--json') console.log(JSON.stringify(rows));
else if (argv[1] === 'remove') {
  if (process.env.FAKE_FAIL_REMOVE === argv[2]) { console.error('error: cannot remove ' + argv[2]); process.exit(1); }
  rows = rows.filter(m => m.id !== argv[2]); save();
} else if (argv[1] === 'add') {
  if (process.env.FAKE_FAIL_ADD === flag('--label')) { console.error('error: remote server is not ready for saved machines'); process.exit(1); }
  rows.push({ id: 'new' + rows.length, label: flag('--label'), target: argv[2], session: flag('--remote-session') ?? 'default', enabled: true, selected: false }); save();
} else if (argv[1] === 'enable' || argv[1] === 'disable') {
  const m = rows.find(m => m.id === argv[2] || m.label === argv[2]);
  if (!m) { console.error('error: no machine ' + argv[2]); process.exit(1); }
  m.enabled = argv[1] === 'enable'; save();
} else { console.error('fake: unexpected ' + argv.join(' ')); process.exit(2); }
`);
chmodSync(join(bin, 'herdr'), 0o755);

const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const writes = () => calls().filter(c => c.argv[1] !== 'list').map(c => c.argv);
const live = () => JSON.parse(readFileSync(db, 'utf8'));
const maw = (args, env = {}) => {
  writeFileSync(log, '');
  const r = spawnSync(process.execPath, [entry, 'machine', ...args], {
    encoding: 'utf8', timeout: 60_000,
    env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: tmp, MAW_HERDR_MACHINE_DIR: state, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
};

try {
  // help never calls herdr
  reset(START);
  let r = maw(['--help']);
  ok(r.code === 0 && r.out.startsWith('maw herdr machine') && calls().length === 0, `help: ${r.all}`);

  // ls: saved rows, nothing parked, no write
  r = maw([]);
  ok(r.code === 0 && r.out.includes('saved (4)') && r.out.includes('parked (0)') && r.out.includes('disabled') && writes().length === 0, `ls: ${r.all}`);
  r = maw(['ls', '--json']);
  ok(r.code === 0 && JSON.parse(r.out).saved.length === 4 && JSON.parse(r.out).parked.length === 0, `ls --json: ${r.all}`);

  // park --dry changes nothing and writes no save
  r = maw(['park', '--dry']);
  ok(r.code === 0 && writes().length === 0 && !existsSync(state) && r.out.includes('would remove'), `park --dry: ${r.all}`);

  // park: save first (all four), then remove each by id
  r = maw(['park']);
  ok(r.code === 0 && live().length === 0, `park: ${r.all}`);
  ok(JSON.stringify(writes()) === JSON.stringify(START.map(m => ['machine', 'remove', m.id])), `park removes by id: ${JSON.stringify(writes())}`);
  const saved = JSON.parse(readFileSync(join(state, 'latest.json'), 'utf8'));
  ok(saved.length === 4 && saved.find(m => m.label === 'boxc').enabled === false, 'the save holds all four, disabled kept');
  ok(calls().every(c => c.tty === false), 'herdr never gets a terminal on stdin');

  // ls now shows them parked, each with its line
  r = maw(['ls']);
  ok(r.out.includes('saved (0)') && r.out.includes('parked (4)') && r.out.includes('maw herdr machine a boxb-teamx'), `ls parked: ${r.all}`);

  // a: ambiguous name lists runnable lines, exit 2, no write
  r = maw(['a', 'teamx']);
  ok(r.code === 2 && writes().length === 0 && r.err.includes('maw herdr machine a boxa-teamx') && r.err.includes('maw herdr machine a boxb-teamx'), `ambiguous: ${r.all}`);
  r = maw(['a', 'nosuch']);
  ok(r.code === 2 && writes().length === 0 && r.err.includes("nothing named 'nosuch'") && r.err.includes('maw herdr machine a boxc'), `no match: ${r.all}`);
  r = maw(['a']);
  ok(r.code === 2 && writes().length === 0 && r.err.includes('4 machine(s) not in the sidebar') && r.err.includes('maw herdr machine a boxc'), `a without a name, no terminal: ${r.all}`);
  ok(r.err.includes('boxa-teamx') && maw(['a', 'nosuch']).err.includes('maw herdr machine a boxa-teamy'), 'no match also lists what can come back');

  // the picker: an answer picks, q cancels, junk is refused, --dry never asks; nothing is written unless picked
  r = maw(['a'], { MAW_HERDR_PICK_ANSWER: 'q' });
  ok(r.code === 1 && writes().length === 0 && r.err.includes('pick 1-4') && r.err.includes('cancelled'), `picker q: ${r.all}`);
  r = maw(['a'], { MAW_HERDR_PICK_ANSWER: '9' });
  ok(r.code === 2 && writes().length === 0 && r.err.includes('is not numbers from 1 to 4'), `picker junk: ${r.all}`);
  r = maw(['a', '--dry'], { MAW_HERDR_PICK_ANSWER: '1' });
  ok(r.code === 2 && writes().length === 0 && !r.err.includes('pick 1-'), `picker never runs with --dry: ${r.all}`);
  r = maw(['a', 'teamx'], { MAW_HERDR_PICK_ANSWER: '1' });
  ok(r.code === 0 && JSON.stringify(writes()) === JSON.stringify([['machine', 'add', 'user@host-a.example', '--label', 'boxa-teamx', '--remote-session', 'teamx']]), `picker over an ambiguous name: ${JSON.stringify(writes())} ${r.all}`);
  r = maw(['a'], { MAW_HERDR_PICK_ANSWER: '3' });
  ok(r.code === 0 && r.err.includes('3 machine(s) not in the sidebar') && JSON.stringify(writes()) === JSON.stringify([['machine', 'add', 'boxc', '--label', 'boxc']].map(a => [...a, '--remote-session', 'default'])), `picker with no name: ${JSON.stringify(writes())} ${r.all}`);
  // several at once (#149): picker numbers, comma names, and all-or-nothing when one name is wrong
  reset(START); maw(['park']);
  r = maw(['a'], { MAW_HERDR_PICK_ANSWER: '1, 3' });
  ok(r.code === 0 && JSON.stringify(writes().map(w => w[4])) === JSON.stringify(['boxa-teamx', 'boxb-teamx']), `picker 1,3: ${JSON.stringify(writes())} ${r.all}`);
  r = maw(['a'], { MAW_HERDR_PICK_ANSWER: 'all' });
  ok(r.code === 0 && JSON.stringify(writes().map(w => w[4])) === JSON.stringify(['boxa-teamy', 'boxc']) && live().length === 4, `picker all takes what is left: ${JSON.stringify(writes())} ${r.all}`);
  reset(START); maw(['park']);
  r = maw(['a'], { MAW_HERDR_PICK_ANSWER: '1,9' });
  ok(r.code === 2 && writes().length === 0 && r.err.includes('nothing was done'), `picker 1,9 refused whole: ${r.all}`);
  r = maw(['a', 'boxb,boxc']);
  ok(r.code === 0 && JSON.stringify(writes().map(w => w[4])) === JSON.stringify(['boxb-teamx', 'boxc']), `a with comma names: ${JSON.stringify(writes())} ${r.all}`);
  reset(START); maw(['park']);
  r = maw(['a', 'boxb', 'teamy', '--dry']);
  ok(r.code === 0 && writes().length === 0 && r.out.split('would add').length === 3, `a with two names --dry: ${r.all}`);
  r = maw(['a', 'boxb,nosuch']);
  ok(r.code === 2 && writes().length === 0 && r.err.includes("nothing named 'nosuch'"), `one wrong name adds nothing: ${r.all}`);
  r = maw(['a', 'boxb,boxa']);
  ok(r.code === 2 && writes().length === 0 && r.err.includes("'boxa' fits 2 machines"), `one ambiguous name adds nothing: ${r.all}`);
  r = maw(['restore', 'boxb,teamy']);
  ok(r.code === 0 && JSON.stringify(writes().map(w => w[4])) === JSON.stringify(['boxb-teamx', 'boxa-teamy']), `restore with comma names: ${JSON.stringify(writes())}`);
  r = maw(['park', 'boxb,teamy', '--dry']);
  ok(r.code === 0 && writes().length === 0 && r.out.split('would remove').length === 3, `park with comma names: ${r.all}`);

  // start over so the rest of the run begins from "all four parked, boxc saved as disabled"
  reset(START); maw(['park']);
  ok(live().length === 0 && JSON.parse(readFileSync(join(state, 'latest.json'), 'utf8')).find(m => m.label === 'boxc').enabled === false, 'parked again');

  // a: the ssh host wins over a substring hit ("boxb" is also part of nothing else here; "host-a.example" is shared, so it stays ambiguous)
  r = maw(['a', 'host-a.example']);
  ok(r.code === 2 && writes().length === 0, `shared host stays ambiguous: ${r.all}`);
  r = maw(['a', 'boxb', '--dry']);
  ok(r.code === 0 && writes().length === 0 && r.out.includes('would add'), `a --dry: ${r.all}`);
  r = maw(['a', 'boxb']);
  ok(r.code === 0 && JSON.stringify(writes()) === JSON.stringify([['machine', 'add', 'boxb', '--label', 'boxb-teamx', '--remote-session', 'teamx']]), `a adds one: ${JSON.stringify(writes())} ${r.all}`);
  ok(!calls().some(c => c.argv.includes('--remote')), 'herdr --remote is never run');
  r = maw(['a', 'boxb']);
  ok(r.code === 0 && writes().length === 0 && r.out.includes('already in the sidebar'), `a twice: ${r.all}`);

  // restore one by name, a failed add is reported with the by-hand line and exit 1
  r = maw(['restore', 'boxa-teamy'], { FAKE_FAIL_ADD: 'boxa-teamy' });
  ok(r.code === 1 && r.out.includes('FAILED') && r.out.includes('herdr machine add user@host-a.example --label boxa-teamy --remote-session teamy') && r.out.includes('not ready'), `failed add: ${r.all}`);

  // restore --dry, then restore all: the two boxa rows and boxc; boxc is disabled again afterwards
  r = maw(['restore', '--dry']);
  ok(r.code === 0 && writes().length === 0 && r.out.includes('would add'), `restore --dry: ${r.all}`);
  r = maw(['restore']);
  ok(r.code === 0 && live().length === 4, `restore: ${r.all}`);
  ok(JSON.stringify(writes().at(-1)) === JSON.stringify(['machine', 'disable', 'boxc']) && live().find(m => m.label === 'boxc').enabled === false, `disabled stays disabled: ${JSON.stringify(writes())}`);
  r = maw(['restore']);
  ok(r.code === 0 && writes().length === 0 && r.out.includes('nothing parked'), `restore twice: ${r.all}`);

  // a on a disabled saved machine enables it
  r = maw(['a', 'boxc']);
  ok(r.code === 0 && JSON.stringify(writes()) === JSON.stringify([['machine', 'enable', live().find(m => m.label === 'boxc').id]]), `enable: ${JSON.stringify(writes())}`);

  // parking twice keeps the first set: park boxa*, then park the rest, then the save still holds all four
  reset(START);
  r = maw(['park', 'boxa']);
  ok(r.code === 0 && live().length === 2 && writes().length === 2, `park by name: ${r.all}`);
  r = maw(['park']);
  ok(r.code === 0 && live().length === 0, `park the rest: ${r.all}`);
  ok(JSON.parse(readFileSync(join(state, 'latest.json'), 'utf8')).length === 4 && readdirSync(state).length >= 2, 'second save keeps the first set');
  r = maw(['park', 'nosuch']);
  ok(r.code === 2 && writes().length === 0, `park unknown name: ${r.all}`);

  // a failed remove exits 1 and says what is left
  reset(START);
  r = maw(['park'], { FAKE_FAIL_REMOVE: 'aa02' });
  ok(r.code === 1 && r.out.includes('FAILED  boxa-teamy') && live().length === 1, `failed remove: ${r.all}`);

  // unsafe rows never reach argv: a label starting with '-', a target starting with '-', a session with a space
  reset([START[0], { id: 'x1', label: '-evil', target: 'h', session: 's' }, { id: 'x2', label: 'ok2', target: '-oProxyCommand=x', session: 's' }, { id: 'x3', label: 'ok3', target: 'h', session: 'a b' }]);
  r = maw(['park']);
  ok(r.code === 0 && JSON.stringify(writes()) === JSON.stringify([['machine', 'remove', 'aa01']]) && r.out.includes('3 row(s)'), `unsafe rows: ${JSON.stringify(writes())} ${r.all}`);

  // unknown flag and subcommand are usage errors, nothing runs
  reset(START);
  r = maw(['park', '--force']);
  ok(r.code === 2 && calls().length === 0, `unknown flag: ${r.all}`);
  r = maw(['nuke']);
  ok(r.code === 2 && writes().length === 0, `unknown subcommand: ${r.all}`);

  console.log(`ok — machine park: ${checks} checks · fake herdr · temporary HOME and save folder`);
} catch (error) {
  console.error(`machine park: ${error.message}\n  bun ${fileURLToPath(import.meta.url)}`);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
