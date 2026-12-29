/**
 * edge-field.js -- where the edges are in the source art, and the vertex snap
 * that uses them.
 *
 * THIS IS DECISION D1 IN `docs/diorama-maker.md`: edge snapping, not grid
 * snapping. Battlemaps ship without a grid -- Emanuele applies the grid inside
 * TTS, after import -- so there is nothing in the image to snap to *except* the
 * art's own boundaries. Snapping to an invented lattice would actively drag
 * vertices off the coastline the user is tracing, which is worse than no snapping.
 * This is the magnetic lasso, and it is the one piece of intelligence the polygon
 * tool was always meant to have.
 *
 * ============================================================================
 * THE STAGE 4 REWRITE: A BLACK OUTLINE IS A RIDGE, NOT AN EDGE.
 * ============================================================================
 *
 * THE REPORT. "The magnetic side seems to really like greys vs blacks. Blacks are
 * outlines and should be ranked higher for magnetism." He sent a screenshot of the
 * snap indicator sitting a few pixels off the black line at the base of a wall,
 * parked on a grey-to-grey transition instead.
 *
 * He was right, and stage 3's implementation was wrong in TWO independent ways
 * that both push in that direction. Both were measured rather than assumed; the
 * numbers are in `server/tools/snap-compare.js` and the table it prints, and the
 * summary is in CLAUDE.md decision 27.
 *
 *   1. A SOBEL GRADIENT MEASURES CONTRAST ACROSS *ANY* TRANSITION, and a soft grey
 *      ramp spread over several pixels accumulates as much of it as a thin dark
 *      line does. Nothing in "gradient magnitude" knows that one of those two is
 *      the boundary a person drew and the other is interior shading.
 *
 *   2. WORSE, AND THE PART THAT PUTS THE MARK BESIDE THE LINE RATHER THAN ON IT:
 *      the gradient of a dark line peaks at its SHOULDERS, not at its centre.
 *      Luminance falls into the line and rises out of it, so the derivative is
 *      largest half-way down each flank and passes through a *minimum* on the line's
 *      darkest pixels. Snapping to maximum gradient therefore cannot land on a black
 *      outline; it lands one or two pixels to either side of it, which is exactly
 *      what the screenshot shows. This is not a tuning problem and no tolerance
 *      value fixes it.
 *
 * SO THERE ARE TWO FIELDS, AND THE INK ONE WINS.
 *
 *   `magnitude`  Sobel gradient magnitude over luminance. The general-purpose
 *                boundary field: coastlines, terrain bands, the shaded lip of a
 *                cliff. Unchanged from stage 3 and still what finds the shapes
 *                region detection is for.
 *   `ink`        A RIDGE response: how much darker a pixel is than the art a short
 *                way off on both sides, for the best of four orientations, and only
 *                where the pixel is genuinely dark in absolute terms. This peaks ON
 *                the centre of a drawn line and is zero everywhere that is merely a
 *                tonal change, however strong.
 *
 * `snapToEdge` prefers ink STRUCTURALLY rather than by weighting: if any pixel in
 * the search radius reads as ink, the snap is chosen among the ink pixels alone and
 * the gradient field is not consulted. That is what "blacks should be ranked higher"
 * means as a guarantee instead of as a number that happens to work on one map. Where
 * there is no ink -- a painted coastline, a grass-to-sand boundary -- it falls back
 * to the gradient field and behaves exactly as stage 3 did.
 *
 * THE TWO CANDIDATES THAT LOST ARE STILL HERE, in `SNAP_STRATEGIES`, because the
 * measurement is the reason for the default and a measurement you cannot re-run is
 * an anecdote. `gradient` is stage 3's behaviour and `darkness` is the obvious fix
 * (gradient magnitude weighted by how dark the pixel is), which helps and is not
 * enough -- it still cannot land on a line centre, because the pixels it is choosing
 * between are still ranked by a quantity that dips there. Nothing in the app sets
 * `strategy`; it exists so `snap-compare.js` can ask the same function all three
 * questions.
 *
 * WHAT ELSE STAYED. Points 3 to 5 below are unchanged and still load-bearing:
 *
 * 3. SCORE IS STRENGTH DISCOUNTED BY DISTANCE, not strength alone. Taking the
 *    strongest pixel in the radius means that near a wall, every vertex within
 *    the radius jumps onto the wall -- including ones the user placed deliberately
 *    just off it. Discounting by distance keeps a nearby moderate edge winning
 *    over a distant strong one, which is what "magnetic" means: it pulls, it does
 *    not teleport.
 *
 * 4. TOLERANCE IS IN IMAGE PIXELS, not screen pixels. A screen-space radius means
 *    the snap searches a huge area of the map when zoomed out and a sliver when
 *    zoomed in -- the same control doing two unrelated things. In image pixels
 *    "snap within 8 px of an edge" means the same thing at every zoom, which is
 *    the only version the user can form a model of. (Hit tolerances in
 *    interact/polygon-tool.js are screen pixels, correctly, because those are
 *    about how accurately a hand can point.)
 *
 * 5. IT CAN ALWAYS BE TURNED OFF. Tolerance 0 disables it, and holding Ctrl
 *    suspends it for one gesture. Snapping you cannot switch off is worse than no
 *    snapping, because the one vertex it refuses to let you place by hand is
 *    always the one that matters. Ctrl rather than Shift for the same reason the
 *    handout editor chose Ctrl: Shift already means "toggle selection" in this app
 *    (see the stage 2 traps in CLAUDE.md).
 *
 * EVERY THRESHOLD IN HERE IS DERIVED FROM THE IMAGE, never hard-coded as a
 * brightness or a gradient. A high-contrast inked map and a soft watercolour one
 * differ by a factor of several in absolute terms, so any constant would snap to
 * noise on one and to nothing on the other. What is constant is a FRACTION or a
 * PERCENTILE, so the sentence "the coastline and the wall outlines qualify and the
 * grass texture does not" can stay true on whatever map he loads next.
 */

import { sourcePixels, luminanceAt } from './image-data.js';

/** Snap radius in IMAGE pixels. 0 turns snapping off. */
export const DEFAULT_SNAP_TOLERANCE = 8;
export const MAX_SNAP_TOLERANCE = 40;

/**
 * Fraction of the field's own 97th-percentile magnitude a pixel must reach to
 * count as an edge. Tuned on the Fleetbreaker Castle map: at 0.18 the coastline,
 * the wall outlines and the roof ridges all qualify and the grass texture does
 * not. It is a fraction and not a magnitude precisely so that sentence can stay
 * true on a map with different contrast.
 */
const STRENGTH_FRACTION = 0.18;

/**
 * How much of the score a vertex at the edge of the search radius gives up.
 * 0 would be "strongest wins regardless of distance" (see note 3 above); 1 would
 * make a pixel at the radius worthless however strong. 0.7 keeps a strong edge
 * reachable at the far end of the radius while letting a closer one win a tie.
 */
const DISTANCE_DISCOUNT = 0.7;

/**
 * How dark a pixel has to be before it can be ink, as a PERCENTILE of the map's
 * own luminance.
 *
 * Ink is the darkest thing in hand-drawn map art by construction -- it is the line
 * the artist drew over everything else -- so the darkest few per cent of the image
 * is where it lives. A percentile rather than a brightness because a night map and
 * a parchment map have nothing in common in absolute terms, and because a *fraction
 * of the image* is what the gate is really about: the darkest 8% of a battlemap is
 * outlines, deep water and shadow, and the ridge test below throws out the latter
 * two.
 *
 * Clamped at both ends. The floor stops an unusually bright map (a pale vector map
 * with thin mid-grey lines) from gating out its own linework; the ceiling stops a
 * very dark map from declaring half its area eligible, where the ridge test would
 * then be doing all the work on its own.
 */
const DARK_PERCENTILE = 0.08;
const DARK_LIMIT_MIN = 48;
const DARK_LIMIT_MAX = 128;

/**
 * How far to either side the ridge test looks, in image pixels.
 *
 * TWO RADII, AND THAT IS THE WHOLE REASON THERE IS A LIST. At radius 2 a line four
 * or more pixels wide has both of its flanking samples still *on* the line, so the
 * response collapses to nearly zero and a thick outline reads as no outline at all.
 * At radius 4 alone a hairline gets its samples from too far away and picks up
 * whatever unrelated art is over there. Taking the best of both makes one test that
 * covers the range of line weights a 3600px battlemap actually contains.
 */
const RIDGE_RADII = [2, 4];

/**
 * The four orientations the ridge test tries: horizontal, vertical and both
 * diagonals, as (dx, dy) steps.
 *
 * A line is a ridge only ACROSS itself -- sampling along it finds more of the same
 * line and no contrast -- so the test takes the best orientation rather than an
 * average. Four is enough: a line at 22.5 degrees still reads strongly on both of
 * its neighbouring orientations, and the response falls off as the cosine rather
 * than as a cliff.
 */
const RIDGE_DIRECTIONS = [
  [1, 0],
  [0, 1],
  [1, 1],
  [1, -1],
];

/**
 * Fraction of the ink field's own 97th percentile a pixel must reach to count as
 * ink, and an absolute floor beneath which nothing does.
 *
 * The fraction is the same adaptive idea as `STRENGTH_FRACTION`. The floor exists
 * because a percentile of a field that is almost entirely zero is a percentile of
 * noise: on a map with no linework at all, the ink field's non-zero values are
 * single-digit ridge responses in the dithering, and without the floor the "ink
 * wins" rule would fire on them and drag vertices onto specks. With the floor, a
 * map with no ink simply has no ink and the gradient path handles everything.
 */
const INK_FRACTION = 0.18;
const INK_FLOOR = 10;

/**
 * How much darkness is allowed to multiply a gradient score in the `darkness`
 * candidate. Only used by the measurement; see `SNAP_STRATEGIES`.
 */
const DARKNESS_BOOST = 1.5;

/** @type {WeakMap<Object, Object>} */
const cache = new WeakMap();

/**
 * Builds -- or returns -- the edge fields for a source map.
 *
 * SYNCHRONOUS AND CACHED. On the benchmark map this is about a second cold --
 * measured at 994 ms including the 72 MB `getImageData` the first caller pays for --
 * once, on the first snap of a session. The ink pass roughly doubled what stage 3
 * cost; a snap itself is unchanged at about 0.1 ms even at the largest tolerance the
 * UI allows, because the search is still a small square of pixels. A worker would keep the frame alive during
 * it and would also mean the first snap silently does not snap while the field is
 * still building, which is the kind of "sometimes it works" that makes a feature
 * feel broken. Callers that care warm it when the map loads; see
 * `diorama.js`'s `warmDetection`.
 *
 * MEMORY: two bytes per pixel, 36 MB on the benchmark map, on top of the 72 MB of
 * RGBA that `image-data.js` already keeps. Both are per-map and both are dropped
 * with the map, because both are keyed in a WeakMap on the SourceMap object.
 * `data` here is a reference to that same RGBA array, not a copy -- the snap needs
 * per-pixel darkness over a region at most 81 px square, which is cheap to read
 * directly and not worth a third full-size array.
 *
 * @param {Object} source A SourceMap.
 * @returns {{width: number, height: number, magnitude: Uint8Array, minStrength: number,
 *            ink: Uint8Array, inkMinStrength: number, darkLimit: number,
 *            data: Uint8ClampedArray}}
 */
export function edgeField(source) {
  const cached = cache.get(source);
  if (cached) return cached;

  const { width, height, data } = sourcePixels(source);

  // Luminance first, as its own pass, and NOT retained. Computing it inside the
  // Sobel loop would recompute every pixel's luminance nine times; keeping it
  // afterwards would be a third full-size array for the sake of a lookup the snap
  // can do from `data` over the handful of pixels it actually reads.
  const luma = new Uint8ClampedArray(width * height);
  for (let i = 0, p = 0; i < luma.length; i += 1, p += 4) luma[i] = luminanceAt(data, p);

  const magnitude = sobelMagnitude(luma, width, height);
  const darkLimit = deriveDarkLimit(luma);
  const ink = inkRidge(luma, width, height, darkLimit);

  const field = {
    width,
    height,
    magnitude,
    minStrength: deriveThreshold(magnitude, STRENGTH_FRACTION, 6),
    ink,
    inkMinStrength: deriveThreshold(ink, INK_FRACTION, INK_FLOOR),
    darkLimit,
    data,
  };
  cache.set(source, field);
  return field;
}

/** True when `edgeField` would return without doing the work. */
export function edgeFieldReady(source) {
  return Boolean(source) && cache.has(source);
}

/**
 * Sobel gradient magnitude over luminance, one byte per pixel.
 *
 * Sobel rather than a plain difference because a 3x3 kernel averages across the
 * direction of the edge, which is what stops one noisy pixel of grass reading as a
 * boundary. One byte rather than a float: the value is only ever compared against
 * other values in the same field and against a threshold, so eight bits is all the
 * decision can use.
 *
 * The one-pixel border is left at 0: a 3x3 kernel has no room there. It is also the
 * transparent margin at export (invariant 2 in export/layer-png.js), so there is
 * nothing there worth snapping to.
 */
function sobelMagnitude(luma, width, height) {
  const magnitude = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const i = row + x;
      const tl = luma[i - width - 1];
      const t = luma[i - width];
      const tr = luma[i - width + 1];
      const l = luma[i - 1];
      const r = luma[i + 1];
      const bl = luma[i + width - 1];
      const b = luma[i + width];
      const br = luma[i + width + 1];
      const gx = tr + 2 * r + br - tl - 2 * l - bl;
      const gy = bl + 2 * b + br - tl - 2 * t - tr;
      // /4 brings a full-contrast edge (0 to 255 across the kernel) to about 255
      // rather than to 1020, so the byte is used across its whole range instead of
      // clamping every real edge to saturation and losing the ability to rank them.
      const value = Math.hypot(gx, gy) / 4;
      magnitude[i] = value > 255 ? 255 : value;
    }
  }
  return magnitude;
}

/**
 * How much darker each pixel is than the art a short way off on both sides -- the
 * ink field, and the reason the snap can now land on an outline.
 *
 * FOR EACH DARK PIXEL, for each orientation and each radius, the response is
 * `min(flankA, flankB) - centre`: positive only when the pixel is darker than the
 * art on BOTH sides, which is what distinguishes a line from the dark half of an
 * ordinary boundary. A coastline's dark shoreline band scores zero here no matter
 * how strong its gradient, because one side of it is the sea and the sea is not
 * lighter than the band. `min` and not the mean, for the same reason: a mean lets
 * one bright flank carry a pixel that is merely on the edge of a dark area.
 *
 * The peak is ON the darkest pixel of the line, which is the whole point -- a
 * gradient peaks on the flanks and dips here (see the header).
 *
 * ONLY DARK PIXELS ARE CONSIDERED. Without the gate, the test would find *light*
 * lines as negative responses and, more importantly, the symmetric structure of any
 * thin feature -- a pale path, a rope, a highlight on a roof -- would rank
 * alongside the black linework it exists to prefer. "Blacks are outlines" is the
 * report, and darkness is the part of it that makes the preference specific rather
 * than a general thin-feature detector.
 */
function inkRidge(luma, width, height, darkLimit) {
  const ink = new Uint8Array(width * height);
  const margin = Math.max(...RIDGE_RADII);
  for (let y = margin; y < height - margin; y += 1) {
    const row = y * width;
    for (let x = margin; x < width - margin; x += 1) {
      const i = row + x;
      const centre = luma[i];
      if (centre > darkLimit) continue;
      let best = 0;
      for (const [dx, dy] of RIDGE_DIRECTIONS) {
        const step = dy * width + dx;
        for (const radius of RIDGE_RADII) {
          const offset = step * radius;
          const a = luma[i - offset];
          const b = luma[i + offset];
          const response = (a < b ? a : b) - centre;
          if (response > best) best = response;
        }
      }
      ink[i] = best > 255 ? 255 : best;
    }
  }
  return ink;
}

/**
 * The 97th percentile of a field's non-zero values, scaled by `fraction`, never
 * below `floor`.
 *
 * A percentile rather than the maximum: the maximum is one pixel and is routinely
 * some piece of black line art or a text label, so scaling off it makes the
 * threshold hostage to a single outlier. A 256-bin histogram is exact here because
 * the values *are* bytes -- no bucketing error to reason about.
 *
 * Zeros are excluded because most of a battlemap is flat colour, so including them
 * would put the 97th percentile inside the noise floor on any map with a large
 * plain region -- which is every map with water on it. For the ink field the zeros
 * are the overwhelming majority (everything that is not dark, plus everything dark
 * that is not a line), so excluding them matters even more there.
 */
function deriveThreshold(field, fraction, floor) {
  const histogram = new Uint32Array(256);
  let counted = 0;
  for (let i = 0; i < field.length; i += 1) {
    const value = field[i];
    if (value === 0) continue;
    histogram[value] += 1;
    counted += 1;
  }
  // A field with nothing in it says so, rather than deriving a threshold from
  // noise: 256 is above every possible byte, so nothing can qualify.
  if (counted === 0) return 256;
  const target = counted * 0.97;
  let seen = 0;
  for (let value = 0; value < 256; value += 1) {
    seen += histogram[value];
    if (seen >= target) return Math.max(floor, value * fraction);
  }
  return 256;
}

/**
 * The luminance below which a pixel is dark enough to be ink: the
 * `DARK_PERCENTILE` of the map's own luminance, clamped.
 *
 * Every pixel counts here, zeros included, because this is a question about the
 * image's tonal distribution rather than about a sparse response field.
 */
function deriveDarkLimit(luma) {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < luma.length; i += 1) histogram[luma[i]] += 1;
  const target = luma.length * DARK_PERCENTILE;
  let seen = 0;
  for (let value = 0; value < 256; value += 1) {
    seen += histogram[value];
    if (seen >= target) return Math.min(DARK_LIMIT_MAX, Math.max(DARK_LIMIT_MIN, value));
  }
  return DARK_LIMIT_MAX;
}

/**
 * The three ways of scoring a candidate pixel that were measured against each
 * other, keyed by name. `ridge` is the default and the winner; the other two are
 * kept so `server/tools/snap-compare.js` can re-run the comparison.
 *
 * Each entry answers, for one pixel: is this pixel a candidate at all, and how good
 * is it? `strength` is compared only against other candidates in the same search,
 * so the scales need not agree between strategies.
 */
export const SNAP_STRATEGIES = {
  /**
   * STAGE 3'S BEHAVIOUR, and the one Emanuele reported. Gradient magnitude alone,
   * which cannot land on a dark line's centre because the gradient dips there.
   */
  gradient: {
    label: 'gradient magnitude (stage 3)',
    candidate(field, index) {
      const strength = field.magnitude[index];
      return strength >= field.minStrength ? { strength, kind: 'gradient' } : null;
    },
  },

  /**
   * THE OBVIOUS FIX: gradient magnitude weighted by how dark the pixel is. It does
   * move the snap towards linework and it is not enough, because the quantity being
   * ranked still has a minimum on the line itself -- so it lands on the darker
   * shoulder rather than on the line. Measured, not assumed.
   */
  darkness: {
    label: 'gradient magnitude x darkness',
    candidate(field, index) {
      const strength = field.magnitude[index];
      if (strength < field.minStrength) return null;
      const darkness = 1 - luminanceAt(field.data, index * 4) / 255;
      return { strength: strength * (1 + DARKNESS_BOOST * darkness), kind: 'gradient' };
    },
  },

  /**
   * THE WINNER. Ink is preferred structurally: `snapToEdge` runs this once looking
   * for ink and, only if it found none in the radius, again taking gradient
   * candidates. So an outline anywhere in reach beats every grey transition in
   * reach, and the landing point is the line's darkest pixel rather than its flank.
   */
  ridge: {
    label: 'ink ridge centre, falling back to gradient',
    twoPass: true,
    candidate(field, index, pass) {
      if (pass === 'ink') {
        const strength = field.ink[index];
        return strength >= field.inkMinStrength ? { strength, kind: 'ink' } : null;
      }
      const strength = field.magnitude[index];
      return strength >= field.minStrength ? { strength, kind: 'gradient' } : null;
    },
  },
};

export const DEFAULT_SNAP_STRATEGY = 'ridge';

/**
 * The best edge pixel near `point`, or null when there is nothing worth snapping
 * to -- in which case the caller keeps the point the user actually indicated.
 *
 * RETURNS PIXEL CENTRES (integer + 0.5). A vertex on an integer coordinate sits on
 * the corner between four pixels, so "the vertex is on the edge pixel" and "the
 * exporter fills that pixel" can disagree by one. Half-pixel coordinates are what
 * the rest of this workspace means by a pixel's position.
 *
 * @param {Object} field From `edgeField`.
 * @param {{x: number, y: number}} point Image space.
 * @param {number} tolerance Image pixels. <= 0 returns null.
 * @param {string} [strategy] A key of `SNAP_STRATEGIES`. Only the measurement
 *   passes this; the app takes the default.
 * @returns {?{x: number, y: number, strength: number, distance: number, kind: string}}
 */
export function snapToEdge(field, point, tolerance, strategy = DEFAULT_SNAP_STRATEGY) {
  if (!field || !(tolerance > 0)) return null;
  const rule = SNAP_STRATEGIES[strategy];
  if (!rule) throw new Error(`Unknown snap strategy: ${strategy}`);

  // Ink first and gradient only as a fallback, which is what makes "black outlines
  // win" a guarantee rather than a weighting that happens to come out right. A
  // single pass with ink scored higher would still let a very strong grey transition
  // outrank a faint outline; two passes cannot.
  if (rule.twoPass) {
    return search(field, point, tolerance, rule, 'ink') ?? search(field, point, tolerance, rule, 'gradient');
  }
  return search(field, point, tolerance, rule, 'only');
}

function search(field, point, tolerance, rule, pass) {
  const { width, height } = field;
  const radius = Math.min(MAX_SNAP_TOLERANCE, Math.round(tolerance));
  const cx = Math.round(point.x - 0.5);
  const cy = Math.round(point.y - 0.5);

  let best = null;
  let bestScore = 0;

  const minX = Math.max(0, cx - radius);
  const maxX = Math.min(width - 1, cx + radius);
  const minY = Math.max(0, cy - radius);
  const maxY = Math.min(height - 1, cy + radius);

  for (let y = minY; y <= maxY; y += 1) {
    const row = y * width;
    const dy = y - cy;
    for (let x = minX; x <= maxX; x += 1) {
      const dx = x - cx;
      const distance = Math.hypot(dx, dy);
      if (distance > radius) continue;
      const candidate = rule.candidate(field, row + x, pass);
      if (!candidate) continue;
      const score = candidate.strength * (1 - DISTANCE_DISCOUNT * (distance / radius));
      if (score > bestScore) {
        bestScore = score;
        best = { x: x + 0.5, y: y + 0.5, strength: candidate.strength, distance, kind: candidate.kind };
      }
    }
  }

  return best;
}

/**
 * Gradient magnitude at an image point. Used by the test harness, which needs to
 * ask "did that vertex land on an edge?" about the same field the tool used rather
 * than about a second implementation of it.
 */
export function strengthAt(field, point) {
  return sampleAt(field, point, 'magnitude');
}

/**
 * Ink response at an image point -- "is this pixel the centre of a drawn line?".
 * The harness's version of the question Emanuele asked of the screenshot.
 */
export function inkAt(field, point) {
  return sampleAt(field, point, 'ink');
}

/** Luminance at an image point, 0-255. The harness asks "is it actually black?". */
export function lumaAt(field, point) {
  const index = pixelIndex(field, point);
  return index === null ? 255 : luminanceAt(field.data, index * 4);
}

function sampleAt(field, point, which) {
  const index = pixelIndex(field, point);
  return index === null ? 0 : field[which][index];
}

function pixelIndex(field, point) {
  const x = Math.round(point.x - 0.5);
  const y = Math.round(point.y - 0.5);
  if (!field || x < 0 || y < 0 || x >= field.width || y >= field.height) return null;
  return y * field.width + x;
}
