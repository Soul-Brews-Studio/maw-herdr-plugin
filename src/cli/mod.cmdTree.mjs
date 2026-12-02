// maw herdr tree — the layout as a tree: session → workspace → the worktree it has open.
// Read-only. Locally it draws the same listing `maw herdr ls --json` prints; with
// --machine it asks that machine's herdr over herdr's own SSH route.
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';

export const TREE_HELP = `maw herdr tree [--session <s>] [--machine <label>] [--json]
  The herdr layout as a tree: each session, its workspaces in sidebar order, and under a
  workspace the git worktree it has open. Read-only.
    [*] working   [!] blocked   (idle and done carry no mark)
  --session <s>      only that session
  --machine <label>  a saved SSH machine instead of this one (see: herdr machine list)
  --json             the same tree as JSON
  A label that is not plain ASCII is shown as the checkout's folder name, so columns align.`;

const MARK = { working: '[*] ', blocked: '[!] ' };
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function treeArgs(args, UsageError) {
  const o = { session: null, machine: null, json: false, help: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') o.json = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--session' || a === '--machine') {
      const value = args[++i];
      if (!value || value.startsWith('-')) throw new UsageError(`${a} needs a value\n  maw herdr tree ${a} ${a === '--session' ? '<session>' : '<label>'}\n  ${a === '--session' ? 'maw herdr ls --sessions' : 'herdr machine list'}`);
      o[a.slice(2)] = value;
    } else throw new UsageError(`unknown argument: ${a}\n  maw herdr tree --help`);
  }
  return o;
}

/** Shown name: the label, unless it has characters a terminal may draw at another width. */
export function displayLabel(label, checkout) {
  const text = String(label ?? '');
  if (/^[\x20-\x7e]+$/.test(text)) return text;
  return (checkout && basename(checkout)) || text || '?';
}

/** Sessions in first-seen order, each with its workspaces and their worktrees. Pure. */
export function buildTree(listing, { session = null } = {}) {
  const byKey = new Map();
  for (const wt of listing.worktrees ?? []) {
    for (const at of wt.workspaces ?? []) {
      const key = `${at.session}\u0000${at.id}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push({ repo: wt.repo ?? null, branch: wt.branch ?? null, linked: !!wt.linked, path: wt.path ?? null });
    }
  }
  const sessions = [];
  const index = new Map();
  for (const w of listing.workspaces ?? []) {
    if (session && w.session !== session) continue;
    if (!index.has(w.session)) { index.set(w.session, { session: w.session, workspaces: [] }); sessions.push(index.get(w.session)); }
    index.get(w.session).workspaces.push({
      id: w.id, label: displayLabel(w.label, w.checkout), status: w.status ?? 'unknown',
      panes: w.panes ?? 0, agents: w.agents ?? 0, checkout: w.checkout ?? null,
      worktrees: byKey.get(`${w.session}\u0000${w.id}`) ?? [],
    });
  }
  return sessions;
}

/** The drawing: ├── and │ for an entry that has a next sibling, └── for the last. Pure. */
export function renderTree(sessions) {
  const lines = [];
  for (const s of sessions) {
    lines.push(s.session);
    const idWidth = Math.max(0, ...s.workspaces.map(w => String(w.id).length));
    const labelWidth = Math.max(0, ...s.workspaces.map(w => (MARK[w.status] ?? '').length + w.label.length));
    s.workspaces.forEach((w, i) => {
      const last = i === s.workspaces.length - 1;
      const name = `${MARK[w.status] ?? ''}${w.label}`;
      lines.push(`${last ? '└── ' : '├── '}${String(w.id).padEnd(idWidth)}  ${name.padEnd(labelWidth)}  ${plural(w.panes, 'pane')} · ${plural(w.agents, 'agent')}`);
      w.worktrees.forEach((wt, j) => {
        const end = j === w.worktrees.length - 1;
        const branch = wt.branch ? ` (${wt.branch})` : '';
        lines.push(`${last ? '    ' : '│   '}${end ? '└── ' : '├── '}${wt.repo ?? (wt.path && basename(wt.path)) ?? '?'}${branch}${wt.linked ? '  linked worktree' : ''}`);
      });
    });
  }
  return lines;
}

function herdrMachine(machine, argv) {
  let out;
  try {
    out = execFileSync('herdr', ['--machine', machine, ...argv], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const detail = (err.stderr || err.message || '').toString().trim().split('\n')[0];
    throw new Error(`tree: herdr could not reach machine '${machine}': ${detail}\n  herdr machine list`);
  }
  try { return JSON.parse(out).result ?? {}; } catch { throw new Error(`tree: machine '${machine}' answered something that is not JSON\n  herdr --machine ${machine} ${argv.join(' ')}`); }
}

/** A remote machine's listing in the shape `ls --json` has. Its worktree is what herdr itself
 *  knows of each workspace: repo and linked, no branch (git is on the other machine). */
function remoteListing(machine) {
  const spaces = herdrMachine(machine, ['workspace', 'list']).workspaces ?? [];
  const agents = herdrMachine(machine, ['agent', 'list']).agents ?? [];
  const agentCount = new Map();
  for (const a of agents) {
    const ws = String(a.pane_id ?? '').split(':')[0];
    agentCount.set(ws, (agentCount.get(ws) ?? 0) + 1);
  }
  const workspaces = [];
  const worktrees = [];
  for (const w of spaces) {
    const checkout = w.worktree?.checkout_path ?? null;
    workspaces.push({ session: machine, id: w.workspace_id, label: w.label, status: w.agent_status ?? 'unknown', panes: w.pane_count ?? 0, agents: agentCount.get(w.workspace_id) ?? 0, checkout });
    if (w.worktree) worktrees.push({ repo: w.worktree.repo_name ?? null, branch: null, linked: !!w.worktree.is_linked_worktree, path: checkout, workspaces: [{ session: machine, id: w.workspace_id }] });
  }
  return { workspaces, worktrees };
}

function localListing(entry) {
  let out;
  try {
    out = execFileSync(process.execPath, [entry, 'ls', '--json'], { encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const detail = (err.stderr || err.message || '').toString().trim().split('\n')[0];
    throw new Error(`tree: the workspace listing failed: ${detail}\n  maw herdr ls --json`);
  }
  // ls prints warnings ahead of the JSON on the same stream in some cases; the listing is the last line.
  const line = out.trim().split('\n').filter(l => l.startsWith('{')).pop();
  try { return JSON.parse(line); } catch { throw new Error('tree: the workspace listing is not JSON\n  maw herdr ls --json'); }
}

export async function cmdTree(args, { UsageError = Error, entry } = {}) {
  const o = treeArgs(args, UsageError);
  if (o.help) return void console.log(TREE_HELP);
  const listing = o.machine ? remoteListing(o.machine) : localListing(entry);
  const sessions = buildTree(listing, { session: o.session });
  if (o.json) return void console.log(JSON.stringify({ command: 'tree', scope: 'herdr', json: true, machine: o.machine, sessions }));
  if (!sessions.length) {
    console.log(o.session ? `no workspaces in session '${o.session}'` : 'no workspaces in any running herdr session');
    console.log(`  ${o.machine ? `herdr --machine ${o.machine} workspace list` : 'maw herdr ls --sessions'}`);
    process.exitCode = o.session ? 1 : 0;
    return;
  }
  for (const line of renderTree(sessions)) console.log(line);
}
