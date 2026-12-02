import { readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/** How long a decided (approved or rejected) request record stays for `maw consent list`. */
const DECIDED_KEEP_MS = 60 * 60 * 1000;
const TEMP_KEEP_MS = 10 * 60 * 1000;
/** A PIN file with no request file beside it is only called an orphan after this long (another server may be mid-write). */
const ORPHAN_PIN_MS = 10 * 1000;

export interface LiveRequest { id: string; from: string; to: string; action: string; kind: string; hasPin: boolean }

const gone = (path: string) => { try { unlinkSync(path); } catch { /* already gone */ } };

/**
 * Tidy `consent-pending/` and return the requests still waiting. The core
 * plugin never deletes a request file, it only rewrites its status, so the
 * server does the housekeeping and leaves the shape alone. It runs lazily, on
 * the next request for consent or the next trusted send, not the moment a human
 * decides:
 * - a pending request past `expiresAt` is deleted with its PIN file;
 * - an approved, rejected or otherwise decided request loses its PIN file and
 *   its record after an hour (long enough for `maw consent list`);
 * - a pending request file with no PIN file (a crash between the two writes) is
 *   deleted once it is ten seconds old: it could never be approved;
 * - a PIN file with no request file is deleted once it is ten seconds old, so a
 *   second server sharing the directory cannot sweep a PIN that is still being
 *   written;
 * - stray temp files older than ten minutes are deleted.
 * Unreadable junk is neither counted nor touched.
 */
export function sweepConsent(dir: string, now = Date.now()): LiveRequest[] {
  const live: LiveRequest[] = [];
  const keepPins = new Set<string>(), dropPins = new Set<string>();
  let names: string[];
  try { names = readdirSync(dir); } catch { return live; }
  const pins = new Set(names.filter(n => n.endsWith('.pin')));
  for (const name of names) {
    const path = join(dir, name);
    try {
      if (name.includes('.tmp-')) { if (now - statSync(path).mtimeMs > TEMP_KEEP_MS) gone(path); continue; }
      if (!name.endsWith('.json') || statSync(path).size > 16 * 1024) continue;
      const r = JSON.parse(readFileSync(path, 'utf8'));
      if (!r || typeof r !== 'object' || typeof r.id !== 'string') continue;
      const stem = name.slice(0, -5);
      if (r.status === 'pending') {
        const until = typeof r.expiresAt === 'string' ? Date.parse(r.expiresAt) : NaN;
        if (!(Number.isFinite(until) && now <= until)) { gone(path); dropPins.add(stem); continue; }
        if (!pins.has(stem + '.pin') && now - statSync(path).mtimeMs > ORPHAN_PIN_MS) { gone(path); continue; }
        keepPins.add(stem);
        live.push({ id: r.id, from: String(r.from), to: String(r.to), action: String(r.action), kind: String(r.kind ?? 'hey'), hasPin: pins.has(stem + '.pin') });
      } else {
        dropPins.add(stem);
        if (now - statSync(path).mtimeMs > DECIDED_KEEP_MS) gone(path);
      }
    } catch { /* unreadable junk is not counted */ }
  }
  for (const name of names) {
    if (!name.endsWith('.pin')) continue;
    const stem = name.slice(0, -4), path = join(dir, name);
    if (keepPins.has(stem)) continue;
    if (dropPins.has(stem)) { gone(path); continue; }
    try { if (now - statSync(path).mtimeMs > ORPHAN_PIN_MS) gone(path); } catch { /* gone */ }
  }
  return live;
}
