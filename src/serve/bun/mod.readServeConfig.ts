import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readMawConfig, projectMawConfig } from './mod.readMawConfig.ts';
import { loopbackHost } from './mod.loopbackHost.ts';
import { parseAllowedOrigin } from './mod.requestOrigin.ts';
import type { ServeConfig } from './serverTypes.ts';

export function readServeConfig(argv: string[]): ServeConfig {
  // `--demo` is the easy name for the read-only, self-stopping demo: exactly
  // `--insecure-no-token`, so every rule for that flag applies unchanged.
  // `--rw` adds writes for the same window, and only ever to a demo.
  const demoWrites = argv.includes('--rw');
  const args = argv.filter(arg => arg !== '--rw').map(arg => (arg === '--demo' ? '--insecure-no-token' : arg));
  if (demoWrites && !args.includes('--insecure-no-token')) {
    throw new Error('--rw only opens writes for a demo window; it needs --demo\n'
      + '  maw herdr serve --demo --rw   (reads and writes, no token, stops itself after 30 min)');
  }
  const flags = new Map<string, string>();
  const allowOrigins: string[] = [], allowHosts: string[] = [], allowLogins: string[] = [];
  const REPEATABLE = ['--allow-origin', '--allow-host', '--allow-login'];
  for (let i = 0; i < args.length; i++) {
    const [key, ...inline] = args[i].split('=');
    const BARE = ['--engine', '--insecure-no-token', '--access-log', '--no-access-log', '--mcp'];
    if (![...BARE, '--listen', '--token-file', '--herdr', '--data-dir', '--wake-engine', '--demo-minutes', '--more', ...REPEATABLE].includes(key) || flags.has(key)) {
      throw new Error(`serve: unknown or duplicate option ${key}`);
    }
    const value = BARE.includes(key) ? 'true' : inline.length ? inline.join('=') : args[++i];
    if (!value || (BARE.includes(key) && inline.length)) throw new Error(`serve: invalid ${key}`);
    if (key === '--allow-origin') allowOrigins.push(parseAllowedOrigin(value));
    else if (key === '--allow-host') {
      // The browser leaves the default port out of the Host header.
      const host = value.trim().toLowerCase().replace(/:443$/, '');
      if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?$/.test(host)) {
        throw new Error(`--allow-host must be a bare name[:port] as the browser sends it, got "${value}"; see the names in front of this computer:\n  tailscale serve status`);
      }
      allowHosts.push(host);
    } else if (key === '--allow-login') allowLogins.push(value.trim().toLowerCase());
    else flags.set(key, value);
  }
  const wakeEngine = flags.get('--wake-engine') || 'codex';
  if (!['pi', 'claude', 'codex', 'gemini', 'cursor', 'devin', 'agy', 'cline', 'omp', 'mastracode', 'opencode', 'copilot', 'kimi', 'kiro', 'droid', 'amp', 'grok', 'hermes', 'kilo', 'qodercli', 'qwen', 'maki', 'muse'].includes(wakeEngine)) throw new Error('--wake-engine must be a supported Herdr agent kind');
  let listen = flags.get('--listen') || '127.0.0.1:3457';
  let token: string;
  const engine = flags.has('--engine');
  if (engine) {
    if (flags.has('--listen') || flags.has('--token-file')) throw new Error('--engine cannot be combined with --listen or --token-file');
    // The engine delegates auth to the host gateway, but MCP write tools must
    // check the operator token themselves; there is no token to check here.
    if (flags.has('--mcp')) throw new Error('--mcp is not available under --engine; the gateway does not forward the operator token MCP writes require\n'
      + '  maw herdr serve --mcp --token-file ~/.maw-herdr-token --listen 127.0.0.1:3457');
    token = (process.env.MAW_SERVE_TOKEN || '').trim();
    const port = process.env.MAW_ENGINE_SERVE_PORT || '';
    if (!/^[1-9][0-9]*$/.test(port) || Number(port) > 65535) throw new Error('--engine requires MAW_ENGINE_SERVE_PORT in 1..65535');
    if (process.env.PORT && process.env.PORT !== port) throw new Error('PORT must match MAW_ENGINE_SERVE_PORT');
    if (process.env.MAW_ENGINE_SERVE_PREFIX !== '/api/herdr') throw new Error('MAW_ENGINE_SERVE_PREFIX must be /api/herdr');
    listen = `127.0.0.1:${port}`;
  } else if (flags.has('--insecure-no-token')) {
    if (flags.has('--token-file')) throw new Error('--insecure-no-token cannot be combined with --token-file');
    token = '';
  } else {
    const path = flags.get('--token-file');
    if (!path) throw new Error('--token-file is required; never pass operator tokens on the command line\n'
      + '  maw herdr serve --demo        (read-only demo on 127.0.0.1:3457, no token, stops itself after 30 min)\n'
      + '  maw herdr serve --demo --rw   (same, and writes too: send, wake, terminal)\n'
      + '  test -e ~/.maw-herdr-token || (umask 077; openssl rand -hex 32 > ~/.maw-herdr-token)\n'
      + '  maw herdr serve --token-file ~/.maw-herdr-token --listen 127.0.0.1:3457');
    let fd: number | undefined;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077)) {
        throw new Error('must be a regular file <=4096 bytes, readable only by its owner\n'
          + `  chmod 600 ${path}`);
      }
      token = readFileSync(fd, 'utf8').trim();
    } catch (error) { throw new Error(`token file: ${(error as Error).message}`); }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  if (!flags.has('--insecure-no-token') && (Buffer.byteLength(token) < 16 || Buffer.byteLength(token) > 4096)) throw new Error('operator token must contain 16..4096 bytes');
  const match = /^(?:\[([^\]]+)\]|([^:]+)):([0-9]+)$/.exec(listen);
  if (!match || !loopbackHost(match[1] || match[2]) || Number(match[3]) > 65535) {
    throw new Error('--listen must use a loopback IP or localhost and port');
  }
  const configHome = process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  const insecure = flags.has('--insecure-no-token');
  if (allowHosts.length || allowLogins.length) {
    if (engine) throw new Error('--allow-host and --allow-login are not available under --engine; the gateway authenticates remote clients\n  maw herdr serve --help');
    if (insecure) throw new Error('--allow-host needs --token-file: a server without a key stays on loopback\n  maw herdr serve --demo');
    if (!allowLogins.length || allowLogins.includes('')) throw new Error("--allow-host needs --allow-login LOGIN: a tailnet has other people and devices. See the logins:\n  tailscale status --json | jq -r '.User[].LoginName'");
    if (!allowHosts.length) throw new Error('--allow-login only works together with --allow-host NAME. See the names in front of this computer:\n  tailscale serve status');
  }
  // No shell reads this: words split at spaces, the first is the program.
  const more = flags.get('--more')?.trim().split(/\s+/).filter(Boolean);
  const rawMinutes = flags.get('--demo-minutes');
  if (rawMinutes !== undefined && !insecure) throw new Error('--demo-minutes only applies to --insecure-no-token');
  if (rawMinutes !== undefined && !/^[1-9][0-9]{0,3}$/.test(rawMinutes)) throw new Error('--demo-minutes must be 1..9999');
  // A tokenless listener that outlives the demo is the actual hazard, so it
  // always expires; the flag only moves the deadline.
  const demoMinutes = insecure ? Number(rawMinutes ?? 30) : 0;
  if (flags.has('--access-log') && flags.has('--no-access-log')) throw new Error('--access-log and --no-access-log cannot both be given');
  // A tokenless server is exactly the one whose traffic you want to see, so it
  // logs by default; everything else opts in.
  const accessLog = flags.has('--no-access-log') ? false : flags.has('--access-log') ? true : insecure;
  const tokenFile = flags.has('--token-file') ? resolve(flags.get('--token-file')!) : undefined;
  return { allowHosts, allowLogins, more, worktreeRoot: process.cwd(), hostname: match[1] || match[2], port: Number(match[3]), token, tokenFile, mcp: flags.has('--mcp'), engine, insecure, demoWrites, demoMinutes, demoExpiresAt: insecure ? Date.now() + demoMinutes * 60_000 : undefined, accessLog, allowOrigins, wakeEngine, explicitWakeEngine: flags.get('--wake-engine'), ...projectMawConfig(readMawConfig()),
    binary: flags.get('--herdr') || 'herdr', dataDir: flags.get('--data-dir') || join(configHome, 'maw-herdr', 'serve') };
}
