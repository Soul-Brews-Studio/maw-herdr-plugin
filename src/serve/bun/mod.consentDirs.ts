import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/**
 * Where `maw trust` and `maw consent` keep their files, resolved the way the
 * maw core plugin does (src/lib.ts, src/trust.ts) so the server and the CLI
 * read and write the SAME files: the state dir is $MAW_HOME, else
 * $MAW_STATE_DIR, else ~/.maw; the config dir is the legacy second place.
 */
export function consentDirs(): { trustFile: string; legacyTrustFile: string | undefined; pendingDir: string } {
  const state = process.env.MAW_HOME || process.env.MAW_STATE_DIR || join(homedir(), '.maw');
  const config = process.env.MAW_HOME ? join(process.env.MAW_HOME, 'config')
    : process.env.MAW_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME && isAbsolute(process.env.XDG_CONFIG_HOME) ? process.env.XDG_CONFIG_HOME : join(homedir(), '.config'), 'maw');
  const trustFile = process.env.CONSENT_TRUST_FILE || join(state, 'trust.json');
  return { trustFile, legacyTrustFile: process.env.CONSENT_TRUST_FILE ? undefined : join(config, 'trust.json'), pendingDir: process.env.CONSENT_PENDING_DIR || join(state, 'consent-pending') };
}
