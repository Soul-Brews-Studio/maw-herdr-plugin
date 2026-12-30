import { createHash } from 'node:crypto';
import { runHerdr } from './mod.runHerdr.ts';
import { BackendError, type Session, type Window } from './types.ts';

const EVERY_MS = 5_000, KEEP_MS = 30_000, MAX_ROWS = 1000;
const STATUS: Record<string, string> = { waiting: 'blocked', working: 'working', finished: 'done', free: 'idle' };
// Bridge and Village print this address when a row has no folder, so it is readable. The "~" keeps it apart from the
// addresses of this computer, which are base64url and never hold one.
const word = (value: string) => value.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-');
const text = (value: unknown, limit = 256) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim().slice(0, limit) : '';
const list = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.filter(item => item && typeof item === 'object' && !Array.isArray(item)) : [];

/** The sessions of the other computers in the answer of a list command; this computer's own rows are left out. */
export function parseMoreComputers(raw: string): Session[] {
  const computers = JSON.parse(raw)?.computers;
  if (!Array.isArray(computers)) throw new Error('no computers in the answer');
  const sessions = new Map<string, Session>();
  let rows = 0;
  for (const computer of list(computers)) {
    const host = text(computer.name);
    if (!host || computer.here === true) continue;
    for (const team of list(computer.teams)) {
      const title = text(team.name) || 'default', name = `${word(host)}~${word(text(team.account))}/${word(title)}`;
      // `source` is an address for the pages that show "via <host>"; nothing is ever fetched from it.
      const session = sessions.get(name) ?? { name, label: `${host}/${title}`, source: `http://${host.toLowerCase().replace(/[^a-z0-9.-]+/g, '-')}`, host, readOnly: true, windows: [] };
      const taken = new Set(session.windows.map(window => window.index));
      for (const row of list(team.sessions)) {
        const conversation = text(row.id), oracle = text(row.oracle);
        if (!conversation || !oracle || rows >= MAX_ROWS) continue;
        // Stable for one conversation, so a page keeps its place when the list changes.
        const index = createHash('sha256').update(conversation).digest().readUInt32BE(0);
        if (taken.has(index)) continue;
        taken.add(index); rows++;
        const topic = text(row.about);
        const window: Window = { index, name: oracle, active: false, status: computer.answers === false ? 'unknown' : STATUS[text(row.state)] ?? 'unknown',
          agent: text(row.agent) || 'claude', id: conversation, ...(topic ? { topic } : {}), readOnly: true };
        session.windows.push(window);
      }
      if (session.windows.length) sessions.set(name, session);
    }
  }
  return [...sessions.values()];
}

/**
 * Other computers, only to look at, out of a list command the operator named (--more "desk list").
 * Nobody waits for it: refresh() starts it at most every 5 s, and only a page asking for the fleet calls refresh().
 */
export function createMoreComputers(command: string[] | undefined) {
  let last: Session[] = [], answered = 0, asked = 0, asking = false, told = false;
  return {
    refresh(signal: AbortSignal, now = Date.now()): Promise<void> | undefined {
      if (!command?.length || asking || signal.aborted || now - asked < EVERY_MS) return;
      asking = true; asked = now;
      return runHerdr(command[0], command.slice(1), signal).then(raw => { last = parseMoreComputers(raw); answered = Date.now(); told = false; })
        .catch(error => {
          // One missed answer keeps the last list; see sessions(). Said once, or a typo in --more would never show.
          if (!told && !signal.aborted) console.error(`maw herdr serve: --more "${command[0]}" gave no list (${error instanceof BackendError ? 'the command failed or took too long' : 'its answer is not the JSON described in the README'}); run your --more command by hand to see why.`);
          told = true;
        })
        .finally(() => { asking = false; });
    },
    /** Copies: the caller renames twins. A list that has not been confirmed for 30 s is not shown any more. */
    sessions: (own: Set<string | undefined>, now = Date.now()): Session[] => now - answered < KEEP_MS ? last.map(session => ({ ...session, windows: session.windows.filter(window => !own.has(window.id)).map(window => ({ ...window })) })).filter(session => session.windows.length) : [],
  };
}
