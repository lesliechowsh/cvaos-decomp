/*
 * Port of the ROM's random number generator (src/engine/core.c:158).
 *
 * Every gameplay roll in the original comes from this 32-bit LCG, so the
 * port keeps the same recurrence instead of using Math.random().  The seed
 * lives in gEwramData.randomNumber; a new game starts it at 0 and the first
 * call already advances it.
 *
 * The original C is:
 *
 *     return gEwramData->randomNumber =
 *         (gEwramData->randomNumber >> 8) * 0x3243F6AD + 0x1B0CB175;
 *
 * C truncates the product to 32 bits; Math.imul does the same for the low
 * half, and >>> 0 turns the result back into an unsigned 32-bit value.
 */
export function createRng(seed = 0) {
  let state = seed >>> 0;
  function next() {
    state = (Math.imul(state >>> 8, 0x3243f6ad) + 0x1b0cb175) >>> 0;
    return state;
  }
  next.seed = () => state;
  return next;
}
