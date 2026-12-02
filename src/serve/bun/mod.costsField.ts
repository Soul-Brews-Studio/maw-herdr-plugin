/** Largest single token count accepted from a session line (2^40); anything bigger is a corrupt value. */
export const COSTS_FIELD_MAX = 2 ** 40;

/**
 * One usage field as a whole non-negative number. A field that is absent is 0;
 * a field that is present but not a finite number in 0..2^40 is `null`, so the
 * caller can count it instead of letting it reach a sum.
 */
export function costsField(usage: Record<string, unknown>, key: string): number | null {
  const value = usage[key];
  if (value === undefined || value === null) return 0;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= COSTS_FIELD_MAX ? Math.floor(value) : null;
}
