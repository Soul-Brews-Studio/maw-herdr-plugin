import { createHash } from 'node:crypto';

/**
 * A Claude Code project directory name is the working directory with its
 * separators turned into dashes, so it carries the username and the layout.
 * The report never shows it: only the last dash-separated piece, reduced to
 * lowercase letters and digits, plus 8 hex characters of a SHA-256 of the full
 * name so two projects ending the same way stay apart. The hash cannot be run
 * backwards; it can only confirm a guess of the full directory name.
 */
export function costsLabel(dir: string): string {
  const last = dir.split('-').filter(Boolean).pop() ?? '';
  const slug = last.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24) || 'agent';
  return slug + '-' + createHash('sha256').update(dir).digest('hex').slice(0, 8);
}
