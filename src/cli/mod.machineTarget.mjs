// hey/peek on a machine herdr already knows: `<machine>:<target>`.
// Everything runs through `herdr --machine <label> ...` (herdr's own ssh route): no listener, no token.
// What comes back is untrusted text, so it is capped, timed out and stripped before it is printed.
import { spawn } from 'node:child_process';
import { basename } from 'node:path';

export const MAX_BYTES = 4 * 1024 * 1024;
export const TIMEOUT_MS = Number(process.env.MAW_HERDR_MACHINE_TIMEOUT_MS) > 0 ? Number(process.env.MAW_HERDR_MACHINE_TIMEOUT_MS) : 15_000;

/** Drop escape sequences, controls and bidi/zero-width characters. `keepLines` keeps \n and \t (pane text). */
export function clean(value, keepLines = false) {
  let s = String(value ?? '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '')           // OSC
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]?/g, '')                      // CSI
    .replace(/\x1b[PX^_][^\x1b]*(?:\x1b\\)?/g, '')                 // DCS, SOS, PM, APC
    .replace(/\x1b[ -~]?/g, '');                                   // any other ESC pair
  s = keepLines ? s.replace(/\r\n?/g, '\n') : s;
  s = s.replace(keepLines ? /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g : /[\x00-\x1f\x7f-\x9f]/g, '');
  return s.replace(/[؜​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, '');
}

/** Run `herdr --machine <label> ...argv`, argv array only. Rejects with a one-line message. */
export function herdrMachine(label, argv, { timeout = TIMEOUT_MS } = {}) {
  return new Promise((ok, fail) => {
    const fix = `herdr --machine ${label} ${argv.slice(0, 2).join(' ')}`;
    const child = spawn('herdr', ['--machine', label, ...argv], { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = []; const err = [];
    let size = 0; let done = false;
    const end = (fn, value) => { if (done) return; done = true; clearTimeout(timer); child.kill('SIGKILL'); fn(value); };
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

/** Enabled machine labels, from the read-only `herdr machine list`. */
export async function machineLabels() {
  const text = await new Promise((ok, fail) => {
    const child = spawn('herdr', ['machine', 'list'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const out = []; let size = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); fail(new Error('timeout')); }, TIMEOUT_MS);
    child.stdout.on('data', d => { size += d.length; if (size <= MAX_BYTES) out.push(d); });
    child.on('error', fail);
    child.on('close', () => { clearTimeout(timer); ok(Buffer.concat(out).toString('utf8')); });
  }).catch(() => '');
  return text.split('\n').map(l => l.split('\t')).filter(c => c.length >= 5 && c[4].trim() === 'enabled').map(c => clean(c[1]).trim()).filter(Boolean);
}

/** Labels a machine word means: the exact label, else every label starting `<word>-`. */
export function matchMachines(labels, word) {
  if (!word) return [];
  if (labels.includes(word)) return [word];
  return labels.filter(l => l.startsWith(`${word}-`));
}

const oracleVariants = s => (s.endsWith('-oracle') ? [s, s.slice(0, -7)] : [s, `${s}-oracle`]);

/** The first tier with hits wins: pane id, title, title +/- "-oracle", cwd basename (same rule). */
export function matchAgents(agents, target) {
  const title = a => String(a.terminal_title_stripped ?? '');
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

const row = (m, a) => `${clean(m)}:${clean(a.pane_id)} ${clean(a.terminal_title_stripped)}`;

/**
 * Resolve `<machine>:<target>` after local resolution found nothing.
 * Returns null when the part before the colon is not a machine (the caller keeps its own error),
 * else { machine, agent } or throws with the candidates listed.
 */
export async function resolveMachineTarget(raw) {
  const at = raw?.indexOf(':') ?? -1;
  if (at < 1 || at === raw.length - 1) return null;
  const word = raw.slice(0, at); const target = raw.slice(at + 1);
  const machines = matchMachines(await machineLabels(), word);
  if (!machines.length) return null;

  const found = []; const failed = []; const listed = new Map();
  await Promise.all(machines.map(async m => {
    try {
      const agents = JSON.parse(await herdrMachine(m, ['agent', 'list'])).result?.agents ?? [];
      listed.set(m, agents);
      const { tier, hits } = matchAgents(agents, target);
      for (const a of hits) found.push({ machine: m, agent: a, tier });
    } catch (e) { failed.push(`${m}: ${e instanceof SyntaxError ? 'answered something that is not JSON' : e.message.split('\n')[0]}`); }
  }));
  const best = Math.min(...found.map(f => f.tier));
  const hits = found.filter(f => f.tier === best).sort((x, y) => row(x.machine, x.agent).localeCompare(row(y.machine, y.agent)));
  if (hits.length === 1) return { machine: hits[0].machine, agent: hits[0].agent, how: ['pane', 'title', 'title (-oracle)', 'cwd'][best] };
  const notes = failed.map(f => `  unreachable: ${f}`);
  if (hits.length > 1) {
    const first = hits[0];
    throw new Error(`'${raw}' matches ${hits.length} agents — nothing was done. Name one:\n${hits.map(h => `  ${row(h.machine, h.agent)}`).join('\n')}${notes.length ? `\n${notes.join('\n')}` : ''}\n  by pane id: maw herdr peek ${clean(first.machine)}:${clean(first.agent.pane_id)}`);
  }
  const all = [...listed].flatMap(([m, as]) => as.map(a => `  ${row(m, a)}`));
  throw new Error(`no agent '${clean(target)}' on ${machines.map(clean).join(', ')}${all.length ? `. Agents there:\n${all.join('\n')}` : failed.length ? '' : ' (it runs no agents)'}${notes.length ? `\n${notes.join('\n')}` : ''}\n  list them: herdr --machine ${clean(machines[0])} agent list`);
}

/** The prompt call. `--` only when the text starts with a dash, so herdr does not read it as a flag. */
export const promptArgv = (pane, message) => ['agent', 'prompt', pane, ...(message.startsWith('-') ? ['--'] : []), message];
export const readArgv = (pane, lines) => ['agent', 'read', pane, '--source', 'visible', '--lines', String(lines), '--format', 'text'];

export const short = (s, n = 80) => { const t = clean(s); return t.length > n ? `${t.slice(0, n)}… (${t.length} chars)` : t; };
