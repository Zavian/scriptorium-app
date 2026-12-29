/**
 * image-data.js -- the source battlemap's pixels, decoded once and kept.
 *
 * WHY THIS IS A MODULE AND NOT TWO LINES INSIDE EACH DETECTOR. Both detectors
 * (edge snapping and region tracing) need the same thing: an RGBA byte array at
 * the map's own resolution, in IMAGE space, so a pixel index and a polygon vertex
 * mean the same coordinate. Getting that costs a full-size offscreen canvas and a
 * `getImageData` -- on the benchmark map that is 3600 x 5040 x 4 bytes, about
 * 72 MB and a few hundred milliseconds. Doing it twice, or once per click, is the
 * difference between a tool that feels instant after the first use and one that
 * stalls every time.
 *
 * SO IT IS CACHED PER SOURCE MAP, in a WeakMap keyed on the SourceMap object. A
 * WeakMap rather than a plain one because loading a new map drops the old
 * SourceMap, and 72 MB of pixels for a map nobody can see any more is exactly the
 * kind of leak that turns into "the tool gets slower the longer you use it".
 *
 * NOTHING HERE MUTATES THE PIXELS. Callers get the same array every time; treat it
 * as read-only. If a detector ever needs to write, it allocates its own mask (see
 * detect/region.js), because two detectors sharing a scratch buffer is a bug that
 * only appears when both have been used in the same session.
 *
 * `willReadFrequently: true` on the context is not cosmetic: without it Chrome
 * keeps the canvas on the GPU and every `getImageData` is a readback, which is the
 * slow path for exactly the one operation this module exists to do.
 */

/** @type {WeakMap<Object, {width: number, height: number, data: Uint8ClampedArray}>} */
const cache = new WeakMap();

/**
 * RGBA bytes of the whole source map, in image space.
 *
 * @param {Object} source A SourceMap from model/source-map.js.
 * @returns {{width: number, height: number, data: Uint8ClampedArray}}
 */
export function sourcePixels(source) {
  const cached = cache.get(source);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // No smoothing and no transform: one canvas pixel is one image pixel, which is
  // the invariant every index arithmetic below and in the detectors relies on.
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source.image, 0, 0);
  const { data } = ctx.getImageData(0, 0, source.width, source.height);

  const pixels = { width: source.width, height: source.height, data };
  cache.set(source, pixels);
  return pixels;
}

/** True when `sourcePixels` would return immediately. Used to warn before a stall. */
export function pixelsReady(source) {
  return Boolean(source) && cache.has(source);
}

/**
 * How many source pixels go into one preview pixel, per axis.
 *
 * 6 WAS MEASURED, NOT CHOSEN. Every stage of a region trace -- the fill, the
 * largest-component pass, the contour walk -- is linear in pixel count, so the only
 * question is how far the map can be shrunk before the ghost stops resembling what
 * the click will produce. Clicking the sea on the benchmark map (3600 x 5040), in
 * the project's headless Chrome:
 *
 *     step   median   worst    traced area     bounding box vs
 *            per move          vs full trace   the full trace
 *     ----   ------   -----    -------------   ---------------
 *     full   1006 ms  --       --              --
 *     2       187 ms  197 ms   1.005           116 px
 *     3        82 ms   96 ms   0.998            14 px
 *     4        51 ms   56 ms   1.005           117 px
 *     5        27 ms   33 ms   1.021           116 px
 *     6        20 ms   22 ms   0.993            19 px
 *     8        12 ms   14 ms   1.022           115 px
 *
 * READ THE COST COLUMN FIRST: the full-resolution trace is a full SECOND, which is
 * why the preview cannot simply be the real detector run more often. At step 6 it is
 * about one frame at 60 Hz, which is the point where the ghost stops feeling like
 * something arriving and starts feeling like something following the cursor.
 *
 * THE ACCURACY COLUMNS ARE NOT A TREND, and it is worth saying so rather than
 * reading one into them. The bounding-box column swings between about 15 px and
 * about 116 px with no relation to the step, because it is dominated by whether one
 * small detached scrap of shoreline falls inside the sampled grid -- a 3 % change in
 * a box on a 5040 px map. The traced AREA, which is the quantity a person actually
 * judges a ghost by, stays within 2 % of the full trace at every step in the table.
 * So accuracy did not decide this; cost did.
 *
 * 8 WAS LEFT ON THE TABLE DELIBERATELY. It is twice as cheap again and the margin
 * was not needed: at step 6 a feature has to be about six source pixels across to
 * survive, which on a 3600 px battlemap is already fine detail, and going further
 * buys speed nobody can perceive at a cost in fidelity somebody might.
 *
 * THE GHOST IS NOT THE ANSWER and does not have to be exact -- the click runs the
 * real detector at full resolution. It has to be close enough to decide "yes, that
 * is the region I meant".
 */
export const PREVIEW_STEP = 6;

/** @type {WeakMap<Object, Map<number, Object>>} */
const previewCache = new WeakMap();

/**
 * A downsampled copy of the map's pixels, for the hover preview.
 *
 * POINT-SAMPLED, NOT AVERAGED, and that is deliberate rather than lazy. Averaging a
 * 4 x 4 block blends across boundaries, so every edge in the preview becomes a band
 * of intermediate colours that belongs to neither region -- and the flood fill then
 * either leaks through it or stops short of it, depending on the tolerance. Taking
 * one real pixel per block keeps every preview pixel a colour that genuinely exists
 * in the art, which is what the seed colour is compared against. The cost is a
 * slightly ragged ghost outline, which the simplifier smooths anyway.
 *
 * It is built with plain array indexing rather than by drawing into a smaller
 * canvas, because `drawImage` would resample -- the averaging this is avoiding --
 * and because the full-size pixels are already in memory by the time anything asks
 * for this.
 *
 * Cached per map AND per step, in a WeakMap, so it is dropped with the map like
 * everything else here. At step 6 it is 2 MB against the 72 MB of full-size RGBA
 * that it is derived from.
 *
 * @param {Object} source A SourceMap.
 * @param {number} [step]
 * @returns {{width: number, height: number, data: Uint8ClampedArray, step: number}}
 */
export function previewPixels(source, step = PREVIEW_STEP) {
  let bySize = previewCache.get(source);
  if (!bySize) {
    bySize = new Map();
    previewCache.set(source, bySize);
  }
  const cached = bySize.get(step);
  if (cached) return cached;

  const full = sourcePixels(source);
  const width = Math.max(1, Math.floor(full.width / step));
  const height = Math.max(1, Math.floor(full.height / step));
  const data = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    // The middle of the block rather than its corner, so the sample is the colour
    // of the area the preview pixel stands for rather than of its top-left seam.
    const sourceRow = Math.min(full.height - 1, y * step + (step >> 1)) * full.width;
    for (let x = 0; x < width; x += 1) {
      const from = (sourceRow + Math.min(full.width - 1, x * step + (step >> 1))) * 4;
      const to = (y * width + x) * 4;
      data[to] = full.data[from];
      data[to + 1] = full.data[from + 1];
      data[to + 2] = full.data[from + 2];
      data[to + 3] = 255;
    }
  }

  const pixels = { width, height, data, step };
  bySize.set(step, pixels);
  return pixels;
}

/** True when `previewPixels` would return immediately. */
export function previewReady(source, step = PREVIEW_STEP) {
  return Boolean(source) && Boolean(previewCache.get(source)?.has(step));
}

/**
 * Rec. 709 luminance of one pixel, 0-255.
 *
 * Luminance rather than a per-channel gradient because a battlemap's boundaries
 * are drawn as tonal changes -- a dark shoreline, a shadowed wall base -- and
 * three channels of Sobel would cost three times as much to find the same edges.
 * The case it misses is a boundary between two colours of equal lightness; region
 * detection is the tool for those (see the design doc's "two kinds of shape").
 */
export function luminanceAt(data, index) {
  return 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
}

/**
 * RGB -> YCbCr. Lightness in one number, colour in two.
 *
 * WHY THIS AND NOT RGB, WHICH IS THE OBVIOUS CHOICE AND IS WRONG HERE. Measured
 * against the hand-cut `just_ground.png` on the benchmark map: flood-filling the
 * sea by RGB distance from the clicked pixel scores an IoU of **0.57** against the
 * ground truth at any tolerance — raise it and the fill leaks into the land before
 * it has covered the water. The same fill on chroma alone scores **0.99**.
 *
 * The reason is what painted map art does. A region's LIGHTNESS varies enormously
 * within itself — the sea here has wave crests, foam, shadow under the cliffs, a
 * lighter shelf near the shore — while its HUE barely moves at all: it is blue from
 * edge to edge. RGB distance mixes the two, so a tolerance wide enough to include a
 * white-capped wave is also wide enough to include pale sand. Splitting them lets
 * the fill be generous about brightness and strict about colour, which is the
 * distinction that actually separates sea from land.
 *
 * YCbCr rather than CIELAB: the conversion is three multiply-adds per pixel against
 * a cube root and a matrix, it runs 18 million times per click, and nothing here
 * needs perceptual uniformity — only "is this the same colour, ignoring how bright".
 *
 * THE COROLLARY IS THE DESIGN DOC'S WARNING, SHARPENED. Ignoring lightness means
 * two near-neutral greys at different brightness are the SAME colour to this
 * detector. On the reference map the castle walls and the courtyard floor are both
 * near-neutral grey, so they do not merely fail to separate — they are
 * indistinguishable by construction. Region detection is for organic boundaries;
 * architecture is drawn by hand with edge snapping. Do not try to fix this with a
 * tolerance.
 */
export function toYCbCr(r, g, b) {
  return {
    y: 0.299 * r + 0.587 * g + 0.114 * b,
    cb: 128 - 0.168736 * r - 0.331264 * g + 0.5 * b,
    cr: 128 + 0.5 * r - 0.418688 * g - 0.081312 * b,
  };
}

/**
 * How much of the lightness difference counts towards "a different colour".
 *
 * NOT ZERO, deliberately, even though zero scores marginally better on this one
 * map. At zero, black and white are the same colour — they have identical chroma —
 * so a fill started on a dark shadow would run straight through a white highlight
 * into whatever is on the other side of it. 0.15 keeps a gross lightness change
 * meaningful while leaving the ordinary within-region variation of painted art
 * comfortably inside any usable tolerance. Measured: at 0.15 the sea fill holds an
 * IoU above 0.97 from three different seed points across tolerances 32 to 40, which
 * is the flat part of the curve and the reason the default sits in the middle of it.
 */
export const LIGHTNESS_WEIGHT = 0.15;
