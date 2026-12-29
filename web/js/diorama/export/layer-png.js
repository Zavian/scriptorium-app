/**
 * layer-png.js -- turning one polygon into one PNG that Tabletop Simulator will
 * accept as a custom token.
 *
 * THIS IS THE FILE THAT CAN BE SUBTLY WRONG. Everything else in the diorama
 * workspace shows its mistakes on screen; this one produces a perfectly valid PNG
 * that only misbehaves after it has been uploaded and imported into TTS. So the
 * invariants it has to satisfy are listed here in full, with what each one is
 * protecting against, and each is implemented in one clearly marked step below.
 * They come from `docs/diorama-maker.md` (section "How Tabletop Simulator
 * consumes the output", collected as D6).
 *
 *   1. FULL SOURCE DIMENSIONS, NEVER CROPPED. The PNG is exactly the source
 *      map's width and height, with the shape drawn in place and transparency
 *      everywhere else. Cropping to the shape's bounding box would make smaller
 *      files and destroy the whole product: identical dimensions are the only
 *      thing that makes a dozen layers stack in registration when they are
 *      dropped into TTS one at a time.
 *
 *   2. A TRANSPARENT BORDER AROUND THE WHOLE IMAGE, ALWAYS. TTS's own advice, and
 *      not exposed as an option -- an option that must always be on is a bug
 *      waiting for someone to turn it off. It means the alpha tracer never has
 *      ink touching the frame, where it cannot tell an edge from the end of the
 *      image.
 *
 *   3. BLEED UNDER THE EDGE. The silhouette is grown a few pixels outward so that
 *      where two layers meet, the upper one extends *under* the lower one.
 *      Without it, stacked layers show hairline seams of background between them.
 *      Invisible when present, immediately visible when absent.
 *
 *   4. EDGE COLOUR SAMPLED FROM INSIDE THE POLYGON, NEVER ON THE BOUNDARY. TTS
 *      derives the colour of the extruded cliff face from the pixels nearest the
 *      outline. Battlemap art is anti-aliased, so the pixels exactly on a painted
 *      boundary are a blend of the two regions either side -- sample those and
 *      every cliff comes out a muddy average of grass and water. Nothing about
 *      the exported PNG makes that visible; you find out in game. This is the
 *      reason for the erode/smear/clip dance in `buildLayerPatch` below.
 *
 *   5. BINARY ALPHA. Not stated in the design doc -- measured from the ground
 *      truth in `docs/diorama-reference/`, where every hand-cut layer uses alpha
 *      0 or 255 and nothing in between. TTS thresholds the alpha channel at a
 *      value we do not know, so an anti-aliased edge makes the traced outline
 *      depend on that unknown. A hard edge removes the variable, and TTS's merge
 *      distance smooths the outline in game anyway (D4), so the jaggedness a hard
 *      edge would otherwise cost is thrown away regardless.
 *
 * TWO LATER ADDITIONS, each a step near the end and neither touching the five
 * above: STEP 5 cuts one hole-free PIECE out of a holed layer (stage 6,
 * decision 47; the pieces themselves come from export/pieces.js), and STEP 4b
 * paints an optional SIDE BORDER so the token's extruded sides are one even
 * colour (decision 48).
 *
 * WHAT IS NOT HERE, on purpose: outline simplification matched to TTS's merge
 * distance (D6 invariant 7). What is exported is what was drawn.
 */

import { normaliseBorder } from '../model/shape.js';

/**
 * How far inside the polygon the edge colour is sampled from, in source pixels.
 *
 * Three is enough to clear the anti-aliased band on a typical battlemap (a
 * painted boundary blends over one or two pixels) without pulling the cliff
 * colour in from a different region on a narrow feature. It is an open question
 * in the design doc whether the right number scales with map resolution; it is
 * exposed as an option so that can be answered by looking at a stack in game
 * rather than by arguing about it here.
 */
export const DEFAULT_SAMPLE_INSET = 3;

/** How far the silhouette grows outward, in source pixels. See invariant 3. */
export const DEFAULT_BLEED = 4;

/**
 * The always-on transparent margin, in source pixels. See invariant 2.
 *
 * Not an option. Four pixels is more than TTS asks for and is invisible against
 * a 3600px map, so there is no reason to ever want it smaller and one good
 * reason not to offer the choice.
 */
export const IMAGE_BORDER = 4;

/** Below this the alpha channel is cleared, above it is filled. See invariant 5. */
const ALPHA_THRESHOLD = 128;

/**
 * Renders one shape as a full-size layer PNG on a canvas.
 *
 * @param {Object} source A SourceMap: `{width, height, image}`.
 * @param {Array<Array<{x: number, y: number}>>} rings The shape's rings, in
 *   image space. Stage 1 always passes exactly one (`[shape.points]`); the
 *   parameter is a list because stage 2's hole splitting produces several, and
 *   this is the seam it grows through.
 * @param {Object} [options]
 * @param {number} [options.bleed]
 * @param {number} [options.sampleInset]
 * @param {?Function} [options.shade] Paints on the finished layer without touching its
 *   alpha: `shade(patch, {x, y}, border)`. See export/shadows.js (decision 54).
 * @returns {{canvas: HTMLCanvasElement, stats: Object}}
 */
export function renderLayerPng(source, rings, options = {}) {
  const bleed = clampNonNegative(options.bleed ?? DEFAULT_BLEED);
  const sampleInset = clampNonNegative(options.sampleInset ?? DEFAULT_SAMPLE_INSET);

  // INVARIANT 1. The output canvas is the source map's size and nothing else.
  // Every other size in this function is an intermediate.
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d');

  const border = normaliseBorder(options.border);
  const patch = buildLayerPatch(source, rings, { bleed, sampleInset, clip: options.clip ?? null, border, shade: options.shade ?? null });
  if (patch) ctx.drawImage(patch.canvas, patch.x, patch.y);

  return {
    canvas,
    stats: {
      width: canvas.width,
      height: canvas.height,
      bleed,
      sampleInset,
      border: IMAGE_BORDER,
      sideBorder: border,
      patch: patch ? { x: patch.x, y: patch.y, width: patch.canvas.width, height: patch.canvas.height } : null,
    },
  };
}

/**
 * Builds the shape's pixels on a canvas the size of its bounding box, and says
 * where that canvas belongs in the full-size output.
 *
 * WORKING AT BOUNDING-BOX SIZE IS NOT CROPPING THE EXPORT. Invariant 1 is about
 * the file; this is an intermediate. The smear in step 3 is a fixed number of
 * full-canvas composites, so doing it over 18 megapixels of mostly-empty map when
 * the shape covers 0.03% of it is pure waste -- `pillarus.png` in the reference
 * folder is exactly that case. Confining the work to the shape makes the export
 * cost proportional to the shape rather than to the map, which is what keeps a
 * 5040px-tall battlemap feeling instant.
 *
 * @returns {?{canvas: HTMLCanvasElement, x: number, y: number}} null when the
 *   shape has no area inside the drawable region.
 */
function buildLayerPatch(source, rings, { bleed, sampleInset, clip, border, shade }) {
  const grow = bleed + sampleInset + 2; // +2 so anti-aliased fringes have room
  const region = drawableRegion(source);
  const box = intersectRects(growRect(ringsBounds(rings), grow), region);
  if (!box || box.width < 1 || box.height < 1) return null;

  const width = Math.ceil(box.width);
  const height = Math.ceil(box.height);
  const originX = Math.floor(box.x);
  const originY = Math.floor(box.y);

  const work = createCanvas(width, height);
  const ctx = work.getContext('2d');
  const path = pathFor(rings);

  // STEPS 1 AND 2 SPEAK IN IMAGE COORDINATES; STEPS 3 AND 4 SPEAK IN CANVAS
  // COORDINATES. The translate below is therefore scoped with save/restore rather
  // than left on the context.
  //
  // This is not tidiness. `canvas.getContext('2d')` hands back the SAME context
  // object every time, transform and all -- so a translate left in place silently
  // applies to the dilation in step 3 and to the mask composite in step 4, both of
  // which draw whole canvases at (0, 0) and mean it. The first version of this
  // function left it on, the mask landed entirely off-canvas, `destination-in`
  // dutifully kept the nothing that overlapped, and the export produced a
  // correctly sized, correctly bordered, perfectly empty PNG. Every invariant
  // check passed against it. What caught it was a check for whether there was any
  // ink at all.
  ctx.save();
  ctx.translate(-originX, -originY);

  // --- STEP 1: the interior mask, eroded by the sampling inset ---------------
  //
  // Fill the polygon, then erase a band `sampleInset` wide centred on its own
  // outline. A stroke of width 2*s with round joins removes exactly s inward and
  // s outward, so what is left is the polygon shrunk by s -- a true erosion with
  // a round structuring element, done by the rasteriser instead of by computing
  // an offset polygon by hand. Offsetting a polygon analytically is where
  // self-intersections and collapsed necks live; this has neither.
  ctx.fillStyle = '#ffffff';
  fillRegion(ctx, rings);
  ctx.globalCompositeOperation = 'destination-out';
  strokeBand(ctx, path, sampleInset * 2);
  ctx.globalCompositeOperation = 'source-over';

  // --- STEP 2: paint ONLY interior pixels (invariant 4) ---------------------
  //
  // `source-in` keeps the incoming image where the mask already has alpha. The
  // anti-aliased boundary band of the original art is outside the eroded mask, so
  // it never enters the layer at all -- which is the whole point.
  ctx.globalCompositeOperation = 'source-in';
  ctx.drawImage(source.image, 0, 0);
  ctx.restore(); // back to canvas coordinates, and to `source-over`

  // --- STEP 3: smear those interior colours outward -------------------------
  //
  // The layer now stops `sampleInset` short of the real outline, and needs to
  // reach `bleed` beyond it. Dilating the painted pixels fills that band with the
  // nearest interior colour, so the cliff face varies around the perimeter the way
  // the terrain does instead of being one flat average.
  //
  // SMEAR GENEROUSLY, CLIP EXACTLY. This dilation is allowed to overshoot,
  // because step 4 cuts the silhouette to the true shape afterwards. That is what
  // makes a crude 8-neighbour dilation the right tool: it only has to cover the
  // band, not define it.
  dilate(work, sampleInset + bleed + 1);

  // --- STEP 4: the exact silhouette (invariants 2, 3 and 5) ----------------
  const mask = buildSilhouetteMask({ width, height, originX, originY, rings, bleed, region });
  ctx.globalCompositeOperation = 'destination-in';
  ctx.drawImage(mask, 0, 0);
  ctx.globalCompositeOperation = 'source-over';

  // INVARIANT 5, second half. The mask is binary, but `destination-in` multiplies
  // it by whatever alpha the smeared layer already had -- and step 2's
  // anti-aliased erosion left a partial-alpha fringe that the dilation does not
  // always carry all the way to 255. Multiplying binary by partial gives partial,
  // so the layer itself has to be hardened too. Hardening BOTH is what makes the
  // final outline exactly the mask's outline rather than something a fraction
  // inside or outside it.
  hardenAlpha(ctx, width, height);

  // --- STEP 4b (decision 48): the SIDE BORDER --------------------------------
  //
  // TTS colours each side face from the edge pixel above it, so an edge that
  // changes colour every pixel -- which painted art always does, even sampled
  // from inside -- extrudes as vertical streaks. Painting the outer few pixels
  // ONE EVEN COLOUR makes the side one even colour. Before the piece clip, so a
  // seam inside a holed layer keeps its art: that side face is hidden against
  // the neighbouring piece, and a band there would only show from above.
  if (border.width > 0) paintSideBorder(work, border);

  // --- STEP 4c (decision 54): SHADOWS, last of the colour steps ----------------
  //
  // After the side colours are settled, so a shadow cannot darken a side face, and
  // before the piece clip, so a seam gets no unshaded line along it.
  shade?.(work, { x: originX, y: originY }, border);

  // --- STEP 5 (stage 6, decision 47): one PIECE of a holed layer ------------
  //
  // A layer with holes is exported as several hole-free pieces
  // (export/pieces.js). Each is this same render, cut to its piece -- the clip
  // grown by the bleed, so the two pieces either side of a seam overlap rather
  // than leaving a hairline of map between them in game. Applied last and to an
  // already binary layer, with a binary clip, so invariant 5 still holds.
  if (clip) {
    const grown = createCanvas(clip.canvas.width, clip.canvas.height);
    grown.getContext('2d').drawImage(clip.canvas, 0, 0);
    dilate(grown, bleed + 1);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(grown, clip.x - originX, clip.y - originY);
    ctx.globalCompositeOperation = 'source-over';
    hardenAlpha(ctx, width, height);
  }

  return { canvas: work, x: originX, y: originY };
}

/**
 * The side border (decision 48), on an already binary patch: every opaque pixel
 * within `border.width` of a transparent one is recoloured -- with `border.colour`,
 * or, when that is null, with the layer's own colour BLURRED, so the band follows
 * the art's colour round the layer (green beside the grass, grey beside the wall)
 * but changes slowly rather than every pixel.
 *
 * The blur is weighted by alpha for free: canvas filters work on premultiplied
 * colour and `getImageData` divides it back out, so a blurred edge pixel is the
 * average of the OPAQUE pixels near it, with no darkening from the transparent
 * side. Alpha is untouched, so invariant 5 (binary alpha) still holds.
 */
function paintSideBorder(work, border) {
  const { width, height } = work;
  const inner = createCanvas(width, height);
  const innerCtx = inner.getContext('2d');
  innerCtx.drawImage(work, 0, 0);
  erode(inner, border.width);

  const ctx = work.getContext('2d');
  const data = ctx.getImageData(0, 0, width, height);
  const pixels = data.data;
  const core = innerCtx.getImageData(0, 0, width, height).data;
  let fill = null;
  let smooth = null;
  if (border.colour) {
    fill = [1, 3, 5].map((i) => parseInt(border.colour.slice(i, i + 2), 16));
  } else {
    const blurred = createCanvas(width, height);
    const blurCtx = blurred.getContext('2d');
    blurCtx.filter = `blur(${Math.max(4, border.width * 2)}px)`;
    blurCtx.drawImage(work, 0, 0);
    smooth = blurCtx.getImageData(0, 0, width, height).data;
  }
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] === 0 || core[i + 3] >= ALPHA_THRESHOLD) continue;
    const colour = fill ?? (smooth[i + 3] > 0 ? [smooth[i], smooth[i + 1], smooth[i + 2]] : null);
    if (!colour) continue;
    pixels[i] = colour[0];
    pixels[i + 1] = colour[1];
    pixels[i + 2] = colour[2];
  }
  ctx.putImageData(data, 0, 0);
}

/** The opposite of `dilate`: a pixel survives a pass only if all eight neighbours are opaque. */
function erode(canvas, radius) {
  const ctx = canvas.getContext('2d');
  const scratch = createCanvas(canvas.width, canvas.height);
  const scratchCtx = scratch.getContext('2d');
  for (let pass = 0; pass < radius; pass += 1) {
    scratchCtx.clearRect(0, 0, scratch.width, scratch.height);
    scratchCtx.drawImage(canvas, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    for (const [dx, dy] of NEIGHBOURS) ctx.drawImage(scratch, dx, dy);
    ctx.globalCompositeOperation = 'source-over';
  }
}

/**
 * Fills the layer's REGION: the first ring, minus every later ring (stage 6's
 * holes, decision 47). Erasing the holes rather than relying on a fill rule means
 * the winding of a hole does not matter and a hole drawn partly outside its layer
 * removes nothing outside it -- even-odd would turn that part INTO layer.
 */
function fillRegion(ctx, rings) {
  const [outer, ...holes] = rings;
  if (!outer || outer.length < 3) return;
  const previous = ctx.globalCompositeOperation;
  ctx.fill(pathFor([outer]));
  if (holes.length > 0) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fill(pathFor(holes));
  }
  ctx.globalCompositeOperation = previous;
}

/**
 * The layer's final alpha: the polygon grown by `bleed`, clipped to the drawable
 * region, with a hard edge.
 */
function buildSilhouetteMask({ width, height, originX, originY, rings, bleed, region }) {
  const mask = createCanvas(width, height);
  const ctx = mask.getContext('2d');
  ctx.save();
  ctx.translate(-originX, -originY);

  // INVARIANT 2. Clip to the drawable region first, so nothing below can put ink
  // in the border however far the bleed reaches.
  ctx.beginPath();
  ctx.rect(region.x, region.y, region.width, region.height);
  ctx.clip();

  // INVARIANT 3. Fill plus a stroke of width 2*bleed is the polygon dilated by
  // `bleed` -- the same rasteriser trick as the erosion in step 1, run outward.
  const path = pathFor(rings);
  ctx.fillStyle = '#ffffff';
  fillRegion(ctx, rings);
  if (bleed > 0) {
    ctx.strokeStyle = '#ffffff';
    strokeBand(ctx, path, bleed * 2);
  }
  ctx.restore();

  // INVARIANT 5. Fill and stroke are anti-aliased, so the mask has a one-pixel
  // fringe of partial alpha. Threshold it away.
  hardenAlpha(ctx, width, height);
  return mask;
}

/**
 * Grows every painted pixel outward by `radius`, one pixel per pass in all eight
 * directions.
 *
 * Cost is `radius` passes of nine full-canvas composites, on a canvas the size of
 * the shape's bounding box rather than the map (see `buildLayerPatch`). One pixel
 * per pass rather than a doubling schedule is deliberate: a larger step can leave
 * unpainted pixels inside a narrow neck, and a pinhole in the middle of an
 * exported layer is exactly the kind of defect nobody notices until it is in
 * game. Correct and measurable beats clever here -- an export is a one-off, not a
 * frame budget.
 *
 * Drawing through a scratch copy rather than the canvas onto itself: self-source
 * `drawImage` is legal but its interaction with a composite operation is the sort
 * of thing browsers differ on, and the copy costs one draw per pass.
 */
function dilate(canvas, radius) {
  if (radius <= 0) return;
  const ctx = canvas.getContext('2d');
  const scratch = createCanvas(canvas.width, canvas.height);
  const scratchCtx = scratch.getContext('2d');

  for (let pass = 0; pass < radius; pass += 1) {
    scratchCtx.clearRect(0, 0, scratch.width, scratch.height);
    scratchCtx.drawImage(canvas, 0, 0);
    // `destination-over` means an already-painted pixel keeps its own colour, so
    // colour flows outward from the interior and never back inward over it.
    ctx.globalCompositeOperation = 'destination-over';
    for (const [dx, dy] of NEIGHBOURS) ctx.drawImage(scratch, dx, dy);
    ctx.globalCompositeOperation = 'source-over';
  }
}

/**
 * The eight offsets a pass smears by, ORTHOGONALS FIRST.
 *
 * The order is load-bearing, not cosmetic. Drawing the copy at offset (dx, dy)
 * fills pixel p from the pixel at p - (dx, dy), and `destination-over` means the
 * first offset to reach an unpainted pixel is the one whose colour it keeps. With
 * the diagonals listed first, a pixel on a straight vertical edge takes its colour
 * from a pixel diagonally inward -- so after seven passes the cliff colour for the
 * whole edge is read from seven pixels in AND seven pixels along, a systematic
 * skew that follows no feature of the terrain. Orthogonals first makes the walk
 * perpendicular to the edge, which is what "sampled from just inside" means.
 *
 * (Found by a check asking which source pixel the exported edge colour was a copy
 * of: it was on the diagonal, not on the inward normal.)
 */
const NEIGHBOURS = [
  [0, -1], [0, 1], [-1, 0], [1, 0],
  [-1, -1], [1, -1], [-1, 1], [1, 1],
];

/** Alpha becomes 0 or 255, nothing between. See invariant 5. */
function hardenAlpha(ctx, width, height) {
  const data = ctx.getImageData(0, 0, width, height);
  const pixels = data.data;
  for (let i = 3; i < pixels.length; i += 4) {
    pixels[i] = pixels[i] >= ALPHA_THRESHOLD ? 255 : 0;
  }
  ctx.putImageData(data, 0, 0);
}

/**
 * Strokes `path` as a band of the given width.
 *
 * Round joins and caps are what make the stroke equivalent to a morphological
 * operation with a disc: a mitre join would spike outward at a sharp corner and
 * grow the shape by much more than the requested distance there.
 */
function strokeBand(ctx, path, width) {
  if (width <= 0) return;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke(path);
}

/** The rectangle ink is allowed in: the image minus the transparent border. */
export function drawableRegion(source) {
  return {
    x: IMAGE_BORDER,
    y: IMAGE_BORDER,
    width: Math.max(0, source.width - IMAGE_BORDER * 2),
    height: Math.max(0, source.height - IMAGE_BORDER * 2),
  };
}

/** @returns {Path2D} */
export function pathFor(rings) {
  const path = new Path2D();
  for (const ring of rings) {
    if (!ring || ring.length < 2) continue;
    path.moveTo(ring[0].x, ring[0].y);
    for (let i = 1; i < ring.length; i += 1) path.lineTo(ring[i].x, ring[i].y);
    path.closePath();
  }
  return path;
}

/**
 * A filename that carries the height, because that is the number the user has to
 * type into TTS's thickness field for this layer and there are a dozen of them.
 * Thirteen files called `layer.png` in a downloads folder is the failure this
 * avoids.
 */
export function layerFileName(mapName, shape) {
  const map = safePart(mapName) || 'map';
  const layer = safePart(shape.name) || 'layer';
  const height = String(shape.height).replace('.', '-');
  return `${map}__${layer}__h${height}.png`;
}

/** The whole map with the ground's shadows on it (export/shadows.js). */
export function shadedMapFileName(mapName) {
  return `${safePart(mapName) || 'map'}__map-with-shadows.png`;
}

/** Windows-safe, space-free, and recognisable in a folder listing. */
function safePart(value) {
  return String(value ?? '')
    .replace(/[\\/:*?"<>|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
    .replace(/ /g, '-');
}

// --- small geometry helpers -------------------------------------------------

function ringsBounds(rings) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) {
    for (const point of ring) {
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function growRect(rect, amount) {
  if (!rect) return null;
  return {
    x: rect.x - amount,
    y: rect.y - amount,
    width: rect.width + amount * 2,
    height: rect.height + amount * 2,
  };
}

function intersectRects(a, b) {
  if (!a || !b) return null;
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

function createCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  return canvas;
}

function clampNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}
