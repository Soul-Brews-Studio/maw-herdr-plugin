// readRoster names each workspace by an opaque id and gives it a readable label (god showed the ids:
// "Z292ZXJub3Itc2lt/dzI" for governor-sim/w2, 2026-12-07).   bun utils/smoke-roster-label.ts
import { readRoster } from "../src/serve/bun/mod.readRoster.ts";
const snap = { protocol: 22,
  workspaces: [{ workspace_id: "w1", label: "" }, { workspace_id: "w2", label: "ปราชญ์เวียง" }],
  panes: [{ pane_id: "w1:p1", workspace_id: "w1", agent: "", label: "", title: "", cwd: "/home/nat", focused: true, agent_status: "unknown" },
          { pane_id: "w2:p1", workspace_id: "w2", agent: "claude", label: "", title: "", cwd: "/home/nat", focused: true, agent_status: "idle" }] };
const run = async (args: string[]) => JSON.stringify(args[0] === "session" ? { result: { sessions: [{ name: "governor-sim", running: true }] } } : { result: snap });
const roster = await readRoster(run as never, new AbortController().signal);
const got = roster.sessions.map(s => [s.name, s.label]);
const want = [["Z292ZXJub3Itc2lt/dzE", "governor-sim/w1"], ["Z292ZXJub3Itc2lt/dzI", "governor-sim/ปราชญ์เวียง"]];
const ok = JSON.stringify(got) === JSON.stringify(want);
console.log(ok ? "ok   roster labels: " + JSON.stringify(got) : "FAIL roster labels: " + JSON.stringify(got));
process.exit(ok ? 0 : 1);
