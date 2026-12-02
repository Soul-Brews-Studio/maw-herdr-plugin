/**
 * How long a lifecycle call may take. The two durations can be overridden by a smoke test, and
 * only when MAW_TEST=1 is also set, so a stray variable never changes a real server. A value must be
 * an integer from 1 to 2^31-1 ms (a larger one would become a 1 ms timer); anything else is the default.
 */
export function lifecycleLimits(env: NodeJS.ProcessEnv = process.env) {
  const read = (name: string, fallback: number) => {
    if (env.MAW_TEST !== '1') return fallback;
    const n = Number(env[name]);
    return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : fallback;
  };
  return {
    /** Answer within this long; the CLI keeps going and the feed gets the outcome when it ends. */
    responseMs: read('MAW_TEST_LIFECYCLE_RESPONSE_MS', 12_000),
    /** A CLI run is stopped after this long. */
    childMs: read('MAW_TEST_LIFECYCLE_CHILD_MS', 180_000),
    /** CLI children alive at once, across all targets. */
    maxChildren: 4,
  };
}
