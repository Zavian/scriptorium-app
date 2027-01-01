/**
 * view.js -- draws the diorama workspace, once per animation frame.
 *
 * Stateless, in the same way `render/scene.js` is for the handout editor: it is
 * handed the camera, the document and the current interaction state, and it
 * paints them. It never reads the store and keeps no display list, so "the screen
 * is wrong" is always a question about the data.
 *
 * WORLD SPACE HERE IS THE SOURCE MAP'S PIXELS. The handout editor has an infinite
 * canvas holding many sheets at arbitrary positions, so it needs world, page and
 * screen. A diorama has exactly one map, so the map's top-left is the world
 * origin and one world unit is one source pixel. That collapses two of the three
 * coordinate spaces into one and removes the whole class of bug that comes from
 * confusing them -- a polygon vertex is a pixel of the map, everywhere, in the
 * model, in the renderer and in the exporter.
 *
 * `render/camera.js` is reused unchanged: it is pure world<->screen arithmetic
 * with no knowledge of handouts, which is exactly what this needs.
 */

import { allVertices, centroid } from '../model/shape.js';
import { IMAGE_BORDER } from '../export/layer-png.js';
import { hatchPattern, strokeTwoTone, ISOLATE_VEIL } from './overlay-style.js';

const VOID_COLOUR = '#101014';
const GRID_COLOUR = 'rgba(255, 255, 255, 0.045)';
const MAP_EDGE = 'rgba(0, 0, 0, 0.6)';

/**
 * What the map's rectangle is filled with when the background layer is hidden.
 *
 * Lighter than `VOID_COLOUR` and not transparent, which is the point: the map's area
 * has to be distinguishable from the void around it, or "the image is off" and "the
 * camera is somewhere else entirely" look identical. Opaque rather than a wash,
 * because a semi-transparent panel over the grid makes the grid read as part of the
 * map.
 */
const SOURCE_HIDDEN_FILL = '#191b22';

/**
 * The tints are now FAINT AND ONLY SAY *WHICH*.
 *
 * Stage 4 asked a single colour to do the whole job of marking a region and it could
 * not: gold over the courtyard's yellow-brown art is not a mark (see the header of
 * `render/overlay-style.js`). The two-tone hatch says THAT a region is selected; the
 * tint only distinguishes the selected shape from the others, so it is dialled right
 * back -- at stage 4's alpha it would fight the hatch for the same pixels and muddy
 * both.
 */
const SHAPE_FILL = 'rgba(107, 143, 214, 0.16)';
const SHAPE_FILL_SELECTED = 'rgba(201, 162, 39, 0.12)';
const SHAPE_LINE = '#d9dcea';
const SHAPE_LINE_SELECTED = '#b8a4ff';
const DRAFT_LINE = '#5fb87a';
const VERTEX_FILL = '#14151a';
const HANDLE_ACTIVE = '#ffffff';
const BORDER_HINT = 'rgba(214, 145, 60, 0.55)';
const LABEL_COLOUR = '#e8e9ee';
/** Deliberately not one of the shape colours: a snap is a hint, not a shape. */
const SNAP_COLOUR = 'rgba(120, 224, 255, 0.95)';
const SNAP_RADIUS = 8;
/**
 * A snap onto a BLACK OUTLINE gets a second, tighter ring.
 *
 * Stage 4 made outlines win over grey transitions (decision 27), and the two are
 * different enough in practice -- one lands on a line a person drew, the other pulls
 * towards a tonal change -- that being able to see which one happened is worth one
 * extra circle. It is also how the user can tell, while tracing a wall, whether the
 * tool has actually found the wall.
 */
const SNAP_INK_RADIUS = 3.5;

/**
 * The hover ghost in detect mode -- the region the next click would select.
 *
 * DELIBERATELY NOT A SHAPE COLOUR AND NOT A SHAPE OUTLINE. A committed polygon is
 * a solid blue-grey or gold line with square vertex handles on it; the ghost is a
 * thin dashed white line with no handles at all and a fill faint enough to read as
 * a wash rather than as a layer. The user has to be able to tell at a glance that
 * nothing has been added yet -- and this tool stays in detect mode after a click, so
 * a ghost and a freshly committed region are routinely on screen at the same moment
 * and must not be mistaken for each other.
 *
 * The dash also marches, one short offset per frame, because a moving dash is the
 * cheapest way to say "live" about a shape that is otherwise still.
 */
const GHOST_LINE = 'rgba(255, 255, 255, 0.85)';
/** The halo under a group-coloured ghost dash; the same dark as strokeTwoTone's. */
const GHOST_HALO = 'rgba(0, 0, 0, 0.72)';
const GHOST_FILL = 'rgba(255, 255, 255, 0.10)';
const GHOST_DASH = [7, 5];

/**
 * The lasso stroke being dragged.
 *
 * Green, the same hue as the hand-drawn draft, because it is the same kind of thing:
 * marks the user is making with the pointer that are not a layer yet. Dashed and
 * two-toned so it is visible over whatever it is being dragged across -- a lasso is
 * drawn *across* the busiest part of the map by definition, since the busy part is
 * what needs selecting.
 */
const LASSO_LINE = '#8fe0a8';
const LASSO_DASH = [9, 6];

/**
 * Handle sizes are in SCREEN pixels, not world pixels.
 *
 * A vertex handle has to stay grabbable at 8% zoom on a 5040px map and must not
 * become a dinner plate at 400%. The hit tolerances in interact/polygon-tool.js
 * are screen pixels converted to world for the same reason, and the two have to
 * agree or the thing you can see is not the thing you can grab.
 */
export const VERTEX_RADIUS = 4.5;
export const VERTEX_HOVER_RADIUS = 6.5;
export const MIDPOINT_RADIUS = 3.5;

/**
 * ============================================================================
 * THREE VERTEX STATES, TOLD APART BY FILL *AND* SIZE, NOT BY ONE OF THEM.
 * ============================================================================
 *
 * Pruning an auto-detected polygon means looking at a few hundred anchors at once and
 * knowing, at a glance and at speed, which ones are about to be deleted. Before stage
 * 6 there were two states and they were nearly the same picture: hovered and selected
 * were both a 6.5px box, differing only in whether the gold was in the fill or in the
 * stroke. That is a difference you can find if you are looking for it, which is not
 * the same as one you can read while moving.
 *
 * So each state changes TWO things at once, and the fills are three different
 * lightness values rather than three hues -- the same argument as decision 31, and
 * for the same reason: the handles sit on a picture containing every colour a
 * landscape has, so a scheme that relies on hue has a patch of map it vanishes into.
 *
 *   idle      small,  DARK fill, gold outline      -- recedes into the ring
 *   hovered   large,  WHITE fill, dark outline     -- "this is the one you'd grab"
 *   selected  medium, GOLD fill, dark outline      -- "this is in the set"
 *
 * Hovered-and-selected gets the white fill (the pointer is the more immediate fact)
 * plus a gold ring around the outside, so it is never ambiguous which set it is in.
 * Every handle also carries a dark halo under its outline, so a white box on pale
 * stone and a dark box on a slate roof both still have an edge.
 */
const VERTEX_SELECTED_RADIUS = 6;
const VERTEX_FILL_SELECTED = '#b8a4ff';
const VERTEX_FILL_HOVERED = '#ffffff';
const VERTEX_HALO = 'rgba(0, 0, 0, 0.75)';

/**
 * The box-select rubber band: dashed, two-toned, and faintly filled.
 *
 * Dashed and white over black for the same reason the lasso is -- it is dragged
 * across whatever part of the map is busiest by definition. The fill is there so the
 * box reads as an area rather than four lines, which matters when it is large enough
 * to contain most of the screen.
 */
const MARQUEE_FILL = 'rgba(255, 255, 255, 0.07)';
const MARQUEE_DASH = [6, 4];

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {Object} options
 * @param {Object} options.camera
 * @param {{width: number, height: number}} options.viewport CSS px.
 * @param {number} options.dpr
 * @param {?Object} options.source A SourceMap, or null before one is loaded.
 * @param {Array} options.shapes
 * @param {?string} options.selectedShapeId
 * @param {number[]} options.selectedVertices Indices into the SELECTED shape's ring.
 * @param {Object} options.interaction From interact/polygon-tool.js: `draft`,
 *   `rubber`, `hover`, `snap`, `ghost`, `lasso`, `marquee`, `showBorderHint`.
 * @param {boolean} [options.isolate] Show ONLY the selected shape's art, everything
 *   else veiled. See `ISOLATE_VEIL` in render/overlay-style.js. The selected shape's
 *   vertex handles are still drawn and are still grabbable; see the note at the call.
 * @param {boolean} [options.plain] Without the heights written on it, for a small picture.
 * @param {boolean} [options.sourceHidden] The background layer is switched off, so
 *   the map's pixels are not painted. Its frame still is -- see `drawSourceMap`.
 */
export function drawView(ctx, options) {
  const { camera, viewport, dpr, source } = options;
  // Who sits on whom (decision 49), for the height labels: "on <parent>".
  // A repeated name gets its position from the bottom, as in the Sits on dropdown.
  const shapesForLabels = options.shapes ?? [];
  const nameCounts = new Map();
  for (const shape of shapesForLabels) nameCounts.set(shape.name, (nameCounts.get(shape.name) ?? 0) + 1);
  labelNames = new Map(shapesForLabels.map((shape, index) => [shape.id, nameCounts.get(shape.name) > 1 ? `${shape.name} (#${index + 1})` : shape.name]));
  pendingLabels = [];

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewport.width, viewport.height);
  ctx.fillStyle = VOID_COLOUR;
  ctx.fillRect(0, 0, viewport.width, viewport.height);
  drawGrid(ctx, camera, viewport);

  if (source) drawSourceMap(ctx, camera, source, options);

  // ISOLATE IS A DIFFERENT VIEW, NOT AN EXTRA DECORATION, so it short-circuits the
  // shape loop rather than adding to it. Drawing the other layers' overlays on top
  // of the veil would put exactly the marks the user is trying to see past back over
  // the art, and tinting the isolated region would hide the thing being judged.
  const isolatedGroup = options.isolateGroupId
    ? options.shapes.filter((shape) => shape.groupId === options.isolateGroupId)
    : [];
  const isolated = options.isolate ? shapeById(options.shapes, options.selectedShapeId) : null;
  if (isolatedGroup.length > 0) {
    // A GROUP isolated (decision 41): the same view, lit through every member.
    drawIsolateVeilMany(ctx, camera, viewport, dpr, isolatedGroup);
    const selectedMember = isolatedGroup.find((shape) => shape.id === options.selectedShapeId);
    if (selectedMember) drawShapeHandles(ctx, camera, selectedMember, options);
  } else if (isolated) {
    drawIsolateVeil(ctx, camera, viewport, isolated);
    // ============================================================================
    // THE HANDLES STAY. Stage 5 left them out and that made the view useless for
    // the thing it was built for.
    // ============================================================================
    //
    // "when editing and using the isolate mode, i should still be able to see the
    // vertices."
    //
    // He is right, and the reason is the whole argument for isolate in the first
    // place. `overlay-style.js` says isolate exists to answer "is this the shape I
    // meant" -- and the answer to that question is almost never "yes" or "no", it is
    // "no, THAT corner". Hiding the handles meant the view could pose the question
    // and not let you act on it: you looked, pressed I, hunted for the anchor on the
    // normal view, dragged it, pressed I again to check. The fix is one call.
    //
    // WHAT STAYS OUT IS THE TINT AND THE HATCH, which is the part of the short
    // circuit that was correct. Those cover the art, and the art is what is being
    // judged; the handles sit ON the boundary and cover almost nothing. So this is
    // `drawShapeHandles` and not `drawShape`.
    drawShapeHandles(ctx, camera, isolated, options);
  } else {
    // FORWARDS through the array, because `doc.shapes` is bottom-first: later
    // shapes paint over earlier ones, which is the same order the panel shows
    // reversed and the same order hit-testing walks backwards. A hidden shape is
    // skipped entirely -- it is hidden so the user can see and draw the art
    // underneath it, so a faint ghost outline would defeat the point.
    for (const shape of options.shapes) {
      if (!shape.hidden) drawShape(ctx, camera, shape, options);
    }
  }
  if (!options.plain) flushHeightLabels(ctx);
  // The ghost paints UNDER the draft and the snap mark and OVER the committed
  // shapes: it is a preview of something that does not exist yet, so it must not
  // hide a shape that does, and it must not hide the two marks that belong to the
  // gesture in progress.
  drawRegionGhost(ctx, camera, options);
  drawLassoStroke(ctx, camera, options);
  drawMarquee(ctx, camera, options);
  drawDraft(ctx, camera, options);
  drawSnapMark(ctx, camera, options);
}

function shapeById(shapes, id) {
  if (!id) return null;
  return shapes.find((shape) => shape.id === id) ?? null;
}

/**
 * Darkens everything except the selected polygon, and outlines it.
 *
 * THE EVEN-ODD FILL IS WHAT MAKES THIS FOUR LINES INSTEAD OF A CLIPPING DANCE. A
 * path of "the whole viewport, then the polygon" filled with `evenodd` is the
 * viewport minus the polygon whichever way round the polygon winds -- and a polygon
 * from the detector winds the opposite way to one drawn clockwise by hand, so a
 * winding-dependent rule would veil the inside of half the layers in a project. The
 * alternative, `clip()` with an inverted path, needs the same even-odd trick anyway
 * and leaves a clip on the context for the next drawing step to trip over.
 */
function drawIsolateVeil(ctx, camera, viewport, shape) {
  const screen = shape.points.map((point) => camera.worldToScreen(point.x, point.y));
  if (screen.length < 3) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, viewport.width, viewport.height);
  ctx.moveTo(screen[0].x, screen[0].y);
  for (let i = 1; i < screen.length; i += 1) ctx.lineTo(screen[i].x, screen[i].y);
  ctx.closePath();
  // A hole is veiled too: it is not part of what this layer exports.
  traceHoles(ctx, camera, shape);
  ctx.fillStyle = ISOLATE_VEIL;
  ctx.fill('evenodd');

  // The boundary still gets a line. Without it, a region whose edge happens to sit
  // on dark art has no visible edge at all, and "where exactly does it end" is half
  // of what this view is for.
  ctx.beginPath();
  ctx.moveTo(screen[0].x, screen[0].y);
  for (let i = 1; i < screen.length; i += 1) ctx.lineTo(screen[i].x, screen[i].y);
  ctx.closePath();
  strokeTwoTone(ctx, { width: 1.5 });
  ctx.restore();

  drawHeightLabel(ctx, camera, shape, true);
}

/**
 * The isolate veil with SEVERAL holes in it -- a whole group lit at once.
 *
 * The single-shape version's even-odd trick does not extend: where two member
 * polygons overlap, the overlap is wound twice and even-odd veils it again. So
 * the veil is painted on its own canvas and each member is CUT out of it with
 * `destination-out`, one polygon at a time, which is correct for any overlap
 * and any winding. Then each member gets its two-tone boundary line, as in the
 * single-shape view.
 */
let veilCanvas = null;

function drawIsolateVeilMany(ctx, camera, viewport, dpr, shapes) {
  veilCanvas ??= document.createElement('canvas');
  const width = Math.round(viewport.width * dpr);
  const height = Math.round(viewport.height * dpr);
  if (veilCanvas.width !== width || veilCanvas.height !== height) {
    veilCanvas.width = width;
    veilCanvas.height = height;
  }
  const vx = veilCanvas.getContext('2d');
  vx.setTransform(dpr, 0, 0, dpr, 0, 0);
  vx.globalCompositeOperation = 'source-over';
  vx.clearRect(0, 0, viewport.width, viewport.height);
  vx.fillStyle = ISOLATE_VEIL;
  vx.fillRect(0, 0, viewport.width, viewport.height);
  vx.globalCompositeOperation = 'destination-out';
  vx.fillStyle = '#000';
  const paths = [];
  for (const shape of shapes) {
    const screen = shape.points.map((point) => camera.worldToScreen(point.x, point.y));
    if (screen.length < 3) continue;
    paths.push(screen);
    vx.beginPath();
    vx.moveTo(screen[0].x, screen[0].y);
    for (let i = 1; i < screen.length; i += 1) vx.lineTo(screen[i].x, screen[i].y);
    vx.closePath();
    traceHoles(vx, camera, shape);
    vx.fill('evenodd');
  }
  vx.globalCompositeOperation = 'source-over';

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(veilCanvas, 0, 0);
  ctx.restore();

  ctx.save();
  for (const screen of paths) {
    ctx.beginPath();
    ctx.moveTo(screen[0].x, screen[0].y);
    for (let i = 1; i < screen.length; i += 1) ctx.lineTo(screen[i].x, screen[i].y);
    ctx.closePath();
    strokeTwoTone(ctx, { width: 1.5 });
  }
  ctx.restore();
  for (const shape of shapes) drawHeightLabel(ctx, camera, shape, true);
}

/**
 * The rough stroke being dragged in detect mode, before it is refined.
 *
 * An OPEN polyline plus a dashed chord back to the start, which is the same
 * vocabulary `drawDraft` uses for a hand-drawn polygon: the chord says "this is
 * about to be closed for you", so a stroke the user has not brought all the way
 * round does not look like a mistake.
 */
function drawLassoStroke(ctx, camera, options) {
  const lasso = options.interaction?.lasso;
  if (!lasso || lasso.length < 2) return;
  const screen = lasso.map((point) => camera.worldToScreen(point.x, point.y));

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(screen[0].x, screen[0].y);
  for (let i = 1; i < screen.length; i += 1) ctx.lineTo(screen[i].x, screen[i].y);
  strokeTwoTone(ctx, { width: 2, light: LASSO_LINE });

  if (screen.length >= 3) {
    ctx.beginPath();
    ctx.moveTo(screen[screen.length - 1].x, screen[screen.length - 1].y);
    ctx.lineTo(screen[0].x, screen[0].y);
    strokeTwoTone(ctx, { width: 1.25, light: LASSO_LINE, dash: LASSO_DASH });
  }
  ctx.restore();
}

/**
 * The region the next detect click would select, as a dashed outline.
 *
 * Drawn from points in full-resolution image space even though it was computed at a
 * quarter scale (see `tracePreview` in detect/region.js), so there is no second
 * coordinate space anywhere outside that function.
 */
function drawRegionGhost(ctx, camera, options) {
  const ghost = options.interaction?.ghost;
  if (!ghost?.points || ghost.points.length < 3) return;

  const screen = ghost.points.map((point) => camera.worldToScreen(point.x, point.y));
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(screen[0].x, screen[0].y);
  for (let i = 1; i < screen.length; i += 1) ctx.lineTo(screen[i].x, screen[i].y);
  ctx.closePath();

  // A ghost wears the colour of the group the new layer will land in (the
  // selected layer's group; see `addShape` in diorama.js), so you can see where
  // it is going before you click. White when that is no group, as before. The
  // coloured dash rides on a dark halo for decision 31's reason: a hue alone
  // vanishes into whatever patch of map shares it.
  const hue = options.ghostHex ?? null;
  ctx.fillStyle = hue ? rgbaOf(hue, 0.12) : GHOST_FILL;
  ctx.fill();
  const offset = -((performance.now() / 50) % (GHOST_DASH[0] + GHOST_DASH[1]));
  if (hue) {
    ctx.setLineDash(GHOST_DASH);
    ctx.lineDashOffset = offset;
    ctx.strokeStyle = GHOST_HALO;
    ctx.lineWidth = 4;
    ctx.stroke();
  }
  ctx.setLineDash(GHOST_DASH);
  // A slow march, derived from the clock rather than from a counter this renderer
  // would have to own. `drawView` is stateless by design (see the header) and a
  // frame counter here would be the first piece of state in it.
  ctx.lineDashOffset = offset;
  ctx.strokeStyle = hue ?? GHOST_LINE;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

/**
 * The edge the pointer is being pulled onto, as a ring around the snapped point.
 *
 * WHY IT IS DRAWN AT ALL. Edge snapping moves a vertex to somewhere the user did
 * not click. Without a mark on screen that is indistinguishable from the tool
 * misplacing the vertex, and the reasonable conclusion is "the vertex editor is
 * inaccurate" rather than "snapping is on". It is also the only affordance for the
 * Ctrl-to-suppress modifier: you cannot learn to switch a thing off that you never
 * saw switch on.
 */
function drawSnapMark(ctx, camera, options) {
  const snap = options.interaction?.snap;
  if (!snap) return;
  const point = camera.worldToScreen(snap.x, snap.y);
  ctx.save();
  ctx.strokeStyle = SNAP_COLOUR;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(point.x, point.y, SNAP_RADIUS, 0, Math.PI * 2);
  ctx.stroke();
  if (snap.kind === 'ink') {
    ctx.beginPath();
    ctx.arc(point.x, point.y, SNAP_INK_RADIUS, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/** A faint screen-space grid, purely so panning and zooming feel anchored. */
function drawGrid(ctx, camera, viewport) {
  const spacing = 100 * camera.zoom;
  if (spacing < 14) return;
  const offsetX = -((camera.x * camera.zoom) % spacing);
  const offsetY = -((camera.y * camera.zoom) % spacing);
  ctx.strokeStyle = GRID_COLOUR;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = offsetX; x < viewport.width; x += spacing) {
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, viewport.height);
  }
  for (let y = offsetY; y < viewport.height; y += spacing) {
    ctx.moveTo(0, Math.round(y) + 0.5);
    ctx.lineTo(viewport.width, Math.round(y) + 0.5);
  }
  ctx.stroke();
}

/**
 * @param {Object} options
 * @param {boolean} [options.sourceHidden] The background LAYER is switched off. The
 *   picture is not drawn; its frame still is. See below.
 */
function drawSourceMap(ctx, camera, source, options) {
  const topLeft = camera.worldToScreen(0, 0);
  const width = source.width * camera.zoom;
  const height = source.height * camera.zoom;

  if (options.sourceHidden) {
    // HIDDEN MEANS THE PICTURE, NOT THE COORDINATE SPACE. Every polygon on screen is
    // measured in this rectangle's pixels, so a hidden backdrop that also removed the
    // frame would leave a set of shapes floating in a void with no indication of
    // where the map's edges are -- and the transparent-border hint below, which marks
    // a rule the user cannot turn off, would vanish with it. A filled dark panel plus
    // the frame says "the image is off" and keeps the space legible.
    //
    // Hiding the map is for seeing the polygons as a stack, the same job a shape's
    // own `hidden` does for drawing underneath it.
    ctx.save();
    ctx.fillStyle = SOURCE_HIDDEN_FILL;
    ctx.fillRect(topLeft.x, topLeft.y, width, height);
    ctx.restore();
  } else {
    ctx.save();
    ctx.imageSmoothingEnabled = camera.zoom < 1; // crisp pixels when zoomed in
    ctx.drawImage(source.image, topLeft.x, topLeft.y, width, height);
    // The baked shadows, over the art and under every overlay (export/shadows.js).
    if (options.shadows) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(options.shadows, topLeft.x, topLeft.y, width, height);
    }
    ctx.restore();
  }

  ctx.strokeStyle = MAP_EDGE;
  ctx.lineWidth = 1;
  ctx.strokeRect(topLeft.x + 0.5, topLeft.y + 0.5, width, height);

  // The transparent border is always on and always applied at export (see
  // export/layer-png.js, invariant 2). Drawing it means the user can SEE the one
  // rule they cannot turn off, instead of finding out that a shape they drew to
  // the very edge of the map came back a few pixels short.
  if (options.interaction?.showBorderHint !== false && IMAGE_BORDER * camera.zoom >= 0.75) {
    const inset = IMAGE_BORDER * camera.zoom;
    ctx.save();
    ctx.strokeStyle = BORDER_HINT;
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 1;
    ctx.strokeRect(topLeft.x + inset, topLeft.y + inset, width - inset * 2, height - inset * 2);
    ctx.restore();
  }
}

/**
 * GROUP COLOURS ON THE CANVAS (2026-10-08, decision 41) -- and why they do not
 * undo decision 31.
 *
 * Emanuele asked for group colours that "can also change the selection ghost",
 * and confirmed he meant this workspace's hatch and ghost. Decision 31 MEASURED
 * the selection treatment and found that no single hue can mark a region on a
 * battlemap, because the map contains every hue; contrast has to come from
 * lightness in both directions at once. So the rule is the one 31 already wrote
 * down -- "hue says WHICH, the two-tone treatment says THAT" -- and a group colour
 * is only ever allowed to be the HUE:
 *
 *  - the black-and-white hatch on the selected shape is untouched, colour for
 *    colour and stripe for stripe, so the five-surface luminance measurement in
 *    diorama-smoke section 21 still describes what is drawn;
 *  - the group hue replaces the gold/blue WASH (which 31 already dialled down to
 *    "says which") and the LIGHT pass of the outline, which always sits on a dark
 *    halo -- so an outline in a hue the art swallows still has its dark edge;
 *  - an unselected grouped shape is outlined two-tone too, for the same reason.
 *    Ungrouped shapes draw exactly as before.
 *
 * shell-smoke.js measures the result on the live canvas rather than trusting this
 * paragraph: the hatch's darker-and-lighter property is re-asserted over a
 * grouped shape.
 */
function rgbaOf(hex, alpha) {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function drawShape(ctx, camera, shape, options) {
  const selected = shape.id === options.selectedShapeId;
  // In a multi-layer selection (decision 44) only the PRIMARY gets the hatch and
  // the handles -- it is the one being edited. The others get the selected wash
  // and a selected two-tone outline, so the set is visible without a dozen
  // hatches competing for the eye, which is decision 31's own argument.
  const alsoSelected = !selected && Boolean(options.selectedShapeIds?.includes(shape.id));
  const hue = options.groupHex?.(shape) ?? null;
  const screen = shape.points.map((point) => camera.worldToScreen(point.x, point.y));
  if (screen.length < 2) return;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(screen[0].x, screen[0].y);
  for (let i = 1; i < screen.length; i += 1) ctx.lineTo(screen[i].x, screen[i].y);
  ctx.closePath();
  // HOLES (stage 6, decision 47) are part of the same path and are left open by
  // the even-odd fill, so the wash and the hatch both show the courtyard as NOT
  // this layer -- which is what will export. Their outlines are stroked with the
  // rest of the path, in the same two-tone.
  traceHoles(ctx, camera, shape);

  // The faint hue first, so it reads as a wash the hatch sits on rather than as a
  // second pattern competing with it.
  const lit = selected || alsoSelected;
  ctx.fillStyle = hue ? rgbaOf(hue, lit ? 0.12 : 0.16) : lit ? SHAPE_FILL_SELECTED : SHAPE_FILL;
  ctx.fill('evenodd');

  // THE HATCH IS ON THE SELECTED SHAPE ONLY, and that is the whole point of it: the
  // reported problem was not being able to tell which region is selected, and a
  // hatch on every layer would be a dozen hatches and no answer. Unselected layers
  // keep the quiet tint they always had -- they are context, not the subject.
  if (selected) {
    ctx.fillStyle = hatchPattern(ctx, options.dpr);
    ctx.fill('evenodd');
  }

  if (selected || alsoSelected) {
    strokeTwoTone(ctx, { width: 2, light: hue ?? SHAPE_LINE_SELECTED });
  } else if (hue) {
    strokeTwoTone(ctx, { width: 1.25, light: hue });
  } else {
    ctx.strokeStyle = SHAPE_LINE;
    ctx.lineWidth = 1.25;
    ctx.stroke();
  }
  ctx.restore();

  drawHeightLabel(ctx, camera, shape, selected);

  // Where a holed layer will be CUT for export, on the selected layer only: the
  // design doc's requirement that "the user must be able to see the chosen cut".
  if (selected && shape.holes?.length && options.seamsFor) drawSeams(ctx, camera, options.seamsFor(shape));

  // Vertex handles only on the selected shape. Showing them on everything turns a
  // map with a dozen shapes into a field of dots and makes it impossible to see
  // which one you are actually editing.
  if (!selected) return;
  drawShapeHandles(ctx, camera, shape, options);
}

/** Adds a shape's hole rings to the current path, as separate closed subpaths. */
function traceHoles(ctx, camera, shape) {
  for (const hole of shape.holes ?? []) {
    if (hole.length < 3) continue;
    const first = camera.worldToScreen(hole[0].x, hole[0].y);
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < hole.length; i += 1) {
      const p = camera.worldToScreen(hole[i].x, hole[i].y);
      ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
  }
}

/** Seam colour: a warm red, not one of the shape or snap colours -- a cut is neither. */
const SEAM_LINE = '#ff7a6b';
const SEAM_DASH = [6, 4];

/**
 * The cuts that split a holed layer into pieces (decision 47), dashed and
 * two-tone like every other mark on the map (decision 31). An automatic cut and
 * one the user set look the same; the Properties panel says which.
 */
function drawSeams(ctx, camera, seams) {
  ctx.save();
  for (const seam of seams) {
    for (const [a, b] of seam.segments) {
      const p = camera.worldToScreen(a.x, a.y);
      const q = camera.worldToScreen(b.x, b.y);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      strokeTwoTone(ctx, { width: 2, light: SEAM_LINE, dash: SEAM_DASH });
    }
  }
  ctx.restore();
}

/**
 * The grabbable parts of one shape: every anchor, and the midpoint affordance on a
 * hovered edge.
 *
 * SPLIT OUT OF `drawShape` SO ISOLATE CAN CALL IT TOO, which is the stage 5.3 fix
 * for "in isolate mode I should still be able to see the vertices". The two callers
 * want different things and the split is exactly where they differ: the normal view
 * wants the outline, the tint, the hatch, the label AND the handles; isolate wants
 * the veil, its own boundary line, its own label and ONLY the handles. Extracting the
 * shared half is what keeps the three vertex states from being drawn two ways -- a
 * second copy of this loop in the isolate branch would be a second thing to keep in
 * step with `drawVertexHandle`, and the state colours are the part of this renderer
 * a user is most likely to ask to change.
 *
 * It assumes nothing about what has already been painted. Every handle carries its
 * own dark halo under its outline (see `drawHandle`), which is why the same handles
 * are legible on raw art and on art under an 88%-opaque veil without a second
 * palette for the isolated case: the halo is darker than anything and the fill is
 * either white, gold or near-black, so one of the two edges always has contrast.
 * That was measured rather than assumed -- harness section 27 reads the handle
 * pixels off the canvas in both views.
 */
function drawShapeHandles(ctx, camera, shape, options) {
  const screen = allVertices(shape).map((point) => camera.worldToScreen(point.x, point.y));
  if (screen.length < 2) return;

  const hover = options.interaction?.hover ?? null;
  if (hover?.kind === 'edge' && hover.shapeId === shape.id) {
    const point = camera.worldToScreen(hover.point.x, hover.point.y);
    drawHandle(ctx, point, MIDPOINT_RADIUS + 2, HANDLE_ACTIVE, SHAPE_LINE_SELECTED);
    drawPlus(ctx, point, MIDPOINT_RADIUS);
  }

  const selectedVertices = options.selectedVertices ?? [];
  for (let i = 0; i < screen.length; i += 1) {
    const isHovered = hover?.kind === 'vertex' && hover.shapeId === shape.id && hover.index === i;
    drawVertexHandle(ctx, screen[i], isHovered, selectedVertices.includes(i));
  }
}

/** One anchor in one of the three states documented above the constants. */
function drawVertexHandle(ctx, point, isHovered, isSelected) {
  if (isHovered) {
    drawHandle(ctx, point, VERTEX_HOVER_RADIUS, VERTEX_FILL_HOVERED, VERTEX_FILL);
    // A selected vertex under the pointer keeps a gold ring outside the white box,
    // so "about to be grabbed" and "in the set" are both still legible at once.
    if (isSelected) drawRing(ctx, point, VERTEX_HOVER_RADIUS + 2.5, SHAPE_LINE_SELECTED);
    return;
  }
  if (isSelected) {
    drawHandle(ctx, point, VERTEX_SELECTED_RADIUS, VERTEX_FILL_SELECTED, VERTEX_FILL);
    return;
  }
  drawHandle(ctx, point, VERTEX_RADIUS, VERTEX_FILL, SHAPE_LINE_SELECTED);
}

/** Shape id -> name for the frame being drawn; see `drawView`. */
let labelNames = new Map();

/**
 * LABELS ARE QUEUED DURING THE FRAME AND LAID OUT AFTER IT, because where one goes
 * depends on where the others went. Stacked layers (a hill, its wall, the house
 * interior, four stairs) share nearly one centroid, so drawing each at its own
 * centroid printed them over each other into an unreadable smear.
 *
 * `flushHeightLabels` places the selected layers first, then the rest in stack
 * order, each at its centroid or the nearest free slot straight above or below it.
 * A moved label gets a leader line and a dot at the centroid, so it still says
 * which polygon it belongs to.
 */
let pendingLabels = [];

function drawHeightLabel(ctx, camera, shape, selected) {
  const centre = centroid(shape.points);
  const parent = shape.sitsOn ? labelNames.get(shape.sitsOn) : null;
  const y = shape.y ? ` +${shape.y}` : '';
  pendingLabels.push({
    selected,
    anchor: camera.worldToScreen(centre.x, centre.y),
    text: `${shape.name} · h${shape.height}${parent ? ` on ${parent}${y}` : y ? ` · y${shape.y}` : ''}`,
  });
}

const LABEL_HEIGHT = 18;
const LABEL_GAP = 2;
const LABEL_PADDING = 5;
const LABEL_SLOTS = 14;

const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Nearest free vertical slot for a label of this width, trying 0, +1, -1, +2, -2 ... steps. */
function freeSlot(anchor, width, placed) {
  const step = LABEL_HEIGHT + LABEL_GAP;
  for (let i = 0; i <= LABEL_SLOTS; i += 1) {
    for (const sign of i === 0 ? [0] : [1, -1]) {
      const centreY = anchor.y + sign * i * step;
      const box = { left: anchor.x - width / 2, right: anchor.x + width / 2, top: centreY - LABEL_HEIGHT / 2, bottom: centreY + LABEL_HEIGHT / 2 };
      if (!placed.some((other) => overlaps(box, other))) return box;
    }
  }
  // Nowhere free: overlap at the centroid rather than drop the label.
  return { left: anchor.x - width / 2, right: anchor.x + width / 2, top: anchor.y - LABEL_HEIGHT / 2, bottom: anchor.y + LABEL_HEIGHT / 2 };
}

function flushHeightLabels(ctx) {
  const queue = pendingLabels;
  pendingLabels = [];
  if (queue.length === 0) return;
  ctx.save();
  ctx.font = "700 12px 'Bricolage Grotesque', 'Segoe UI', sans-serif";
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const placed = [];
  for (const label of [...queue.filter((l) => l.selected), ...queue.filter((l) => !l.selected)]) {
    const box = freeSlot(label.anchor, ctx.measureText(label.text).width + LABEL_PADDING * 2, placed);
    placed.push(box);
    const middleY = (box.top + box.bottom) / 2;
    if (Math.abs(middleY - label.anchor.y) > 1) {
      ctx.strokeStyle = 'rgba(16, 17, 23, 0.78)';
      ctx.fillStyle = label.selected ? SHAPE_LINE_SELECTED : LABEL_COLOUR;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(label.anchor.x, label.anchor.y);
      ctx.lineTo(label.anchor.x, middleY);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(label.anchor.x, label.anchor.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(16, 17, 23, 0.78)';
    ctx.fillRect(box.left, box.top, box.right - box.left, LABEL_HEIGHT);
    ctx.fillStyle = label.selected ? SHAPE_LINE_SELECTED : LABEL_COLOUR;
    ctx.fillText(label.text, label.anchor.x, middleY);
  }
  ctx.restore();
}

/** The polygon being drawn: committed vertices, plus a line to the pointer. */
function drawDraft(ctx, camera, options) {
  const draft = options.interaction?.draft;
  if (!draft || draft.length === 0) return;
  const rubber = options.interaction.rubber;
  const screen = draft.map((point) => camera.worldToScreen(point.x, point.y));

  ctx.save();
  ctx.strokeStyle = DRAFT_LINE;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(screen[0].x, screen[0].y);
  for (let i = 1; i < screen.length; i += 1) ctx.lineTo(screen[i].x, screen[i].y);
  if (rubber) {
    const end = camera.worldToScreen(rubber.x, rubber.y);
    ctx.lineTo(end.x, end.y);
  }
  ctx.stroke();

  // A dashed line back to the start, so "click here to close" is visible rather
  // than something the user has to know.
  if (screen.length >= 2 && rubber) {
    const end = camera.worldToScreen(rubber.x, rubber.y);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = 'rgba(95, 184, 122, 0.55)';
    ctx.beginPath();
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(screen[0].x, screen[0].y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  for (let i = 0; i < screen.length; i += 1) {
    const first = i === 0;
    drawHandle(ctx, screen[i], first ? VERTEX_HOVER_RADIUS : VERTEX_RADIUS, first ? DRAFT_LINE : VERTEX_FILL, DRAFT_LINE);
  }
  ctx.restore();
}

function drawHandle(ctx, point, radius, fill, stroke) {
  ctx.beginPath();
  ctx.rect(point.x - radius, point.y - radius, radius * 2, radius * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  // A dark halo UNDER the outline, wider than it, so a handle has an edge whatever
  // the art behind it is doing. Cheaper than `strokeTwoTone` and the same idea --
  // one pass that is always darker than its surroundings and one that is always
  // lighter, which is the only pairing no single background defeats.
  ctx.strokeStyle = VERTEX_HALO;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawRing(ctx, point, radius, colour) {
  ctx.beginPath();
  ctx.rect(point.x - radius, point.y - radius, radius * 2, radius * 2);
  ctx.strokeStyle = VERTEX_HALO;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = colour;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/**
 * The box-select rubber band, in SCREEN space from two IMAGE-space corners.
 *
 * Drawn after the shapes and before the draft, in the same slot as the other marks
 * that belong to a gesture in progress: it must sit over the handles it is
 * gathering, and under nothing, because it is the thing the user is currently aiming.
 */
function drawMarquee(ctx, camera, options) {
  const box = options.interaction?.marquee;
  if (!box) return;
  const a = camera.worldToScreen(box.from.x, box.from.y);
  const b = camera.worldToScreen(box.to.x, box.to.y);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const width = Math.abs(b.x - a.x);
  const height = Math.abs(b.y - a.y);

  ctx.save();
  ctx.fillStyle = MARQUEE_FILL;
  ctx.fillRect(x, y, width, height);
  ctx.beginPath();
  ctx.rect(x + 0.5, y + 0.5, width, height);
  strokeTwoTone(ctx, { width: 1.25, dash: MARQUEE_DASH });
  ctx.restore();
}

function drawPlus(ctx, point, size) {
  ctx.save();
  ctx.strokeStyle = VERTEX_FILL;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(point.x - size + 1, point.y);
  ctx.lineTo(point.x + size - 1, point.y);
  ctx.moveTo(point.x, point.y - size + 1);
  ctx.lineTo(point.x, point.y + size - 1);
  ctx.stroke();
  ctx.restore();
}
