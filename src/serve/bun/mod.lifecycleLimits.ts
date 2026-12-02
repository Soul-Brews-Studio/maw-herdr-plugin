/**
 * How long a lifecycle call may take. The two durations are overridable so a smoke
 * test need not wait 12 s; a bad or non-positive value falls back to the default.
 */
export function lifecycleLimits() {
  const read = (name: string, fallback: number) => { const n = Number(process.env[name]); return Number.isInteger(n) && n > 0 ? n : fallback; };
  return {
    /** Answer within this long; the CLI keeps going and the feed gets the outcome when it ends. */
    responseMs: read('MAW_TEST_LIFECYCLE_RESPONSE_MS', 12_000),
    /** A CLI run is killed after this long. */
    childMs: read('MAW_TEST_LIFECYCLE_CHILD_MS', 180_000),
    /** CLI children alive at once, across all targets. */
    maxChildren: 4,
  };
}
