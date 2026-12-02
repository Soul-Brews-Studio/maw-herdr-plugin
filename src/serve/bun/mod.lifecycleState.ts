import type { ChildProcess } from 'node:child_process';

/** CLI children the lifecycle route started and that have not exited; the server kills them on shutdown. */
export const lifecycleChildren = new Set<ChildProcess>();
/** One action at a time per herdr space: `session\0workspace`. Held until the child exits, not until the response. */
export const lifecycleBusy = new Set<string>();
