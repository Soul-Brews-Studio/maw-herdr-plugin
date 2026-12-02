import { TargetError, requirePane, resolveLive } from '../../cli/mod.target.mjs';
import type { createDeliveryFeed } from './mod.createDeliveryFeed.ts';
import { lifecycleLimits } from './mod.lifecycleLimits.ts';
import { lifecycleBusy, lifecycleChildren } from './mod.lifecycleState.ts';
import { readJSON } from './mod.readJSON.ts';
import { runLifecycleCLI } from './mod.runLifecycleCLI.ts';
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

/** Control, markup, quote, backslash, bidi, line-separator and zero-width characters: never in a target or a feed row. */
const UNSAFE = /[\x00-\x1f\x7f-\x9f<>&"'`\\\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;
const UNSAFE_ALL = new RegExp(UNSAFE.source, 'g');
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
/** A target as the feed records it: at most 120 characters. */
const feedTarget = (value: string) => { const chars = [...value]; return chars.length > 120 ? chars.slice(0, 119).join('') + '…' : value; };

function refuse(status: number, code: string, action: string, target: string, detail: string): HTTPError {
  return new HTTPError(status, code, { ok: false, error: code, action, target, detail: detail.slice(0, 1000), state: 'failed' });
}

/**
 * POST /api/lifecycle: restart, kill or close one target by running the plugin's own
 * `maw herdr <verb>` against the pane it resolved. Off unless the server was started
 * with --allow-lifecycle. Operator auth, Host and Origin were enforced before this runs.
 *
 * The feed is JSON and does not escape; a renderer must treat `text`, `target` and `from`
 * as untrusted. So this route only ever records a target made of plain characters (no
 * markup, quotes, backslash or control characters) and a known action, and says
 * "(refused target)" / "(refused action)" for anything else.
 */
export async function serveLifecycle(request: Request, config: ServeConfig, signal: AbortSignal, history?: ReturnType<typeof createDeliveryFeed>): Promise<unknown> {
  if (!config.allowLifecycle) {
    throw new HTTPError(403, 'lifecycle_disabled', { ok: false, error: 'lifecycle_disabled', state: 'failed',
      detail: 'POST /api/lifecycle is off; restart the server with --allow-lifecycle to enable it',
      hint: 'maw herdr serve --token-file ~/.maw-herdr-token --allow-lifecycle' });
  }
  const limits = lifecycleLimits();
  const body = await readJSON(request, 8192, signal);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['action', 'target', 'force'].includes(key))) throw new HTTPError(400, 'invalid_json');
  const { action: rawAction, target: rawTarget, force } = body as { action?: unknown; target?: unknown; force?: unknown };
  if (typeof rawAction !== 'string') throw new HTTPError(400, 'action_required');
  if (typeof rawTarget !== 'string' || !rawTarget || Buffer.byteLength(rawTarget) > 1024) throw new HTTPError(400, 'target_required');
  if (force !== undefined && typeof force !== 'boolean') throw new HTTPError(400, 'invalid_json');

  const known = (VERBS as readonly string[]).includes(rawAction) || rawAction === 'sleep' || rawAction === 'stop';
  // A destructive verb takes an exact name, a pane id or an absolute path: never self, a flag, a
  // cwd-relative path, padding, control characters or anything a feed renderer could mistake for markup.
  const targetOk = rawTarget.trim() === rawTarget && !UNSAFE.test(rawTarget) && !LONE_SURROGATE.test(rawTarget) && !rawTarget.startsWith('-')
    && rawTarget.toLowerCase() !== 'self' && !/^(\.\.?|~)(\/|$)/.test(rawTarget);
  const action = known ? rawAction : '(refused action)';
  const target = targetOk ? rawTarget : '(refused target)';
  const shown = feedTarget(target);
  const origin = request.headers.get('origin') || 'none';
  const text = `${action} ${shown}${force ? ' --force' : ''}`;
  const record = (state: string, error?: string) => history?.append({ timestamp: Math.floor(Date.now() / 1000), kind: 'lifecycle', direction: 'inbound', state, route: 'lifecycle',
    from: `origin:${origin}`, to: '', target: shown, text, oracle: '', source: 'herdr', ...(error === undefined ? {} : { error }) });
  const reject = (status: number, code: string, detail: string) => { record('failed', code); return refuse(status, code, action, target, detail); };

  if (rawAction === 'sleep' || rawAction === 'stop') {
    throw reject(400, 'action_not_supported', `'${action}' has no maw herdr verb, so the server does not invent one; supported: ${VERBS.join(', ')}`);
  }
  if (!known) throw reject(400, 'invalid_action', `action must be one of ${VERBS.join(', ')}`);
  const verb = rawAction as Verb;
  if (!targetOk) throw reject(400, 'invalid_target', 'target must be an exact name, an absolute path or a pane id (not self, not "." or "~", not a flag, no padding, quotes, markup or control characters)');
  if (force && verb !== 'close') throw reject(400, 'force_not_supported', `${verb} has no --force in the CLI; only close does`);

  // Resolve first, exactly as the CLI would, so an unknown or ambiguous target runs nothing.
  let pane: string, session: string, space: string;
  try {
    const resolved = await resolveLive(target, { verb, ...RULES[verb] });
    if (!resolved.workspace) throw new TargetError(`'${resolved.label}' has no open herdr space — nothing to ${verb}\n  maw herdr resolve ${target}`, 'not-found');
    pane = requirePane(resolved, verb);
    session = resolved.session;
    space = resolved.workspace;
  } catch (error) {
    if (!(error instanceof TargetError)) throw reject(503, 'herdr_unavailable', 'herdr could not be queried\n  herdr session list --json');
    throw reject(error.code === 'not-found' || error.code === 'empty' ? 404 : 409, 'target_refused', error.message);
  }
  if (!session || !pane) throw reject(409, 'target_refused', `'${target}' resolved to no session or pane\n  maw herdr resolve ${target}`);

  // One action at a time per space (restart, kill and close of its panes all touch it), and a cap on live children.
  const lock = `${session}\0${space}`;
  if (lifecycleBusy.has(lock)) throw reject(409, 'lifecycle_busy', `another action on ${space} (session ${session}) is still running; its outcome lands on /api/feed\n  curl -H "Authorization: Bearer $(cat ~/.maw-herdr-token)" http://127.0.0.1:3457/api/feed`);
  if (lifecycleChildren.size >= limits.maxChildren) throw reject(429, 'lifecycle_capacity', `${lifecycleChildren.size} lifecycle actions are already running; retry when one ends`);
  lifecycleBusy.add(lock);

  const argv = [verb, pane, '--session', session, ...(force ? ['--force'] : [])];
  const run = runLifecycleCLI(argv, limits.childMs).then(result => {
    const message = (result.code !== 0 ? result.err || result.out : result.out).trim();
    // A crash (stack trace), a signal or a spawn failure is the server's problem, not a refusal by the CLI.
    const crashed = result.code !== 0 && (result.spawnFailed || result.code === null || /^\s+at .+:\d+/m.test(result.err));
    const failure = result.timedOut ? { status: 504, code: 'lifecycle_timeout' } : crashed ? { status: 502, code: 'lifecycle_failed' } : result.code !== 0 ? { status: 409, code: 'lifecycle_refused' } : null;
    record(failure ? 'failed' : 'done', failure ? `${failure.code}: ${message.split('\n')[0].slice(0, 400).replace(UNSAFE_ALL, ' ')}` : undefined);
    return { failure, message };
  }).finally(() => { lifecycleBusy.delete(lock); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const first = await Promise.race([run, new Promise<null>(wait => { timer = setTimeout(() => wait(null), limits.responseMs); })]).finally(() => clearTimeout(timer));
  if (first === null) { record('running'); return { ok: true, action, target, result: 'running', detail: 'still running; the outcome is appended to /api/feed when it ends' }; }
  if (first.failure) throw refuse(first.failure.status, first.failure.code, action, target, first.failure.code === 'lifecycle_timeout' ? `the CLI was stopped after ${limits.childMs} ms` : first.message.replace(/^maw herdr: /, ''));
  return { ok: true, action, target, result: 'done', pane, session, detail: first.message.slice(-1000) };
}
