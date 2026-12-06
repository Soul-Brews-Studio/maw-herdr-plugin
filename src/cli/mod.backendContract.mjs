// The backend contract (maw host, MAW_BACKEND_CONTRACT=1): `ls --json` and `resolve <target> --json` in the shape the host reads.
// Only used when the host itself asks; without the variable every verb keeps its own output.
// Exactly one JSON document goes to stdout; every string that came from herdr is cleaned first.
import { TargetError, resolveAgent } from './mod.target.mjs';
import { clean, resolveMachineTarget } from './mod.machineTarget.mjs';

export const contractMode = () => process.env.MAW_BACKEND_CONTRACT === '1';

const text = v => clean(typeof v === 'string' ? v : '');

/** One local agent pane as a contract row. */
export function agentRow(a) {
  const pane = text(a.pane); const session = text(a.session); const workspace = text(a.workspace);
  return {
    id: `${session}/${pane}`,
    name: text(a.name) || workspace || pane,
    session, pane, workspace,
    kind: text(a.agent),
    status: text(a.status),
    cwd: text(a.cwd),
  };
}

/** `ls --json` and `ls --agents --json`: one row per agent pane. */
export async function contractLs({ roster }) {
  console.log(JSON.stringify((await roster()).map(agentRow)));
}

/** `resolve <target> --json`: what `hey <target>` would deliver to. Never acts. */
export async function contractResolve(args, { roster, UsageError, resolveFleetTarget }) {
  const target = args.find(a => a !== '--json' && !a.startsWith('-'));
  if (!target) throw new UsageError('resolve needs a target: maw herdr resolve <target> --json');
  const out = matches => console.log(JSON.stringify({ matches }));
  const local = ({ id, name, session, pane, kind, status, cwd }) => ({ id, name, session, pane, kind, status, cwd });
  // `hey` asks the federation first; resolveFleetTarget returns null when no node answers or the prefix is not a node,
  // and hey then falls through to local resolution, so this does too.
  const fleet = await resolveFleetTarget(target);
  if (fleet) {
    const pane = text(fleet.pane);
    const row = { id: `${text(fleet.node)}/${pane}`, name: text(fleet.handle) || pane, node: text(fleet.node), pane };
    if (fleet.via) row.via = text(fleet.via);
    return out([row]);
  }
  const all = await roster();
  try {
    out([local(agentRow(resolveAgent(all, target, 'hey')))]);
    return;
  } catch (err) {
    if (!(err instanceof TargetError)) throw err;
    if (err.code === 'ambiguous') return out(err.candidates.map(a => local(agentRow(a))));
    if (err.code !== 'not-found' && err.code !== 'empty') return out([]);
  }
  // Local found nothing: `hey` would try `<machine>:<target>`.
  let remote;
  try { remote = await resolveMachineTarget(target, { verb: 'hey' }); } catch (e) {
    const msg = String(e?.message ?? e);
    // a clean "no such agent there" is an answer; a machine that did not answer is not
    if (/^no agent '/.test(msg) && !msg.includes('\n  unreachable:')) return out([]);
    throw new Error(clean(msg.split('\n')[0]).slice(0, 300));
  }
  if (!remote) return out([]);
  const pane = text(remote.agent.pane_id); const machine = text(remote.machine);
  out([{ id: `${machine}/${pane}`, name: text(remote.agent.terminal_title_stripped) || pane, machine, pane }]);
}
