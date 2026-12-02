import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { costsField } from './mod.costsField.ts';
import { costsLabel } from './mod.costsLabel.ts';
import { readCostsFile } from './mod.readCostsFile.ts';

export const COSTS_LIMITS = {
  maxFileBytes: 50 << 20, maxFiles: 5000, maxDirs: 2000, maxEntries: 60_000,
  maxTotalBytes: 256 << 20, maxLineChars: 1 << 20, maxSeen: 100_000, maxMillis: 10_000,
};

export type CostsAgent = { name: string; sessions: number; turns: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; lastActive: string | null };
export type CostsSkipped = { tooLarge: number; unreadable: number; overCap: number; badTimestamp: number; badUsage: number; badValues: number; longLines: number; dedupeUntracked: number };
export type CostsScan = { agents: CostsAgent[]; skipped: CostsSkipped; complete: boolean };

type Turn = { dir: string; file: string; stamp: number; i: number; o: number; r: number; w: number };
const KEYS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const;
const EARLIEST = Date.UTC(2020, 0, 1);
const add = (a: number, b: number) => Math.min(Number.MAX_SAFE_INTEGER, a + b);
const earlier = (a: { stamp: number; dir: string; file: string }, b: { stamp: number; dir: string; file: string }) =>
  a.stamp !== b.stamp ? a.stamp < b.stamp : a.dir !== b.dir ? a.dir < b.dir : a.file < b.file;
// Among copies of one message, the fullest one: more output tokens, then more tokens overall.
// Total order, so the winner never depends on file or read order: output tokens, then all tokens, then input, then cache read (cache write follows from those).
const fuller = (a: Turn, b: Turn) => a.o !== b.o ? a.o > b.o : a.i + a.o + a.r + a.w !== b.i + b.o + b.r + b.w ? a.i + a.o + a.r + a.w > b.i + b.o + b.r + b.w : a.i !== b.i ? a.i > b.i : a.r > b.r;
const unknownType = (d: import('node:fs').Dirent) => !d.isFile() && !d.isDirectory() && !d.isSymbolicLink() && !d.isFIFO() && !d.isSocket() && !d.isCharacterDevice() && !d.isBlockDevice();

/**
 * Token totals per project from Claude Code session files under `root`.
 * Asynchronous and streamed: a file is read in 64 KiB chunks and parsed one
 * line at a time, so memory stays flat and other requests keep running. Work
 * is bounded by entries examined, file count, bytes, line length and a
 * wall-clock budget; whatever is left over is counted in `skipped` and makes
 * `complete` false, never dropped silently. Only `<project>/*.jsonl` is read.
 * Directory entries that are symlinks are neither listed nor read, and each
 * file is opened without following links; the root path itself is resolved
 * normally.
 *
 * A turn is a message id plus request id. When it appears in several files
 * (a resumed session), it is credited once, to the file where its timestamp is
 * earliest (ties: directory name, then file name), so attribution does not
 * depend on file times. Its token counts come from the copy with the most
 * output tokens, since a streamed message is logged more than once.
 */
export async function scanCosts(root: string, cutoff: number, now: number, limits = COSTS_LIMITS): Promise<CostsScan> {
  const deadline = Date.now() + limits.maxMillis;
  const skipped: CostsSkipped = { tooLarge: 0, unreadable: 0, overCap: 0, badTimestamp: 0, badUsage: 0, badValues: 0, longLines: 0, dedupeUntracked: 0 };
  const files: { dir: string; name: string; path: string; mtime: number; size: number }[] = [];
  let projects: import('node:fs').Dirent[] = [];
  try { projects = await readdir(root, { withFileTypes: true }); } catch (error: any) { if (error?.code !== 'ENOENT') skipped.unreadable++; }
  let examined = projects.length;
  discovery: for (const project of projects) {
    if (!project.isDirectory() && !(unknownType(project) && await lstat(join(root, project.name)).then(s => s.isDirectory(), () => false))) continue;
    if (examined >= limits.maxEntries || Date.now() > deadline) { skipped.overCap++; break; }
    let entries: import('node:fs').Dirent[];
    try { entries = await readdir(join(root, project.name), { withFileTypes: true }); } catch { skipped.unreadable++; continue; }
    for (const entry of entries) {
      if (++examined > limits.maxEntries || ((examined & 255) === 0 && Date.now() > deadline)) { skipped.overCap++; break discovery; }
      if (!entry.name.endsWith('.jsonl') || (!entry.isFile() && !unknownType(entry))) continue;
      const path = join(root, project.name, entry.name);
      try {
        const stat = await lstat(path);
        if (!stat.isFile() || (cutoff && stat.mtimeMs < cutoff)) continue;
        if (stat.size > limits.maxFileBytes) { skipped.tooLarge++; continue; }
        files.push({ dir: project.name, name: entry.name, path, mtime: stat.mtimeMs, size: stat.size });
      } catch { skipped.unreadable++; }
    }
  }
  // Newest first, so budgets and caps drop the stalest work; the directory cap counts only directories with a file in range.
  files.sort((a, b) => b.mtime - a.mtime || (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : a.name < b.name ? -1 : 1));
  const turns = new Map<string, Turn>();
  const agents = new Map<string, CostsAgent & { files: Set<string> }>();
  // Credits a turn straight into its project; used at the end for tracked turns and at once for untracked ones, so those are never held in memory.
  const credit = (turn: Turn) => {
    let agent = agents.get(turn.dir);
    if (!agent) agents.set(turn.dir, agent = { name: costsLabel(turn.dir), sessions: 0, turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, lastActive: null, files: new Set() });
    agent.files.add(turn.file); agent.turns++;
    agent.inputTokens = add(agent.inputTokens, turn.i); agent.outputTokens = add(agent.outputTokens, turn.o);
    agent.cacheReadTokens = add(agent.cacheReadTokens, turn.r); agent.cacheWriteTokens = add(agent.cacheWriteTokens, turn.w);
    const iso = new Date(turn.stamp).toISOString();
    if (!agent.lastActive || iso > agent.lastActive) agent.lastActive = iso;
  };
  const dirs = new Set<string>();
  let bytes = 0, scanned = 0;
  for (const file of files) {
    if (!dirs.has(file.dir)) { if (dirs.size >= limits.maxDirs) { skipped.overCap++; continue; } dirs.add(file.dir); }
    if (scanned >= limits.maxFiles || bytes + file.size > limits.maxTotalBytes || Date.now() > deadline) { skipped.overCap++; continue; }
    scanned++; bytes += file.size;
    const handle = (line: string) => {
      if (!line.includes('"usage"')) return;
      let record: any;
      try { record = JSON.parse(line); } catch { skipped.badUsage++; return; }
      const usage = record?.message?.usage;
      if (usage === undefined || usage === null) return;
      if (typeof usage !== 'object' || Array.isArray(usage)) { skipped.badUsage++; return; }
      const stamp = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
      if (!Number.isFinite(stamp) || stamp < EARLIEST || stamp > now + 86_400_000) { skipped.badTimestamp++; return; }
      if (cutoff && stamp < cutoff) return;
      if (!KEYS.some(key => usage[key] !== undefined && usage[key] !== null)) return;
      const numbers = KEYS.map(key => costsField(usage, key));
      if (numbers.some(value => value === null)) skipped.badValues++;
      const turn: Turn = { dir: file.dir, file: file.name, stamp, i: numbers[0] ?? 0, o: numbers[1] ?? 0, r: numbers[2] ?? 0, w: numbers[3] ?? 0 };
      if (typeof record.message.id !== 'string') { credit(turn); return; }
      const id = record.message.id + '/' + (typeof record.requestId === 'string' ? record.requestId : '');
      const held = turns.get(id);
      if (held) {
        if (fuller(turn, held)) { held.i = turn.i; held.o = turn.o; held.r = turn.r; held.w = turn.w; }
        if (earlier(turn, held)) { held.dir = turn.dir; held.file = turn.file; held.stamp = turn.stamp; }
      } else if (turns.size < limits.maxSeen) turns.set(id, turn);
      else { skipped.dedupeUntracked++; credit(turn); }
    };
    const result = await readCostsFile(file.path, deadline, limits.maxLineChars, handle, () => { skipped.longLines++; });
    if (result === 'unreadable') skipped.unreadable++; else if (result === 'timeout') skipped.overCap++;
  }
  for (const turn of turns.values()) credit(turn);
  const list: CostsAgent[] = [...agents.values()].map(({ files: set, ...agent }) => ({ ...agent, sessions: set.size }));
  const complete = skipped.tooLarge === 0 && skipped.unreadable === 0 && skipped.overCap === 0 && skipped.longLines === 0 && skipped.dedupeUntracked === 0 && skipped.badTimestamp === 0 && skipped.badUsage === 0;
  return { agents: list.sort((a, b) => (b.lastActive ?? '').localeCompare(a.lastActive ?? '') || a.name.localeCompare(b.name)), skipped, complete };
}
