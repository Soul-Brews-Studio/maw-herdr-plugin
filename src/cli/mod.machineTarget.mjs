// hey/peek on a machine herdr already knows: `<machine>:<target>`.
// Everything runs through `herdr --machine <label> ...` (herdr's own ssh route): no listener, no token.
// What comes back is untrusted text, so it is capped, timed out and stripped before it is printed.
import { spawn } from 'node:child_process';
import { basename } from 'node:path';

export const MAX_BYTES = 4 * 1024 * 1024;
// the maw host waits 10 s for a backend answer, so in contract mode a machine lookup gives up after 8 s
const DEFAULT_MS = process.env.MAW_BACKEND_CONTRACT === "1" ? 8_000 : 15_000;
export const TIMEOUT_MS = Number(process.env.MAW_HERDR_MACHINE_TIMEOUT_MS) > 0 ? Number(process.env.MAW_HERDR_MACHINE_TIMEOUT_MS) : DEFAULT_MS;

/** Drop escape sequences, controls and invisible/bidi characters. `keepLines` keeps \n and \t (pane text). */
export function clean(value, keepLines = false) {
  // OSC, DCS, SOS, PM, APC: 7-bit (ESC ] P X ^ _) and C1 single-byte (0x9d 0x90 0x98 0x9e 0x9f) openers take their
  // payload with them, up to BEL, 0x9c or ESC \. Without a terminator they end with their line, never later.
  let s = String(value ?? '')
    .replace(/(?:\x1b[\]PX^_]|[\x9d\x90\x98\x9e\x9f])[^\x07\x1b\x9c\r\n\x9d\x90\x98\x9e\x9f]*(?:\x07|\x9c|\x1b\\)/g, '')
    .replace(/(?:\x1b[\]PX^_]|[\x9d\x90\x98\x9e\x9f])[^\r\n]*/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]?/g, '')              // CSI, 7-bit and C1
    .replace(/\x1b[ -~]?/g, '');                                   // any other ESC pair
  s = keepLines ? s.replace(/\r\n?/g, '\n') : s;
  s = s.replace(keepLines ? /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g : /[\x00-\x1f\x7f-\x9f]/g, '');
  return s.replace(/[\u00ad\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufe00-\ufe0f\ufeff]|[\u{e0000}-\u{e007f}]/gu, '');
}

/** Pane ids and machine labels go into argv: letters, digits, _ . : - , no leading - or ., at most 64 characters. */
const SAFE = /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/;
export const safeId = v => typeof v === 'string' && v.length <= 64 && SAFE.test(v);

/** Cap a list of rows at `max`, then "… N more". */
export const capRows = (rows, max = 50) => (rows.length > max ? [...rows.slice(0, max), `  … ${rows.length - max} more`] : rows);

/** The full command for the "try it by hand" hint. A prompt's text is never echoed. */
function handCommand(label, argv) {
  const shown = argv[0] === 'agent' && argv[1] === 'prompt' ? [...argv.slice(0, 3), '"<message>"'] : argv;
  return `herdr --machine ${clean(label)} ${shown.map(a => clean(a)).join(' ')}`;
}

// herdr runs detached (own process group) so a timeout can end its ssh child too. A detached child no longer gets the
// terminal's Ctrl-C, so maw ends every live group itself when it exits or is signalled.
const live = new Set();
const killPid = pid => { try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch {} } };
const killLive = () => { for (const pid of live) killPid(pid); live.clear(); };
let hooked = false;
function track(child) {
  if (!child.pid) return;
  live.add(child.pid);
  child.on('close', () => live.delete(child.pid));
  if (hooked) return;
  hooked = true;
  process.once('exit', killLive);
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.once(sig, () => { killLive(); process.exit(code); });
}

/** Run `herdr --machine <label> ...argv`, argv array only. Rejects with a one-line message.
 *  herdr runs in its own process group, so a timeout also ends the ssh child it started. */
export function herdrMachine(label, argv, { timeout = TIMEOUT_MS } = {}) {
  return new Promise((ok, fail) => {
    const fix = handCommand(label, argv);
    const child = spawn('herdr', ['--machine', label, ...argv], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    track(child);
    const out = []; const err = [];
    let size = 0; let done = false;
    const killGroup = () => { if (child.pid) killPid(child.pid); };
    const end = (fn, value) => { if (done) return; done = true; clearTimeout(timer); killGroup(); fn(value); };
    const timer = setTimeout(() => end(fail, new Error(`machine '${label}' did not answer within ${Math.round(timeout / 1000)}s\n  try it by hand: ${fix}`)), timeout);
    child.stdout.on('data', d => { size += d.length; if (size > MAX_BYTES) return end(fail, new Error(`machine '${label}' sent more than ${MAX_BYTES / 1048576} MiB; stopped reading\n  try it by hand: ${fix}`)); out.push(d); });
    child.stderr.on('data', d => { if (err.length < 64) err.push(d); });
    child.on('error', e => end(fail, new Error(`could not run herdr: ${clean(e.message)}`)));
    child.on('close', code => {
      if (code === 0) return end(ok, Buffer.concat(out).toString('utf8'));
      const detail = clean(Buffer.concat(err).toString('utf8')).trim().split('\n')[0] || `exit ${code}`;
      end(fail, new Error(`machine '${label}': ${detail.slice(0, 200)}\n  try it by hand: ${fix}`));
    });
  });
}

/** Enabled, valid, de-duplicated machine labels from the read-only `herdr machine list`. */
export async function machineLabels() {
  const text = await new Promise((ok, fail) => {
    const child = spawn('herdr', ['machine', 'list'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    track(child);
    const out = []; let size = 0;
    const timer = setTimeout(() => { if (child.pid) killPid(child.pid); fail(new Error('timeout')); }, TIMEOUT_MS);
    child.stdout.on('data', d => { size += d.length; if (size <= MAX_BYTES) out.push(d); });
    child.on('error', fail);
    child.on('close', () => { clearTimeout(timer); ok(Buffer.concat(out).toString('utf8')); });
  }).catch(() => '');
  const labels = text.split('\n').map(l => l.split('\t')).filter(c => c.length >= 5 && c[4].trim() === 'enabled').map(c => c[1].trim()).filter(safeId);
  return [...new Set(labels)];
}

/** Labels a machine word means: the exact label, else every label starting `<word>-`. */
export function matchMachines(labels, word) {
  if (!word) return [];
  if (labels.includes(word)) return [word];
  return labels.filter(l => l.startsWith(`${word}-`));
}

/**
 * Parse an `agent list` answer. Returns { agents, ignored } or null when the shape is wrong.
 * Only plain objects with a valid pane id are kept (ignored counts the rest); text fields that are not strings are empty.
 */
export function parseAgents(answer) {
  const list = answer?.result?.agents;
  if (!Array.isArray(list)) return null;
  const text = v => (typeof v === 'string' ? v : '');
  const agents = []; let ignored = 0;
  for (const a of list) {
    if (a === null || typeof a !== 'object' || Array.isArray(a)) continue;
    if (!safeId(a.pane_id)) { ignored++; continue; }
    agents.push({ ...a, pane_id: a.pane_id, terminal_title_stripped: text(a.terminal_title_stripped), cwd: text(a.cwd), agent_status: text(a.agent_status), workspace_id: text(a.workspace_id) });
  }
  return { agents, ignored };
}

const oracleVariants = s => (s.endsWith('-oracle') ? [s, s.slice(0, -7)] : [s, `${s}-oracle`]);

/** The first tier with hits wins: pane id, title, title +/- "-oracle", cwd basename (same rule). */
export function matchAgents(agents, target) {
  // compared as shown: two titles that read the same once cleaned are an ambiguity, never a silent pick
  const title = a => clean(a.terminal_title_stripped);
  const tiers = [
    a => a.pane_id === target,
    a => title(a) === target,
    a => title(a) !== '' && oracleVariants(title(a)).includes(target) || (title(a) !== '' && oracleVariants(target).includes(title(a))),
    a => !!a.cwd && (basename(a.cwd) === target || oracleVariants(basename(a.cwd)).includes(target) || oracleVariants(target).includes(basename(a.cwd))),
  ];
  for (let tier = 0; tier < tiers.length; tier++) {
    const hits = agents.filter(tiers[tier]);
    if (hits.length) return { tier, hits };
  }
  return { tier: tiers.length, hits: [] };
}

// Pane ids and labels are validated when parsed, so what is shown and what goes into argv are the same string.
const row = (m, a) => `${m}:${a.pane_id} ${clean(a.terminal_title_stripped)}`;

/**
 * Resolve `<machine>:<target>` after local resolution found nothing.
 * Returns null when the part before the colon is not a machine (the caller keeps its own error),
 * else { machine, agent, how, ignored } or throws with the candidates listed.
 * `precheck()` runs once the machine is known and before any agent list is asked for.
 * A prefix that matches several machines is only trusted when every one of them answered.
 */
export async function resolveMachineTarget(raw, { verb = 'hey', precheck } = {}) {
  const at = raw?.indexOf(':') ?? -1;
  if (at < 1 || at === raw.length - 1) return null;
  const word = raw.slice(0, at); const target = raw.slice(at + 1);
  const labels = await machineLabels();
  const machines = matchMachines(labels, word);
  if (!machines.length) return null;
  if (precheck) precheck();
  const prefix = !labels.includes(word);

  const found = []; const failed = []; const listed = new Map(); let ignored = 0;
  await Promise.all(machines.map(async m => {
    try {
      const parsed = parseAgents(JSON.parse(await herdrMachine(m, ['agent', 'list'])));
      if (!parsed) return void failed.push({ m, line: `machine ${m}: unexpected agent list` });
      ignored += parsed.ignored;
      listed.set(m, parsed.agents);
      const { tier, hits } = matchAgents(parsed.agents, target);
      for (const a of hits) found.push({ machine: m, agent: a, tier });
    } catch (e) { failed.push({ m, line: `unreachable: ${m}: ${e instanceof SyntaxError ? 'answered something that is not JSON' : clean(e.message.split('\n')[0])}` }); }
  }));
  const notes = failed.sort((x, y) => x.m.localeCompare(y.m)).map(f => `  ${f.line}`);
  if (ignored) notes.push(`  ${ignored} agents with an invalid pane id ignored`);
  const tail = notes.length ? `\n${notes.join('\n')}` : '';
  const showTarget = clean(target);
  if (prefix && failed.length) {
    const exact = (found[0]?.machine ?? [...listed.keys()][0] ?? machines.find(m => !failed.some(f => f.m === m)) ?? machines[0]);
    throw new Error(`'${clean(raw)}' is a prefix of ${machines.length} machines and ${failed.length} did not answer, so nothing was done. Use the exact label:${tail}\n  maw herdr ${verb} ${exact}:${showTarget}${verb === 'hey' ? ' "…"' : ''}`);
  }
  const best = Math.min(...found.map(f => f.tier));
  const hits = found.filter(f => f.tier === best).sort((x, y) => row(x.machine, x.agent).localeCompare(row(y.machine, y.agent)));
  if (hits.length === 1) return { machine: hits[0].machine, agent: hits[0].agent, how: ['pane', 'title', 'title (-oracle)', 'cwd'][best], ignored };
  if (hits.length > 1) {
    const first = hits[0];
    throw new Error(`'${clean(raw)}' matches ${hits.length} agents — nothing was done. Name one:\n${capRows(hits.map(h => `  ${row(h.machine, h.agent)}`)).join('\n')}${tail}\n  by pane id: maw herdr ${verb} ${first.machine}:${first.agent.pane_id}${verb === 'hey' ? ' "…"' : ''}`);
  }
  const all = capRows([...listed].flatMap(([m, as]) => as.map(a => `  ${row(m, a)}`)));
  throw new Error(`no agent '${showTarget}' on ${machines.join(', ')}${all.length ? `. Agents there:\n${all.join('\n')}` : failed.length ? '' : ' (it runs no agents)'}${tail}\n  list them: herdr --machine ${machines[0]} agent list`);
}

/**
 * The prompt call: `herdr agent prompt <pane> <text>` takes exactly one text argument and has NO `--` terminator
 * (real herdr reads `agent prompt p1 -- hello` as "unknown option: hello"). Parse-only probes against the real herdr
 * with a pane id that does not exist (answer agent_not_found = the text was accepted as text), 2026-12-02:
 *   -x, "-x y", --wait, --timeout, --until, --help, -h, --, -, --json, --machine, --machine=x, --socket,
 *   --version, -V, --no-color, "--session x", "--remote x"      -> accepted as text
 *   --session   -> "error: missing value for --session"    --remote   -> "error: missing value for --remote"
 *   --session=x -> "agent prompt requires text"             --remote=x -> "--remote can only be used with the default launch command"
 * So only the global options --session and --remote (bare or with =) are consumed by herdr before the verb sees the text;
 * those messages are refused. Everything else is sent unchanged, one argv element.
 */
export const promptArgv = (pane, message) => ['agent', 'prompt', pane, message];
export const promptRefusal = message => (/^--(?:session|remote)(?:=|$)/.test(message)
  ? `message ${JSON.stringify(short(message, 40))} would be read by herdr as its own option, so nothing was sent; reword it, for example by adding a word before it`
  : null);
export const readArgv = (pane, lines) => ['agent', 'read', pane, '--source', 'visible', '--lines', String(lines), '--format', 'text'];

export const short = (s, n = 80) => { const t = clean(s); return t.length > n ? `${t.slice(0, n)}… (${t.length} chars)` : t; };
