import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { consentDirs } from './mod.consentDirs.ts';

/** Pending requests alive at once, and how long one lives (old maw-js: 10 minutes). */
export const MAX_PENDING = 20;
const TTL_MS = 10 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Write a pending consent request in the shape `maw consent` reads
 * (src/trust.ts): `<id>.json` with id, from, to, action, summary, pinHash
 * (sha256 of the upper-case PIN), createdAt, expiresAt, status "pending".
 * The plaintext PIN goes ONLY to a 0600 sidecar `<id>.pin` on this machine; it
 * is not returned, logged or put in the request file. The same peer asking
 * again while a request is alive gets that request back. Returns undefined
 * when MAX_PENDING live requests exist. Expired requests and their sidecars
 * are swept first.
 */
export function requestConsent(from: string, to: string, summary: string): { id: string; created: boolean } | undefined {
  const dir = consentDirs().pendingDir;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  let live = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try {
      if (name.endsWith('.pin')) { try { statSync(path.replace(/\.pin$/, '.json')); } catch { unlinkSync(path); } continue; }
      if (!name.endsWith('.json') || statSync(path).size > 16 * 1024) continue;
      const r = JSON.parse(readFileSync(path, 'utf8'));
      if (r?.status !== 'pending') continue;
      const until = typeof r.expiresAt === 'string' ? Date.parse(r.expiresAt) : NaN;
      if (!(Number.isFinite(until) && now <= until)) { unlinkSync(path); try { unlinkSync(path.replace(/\.json$/, '.pin')); } catch { /* none */ } continue; }
      if (r.from === from && r.to === to && r.action === 'hey' && typeof r.id === 'string') return { id: r.id, created: false };
      live++;
    } catch { /* unreadable junk is not counted */ }
  }
  if (live >= MAX_PENDING) return undefined;
  const id = randomBytes(12).toString('hex');
  const bytes = randomBytes(6);
  const pin = Array.from(bytes, b => ALPHABET[b & 31]).join('');   // 256 % 32 == 0: no modulo bias
  const write = (name: string, text: string) => {
    const tmp = join(dir, `${name}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
    try { writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' }); renameSync(tmp, join(dir, name)); }
    catch (error) { try { unlinkSync(tmp); } catch { /* gone */ } throw error; }
  };
  write(`${id}.pin`, `${pin}\n`);
  write(`${id}.json`, `${JSON.stringify({ id, from, to, action: 'hey', summary, pinHash: createHash('sha256').update(pin).digest('hex'),
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + TTL_MS).toISOString(), status: 'pending' }, null, 2)}\n`);
  try { chmodSync(dir, 0o700); } catch { /* not ours to tighten */ }
  return { id, created: true };
}
