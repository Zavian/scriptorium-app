/**
 * region.js -- click a region of the battlemap, get an editable polygon.
 *
 * WHAT THIS IS FOR, AND WHAT IT IS NOT FOR. `docs/diorama-maker.md` turns on one
 * observation and this module is only half of it: **the shapes that are hard to
 * draw are easy to detect, and the shapes that are hard to detect are easy to
 * draw.** Coastlines, terrain boundaries, the line between grass and dirt --
 * irregular, enormous, miserable to trace by hand, and trivially separable by
 * colour. That is this module's job and essentially all of the time saving lives
 * there.
 *
 * Walls, roofs, towers are the other half and this module will NOT do them.
 * Measured on the reference map: the courtyard floor is nearly the same grey as
 * the walls enclosing it, so any colour clustering merges them, and no tolerance
 * value fixes a case where the two regions genuinely are the same colour.
 * Architecture is drawn by hand with edge snapping (detect/edge-field.js). Do not
 * try to tune this into doing both -- the design doc lists "one general-purpose
 * detector for the whole map" under rejected approaches for exactly this reason.
 *
 * IT ALSO DOES NOT GUESS ELEVATION, and must not learn to. Decision D3: heights
 * are typed by the user. Inferring height from a 2D painting is hard, unreliable
 * on real art, and would produce a result he has to check and correct every time
 * -- at which point he may as well have typed the number.
 *
 * THE OUTPUT IS AN ORDINARY POLYGON. `traceRegion` returns a list of image-space
 * points and nothing else: no flag, no class, no "detected" state. The caller hands
 * it to `store.addShape` exactly as it hands a hand-drawn draft, so a detected
 * shape and a drawn one are the same kind of object from the moment they exist.
 * The design doc is emphatic that this handoff is the tool's real job, and that
 * detection produces a starting point rather than an answer -- D4: "a detector that
 * gets 80% there with good editing beats a smarter detector with clumsy editing,
 * and it is not close."
 *
 * THE PIPELINE, and the reason for each step.
 *
 *   1. FLOOD FILL from the clicked pixel, comparing every candidate against the
 *      SEED colour rather than against its neighbour, IN CHROMA SPACE rather than
 *      in RGB.
 *
 *      Seed-relative and not neighbour-relative, because neighbour-to-neighbour
 *      comparison lets tolerance accumulate: a gentle gradient walks the fill
 *      across the whole map one indistinguishable step at a time, and on a
 *      battlemap with a shaded sea that means clicking the water selects the
 *      entire image. Global comparison cannot creep.
 *
 *      Chroma and not RGB, because RGB does not work here and it is worth knowing
 *      that before reaching for it again: scored against the hand-cut ground truth,
 *      an RGB fill of the sea tops out at IoU 0.57 and a chroma fill reaches 0.99.
 *      `detect/image-data.js` has the measurement and the reason.
 *   2. Optionally INVERT, then keep the largest connected piece. This is what makes
 *      the island usable: water is one flat colour and fills beautifully, while
 *      land is grass and trees and rock and a castle and fills as a dozen
 *      fragments. So the honest route to the coastline is "select the water, take
 *      everything else". The largest-piece step is what discards the far corners of
 *      sea that the inversion also picks up.
 *   3. TRACE THE OUTER CONTOUR only. Interior holes are dropped, which is not a
 *      shortcut: TTS custom tokens ignore interior transparency anyway (constraint
 *      1 in the design doc), so a traced hole would be a promise the export cannot
 *      keep. Hole splitting is its own stage.
 *   4. SIMPLIFY to a vertex budget. A raw coastline contour is tens of thousands of
 *      pixel steps, which is unusable in a vertex editor and finer than TTS's merge
 *      distance will keep (constraint 4). The epsilon is searched for rather than
 *      set, because "about 160 vertices" is a thing the user can picture and
 *      "epsilon 3.5" is not.
 */

import { sourcePixels, previewPixels, previewReady, PREVIEW_STEP, toYCbCr, LIGHTNESS_WEIGHT } from './image-data.js';

/**
 * How far a pixel may be from the seed colour and still count as the same region,
 * in the chroma-weighted space described in `detect/image-data.js`.
 *
 * 36 IS A MEASURED NUMBER, not a guess -- which is the difference between this and
 * the export constants when they were first written. It was chosen by running the
 * fill from three different points in the sea of the benchmark map and scoring the
 * result against `docs/diorama-reference/just_ground.png`, the layer Emanuele cut
 * by hand from that exact image. At 36 the three seeds score IoU 0.99, 0.97 and
 * 0.98; the usable band runs from about 32 to 40 and 36 sits in the middle of it,
 * so the default is the least likely value to be wrong on the next map.
 */
export const DEFAULT_COLOUR_TOLERANCE = 36;
export const MAX_COLOUR_TOLERANCE = 120;

/** Vertices the simplifier aims for. See step 4 above. */
export const DEFAULT_VERTEX_BUDGET = 160;

/**
 * Vertices the HOVER GHOST aims for.
 *
 * Lower than the real one because the ghost is a shape to glance at rather than one
 * to edit, and the Douglas-Peucker search is the one stage whose cost scales with
 * the contour rather than with the image -- so a budget that halves the iterations
 * is worth having on the path that has to finish inside a frame. At 90 the coastline
 * is still unmistakably the coastline.
 */
const PREVIEW_VERTEX_BUDGET = 90;

/** Below this a fill is almost certainly a misclick on a speck, not a region. */
const MIN_REGION_PIXELS = 400;

/**
 * Traces the region under `seed` and returns a polygon.
 *
 * @param {Object} source A SourceMap.
 * @param {{x: number, y: number}} seed Image-space click point.
 * @param {Object} [options]
 * @param {number} [options.tolerance] RGB distance from the seed colour.
 * @param {boolean} [options.invert] Trace everything EXCEPT the clicked region.
 * @param {number} [options.vertexBudget] Target vertex count after simplification.
 * @returns {{points: Array<{x: number, y: number}>, pixels: number, rawVertices: number,
 *            epsilon: number, seedColour: [number, number, number]}|{error: string}}
 */
export function traceRegion(source, seed, options = {}) {
  return traceInPixels(sourcePixels(source), seed, options);
}

/**
 * THE HOVER GHOST: the same trace, on the downsampled copy of the map.
 *
 * ============================================================================
 * WHY A SECOND RESOLUTION AND NOT A FASTER FULL-RESOLUTION TRACE.
 * ============================================================================
 *
 * Emanuele asked for "a fast preview when clicking detect region — a ghost of what
 * area is going to be selected, like the select-subject tool in Photoshop". The
 * problem is arithmetic rather than cleverness: a full trace of this map touches
 * 18 million pixels several times over and lands in the tens of milliseconds, and a
 * mouse produces moves considerably faster than that. There is no version of the
 * full-resolution pipeline that keeps up, so the preview has to look at less.
 *
 * Every stage here is LINEAR IN PIXEL COUNT -- fill, largest component, contour
 * walk -- so working at a sixth scale per axis costs about a thirty-sixth: on the
 * benchmark map that is a full second down to about twenty milliseconds. The step
 * was measured rather than picked; the table is on `PREVIEW_STEP` in
 * `detect/image-data.js`. The trick is available precisely because the ghost does
 * not have to be right: the click runs `traceRegion` at full resolution and that is
 * what becomes the layer. The ghost only has to answer "is that the region you
 * meant".
 *
 * THE VERTEX BUDGET IS LOWER TOO, because the ghost is a shape to glance at rather
 * than one to edit, and the simplifier is the one stage whose cost depends on the
 * contour rather than on the image.
 *
 * Returns points in FULL-RESOLUTION IMAGE SPACE, scaled back up here, so the
 * renderer and the committed polygon share one coordinate space and nothing
 * downstream has to know a preview is a preview.
 */
export function tracePreview(source, seed, options = {}) {
  const step = options.step ?? PREVIEW_STEP;
  const pixels = previewPixels(source, step);
  const result = traceInPixels(
    pixels,
    { x: seed.x / step, y: seed.y / step },
    {
      ...options,
      vertexBudget: options.vertexBudget ?? PREVIEW_VERTEX_BUDGET,
      // The minimum-area guard is in pixels, and a preview pixel is `step * step`
      // source pixels. Without scaling it, a region that is a legitimate 400 source
      // pixels would be 25 preview pixels and the ghost would refuse to show the
      // very region the click is about to accept.
      minPixels: Math.max(16, Math.round(MIN_REGION_PIXELS / (step * step))),
    },
  );
  if (result.error) return result;
  return {
    ...result,
    points: result.points.map((point) => ({ x: point.x * step, y: point.y * step })),
    pixels: result.pixels * step * step,
    step,
  };
}

/** True when `tracePreview` will not have to build the downsampled copy first. */
export function previewPixelsReady(source, step = PREVIEW_STEP) {
  return previewReady(source, step);
}

/**
 * The pipeline itself, over any RGBA grid.
 *
 * ONE IMPLEMENTATION FOR BOTH RESOLUTIONS. A separate, simplified preview tracer
 * would drift from the real one -- and a ghost that shows a different shape from the
 * one the click produces is worse than no ghost, because it teaches the user
 * something untrue about the tool. Taking the pixel grid as a parameter is the whole
 * of the sharing.
 */
function traceInPixels({ width, height, data }, seed, options = {}) {
  const {
    tolerance = DEFAULT_COLOUR_TOLERANCE,
    invert = false,
    vertexBudget = DEFAULT_VERTEX_BUDGET,
    minPixels = MIN_REGION_PIXELS,
  } = options;

  const sx = Math.min(width - 1, Math.max(0, Math.round(seed.x - 0.5)));
  const sy = Math.min(height - 1, Math.max(0, Math.round(seed.y - 0.5)));

  const seedColour = patchColour(data, width, height, sx, sy);
  let mask = floodFill(data, width, height, sx, sy, toYCbCr(...seedColour), tolerance);
  let pixels = countMask(mask);

  if (pixels < minPixels && !invert) {
    return { error: `only ${pixels} pixels matched — raise the tolerance, or click somewhere flatter` };
  }

  if (invert) {
    invertMask(mask);
    mask = largestComponent(mask, width, height);
    pixels = countMask(mask);
    if (pixels < minPixels) {
      return { error: 'inverting left nothing large enough — lower the tolerance' };
    }
  }

  const traced = traceMaskToPolygon(mask, width, height, vertexBudget);
  if (traced.error) return traced;

  return { ...traced, pixels, seedColour };
}

/**
 * Mask -> simplified outer-contour polygon. Steps 3 and 4 of the pipeline, on their
 * own.
 *
 * EXPORTED SO THE LASSO SHARES THIS AND NOT A COPY OF IT. `detect/lasso.js` builds
 * its mask a completely different way -- bounded by a drawn stroke and classified
 * against two colour populations rather than flood-filled from a seed -- but from a
 * mask onwards the question is identical, and a second Moore-neighbour tracer plus a
 * second epsilon search is two more places for a winding order to come out
 * inside-out. The contour machinery is the part of this module with nothing
 * click-specific in it, so it is the part that gets a seam.
 *
 * @param {Uint8Array} mask 1 inside, 0 outside, row-major.
 * @param {number} width
 * @param {number} height
 * @param {number} vertexBudget
 * @returns {{points: Array<{x: number, y: number}>, rawVertices: number, epsilon: number}|{error: string}}
 */
export function traceMaskToPolygon(mask, width, height, vertexBudget = DEFAULT_VERTEX_BUDGET) {
  const start = firstMaskPixel(mask, width, height);
  if (!start) return { error: 'no region found under that click' };

  const contour = traceOuterContour(mask, width, height, start);
  if (contour.length < 8) return { error: 'that region is too small to trace' };

  const { points, epsilon } = simplifyToBudget(contour, vertexBudget);
  return { points, rawVertices: contour.length, epsilon };
}

/**
 * Mean colour of the 3x3 patch around the click.
 *
 * A single pixel is a bad seed on anti-aliased or noisy art: land right at the
 * shoreline, or one speck of foam in the sea, and the tolerance is then measured
 * from a colour that is not the region's colour at all. Averaging nine pixels
 * costs nothing and makes the click forgiving in the way the user expects.
 */
function patchColour(data, width, height, cx, cy) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = Math.max(0, cy - 1); y <= Math.min(height - 1, cy + 1); y += 1) {
    for (let x = Math.max(0, cx - 1); x <= Math.min(width - 1, cx + 1); x += 1) {
      const i = (y * width + x) * 4;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n += 1;
    }
  }
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

/**
 * Scanline flood fill, 4-connected, comparing against the seed colour.
 *
 * SCANLINE rather than a pixel-at-a-time stack: on an 18-megapixel map the sea is
 * millions of pixels, and pushing each one individually is both slower and a
 * genuine risk of an enormous stack array. Scanline pushes one entry per ROW
 * segment, which for a large flat region is orders of magnitude fewer.
 *
 * 4-connected rather than 8-: an 8-connected fill leaks through a one-pixel
 * diagonal gap, and drawn map art is full of those where two anti-aliased lines
 * cross. A leak here does not look like a leak, it looks like the tolerance being
 * wrong, so it is worth the extra pass the narrower connectivity occasionally costs.
 */
function floodFill(data, width, height, seedX, seedY, seed, tolerance) {
  const mask = new Uint8Array(width * height);
  const limit = tolerance * tolerance;

  /**
   * Chroma-weighted distance, squared, inlined.
   *
   * Inlined rather than calling `toYCbCr` because this runs once per candidate
   * pixel -- eighteen million times on the benchmark map -- and allocating a small
   * object for each is the difference between a fill that feels instant and one
   * that spends most of its time in the garbage collector. The three coefficient
   * rows are the same conversion; `image-data.js` has the readable version and the
   * reasoning.
   */
  const matches = (index) => {
    const i = index * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const dy = 0.299 * r + 0.587 * g + 0.114 * b - seed.y;
    const dcb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b - seed.cb;
    const dcr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b - seed.cr;
    return LIGHTNESS_WEIGHT * dy * dy + dcb * dcb + dcr * dcr <= limit;
  };

  if (!matches(seedY * width + seedX)) return mask;

  /** Packed [x, y] pairs of seeds still to grow. */
  const stack = [seedX, seedY];

  while (stack.length > 0) {
    const y = stack.pop();
    const x = stack.pop();
    const row = y * width;
    if (mask[row + x]) continue;

    // Walk left and right to the ends of this run.
    let left = x;
    while (left > 0 && !mask[row + left - 1] && matches(row + left - 1)) left -= 1;
    let right = x;
    while (right < width - 1 && !mask[row + right + 1] && matches(row + right + 1)) right += 1;

    for (let i = left; i <= right; i += 1) mask[row + i] = 1;

    // Then seed the rows above and below, once per contiguous run rather than
    // once per pixel -- the whole point of the scanline form.
    if (y > 0) seedRow(stack, mask, matches, (y - 1) * width, y - 1, left, right);
    if (y < height - 1) seedRow(stack, mask, matches, (y + 1) * width, y + 1, left, right);
  }

  return mask;
}

function seedRow(stack, mask, matches, row, y, left, right) {
  let x = left;
  while (x <= right) {
    if (!mask[row + x] && matches(row + x)) {
      stack.push(x, y);
      // Skip to the end of this run: one seed per run is enough, and every extra
      // seed is a duplicate the main loop has to reject.
      while (x <= right && !mask[row + x] && matches(row + x)) x += 1;
    } else {
      x += 1;
    }
  }
}

function countMask(mask) {
  let n = 0;
  for (let i = 0; i < mask.length; i += 1) n += mask[i];
  return n;
}

function invertMask(mask) {
  for (let i = 0; i < mask.length; i += 1) mask[i] = mask[i] ? 0 : 1;
}

/**
 * The largest 4-connected component of `mask`, as a new mask.
 *
 * Needed only by the invert path (step 2 above): inverting "the water" gives the
 * island *and* every unconnected scrap of shoreline the fill missed. Keeping the
 * largest piece is what turns that back into one coastline. Iterative, because a
 * recursive flood over millions of pixels overflows the JS stack -- which it does
 * silently enough to look like a wrong answer rather than a crash.
 */
export function largestComponent(mask, width, height) {
  const seen = new Uint8Array(mask.length);
  let bestSize = 0;
  let bestSeed = -1;

  const stack = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let size = 0;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length > 0) {
      const index = stack.pop();
      size += 1;
      const x = index % width;
      const y = (index - x) / width;
      if (x > 0 && mask[index - 1] && !seen[index - 1]) (seen[index - 1] = 1), stack.push(index - 1);
      if (x < width - 1 && mask[index + 1] && !seen[index + 1]) (seen[index + 1] = 1), stack.push(index + 1);
      if (y > 0 && mask[index - width] && !seen[index - width]) (seen[index - width] = 1), stack.push(index - width);
      if (y < height - 1 && mask[index + width] && !seen[index + width]) (seen[index + width] = 1), stack.push(index + width);
    }
    if (size > bestSize) {
      bestSize = size;
      bestSeed = start;
    }
  }

  const out = new Uint8Array(mask.length);
  if (bestSeed < 0) return out;

  stack.length = 0;
  stack.push(bestSeed);
  out[bestSeed] = 1;
  while (stack.length > 0) {
    const index = stack.pop();
    const x = index % width;
    const y = (index - x) / width;
    if (x > 0 && mask[index - 1] && !out[index - 1]) (out[index - 1] = 1), stack.push(index - 1);
    if (x < width - 1 && mask[index + 1] && !out[index + 1]) (out[index + 1] = 1), stack.push(index + 1);
    if (y > 0 && mask[index - width] && !out[index - width]) (out[index - width] = 1), stack.push(index - width);
    if (y < height - 1 && mask[index + width] && !out[index + width]) (out[index + width] = 1), stack.push(index + width);
  }
  return out;
}

/** Topmost, then leftmost, set pixel. The contour tracer needs that specific one. */
function firstMaskPixel(mask, width, height) {
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (mask[row + x]) return { x, y };
    }
  }
  return null;
}

/**
 * Clockwise from north-west. The ORDER IS LOAD-BEARING: the tracer rotates through
 * this array, so a different order traces the contour the other way round or skips
 * a neighbour, and the symptom is a polygon that is subtly inside-out rather than
 * an error.
 */
const NEIGHBOURS = [
  [-1, -1], [0, -1], [1, -1], [1, 0],
  [1, 1], [0, 1], [-1, 1], [-1, 0],
];

/**
 * Moore-neighbour boundary tracing: walks the outside of the mask, one pixel at a
 * time, and returns the boundary in order.
 *
 * Chosen over marching squares because it needs no case table and produces the
 * points already in sequence -- marching squares gives unordered segments that then
 * have to be stitched, which is more code and one more place to get a winding
 * order wrong. The price is that it follows the pixel staircase exactly, which the
 * simplifier removes anyway.
 *
 * The walk starts at the topmost-leftmost pixel with the "previous background
 * pixel" to its west, which is guaranteed to be background because nothing to the
 * left in that row is in the mask. Without that guarantee the first rotation can
 * start inside the region and the trace leaves immediately.
 */
function traceOuterContour(mask, width, height, start) {
  const inside = (x, y) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;

  const contour = [{ x: start.x, y: start.y }];
  let bx = start.x;
  let by = start.y;
  let cx = start.x - 1; // the background pixel we arrived from
  let cy = start.y;

  // A safety cap. The perimeter of an 18-megapixel region cannot legitimately be
  // longer than a few times its bounding box, and a tracer that somehow loops
  // should stop rather than lock the tab up.
  const limit = 8 * (width + height) + 4 * Math.max(width, height) * 4;

  for (let step = 0; step < limit; step += 1) {
    const from = neighbourIndex(bx, by, cx, cy);
    let moved = false;
    for (let k = 1; k <= 8; k += 1) {
      const probe = NEIGHBOURS[(from + k) % 8];
      const px = bx + probe[0];
      const py = by + probe[1];
      if (inside(px, py)) {
        // The background pixel we approached it from is the one examined just
        // before -- that is what makes the next rotation start in the right place.
        const previous = NEIGHBOURS[(from + k - 1 + 8) % 8];
        cx = bx + previous[0];
        cy = by + previous[1];
        bx = px;
        by = py;
        moved = true;
        break;
      }
    }
    if (!moved) break; // an isolated pixel
    if (bx === start.x && by === start.y) break;
    contour.push({ x: bx, y: by });
  }

  // Pixel centres, for the same reason `snapToEdge` returns them: an integer
  // coordinate is the corner between four pixels, not a pixel.
  return contour.map((point) => ({ x: point.x + 0.5, y: point.y + 0.5 }));
}

function neighbourIndex(bx, by, cx, cy) {
  const dx = cx - bx;
  const dy = cy - by;
  for (let i = 0; i < 8; i += 1) {
    if (NEIGHBOURS[i][0] === dx && NEIGHBOURS[i][1] === dy) return i;
  }
  return 7; // west: the start condition, and a safe default
}

/**
 * Searches for the Douglas-Peucker epsilon that lands nearest the vertex budget.
 *
 * WHY A SEARCH AND NOT A SETTING. Epsilon is in pixels of allowed deviation, which
 * is meaningful to nobody: the same epsilon gives 40 vertices on a smooth bay and
 * 4,000 on a rocky one, so a fixed epsilon makes the control unpredictable exactly
 * when it matters. A vertex count is what the user is actually choosing between --
 * "editable" versus "faithful" -- so that is the number exposed, and the epsilon is
 * found. Doubling from 1px converges in a dozen iterations on any real contour.
 */
function simplifyToBudget(contour, budget) {
  let epsilon = 1;
  let points = simplify(contour, epsilon);
  for (let attempt = 0; attempt < 24 && points.length > budget; attempt += 1) {
    epsilon *= 1.6;
    points = simplify(contour, epsilon);
  }
  return { points, epsilon: Number(epsilon.toFixed(2)) };
}

/**
 * Douglas-Peucker, iterative.
 *
 * Iterative rather than recursive because a coastline contour is tens of thousands
 * of points and the recursion depth is data-dependent: it is fine on the reference
 * map and is a stack overflow on a jaggier one, which is the worst kind of limit to
 * discover from a user's bug report.
 *
 * Operates on the contour as an OPEN polyline between its first and last point and
 * the caller treats the result as closed. The alternative -- splitting at the two
 * most distant points and simplifying both halves -- is more correct for a closed
 * ring and makes no visible difference on a contour of this length, so it is not
 * worth the extra code.
 */
function simplify(points, epsilon) {
  if (points.length < 3) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop();
    if (last <= first + 1) continue;
    let worst = -1;
    let worstDistance = 0;
    for (let i = first + 1; i < last; i += 1) {
      const distance = perpendicularDistance(points[i], points[first], points[last]);
      if (distance > worstDistance) {
        worstDistance = distance;
        worst = i;
      }
    }
    if (worstDistance > epsilon && worst > 0) {
      keep[worst] = 1;
      stack.push([first, worst], [worst, last]);
    }
  }

  const out = [];
  for (let i = 0; i < points.length; i += 1) if (keep[i]) out.push(points[i]);
  return out;
}

function perpendicularDistance(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(point.x - a.x, point.y - a.y);
  return Math.abs((point.x - a.x) * dy - (point.y - a.y) * dx) / length;
}
