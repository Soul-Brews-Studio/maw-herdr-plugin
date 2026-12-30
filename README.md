# maw-herdr-plugin

`maw herdr ls/a/wake/hey/peek` — maw's own verbs, pointed at
[herdr](https://herdr.dev). Dev-tier JS plugin (`runtime: "bun-dev"`). The
dashboard server is TypeScript on Bun — no compiler, no native helper.

## Install

```
maw plugin install Soul-Brews-Studio/maw-herdr-plugin
maw herdr --help
```

Update: `maw plugin update herdr`

## Quick start

```
maw herdr ls                     # workspaces, grouped machine → repo → worktree
maw herdr ls resumable           # worktrees with a conversation to resume
maw herdr wake neo --dry-run     # what waking an oracle would do
maw herdr peek neo               # read an agent's pane
```

The command is `herdr`, not `herder`. Every verb is listed under [Verbs](#verbs).

## Verbs

```bash
maw herdr ls                    # workspaces, grouped machine → repo → worktree
maw herdr ls --path             # ...each workspace's checkout path beneath it
maw herdr ls resumable          # every worktree in one state: running|open|resumable|cold
maw herdr ls --sessions         # herdr server instances
maw herdr ls --agents           # every agent pane, every session
maw herdr ls --json             # any of the above, as JSON
maw herdr a <target|session>    # focus a target or attach a session; a stopped one starts after asking
maw herdr wake <oracle> [--engine <kind>] [--prompt <text>] [--attach]
maw herdr work <repo|.|path|url> [task]  # open a repo, or one task worktree (agents/<slug>), as a space
                                #   with an agent — maw-rs `maw work`; a URL clones when missing [--wt|--dry]
maw herdr wt <slug> [--base REF] [--issue N] [--engine claude|codex|omx] [--brief <text>] [--repo <path>] [--dry]
                                #   the /herdr-wt flow: <repo>/wt/<slug>-<owner>[-issue<N>]-<day> from origin/<default>,
                                #   locked, token fixed, engine started via the pane's shell, agent named, briefed by pane id
maw herdr handover <space> <oracle> [--issue N]  # hand a space's repo to another oracle: wt in its repo, first step
                                #   /incubate <org>/<repo> --wt <slug>; the old space closes only when clean AND its agent idle
maw herdr hey <target> <msg>    # submit a prompt to an agent  (or <machine>:<target>)
maw herdr peek <target>         # read what an agent's pane shows [--lines N]
maw herdr resolve [<target>]    # what a target resolves to, and how; never acts
maw herdr restart [<target>]    # quit the agent, relaunch it in the same pane and name
maw herdr resume [<target>]     # start the agent on its worktree's newest transcript
maw herdr restore [<name>]      # list / bring back worktrees whose FOLDER is gone (branch + transcript remain)
maw herdr ls restorable         # the same list as an ls state [--json]
maw herdr kill [<target>]       # ctrl+c the agent until it exits; the pane stays
maw herdr close [<target>]      # close the herdr space; the worktree stays [--force]
maw herdr join <target>...      # bring agents' real panes into your tab (alias: here) [--cols|--rows|--main]
maw herdr break [<target>...]   # move panes out to a space of their own (alias: back) [--into|--label]
maw herdr layout cols|rows|main # re-tile the tab you are in, keeping the panes' order
maw herdr whoami                # the pane this really runs in — HERDR_PANE_ID goes stale on a move
maw herdr tree                  # the layout as a tree: session → workspace → its worktree ([*] working, [!] blocked)
maw herdr tree --machine <label>   # the same for a saved SSH machine (herdr machine list)
maw herdr machine               # saved SSH machines, then parked ones (alias: machine ls) [--json]
maw herdr machine park          # save the list, then remove every saved machine from this client [<name>...] [--dry]
maw herdr machine restore       # add parked machines back [<name>...] [--dry]
maw herdr machine a [<name>...] # machines back in the sidebar, by label, ssh host or any part of the name (a,b = a b);
                                #   no name, or one that fits several: pick from a numbered list (1,3 or all) [--dry]
maw herdr watch [<target>]      # be told when that agent finishes [--every] [--stop] [--list]
maw herdr inbox                 # notes addressed to this pane (watch results, replies); read-only
maw herdr reply <target> <text> # file an answer in that pane's inbox, signed by this pane
maw herdr audit                 # report only: gone, orphan, idle, behind, merged
maw herdr clean [--go|--pick]   # remove gone + merged worktrees (plan unless --go/--pick)
maw herdr sync [--go|--pick]    # make herdr and git agree (plan unless --go/--pick)
maw herdr federation            # draw the cross-machine mesh (alias: fed)
```

`--help` or `-h` after any verb prints the usage instead of failing as an
unknown argument. For `hey` it counts only when no message follows the target,
so `maw herdr hey neo why does -h fail` still sends.

### Session vs. workspace

herdr's "session" is a server process (one socket); the tmux-session role —
the thing you actually attach to — is a **workspace**. `ls` lists workspaces,
not sessions. Measured: 8 sessions on the reference machine, 7 stopped/empty,
one running session holding 22 workspaces across 7 repos. `ls --sessions`
keeps the raw server listing if you need it.

`●` working, `○` idle. Branch/`↑↓` come from a local git read only — never a
fetch, never blocks on network.

### Worktree states

A worktree is in one of four states, whether or not a herdr space is open on it:

| state | meaning | who knows |
|---|---|---|
| running | an agent is live in a pane | herdr |
| open | a space is open, no agent | herdr |
| resumable | no space, but a transcript exists to resume from | a resume provider |
| cold | nothing | — |

Plain `ls` adds one line counting every checkout on disk by state
(`290 checkouts · 28 running · …` — "checkouts" because the tree's own footer
already says "worktrees" for linked worktrees with a space open); `ls <state>`
(or `--state <state>`) lists the worktrees in that state, repo → worktree, and
combines with `--path` and `--json`. `--json` keeps the `workspaces` array
(each row now carries `state` and `agents`) and adds `worktrees`, `states`
(the counts) and `providers`. A resumable row carries `resume.command`, the
agent's own resume line, runnable as printed; a transcript whose session id is
not a plain `[A-Za-z0-9._-]` token is never offered.

A listing can be short, and then it says so on stderr, each warning ending in
the command that shows the cause, and `--json` names what is missing:

- `incomplete`: herdr sessions whose `api snapshot` failed or did not parse.
  Their spaces are absent, so a worktree with a live agent in one of them shows
  as resumable or cold. Check with `herdr --session <name> api snapshot`.
- `unreadable`: repos `git worktree list` failed on (dubious ownership, a
  corrupt `.git/worktrees` entry). Their closed worktrees are absent from the
  counts. Check with `git -C <repo> worktree list`.

Both are empty arrays on a complete listing. The scan runs at most 8 gits at once.

Worktrees come from git: every repo under the ghq root (`$GHQ_ROOT`, else
`ghq root --all`, else `ghq_root` in `~/.maw/oracles.json`) with at least one
linked worktree, plus the repo of every open space. A repo that never used a
worktree and has no space open is a clone, not a workspace, and is not listed.

"Resumable" is the only state herdr cannot answer, so it comes from providers,
not from a path baked into the plugin. Two ship built in:

| provider | looks in | default root | override |
|---|---|---|---|
| `claude` | `<root>/<cwd with every non-alphanumeric as ->/*.jsonl` | `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects` | `MAW_HERDR_CLAUDE_ROOTS` |
| `codex` | `<root>/YYYY/MM/DD/rollout-*.jsonl`, matched on the `cwd` in the first line | `$CODEX_HOME/sessions`, else `~/.codex/sessions` | `MAW_HERDR_CODEX_ROOTS` |

Root lists are `:`-separated. A transcript under 1 KiB, or a Codex subagent
thread, is not counted as resumable. `MAW_HERDR_RESUME_PROVIDERS=claude` runs
only one; `MAW_HERDR_RESUME_PROVIDERS=none` runs none, and `ls` then reports
running, open and cold and never calls anything resumable. The interface a new
provider implements is documented at the top of `src/cli/mod.resumeProviders.mjs`.

### Wake

`maw herdr wake <oracle>` creates a workspace **inside the running session**
and starts the agent there, instead of spinning up a dedicated session per
oracle (the old behavior — `--own-session` restores it). Target resolves from
`~/.maw/oracles.json`: a registry name, `org/repo`, or a directory.

```bash
maw herdr wake neo --dry-run
maw herdr wake laris-co/neo-oracle --engine codex
maw herdr wake neo --prompt "recap the last session" --attach
```

### Targets — one grammar for every verb

| form | meaning |
|---|---|
| `self` | the pane you are typing in (from `HERDR_PANE_ID` + `HERDR_SOCKET_PATH`, checked against the process tree — the env goes stale when herdr moves a pane to another space); the default where a target is optional |
| `/abs/path`, `.`, `../x` | the git worktree containing that path (a linked worktree, never its main checkout, when you are inside one) |
| `w5D:p1` | a herdr pane id |
| `Soul-Brews-Studio/pulse-oracle` | `org/repo`, the form `maw locate` prints: that clone's main worktree under a ghq root, org and repo in any case, found even with no space open |
| `digger-oracle` `neo` | a name: exact label → a repo's main worktree → an oracle's main worktree (`neo` = `neo-oracle`) → unique substring |

An ambiguous target lists every candidate as a runnable command and exits 1;
nothing is picked for you. `--dry` (alias `--dry-run`) prints the resolution
and does nothing. `maw herdr resolve <target>` shows what any target means,
including worktrees with no open space; `resolve --list` shows everything it
can name. The resolver is `src/cli/mod.target.mjs`.

### Lifecycle — restart, resume, kill, close

All four take the target grammar above and honour `--dry`, which prints what the
target resolved to and the exact herdr commands, then does nothing. restart, kill
and close stop work, so they take an exact name, a path, a pane id or `self` only —
never a substring match — and a name or path that covers several agents is refused
with one command per pane, whichever pane has focus.

- **restart** reads the agent's argv from its *running process* — the pane's
  foreground pid from `herdr pane process-info`, argv from `/proc/<pid>/cmdline`
  (Linux) or `ps -p <pid>` (macOS, split as herdr reports it and only when the two
  agree) — quits it with Ctrl-C until the pid is gone, and relaunches it in the same
  pane under the same herdr name with `herdr agent start … -- <argv>`, where `<argv>`
  is everything after the agent's executable (after `claude` for a native agent,
  after the script for one run by its runtime, like `bun ~/.bun/bin/omp`). Repeated flags
  are dropped (a shell alias re-adds them on every relaunch) and, for claude and
  codex, the session is pinned to the one herdr reports for the pane. Any other kind
  is relaunched with its argv as read. `--channel <entry>` / `--no-channel` add or
  drop a claude development channel; the startup warning is accepted. A target with
  no live agent has no argv to read: restart fails and prints the `resume` command.
  Refused up front, before anything is stopped, with the commands to do it by hand:
  an agent under a wrapper (`omx` leading the process group around `codex` — herdr
  can relaunch the kind, not the wrapper), and an argv holding a control character
  (herdr refuses those). A relaunch herdr turns away as busy is retried for 5 s;
  one that still fails ends with the `resume` command. Secret-looking flag values
  (`--api-key`, `-c …api_key=…`) are redacted in every printed line and in the log.
- **restart self** from an agent's own `!` prompt, or any restart/kill whose target
  process is an ancestor of the command, hands off to a detached worker and returns
  at once; the worker logs to `~/.maw/herdr/lifecycle.log` (maw's state dir). With two
  agents in one worktree, `self` is exactly your pane; a name lists both panes.
- **resume** finds the newest transcript for the worktree through the resume
  providers (Claude and Codex, `MAW_HERDR_RESUME_PROVIDERS`, `MAW_HERDR_CLAUDE_ROOTS`,
  `MAW_HERDR_CODEX_ROOTS`), opens the worktree's space with
  `herdr worktree open --cwd <repo> --path <worktree>` if it has none, and starts the
  agent on that session, under a name no live agent holds (`name-2` otherwise). It
  refuses a target that already runs an agent, except a pane id (or `self`) at its
  shell prompt: that is how one of two agents in a worktree comes back, and kill
  prints exactly that command when a neighbour still runs. A session a live agent
  holds — anywhere — is never resumed a second time; the next newest is used.
- **kill** stops the agent; the pane and space stay, so `resume` can bring it back.
- **close** closes the space; the worktree and transcript stay. A space with a live
  agent, or a pane running any other job (a dev server, a test run), needs `--force`
  (the refusal lists the `kill` for each agent and a `pane read` for each job).

### Join, break, layout — moving panes

`join` brings agents' REAL panes into the tab you are in; `break` sends panes out to a
space of their own; `layout` re-tiles your tab. Nothing restarts — the process, its
history and scrollback move with the pane. Targets use the hey/peek grammar, so an agent
sitting in someone else's tab is still found by its agent name; a pane id names any pane.

```console
$ maw herdr join alpha beta              # three even columns: you, alpha, beta
  moved     alpha  wB:p1 → wA:p2  (wA:p1 keeps 0.333) · its space wB had nothing left and closed
  moved     beta   wC:p1 → wA:p3  (wA:p2 keeps 0.5)
  layout    wA:p1 40×40 (0.33w 1.00h) | wA:p2 40×40 (0.33w 1.00h) | wA:p3 40×40 (0.33w 1.00h)
$ maw herdr layout main --ratio 0.4      # you keep a 0.4 column on the left, the rest stack right
$ maw herdr back alpha                   # alpha to a new space named 'alpha'
```

What the verbs rely on, measured on herdr 0.9 (#88):

- `pane move --ratio R` is the share the **target** pane keeps, and `--split` takes only
  `right|down`. T panes share one area evenly when the k-th move splits the pane added
  before it with `1/(T−k+1)` — 0.333 then 0.5 for three.
- The share is set **in the move**. A `pane resize` afterwards is one more size change,
  and every size change makes a Claude Code pane redraw its whole screen.
- A pane keeps its id inside one workspace and gets a new one in another; a workspace
  left empty closes itself. `layout` therefore parks panes in a scratch tab of the SAME
  workspace and brings them back with their shares.
- A moved agent's `HERDR_PANE_ID` still names its old id. `--tell` sends it one line with
  the new id (off by default — a prompt starts a turn); `maw herdr whoami` shows the real one.

Every target is resolved before anything moves; an ambiguous one lists its panes and
nothing moves. A label another space already uses is refused with the two commands that
resolve it. `--dry` prints the exact `herdr pane move` lines.

### Restore — a worktree whose folder is gone

`resolve`, `ls` and `resume` start from checkouts that exist. A worktree whose folder
was removed is invisible to them, even when its branch and its agent transcripts are
all still here. `restore` starts from the transcripts instead.

```console
$ maw herdr restore                          # also: maw herdr ls restorable [--json]
  ↺ restorable — folder gone, branch and transcript still here (2)
    ~/code/github.com/org/alpha
      ├─ ↺ feat-x  local branch · claude 4 sessions 248 MB · newest 9d ago
      └─ ↺ spike-y  branch on origin · codex 1 session 3 MB · newest 2d ago
  ✗ not restorable (1)
      old-z — its branch is gone (tried old-z)
$ maw herdr restore feat-x                   # git worktree add <same path> feat-x, then resume
```

- It brings the worktree back at the **same path**. Claude keys its project directories by
  the encoded working directory, so a worktree recreated anywhere else would orphan the
  very transcripts it is rescuing.
- The branch is the one the newest transcript recorded, else the folder name. A branch
  that exists only on a remote is checked out with `--track -b`.
- A path git still registers with its folder missing gets `add -f`.
- A folder that came back **without** `.git` (something kept writing into the path) is
  moved aside to `<path>.husk-<time>`, the worktree is added, and its files are copied
  back where the checkout has none. The moved folder stays as the backup.
- Refused, changing nothing, each with the command that resolves it: a branch checked out
  in another worktree, a branch gone everywhere, an ambiguous name. A target whose folder
  exists is handed to `resume`. `--dry` prints the steps; `--no-resume` only puts the
  folder back.
- Listing reads only the head of each worktree-shaped transcript directory's newest file,
  plus the Codex head scan `ls resumable` already does, then two git calls per repo. On a
  machine with 248 Claude directories and 2,237 Codex rollouts it takes 0.11 s.

### Hey and peek — targeting

hey and peek take the grammar above. `self` is the agent in your own pane; a
path is the agent(s) whose cwd belongs to the worktree containing that path.
Neither ever falls back to name matching — a miss is an error, so `hey self`
from a bare shell cannot land in a workspace that merely has "self" in its
label. Names keep hey/peek's own agent tiers: pane id → agent name → workspace
label → tab label → unique prefix/substring. Workspace label is the handle that
always exists (agents are unnamed until `herdr agent rename`). Within one space
the focused pane, then the active tab, picks among that space's agents; across
two spaces or sessions nothing is picked. Ambiguous matches are listed, never
guessed:

```bash
$ maw herdr peek neo-oracle
'neo-oracle' matches 4 agent panes and none is focused:
    wD:p4    neo-oracle/neo         claude (working)
    wD:pS    neo-oracle/neo         omp (idle)
  target one by pane id: maw herdr peek wD:p4
```

`peek` always reads `--source visible` (the rendered viewport) — never
scrollback. herdr's own default (`recent`) drives the pane's real mouse-scroll
to fetch it, which is slow (13.8s vs ~0.1s, measured) and visibly hijacks the
operator's terminal. `--lines` (default 40) only trims what's already in view.

#### Parking saved machines

```bash
maw herdr machine                 # saved (in the sidebar) and parked (removed, kept in the save file)
maw herdr machine park            # save the list, then `herdr machine remove` each one
maw herdr machine a boxb          # only that one back in the sidebar
maw herdr machine restore         # every parked machine back
```

A machine is this client's connection only, so parking never touches the remote sessions or their agents.
`park` writes `~/.local/state/herdr-machine-park/<time>.json` first (`latest.json` points at the newest;
`MAW_HERDR_MACHINE_DIR` moves the folder) and each save also keeps the machines parked earlier, so parking twice
loses nothing. Names match the exact label first, then the ssh host, then any part of the label, target or session;
`park` and `restore` take every match. `a` with no name, or one name that fits several, shows a numbered list and asks
for one or several numbers (`3`, `1,3`, `all`, `q` to cancel) in a terminal, and prints the candidates as runnable lines
(exit 2) without one. `a` with several names needs each to fit exactly one machine, and adds nothing when one does not.
Names may be joined with commas everywhere: `a,b` is `a b`. `--dry` prints the plan and runs only `herdr machine list --json`.

`machine a` adds the machine with `herdr machine add`, run with no terminal, so herdr cannot ask anything. It never
runs `herdr --remote`: that attach can ask `restart the remote server now? [y/N]`, and a yes stops the remote server
with every pane and agent in it.

#### On another machine

```bash
maw herdr hey boxb-teamx:neo "run the suite"     # <machine>:<target>
maw herdr peek boxb:neo --lines 20               # a prefix up to a '-' asks every boxb-* machine
maw herdr hey boxb-teamx:neo "…" --dry           # shows the machine, pane and the call; sends nothing
```

`<machine>` is an enabled label from `herdr machine list`; herdr's own ssh setup does the reaching
(`herdr --machine <label> agent list|prompt|read`), so there is no listener, no token and nothing new for `serve`.
Local always wins: the target is resolved locally first, and only a miss whose part before the first `:` is a machine
goes remote. A prefix matching several machines must find the agent on exactly one, else the candidates are listed as
`<label>:<pane> <title>` (at most 50 rows). A prefix is only trusted when every machine it matches answered: if one timed
out or answered garbage, nothing is sent or read (exit 1) and the error names it and the exact label to use, e.g.
`maw herdr hey boxb-teamx:neo "…"`. The message is passed as one argument with no `--`: text starting with a dash
(`-x`, `--wait`) is sent as is, except `--session`, `--remote` and their `=` forms, which herdr itself would consume as
global options, so they are refused with exit 2. Pane ids and machine labels that are not `[A-Za-z0-9_][A-Za-z0-9_.:-]*`
(max 64 characters) are never used; those agents are skipped and counted in the error. On the machine the target matches a pane id, a title, the title with `-oracle` added or
removed, then the folder name of the cwd. Everything that comes back is untrusted: capped at 4 MiB, 15 s per call, and
escape sequences, control and bidi/zero-width characters are removed before printing.

### Watch and inbox — the return path for hey

`hey` sends; `watch` is how an answer comes back. `maw herdr watch <target>`
(default `self`) files a note in **this pane's** inbox when that agent next
finishes — busy (working, or blocked mid-task) to idle/done. It fires exactly
once per completion: herdr re-sends the same status on title changes and
follows idle with done, and none of that fires. `--every` keeps watching,
one note per completion; `watch <target> --stop` ends it; `watch --list`
shows what this pane watches (`--all`: everyone's).

```bash
maw herdr hey feat-one "run the suite and fix what fails"
maw herdr watch feat-one        # returns at once; the note arrives later
maw herdr inbox                 # ● 14:02:11  finished  feat-one (wB:p2)  working → idle
maw herdr inbox --since <id>    # only what is new; the last line prints the id
```

The agent that was asked answers with `maw herdr reply <asker's pane> "…"`: a
note of kind `reply` in the asker's inbox, signed with the answering pane's
address. It writes one local file and types nothing into anyone's pane.

It learns from herdr's **pushed** `pane.agent_status_changed` events, never a
scan. A CLI verb exits, so each watch is one small detached watcher process
holding one `events.subscribe` connection; it files the note and exits. (Not
`serve`: that is optional and token-gated, and a CLI verb must not depend on
it. Not `herdr agent wait`: it matches the current status, so "working, then
not" would race.) A watch on a pane that closes or whose session stops cleans
itself up and leaves a `vanished` note instead of firing forever. A pane herdr
moves to another workspace gets a new id; the watch follows it (herdr's
`pane.moved` carries the terminal id, which is how a replayed move of some
older pane with the same id is told apart). A watcher killed outright is swept
by the next `watch --list`. Pane ids repeat across sessions, so when one id is
watched in two, `--stop` needs `--session` and says so.

Notes are addressed to a pane (session + pane id), not a person, and live in
`<config>/maw-herdr/inbox/` (`~/Library/Application Support` on macOS,
`$XDG_CONFIG_HOME` or `~/.config` elsewhere) — never in an oracle's `ψ/`.
`inbox` shows this pane's notes only and never marks or deletes anything, so
reading is idempotent. Each note carries the last visible lines of the
finished pane. The implementation is `src/cli/mod.watch.mjs` and
`src/cli/mod.inbox.mjs`.

### Audit, clean, sync — cleanup

`audit` reports and never changes anything: it asks herdr only `session list`
and `api snapshot`, runs git with `GIT_OPTIONAL_LOCKS=0` (so not even `status`
rewrites an index) and never fetches.

| finding | meaning | fixed by |
|---|---|---|
| gone | git lists a worktree whose folder is gone | `clean`, `sync` |
| orphan | a herdr space points at a folder that is gone | `sync` |
| idle | herdr says idle/done, and that agent's own transcript is older than `--idle` (default `24h`): from the provider of its kind, and the very session herdr names in `agent_session` when it names one | `sync --idle-agents` |
| behind | a checkout only behind its upstream (as of the last fetch), nothing ahead | `sync` (fast-forward) |
| merged | a linked worktree whose HEAD is in the default branch, touched over `--min-age` days ago (default 3) | `clean` |

`clean` and `sync` print a plan and change nothing until given `--go` (run the
plan) or `--pick` (ask before each action, showing the exact commands, and
re-plan right before acting on a yes; no answer is a no). Each takes targets in
the grammar above to narrow the scope; a worktree **named** to `clean` is also
removable when it is not merged but its commits are on a remote (a
squash-merged PR looks like that), and `--min-age` does not apply to it. `--session <name>` narrows which herdr
session a target is resolved in; every session is still read, so a space in
another session always counts. `--session` without a target is a usage error
(it would narrow nothing), which lists targets in that session to name.

What is never removed or closed, each with the command that shows why:

- a worktree holding **gitignored data** — `git worktree remove` deletes ignored
  files and no commit brings them back. Rebuildable directories do not count:
  `node_modules`, `.venv`, `__pycache__` and tool caches at any depth, and
  `target`, `dist`, `build`, `coverage` only as a directory at the worktree root
  or beside a package manifest (`data/target/labels.db` is data). `.DS_Store`
  and `._*` are litter; an `.envrc` is data (it holds the operator token here).
- uncommitted changes, local-only commits (named targets), a git lock, the
  checkout you are running in (by cwd or `HERDR_PANE_ID`), a repo's main checkout;
- anything with an agent in it, found by each pane's cwd whatever space holds
  it — a plain space from `workspace create --cwd`, or a pane that `cd`'d in
  from a space bound to another checkout. An idle agent too, except through
  `sync --idle-agents`, which closes a space only when every agent in it is idle
  past `--idle` with a transcript of its own to resume, and prints the resume
  command;
- a bare shell in it (it may be running a dev server or an editor), unless
  `--idle-shells` is given — and even then only a shell whose space the removal
  closes.

Removals go through herdr: a worktree with an open space is removed with
`herdr worktree remove --workspace`, a plain space sitting wholly inside it is
closed first, a gone worktree's spaces are closed with `herdr workspace close`
before git forgets it, and a worktree with no space is `git worktree remove`d.
Never `--force`: the litter files the plan saw are deleted by name first, so
git's own refusal still guards anything written since. After acting, herdr and
git are read again and any disagreement (a space or a pane still on the removed
folder) is printed with the command that settles it; a failed step prints other
commands to try, never the same one again. If a herdr session does not answer
its snapshot in the very load the plan was built from, `clean`/`sync` refuse to
act: a worktree whose space lives there would look unused. `--pick` re-plans
after each yes and skips the action if its steps are no longer the ones shown.

### Federation map

`maw herdr federation` reads a
[herdr-federation](https://github.com/Soul-Brews-Studio/herdr-federation) node
over HTTP (`HERDR_FED_URL`, default `127.0.0.1:6750`) — herdr itself has no
remote RPC, so this is the only verb that can see past the local host.

| glyph | meaning |
|---|---|
| `⇄` | mutual |
| `→` / `←` | one-directional hold |
| `··` | heard from, never joined |
| `⇠⇢` | **stale** — last successful pull, may no longer be true |

## `maw herdr serve` — the dashboard

Requires **Bun 1.3.11+, Herdr 0.9.0**. Serves the browser dashboard
(https://god.buildwithoracle.com/) over an authenticated local HTTP+WS API.

```bash
test -e "$HOME/.maw-herdr-token" || \
  (umask 077; openssl rand -hex 32 > "$HOME/.maw-herdr-token")
maw-js herdr serve --token-file "$HOME/.maw-herdr-token" --listen 127.0.0.1:3457
```

Auth is mandatory even on loopback. There is one runtime: TypeScript on Bun.
`--runtime`, `--build` and `MAW_HERDR_SERVE_BIN` were removed and now fail with
the command to use instead.

Coverage vs. the legacy `maw serve`/God UI contract — not full parity:

| Surface | What's there |
|---|---|
| HTTP | sessions, agents, capture, send, identity, config, health |
| WS | sessions/recent/capture/previews/feed, select/subscribe/send |
| Interactive terminal | `/ws/pty` — attach to a real herdr pane, resize, ANSI |
| Federation status | reads `peers.json`, probes each peer's `/api/sessions` |
| Inbox delivery | `POST /api/send {"inbox":true}` → `ψ/inbox`, `queued` |
| Prompt delivery | `POST /api/send` → `[node:oracle]` sender tag, literal attachments, draft/blocked/changed-pane refusal, `delivered`/`queued`/`accepted` receipt |
| Fleet wake | `POST /api/wake` with a `task` → new/reused worktree |
| MCP | `--mcp` → `/mcp` on the same listener (see below) |
| Not included | full lifecycle control, inbound pairing, config mutation |

`POST /api/send` receipts name what was observed, never that the agent read
the prompt: `accepted` is herdr taking it, `delivered` is the input box seen
empty afterwards, `queued` is the agent showing it queued. A draft already in
the box, a blocked agent, or a pane that changed under the request is refused
with `409` and a `hint` holding the herdr command that shows why. If the
input box cannot be read first, nothing is typed (`503`).

### Who is who, who waits, since when

`/api/sessions`, `/api/agents` and the `sessions` frame of `/ws` carry, for each agent:

| Field | Meaning |
|---|---|
| `name` | the agent's own name in herdr, else the pane's label, else the repository. A second one of the same name carries its topic (`tide-oracle · Water level`) or a number, because a page may find agents by name. Such a name stays as it was given; the topic of now is in `topic` |
| `status` | herdr's word, except that a stopped agent showing a question with boxes to tick is `blocked`; herdr calls that `done` |
| `topic`, `id` | what it is about (its terminal title), the id of its conversation |
| `since` | epoch seconds of the last change of state; absent when this server did not see it happen |
| `host`, `source`, `readOnly` | on the session (and in the rows of `/api/agents`, where `node` names that computer too), only for another computer (`--more`) |

All but `name` and `status` are optional. A `blocked` agent reaches the feed as a `Notification` that ends in
`waiting for your input`, and a page that opens later is told again about everyone who still waits. Words sent to an
agent that waits are refused (`target_blocked`) over HTTP and `/ws`, with the Enter that follows them. What
answers a question is let through over `/ws`: a digit, `y`, `n`, space, Esc, an arrow, or Enter by itself. An Enter within
a second of other text is taken for the end of that text, and a key sent with `force` goes in without its Enter.
Nothing runs while no page is open.

### Other computers, only to look at (`--more`)

`--more "desk list"` names a command that prints the sessions of the other computers. It is split at spaces (no shell
reads it), runs at most every 5 s and only while a page asks. Rows of the computer with `"here": true` are skipped:

```json
{"computers":[{"name":"attic","here":false,"answers":true,"teams":[{"account":"you","name":"default",
  "sessions":[{"id":"…","oracle":"Quill","state":"working","about":"Two pumps, one switch"}]}]}]}
```

`state` is `waiting`, `working`, `finished` or `free`. These sessions are in the list to look at and nowhere else:
captures, send, wake and worktree cleanup only know this computer. A list that fails is dropped after 30 s, and the server's log says so once.
A row whose conversation already runs here is left out.

### A door for a tablet (`--allow-host`, `--allow-login`)

The server keeps listening on loopback. `tailscale serve` stands in front of it, and the server answers to that one
name, for the logins you name, and still asks for the key:

```bash
tailscale serve --bg --https=8443 http://127.0.0.1:3457
maw herdr serve --token-file ~/.maw-herdr-token --listen 127.0.0.1:3457 \
  --allow-host "$(tailscale status --json | jq -r '.Self.DNSName | rtrimstr(".")'):8443" --allow-login "$(tailscale status --json | jq -r '.User[(.Self.UserID|tostring)].LoginName')"
```

`tailscale serve` puts the login into `Tailscale-User-Login` and drops one that a client sends. A tagged device and
anything through a funnel has none and is refused. A request that came through any proxy (`X-Forwarded-For`,
`X-Forwarded-Host`) is never taken for one from this computer, whatever `Host` it names. Either flag without the other is an error, and so is either one
without a key.

If a server already runs with this key file, add the two flags to that one instead of starting a second. On the tablet,
open <https://god.buildwithoracle.com>, enter `https://<name>:8443` and the key once, then register the fingerprint; from
then on the fingerprint is enough. God is let in as it is; other pages (Bridge, Village, Town) need
`--allow-origin https://…` in the command. To close the door: `tailscale serve --https=8443 off`; it stays open after the
server has stopped.

Two servers may share a key file and so its passkeys, but only when both run this version: an older one keeps the list it
read at its start and writes that back at the next login.

A link never carries the key. `POST /api/auth/pass {"to":"https://god.buildwithoracle.com"}` with the key (or a
session) answers a `pass` and a `link` with it: for that page only, once, within five minutes. A page turns it into a
session with `POST /api/auth/pass/use {"pass":"…"}`. Such a session lasts 12 hours at most, cannot add a passkey, and
its sockets and the passes it makes end with it. No page reads such a link yet; until one does, enter the key as above.

### MCP at `/mcp` (`--mcp`)

`maw herdr serve --mcp` mounts an MCP endpoint (Streamable HTTP, JSON-RPC 2.0,
stateless, no SSE) on the same port. No second listener, no second process.

```bash
maw herdr serve --mcp --token-file "$HOME/.maw-herdr-token" --listen 127.0.0.1:3457
claude mcp add --transport http herdr http://127.0.0.1:3457/mcp \
  --header "Authorization: Bearer $(cat "$HOME/.maw-herdr-token")"
```

| Tool | HTTP twin | Auth |
|---|---|---|
| `herdr_sessions` | `GET /api/sessions` | follows the mode |
| `herdr_agents` | `GET /api/agents` | follows the mode |
| `herdr_capture` | `GET /api/capture?target=` | follows the mode |
| `herdr_worktrees` | `GET /api/worktrees` | follows the mode |
| `herdr_send` | `POST /api/send` | operator token, always |
| `herdr_wake` | `POST /api/wake` | operator token, always |

Token mode refuses every `/mcp` request without the token (HTTP 401), like
every other route. `--insecure-no-token` answers the read tools on loopback;
a write tool there answers JSON-RPC error `-32001` with `data.status: 401`
inside an HTTP 200, so an MCP client keeps its session for reads instead of
starting an OAuth flow. Host and Origin checks are the same as for `/api/*`.
`--mcp` is refused under `--engine`. Negotiated protocol versions:
2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05.

Every MCP error ends with a command that fixes it: usually a `curl` against
this listener, which reads the token from the token file through
`-H @<(printf …)` so the token never appears in argv. Caller-supplied text,
such as a target, is never copied into a suggested command. Paths are
shell-quoted. Write tools are annotated `destructiveHint: true`. A refused
`herdr_send` in token mode lands in `/api/feed` as `auth-reject`, like a
refused `POST /api/send`. A frame over 256 KiB answers 413. Bun rejects a body
over 257 KiB before the handler runs, with an empty 413.

Config layering, worktree cleanup, teams inventory, and delivery-feed details
are documented inline in `server/` and `src/serve/bun/` — read the source for
exact field/limit contracts; this README stays a map, not the spec.

## Backend contract

`plugin.json` registers this plugin as a maw backend (`ls`, `resolve`, `hey`, `peek`, `wake`, `kill`, `attach`). When the
maw host itself reads an answer it sets `MAW_BACKEND_CONTRACT=1`; only then:

- `ls --json` and `ls --agents --json` print one JSON list, a row per agent pane:
  `{id: "<session>/<pane>", name, session, pane, workspace, kind, status, cwd}`.
- `resolve <target> --json` prints `{"matches": [...]}`, what `hey <target>` would deliver to: one row for a live local
  pane, one per candidate when the target is ambiguous, `<machine>:<target>` rows `{id: "<machine>/<pane>", name, machine, pane}`,
  and an empty list (exit 0) when there is nothing. A machine that cannot be asked exits non-zero with one line on stderr;
  the machine lookup gives up after 8 s unless `MAW_HERDR_MACHINE_TIMEOUT_MS` is set. A missing target exits 2.
- Every string from herdr is stripped of terminal control characters. Without the variable nothing changes.

`utils/smoke-backend-contract.mjs` checks it against a fake `herdr`.

## Configuration

Nothing is required: every verb works with no env set. These override the defaults.

| Variable | Meaning |
|---|---|
| `MAW_HERDR_RESUME_PROVIDERS` | which transcript stores `resume` searches, comma list (default `claude,codex`; empty = none) |
| `MAW_HERDR_CLAUDE_ROOTS` | Claude transcript roots, path-list (default `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`) |
| `MAW_HERDR_CODEX_ROOTS` | Codex transcript roots, path-list (default `$CODEX_HOME/sessions`, else `~/.codex/sessions`) |
| `MAW_HOME` / `MAW_STATE_DIR` | maw state dir; `herdr/lifecycle.log` goes under it (default `~/.maw`; `MAW_XDG=1` uses `$XDG_STATE_HOME/maw`) |
| `XDG_CONFIG_HOME` | Linux only: watch records and inboxes live in `$XDG_CONFIG_HOME/maw-herdr` (macOS: `~/Library/Application Support/maw-herdr`) |
| `HERDR_PANE_ID`, `HERDR_SOCKET_PATH` | set by herdr inside its panes; tell `hey`/`reply` who is asking |
| `MAW_SERVE_TOKEN`, `MAW_ENGINE_SERVE_PORT`, `MAW_ENGINE_SERVE_PREFIX` | `serve --engine` only, set by the maw gateway (prefix must be `/api/herdr`, `PORT` must match the port) |

## Traps

- **herdr and tmux are sibling multiplexers, not layers.** `maw ls`/`maw herdr
  ls` describe disjoint worlds; no plain `maw` verb reaches a herdr pane.
  Both default to `ctrl+b` — set a different herdr `prefix` before nesting.
- **`herdr machine list` targets are (host, user) pairs, not hosts.** Three
  entries can be the same box under different users with different plugin
  state. Don't assume a bare hostname is unambiguous.
- **`HERDR_PANE_ID` is frozen at birth.** herdr sets it when a pane's process starts and
  does not update it when `pane move` takes the pane to another workspace (new id). An
  agent moved five times still had its first id in its environment; `herdr pane current`
  echoes the env. `self` and `maw herdr whoami` check the process tree instead (#88).
- **Reading an agent pane's history makes the agent redraw.** `pane read --source recent`
  or `recent-unwrapped` cost a Claude Code pane 450–640 ms of CPU per 15 reads and a full
  redraw each time; `--source visible` cost 0 ms. Never poll history; nothing in this
  plugin's join/break/layout reads a pane.
- **A scratch repo under a checkout's dot-folder is not a fleet repo** (#92). `ls` and
  `resolve` skip a repository below `.tmp/`, `.cache/` or any dot-folder inside another
  checkout, and its space with it — address such a pane with `herdr` directly. One caveat:
  if your home folder is itself a git checkout, repos under `~/.config/…` count as scratch.
- Interactive attach (`maw herdr a`) needs maw-rs
  [#992](https://github.com/Soul-Brews-Studio/maw-rs/issues/992) for stdin
  handoff; older maw prints the raw `herdr --session …` command instead.

## Requirements

- `herdr` on `PATH` (verified against 0.9.0)
- `bun` (maw runs dev-tier plugins with it)

## Serving a dashboard

```bash
# read-only demo: no token, stops itself, logs every request
maw herdr serve --insecure-no-token --listen 127.0.0.1:3488 --demo-minutes 60

# a dashboard on another origin must be named, or it gets 403 origin_not_allowed
maw herdr serve --insecure-no-token --listen 127.0.0.1:3488 --demo-minutes 60 \
  --allow-origin https://village.buildwithoracle.com \
  --allow-origin https://bridge.buildwithoracle.com

# writes — send, wake, cleanup — need the token file
maw herdr serve --token-file ~/.maw-herdr-token --listen 127.0.0.1:3457

# a browser extension (side-panel terminal) is named by its id from chrome://extensions
maw herdr serve --token-file ~/.maw-herdr-token --listen 127.0.0.1:3457 \
  --allow-origin chrome-extension://ialmjihoifgnkncbgbppcfnfjcclkoef
```

Loopback pages and `god.buildwithoracle.com` are allowed built-in. Everything
else is opt-in per origin: an allowed origin can read every pane this server can
see, so there are no wildcards.

An extension sends `Origin: chrome-extension://<id>`. It is never built in and
never counts as loopback: only the exact id given to `--allow-origin` gets in,
and it still needs the token for `/api/auth/ws-ticket` before `/ws/pty`.

`--access-log` prints an nginx-style line per request to stderr as it happens,
and is on by default under `--insecure-no-token`. Tokens and tickets never reach
it. A page that sits on "offline" with nothing in the log was blocked by the
browser before the request left — usually Private Network Access on an HTTPS
page reaching loopback.

## Development

`owner/repo` expands to GitHub; `owner/repo@ref` pins a branch or tag.

From a clone, use the justfile (split into `local`/`remote`/`fleet` modules):

```bash
just local install              # this machine, from source
just serve install               # build + install the plugin package
just remote up god@white.local   # install + smoke on a remote
just fleet status                # versions across every machine
```

⚠️ **Never `maw plugin install .` from a checkout that went through `/incubate`.**
`/incubate`'s `ψ` symlink cycles back into itself — the installer walks it
forever. Measured: 3.5 GB written before kill, plugin left with no
`index.mjs`. `just install` stages via `git archive` (tracked files only, no
`ψ`), which is immune.

### Smoke

```bash
bun utils/smoke-layout-live.mjs   # join/break/layout/restore against a throwaway herdr daemon
bun utils/smoke-send-live.mjs     # live send against a throwaway herdr daemon (needs herdr)
bun utils/smoke-help-verbs.mjs    # dispatch, HELP and plugin.json name the same verbs
just local smoke                  # here, against the installed plugin
just remote smoke god@white.local # there
just serve check                  # Bun build, API/process smokes
```

Skips with a `SKIP:` line (exit 0) when `maw`/`herdr` isn't on `PATH` — safe
in CI.
