import { homedir } from 'node:os';
import { join } from 'node:path';
import { scanCosts, type CostsScan } from './mod.scanCosts.ts';
import { HTTPError } from './serverTypes.ts';

const TTL_MS = 30_000, MAX_CACHE = 8;
const cache = new Map<string, { at: number; value: unknown }>();
const inflight = new Map<string, Promise<unknown>>();
let tail: Promise<unknown> = Promise.resolve();

const sum = (agents: CostsScan['agents'], pick: (a: CostsScan['agents'][number]) => number) => Math.min(Number.MAX_SAFE_INTEGER, agents.reduce((n, a) => n + pick(a), 0));

/**
 * GET /api/costs: token totals per agent from local Claude Code session files.
 * Reads only usage numbers and timestamps. The agent `name` is a short label
 * (last path piece plus a hash), never the encoded working directory. The
 * caller must already have checked the operator token (runBunServe does).
 * One scan runs at a time, concurrent identical requests share it, and the
 * result is cached for 30 seconds.
 */
export async function serveCosts(request: Request, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env): Promise<unknown> {
  const url = new URL(request.url);
  const keys = [...url.searchParams.keys()];
  const values = url.searchParams.getAll('days');
  if (keys.some(key => key !== 'days') || values.length > 1 || (values.length && (!/^[0-9]{1,3}$/.test(values[0]) || Number(values[0]) < 1 || Number(values[0]) > 365)))
    throw new HTTPError(400, 'invalid_days', { error: 'invalid_days', hint: 'GET /api/costs?days=30 (days is a whole number from 1 to 365)' });
  const days = values.length ? Number(values[0]) : 0;
  const root = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'projects');
  const key = root + '\0' + days;
  signal.throwIfAborted();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let pending = inflight.get(key);
  if (!pending) {
    pending = tail.then(async () => {
      const now = Date.now();
      const scan = await scanCosts(root, days ? now - days * 86_400_000 : 0, now);
      const value = { schemaVersion: 1, generatedAt: new Date(now).toISOString(), supported: true, complete: scan.complete,
        total: { tokens: sum(scan.agents, a => a.inputTokens + a.outputTokens + a.cacheReadTokens + a.cacheWriteTokens), cost: 0, sessions: sum(scan.agents, a => a.sessions), agents: scan.agents.length },
        agents: scan.agents, skipped: scan.skipped };
      if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
      cache.set(key, { at: Date.now(), value });
      return value;
    }).finally(() => inflight.delete(key));
    inflight.set(key, pending);
    tail = pending.then(() => undefined, () => undefined);
  }
  // A client that goes away stops waiting; the shared scan keeps running for the others.
  return await Promise.race([pending, new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]);
}
