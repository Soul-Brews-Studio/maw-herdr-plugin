import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The plugin CLI entry, from where this module lives and not from process.argv[1]:
 * a source run is src/serve/bun/ below index.mjs; a built bundle is the one file that
 * contains this module, so the bundle is its own entry.
 */
export function lifecycleEntry(): string {
  const self = fileURLToPath(import.meta.url);
  const source = join(dirname(self), '..', '..', '..', 'index.mjs');
  return self.endsWith('mod.lifecycleEntry.ts') && existsSync(source) ? source : self;
}
