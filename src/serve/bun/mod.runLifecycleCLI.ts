import { spawn } from 'node:child_process';
import { lifecycleEntry } from './mod.lifecycleEntry.ts';
import { lifecycleChildren } from './mod.lifecycleState.ts';

export type LifecycleRun = { code: number | null; out: string; err: string; timedOut: boolean; spawnFailed: boolean };

/** Run the plugin's own CLI: argv array, no shell, no stdin, bounded output, killed after childMs or on shutdown. */
export function runLifecycleCLI(args: string[], childMs: number): Promise<LifecycleRun> {
  return new Promise(done => {
    const child = spawn(process.execPath, [lifecycleEntry(), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
    lifecycleChildren.add(child);
    let out = '', err = '', timedOut = false, spawnFailed = false, finished = false;
    child.stdout.on('data', (data: Buffer) => { if (out.length < 65536) out += data.toString('utf8'); });
    child.stderr.on('data', (data: Buffer) => { if (err.length < 65536) err += data.toString('utf8'); });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, childMs);
    const end = (code: number | null) => {
      if (finished) return;
      finished = true; clearTimeout(timer); lifecycleChildren.delete(child);
      done({ code, out, err, timedOut, spawnFailed });
    };
    child.on('error', () => { spawnFailed = true; err = err || 'could not start the maw herdr CLI'; end(null); });
    child.on('close', code => end(code));
  });
}
