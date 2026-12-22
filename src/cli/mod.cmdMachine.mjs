// maw herdr machine — this client's saved SSH machines: list, park (save, then remove), restore, and bring one
// back by part of its name (#144). A machine is only this client's connection; the remote sessions keep running.
//
// Nothing here runs `herdr --remote`. That path can ask "restart the remote server now? [y/N]", and a yes stops the
// remote server with every pane and agent in it (measured 2026-12-22). `herdr machine add` runs with no terminal
// on stdin, so it can never ask: it adds the machine or fails with herdr's own message.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { clean, safeId } from './mod.machineTarget.mjs';
import { promptLine } from './mod.promptLine.mjs';

export const HELP = `maw herdr machine <ls|park|restore|a> [args]
  machine [ls] [--json]                saved machines, then parked ones (removed, kept in the save file)
  machine park [<name>...] [--dry]     save the list, then remove every saved machine (or the named ones)
                                       from this client; remote sessions keep running
  machine restore [<name>...] [--dry]  add parked machines back (all, or the named ones)
  machine a [<name>...] [--dry]        machines back in the sidebar, by label, ssh host, or any part of
                                       the label, target or session; enables a disabled one. No name,
                                       or one name that fits several: pick from a numbered list
                                       (1,3 or all). Several names: each must fit exactly one
  Names may be joined with commas: a,b is the same as a b.
  Without a terminal the list is printed as runnable lines and nothing changes. Saves are
  ~/.local/state/herdr-machine-park/<time>.json (MAW_HERDR_MACHINE_DIR overrides the folder).
  herdr --remote is never run here: it can ask to restart the remote server, which closes its agents.`;

const ADD_MS = Number(process.env.MAW_HERDR_MACHINE_ADD_MS) > 0 ? Number(process.env.MAW_HERDR_MACHINE_ADD_MS) : 90_000;
const stateDir = () => process.env.MAW_HERDR_MACHINE_DIR
  || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'herdr-machine-park');

/** An ssh target goes into argv after `machine add`: no leading '-', no spaces or controls, at most 255 characters. */
const safeTarget = v => typeof v === 'string' && v.length > 0 && v.length <= 255 && /^[A-Za-z0-9_][A-Za-z0-9_.@:%\[\]-]*$/.test(v);

/** Keep only rows whose every field is safe to put in argv. Returns the rows and how many were dropped. */
function vet(rows) {
  const good = [];
  let dropped = 0;
  for (const m of Array.isArray(rows) ? rows : []) {
    const session = m?.session ?? '';
    if (m && typeof m === 'object' && safeId(m.label) && safeTarget(m.target) && (session === '' || safeId(session))
      && (m.id === undefined || safeId(m.id))) {
      good.push({ id: m.id, label: m.label, target: m.target, session, enabled: m.enabled !== false });
    } else dropped++;
  }
  return { good, dropped };
}

/** One herdr call with no terminal at all, so it cannot prompt. Returns { ok, out }. */
function herdr(argv, timeout = 15_000) {
  try {
    return { ok: true, out: execFileSync('herdr', argv, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (err) {
    const text = clean(`${err.stdout ?? ''}${err.stderr ?? ''}`.trim() || err.message, true).split('\n').filter(Boolean);
    return { ok: false, out: text.slice(-2).join(' · ').slice(0, 300) };
  }
}

function saved() {
  const r = herdr(['machine', 'list', '--json']);
  if (!r.ok) throw new Error(`herdr machine list failed: ${r.out}\n  herdr machine list`);
  let rows;
  try { rows = JSON.parse(r.out); } catch { throw new Error('herdr machine list --json did not print JSON\n  herdr machine list --json'); }
  return vet(rows);
}

function readSave() {
  const file = join(stateDir(), 'latest.json');
  if (!existsSync(file)) return { file, good: [], dropped: 0 };
  let rows;
  try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error(`${file} is not JSON\n  ls -l ${stateDir()}`); }
  return { file, ...vet(rows) };
}

/** Write the save: every machine saved now, plus the ones parked earlier, so parking twice loses nothing. */
function writeSave(rows) {
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const file = join(dir, `${stamp}.json`);
  writeFileSync(file, JSON.stringify(rows, null, 1) + '\n');
  const latest = join(dir, 'latest.json');
  try { lstatSync(latest); unlinkSync(latest); } catch { /* no earlier save */ }
  symlinkSync(`${stamp}.json`, latest);
  return file;
}

const line = m => `${m.label.padEnd(22)} ${m.target.padEnd(34)} ${(m.session || 'default').padEnd(20)}`;

/** Rows a word names: the exact label, else the exact target (or its host), else every row holding the word in
 *  its label, target or session. */
function pick(rows, word) {
  const exact = rows.filter(m => m.label === word);
  if (exact.length) return exact;
  const w = word.toLowerCase();
  const host = rows.filter(m => m.target.toLowerCase() === w || m.target.toLowerCase().split('@').pop() === w);
  if (host.length === 1) return host;
  return rows.filter(m => [m.label, m.target, m.session].some(v => v.toLowerCase().includes(w)));
}

function pickAll(rows, words, verb, UsageError) {
  if (!words.length) return rows;
  const out = new Map();
  for (const word of words) {
    const hits = pick(rows, word);
    if (!hits.length) throw new UsageError(`machine ${verb}: nothing named '${clean(word)}'\n  maw herdr machine ls`);
    for (const m of hits) out.set(m.label, m);
  }
  return [...out.values()];
}

/** What was typed at the picker: one or several numbers from 1 to `count` (`1,3` or `1 3`), or `all`.
 *  → { indexes } (zero-based, in the typed order, no repeats) | { cancel: true } | { invalid: text } */
export function pickMany(count, answer) {
  if (answer == null) return { cancel: true };
  const text = String(answer).trim();
  if (text === '' || /^(q|quit)$/i.test(text)) return { cancel: true };
  if (/^all$/i.test(text)) return { indexes: Array.from({ length: count }, (_, i) => i) };
  const parts = text.split(/[\s,]+/).filter(Boolean);
  if (!parts.every(t => /^[0-9]{1,4}$/.test(t) && Number(t) >= 1 && Number(t) <= count)) return { invalid: text };
  return { indexes: [...new Set(parts.map(t => Number(t) - 1))] };
}

function addBack(m) {
  const argv = ['machine', 'add', m.target, '--label', m.label, ...(m.session ? ['--remote-session', m.session] : [])];
  const r = herdr(argv, ADD_MS);
  if (r.ok && !m.enabled) herdr(['machine', 'disable', m.label]);
  return { ...r, argv };
}

export async function cmdMachine(args, { UsageError = Error } = {}) {
  if (args.includes('--help') || args.includes('-h')) { console.log(HELP); return 0; }
  const flags = new Set(args.filter(a => a.startsWith('--')));
  const plain = args.filter(a => !a.startsWith('--'));
  const sub = plain.shift() ?? 'ls';
  const words = plain.flatMap(a => a.split(',')).filter(Boolean);   // `a,b` and `a b` mean the same
  for (const f of flags) if (!['--json', '--dry', '--dry-run'].includes(f)) throw new UsageError(`machine: unknown flag ${clean(f)}\n  maw herdr machine --help`);
  const dry = flags.has('--dry') || flags.has('--dry-run');

  const now = saved();
  const save = readSave();
  const have = new Set(now.good.map(m => m.label));
  const parked = save.good.filter(m => !have.has(m.label));
  const skipped = now.dropped + save.dropped;
  const note = () => { if (skipped) console.log(`  ${skipped} row(s) with an unsafe label, target or session were left out\n  herdr machine list --json`); };

  if (sub === 'ls' || sub === 'list') {
    if (words.length) throw new UsageError('machine ls takes no name\n  maw herdr machine ls');
    if (flags.has('--json')) { console.log(JSON.stringify({ saved: now.good, parked, file: save.file }, null, 2)); return 0; }
    console.log(`saved (${now.good.length})`);
    for (const m of now.good) console.log(`  ${line(m)} ${m.enabled ? 'enabled' : 'disabled'}`);
    console.log(`parked (${parked.length})${parked.length ? `  ${save.file}` : ''}`);
    for (const m of parked) console.log(`  ${line(m)} maw herdr machine a ${m.label}`);
    if (!now.good.length && !parked.length) console.log('  no machines; add one: herdr machine add <ssh-target> --label <name>');
    note();
    return 0;
  }

  if (sub === 'park') {
    const todo = pickAll(now.good, words, 'park', UsageError);
    if (!todo.length) { console.log('nothing to park: no saved machines\n  maw herdr machine ls'); return 0; }
    for (const m of todo) console.log(`  ${dry ? 'would remove' : 'remove'}  ${line(m)}`);
    if (dry) { console.log(`(dry: ${todo.length} machine(s); the list is saved first, remote sessions keep running)`); return 0; }
    const file = writeSave([...now.good, ...parked]);
    console.log(`saved ${now.good.length + parked.length} machine(s) -> ${file}`);
    let bad = 0;
    for (const m of todo) {
      const r = herdr(['machine', 'remove', m.id ?? m.label]);
      console.log(`  ${r.ok ? 'removed' : 'FAILED '} ${m.label}${r.ok ? '' : `: ${r.out}`}`);
      bad += !r.ok;
    }
    console.log(`bring back: maw herdr machine restore${bad ? '\n  what is left: maw herdr machine ls' : ''}`);
    note();
    return bad ? 1 : 0;
  }

  if (sub === 'restore') {
    if (!parked.length) { console.log(`nothing parked${existsSync(save.file) ? ': every machine in the save is saved now' : `: no save in ${stateDir()}`}\n  maw herdr machine ls`); return 0; }
    const todo = pickAll(parked, words, 'restore', UsageError);
    let bad = 0;
    for (const m of todo) {
      if (dry) { console.log(`  would add  ${line(m)}${m.enabled ? '' : ' (then disable)'}`); continue; }
      const r = addBack(m);
      console.log(`  ${r.ok ? 'added  ' : 'FAILED '} ${m.label}${r.ok ? '' : `: ${r.out}\n    by hand: herdr ${r.argv.join(' ')}`}`);
      bad += !r.ok;
    }
    if (dry) console.log(`(dry: ${todo.length} machine(s) from ${save.file})`);
    note();
    return bad ? 1 : 0;
  }

  if (sub === 'a' || sub === 'attach') {
    const all = [...now.good, ...parked];
    const away = all.filter(m => !have.has(m.label) || !m.enabled);   // not in the sidebar now
    const runnable = rows => rows.map(m => `  maw herdr machine a ${m.label}   # ${m.target} ${m.session || 'default'}`).join('\n');
    let chosen;
    if (words.length > 1) {
      // Several names: each must fit exactly one machine, and all are checked before anything is added.
      const byLabel = new Map();
      for (const word of words) {
        const fit = pick(all, word);
        if (!fit.length) throw new UsageError(`machine a: nothing named '${clean(word)}'; nothing was done${away.length ? `; not in the sidebar now:\n${runnable(away)}` : '\n  maw herdr machine ls'}`);
        if (fit.length > 1) throw new UsageError(`machine a: '${clean(word)}' fits ${fit.length} machines; nothing was done; name one:\n${runnable(fit)}`);
        byLabel.set(fit[0].label, fit[0]);
      }
      chosen = [...byLabel.values()];
    } else {
      let hits;
      if (!words.length) {
        if (!away.length) { console.log(all.length ? '  every machine is in the sidebar already\n  maw herdr machine ls' : '  no machines; add one: herdr machine add <ssh-target> --label <name>'); return 0; }
        hits = away;
      } else {
        hits = pick(all, words[0]);
        if (!hits.length) throw new UsageError(`machine a: nothing named '${clean(words[0])}'${away.length ? `; not in the sidebar now:\n${runnable(away)}` : '\n  maw herdr machine ls'}`);
      }
      if (hits.length > 1 || !words.length) {
        // The picker runs only in a terminal (or with the smoke's answer), never with --dry: same rule as `maw herdr a`.
        const seam = process.env.MAW_HERDR_PICK_ANSWER;
        const what = words.length ? `'${clean(words[0])}' fits ${hits.length} machines` : `${hits.length} machine(s) not in the sidebar`;
        if (dry || (seam === undefined && !(process.stdin.isTTY && process.stderr.isTTY))) {
          throw new UsageError(`machine a: ${what}; pick one:\n${runnable(hits)}`);
        }
        console.error(`  ${what}:`);
        hits.forEach((m, i) => console.error(`  ${String(i + 1).padStart(2)}  ${line(m)}`));
        const question = `  pick 1-${hits.length}, several as 1,3 or all (q to cancel): `;
        const got = seam !== undefined ? (console.error(`${question}${seam}`), { line: seam }) : await promptLine(question);
        if (got.sigint) { console.error('\n  aborted — nothing was done.'); return 130; }
        const choice = pickMany(hits.length, got.line ?? null);
        if (choice.cancel) { console.error('  cancelled — nothing was done.'); return 1; }
        if (choice.invalid !== undefined) throw new UsageError(`machine a: '${clean(choice.invalid)}' is not numbers from 1 to ${hits.length}; nothing was done\n${runnable(hits)}`);
        hits = choice.indexes.map(n => hits[n]);
      }
      chosen = hits;
    }
    let bad = 0;
    for (const m of chosen) {
      if (have.has(m.label)) {
        if (m.enabled) { console.log(`  already in the sidebar: ${m.label} (${m.target} ${m.session || 'default'})`); continue; }
        if (dry) { console.log(`  would enable  ${line(m)}`); continue; }
        const r = herdr(['machine', 'enable', m.id ?? m.label]);
        console.log(r.ok ? `  enabled ${m.label}; it is in the sidebar` : `  FAILED ${m.label}: ${r.out}\n    by hand: herdr machine enable ${m.id ?? m.label}`);
        bad += !r.ok;
        continue;
      }
      if (dry) { console.log(`  would add  ${line(m)}`); continue; }
      const r = addBack({ ...m, enabled: true });
      console.log(r.ok ? `  added ${m.label} (${m.target} ${m.session || 'default'}); it is in the sidebar` : `  FAILED ${m.label}: ${r.out}\n    by hand: herdr ${r.argv.join(' ')}`);
      bad += !r.ok;
    }
    return bad ? 1 : 0;
  }

  throw new UsageError(`machine: unknown subcommand ${clean(sub)}\n  maw herdr machine --help`);
}
