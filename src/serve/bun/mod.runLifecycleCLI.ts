import { spawn, type ChildProcess } from 'node:child_process';
import { lifecycleEntry } from './mod.lifecycleEntry.ts';
import { lifecycleChildren } from './mod.lifecycleState.ts';
import { signalLifecycleGroup } from './mod.signalLifecycleGroup.ts';

export type LifecycleRun = { code: number | null; out: string; err: string; timedOut: boolean; spawnFailed: boolean };

const sleep = (ms: number) => new Promise<void>(wait => setTimeout(wait, ms));
const groupAlive = (child: ChildProcess) => { try { process.kill(-(child.pid as number), 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };

/**
 * Run the plugin's own CLI: argv array, no shell, no stdin, bounded output. It runs in its own
 * process group; after childMs (or on server stop) the whole group gets TERM, then KILL after a
 * grace. The promise resolves only when the group is gone, so a caller's lock covers every herdr
 * process the CLI started. It never rejects: a spawn that throws resolves as spawnFailed.
 */
export async function runLifecycleCLI(args: string[], childMs: number, graceMs = 500): Promise<LifecycleRun> {
  let out = '', err = '', timedOut = false, spawnFailed = false;
  let child: ChildProcess;
  try {
    child = spawn(process.execPath, [lifecycleEntry(), ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env, detached: true });
  } catch (error) {
    return { code: null, out, err: `could not start the maw herdr CLI: ${(error as Error).message}`.slice(0, 500), timedOut: false, spawnFailed: true };
  }
  lifecycleChildren.add(child);
  child.stdout?.on('data', (data: Buffer) => { if (out.length < 65536) out += data.toString('utf8'); });
  child.stderr?.on('data', (data: Buffer) => { if (err.length < 65536) err += data.toString('utf8'); });
  const closed = new Promise<number | null>(done => {
    child.on('error', () => { spawnFailed = true; err = err || 'could not start the maw herdr CLI'; done(null); });
    child.on('close', code => done(code));
  });
  let killer: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => {
    timedOut = true; signalLifecycleGroup(child, 'SIGTERM');
    killer = setTimeout(() => signalLifecycleGroup(child, 'SIGKILL'), graceMs);
  }, childMs);
  try {
    const code = await closed;
    // The CLI has ended: a limit that fires during the cleanup below must not turn its result into a timeout.
    clearTimeout(timer);
    // The CLI is done (or killed); anything it left in the group is stopped before the caller's lock is released.
    if (child.pid && groupAlive(child)) {
      signalLifecycleGroup(child, 'SIGTERM');
      for (let waited = 0; waited < graceMs && groupAlive(child); waited += 25) await sleep(25);
      if (groupAlive(child)) { signalLifecycleGroup(child, 'SIGKILL'); for (let waited = 0; waited < 3000 && groupAlive(child); waited += 25) await sleep(25); }
    }
    return { code, out, err, timedOut, spawnFailed };
  } finally { clearTimeout(timer); clearTimeout(killer); lifecycleChildren.delete(child); }
}
