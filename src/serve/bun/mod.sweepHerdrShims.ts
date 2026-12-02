import { lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Remove shim directories left by servers that no longer run. Conservative: only
 * `lifecycle-bin-<pid>-*` that is a real directory owned by us, whose pid is gone, and
 * which holds nothing but a `herdr` symlink.
 */
export function sweepHerdrShims(dataDir: string): void {
  let names: string[];
  try { names = readdirSync(dataDir); } catch { return; }
  for (const name of names) {
    const match = /^lifecycle-bin-(\d+)-/.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    try { process.kill(pid, 0); continue; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue; }
    const dir = join(dataDir, name);
    try {
      const stat = lstatSync(dir);
      if (!stat.isDirectory() || stat.uid !== process.getuid?.()) continue;
      const inside = readdirSync(dir);
      if (inside.some(entry => entry !== 'herdr' || !lstatSync(join(dir, entry)).isSymbolicLink())) continue;
      for (const entry of inside) unlinkSync(join(dir, entry));
      rmdirSync(dir);
    } catch { /* leave it */ }
  }
}
