export async function runServe(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`maw herdr serve --token-file PATH [--listen 127.0.0.1:3457]
                [--herdr PATH] [--data-dir PATH] [--wake-engine KIND]
                [--demo [--rw] | --insecure-no-token [--demo-minutes N]] [--mcp]
                [--allow-origin ORIGIN]... [--access-log | --no-access-log]
                [--allow-host NAME... --allow-login LOGIN...] [--more "COMMAND"]

Core dashboard API: sessions, live pane output and prompt submission.
Dashboard wake supports existing panes and registered repositories/tasks (default codex).
The token file is required, including on loopback.
Quick demo: maw herdr serve --demo  — reads with no token, on loopback, until it
expires (default 30 min; the time is printed at start and in /api/identity .demo).
Add --rw to open writes too (send, wake, cleanup, terminal) for the same window.
--insecure-no-token opens READS only (sessions, panes, captures) with no token,
for a quick demo; writes still require --token-file and the server stops itself
after --demo-minutes (default 30). Loopback is not a boundary against a browser. Help needs no Herdr.
--allow-origin names another site that may read this fleet from a browser;
loopback pages and god.buildwithoracle.com are allowed already. Repeatable,
exact scheme://host[:port], or a browser extension as chrome-extension://<id>,
no wildcards. An allowed origin can read every pane.
--allow-host names one more Host this server answers to, for tailscale serve in
front of it, and only for the people named with --allow-login (the login that
tailscale serve puts in). Both repeatable; the key is still needed. Never a funnel.
--more names a command that lists the sessions of other computers, only to look
at: at most every 5 s, only while a page is open, never captured, sent to or woken.
--access-log prints an nginx-style line per request to stderr, flushed as it
happens. It is on by default with --insecure-no-token, since that is the server
whose traffic you want to watch. Tokens and tickets are never logged.
--mcp mounts an MCP endpoint (Streamable HTTP, JSON-RPC) at /mcp on the same
listener. Read tools (herdr_sessions, herdr_agents, herdr_capture, herdr_worktrees)
follow the mode; write tools (herdr_send, herdr_wake) always require the operator
token, even with --insecure-no-token. Not available under --engine.
  claude mcp add --transport http herdr http://127.0.0.1:3457/mcp --header "Authorization: Bearer $(cat ~/.maw-herdr-token)"
The server is TypeScript on Bun; there is no native runtime and no compiler step.
Host-managed serving is declared separately by plugin.json engine.serve.`);
    return 0;
  }
  for (const argument of args) {
    if (argument === '--runtime' || argument.startsWith('--runtime=') || argument === '--build') {
      throw new Error(`serve: ${argument.split('=')[0]} was removed; the server is always TypeScript on Bun\n  maw herdr serve --token-file ~/.maw-herdr-token --listen 127.0.0.1:3457`);
    }
  }
  if (process.env.MAW_HERDR_SERVE_BIN) {
    throw new Error('serve: MAW_HERDR_SERVE_BIN was removed; the server is always TypeScript on Bun\n  unset MAW_HERDR_SERVE_BIN');
  }
  if (!process.versions.bun) {
    throw new Error('serve: the dashboard server requires Bun\n  bun index.mjs serve --token-file ~/.maw-herdr-token');
  }
  const { runBunServe } = await import('./bun/mod.runBunServe.ts');
  return runBunServe(args);
}
