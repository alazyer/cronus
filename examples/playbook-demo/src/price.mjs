// Intentionally buggy starting implementation for the playbook demo:
// uses floating-point multiplication (19.99 * 100 -> 1998.9999999999998)
// and forgets to reject negative or >2 decimal inputs.
export function parsePriceCents(input) {
  return Math.floor(Number(input) * 100)
}
