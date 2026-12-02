import { rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/** Remove the per-process shim directory installHerdrShim made. Never throws. */
export function removeHerdrShim(dir: string | undefined): void {
  if (!dir) return;
  try { unlinkSync(join(dir, 'herdr')); } catch { /* already gone */ }
  try { rmdirSync(dir); } catch { /* already gone */ }
}
