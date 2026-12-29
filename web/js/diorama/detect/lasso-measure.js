/**
 * lasso-measure.js -- MEASUREMENT ONLY. Nothing in the app imports this.
 *
 * Same job and same posture as `detect/snap-measure.js`: the lasso's defaults are
 * supposed to be measured rather than chosen, and the only way that claim stays true
 * is if the measurement is a module somebody can re-run six months from now.
 * `server/tools/diorama-smoke.js` drives it and prints the table.
 *
 * ============================================================================
 * THE QUESTION THIS ANSWERS, AND WHY IT IS THE USEFUL ONE.
 * ============================================================================
 *
 * "Does the lasso work" is not answerable -- it works on a stroke drawn perfectly and
 * fails on a stroke drawn at random, and every real stroke is in between. The
 * answerable, and much more useful, question is:
 *
 *   HOW ROUGH CAN THE STROKE BE BEFORE THE RESULT STOPS BEING GOOD?
 *
 * That number tells the user how carefully to draw, which is the only thing they
 * actually need to know about this tool. So the measurement generates strokes of
 * RISING roughness from a known-correct boundary and scores each against it.
 *
 * ============================================================================
 * THE ROUGHNESS MODEL, AND WHY IT IS A SMOOTH RANDOM WALK ALONG THE NORMAL.
 * ============================================================================
 *
 * The obvious model -- jitter every contour point independently by up to N pixels --
 * is wrong, and wrong in the direction that flatters the tool. Independent jitter
 * averages out: a stroke that wobbles one pixel per step stays within a pixel or two
 * of the truth no matter how large N is, because consecutive errors cancel. A human
 * drawing a quick blob does not wobble per-pixel; they bulge out around one side of a
 * tower and cut across another, which is LOW-frequency error with a large amplitude.
 *
 * So: resample the true boundary to a few dozen control points, displace each along
 * its own outward normal by a smoothed random walk of amplitude `jitter`, and
 * interpolate. The result wanders inside and outside the true boundary by up to
 * `jitter` pixels over spans of hundreds of pixels, which is what a rough blob looks
 * like. `jitter` is then a number with a plain meaning: HOW FAR THE STROKE STRAYS
 * FROM THE TRUTH, in map pixels.
 *
 * SEEDED, so a run is reproducible and a regression is a regression rather than a
 * different random stroke. Sweeping several seeds per jitter level is what stops a
 * single lucky or unlucky stroke being reported as a property of the tool.
 */

import { traceMaskToPolygon } from './region.js';

/**
 * Loads a hand-cut reference layer's alpha channel as a mask.
 *
 * COARSENED BY `step`, because nothing downstream needs full resolution. An 18
 * megapixel `getImageData` is 72 MB and the sweep below needs several of them; at
 * step 4 the mask is a megapixel, the IoU is unchanged to three decimal places (the
 * same argument section 14 of the harness already makes), and the whole sweep fits
 * comfortably in memory.
 *
 * @param {string} url e.g. '/reference/just_ground.png'
 * @param {number} width Source map width, which the layer shares by convention.
 * @param {number} height
 * @param {number} [step]
 * @returns {Promise<{mask: Uint8Array, width: number, height: number, step: number, area: number}>}
 */
export async function loadTruthMask(url, width, height, step = 4) {
  const image = await new Promise((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error(`could not load ${url}`));
    element.src = url;
  });

  const w = Math.floor(width / step);
  const h = Math.floor(height / step);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // Smoothing off: this is a binary mask, and a bilinear downsample would turn its
  // edge into a ramp whose threshold then decides the area. Nearest-neighbour makes
  // the coarse mask a genuine subsample of the fine one.
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(image, 0, 0, w, h);

  const data = ctx.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  let area = 0;
  for (let i = 0; i < mask.length; i += 1) {
    mask[i] = data[i * 4 + 3] > 127 ? 1 : 0;
    area += mask[i];
  }
  return { mask, width: w, height: h, step, area };
}

/**
 * The true boundary of a reference mask, in FULL-RESOLUTION image space.
 *
 * Via the app's own contour tracer, deliberately -- the ground truth here is the
 * hand-cut PNG, and tracing it with the same walk the detector uses means the
 * comparison is between two polygons produced the same way, so a difference is a
 * difference in the detection rather than in two contour conventions.
 */
export function truthOutline(truth, vertexBudget = 400) {
  const traced = traceMaskToPolygon(truth.mask, truth.width, truth.height, vertexBudget);
  if (traced.error) return null;
  return traced.points.map((point) => ({ x: point.x * truth.step, y: point.y * truth.step }));
}

/**
 * A deterministic PRNG. Mulberry32: eight lines, uniform enough for this, and
 * reproducible across machines in a way `Math.random` is not.
 */
function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A rough freehand stroke around `outline`, straying up to `jitter` pixels from it.
 *
 * @param {Array<{x: number, y: number}>} outline The true boundary.
 * @param {Object} options
 * @param {number} options.jitter Maximum stray, in image pixels.
 * @param {number} [options.controls] Control points. Fewer means lower-frequency,
 *   longer-wavelength error, which is what a fast drag produces. 28 puts a bulge
 *   every few hundred pixels on a coastline this size.
 * @param {number} [options.seed]
 * @param {number} [options.bias] Pushes the whole stroke outward (positive) or inward
 *   (negative) as a fraction of `jitter`. 0 means it wanders both ways equally, which
 *   is the honest default; the sweep also runs a +1 bias, because "draw generously
 *   around it" is the advice a user is most likely to follow and it is worth knowing
 *   whether it helps.
 */
export function roughStroke(outline, { jitter, controls = 28, seed = 1, bias = 0 }) {
  if (!outline || outline.length < 8) return [];
  const random = rng(seed);
  const resampled = resample(outline, controls);

  // A smoothed random walk rather than independent draws per control point: see the
  // header. The walk is wrapped circularly, so the stroke closes without a step at
  // the join -- a visible kink there would be an artefact of the generator rather
  // than a property of rough strokes.
  const walk = new Float64Array(controls);
  let value = 0;
  for (let i = 0; i < controls; i += 1) {
    value += (random() - 0.5) * 0.9;
    walk[i] = value;
  }
  // Remove the drift so the walk ends where it began, then normalise to +-1.
  for (let i = 0; i < controls; i += 1) walk[i] -= (walk[controls - 1] * i) / (controls - 1);
  let peak = 0;
  for (let i = 0; i < controls; i += 1) peak = Math.max(peak, Math.abs(walk[i]));
  if (peak === 0) peak = 1;

  const displaced = resampled.map((point, i) => {
    const normal = outwardNormal(resampled, i);
    const amount = (walk[i] / peak + bias) * jitter;
    return { x: point.x + normal.x * amount, y: point.y + normal.y * amount };
  });

  // Interpolated back up, so the stroke the tool sees is a polyline of the density a
  // real pointer produces rather than 28 long straight runs. The rasteriser does not
  // care, but the stroke is also DRAWN on screen, and a 28-point blob looks like a
  // polygon rather than like a freehand stroke.
  return resample(closeRing(displaced), controls * 6);
}

function closeRing(points) {
  return points.length > 0 ? [...points, points[0]] : points;
}

/** `count` points spaced evenly by arc length along an open polyline. */
function resample(points, count) {
  const lengths = [0];
  for (let i = 1; i < points.length; i += 1) {
    lengths.push(lengths[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  }
  const total = lengths[lengths.length - 1];
  if (!(total > 0)) return points.slice(0, count);

  const out = [];
  let cursor = 1;
  for (let i = 0; i < count; i += 1) {
    const target = (total * i) / count;
    while (cursor < lengths.length - 1 && lengths[cursor] < target) cursor += 1;
    const before = lengths[cursor - 1];
    const span = lengths[cursor] - before;
    const t = span > 0 ? (target - before) / span : 0;
    out.push({
      x: points[cursor - 1].x + (points[cursor].x - points[cursor - 1].x) * t,
      y: points[cursor - 1].y + (points[cursor].y - points[cursor - 1].y) * t,
    });
  }
  return out;
}

/**
 * The outward normal at point `i` of a closed ring.
 *
 * Outward is decided by the ring's signed area, not assumed: the contour tracer's
 * winding depends on where the trace started, and getting it backwards would make a
 * positive `bias` pull the stroke INTO the region, which would silently invert the
 * most interesting row of the table.
 */
function outwardNormal(ring, i) {
  const previous = ring[(i - 1 + ring.length) % ring.length];
  const next = ring[(i + 1) % ring.length];
  const dx = next.x - previous.x;
  const dy = next.y - previous.y;
  const length = Math.hypot(dx, dy) || 1;
  const sign = signedArea(ring) > 0 ? 1 : -1;
  return { x: (dy / length) * sign, y: (-dx / length) * sign };
}

function signedArea(ring) {
  let total = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    total += a.x * b.y - b.x * a.y;
  }
  return total / 2;
}

/**
 * Intersection over union of a polygon against a reference mask.
 *
 * The polygon is rasterised at the mask's own coarse resolution, so one small canvas
 * and one `getImageData` answer the whole question. Recall and precision come back
 * alongside IoU because one number hides which way a result is wrong, and "it covers
 * the region but spills past it" and "it misses a third of the region" need different
 * fixes -- the same reasoning as section 14 of the harness.
 */
export function scoreAgainstTruth(points, truth) {
  if (!points || points.length < 3) return { iou: 0, recall: 0, precision: 0, area: 0 };
  const canvas = document.createElement('canvas');
  canvas.width = truth.width;
  canvas.height = truth.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.scale(1 / truth.step, 1 / truth.step);
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
  ctx.fill();

  const data = ctx.getImageData(0, 0, truth.width, truth.height).data;
  let intersection = 0;
  let union = 0;
  let mine = 0;
  for (let i = 0; i < truth.mask.length; i += 1) {
    const inMine = data[i * 4 + 3] > 127 ? 1 : 0;
    const inTruth = truth.mask[i];
    mine += inMine;
    if (inMine && inTruth) intersection += 1;
    if (inMine || inTruth) union += 1;
  }
  return {
    iou: union ? intersection / union : 0,
    recall: truth.area ? intersection / truth.area : 0,
    precision: mine ? intersection / mine : 0,
    area: mine,
  };
}

/**
 * The CEILING a bounded approach can reach with a given stroke — ON RECALL.
 *
 * ============================================================================
 * THE MOST IMPORTANT NUMBER IN THIS FILE, AND THE ONE EASIEST TO GET WRONG.
 * ============================================================================
 *
 * The stroke bounds the search, so if it cuts across the target, the part it cut off
 * is outside the dilated bound and no amount of cleverness in the classifier or the
 * refinement can recover it. Reporting that limit next to the achieved score is what
 * separates two failures that look identical in one column — "the detector is bad"
 * and "the stroke did not contain the thing" — and only the first is a reason to
 * change any code.
 *
 * READ THE RECALL, NOT THE IoU, and this is a correction of the first version of this
 * function, which returned IoU and called it an upper bound. It is not one. The result
 * is a SUBSET of the bound, so its intersection with the truth cannot exceed the
 * bound's — but neither can its union, and the bound is a fat blob covering the whole
 * stroke plus a ring around it, most of which the result correctly excludes. A subset
 * therefore out-scores its superset on IoU routinely, and the check built on that
 * reasoning failed against working code on every row of the architectural truth.
 *
 * RECALL is what containment actually bounds: every truth pixel the result finds is a
 * truth pixel inside the bound, so `recall(result) <= recall(bound)` always. The `iou`
 * field is still returned because it is a useful thing to look at — it says how
 * generously the stroke was drawn — but it is not a ceiling and nothing should treat
 * it as one.
 */
export function boundCeiling(stroke, truth, slack) {
  if (!stroke || stroke.length < 3) return { iou: 0 };
  const canvas = document.createElement('canvas');
  canvas.width = truth.width;
  canvas.height = truth.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.scale(1 / truth.step, 1 / truth.step);
  ctx.beginPath();
  ctx.moveTo(stroke[0].x, stroke[0].y);
  for (let i = 1; i < stroke.length; i += 1) ctx.lineTo(stroke[i].x, stroke[i].y);
  ctx.closePath();
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = slack * 2;
  ctx.strokeStyle = '#fff';
  ctx.stroke();

  const data = ctx.getImageData(0, 0, truth.width, truth.height).data;
  let intersection = 0;
  let union = 0;
  for (let i = 0; i < truth.mask.length; i += 1) {
    const inBound = data[i * 4 + 3] > 127 ? 1 : 0;
    if (inBound && truth.mask[i]) intersection += 1;
    if (inBound || truth.mask[i]) union += 1;
  }
  return { iou: union ? intersection / union : 0, recall: truth.area ? intersection / truth.area : 0 };
}

/** Mean of a list, as a convenience for the sweep's several-seeds-per-level rows. */
export function mean(values) {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}
