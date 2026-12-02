import type { ChildProcess } from 'node:child_process';

/** Signal the child's whole process group (it was spawned detached, so the group is the CLI and every herdr it started). */
export function signalLifecycleGroup(child: ChildProcess, signal: NodeJS.Signals): boolean {
  if (!child.pid) return false;
  try { process.kill(-child.pid, signal); return true; } catch { return false; }
}
