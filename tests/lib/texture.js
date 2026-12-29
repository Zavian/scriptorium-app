/**
 * texture.js -- the primitives the paper and overlay textures are built from.
 *
 * WHY THIS EXISTS. `make-textures.js` draws nine papers and ten overlays, and
 * every one of them is some arrangement of the same half-dozen ideas: seeded
 * noise, several octaves of it, a blur, a jittered line, a soft blob. Those
 * belong in one place both so the recipes read as recipes -- "fibre is
 * anisotropic noise, foxing is clustered blobs" -- and so that improving the
 * blur improves every texture at once.
 *
 * EVERY GENERATOR IS SEEDED AND DETERMINISTIC. Re-running the tool must produce
 * byte-identical PNGs, otherwise the project's own files change on every run and
 * a texture tweak cannot be told from noise in a diff. `Math.random` is never
 * used here; `rng(seed)` is.
 *
 * A `Field` is a single-channel float image, nominally 0..1 but not clamped
 * until something asks for bytes. Keeping the intermediate values unclamped is
 * what lets a crease be built as "darken by this much, then lighten by that
 * much" without each step crushing the last one's headroom.
 */

// --- numbers ---------------------------------------------------------------

/** Mulberry32: 32 bits of state, good enough for texture noise, four lines. */
export function rng(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;

/** Hermite ease between two edges. The workhorse for every soft falloff here. */
export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// --- noise -----------------------------------------------------------------

/**
 * Value noise on an integer lattice, bilinearly interpolated and smoothstepped.
 *
 * WHY VALUE NOISE AND NOT PERLIN. Paper grain has no directional structure to
 * preserve, and value noise's slight axis-aligned bias is invisible once three
 * or more octaves are summed. It is also half the arithmetic, which matters at
 * nineteen textures times six octaves times 1.4 megapixels.
 *
 * @param {number} seed
 * @returns {(x: number, y: number) => number} 0..1
 */
export function valueNoise(seed) {
  // A hash rather than a stored lattice: the textures sample well past any
  // sensible table size once domain warping moves the coordinates around.
  const salt = (seed * 0x9e3779b1) >>> 0;
  function hash(ix, iy) {
    let h = (Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x85ebca6b) ^ salt) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2545f491) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  return function sample(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const n00 = hash(ix, iy);
    const n10 = hash(ix + 1, iy);
    const n01 = hash(ix, iy + 1);
    const n11 = hash(ix + 1, iy + 1);
    return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
  };
}

/**
 * Fractal sum of a noise function.
 *
 * @param {(x: number, y: number) => number} noise
 * @param {{octaves?: number, lacunarity?: number, gain?: number}} [options]
 * @returns {(x: number, y: number) => number} 0..1, normalised by total weight
 */
export function fbm(noise, { octaves = 5, lacunarity = 2, gain = 0.5 } = {}) {
  return function sample(x, y) {
    let sum = 0;
    let weight = 0;
    let amplitude = 1;
    let frequency = 1;
    for (let i = 0; i < octaves; i += 1) {
      sum += amplitude * noise(x * frequency, y * frequency);
      weight += amplitude;
      amplitude *= gain;
      frequency *= lacunarity;
    }
    return sum / weight;
  };
}

// --- fields ----------------------------------------------------------------

/** A single-channel float image. */
export class Field {
  constructor(width, height, fill = 0) {
    this.width = width;
    this.height = height;
    this.data = new Float32Array(width * height).fill(fill);
  }

  get(x, y) {
    return this.data[y * this.width + x];
  }

  set(x, y, value) {
    this.data[y * this.width + x] = value;
  }

  /** `fn(x, y, current) -> value`, in place. */
  fill(fn) {
    const { width, height, data } = this;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        data[i] = fn(x, y, data[i]);
      }
    }
    return this;
  }

  map(fn) {
    const { data } = this;
    for (let i = 0; i < data.length; i += 1) data[i] = fn(data[i]);
    return this;
  }

  /** Stretches the field so its own min and max land on `lo` and `hi`. */
  normalise(lo = 0, hi = 1) {
    const { data } = this;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < data.length; i += 1) {
      if (data[i] < min) min = data[i];
      if (data[i] > max) max = data[i];
    }
    const span = max - min || 1;
    for (let i = 0; i < data.length; i += 1) data[i] = lo + ((data[i] - min) / span) * (hi - lo);
    return this;
  }

  /**
   * Three box passes, which is a close enough Gaussian for texture work and is
   * O(n) in the radius rather than O(n·r). Separable: rows then columns.
   */
  blur(radius) {
    if (radius < 0.5) return this;
    const r = Math.max(1, Math.round(radius / 1.4)); // three boxes ≈ 1.4× the box radius
    for (let pass = 0; pass < 3; pass += 1) {
      boxBlurAxis(this, r, true);
      boxBlurAxis(this, r, false);
    }
    return this;
  }

  clone() {
    const copy = new Field(this.width, this.height);
    copy.data.set(this.data);
    return copy;
  }
}

function boxBlurAxis(field, radius, horizontal) {
  const { width, height, data } = field;
  const outer = horizontal ? height : width;
  const inner = horizontal ? width : height;
  const step = horizontal ? 1 : width;
  const line = new Float32Array(inner);
  const window = radius * 2 + 1;
  for (let o = 0; o < outer; o += 1) {
    const base = horizontal ? o * width : o;
    for (let i = 0; i < inner; i += 1) line[i] = data[base + i * step];
    // Edges clamp rather than wrap: these textures are not tiled, and wrapping
    // would drag the opposite edge's value across the margin.
    let sum = line[0] * (radius + 1);
    for (let i = 1; i <= radius; i += 1) sum += line[Math.min(i, inner - 1)];
    for (let i = 0; i < inner; i += 1) {
      data[base + i * step] = sum / window;
      sum += line[Math.min(i + radius + 1, inner - 1)] - line[Math.max(i - radius, 0)];
    }
  }
}

// --- marks -----------------------------------------------------------------

/**
 * Adds a soft disc. `feather` is the fraction of the radius spent fading out,
 * so 1 is a Gaussian-ish dab and 0.05 is a hard dot with an anti-aliased edge.
 */
export function disc(field, cx, cy, radius, amount, feather = 0.5) {
  const x0 = Math.max(0, Math.floor(cx - radius));
  const x1 = Math.min(field.width - 1, Math.ceil(cx + radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const y1 = Math.min(field.height - 1, Math.ceil(cy + radius));
  const inner = radius * (1 - feather);
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const d = Math.hypot(x - cx, y - cy);
      const t = 1 - smoothstep(inner, radius, d);
      if (t > 0) field.data[y * field.width + x] += amount * t;
    }
  }
}

/**
 * Adds a soft-edged line along a polyline, by stamping discs close enough
 * together to overlap and then taking the MAXIMUM rather than the sum.
 *
 * The maximum is the point: summing overlapping dabs makes the line brighter
 * wherever the stamps bunch up, which on a hand-jittered path is everywhere the
 * path turns -- a crease that is darker at its wobbles reads as a chain of
 * blobs rather than as a line.
 *
 * @param {Field} field
 * @param {Array<{x: number, y: number, w?: number}>} points `w` scales `amount`
 *   locally, so a crease can fade along its length.
 */
export function strokePath(field, points, radius, amount, feather = 0.8) {
  const stamp = new Field(field.width, field.height);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(length / Math.max(0.5, radius * 0.25)));
    for (let s = 0; s <= steps; s += 1) {
      const t = s / steps;
      const w = lerp(a.w ?? 1, b.w ?? 1, t);
      if (w <= 0) continue;
      maxDisc(stamp, lerp(a.x, b.x, t), lerp(a.y, b.y, t), radius, w, feather);
    }
  }
  for (let i = 0; i < field.data.length; i += 1) field.data[i] += amount * stamp.data[i];
  return field;
}

function maxDisc(field, cx, cy, radius, amount, feather) {
  const x0 = Math.max(0, Math.floor(cx - radius));
  const x1 = Math.min(field.width - 1, Math.ceil(cx + radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const y1 = Math.min(field.height - 1, Math.ceil(cy + radius));
  const inner = radius * (1 - feather);
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const d = Math.hypot(x - cx, y - cy);
      const t = (1 - smoothstep(inner, radius, d)) * amount;
      const i = y * field.width + x;
      if (t > field.data[i]) field.data[i] = t;
    }
  }
}

/**
 * A hand-drawn-looking path between two points: a straight line with
 * low-frequency wander plus a little high-frequency tremble.
 *
 * `wander` and `tremble` are in pixels perpendicular to the line.
 */
export function jitteredLine({ from, to, wander = 6, tremble = 1, steps = 120, seed = 1 }) {
  const noise = valueNoise(seed);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;
  const points = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    // Both offsets are centred on zero so the path keeps its endpoints.
    const slow = (noise(t * 2.2, seed * 0.37) - 0.5) * 2;
    const fast = (noise(t * 26, seed * 1.91) - 0.5) * 2;
    const taper = Math.sin(Math.PI * t); // no displacement at the ends
    const offset = (slow * wander + fast * tremble) * taper;
    points.push({ x: from.x + dx * t + nx * offset, y: from.y + dy * t + ny * offset });
  }
  return points;
}

// --- output ----------------------------------------------------------------

/**
 * Packs fields into interleaved bytes.
 *
 * @param {{width: number, height: number, r: Field, g: Field, b: Field, a?: Field}} planes
 * @returns {{width: number, height: number, channels: 3|4, data: Uint8Array}}
 */
export function pack({ width, height, r, g, b, a = null }) {
  const channels = a ? 4 : 3;
  const data = new Uint8Array(width * height * channels);
  for (let i = 0, o = 0; i < width * height; i += 1) {
    data[o] = Math.round(clamp(r.data[i]) * 255);
    data[o + 1] = Math.round(clamp(g.data[i]) * 255);
    data[o + 2] = Math.round(clamp(b.data[i]) * 255);
    if (a) data[o + 3] = Math.round(clamp(a.data[i]) * 255);
    o += channels;
  }
  return { width, height, channels, data };
}

/**
 * Builds three colour fields by tinting one luminance field between two
 * colours. `#rrggbb` strings in, fields out.
 *
 * This is how nearly every paper here gets its colour: the structure is a
 * single greyscale field, and the palette is "what this paper looks like in its
 * shadows" and "what it looks like at its brightest". Keeping them separate
 * means a palette tweak never disturbs the grain.
 */
export function tint(luma, darkHex, lightHex) {
  const dark = hexToRgb(darkHex);
  const light = hexToRgb(lightHex);
  const out = [new Field(luma.width, luma.height), new Field(luma.width, luma.height), new Field(luma.width, luma.height)];
  for (let i = 0; i < luma.data.length; i += 1) {
    const t = clamp(luma.data[i]);
    out[0].data[i] = lerp(dark[0], light[0], t);
    out[1].data[i] = lerp(dark[1], light[1], t);
    out[2].data[i] = lerp(dark[2], light[2], t);
  }
  return { r: out[0], g: out[1], b: out[2] };
}

export function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
