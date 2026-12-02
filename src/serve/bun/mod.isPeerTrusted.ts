import { existsSync, readFileSync, statSync } from 'node:fs';
import { consentDirs } from './mod.consentDirs.ts';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Read-only check against the trust file `maw trust` / `maw consent` write.
 * Trusted means either a consent entry `peer→me:hey` (object form,
 * `{"trust":{"peer→me:hey":{from,to,action}}}`) or a pair `peer`↔`me` (array
 * items or the `pairs` list, `{sender,target}`, either order). A missing file
 * is "nobody trusted"; an unreadable, oversized or malformed one also fails
 * closed. The server never writes this file: a human approves with the CLI.
 */
export function isPeerTrusted(peerNode: string, me: string): boolean {
  const { trustFile, legacyTrustFile } = consentDirs();
  const path = existsSync(trustFile) ? trustFile : legacyTrustFile && existsSync(legacyTrustFile) ? legacyTrustFile : undefined;
  if (!path) return false;
  let value: unknown;
  try {
    if (statSync(path).size > 1024 * 1024) return false;
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch { return false; }
  const items: unknown[] = [];
  if (Array.isArray(value)) items.push(...value);
  else if (isObj(value)) {
    if (Array.isArray(value.trust)) items.push(...value.trust);
    else if (isObj(value.trust)) items.push(...Object.values(value.trust));
    if (Array.isArray(value.pairs)) items.push(...value.pairs);
  }
  return items.some(item => isObj(item) && (
    (item.from === peerNode && item.to === me && item.action === 'hey')
    || (item.sender === peerNode && item.target === me)
    || (item.sender === me && item.target === peerNode)));
}
