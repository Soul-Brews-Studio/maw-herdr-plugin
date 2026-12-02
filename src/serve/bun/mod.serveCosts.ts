import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { HTTPError } from './serverTypes.ts';

const MAX_BYTES = 50 << 20, MAX_FILES = 5000;

type Total = { name: string; sessions: number; turns: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; lastActive: string | null };

const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

/**
 * GET /api/costs: token totals per agent (project directory name) from local
 * Claude Code session files. Reads only usage numbers and timestamps; never
 * returns paths, message text or prices. Symlinks are never followed.
 */
export function serveCosts(request: Request, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env, now = Date.now()): unknown {
  const url = new URL(request.url);
  const keys = [...url.searchParams.keys()];
  const values = url.searchParams.getAll('days');
  if (keys.some(key => key !== 'days') || values.length > 1 || (values.length && (!/^[0-9]{1,3}$/.test(values[0]) || Number(values[0]) < 1 || Number(values[0]) > 365)))
    throw new HTTPError(400, 'invalid_days', { error: 'invalid_days', hint: 'GET /api/costs?days=30 (days is a whole number from 1 to 365)' });
  const cutoff = values.length ? now - Number(values[0]) * 86_400_000 : 0;
  const root = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude'), 'projects');
  const skipped = { tooLarge: 0, unreadable: 0, overCap: 0 };
  const files: { dir: string; path: string; mtime: number }[] = [];
  let projects: import('node:fs').Dirent[] = [];
  try { projects = readdirSync(root, { withFileTypes: true }); } catch { /* no session directory: empty report */ }
  for (const project of projects) {
    if (!project.isDirectory()) continue; // a symlink is neither a directory nor a file here
    let entries: import('node:fs').Dirent[];
    try { entries = readdirSync(join(root, project.name), { withFileTypes: true }); } catch { skipped.unreadable++; continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const path = join(root, project.name, entry.name);
      try {
        const stat = lstatSync(path);
        if (!stat.isFile()) continue;
        if (stat.size > MAX_BYTES) { skipped.tooLarge++; continue; }
        if (cutoff && stat.mtimeMs < cutoff) continue;
        files.push({ dir: project.name, path, mtime: stat.mtimeMs });
      } catch { skipped.unreadable++; }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  skipped.overCap = Math.max(0, files.length - MAX_FILES);
  const agents = new Map<string, Total>();
  for (const file of files.slice(0, MAX_FILES)) {
    signal.throwIfAborted();
    let text: string;
    try { text = readFileSync(file.path, 'utf8'); } catch { skipped.unreadable++; continue; }
    const seen = new Set<string>();
    let total: Total | undefined, active = false;
    for (const line of text.split('\n')) {
      if (!line.includes('"usage"')) continue;
      let record: any;
      try { record = JSON.parse(line); } catch { continue; }
      const usage = record?.message?.usage;
      if (!usage || typeof usage !== 'object') continue;
      const stamp = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
      if (cutoff && !(stamp >= cutoff)) continue;
      const id = typeof record.message.id === 'string' ? record.message.id + '/' + (typeof record.requestId === 'string' ? record.requestId : '') : '';
      if (id) { if (seen.has(id)) continue; seen.add(id); }
      total ??= agents.get(file.dir) ?? { name: file.dir, sessions: 0, turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, lastActive: null };
      agents.set(file.dir, total);
      if (!active) { active = true; total.sessions++; }
      total.turns++;
      total.inputTokens += count(usage.input_tokens); total.outputTokens += count(usage.output_tokens);
      total.cacheReadTokens += count(usage.cache_read_input_tokens); total.cacheWriteTokens += count(usage.cache_creation_input_tokens);
      if (Number.isFinite(stamp)) { const iso = new Date(stamp).toISOString(); if (!total.lastActive || iso > total.lastActive) total.lastActive = iso; }
    }
  }
  return { schemaVersion: 1, generatedAt: new Date(now).toISOString(), agents: [...agents.values()].sort((a, b) => (b.lastActive ?? '').localeCompare(a.lastActive ?? '') || a.name.localeCompare(b.name)), skipped };
}
