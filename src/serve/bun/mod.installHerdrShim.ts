import { accessSync, constants, lstatSync, mkdirSync, mkdtempSync, realpathSync, statSync, symlinkSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { sweepHerdrShims } from './mod.sweepHerdrShims.ts';

/**
 * The plugin CLI always runs `herdr` from PATH. When the server was given --herdr, put a
 * `herdr` symlink to that binary first on PATH so the lifecycle route resolves and acts
 * through the same binary every other route uses. The link lives in a private directory of this
 * process alone (`<dataDir>/lifecycle-bin-<pid>-XXXXXX`, mode 0700), removed on stop with
 * removeHerdrShim; directories of dead servers are swept at start. Returns the directory, or
 * undefined when --herdr is the plain name `herdr`.
 */
export function installHerdrShim(binary: string, dataDir: string): string | undefined {
  if (binary === 'herdr') return undefined;
  const regularExecutable = (path: string) => { try { const real = realpathSync(path); accessSync(real, constants.X_OK); return statSync(real).isFile() ? real : undefined; } catch { return undefined; } };
  const target = binary.includes('/') ? regularExecutable(resolve(binary))
    : (process.env.PATH || '').split(delimiter).filter(Boolean).map(dir => regularExecutable(resolve(dir, binary))).find(Boolean);
  if (!target) throw new Error(`serve: --herdr ${binary} is not an executable file\n  maw herdr serve --herdr "$(command -v herdr)" --token-file ~/.maw-herdr-token --allow-lifecycle`);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  sweepHerdrShims(dataDir);
  const dir = mkdtempSync(join(dataDir, `lifecycle-bin-${process.pid}-`));
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new Error(`serve: ${dir} is not a private directory of ours\n  ls -ld ${dir}`);
  symlinkSync(target, join(dir, 'herdr'));
  process.env.PATH = `${dir}${delimiter}${process.env.PATH || ''}`;
  return dir;
}
