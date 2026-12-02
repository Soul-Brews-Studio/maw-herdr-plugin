import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { TargetError, requirePane, resolveLive } from '../../cli/mod.target.mjs';
import type { createDeliveryFeed } from './mod.createDeliveryFeed.ts';
import { readJSON } from './mod.readJSON.ts';
import { HTTPError, type ServeConfig } from './serverTypes.ts';

/** The CLI verbs this route may run, and nothing else. sleep and stop have no verb in this plugin. */
const VERBS = ['restart', 'kill', 'close'] as const;
type Verb = typeof VERBS[number];

/** Same resolver rules the CLI applies to its destructive verbs (mod.lifecycle.mjs: STOPPING, and close's exact). */
const RULES: Record<Verb, Record<string, boolean>> = {
  restart: { exact: true, strictPane: true },
  kill: { exact: true, strictPane: true },
  close: { exact: true },
};

/** Answer within this long; the CLI keeps going and the feed gets the outcome when it ends. */
const RESPONSE_BUDGET_MS = 12_000;
const CHILD_LIMIT_MS = 180_000;

function refuse(status: number, code: string, action: string, target: string, detail: string): HTTPError {
  return new HTTPError(status, code, { ok: false, error: code, action, target, detail: detail.slice(0, 1000), state: 'failed' });
}

/** Run the plugin's own CLI: argv array, no shell, no stdin, bounded output. */
function runCLI(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise(done => {
    const entry = resolve(process.argv[1] || 'index.mjs');
    const child = spawn(process.execPath, [entry, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    let out = '', err = '';
    child.stdout.on('data', (data: Buffer) => { if (out.length < 65536) out += data.toString('utf8'); });
    child.stderr.on('data', (data: Buffer) => { if (err.length < 65536) err += data.toString('utf8'); });
    const timer = setTimeout(() => child.kill('SIGKILL'), CHILD_LIMIT_MS);
    child.on('error', () => { clearTimeout(timer); done({ code: null, out, err: err || 'could not start the maw herdr CLI' }); });
    child.on('close', code => { clearTimeout(timer); done({ code, out, err }); });
  });
}

/**
 * POST /api/lifecycle: restart, kill or close one target by running the plugin's own
 * `maw herdr <verb>` against the pane it resolved. Off unless the server was started
 * with --allow-lifecycle. Operator auth, Host and Origin were enforced before this runs.
 */
export async function serveLifecycle(request: Request, config: ServeConfig, signal: AbortSignal, history?: ReturnType<typeof createDeliveryFeed>): Promise<unknown> {
  if (!config.allowLifecycle) {
    throw new HTTPError(403, 'lifecycle_disabled', { ok: false, error: 'lifecycle_disabled', state: 'failed',
      detail: 'POST /api/lifecycle is off; restart the server with --allow-lifecycle to enable it',
      hint: 'maw herdr serve --token-file ~/.maw-herdr-token --allow-lifecycle' });
  }
  const body = await readJSON(request, 8192, signal);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['action', 'target', 'force'].includes(key))) throw new HTTPError(400, 'invalid_json');
  const { action, target, force } = body as { action?: unknown; target?: unknown; force?: unknown };
  if (typeof action !== 'string') throw new HTTPError(400, 'action_required');
  if (typeof target !== 'string' || !target || Buffer.byteLength(target) > 1024) throw new HTTPError(400, 'target_required');
  if (force !== undefined && typeof force !== 'boolean') throw new HTTPError(400, 'invalid_json');
  const origin = request.headers.get('origin') || 'none';
  const text = `${action} ${target}${force ? ' --force' : ''}`;
  const record = (state: string, error?: string) => history?.append({ timestamp: Math.floor(Date.now() / 1000), kind: 'lifecycle', direction: 'inbound', state, route: 'lifecycle',
    from: `origin:${origin}`, to: '', target, text, oracle: '', source: 'herdr', ...(error === undefined ? {} : { error }) });
  const reject = (status: number, code: string, detail: string) => { record('failed', code); return refuse(status, code, action, target, detail); };

  if (action === 'sleep' || action === 'stop') {
    throw reject(400, 'action_not_supported', `'${action}' has no maw herdr verb, so the server does not invent one; supported: ${VERBS.join(', ')}`);
  }
  if (!(VERBS as readonly string[]).includes(action)) throw reject(400, 'invalid_action', `action must be one of ${VERBS.join(', ')}`);
  const verb = action as Verb;
  // A destructive verb takes an exact name, a path or a pane id: never self, never a flag-shaped or padded string.
  if (target.trim() !== target || /[\x00-\x1f\x7f-\x9f]/.test(target) || target.startsWith('-') || target.toLowerCase() === 'self') {
    throw reject(400, 'invalid_target', 'target must be an exact name, path or pane id (not self, not a flag, no padding or control characters)');
  }
  if (force && verb !== 'close') throw reject(400, 'force_not_supported', `${verb} has no --force in the CLI; only close does`);

  // Resolve first, exactly as the CLI would, so an unknown or ambiguous target runs nothing.
  let pane: string, session: string;
  try {
    const resolved = await resolveLive(target, { verb, ...RULES[verb] });
    if (!resolved.workspace) throw new TargetError(`'${resolved.label}' has no open herdr space — nothing to ${verb}\n  maw herdr resolve ${target}`, 'not-found');
    pane = requirePane(resolved, verb);
    session = resolved.session;
  } catch (error) {
    if (!(error instanceof TargetError)) throw reject(503, 'herdr_unavailable', 'herdr could not be queried\n  herdr session list --json');
    throw reject(error.code === 'not-found' || error.code === 'empty' ? 404 : 409, 'target_refused', error.message);
  }
  if (!session || !pane) throw reject(409, 'target_refused', `'${target}' resolved to no session or pane\n  maw herdr resolve ${target}`);

  const argv = [verb, pane, '--session', session, ...(force ? ['--force'] : [])];
  const run = runCLI(argv).then(result => {
    const refused = result.code !== 0;
    const message = (refused ? result.err || result.out : result.out).trim();
    record(refused ? 'failed' : 'done', refused ? message.split('\n')[0].slice(0, 500) : undefined);
    return { refused, message };
  });
  const first = await Promise.race([run, new Promise<null>(wait => setTimeout(() => wait(null), RESPONSE_BUDGET_MS))]);
  if (first === null) { record('running'); return { ok: true, action, target, result: 'running', detail: 'still running; the outcome is appended to /api/feed when it ends' }; }
  if (first.refused) throw refuse(409, 'lifecycle_refused', action, target, first.message.replace(/^maw herdr: /, ''));
  return { ok: true, action, target, result: 'done', pane, session, detail: first.message.slice(-1000) };
}
