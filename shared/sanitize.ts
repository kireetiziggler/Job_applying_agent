/**
 * Safely parses and clamps numeric values before persisting to Firestore so
 * NaN, undefined, null, or Infinity can never violate Firestore numeric rules.
 */
export function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  if (val === undefined || val === null || val === '') {
    return Math.min(max, Math.max(min, fallback));
  }
  const parsed = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(parsed)) {
    return Math.min(max, Math.max(min, fallback));
  }
  return Math.min(max, Math.max(min, parsed));
}
