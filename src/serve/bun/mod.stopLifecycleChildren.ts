import { lifecycleChildren } from './mod.lifecycleState.ts';
import { signalLifecycleGroup } from './mod.signalLifecycleGroup.ts';

/** Server stop: TERM every lifecycle process group, then KILL what is left after a short grace. */
export function stopLifecycleChildren(graceMs = 500): void {
  for (const child of lifecycleChildren) signalLifecycleGroup(child, 'SIGTERM');
  if (!lifecycleChildren.size) return;
  const timer = setTimeout(() => { for (const child of lifecycleChildren) signalLifecycleGroup(child, 'SIGKILL'); }, graceMs);
  timer.unref?.();
}
