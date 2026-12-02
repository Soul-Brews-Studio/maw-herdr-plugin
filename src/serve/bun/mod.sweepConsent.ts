import { readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/** How long a decided (approved or rejected) request record stays for `maw consent list`. */
const DECIDED_KEEP_MS = 60 * 60 * 1000;
const TEMP_KEEP_MS = 10 * 60 * 1000;

export interface LiveRequest { id: string; from: string; to: string; action: string }

const gone = (path: string) => { try { unlinkSync(path); } catch { /* already gone */ } };

/**
 * Tidy `consent-pending/` and return the requests still waiting. The core
 * plugin never deletes a request file, it only rewrites its status, so the
 * server does the housekeeping and leaves the shape alone:
 * - a pending request past `expiresAt` is deleted with its PIN file;
 * - an approved, rejected or otherwise decided request loses its PIN file at
 *   once and its record after an hour (long enough for `maw consent list`);
 * - a PIN file whose request is not live pending is deleted;
 * - stray temp files older than ten minutes are deleted.
 * Unreadable junk is neither counted nor touched.
 */
export function sweepConsent(dir: string, now = Date.now()): LiveRequest[] {
  const live: LiveRequest[] = [];
  const keepPins = new Set<string>();
  let names: string[];
  try { names = readdirSync(dir); } catch { return live; }
  for (const name of names) {
    const path = join(dir, name);
    try {
      if (name.includes('.tmp-')) { if (now - statSync(path).mtimeMs > TEMP_KEEP_MS) gone(path); continue; }
      if (!name.endsWith('.json') || statSync(path).size > 16 * 1024) continue;
      const r = JSON.parse(readFileSync(path, 'utf8'));
      if (!r || typeof r !== 'object' || typeof r.id !== 'string') continue;
      if (r.status === 'pending') {
        const until = typeof r.expiresAt === 'string' ? Date.parse(r.expiresAt) : NaN;
        if (!(Number.isFinite(until) && now <= until)) { gone(path); continue; }
        keepPins.add(name.slice(0, -5));
        live.push({ id: r.id, from: String(r.from), to: String(r.to), action: String(r.action) });
      } else if (now - statSync(path).mtimeMs > DECIDED_KEEP_MS) gone(path);
    } catch { /* unreadable junk is not counted */ }
  }
  for (const name of names) if (name.endsWith('.pin') && !keepPins.has(name.slice(0, -4))) gone(join(dir, name));
  return live;
}
