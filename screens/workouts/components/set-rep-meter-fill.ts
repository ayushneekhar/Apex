/** Share of the meter that should be filled, from 0 (not done) to 1 (target met or beaten). */
export function getFillFraction(actualReps: number, targetReps: number): number {
  if (actualReps <= 0) {
    return 0;
  }

  if (targetReps <= 0) {
    return 1;
  }

  return Math.min(actualReps / targetReps, 1);
}

// Slightly past the bottom edge, so pixel rounding can't leave an accent sliver on an empty meter.
const EMPTY_OFFSET_PERCENT = 102;

/**
 * Resting positions of the fill and the inverse labels clipped inside it. Offsets are
 * percentages of the view's own height, so they hold before (and without) any onLayout
 * measurement. The two always cancel out, which keeps the inverse labels aligned with
 * the regular ones underneath.
 */
export function getFillTranslation(fraction: number): {
  fill: `${number}%`;
  inverseLabels: `${number}%`;
} {
  const offset = fraction > 0 ? (1 - fraction) * 100 : EMPTY_OFFSET_PERCENT;

  return { fill: `${offset}%`, inverseLabels: `${0 - offset}%` };
}
