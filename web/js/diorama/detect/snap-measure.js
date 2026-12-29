/**
 * snap-measure.js -- scores an edge-snapping strategy against the black linework of
 * a real battlemap. MEASUREMENT ONLY: nothing in the app imports this.
 *
 * WHY IT IS A MODULE AND NOT CODE INSIDE THE TOOL THAT RUNS IT. Two node tools want
 * the same measurement -- `server/tools/snap-compare.js`, which prints the full
 * comparison table that chose the default strategy, and `server/tools/diorama-smoke.js`,
 * which runs a smaller version of it every time so the choice cannot silently rot.
 * A measurement implemented twice is two measurements, and the second one to be
 * edited is the one that starts lying.
 *
 * ============================================================================
 * THE GROUND TRUTH IS DARKNESS, AND IT IS DELIBERATELY NOT A DETECTOR.
 * ============================================================================
 *
 * Emanuele's report is the specification: "blacks are outlines". So an outline pixel
 * here is defined by ONE property -- it is among the darkest pixels in the image --
 * plus a shape filter that keeps lines and discards large black areas. No gradient,
 * no ridge response, nothing any candidate strategy computes. That matters because
 * a ground truth built out of the winner's own machinery proves only that the winner
 * agrees with itself, which is stage 1's "a test whose discriminating power depends
 * on the input" wearing a different hat.
 *
 * The `ridge` strategy does gate on darkness too, so there is a partial overlap and
 * it would be dishonest not to say so. Two things keep the comparison fair:
 *
 *   - THE PROBE IS NOT THE ANSWER. Every probe starts a few pixels OFF an outline,
 *     on art that is not dark, and the question is where the snap takes it from
 *     there. "Prefer dark pixels" does not by itself put a vertex on a line centre;
 *     that is what the two losing strategies demonstrate, one of which also prefers
 *     dark pixels.
 *   - THE HEADLINE NUMBER IS A DISTANCE, not a hit rate. `medianInkDistance` is how
 *     far the landed vertex sits from the nearest outline pixel, in image pixels,
 *     which is exactly what Emanuele measured by eye on his screenshot -- and it
 *     is a continuous quantity that cannot be gamed by a definitional boundary.
 *
 * THE CONTROL SET EXISTS FOR THE OTHER FAILURE. A strategy that only ever snapped to
 * ink would score perfectly here and would have broken the coastline tracing that
 * stage 3 built, which is where most of the tool's time saving lives. So
 * `measureSoftBoundaries` runs the same drill on probes near boundaries with NO ink
 * anywhere near them -- a painted shoreline, grass meeting sand -- and asks whether
 * the snap still pulls onto a stronger gradient than the probe sat on. Both numbers
 * have to be good for a strategy to be an improvement, and the comparison prints
 * both.
 */

import { sourcePixels, luminanceAt } from './image-data.js';
import { edgeField, snapToEdge, strengthAt, SNAP_STRATEGIES } from './edge-field.js';

/**
 * Percentile of the map's luminance that counts as "black" for the ground truth.
 *
 * Tighter than the ink gate in `edge-field.js` (8%) on purpose: this is the set of
 * pixels a person would point at and call the outline, not the set a detector is
 * allowed to consider. Clamped for the same reasons the gate is.
 */
const TRUTH_DARK_PERCENTILE = 0.03;
const TRUTH_DARK_MIN = 40;
const TRUTH_DARK_MAX = 110;

/**
 * The window the shape filter looks at, and the fraction of it that may be dark for
 * the centre pixel to count as a LINE rather than as part of a black area.
 *
 * A battlemap has large genuinely black regions -- a shadowed interior, a cave
 * mouth, the sea at night -- and snapping to the middle of one is meaningless: there
 * is no boundary there, and a probe generated inside one would ask the snap to hit a
 * target thousands of pixels wide. The upper bound is what excludes them. The lower
 * bound excludes isolated dark specks, which are dithering rather than linework.
 */
const SHAPE_WINDOW = 11;
const LINE_MIN_FRACTION = 0.04;
const LINE_MAX_FRACTION = 0.45;

/** How far off the outline each probe starts, in image pixels. */
const PROBE_OFFSET = 4;

/** How far from a landed point to look for the nearest outline pixel. */
const SEARCH_RADIUS = 12;

/** The eight directions a probe may be offset in. */
const OFFSETS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [-1, -1],
  [1, -1],
  [-1, 1],
];

/**
 * The ground-truth outline mask: dark, and part of a thin dark structure.
 *
 * Returned as a Uint8Array of 0/1 at image resolution, with the threshold it used,
 * so a caller can print what "black" turned out to mean on this map rather than
 * taking it on faith.
 *
 * @param {Object} source A SourceMap.
 * @returns {{mask: Uint8Array, width: number, height: number, darkLimit: number, inkPixels: number}}
 */
export function outlineTruth(source) {
  const { width, height, data } = sourcePixels(source);
  const darkLimit = deriveTruthDarkLimit(data, width * height);

  const dark = new Uint8Array(width * height);
  for (let i = 0; i < dark.length; i += 1) dark[i] = luminanceAt(data, i * 4) <= darkLimit ? 1 : 0;

  // The shape filter, as a summed-area table so the window count is four lookups
  // per pixel rather than 121. On an 18-megapixel map the naive version is two
  // billion reads and turns a measurement into a coffee break.
  const integral = summedArea(dark, width, height);
  const half = (SHAPE_WINDOW - 1) / 2;
  const windowArea = SHAPE_WINDOW * SHAPE_WINDOW;
  const mask = new Uint8Array(width * height);
  let inkPixels = 0;
  for (let y = half; y < height - half; y += 1) {
    for (let x = half; x < width - half; x += 1) {
      const i = y * width + x;
      if (!dark[i]) continue;
      const count = windowSum(integral, width, x - half, y - half, x + half, y + half);
      const fraction = count / windowArea;
      if (fraction < LINE_MIN_FRACTION || fraction > LINE_MAX_FRACTION) continue;
      mask[i] = 1;
      inkPixels += 1;
    }
  }

  return { mask, width, height, darkLimit, inkPixels };
}

/**
 * Probe points a few pixels off a known outline, spread across the whole map.
 *
 * SPREAD, not clustered, which is why the walk is on a coarse stride rather than
 * taking the first N outline pixels it finds. The first N are all in one corner of
 * one building, and a measurement of one corner of one building is how a strategy
 * that happens to suit that corner wins.
 *
 * Each probe records the outline pixel it came from, so a failure can be looked at:
 * `snap-compare.js` draws exactly these pairs.
 *
 * @param {Object} truth From `outlineTruth`.
 * @param {number} [wanted] How many probes to return.
 * @param {number} [stride] Grid spacing of the search, in image pixels.
 * @returns {Array<{probe: {x: number, y: number}, outline: {x: number, y: number}}>}
 */
export function outlineProbes(truth, wanted = 400, stride = 37) {
  const { mask, width, height } = truth;
  const probes = [];
  for (let y = SEARCH_RADIUS; y < height - SEARCH_RADIUS && probes.length < wanted; y += stride) {
    for (let x = SEARCH_RADIUS; x < width - SEARCH_RADIUS && probes.length < wanted; x += stride) {
      const i = y * width + x;
      if (!mask[i]) continue;
      // Offset in the first direction that leaves the outline entirely: the probe
      // has to sit on art that is NOT the answer, or the snap has nothing to do and
      // every strategy scores a perfect zero.
      for (const [dx, dy] of OFFSETS) {
        const px = x + dx * PROBE_OFFSET;
        const py = y + dy * PROBE_OFFSET;
        if (px < SEARCH_RADIUS || py < SEARCH_RADIUS || px >= width - SEARCH_RADIUS || py >= height - SEARCH_RADIUS) continue;
        if (mask[py * width + px]) continue;
        probes.push({ probe: { x: px + 0.5, y: py + 0.5 }, outline: { x: x + 0.5, y: y + 0.5 } });
        break;
      }
    }
  }
  return probes;
}

/**
 * Runs one strategy over a set of probes and returns how it did.
 *
 * `onInk` is the rate the report leads with as a percentage, but `medianInkDistance`
 * is the number that decided the default: a hit rate collapses every near miss into
 * "wrong" and every direct hit into "right", and the difference between landing 1 px
 * off an outline and 6 px off it is the difference between a vertex that needs no
 * correction and one that does.
 *
 * @param {Object} field From `edgeField`.
 * @param {Object} truth From `outlineTruth`.
 * @param {Array} probes From `outlineProbes`.
 * @param {string} strategy A key of `SNAP_STRATEGIES`.
 * @param {number} [tolerance] Image pixels, the same control the user sets.
 * @returns {Object}
 */
export function measureOutlines(field, truth, probes, strategy, tolerance = 8) {
  const results = probes.map(({ probe, outline }) => {
    const snapped = snapToEdge(field, probe, tolerance, strategy);
    const landed = snapped ?? probe;
    return {
      probe,
      outline,
      landed,
      kind: snapped?.kind ?? 'none',
      snapped: Boolean(snapped),
      onInk: isInk(truth, landed),
      inkDistance: distanceToInk(truth, landed),
      toOutline: Math.hypot(landed.x - outline.x, landed.y - outline.y),
      moved: Math.hypot(landed.x - probe.x, landed.y - probe.y),
    };
  });

  const total = results.length || 1;
  return {
    strategy,
    label: SNAP_STRATEGIES[strategy].label,
    probes: results.length,
    // Fraction that snapped at all. A strategy can lose by being timid as easily as
    // by being wrong, and without this the two look the same in the distance column.
    snapRate: results.filter((entry) => entry.snapped).length / total,
    onInkRate: results.filter((entry) => entry.onInk).length / total,
    medianInkDistance: median(results.map((entry) => entry.inkDistance)),
    meanInkDistance: mean(results.map((entry) => entry.inkDistance)),
    // The failure Emanuele photographed, as its own number: the snap moved the
    // vertex somewhere, and where it went is not the outline.
    movedButMissedRate: results.filter((entry) => entry.snapped && !entry.onInk).length / total,
    medianToOutline: median(results.map((entry) => entry.toOutline)),
    meanMoved: mean(results.map((entry) => entry.moved)),
    results,
  };
}

/**
 * THE CONTROL. The same drill on boundaries with no ink near them, where the
 * gradient field is all there is and stage 3's behaviour is the behaviour we want to
 * keep.
 *
 * Scored as "did the vertex end up on a stronger gradient than it started on",
 * which is the comparison stage 3's harness already used and the only phrasing that
 * cannot pass by luck on textured art.
 */
export function measureSoftBoundaries(field, truth, probes, strategy, tolerance = 8) {
  const results = probes.map(({ probe }) => {
    const snapped = snapToEdge(field, probe, tolerance, strategy);
    const landed = snapped ?? probe;
    return {
      probe,
      landed,
      snapped: Boolean(snapped),
      before: strengthAt(field, probe),
      after: strengthAt(field, landed),
    };
  });
  const total = results.length || 1;
  return {
    strategy,
    probes: results.length,
    snapRate: results.filter((entry) => entry.snapped).length / total,
    improvedRate: results.filter((entry) => entry.after > entry.before).length / total,
    medianGain: median(results.map((entry) => entry.after - entry.before)),
    results,
  };
}

/**
 * Probes near a strong gradient that has NO outline pixel within the search radius
 * -- the painted boundaries region detection is for.
 *
 * It takes the strongest gradient on each grid cell rather than the first one over
 * the threshold, so the control set is made of real boundaries and not of the
 * texture noise that also clears a threshold.
 *
 * "NO INK" MEANS NEITHER DEFINITION OF INK, and that correction is worth recording
 * because the first version of this measurement got it wrong and produced a
 * misleading number. Excluding only the ground-truth outline mask (luminance <= 40)
 * left probes whose radius still contained pixels the FIELD calls ink (its gate is
 * looser, at the 8th percentile), so the ridge strategy correctly preferred a faint
 * dark line there and the control scored it as a regression -- reporting 83.5%
 * against gradient's 91.5% for doing exactly what it was asked to do. A control set
 * has to exclude the thing under test, not a stricter cousin of it.
 */
export function softBoundaryProbes(field, truth, wanted = 200, stride = 53) {
  const { width, height, magnitude, minStrength } = field;
  const probes = [];
  for (let y = SEARCH_RADIUS + 20; y < height - SEARCH_RADIUS - 20 && probes.length < wanted; y += stride) {
    for (let x = SEARCH_RADIUS + 20; x < width - SEARCH_RADIUS - 20 && probes.length < wanted; x += stride) {
      let best = null;
      for (let dy = -6; dy <= 6; dy += 1) {
        for (let dx = -6; dx <= 6; dx += 1) {
          const strength = magnitude[(y + dy) * width + (x + dx)];
          if (strength >= minStrength && (!best || strength > best.strength)) best = { x: x + dx, y: y + dy, strength };
        }
      }
      if (!best) continue;
      if (inkWithin(truth, best.x, best.y, SEARCH_RADIUS)) continue; // not a soft boundary
      if (fieldInkWithin(field, best.x, best.y, SEARCH_RADIUS)) continue; // see the note above
      // The probe starts a few pixels off the edge, as in the outline set, so the
      // snap has somewhere to move it to.
      probes.push({ probe: { x: best.x + PROBE_OFFSET + 0.5, y: best.y + 0.5 }, edge: { x: best.x + 0.5, y: best.y + 0.5 } });
    }
  }
  return probes;
}

/**
 * The whole comparison, for every strategy, as one object a tool can print.
 *
 * PASS THE APP'S OWN FIELD IN when you have one. A dynamic `import()` of this module
 * gets its own instance of `edge-field.js`, and therefore its own WeakMap cache --
 * the stage 3 trap about a test page importing `prefs.js` and reporting the defaults.
 * Here it would mean rebuilding an identical field and decoding the map a second
 * time: 100 MB and a second, measuring a copy. The SCORERS being a second instance
 * is harmless, because they are pure functions of the field; it is the field, where
 * the thresholds and the cache live, that has to be the one the tool actually uses.
 */
export function compareStrategies(source, { probeCount = 400, tolerance = 8, field = edgeField(source) } = {}) {
  const truth = outlineTruth(source);
  const probes = outlineProbes(truth, probeCount);
  const soft = softBoundaryProbes(field, truth, Math.round(probeCount / 2));
  const names = Object.keys(SNAP_STRATEGIES);
  return {
    map: { width: truth.width, height: truth.height },
    truth: { darkLimit: truth.darkLimit, inkPixels: truth.inkPixels, probes: probes.length },
    field: { minStrength: field.minStrength, inkMinStrength: field.inkMinStrength, darkLimit: field.darkLimit },
    soft: { probes: soft.length },
    outlines: names.map((name) => stripResults(measureOutlines(field, truth, probes, name, tolerance))),
    softBoundaries: names.map((name) => stripResults(measureSoftBoundaries(field, truth, soft, name, tolerance))),
  };
}

/**
 * The per-probe detail is megabytes of JSON and the DevTools protocol has to
 * serialise everything it returns, so the summary drops it. A caller that wants to
 * DRAW the failures calls `measureOutlines` directly and keeps the results.
 */
function stripResults(summary) {
  const { results, ...rest } = summary;
  return rest;
}

// --- the ground truth, in detail --------------------------------------------

export function isInk(truth, point) {
  const x = Math.round(point.x - 0.5);
  const y = Math.round(point.y - 0.5);
  if (x < 0 || y < 0 || x >= truth.width || y >= truth.height) return false;
  return truth.mask[y * truth.width + x] === 1;
}

/**
 * Distance from a point to the nearest outline pixel, capped at `SEARCH_RADIUS`.
 *
 * Capped rather than unbounded: a snap that went nowhere near an outline is equally
 * wrong at 12 px and at 400 px, and letting one such probe contribute 400 to a mean
 * would make the mean a report about that one probe. The median is quoted for the
 * same reason and the cap keeps the mean readable alongside it.
 */
export function distanceToInk(truth, point) {
  const cx = Math.round(point.x - 0.5);
  const cy = Math.round(point.y - 0.5);
  let best = SEARCH_RADIUS;
  for (let dy = -SEARCH_RADIUS; dy <= SEARCH_RADIUS; dy += 1) {
    const y = cy + dy;
    if (y < 0 || y >= truth.height) continue;
    const row = y * truth.width;
    for (let dx = -SEARCH_RADIUS; dx <= SEARCH_RADIUS; dx += 1) {
      const x = cx + dx;
      if (x < 0 || x >= truth.width) continue;
      if (!truth.mask[row + x]) continue;
      const distance = Math.hypot(dx, dy);
      if (distance < best) best = distance;
    }
  }
  return best;
}

/** The same question asked of the detector's own ink field; see the note above. */
function fieldInkWithin(field, cx, cy, radius) {
  for (let y = cy - radius; y <= cy + radius; y += 1) {
    if (y < 0 || y >= field.height) continue;
    const row = y * field.width;
    for (let x = cx - radius; x <= cx + radius; x += 1) {
      if (x < 0 || x >= field.width) continue;
      if (field.ink[row + x] >= field.inkMinStrength) return true;
    }
  }
  return false;
}

function inkWithin(truth, cx, cy, radius) {
  for (let y = cy - radius; y <= cy + radius; y += 1) {
    if (y < 0 || y >= truth.height) continue;
    const row = y * truth.width;
    for (let x = cx - radius; x <= cx + radius; x += 1) {
      if (x < 0 || x >= truth.width) continue;
      if (truth.mask[row + x]) return true;
    }
  }
  return false;
}

function deriveTruthDarkLimit(data, pixels) {
  const histogram = new Uint32Array(256);
  for (let i = 0; i < pixels; i += 1) histogram[Math.round(luminanceAt(data, i * 4))] += 1;
  const target = pixels * TRUTH_DARK_PERCENTILE;
  let seen = 0;
  for (let value = 0; value < 256; value += 1) {
    seen += histogram[value];
    if (seen >= target) return Math.min(TRUTH_DARK_MAX, Math.max(TRUTH_DARK_MIN, value));
  }
  return TRUTH_DARK_MAX;
}

/** Summed-area table of a 0/1 mask, one row and column of zeros at the top-left. */
function summedArea(mask, width, height) {
  const stride = width + 1;
  const integral = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    for (let x = 0; x < width; x += 1) {
      rowSum += mask[y * width + x];
      integral[(y + 1) * stride + (x + 1)] = integral[y * stride + (x + 1)] + rowSum;
    }
  }
  return integral;
}

function windowSum(integral, width, x0, y0, x1, y1) {
  const stride = width + 1;
  return (
    integral[(y1 + 1) * stride + (x1 + 1)] -
    integral[y0 * stride + (x1 + 1)] -
    integral[(y1 + 1) * stride + x0] +
    integral[y0 * stride + x0]
  );
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function mean(values) {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}
