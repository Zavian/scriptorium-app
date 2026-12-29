/**
 * motion.js -- things that move in code. What moves in CSS is in css/motion.css. With
 * "reduce motion" on in Windows everything here is over at once.
 */

export const isStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Fast away and slow to stop, the same as --ease in the CSS. */
const settle = (t) => 1 - (1 - t) ** 4;

/**
 * Calls `step` with 0 to 1 until it is there.
 * @returns {() => void} Stops it where it is.
 */
export function animate(ms, step) {
  if (isStill()) {
    step(1);
    return () => {};
  }
  const begun = performance.now();
  let frame = requestAnimationFrame(function next(now) {
    const t = Math.min(1, Math.max(0, (now - begun) / ms));
    frame = t < 1 ? requestAnimationFrame(next) : null;
    step(t < 1 ? settle(t) : 1);
  });
  return () => frame && cancelAnimationFrame(frame);
}
