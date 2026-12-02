import { accessSync, constants, mkdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

/**
 * The plugin CLI always runs `herdr` from PATH. When the server was given --herdr, put a
 * `herdr` symlink to that binary first on PATH so the lifecycle route resolves and acts
 * through the same binary every other route uses. Returns the directory, or undefined
 * when --herdr is the plain name `herdr`.
 */
export function installHerdrShim(binary: string, dataDir: string): string | undefined {
  if (binary === 'herdr') return undefined;
  const executable = (path: string) => { try { accessSync(path, constants.X_OK); return true; } catch { return false; } };
  const target = binary.includes('/') ? resolve(binary) : (process.env.PATH || '').split(delimiter).filter(Boolean).map(dir => join(dir, binary)).find(executable);
  if (!target || !executable(target)) throw new Error(`serve: --herdr ${binary} is not an executable file\n  command -v ${binary}`);
  const dir = join(dataDir, 'lifecycle-bin');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const link = join(dir, 'herdr');
  try { unlinkSync(link); } catch { /* none yet */ }
  symlinkSync(target, link);
  process.env.PATH = `${dir}${delimiter}${process.env.PATH || ''}`;
  return dir;
}
