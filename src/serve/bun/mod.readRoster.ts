import { BackendError, type Pane, type Roster, type RunHerdr, type Session } from "./types.ts";

function invalid(message: string): never { throw new BackendError("backend_error", message); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("invalid herdr JSON object");
  return value as Record<string, unknown>;
}
function unwrap(raw: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { invalid("invalid herdr JSON object"); }
  for (;;) {
    const obj = object(value);
    if (Object.hasOwn(obj, "error") && obj.error !== null) invalid("herdr returned an error");
    if (Object.hasOwn(obj, "result")) value = obj.result;
    else if (Object.hasOwn(obj, "snapshot")) value = obj.snapshot;
    else return obj;
  }
}
// Go's JSON string fields accept null/missing as empty, but reject other types.
function string(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") invalid("invalid herdr string field");
  return value;
}
// Fields a newer or older herdr may leave out or change: never a reason to refuse the whole roster.
const optional = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 256) : "";
/** The repository of a folder. "…/solis-oracle.wt-photos" is the same one at another thing: "solis-oracle photos". */
function repository(cwd: string): string {
  const name = cwd.match(/github\.com\/[^/]+\/([^/]+)/)?.[1] || cwd.split("/").filter(Boolean).at(-1) || "";
  return name.replace(/\.wt-(?:\d+-)?/, " ");
}
/**
 * No two agents under one name: a page that hears "tide is at work" looks the agent up by name, and takes "tide" and
 * "tide-oracle" for the same. The second one says what it is about, or gets a number. Shells keep their names.
 */
export function nameApart(sessions: Session[], given = new Map<string, { own: string; name: string }>()): void {
  const key = (name: string) => name.toLowerCase().replace(/-oracle$/, "");
  const windows = sessions.flatMap(session => session.windows);
  const taken = new Set(windows.filter(window => !window.agent).map(window => key(window.name)));
  // A conversation keeps the name it was given: its topic changes with the work, and a page files questions by name.
  const kept = new Set<unknown>(), next: typeof given = new Map();
  for (const window of windows) {
    const before = window.agent && window.id ? given.get(window.id) : undefined;
    if (!before || before.own !== window.name || taken.has(key(before.name))) continue;
    window.name = before.name; taken.add(key(before.name)); kept.add(window); next.set(window.id!, before);
  }
  for (const window of windows) {
    if (!window.agent || kept.has(window)) continue;
    const own = window.name;
    if (taken.has(key(own)) && window.topic && key(window.topic) !== key(own)) window.name = `${own} · ${[...window.topic].slice(0, 32).join("").trim()}`;
    for (let n = 2; taken.has(key(window.name)); n++) window.name = `${own} ${n}`;
    taken.add(key(window.name));
    if (window.id && !next.has(window.id)) next.set(window.id, { own, name: window.name });
  }
  given.clear(); for (const [id, name] of next) given.set(id, name);
}
export async function readRoster(run: RunHerdr, signal: AbortSignal, given?: Map<string, { own: string; name: string }>): Promise<Roster> {
  const result: Roster = { runningSessions: [], sessions: [], targets: new Map() };
  const list = unwrap(await run(["session", "list", "--json"], signal));
  if (!Array.isArray(list.sessions)) invalid("invalid herdr session list");
  const seenSessions = new Set<string>();
  for (const item of list.sessions) {
    const server = object(item), serverName = string(server.name);
    if (!serverName || typeof server.running !== "boolean" || seenSessions.has(serverName)) invalid("invalid or duplicate herdr session");
    seenSessions.add(serverName);
    if (!server.running) continue;
    result.runningSessions.push(serverName);
    const snap = unwrap(await run(["--session", serverName, "api", "snapshot"], signal));
    if (snap.protocol !== 22 || !Array.isArray(snap.workspaces) || !Array.isArray(snap.panes)) invalid("invalid herdr protocol-22 snapshot");
    const spaces = new Map<string, Session>();
    const labels = new Map<string,string>();
    for (const item of snap.workspaces) {
      const space = object(item), id = string(space.workspace_id), title = string(space.label).trim();
      labels.set(id,string(space.label));
      if (!id || spaces.has(id)) invalid("invalid or duplicate workspace");
      const name = Buffer.from(serverName).toString("base64url") + "/" + Buffer.from(id).toString("base64url");
      // the name stays an opaque id (herdr names may hold any character); the label is what a dashboard shows
      spaces.set(id, { name, label: serverName + "/" + (title || id), source: "local", windows: [] });
    }
    // herdr 0.9.5 sends no pane.title: an agent's own name stands in snapshot.agents, its topic in the terminal title.
    const known = new Map<unknown, { name?: unknown; state_change_seq?: unknown }>();
    if (Array.isArray(snap.agents)) for (const agent of snap.agents) known.set(agent?.pane_id, agent);
    const seenPanes = new Set<string>();
    for (const item of snap.panes) {
      const p = object(item);
      const pane: Pane = { workspaceLabel: labels.get(string(p.workspace_id)), id: string(p.pane_id), workspace: string(p.workspace_id), agent: string(p.agent), label: string(p.label), title: string(p.title), topic: optional(p.title) || optional(p.terminal_title_stripped), called: optional(known.get(p.pane_id)?.name), seq: Number(known.get(p.pane_id)?.state_change_seq) || 0, cwd: string(p.cwd), focused: p.focused as boolean, status: string(p.agent_status) };
      if (!["idle", "working", "blocked", "done", "unknown"].includes(pane.status)) invalid("invalid pane agent status");
      const space = spaces.get(pane.workspace), prefix = pane.workspace + ":p";
      const number = pane.id.slice(prefix.length), n = Number.parseInt(number, 36);
      if (!space || typeof pane.focused !== "boolean" || !pane.id.startsWith(prefix) || !/^[0-9a-z]+$/i.test(number) || !Number.isSafeInteger(n) || n < 0 || seenPanes.has(pane.id)) invalid("invalid or ambiguous pane identity");
      seenPanes.add(pane.id);
      // herdr pane ids count in base 36 (p8, pC, p14). The dashboard, WS and
      // delivery claims name a pane by its decimal window index, so the
      // roster must too: keyed by the raw digits, `:12` would be pane p12 here
      // but pane pC on the dashboard.
      const target = space.name + ":" + n;
      if (result.targets.has(target)) invalid("duplicate pane target");
      const agent = pane.agent.trim(), conversation = optional((p.agent_session as { value?: unknown } | null | undefined)?.value);
      // "claude" and "Claude Code" say what runs there, not who it is or what it is about.
      const kind = (value: string) => ["claude code", "claude", "codex", agent.toLowerCase()].includes(value.toLowerCase());
      const topic = kind(pane.topic) ? "" : pane.topic;
      const name = agent ? (kind(pane.called) ? "" : pane.called) || pane.label.trim() || repository(pane.cwd) || agent : pane.label || pane.title || pane.id;
      space.windows.push({ index: n, name, active: pane.focused, ...(pane.cwd ? { cwd: pane.cwd } : {}), status: pane.status, ...(agent ? { agent, ...(conversation ? { id: conversation } : {}), ...(topic ? { topic } : {}) } : {}) });
      result.targets.set(target, { session: serverName, pane });
    }
    for (const space of spaces.values()) {
      space.windows.sort((a, b) => a.index - b.index);
      result.sessions.push(space);
    }
  }
  result.sessions.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  nameApart(result.sessions, given);
  return result;
}
