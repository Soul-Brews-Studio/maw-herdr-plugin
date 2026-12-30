import { asksOnScreen } from './mod.asksOnScreen.ts';
import type { Roster, RunHerdr } from './types.ts';

type Seen = { kind: string; seq: number; id?: string; since?: number; looks: number; lookedAt: number; asks: boolean };

const SECOND_LOOK_MS = 900;  // the boxes may still be on their way when the agent stops
const STILL_ASKS_MS = 5_000; // somebody may answer or cancel without herdr noticing
const STEADY_MS = 10_000;    // a change noticed after a longer gap has no honest time

export type Look = (signal: AbortSignal) => Promise<void>;

/**
 * What herdr does not say about the agents of this computer: since when, and whether a stopped one asks with boxes.
 * It returns the screens worth a look. The caller reads them beside the roster, never within it: a slow computer
 * would otherwise show no agents at all. What a look finds is in the next roster.
 */
export function createRosterSense(run: RunHerdr) {
  let seen = new Map<string, Seen>(), last = 0;
  return (roster: Roster, now = Date.now()): Look[] => {
    const steady = now - last < STEADY_MS, next = new Map<string, Seen>();
    const looks: Look[] = [];
    for (const session of roster.sessions) for (const window of session.windows) {
      if (!window.agent) continue;
      const key = `${session.name}:${window.index}`, target = roster.targets.get(key)!;
      // herdr turns "done" into "idle" when somebody looks at the pane: the same rest, not a new state.
      const kind = window.status === 'done' || window.status === 'idle' ? 'rest' : window.status!;
      const was = seen.get(key), same = was && was.id === window.id;
      // looks: 0 = just stopped, two looks to go; 1 = one to go; 2 = settled.
      const me: Seen = same && was.kind === kind && was.seq === target.pane.seq ? was
        : { kind, seq: target.pane.seq, id: window.id, since: same && steady ? now : undefined, looks: same ? 0 : 1, lookedAt: 0, asks: false };
      next.set(key, me);
      if (kind === 'rest') {
        const due = me.asks ? now - me.lookedAt >= STILL_ASKS_MS : me.looks < 2 && now - me.lookedAt >= SECOND_LOOK_MS;
        if (due) looks.push(async signal => {
          let screen: string | undefined;
          me.looks++; me.lookedAt = Date.now(); // before the read: a screen that never answers must not stop the others
          try { screen = await run(['--session', target.session, 'pane', 'read', target.pane.id, '--source', 'visible', '--lines', '60', '--format', 'text'], signal); }
          catch (error) { if (signal.aborted) throw error; /* an unreadable screen changes nothing */ }
          me.lookedAt = Date.now();
          if (screen !== undefined) me.asks = asksOnScreen(screen);
        });
        if (me.asks) window.status = 'blocked';
      }
      if (me.since) window.since = Math.floor(me.since / 1000);
    }
    seen = next; last = now;
    return looks;
  };
}
