/**
 * sits-on.js -- one layer resting on top of another (2026-10-08, CLAUDE.md
 * decision 49, Zavian/scriptorium#5).
 *
 * The TTS Diorama Stacker can stand a layer on another layer's top instead of on
 * the ground; this is the same thing set up once here instead of by hand in TTS
 * every time. A shape carries:
 *
 *   sitsOn  the parent's SHAPE ID, or null for the ground. An id and never a name,
 *           because names repeat here and duplicates are normal (decision 22).
 *   y       an offset in WORKSPACE HEIGHT UNITS -- the same unit as `height`, so
 *           "height 2, y 1" reads as one number system and both are divided by ten
 *           for TTS together. On the ground it is the base above the ground; with
 *           a parent it is the gap above the parent's top, normally 0.
 *
 * It is something the user SETS. Nothing here infers it from the map (D3).
 */

/** True when making `childId` sit on `parentId` would close a loop (itself included). */
export function wouldLoop(shapes, childId, parentId) {
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  let at = parentId;
  for (let steps = 0; at && steps <= shapes.length; steps += 1) {
    if (at === childId) return true;
    at = byId.get(at)?.sitsOn ?? null;
  }
  return false;
}

/**
 * After loading a file: a parent that does not exist, or a chain that loops, is
 * put back on the ground rather than trusted. A hand-edited file is the only way
 * to get either, and the stacker would refuse the whole stack over one of them.
 */
export function sanitiseSitsOn(shapes) {
  const ids = new Set(shapes.map((shape) => shape.id));
  for (const shape of shapes) {
    if (shape.sitsOn && !ids.has(shape.sitsOn)) shape.sitsOn = null;
  }
  for (const shape of shapes) {
    if (shape.sitsOn && wouldLoop(shapes, shape.id, shape.sitsOn)) shape.sitsOn = null;
  }
}
