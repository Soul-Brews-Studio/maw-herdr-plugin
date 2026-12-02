import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { costsField } from './mod.costsField.ts';
import { costsLabel } from './mod.costsLabel.ts';

export const COSTS_LIMITS = {
  maxFileBytes: 50 << 20, maxFiles: 5000, maxDirs: 2000, maxCandidates: 20000,
  maxTotalBytes: 256 << 20, maxLineChars: 1 << 20, maxSeen: 250_000, maxMillis: 10_000,
};

export type CostsAgent = { name: string; sessions: number; turns: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; lastActive: string | null };
export type CostsSkipped = { tooLarge: number; unreadable: number; overCap: number; badTimestamp: number; badValues: number; longLines: number; dedupeUntracked: number };
export type CostsScan = { agents: CostsAgent[]; skipped: CostsSkipped; complete: boolean };

const KEYS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const;
const EARLIEST = Date.UTC(2020, 0, 1);
const add = (a: number, b: number) => Math.min(Number.MAX_SAFE_INTEGER, a + b);

/**
 * Token totals per project from Claude Code session files under `root`.
 * Asynchronous and streamed: a file is read in 64 KiB chunks and parsed one
 * line at a time, so memory stays flat and other requests keep running. Work
 * is bounded by file count, bytes, line length and a wall-clock budget, and
 * whatever is left over is counted in `skipped`, never dropped silently.
 * Directory entries that are symlinks are neither listed nor read; the root
 * path itself is resolved normally.
 */
export async function scanCosts(root: string, cutoff: number, now: number, limits = COSTS_LIMITS): Promise<CostsScan> {
  const deadline = Date.now() + limits.maxMillis;
  const skipped: CostsSkipped = { tooLarge: 0, unreadable: 0, overCap: 0, badTimestamp: 0, badValues: 0, longLines: 0, dedupeUntracked: 0 };
  const files: { dir: string; path: string; mtime: number; size: number }[] = [];
  let projects: import('node:fs').Dirent[] = [];
  try { projects = await readdir(root, { withFileTypes: true }); } catch { /* no session directory: empty report */ }
  let dirs = 0;
  for (const project of projects) {
    if (!project.isDirectory()) continue;
    if (dirs++ >= limits.maxDirs || files.length >= limits.maxCandidates || Date.now() > deadline) { skipped.overCap++; continue; }
    let entries: import('node:fs').Dirent[];
    try { entries = await readdir(join(root, project.name), { withFileTypes: true }); } catch { skipped.unreadable++; continue; }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      if (files.length >= limits.maxCandidates) { skipped.overCap++; continue; }
      const path = join(root, project.name, entry.name);
      try {
        const stat = await lstat(path);
        if (!stat.isFile() || (cutoff && stat.mtimeMs < cutoff)) continue;
        if (stat.size > limits.maxFileBytes) { skipped.tooLarge++; continue; }
        files.push({ dir: project.name, path, mtime: stat.mtimeMs, size: stat.size });
      } catch { skipped.unreadable++; }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const agents = new Map<string, CostsAgent>();
  const seen = new Set<string>();
  let bytes = 0, scanned = 0;
  for (const file of files) {
    if (scanned >= limits.maxFiles || bytes + file.size > limits.maxTotalBytes || Date.now() > deadline) { skipped.overCap++; continue; }
    scanned++; bytes += file.size;
    let total: CostsAgent | undefined, active = false;
    const handle = (line: string) => {
      if (!line.includes('"usage"')) return;
      let record: any;
      try { record = JSON.parse(line); } catch { return; }
      const usage = record?.message?.usage;
      if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return;
      const stamp = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
      if (!Number.isFinite(stamp) || stamp < EARLIEST || stamp > now + 86_400_000) { skipped.badTimestamp++; return; }
      if (cutoff && stamp < cutoff) return;
      const numbers = KEYS.map(key => costsField(usage, key));
      if (!KEYS.some(key => usage[key] !== undefined && usage[key] !== null)) return;
      if (numbers.some(value => value === null)) skipped.badValues++;
      if (typeof record.message.id === 'string') {
        const id = record.message.id + '/' + (typeof record.requestId === 'string' ? record.requestId : '');
        if (seen.has(id)) return;
        if (seen.size < limits.maxSeen) seen.add(id); else skipped.dedupeUntracked++;
      }
      total ??= agents.get(file.dir) ?? { name: costsLabel(file.dir), sessions: 0, turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, lastActive: null };
      agents.set(file.dir, total);
      if (!active) { active = true; total.sessions++; }
      total.turns++;
      total.inputTokens = add(total.inputTokens, numbers[0] ?? 0); total.outputTokens = add(total.outputTokens, numbers[1] ?? 0);
      total.cacheReadTokens = add(total.cacheReadTokens, numbers[2] ?? 0); total.cacheWriteTokens = add(total.cacheWriteTokens, numbers[3] ?? 0);
      const iso = new Date(stamp).toISOString();
      if (!total.lastActive || iso > total.lastActive) total.lastActive = iso;
    };
    try {
      let rest = '', dropping = false;
      for await (const chunk of createReadStream(file.path, { encoding: 'utf8', highWaterMark: 64 << 10 }) as AsyncIterable<string>) {
        let start = 0;
        for (;;) {
          const newline = chunk.indexOf('\n', start);
          if (newline < 0) {
            if (!dropping) { rest += chunk.slice(start); if (rest.length > limits.maxLineChars) { rest = ''; dropping = true; skipped.longLines++; } }
            break;
          }
          if (dropping) dropping = false;
          else if (rest.length + newline - start > limits.maxLineChars) skipped.longLines++;
          else handle(rest + chunk.slice(start, newline));
          rest = ''; start = newline + 1;
        }
        if (Date.now() > deadline) { skipped.overCap++; break; }
      }
      if (!dropping && rest) handle(rest);
    } catch { skipped.unreadable++; }
  }
  const complete = skipped.tooLarge === 0 && skipped.unreadable === 0 && skipped.overCap === 0;
  return { agents: [...agents.values()].sort((a, b) => (b.lastActive ?? '').localeCompare(a.lastActive ?? '') || a.name.localeCompare(b.name)), skipped, complete };
}
