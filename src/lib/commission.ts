/**
 * Deterministic commission arithmetic.
 *
 * Commission must never be calculated by an AI model. All money is handled
 * as integer pence and rates as percentages with up to two decimal places,
 * which are converted to integer basis points (1% = 100bp) so that the
 * calculation is exact integer arithmetic with a single, explicit rounding
 * step (round half up to the nearest penny).
 *
 * Milestone 1 only uses this for clearly labelled demo estimates. The same
 * rule is mirrored in the database (see the commission_records migration),
 * so the application and database always agree.
 */

export const MAX_COMMISSION_RATE = 50;

/** Convert a percentage (e.g. 7.5) to integer basis points (750). */
export function percentToBasisPoints(percent: number): number {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new RangeError(`Commission rate must be between 0 and 100, received ${percent}`);
  }
  const bp = Math.round(percent * 100);
  if (Math.abs(bp - percent * 100) > 1e-6) {
    throw new RangeError("Commission rate supports at most two decimal places");
  }
  return bp;
}

/**
 * Calculate commission in pence for a confirmed sale amount in pence.
 * Rounds half up to the nearest penny.
 */
export function calculateCommissionPence(saleAmountPence: number, ratePercent: number): number {
  if (!Number.isSafeInteger(saleAmountPence) || saleAmountPence < 0) {
    throw new RangeError("Sale amount must be a non-negative whole number of pence");
  }
  const bp = percentToBasisPoints(ratePercent);
  const numerator = saleAmountPence * bp;
  // Integer division by 10,000 with round-half-up.
  return Math.floor((numerator + 5_000) / 10_000);
}
