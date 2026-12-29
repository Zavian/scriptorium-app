/**
 * elevation.js -- where each layer's base and top end up, in workspace height
 * units (CLAUDE.md decisions 49 and 54).
 *
 * The same sum the TTS Diorama Stacker does: on the ground the base is `y`; on a
 * parent it is the parent's top plus `y`. The shadows and the 3D preview both ask
 * here, so they cannot disagree about the stack.
 *
 * @param {Array<Object>} shapes
 * @returns {Map<string, {base: number, top: number}>}
 */
export function elevations(shapes) {
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  const found = new Map();
  const resolve = (shape, depth) => {
    const known = found.get(shape.id);
    if (known) return known;
    // `sanitiseSitsOn` refuses loops; the depth guard only stops a hang if one gets past it.
    const parent = depth < shapes.length ? byId.get(shape.sitsOn) : null;
    const base = (parent ? resolve(parent, depth + 1).top : 0) + (shape.y ?? 0);
    const at = { base, top: base + shape.height };
    found.set(shape.id, at);
    return at;
  };
  for (const shape of shapes) resolve(shape, 0);
  return found;
}
