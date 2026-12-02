import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanDisplay } from './mod.cleanDisplay.ts';
import { consentDirs } from './mod.consentDirs.ts';
import { sweepConsent } from './mod.sweepConsent.ts';

/** Pending requests alive at once, the share open to unknown names, and how long one lives. */
export const MAX_PENDING = 20;
export const MAX_UNNAMED = 10;
const TTL_MS = 10 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Write a pending consent request in the shape `maw consent` reads
 * (src/trust.ts): `<id>.json` with id, from, to, action, summary, pinHash
 * (sha256 of the upper-case PIN), createdAt, expiresAt, status "pending", plus
 * `target`, `text` and `note` so the approver sees what was asked. The plain PIN goes ONLY to a
 * 0600 sidecar `<id>.pin` on this machine; it is not returned, logged or put in
 * the request file. The same declared node asking again for the same kind (send
 * or wake) while its request is
 * alive gets that request back (one live request per node). Returns undefined
 * when no slot is free: MAX_PENDING live requests exist, or `from` is not in
 * `named` (the config's peer names) and MAX_UNNAMED live requests already belong to nodes not named there, so
 * one token holder inventing node names cannot starve a configured peer.
 * Expired and decided requests are swept first, so their slots come back.
 */
export function requestConsent(from: string, to: string, what: string, target: string, text: string, named: string[]): { id: string; created: boolean } | undefined {
  const dir = consentDirs().pendingDir;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  const live = sweepConsent(dir, now);
  // One live request per node and kind (a held wake is not absorbed by a pending send). One whose PIN file is
  // missing can never be approved, so it is discarded and a new one made.
  const same = live.find(r => r.from === from && r.to === to && r.action === 'hey' && r.kind === what);
  if (same?.hasPin) return { id: same.id, created: false };
  if (same) { try { unlinkSync(join(dir, `${same.id}.json`)); } catch { /* gone */ } live.splice(live.indexOf(same), 1); }
  if (live.length >= MAX_PENDING) return undefined;
  if (!named.includes(from) && live.filter(r => !named.includes(r.from)).length >= MAX_UNNAMED) return undefined;
  const id = randomBytes(12).toString('hex');
  const bytes = randomBytes(6);
  const pin = Array.from(bytes, b => ALPHABET[b & 31]).join('');   // 256 % 32 == 0: no modulo bias
  const write = (name: string, body: string) => {
    const tmp = join(dir, `${name}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
    try { writeFileSync(tmp, body, { mode: 0o600, flag: 'wx' }); renameSync(tmp, join(dir, name)); }
    catch (error) { try { unlinkSync(tmp); } catch { /* gone */ } throw error; }
  };
  const shown = cleanDisplay(text, 500);
  // The request file first, then the PIN: a server sharing this directory never sees a PIN with no request.
  write(`${id}.json`, `${JSON.stringify({ id, from, to, action: 'hey',
    summary: what === 'wake' ? `wake task "${cleanDisplay(text, 100)}" -> ${cleanDisplay(target, 60)}` : `"${cleanDisplay(text, 120)}" -> ${cleanDisplay(target, 60)}`,
    target: cleanDisplay(target, 200), text: shown, kind: what,
    note: `Approving trusts the whole node "${from}" for every later send and wake alike, not just this message. The node name is a claim the sender wrote; this server did not verify it.`,
    pinHash: createHash('sha256').update(pin).digest('hex'),
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + TTL_MS).toISOString(), status: 'pending' }, null, 2)}\n`);
  try { write(`${id}.pin`, `${pin}\n`); }
  catch (error) { try { unlinkSync(join(dir, `${id}.json`)); } catch { /* gone */ } throw error; }   // a request with no PIN can never be approved
  try { chmodSync(dir, 0o700); } catch { /* not ours to tighten */ }
  return { id, created: true };
}
