/**
 * Text that a human will read in a terminal or a feed: control characters
 * (including ESC and C1), format characters (bidi overrides such as U+202E,
 * zero-width joiners), lone surrogates (they break strict JSON readers of the
 * feed), and line or paragraph separators become spaces, runs of
 * spaces collapse, and the result is cut to `max` code points.
 */
export function cleanDisplay(value: string, max: number): string {
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ').replace(/ {2,}/g, ' ').trim();
  const points = [...text];
  return points.length > max ? points.slice(0, max - 1).join('') + '…' : text;
}
