/**
 * lasso.js -- draw a rough blob round a thing, get its real boundary.
 *
 * ============================================================================
 * THE REPORT, AND WHY IT IS A BETTER TOOL AND NOT JUST A NICER ONE.
 * ============================================================================
 *
 * Emanuele, stage 5: "i think it'd make more sense for the detect region for me to
 * roughly draw the region and then the algorithm finds the actual points where to
 * connect, so it'd change from me to have to find the perfect spot that selects the
 * thing and instead i draw a rough blob with a lasso tool or smth and then the
 * algorithm does the rest".
 *
 * Stage 3's click-to-detect asks the user for one pixel that happens to characterise
 * the whole region, and stages 3 and 4 both recorded the two ways that goes wrong.
 * This fixes both of them, and they are different problems:
 *
 *   1. NOTHING BOUNDS THE FILL. Clicking the courtyard returns most of the map,
 *      because the courtyard floor and the walls around it are the same near-neutral
 *      grey to a chroma comparison -- which is true *by construction*, since ignoring
 *      lightness is exactly what makes the water work (decision 26). No tolerance
 *      value fixes that. A drawn blob fixes it structurally: THE RESULT CANNOT LEAVE
 *      THE STROKE, so a runaway selection is not a thing that can happen, whatever
 *      the art does.
 *
 *   2. ONE PIXEL IS A BAD ESTIMATOR. The seed click is a bet that the pixel under
 *      the cursor is typical of the region, and on painted art with a castle in it,
 *      it frequently is not. The interior of a drawn blob is thousands of pixels, so
 *      the colour model can be a population rather than a sample of one.
 *
 * ============================================================================
 * THE PIPELINE. Each step says what it is for and what it is NOT.
 * ============================================================================
 *
 *   0. BOUNDING BOX. All the work happens inside the stroke's own box, expanded by
 *      the slack. This is not an optimisation bolted on afterwards -- it falls out of
 *      the stroke bounding the search, and it is most of why this is fast: a lasso
 *      round one tower touches a few hundred thousand pixels where a click-fill
 *      touches all eighteen million. The masks below are box-local; only the final
 *      polygon is in image space.
 *
 *   1. THREE MASKS FROM THE ONE STROKE, by rasterising it dilated, as drawn, and
 *      eroded -- `slack` pixels each way.
 *
 *        CORE  = eroded.                  Confidently what the user wants.
 *        BOUND = dilated.                 The result may not leave this.
 *        BAND  = bound minus core.        Where the real answer is somewhere.
 *        RIM   = inside the box, outside bound.   Confidently what they do not want.
 *
 *      THE SLACK CUTS BOTH WAYS AND THAT IS THE POINT. Erosion is what lets the
 *      stroke clip a corner of the target without that corner being lost; dilation is
 *      what lets the stroke fall short of the target without the boundary being
 *      unreachable. A stroke drawn exactly on the boundary would need neither and
 *      nobody draws one.
 *
 *   2. TWO COLOUR POPULATIONS, as quantised histograms: one of the core, one of the
 *      rim.
 *
 *      WHY NOT A MEAN, OR A SEED COLOUR TAKEN FROM THE INTERIOR. Because neither the
 *      inside nor the outside of a real selection is one colour. Lasso the island and
 *      the core is grass AND trees AND rock AND a castle; the mean of those is a
 *      colour that appears nowhere on the map. A histogram is multi-modal for free,
 *      which is the one property this needs.
 *
 *      WHY A LIKELIHOOD RATIO AND NOT A TOLERANCE. A band pixel is inside if its
 *      colour is relatively more common in the core than in the rim. That has no knob
 *      on it: "more like the inside than the outside" is a comparison, and the answer
 *      does not depend on a number anybody has to tune per map. Click-to-detect needs
 *      a tolerance because it has only one population and therefore nothing to
 *      compare against. (The old behaviour is still available -- see `mode`.)
 *
 *   3. CLASSIFY THE BAND, union with the core, keep the piece CONNECTED TO THE CORE.
 *      Connected to the core rather than merely largest: largest is a guess about
 *      which blob the user meant, and the user already said, by drawing round it.
 *
 *   4. CLEAN UP with a 3x3 majority pass, twice. A per-pixel classifier speckles
 *      along boundaries, and speckle is invisible in a mask and very visible in a
 *      traced contour, where every isolated pixel is a spike the simplifier then
 *      spends vertices on.
 *
 *   5. TRACE AND SIMPLIFY via `region.js`'s `traceMaskToPolygon` -- shared, not
 *      copied. See the note on that function.
 *
 *   6. REFINE ONTO THE INK. Stage 4 built an ink-ridge field that lands on a drawn
 *      outline 92% of the time (decision 27) and it was only ever used one vertex at
 *      a time, as the user placed it. Running it along the whole traced contour is
 *      the same machinery applied at path level: magnetic lasso for a path rather
 *      than for a hand. This is the step that turns a classifier's approximate
 *      boundary into something that sits on the line the artist drew -- on art that
 *      has a drawn line. On a painted coastline there is no ink and it falls back to
 *      the gradient field, which is why it is a strategy with a measured default and
 *      not an unconditional step. See `REFINE_STRATEGIES`.
 *
 * ============================================================================
 * WHAT THIS DOES NOT DO.
 * ============================================================================
 *
 * NO HOLES. One outer contour, like `region.js`, for the same reason: TTS custom
 * tokens ignore interior transparency, so a traced hole is a promise the export
 * cannot keep. Hole splitting is still its own stage.
 *
 * NO HEIGHT INFERENCE. D3 stands. Nothing here looks at elevation and nothing here
 * should learn to.
 *
 * NO NEW KIND OF OBJECT. The result goes through `store.addShape` exactly as a click
 * and a pen stroke do. There is deliberately no second code path for a "lassoed"
 * shape to diverge down.
 */

import { sourcePixels, toYCbCr, LIGHTNESS_WEIGHT } from './image-data.js';
import { traceMaskToPolygon, DEFAULT_VERTEX_BUDGET, DEFAULT_COLOUR_TOLERANCE } from './region.js';
import { snapToEdge } from './edge-field.js';

/**
 * How far the stroke is eroded and dilated, AS A PERCENTAGE OF THE STROKE'S OWN SIZE.
 *
 * ============================================================================
 * A PERCENTAGE AND NOT A PIXEL COUNT, AND THAT IS A MEASURED CORRECTION.
 * ============================================================================
 *
 * The slack is the only thing that decides how rough a stroke may be: the true
 * boundary has to fall inside the band between the eroded core and the dilated bound,
 * or no amount of classifying can reach it. The first implementation made it a fixed
 * 24 image pixels, by analogy with the snap tolerance, and the sweep showed that was
 * wrong -- the best value scales with the thing being selected. Scored at a 40 px
 * stray against the hand-cut layers:
 *
 *   | slack      |  8   |  16  |  24  |  40  |  80  |
 *   |------------|------|------|------|------|------|
 *   | island     | .975 | .979 | .983 | .989 | .994 |   (~1600 px radius)
 *   | fort piece | .903 | .920 | .932 | .931 | .872 |   (~555 px radius)
 *
 * 80 px is the island's best and the fort's worst. There is no single pixel value
 * that serves both, because "roughly" is a statement about the thing being drawn
 * round: the same hand produces the same proportional wobble on a tower and on an
 * island, and a band that is generous on one swallows the neighbouring feature on the
 * other. Expressed as a fraction of the stroke's mean radius, 5% lands on 80 px for
 * the island and 28 px for the fort -- each at the top of its own curve.
 *
 * Image pixels still underneath, not screen pixels, for the reason the snap tolerance
 * is (see `detect/edge-field.js`): it is a statement about the art, so it has to mean
 * the same thing at every zoom.
 *
 * THE CLAMPS ARE THE HONEST LIMITS AT THE ENDS. A tiny stroke round a doorway would
 * otherwise get a two-pixel band, which is narrower than the anti-aliasing on the
 * boundary it is looking for; an enormous one would get a band wide enough to contain
 * several other features, at which point the two colour populations overlap and the
 * classifier has nothing to decide with.
 */
export const DEFAULT_LASSO_SLACK_PERCENT = 5;
export const MAX_LASSO_SLACK_PERCENT = 25;
const MIN_SLACK_PIXELS = 10;
const MAX_SLACK_PIXELS = 220;

/**
 * How far a contour point may be pulled onto a ridge, in IMAGE pixels.
 *
 * Smaller than the slack on purpose. Refinement is a correction of a boundary that is
 * already approximately right, so a large radius does not find the boundary better --
 * it finds a *different* boundary, and the usual different boundary on a battlemap is
 * the next wall along. 6 px is about the width of the inked linework on this map plus
 * a margin.
 */
export const DEFAULT_REFINE_TOLERANCE = 6;
export const MAX_REFINE_TOLERANCE = 40;

/** Below this a stroke is a slip of the hand rather than a lasso. */
const MIN_STROKE_POINTS = 4;
const MIN_STROKE_SPAN = 12;

/** Below this a result is noise, in box-local pixels. */
const MIN_REGION_PIXELS = 400;

/**
 * Histogram resolution: lightness coarse, colour fine.
 *
 * THE SPLIT IS DECISION 26 IN A SECOND COSTUME. A region's lightness varies
 * enormously within itself and its hue barely moves, so lightness has to be binned
 * coarsely or one grass bank in shadow becomes a different population from the same
 * grass in sun. 8 bins of 32 levels is coarse enough for that and still fine enough
 * that black and white are not the same bin -- which is the same reason
 * `LIGHTNESS_WEIGHT` is 0.15 rather than 0.
 *
 * 32 x 32 chroma bins at 8 levels each is finer than the 36-unit colour tolerance
 * click-detection uses, which is deliberate: this classifier does not need a
 * tolerance because the smoothing pass below is what gives it tolerance, and a
 * smoothed fine histogram is a kernel density estimate where a coarse one is a
 * staircase.
 */
const Y_BINS = 8;
const C_BINS = 32;
const Y_SHIFT = 5; // 256 / 8
const C_SHIFT = 3; // 256 / 32
const BIN_COUNT = Y_BINS * C_BINS * C_BINS;

/**
 * Laplace smoothing added to every bin before the ratio is taken.
 *
 * Without it, a colour seen three times in the core and never in the rim is
 * "infinitely more likely inside", and three pixels is noise. One count of prior
 * makes a bin need real evidence before it decides anything, and costs nothing.
 */
const BIN_PRIOR = 1;

/**
 * The ways of pulling a traced contour onto the art's real boundary, keyed by name.
 *
 * SAME SHAPE AS `SNAP_STRATEGIES` IN `edge-field.js`, AND FOR THE SAME REASON: the
 * default is whichever one won a measurement, and the losers stay in the code so the
 * measurement can be re-run. A measurement you cannot repeat is an anecdote. Nothing
 * in the app passes `refine`; the app takes the default and
 * `detect/lasso-measure.js` asks for each in turn.
 *
 *   `none`      Trace the classifier's mask and stop. The control: it says how much
 *               of the quality is the bounded classifier on its own, which is the
 *               number that decides whether refinement earns its complexity.
 *   `vertices`  Snap the SIMPLIFIED polygon's vertices. ~160 snaps, so it costs
 *               nothing, and it is the one that can land a vertex exactly on a line.
 *   `contour`   Snap the DENSE contour at a stride, then simplify. More points means
 *               each one moves less, so it cannot shear the path the way an
 *               independent snap of a far-apart vertex pair can -- at the cost of
 *               hundreds of snaps instead of a hundred.
 */
export const REFINE_STRATEGIES = {
  none: { label: 'no refinement (bounded classifier only)', stage: null },
  vertices: { label: 'ridge-snap the simplified vertices', stage: 'after' },
  contour: { label: 'ridge-snap the dense contour, then simplify', stage: 'before', stride: 3 },
};

export const DEFAULT_REFINE_STRATEGY = 'vertices';

/**
 * Turns a rough stroke into a polygon on the art's real boundary.
 *
 * @param {Object} source A SourceMap.
 * @param {Array<{x: number, y: number}>} stroke Image-space points, in drawn order.
 *   Treated as CLOSED: the last point joins the first. A stroke the user did not
 *   bring all the way round is closed for them, which is what the dashed chord in
 *   the renderer promises.
 * @param {Object} [options]
 * @param {number} [options.slackPercent] Erode/dilate distance as a percentage of the
 *   stroke's mean radius. What the app passes; see `DEFAULT_LASSO_SLACK_PERCENT`.
 * @param {number} [options.slack] Erode/dilate distance in image px, overriding the
 *   percentage. Only the measurement passes this — it is how the table above was
 *   produced, and keeping it is what lets that table be re-run.
 * @param {number} [options.vertexBudget]
 * @param {string} [options.refine] A key of `REFINE_STRATEGIES`.
 * @param {number} [options.refineTolerance] Image px.
 * @param {?Object} [options.field] From `edgeField(source)`. Omitted means no
 *   refinement is possible, which is honest rather than silently building a 36 MB
 *   field inside a gesture.
 * @param {'classify'|'fill'} [options.mode] `fill` is the old seed-tolerance fill,
 *   bounded by the stroke. Kept because it is the simpler composition and the
 *   measurement compares them; see `diorama-smoke.js`.
 * @param {number} [options.tolerance] Colour tolerance, `fill` mode only.
 * @returns {{points: Array, pixels: number, rawVertices: number, epsilon: number,
 *            box: Object, moved: number, snapped: number, ms: number}|{error: string}}
 */
export function traceLasso(source, stroke, options = {}) {
  const {
    slackPercent = DEFAULT_LASSO_SLACK_PERCENT,
    vertexBudget = DEFAULT_VERTEX_BUDGET,
    refine = DEFAULT_REFINE_STRATEGY,
    refineTolerance = DEFAULT_REFINE_TOLERANCE,
    field = null,
    mode = 'classify',
    tolerance = DEFAULT_COLOUR_TOLERANCE,
  } = options;

  const started = performance.now();
  const pixels = sourcePixels(source);
  const path = cleanStroke(stroke);
  if (path.length < MIN_STROKE_POINTS) return { error: 'that stroke is too short to be a lasso' };

  // MEAN RADIUS, not the bounding box's diagonal: a long thin stroke round a wall and
  // a round one round a tower that happen to share a bounding box are not the same
  // size of gesture, and the mean distance from the centroid is the measure that says
  // so. Reported back in the result, because the user set a percentage and the number
  // that matters to them when something goes wrong is the pixel count it became.
  const slack = Math.round(
    options.slack ?? Math.min(MAX_SLACK_PIXELS, Math.max(MIN_SLACK_PIXELS, meanRadius(path) * (slackPercent / 100))),
  );

  // The box carries the slack TWICE over: once so the dilated bound fits inside it,
  // and again so there is a rim of known-outside pixels beyond the bound to build the
  // second colour population from. With only one slack of margin the rim would be
  // empty on a stroke drawn near the edge of the map, and a classifier with no
  // outside population silently calls everything inside.
  const box = strokeBox(path, slack * 2 + 2, pixels.width, pixels.height);
  if (box.width < MIN_STROKE_SPAN || box.height < MIN_STROKE_SPAN) {
    return { error: 'that stroke encloses almost nothing' };
  }

  const core = rasterise(path, box, -slack);
  const bound = rasterise(path, box, slack);

  const area = box.width * box.height;
  let mask;
  if (mode === 'fill') {
    mask = boundedSeedFill(pixels, box, core, bound, tolerance);
  } else {
    mask = classifyBand(pixels, box, core, bound);
  }

  // Everything from here is mask arithmetic that both modes need identically.
  mask = connectedToCore(mask, core, box.width, box.height);
  majorityFilter(mask, box.width, box.height);
  majorityFilter(mask, box.width, box.height);

  let count = 0;
  for (let i = 0; i < area; i += 1) count += mask[i];
  if (count < MIN_REGION_PIXELS) {
    return { error: 'nothing inside that stroke looked different enough from outside it' };
  }

  const rule = REFINE_STRATEGIES[refine];
  if (!rule) throw new Error(`Unknown refine strategy: ${refine}`);
  const canRefine = Boolean(field) && rule.stage !== null && refineTolerance > 0;

  const traced = traceMaskToPolygonInBox(mask, box, vertexBudget, {
    rule: canRefine && rule.stage === 'before' ? rule : null,
    field,
    refineTolerance,
  });
  if (traced.error) return traced;

  let points = traced.points;
  let snapped = 0;
  let moved = 0;
  if (canRefine && rule.stage === 'after') {
    const result = refinePoints(points, field, refineTolerance);
    points = result.points;
    snapped = result.snapped;
    moved = result.moved;
  } else if (canRefine) {
    snapped = traced.snapped ?? 0;
    moved = traced.moved ?? 0;
  }

  return {
    points,
    pixels: count,
    rawVertices: traced.rawVertices,
    epsilon: traced.epsilon,
    box,
    slack,
    refine,
    // REPORTED BECAUSE THE CONTAINMENT GUARANTEE IS SLACK PLUS THIS, NOT SLACK.
    // The mask cannot leave the dilated bound; the refinement pass that follows it
    // may then pull a vertex up to `refineTolerance` further out, onto a line just
    // outside the bound. A check that asserts containment within `slack` alone is
    // asserting something the design does not claim, and fails by a few pixels on
    // working code -- which is exactly how this was found.
    refineTolerance: canRefine ? refineTolerance : 0,
    snapped,
    moved,
    ms: performance.now() - started,
  };
}

/** Mean distance from the stroke's centroid to its points. See the call site. */
function meanRadius(points) {
  let cx = 0;
  let cy = 0;
  for (const point of points) {
    cx += point.x;
    cy += point.y;
  }
  cx /= points.length;
  cy /= points.length;
  let total = 0;
  for (const point of points) total += Math.hypot(point.x - cx, point.y - cy);
  return total / points.length;
}

/**
 * Traces a box-local mask and lifts the result into image space.
 *
 * The `before` refinement happens in here because it has to see the dense contour,
 * which `traceMaskToPolygon` does not hand back. Rather than making that function
 * return a tens-of-thousands-of-points array nobody else wants, this duplicates one
 * line of its composition -- the contour walk is still shared.
 */
function traceMaskToPolygonInBox(mask, box, vertexBudget, { rule, field, refineTolerance }) {
  const lift = (point) => ({ x: point.x + box.x, y: point.y + box.y });

  if (!rule) {
    const traced = traceMaskToPolygon(mask, box.width, box.height, vertexBudget);
    if (traced.error) return traced;
    return { ...traced, points: traced.points.map(lift) };
  }

  // Refining BEFORE simplification: trace at a generous budget so the points handed
  // to the snap are still dense, snap every `stride`-th one, then let the simplifier
  // reduce the refined path. A budget rather than the raw contour because snapping
  // 40,000 points at radius 6 is forty thousand searches of a 13x13 window, which is
  // a visible stall; at this budget it is a few hundred.
  const dense = traceMaskToPolygon(mask, box.width, box.height, Math.max(vertexBudget * 8, 800));
  if (dense.error) return dense;
  const lifted = dense.points.map(lift);
  let snapped = 0;
  let moved = 0;
  const refined = lifted.map((point, index) => {
    if (index % rule.stride !== 0) return point;
    const snap = snapToEdge(field, point, refineTolerance);
    if (!snap) return point;
    snapped += 1;
    moved += Math.hypot(snap.x - point.x, snap.y - point.y);
    return { x: snap.x, y: snap.y };
  });
  return {
    points: reduceToBudget(refined, vertexBudget),
    rawVertices: dense.rawVertices,
    epsilon: dense.epsilon,
    snapped,
    moved: snapped > 0 ? moved / snapped : 0,
  };
}

/**
 * Snaps each point of a polygon onto the nearest ridge.
 *
 * INDEPENDENTLY, WHICH IS THE HONEST LIMIT OF THIS STRATEGY. Two adjacent vertices
 * can snap to two different lines and leave a kink the original path did not have.
 * It is bounded -- no point moves further than the tolerance, which is deliberately
 * only a few pixels -- so the worst case is a few pixels of wobble on a path the user
 * is going to edit anyway (D4). The `contour` strategy exists because it does not
 * have this property; the measurement is what decides whether that matters.
 */
function refinePoints(points, field, tolerance) {
  let snapped = 0;
  let total = 0;
  const out = points.map((point) => {
    const snap = snapToEdge(field, point, tolerance);
    if (!snap) return point;
    snapped += 1;
    total += Math.hypot(snap.x - point.x, snap.y - point.y);
    return { x: snap.x, y: snap.y };
  });
  return { points: out, snapped, moved: snapped > 0 ? total / snapped : 0 };
}

/**
 * Drops a polygon to a vertex budget by Douglas-Peucker, searching epsilon the same
 * way `region.js` does.
 *
 * Open-coded here rather than exported from `region.js` because that module's search
 * takes a pixel contour and this takes an already-refined path; sharing it would mean
 * a parameter whose only job is to say which caller is calling. The perpendicular
 * test is three lines.
 */
function reduceToBudget(points, budget) {
  if (points.length <= budget) return points;
  let epsilon = 1;
  let out = douglasPeucker(points, epsilon);
  for (let attempt = 0; attempt < 24 && out.length > budget; attempt += 1) {
    epsilon *= 1.6;
    out = douglasPeucker(points, epsilon);
  }
  return out;
}

function douglasPeucker(points, epsilon) {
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
      const distance = perpendicular(points[i], points[first], points[last]);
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

function perpendicular(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(point.x - a.x, point.y - a.y);
  return Math.abs((point.x - a.x) * dy - (point.y - a.y) * dx) / length;
}

// --- the stroke -------------------------------------------------------------

/**
 * Drops points that are on top of each other.
 *
 * A pointer held still still emits moves, so a real stroke arrives with runs of
 * duplicate coordinates. They cost nothing in the rasteriser and they would make
 * `MIN_STROKE_POINTS` meaningless -- a stroke of forty identical points is not a
 * stroke.
 */
function cleanStroke(stroke) {
  const out = [];
  for (const point of stroke) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - point.x) < 0.5 && Math.abs(last.y - point.y) < 0.5) continue;
    out.push({ x: point.x, y: point.y });
  }
  return out;
}

function strokeBox(points, pad, width, height) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  const x = Math.max(0, Math.floor(minX - pad));
  const y = Math.max(0, Math.floor(minY - pad));
  const right = Math.min(width, Math.ceil(maxX + pad));
  const bottom = Math.min(height, Math.ceil(maxY + pad));
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

/**
 * The stroke as a box-local mask, grown or shrunk by `grow` pixels.
 *
 * MORPHOLOGY BY STROKING, NOT BY OFFSETTING THE POLYGON. This is the same call
 * `export/layer-png.js` makes and for the same reason, which is worth repeating
 * because the analytic version looks easier: offsetting a polygon's vertices along
 * their normals produces self-intersections and collapsed necks on any concave shape,
 * and a rough freehand blob is nothing but concave necks. A stroke of width `2n` with
 * round joins and caps IS a true morphological dilation, done by the rasteriser, and
 * it has neither problem. Erosion is the same stroke composited out of the fill.
 *
 * `willReadFrequently` because the only thing this canvas is for is the `getImageData`
 * on the next line; without it Chrome puts the canvas on the GPU and the read back is
 * an order of magnitude slower.
 */
function rasterise(points, box, grow) {
  const canvas = document.createElement('canvas');
  canvas.width = box.width;
  canvas.height = box.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.translate(-box.x, -box.y);
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y);
  ctx.closePath();
  ctx.fillStyle = '#fff';
  ctx.fill();

  if (grow !== 0) {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.abs(grow) * 2;
    if (grow > 0) {
      ctx.strokeStyle = '#fff';
    } else {
      // Painting the band OUT of the fill is the erosion. `destination-out` with an
      // opaque stroke removes exactly the pixels within `grow` of the boundary.
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = '#000';
    }
    ctx.stroke();
    ctx.globalCompositeOperation = 'source-over';
  }

  const data = ctx.getImageData(0, 0, box.width, box.height).data;
  const mask = new Uint8Array(box.width * box.height);
  for (let i = 0; i < mask.length; i += 1) mask[i] = data[i * 4 + 3] > 127 ? 1 : 0;
  return mask;
}

// --- the classifier ---------------------------------------------------------

/** Quantised colour bin of one source pixel. See `Y_BINS` / `C_BINS`. */
function binOf(data, index) {
  const r = data[index];
  const g = data[index + 1];
  const b = data[index + 2];
  const y = (0.299 * r + 0.587 * g + 0.114 * b) | 0;
  const cb = (128 - 0.168736 * r - 0.331264 * g + 0.5 * b) | 0;
  const cr = (128 + 0.5 * r - 0.418688 * g - 0.081312 * b) | 0;
  const yb = y >> Y_SHIFT;
  const cbb = (cb < 0 ? 0 : cb > 255 ? 255 : cb) >> C_SHIFT;
  const crb = (cr < 0 ? 0 : cr > 255 ? 255 : cr) >> C_SHIFT;
  return (yb * C_BINS + cbb) * C_BINS + crb;
}

/**
 * Step 2 and 3: build the two populations, then decide every band pixel.
 *
 * Returns a mask that is the core plus whatever in the band looked more like the core
 * than like the rim.
 */
function classifyBand(pixels, box, core, bound) {
  const { width: imageWidth, data } = pixels;
  const coreHistogram = new Float32Array(BIN_COUNT);
  const rimHistogram = new Float32Array(BIN_COUNT);
  let coreTotal = 0;
  let rimTotal = 0;

  // ONE PASS over the box collects both populations. The rim is "inside the box and
  // outside the dilated bound", which is why the box carries two slacks of margin.
  for (let y = 0; y < box.height; y += 1) {
    const row = y * box.width;
    const sourceRow = (y + box.y) * imageWidth + box.x;
    for (let x = 0; x < box.width; x += 1) {
      const local = row + x;
      const inCore = core[local] === 1;
      const inBound = bound[local] === 1;
      if (!inCore && inBound) continue; // the band: undecided, contributes to neither
      const bin = binOf(data, (sourceRow + x) * 4);
      if (inCore) {
        coreHistogram[bin] += 1;
        coreTotal += 1;
      } else {
        rimHistogram[bin] += 1;
        rimTotal += 1;
      }
    }
  }

  // A stroke so tight that erosion leaves nothing, or so large that it fills the box,
  // has no population to compare against. Said plainly by returning the core, which
  // the caller then finds too small or traces as drawn -- both honest outcomes, and
  // neither is a classifier guessing from one sample.
  if (coreTotal === 0 || rimTotal === 0) return Uint8Array.from(core);

  blurHistogram(coreHistogram);
  blurHistogram(rimHistogram);

  // The threshold the ratio is compared against. Normalised by population size so a
  // thin rim and a fat core are weighed per-pixel rather than in total -- otherwise
  // lassoing a large area makes the core win everywhere by sheer count.
  const scale = rimTotal / coreTotal;

  const mask = new Uint8Array(box.width * box.height);
  for (let y = 0; y < box.height; y += 1) {
    const row = y * box.width;
    const sourceRow = (y + box.y) * imageWidth + box.x;
    for (let x = 0; x < box.width; x += 1) {
      const local = row + x;
      if (core[local] === 1) {
        mask[local] = 1;
        continue;
      }
      if (bound[local] !== 1) continue; // outside the bound: structurally excluded
      const bin = binOf(data, (sourceRow + x) * 4);
      const inside = (coreHistogram[bin] + BIN_PRIOR) * scale;
      const outside = rimHistogram[bin] + BIN_PRIOR;
      mask[local] = inside > outside ? 1 : 0;
    }
  }
  return mask;
}

/**
 * A separable 3x3x3 box blur over the histogram, in place.
 *
 * THIS IS WHAT REPLACES THE TOLERANCE KNOB. Hard bins make the classifier decide
 * differently either side of a bin edge, which shows up as a dotted boundary that has
 * nothing to do with the art. Smoothing turns the histogram into a crude kernel
 * density estimate, so a colour near a well-populated bin inherits some of its
 * evidence -- which is what "close enough to the same colour" means, arrived at from
 * the data rather than from a number somebody set.
 *
 * Separable, so it is three cheap passes rather than 27 lookups per bin. 8,192 bins
 * total, so the whole thing is microseconds either way; separability is for
 * readability as much as for speed.
 */
function blurHistogram(histogram) {
  const temp = new Float32Array(BIN_COUNT);
  const index = (y, cb, cr) => (y * C_BINS + cb) * C_BINS + cr;

  // along cr
  for (let y = 0; y < Y_BINS; y += 1) {
    for (let cb = 0; cb < C_BINS; cb += 1) {
      for (let cr = 0; cr < C_BINS; cr += 1) {
        const left = histogram[index(y, cb, Math.max(0, cr - 1))];
        const right = histogram[index(y, cb, Math.min(C_BINS - 1, cr + 1))];
        temp[index(y, cb, cr)] = (left + histogram[index(y, cb, cr)] + right) / 3;
      }
    }
  }
  // along cb
  for (let y = 0; y < Y_BINS; y += 1) {
    for (let cb = 0; cb < C_BINS; cb += 1) {
      for (let cr = 0; cr < C_BINS; cr += 1) {
        const up = temp[index(y, Math.max(0, cb - 1), cr)];
        const down = temp[index(y, Math.min(C_BINS - 1, cb + 1), cr)];
        histogram[index(y, cb, cr)] = (up + temp[index(y, cb, cr)] + down) / 3;
      }
    }
  }
  // along y, weighted down: lightness is the axis this detector deliberately cares
  // least about (decision 26), so neighbouring lightness bins should bleed into each
  // other MORE than chroma bins do, not less.
  for (let y = 0; y < Y_BINS; y += 1) {
    for (let cb = 0; cb < C_BINS; cb += 1) {
      for (let cr = 0; cr < C_BINS; cr += 1) {
        const under = histogram[index(Math.max(0, y - 1), cb, cr)];
        const over = histogram[index(Math.min(Y_BINS - 1, y + 1), cb, cr)];
        temp[index(y, cb, cr)] = under * (1 - LIGHTNESS_WEIGHT) + histogram[index(y, cb, cr)] + over * (1 - LIGHTNESS_WEIGHT);
      }
    }
  }
  histogram.set(temp);
}

/**
 * The OLD behaviour, bounded: a seed-tolerance chroma fill that cannot leave the
 * stroke.
 *
 * KEPT BECAUSE IT IS THE SIMPLER COMPOSITION AND THE BRIEF ASKED FOR THE SIMPLER ONE
 * IF IT WORKS AS WELL. "Bound the fill with the stroke" is one line of change on top
 * of stage 3's detector; the two-population classifier above is a hundred. The
 * measurement is what justifies the hundred, and it can only do that if both are
 * runnable. `diorama-smoke.js` scores them side by side.
 *
 * The seed colour is the MODAL colour of the core rather than its mean, because the
 * mean of grass-and-trees-and-rock is a colour that appears nowhere. One knob
 * (tolerance) remains, which is the thing the classifier removes.
 */
function boundedSeedFill(pixels, box, core, bound, tolerance) {
  const { width: imageWidth, data } = pixels;

  const histogram = new Float32Array(BIN_COUNT);
  let total = 0;
  for (let y = 0; y < box.height; y += 1) {
    const row = y * box.width;
    const sourceRow = (y + box.y) * imageWidth + box.x;
    for (let x = 0; x < box.width; x += 1) {
      if (core[row + x] !== 1) continue;
      histogram[binOf(data, (sourceRow + x) * 4)] += 1;
      total += 1;
    }
  }
  if (total === 0) return Uint8Array.from(core);
  blurHistogram(histogram);
  let bestBin = 0;
  for (let i = 1; i < BIN_COUNT; i += 1) if (histogram[i] > histogram[bestBin]) bestBin = i;

  // Mean RGB of the pixels in the winning bin: the bin says WHICH colour, and the
  // mean within it recovers the precision the quantisation threw away.
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = 0; y < box.height; y += 1) {
    const row = y * box.width;
    const sourceRow = (y + box.y) * imageWidth + box.x;
    for (let x = 0; x < box.width; x += 1) {
      if (core[row + x] !== 1) continue;
      const i = (sourceRow + x) * 4;
      if (binOf(data, i) !== bestBin) continue;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n += 1;
    }
  }
  const seed = toYCbCr(r / n, g / n, b / n);
  const limit = tolerance * tolerance;

  const mask = new Uint8Array(box.width * box.height);
  for (let y = 0; y < box.height; y += 1) {
    const row = y * box.width;
    const sourceRow = (y + box.y) * imageWidth + box.x;
    for (let x = 0; x < box.width; x += 1) {
      const local = row + x;
      if (core[local] === 1) {
        mask[local] = 1;
        continue;
      }
      if (bound[local] !== 1) continue;
      const i = (sourceRow + x) * 4;
      const dy = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] - seed.y;
      const dcb = 128 - 0.168736 * data[i] - 0.331264 * data[i + 1] + 0.5 * data[i + 2] - seed.cb;
      const dcr = 128 + 0.5 * data[i] - 0.418688 * data[i + 1] - 0.081312 * data[i + 2] - seed.cr;
      mask[local] = LIGHTNESS_WEIGHT * dy * dy + dcb * dcb + dcr * dcr <= limit ? 1 : 0;
    }
  }
  return mask;
}

// --- mask arithmetic --------------------------------------------------------

/**
 * Keeps only the part of `mask` reachable from the core.
 *
 * SEEDED FROM EVERY CORE PIXEL AT ONCE, not from the largest component. `region.js`
 * takes the largest piece because a click gives it no information about which piece
 * was meant; a lasso does -- the user drew round it. A detached scrap of matching
 * colour in the band is not part of what they circled, and if it were larger than the
 * thing they circled, "largest" would return the scrap.
 *
 * Iterative, like `largestComponent` in `region.js`: a recursive flood over a
 * megapixel region overflows the stack, and it does so quietly enough to look like a
 * wrong answer rather than a crash.
 */
function connectedToCore(mask, core, width, height) {
  const out = new Uint8Array(mask.length);
  const stack = [];
  for (let i = 0; i < mask.length; i += 1) {
    if (core[i] === 1 && mask[i] === 1 && out[i] === 0) {
      out[i] = 1;
      stack.push(i);
    }
  }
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

/**
 * 3x3 majority, in place via one copy.
 *
 * A pixel survives if five of the nine pixels around it (itself included) are set.
 * That removes isolated pixels and fills isolated gaps in one symmetric pass, which
 * is what an open-then-close would do in two and with a bias towards one of them.
 *
 * WHY IT MATTERS MORE HERE THAN FOR A FLOOD FILL. A flood fill's mask is connected by
 * construction and its boundary is as smooth as the art; a per-pixel classifier's is
 * speckled wherever the two colour populations overlap, and every speck on the
 * boundary becomes a one-pixel spike in the contour that the simplifier then spends a
 * vertex on. The vertex budget is the user's control over how editable the result is,
 * so spending it on classifier noise is spending it on nothing.
 */
function majorityFilter(mask, width, height) {
  const source = Uint8Array.from(mask);
  for (let y = 1; y < height - 1; y += 1) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 1) {
      const i = row + x;
      const sum =
        source[i - width - 1] + source[i - width] + source[i - width + 1] +
        source[i - 1] + source[i] + source[i + 1] +
        source[i + width - 1] + source[i + width] + source[i + width + 1];
      mask[i] = sum >= 5 ? 1 : 0;
    }
  }
}
