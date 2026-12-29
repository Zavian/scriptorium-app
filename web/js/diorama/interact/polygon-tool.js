/**
 * polygon-tool.js -- one state machine for every pointer gesture on the diorama
 * canvas: drawing a polygon, dragging a vertex, inserting one, dragging a whole
 * shape, clicking a region to detect it, panning and zooming.
 *
 * WHY THIS IS NOT `interact/pointer.js`. The handout editor's pointer controller
 * is the same *kind* of thing and shares the "one state machine, not several
 * competing listeners" shape -- but what it moves is boxes: resize handles,
 * rotation, aspect ratios, alignment snapping between rectangles. None of that
 * applies to a polygon, and none of what a polygon needs (vertex hit tolerance in
 * screen space, inserting a vertex into the middle of a ring, a draw mode with a
 * rubber line) exists there. Bending one file to do both would leave a state
 * machine twice the size where every branch has to ask which document it is in.
 * The pattern is reused; the code is not.
 *
 * DECISION D4 IN THE DESIGN DOC IS ABOUT THIS FILE. "A detector that gets 80%
 * there with good editing beats a smarter detector with clumsy editing, and it is
 * not close." Everything here is chosen for the feel of correcting a polygon:
 *
 *   - Hit tolerances are SCREEN pixels converted to world, so a vertex is equally
 *     grabbable at 8% zoom on a 5040px map and at 400%. A world-space tolerance
 *     would be unusable at one end or the other.
 *   - Vertices win over edges, and edges win over the shape body. The smallest,
 *     most precise target is the hardest to hit, so it gets priority.
 *   - The hover state is computed on every move and handed to the renderer, so the
 *     thing you can see is the thing you will grab. A tool that hit-tests
 *     differently from how it draws is one that feels broken for reasons the user
 *     cannot name.
 *   - A drag is ONE undo step, via a store transaction. Sixty undo entries for one
 *     nudge of one vertex makes undo useless exactly when it is needed.
 *   - Nothing is committed on pointerdown. A click that turns out to be a drag
 *     must not leave an edit behind from the moment it started.
 *   - A vertex drag carries a GRAB OFFSET, so the vertex keeps its position
 *     relative to the pointer instead of jumping to the cursor on the first move.
 *     Grabbing a vertex is a 9px target, so a click is routinely 4px off centre,
 *     and teleporting it by those 4px is a correction the user then has to undo.
 *
 * ============================================================================
 * THE CAMERA AND THE DRAWING STATE MACHINE ARE TWO SEPARATE GESTURES.
 * ============================================================================
 *
 * This is the interaction model, and it is a rewrite rather than a patch, because
 * the reported bug was structural: "while drawing a shape and zoomed in,
 * middle-mouse and space+drag don't pan, making adjustments basically impossible."
 * On a 3600 x 5040 map, tracing anything at a useful zoom REQUIRES panning
 * mid-polygon, so the tool could not do its primary job on a real map.
 *
 * The old shape had ONE `gesture` slot and a draw-mode early return at the top of
 * the move handler. Both were wrong in the same way -- they assumed the pointer is
 * doing one thing at a time:
 *
 *   - `mode === 'draw'` returned from `onPointerMove` BEFORE the pan branch, so a
 *     pan could start in draw mode and then receive no movement at all.
 *   - A middle-press during a vertex drag overwrote the single `gesture` slot,
 *     abandoning the drag AND leaving its store transaction open -- which freezes
 *     the panels, because they hold their rebuilds while a gesture is in flight.
 *
 * So there are now two slots that coexist:
 *
 *   `pan`  the CAMERA gesture. Middle-drag, or space+left-drag. It can begin at any
 *          moment, including mid-polygon and mid-drag, and it takes priority over
 *          everything while it lasts.
 *   `edit` the DOCUMENT gesture. Dragging a vertex or a shape body.
 *
 * Stage 6 added a third, and it is deliberately a SIBLING of `edit` rather than a
 * kind of it:
 *
 *   `marquee` the SELECTION gesture. A left-drag that starts on empty canvas in edit
 *          mode, rubber-banding a rectangle over the selected shape's vertices. It
 *          changes no document state at all -- selection is editor state and outside
 *          the undo stack -- so like a pan it opens no transaction and leaves no undo
 *          entry. It needs NO REBASE when a pan interrupts it, because both its
 *          corners are kept in IMAGE space: the camera moving does not change which
 *          map pixels the box covers. That is the same reason the lasso needs none,
 *          and it is decision 20's one-coordinate-space choice paying off twice.
 *
 * Three rules make them safe together, and each exists because of a way the old
 * one-slot version was wrong:
 *
 *   1. A PAN NEVER TOUCHES THE DOCUMENT. It places no vertex, commits nothing,
 *      opens no transaction. The press that starts it is swallowed: in draw mode a
 *      middle-click or a space+click does not add a point, which is the actual
 *      user-visible bug -- a pan that dropped a stray vertex would be worse than a
 *      pan that did not work.
 *   2. AN EDIT IS SUSPENDED, NOT CANCELLED. Its transaction stays open, so the
 *      whole thing is still one undo step: grab a vertex, pan halfway across the
 *      map, drop it, undo once, and the vertex is back where it started.
 *   3. THE EDIT IS REBASED WHEN THE PAN ENDS. Panning changes which world point is
 *      under the cursor while the shape has not moved, so an anchor taken before
 *      the pan is stale by exactly the pan distance. Without the rebase, resuming a
 *      drag teleports the vertex -- which is the same bug as the pan not working,
 *      wearing different clothes.
 *
 * ZOOMING MID-DRAW is the same question and needs no special case: `camera.zoomAtScreen`
 * pins the world point under the pointer, the draft is stored in image space, and
 * the renderer projects it every frame. The harness asserts the anchoring rather
 * than trusting that.
 *
 * WHEEL PANNING, and the one honest limit. `ctrlKey` is a pinch (and Ctrl+wheel on
 * a mouse) so it zooms at the pointer. A non-zero `deltaX` only comes from a device
 * that can scroll sideways, so a two-axis trackpad swipe pans. Shift+wheel pans
 * horizontally, and SPACE+WHEEL pans both axes on any device at all. A plain
 * vertical wheel still zooms, which is what a mouse user expects and what this tool
 * has always done. There is deliberately no attempt to tell a trackpad's vertical
 * swipe from a mouse wheel: the browser reports them identically, every heuristic
 * for it is a guess that is wrong for somebody, and space+wheel is a discoverable
 * escape hatch that is never wrong.
 */

import { MIN_VERTICES, allVertices, nearestShapeEdge, nearestVertex, polygonBounds, clampToImage } from '../model/shape.js';
import { pointInShape } from '../model/holes.js';
import { edgeField, snapToEdge } from '../detect/edge-field.js';

/** Screen-pixel grab radius for a vertex. Generous: precision comes from zoom. */
const VERTEX_GRAB = 9;
/** Screen-pixel grab radius for an edge, smaller so vertices stay reachable. */
const EDGE_GRAB = 7;
/** Screen pixels of movement before a press counts as a drag rather than a click. */
const DRAG_THRESHOLD = 3;
/** Screen-pixel radius within which a click in draw mode closes the polygon. */
const CLOSE_GRAB = 12;

/**
 * @param {Object} options
 * @param {HTMLCanvasElement} options.canvas
 * @param {Object} options.store
 * @param {Object} options.camera
 * @param {() => ?Object} options.getSource
 * @param {() => void} options.requestRender
 * @param {() => number} [options.getSnapTolerance] Image pixels; 0 disables snapping.
 * @param {(point: {x: number, y: number}) => void} [options.onDetect] Called with the
 *   image-space point of a click in detect mode. The tool does no detection itself:
 *   region tracing needs the store, the status line and the export settings, which
 *   belong to the workspace, not to a pointer state machine.
 * @param {(stroke: Array<{x: number, y: number}>) => void} [options.onLasso] Called
 *   with the image-space points of a DRAG in detect mode. Same division of labour as
 *   `onDetect`: the tool decides that a lasso happened and where, the workspace
 *   decides what it means.
 * @param {(point: {x: number, y: number}) => ?Object} [options.onPreviewRegion] The
 *   hover ghost, same division of labour as `onDetect`: the tool decides WHEN to
 *   ask and the workspace decides what the answer is. Returns `{points, ms}` or null.
 * @param {(message: string) => void} [options.onStatus] One-line user feedback.
 */
export function createPolygonTool({
  canvas,
  store,
  camera,
  getSource,
  requestRender,
  getSnapTolerance = () => 0,
  onDetect = () => {},
  onLasso = () => {},
  onPreviewRegion = () => null,
  onStatus = () => {},
  onHoleDrawn = () => false,
}) {
  /**
   * When set, the polygon being drawn is a HOLE for this layer rather than a new
   * layer (stage 6, decision 47). The same gesture -- click, click, close -- so
   * there is nothing new to learn; the status line says which one you are doing.
   */
  let holeFor = null;
  /** 'edit' | 'draw' | 'detect'. The only modal thing in the workspace. */
  let mode = 'edit';

  /** Vertices placed so far in draw mode, in image space. */
  let draft = [];
  /** Where the pointer is, for the rubber line. Null when it has left the canvas. */
  let rubber = null;
  /** The edge the pointer is currently being pulled to, for the renderer. */
  let snapMark = null;

  /** What the pointer is over, recomputed on every move. See the note above. */
  let hover = null;

  /**
   * THE HOVER GHOST in detect mode: the region the next click would select.
   * `{ points, ms, pixels }`, or null when there is nothing to show.
   */
  let ghost = null;
  /** The newest point waiting for a frame, and whether a frame is already booked. */
  let ghostPending = null;
  let ghostScheduled = false;

  /**
   * THE LASSO STROKE, in image space, while it is being dragged.
   *
   * ============================================================================
   * ONE MODE, TWO GESTURES: A CLICK SEEDS, A DRAG LASSOS.
   * ============================================================================
   *
   * Detect mode did one thing and now does two, rather than there being a third tool
   * mode and a third toolbar button. Three reasons, in order of how much they matter:
   *
   *   1. THEY ARE THE SAME INTENT. "Select that region" is the user's thought either
   *      way; the click and the drag are two ways of saying where. A second mode
   *      would make choosing between them a decision made before the gesture, when
   *      it is naturally made during it -- and the click version is often still
   *      quicker on the water, which is exactly why it is kept (stage 3's
   *      measurement: IoU 0.99 on the coastline from one click).
   *   2. THE DISAMBIGUATION IS FREE AND ALREADY WRITTEN. `DRAG_THRESHOLD` is the
   *      same three pixels that separate a click from a drag everywhere else in this
   *      file, so a hand that moves slightly during a click still seeds, and a
   *      deliberate stroke always lassos.
   *   3. There is no lasso glyph in the vendored icon subset, and adding one means
   *      re-cutting the font (see `ui/icons.js`). Not a reason on its own, but it
   *      stops being a cost when the design did not want a second button anyway.
   */
  let lasso = null;

  /** The DOCUMENT gesture: dragging a vertex or a body. See the header. */
  let edit = null;
  /** The CAMERA gesture: middle-drag or space+drag. Coexists with `edit`. */
  let pan = null;

  /**
   * THE SELECTION GESTURE: a rubber-band box over empty canvas. See the header.
   *
   * `{ pointerId, from, to, fromScreen, additive, moved }`, with `from` and `to` in
   * IMAGE space so a pan under it does not move the box.
   */
  let marquee = null;

  let spaceHeld = false;

  /** True while any gesture is in flight, so panels hold their rebuilds. */
  const isBusy = () => Boolean(edit?.moved || pan || lasso?.moved || marquee?.moved);

  // --- coordinates ----------------------------------------------------------

  function screenPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function worldPoint(event) {
    const screen = screenPoint(event);
    return camera.screenToWorld(screen.x, screen.y);
  }

  /** Screen tolerance -> world tolerance, at the current zoom. */
  const tolerance = (screenPixels) => camera.screenToWorldDistance(screenPixels);

  // --- edge snapping --------------------------------------------------------

  /**
   * Pulls `point` onto a nearby image edge, unless the user says not to.
   *
   * `event.ctrlKey` suspends it for one gesture. Ctrl and not Shift, because Shift
   * already means "toggle selection" in this app and a shift-drag on a selected
   * layer deselects it before any drag starts -- that trap is recorded in
   * CLAUDE.md's stage 2 list and the handout editor made the same call.
   *
   * Records what it did in `snapMark`, so the renderer can show the pull. A snap
   * the user cannot see is a vertex that moved on its own.
   */
  function withSnap(point, event) {
    snapMark = null;
    const source = getSource();
    const wanted = getSnapTolerance();
    if (!source || !(wanted > 0) || event?.ctrlKey || event?.metaKey) return point;

    // `edgeField` is cached per map. The first call on a fresh map is a Sobel pass
    // over every pixel; the workspace warms it when the map loads so this is not
    // paid mid-gesture. If that warm-up has not happened the cost lands here, once.
    const snapped = snapToEdge(edgeField(source), point, wanted);
    if (!snapped) return point;
    // `kind` is carried so the renderer can distinguish a lock onto a black outline
    // from a pull onto a soft tonal boundary. They behave differently and the user
    // asked for the difference, so it is worth being able to see which happened.
    snapMark = { x: snapped.x, y: snapped.y, strength: snapped.strength, kind: snapped.kind };
    return { x: snapped.x, y: snapped.y };
  }

  // --- the hover ghost (detect mode) ----------------------------------------

  /**
   * Asks for a preview of the region under `point`, AT MOST ONCE PER FRAME.
   *
   * ============================================================================
   * THROTTLING IS THE FEATURE, NOT AN OPTIMISATION.
   * ============================================================================
   *
   * A mouse emits moves faster than a region can be traced even at preview
   * resolution, so the naive version -- trace on every `pointermove` -- builds a
   * queue of work for positions the pointer has already left. The visible result is
   * a ghost that lags further behind the cursor the longer you move, which is the
   * single worst way this feature could behave: it looks like the tool thinking
   * about the wrong thing.
   *
   * So only the LATEST point survives. `ghostPending` is overwritten by every move
   * and read once when the frame arrives, which means a fast sweep across the map
   * computes one preview rather than forty, and the one it computes is for where the
   * pointer actually is.
   *
   * "CANCEL IN-FLIGHT WORK" IS HONESTLY ONLY SUPERSEDING IT. The trace is
   * synchronous JavaScript; once it has started, nothing can interrupt it short of
   * moving it to a worker, which would mean the first hover after a map loads
   * silently shows no ghost while the worker receives 72 MB of pixels. What this
   * does instead is guarantee that at most one trace is ever outstanding and that it
   * is always the newest request. The measured cost of that trace is in CLAUDE.md
   * decision 30; it is small enough that the distinction has not mattered.
   *
   * `requestAnimationFrame` rather than a timer, for the reason the whole project
   * uses it: it is the clock the screen actually updates on, and a 16 ms timer drifts
   * against it and produces a ghost that visibly stutters every few frames.
   */
  function scheduleGhost(point) {
    ghostPending = point;
    if (ghostScheduled) return;
    ghostScheduled = true;
    requestAnimationFrame(() => {
      ghostScheduled = false;
      const target = ghostPending;
      ghostPending = null;
      // The mode can have changed between the move and the frame -- Escape, or a
      // click that committed the region -- and tracing for a tool that is no longer
      // active would paint a ghost nobody asked for.
      if (!target || mode !== 'detect') return;
      ghost = onPreviewRegion(target) ?? null;
      requestRender();
    });
  }

  function clearGhost() {
    ghostPending = null;
    ghost = null;
  }

  // --- hit testing ----------------------------------------------------------

  /**
   * What is under `world`, most precise target first.
   *
   * Vertices and edges are only offered on the SELECTED shape. Offering them on
   * every shape means a click meant to select a neighbour instead grabs a vertex
   * of whatever happens to be nearby, which is the single most annoying thing a
   * polygon editor can do.
   */
  function hitTest(world) {
    const selected = store.selectedShape;
    // A hidden shape is not clickable even when it is the selected one. Hiding
    // exists so the user can draw over the art underneath, and a shape you cannot
    // see but can still grab by accident is worse than no hiding at all.
    if (selected && !selected.hidden) {
      const vertex = nearestVertex(allVertices(selected), world, tolerance(VERTEX_GRAB));
      if (vertex) return { kind: 'vertex', shapeId: selected.id, index: vertex.index };
      const edge = nearestShapeEdge(selected, world, tolerance(EDGE_GRAB));
      if (edge) return { kind: 'edge', shapeId: selected.id, index: edge.index, point: edge.point };
    }
    // BACKWARDS through the bottom-first array, so the topmost shape wins a click
    // -- the same order the renderer paints forwards. Both directions are stated
    // in model/store.js, because getting one of them backwards means the thing you
    // click is not the thing on top and there is nothing on screen that says why.
    for (let i = store.shapes.length - 1; i >= 0; i -= 1) {
      const shape = store.shapes[i];
      if (shape.hidden) continue;
      // pointInShape, not pointInPolygon: a click inside a layer's hole is a click
      // on whatever is underneath it, which is what the hole is for.
      if (pointInShape(world, shape)) return { kind: 'body', shapeId: shape.id };
    }
    return null;
  }

  function updateHover(event) {
    const next = mode === 'edit' ? hitTest(worldPoint(event)) : null;
    const changed = JSON.stringify(next) !== JSON.stringify(hover);
    hover = next;
    canvas.style.cursor = cursorFor(next);
    if (changed) requestRender();
  }

  function cursorFor(hit) {
    if (pan) return 'grabbing';
    if (spaceHeld) return 'grab';
    if (mode === 'draw' || mode === 'detect') return 'crosshair';
    if (!hit) return 'default';
    if (hit.kind === 'vertex') return 'grab';
    if (hit.kind === 'edge') return 'copy';
    return 'move';
  }

  // --- modes ----------------------------------------------------------------

  /**
   * What the status line says when a mode starts.
   *
   * EACH ONE NOW POINTS AT THE PROPERTIES PANEL, which is half the fix for
   * Emanuele's "the properties on the right while drawing were absolutely not
   * obvious" — the other half being that the panel leads with the active tool's
   * controls (see ui/shape-inspector.js). The first place anyone looks when a mode
   * starts is the thing they just pressed, and the line over the canvas is the
   * closest text to it.
   */
  const MODE_HINTS = {
    draw:
      'Click to place vertices; click the first one or press Enter to close. ' +
      'Edge snap is in Properties, top right. Ctrl suppresses it; Middle-drag or Space+drag pans.',
    // BOTH GESTURES ARE NAMED, AND THE LASSO IS NAMED FIRST. Stage 3's click is still
    // the fastest way to take the sea, but it is the one that fails on architecture,
    // and a user who only reads the first clause should end up with the gesture that
    // works on more of the map.
    detect:
      'Drag a rough blob round a thing and the boundary is found for you; or click a flat region to fill it. ' +
      'Lasso slack and the rest are in Properties, top right. Escape leaves detect mode.',
    edit: '',
  };

  function setMode(next) {
    if (mode === next) return;
    if (next !== 'draw') holeFor = null;
    mode = next;
    draft = [];
    rubber = null;
    snapMark = null;
    hover = null;
    lasso = null;
    marquee = null;
    clearGhost();
    onStatus(MODE_HINTS[mode] ?? '');
    canvas.style.cursor = cursorFor(null);
    requestRender();
  }

  // --- draw mode ------------------------------------------------------------

  function placeVertex(world, event) {
    const source = getSource();
    if (!source) return;
    const point = clampToImage(withSnap(world, event), source);

    // Clicking the first vertex closes the polygon. This is the standard gesture
    // and the dashed line in the renderer advertises it, so it has to be the same
    // tolerance the user can see.
    if (draft.length >= MIN_VERTICES) {
      const start = draft[0];
      if (Math.hypot(point.x - start.x, point.y - start.y) <= tolerance(CLOSE_GRAB)) {
        closeDraft();
        return;
      }
    }
    draft.push(point);
    onStatus(
      draft.length < MIN_VERTICES
        ? `${draft.length} vertex${draft.length === 1 ? '' : 'es'} — at least ${MIN_VERTICES} to close.`
        : `${draft.length} vertices. Click the first one, or press Enter, to close. Middle-drag or Space+drag pans.`,
    );
    requestRender();
  }

  function closeDraft() {
    if (draft.length < MIN_VERTICES) {
      onStatus(`A shape needs at least ${MIN_VERTICES} vertices.`);
      return false;
    }
    if (holeFor) {
      const target = holeFor;
      const result = onHoleDrawn(target, draft);
      if (!result?.ok) {
        // Refused (outside the layer, overlapping another hole): keep the draft so
        // the user can see what was wrong and press Escape or fix it, and say why.
        onStatus(`${result?.reason ?? 'That hole could not be cut.'} Escape to give up.`);
        return false;
      }
      draft = [];
      setMode('edit');
      onStatus('Hole cut. It exports as hole-free pieces; the dashed line on the layer is where it will be split.');
      return true;
    }
    store.addShape(draft, { name: nextShapeName(store) });
    draft = [];
    setMode('edit');
    onStatus(
      'Shape closed. Drag a vertex to move it, click an edge to add one. ' +
        'Hover a vertex and press Delete to remove it, or drag a box over several first.',
    );
    return true;
  }

  function cancelDraft() {
    if (mode === 'detect') {
      setMode('edit');
      onStatus('Detect mode off.');
      return true;
    }
    if (mode !== 'draw') return false;
    draft = [];
    setMode('edit');
    onStatus('Drawing cancelled.');
    return true;
  }

  function removeLastDraftVertex() {
    if (mode !== 'draw' || draft.length === 0) return false;
    draft.pop();
    requestRender();
    return true;
  }

  // --- panning (the camera gesture) -----------------------------------------

  /**
   * Should the camera be panning right now? Asked of the STATE -- which buttons
   * are down -- and never of which button was just pressed.
   *
   * THIS IS THE SECOND HALF OF THE INTERACTION-MODEL FIX, and it was found by the
   * harness rather than reasoned out. The obvious version asks "was the middle
   * button pressed?" on pointerdown and "was it released?" on pointerup, and it
   * fails for both of the gestures that matter most here, for the same reason:
   *
   *   CHORDED BUTTONS DO NOT FIRE pointerdown AND pointerup. Pressing the middle
   *   button while the left is already holding a vertex -- exactly the gesture
   *   Emanuele described -- arrives as a `pointermove` with a changed `buttons`
   *   bitmask, not as a press. So does releasing it again while the left is still
   *   down. A press/release implementation therefore never starts the pan, and the
   *   half-fixed version that started it on the move never *ended* it: the pan
   *   stayed live, ate the rest of the drag, and swallowed the pointerup that
   *   should have closed the edit. Measured both ways in the harness.
   *
   *   PRESSING SPACE MID-DRAG produces no pointer event at all, so there is no
   *   press to trigger on either.
   *
   * Deriving it from state instead makes both cases fall out with no special
   * handling, and makes the rule sayable in one sentence: THE PAN LASTS EXACTLY AS
   * LONG AS THE THING THAT ASKS FOR IT. `buttons` is a bitmask -- 1 is left, 4 is
   * middle.
   */
  function wantsPan(event) {
    const middleDown = (event.buttons & 4) === 4;
    const leftDown = (event.buttons & 1) === 1;
    return middleDown || (spaceHeld && leftDown);
  }

  /**
   * Brings the pan into line with `wantsPan`. Called from down, move and up.
   *
   * One predicate and one reconciler, rather than a trigger on the press and a
   * matching trigger on the release, is what keeps the two halves from disagreeing
   * -- which is the failure mode that produced a pan nothing could stop.
   */
  function syncPan(event) {
    if (!pan && wantsPan(event)) startPan(event);
    else if (pan && !wantsPan(event)) endPan(event);
  }

  function startPan(event) {
    capture(event);
    pan = { pointerId: event.pointerId, last: screenPoint(event) };
    // Rule 1 in the header: a pan touches nothing in the document. `edit` is left
    // exactly as it is -- transaction open, anchors intact -- and simply stops
    // receiving movement until the pan ends.
    canvas.style.cursor = 'grabbing';
    requestRender();
  }

  function continuePan(event) {
    const now = screenPoint(event);
    camera.panByScreen(now.x - pan.last.x, now.y - pan.last.y);
    pan.last = now;
  }

  /**
   * Ends the pan and rebases whatever the edit gesture was doing.
   *
   * Rule 3 in the header. The shape did not move and the camera did, so every
   * anchor the edit gesture holds is stale by the pan distance. Rebasing from the
   * pointer's CURRENT position is what makes resuming continuous instead of a jump.
   */
  function endPan(event) {
    pan = null;
    release(event);
    if (edit) rebaseEdit(event);
    canvas.style.cursor = cursorFor(hover);
    requestRender();
  }

  function rebaseEdit(event) {
    const world = worldPoint(event);
    if (edit.kind === 'vertex') {
      const shape = store.shapeById(edit.shapeId);
      const vertex = shape && allVertices(shape)[edit.index];
      // Re-derive the grab offset from where the vertex actually is now, rather
      // than trusting the one taken before the pan.
      edit.offset = vertex ? { x: vertex.x - world.x, y: vertex.y - world.y } : { x: 0, y: 0 };
    } else if (edit.kind === 'body') {
      edit.fromWorld = world;
    }
    // A press that had not yet crossed the drag threshold should not count the pan
    // as movement: re-measure from here, or letting go after a pan would commit an
    // edit the user never made.
    if (!edit.moved) edit.fromScreen = screenPoint(event);
  }

  // --- pointer --------------------------------------------------------------

  function onPointerDown(event) {
    syncPan(event);
    // A pan owns the pointer while it lasts. This is rule 1 in the header -- the
    // press that starts a pan is swallowed, so in draw mode a middle-click or a
    // space+click does not also drop a vertex. Without it, a left-click during a
    // middle-drag places one halfway through a pan.
    if (pan) return;
    if (event.button !== 0) return;

    const source = getSource();
    if (!source) {
      onStatus('Load a battlemap first.');
      return;
    }

    const world = worldPoint(event);

    if (mode === 'draw') {
      placeVertex(world, event);
      return;
    }

    if (mode === 'detect') {
      // The ghost goes the moment the gesture starts. Leaving it would draw a
      // low-resolution outline on top of the full-resolution one it was previewing,
      // which reads as the detector having produced two slightly different shapes.
      clearGhost();
      // NOTHING IS COMMITTED ON POINTERDOWN -- the header's rule, and this is the
      // case that most needs it. The press only records a candidate; the release
      // decides whether it was a click (seed-fill where it landed) or a lasso (the
      // stroke it turned into). Detecting on the press would mean every lasso also
      // ran a full-resolution click-fill from its first pixel first, which on this
      // map is a visible second of stall before the stroke even starts drawing.
      capture(event);
      lasso = {
        pointerId: event.pointerId,
        points: [clampToImage(world, source)],
        fromScreen: screenPoint(event),
        moved: false,
      };
      return;
    }

    const hit = hitTest(world);

    // Alt+click removes a vertex. Alt rather than a right-click menu: it is one
    // gesture, it matches the "alt-click removes" convention the colour picker
    // already uses in this app, and a context menu over a canvas is a
    // disproportionate amount of machinery for one action.
    if (hit?.kind === 'vertex' && event.altKey) {
      if (!store.removeVertex(hit.shapeId, hit.index)) {
        onStatus(store.removalProblem(hit.shapeId, [hit.index]));
      }
      updateHover(event);
      return;
    }

    if (!hit) {
      // A BOX SELECT STARTS HERE AND IS DECIDED ON THE RELEASE, like every other
      // gesture in this file. Clearing the selection on the press -- which is what
      // this used to do -- would mean a rubber band that begins on empty canvas
      // deselects the very shape whose vertices it is about to gather, and shift-drag
      // could never be additive. See `onPointerUp` for the degenerate case: a press
      // that never moves is still the bare click it looks like, and still clears.
      capture(event);
      marquee = {
        pointerId: event.pointerId,
        from: clampToImage(world, source),
        to: clampToImage(world, source),
        fromScreen: screenPoint(event),
        additive: event.shiftKey,
        moved: false,
      };
      return;
    }

    capture(event);

    if (hit.kind === 'vertex') {
      // SHIFT-CLICK TOGGLES AND STARTS NO DRAG. Both halves matter: a shift-click is
      // a statement about the selection, and letting it also begin a drag means the
      // smallest wobble of the hand moves a vertex the user was only adding to a set.
      // Shift and not Ctrl, because Ctrl already suppresses snapping here and Shift
      // is what this app uses for "toggle selection" everywhere else.
      if (event.shiftKey) {
        store.toggleVertex(hit.shapeId, hit.index);
        release(event);
        updateHover(event);
        requestRender();
        return;
      }

      // A VERTEX ALREADY IN THE SELECTION DRAGS THE WHOLE SELECTION; one outside it
      // replaces the selection with itself and drags alone. That is the rule every
      // selection-based editor uses, and the alternative -- always replacing --
      // would make a multi-selection impossible to move, which is most of what
      // selecting several is for.
      const grouped = store.selectedShapeId === hit.shapeId && store.isVertexSelected(hit.index);
      if (!grouped) store.select(hit.shapeId, hit.index);
      const shape = store.shapeById(hit.shapeId);
      const vertex = (shape && allVertices(shape)[hit.index]) ?? world;
      edit = {
        kind: 'vertex',
        pointerId: event.pointerId,
        shapeId: hit.shapeId,
        index: hit.index,
        // See the grab-offset note in the header: the vertex keeps its position
        // relative to the pointer instead of jumping to the cursor.
        offset: { x: vertex.x - world.x, y: vertex.y - world.y },
        /** Where the dragged vertex started, so the group's offset is measured once. */
        origin: { x: vertex.x, y: vertex.y },
        fromScreen: screenPoint(event),
        moved: false,
        // The OTHER selected vertices, with the positions they started at. Positions
        // and not just indices, because each move applies the total offset from the
        // start rather than a per-frame delta: accumulating deltas drifts as soon as
        // one vertex of the group is clamped at the image edge and the rest are not.
        companions: grouped ? companionsOf(shape, store.selectedVertices, hit.index) : [],
      };
      return;
    }

    if (hit.kind === 'edge') {
      // Insert immediately, then drag the new vertex: the gesture is "add a
      // vertex here and put it there", and making it two separate actions means
      // every correction is a click followed by a drag.
      store.begin('add vertex');
      store.insertVertex(hit.shapeId, hit.index + 1, hit.point);
      edit = {
        kind: 'vertex',
        pointerId: event.pointerId,
        shapeId: hit.shapeId,
        index: hit.index + 1,
        offset: { x: hit.point.x - world.x, y: hit.point.y - world.y },
        origin: { x: hit.point.x, y: hit.point.y },
        fromScreen: screenPoint(event),
        moved: false,
        transaction: true,
        // A freshly inserted vertex drags alone, whatever was selected before: the
        // gesture is "put a new one here", not "move the set". The field is present
        // and empty rather than absent because `continueEdit` reads it on every move
        // of every vertex drag -- leaving it off threw six times in one harness run
        // and the only symptom was a vertex that would not move.
        companions: [],
      };
      return;
    }

    // SHIFT+CLICK ON A LAYER adds it to the layer set, or takes it out (decision
    // 50) -- the canvas half of the list's Ctrl+click, so the layers whose side
    // border or group is being set can be picked where they are seen. Like the
    // vertex shift-click above, it starts no drag.
    if (event.shiftKey) {
      store.toggleShapeInSet(hit.shapeId);
      release(event);
      updateHover(event);
      requestRender();
      return;
    }

    store.select(hit.shapeId, null);
    edit = {
      kind: 'body',
      pointerId: event.pointerId,
      shapeId: hit.shapeId,
      fromWorld: world,
      fromScreen: screenPoint(event),
      moved: false,
    };
  }

  /**
   * ORDER IS THE WHOLE FIX. The camera gesture is answered first, the document
   * gesture second, and the mode-specific idle behaviour last. The old version
   * asked about the MODE first, which is why a pan started in draw mode never
   * received a single movement.
   */
  function onPointerMove(event) {
    // A pan can both begin and end here, not only on a press or a release; see
    // `wantsPan` for why chorded buttons leave this as the only place that sees
    // them.
    syncPan(event);

    if (pan) {
      continuePan(event);
      return;
    }

    if (edit) {
      if (edit.pointerId !== event.pointerId) return;
      continueEdit(event);
      return;
    }

    // After the pan and the edit, before the idle behaviours -- so a middle-drag
    // mid-lasso pans (rule 1: it touches nothing) and the stroke simply stops
    // growing until the pan ends. No rebase is needed, unlike a vertex drag: the
    // stroke is stored in IMAGE space, so the camera moving does not invalidate a
    // single point of it. That is the one-coordinate-space decision paying off
    // (decision 20).
    if (lasso) {
      if (lasso.pointerId !== event.pointerId) return;
      continueLasso(event);
      return;
    }

    if (marquee) {
      if (marquee.pointerId !== event.pointerId) return;
      continueMarquee(event);
      return;
    }

    if (mode === 'draw') {
      const source = getSource();
      rubber = source ? clampToImage(withSnap(worldPoint(event), event), source) : null;
      requestRender();
      return;
    }

    if (mode === 'detect') {
      snapMark = null;
      const source = getSource();
      if (source) scheduleGhost(clampToImage(worldPoint(event), source));
      return;
    }

    updateHover(event);
  }

  /**
   * Appends to the lasso stroke, THINNED IN SCREEN SPACE.
   *
   * Thinned, because a pointer at 120 Hz over a two-second drag is 240 points and the
   * interesting shape of a rough blob is carried by a few dozen. Thinned in SCREEN
   * space rather than image space so the stroke has the same visual density at every
   * zoom: two image pixels apart is a dense stroke at 400% and a stroke of four
   * points at 8%, where a rough blob round a whole island is exactly the gesture
   * somebody makes.
   *
   * 2 px rather than something larger because this is the only record of what the
   * user drew, and the slack (`DEFAULT_LASSO_SLACK_PERCENT`) is what is allowed to
   * be forgiving about the stroke's accuracy -- the stroke itself should be what
   * happened.
   */
  function continueLasso(event) {
    const now = screenPoint(event);
    if (!lasso.moved && Math.hypot(now.x - lasso.fromScreen.x, now.y - lasso.fromScreen.y) < DRAG_THRESHOLD) return;
    lasso.moved = true;

    const source = getSource();
    if (!source) return;
    const point = clampToImage(worldPoint(event), source);
    const last = lasso.points[lasso.points.length - 1];
    if (Math.hypot(point.x - last.x, point.y - last.y) < tolerance(2)) return;
    lasso.points.push(point);
    requestRender();
  }

  /**
   * Grows the rubber band, and updates the selection LIVE as it grows.
   *
   * Live rather than on release, because the three vertex states are drawn
   * differently (see `render/view.js`) and watching anchors light up as the box
   * passes over them is the only way to know the box is catching what you meant
   * before you commit to it. The cost is one `selectVertices` call per move, which
   * notifies with kind 'selection' and so never touches autosave or undo.
   */
  function continueMarquee(event) {
    const now = screenPoint(event);
    if (!marquee.moved && Math.hypot(now.x - marquee.fromScreen.x, now.y - marquee.fromScreen.y) < DRAG_THRESHOLD) return;
    marquee.moved = true;

    const source = getSource();
    if (!source) return;
    marquee.to = clampToImage(worldPoint(event), source);
    const shapeId = marqueeShapeId();
    store.selectVertices(shapeId, verticesInMarquee(), { additive: marquee.additive });
    // Said live, and said every move rather than once at the end, because the count
    // is how the user knows the box caught what they meant while there is still time
    // to change it. The no-selection case has to be said out loud too: a box that
    // visibly selects nothing looks broken rather than inapplicable.
    const count = store.selectedVertices.length;
    onStatus(
      shapeId
        ? `${count} ${count === 1 ? 'vertex' : 'vertices'} selected. Delete removes them in one step; drag any of them to move them all.`
        : 'Box select works on the selected layer — click a layer first, then drag a box over its anchors.',
    );
    requestRender();
  }

  /**
   * WHOSE vertices a box gathers: the selected shape's, and only those.
   *
   * The same rule `hitTest` already applies -- vertices and edges are offered on the
   * selected shape alone -- and for the same reason. A box over a busy part of the
   * map would otherwise sweep up anchors from four layers at once, and since every
   * vertex command in the store takes one shape id there would then be nothing
   * sensible to do with the result. The status line says so when nothing is selected,
   * because a box that visibly selects nothing is otherwise indistinguishable from a
   * broken one.
   */
  function marqueeShapeId() {
    const selected = store.selectedShape;
    return selected && !selected.hidden ? selected.id : null;
  }

  function verticesInMarquee() {
    const shape = store.shapeById(marqueeShapeId());
    if (!shape) return [];
    const left = Math.min(marquee.from.x, marquee.to.x);
    const right = Math.max(marquee.from.x, marquee.to.x);
    const top = Math.min(marquee.from.y, marquee.to.y);
    const bottom = Math.max(marquee.from.y, marquee.to.y);
    const inside = [];
    const vertices = allVertices(shape);
    for (let i = 0; i < vertices.length; i += 1) {
      const point = vertices[i];
      if (point.x >= left && point.x <= right && point.y >= top && point.y <= bottom) inside.push(i);
    }
    return inside;
  }

  /** Says why a drag has stopped following the pointer, and clears it when it resumes. */
  function report(result) {
    if (result.ok && !edit.refused) return;
    edit.refused = !result.ok;
    onStatus(result.ok ? '' : result.reason);
  }

  function continueEdit(event) {
    const now = screenPoint(event);
    if (!edit.moved && Math.hypot(now.x - edit.fromScreen.x, now.y - edit.fromScreen.y) < DRAG_THRESHOLD) return;

    // The transaction opens on the FIRST movement, not on pointerdown, so a click
    // that never becomes a drag leaves no undo entry behind.
    if (!edit.moved) {
      edit.moved = true;
      if (!edit.transaction) {
        store.begin(edit.kind === 'body' ? 'move shape' : editLabel(edit));
        edit.transaction = true;
      }
    }

    const source = getSource();
    const world = worldPoint(event);

    if (edit.kind === 'vertex') {
      const target = clampToImage(withSnap({ x: world.x + edit.offset.x, y: world.y + edit.offset.y }, event), source);

      if (edit.companions.length === 0) {
        report(store.moveVertex(edit.shapeId, edit.index, target));
        return;
      }

      // THE WHOLE SELECTION MOVES BY WHAT THE GRABBED VERTEX ACTUALLY DID, snap
      // included. Snapping the companions individually was the other option and is
      // wrong: each would be pulled onto a different nearby line, which shears the
      // selection into a shape nobody drew. One vertex leads, the rest keep their
      // relative positions -- that is what "move these together" means.
      const dx = target.x - edit.origin.x;
      const dy = target.y - edit.origin.y;
      const places = edit.companions.map((start) => ({
        index: start.index,
        ...clampToImage({ x: start.x + dx, y: start.y + dy }, source),
      }));
      report(store.placeVertices(edit.shapeId, [{ index: edit.index, ...target }, ...places], 'move vertices'));
      return;
    }

    if (edit.kind === 'body') {
      const shape = store.shapeById(edit.shapeId);
      if (!shape) return;
      const dx = world.x - edit.fromWorld.x;
      const dy = world.y - edit.fromWorld.y;
      if (shape.holes?.length) {
        // The holes come along, and the layer stops whole at the edge of the map:
        // clamping point by point would squash the outline into its own holes.
        const box = polygonBounds(shape.points);
        const by = {
          x: Math.min(source.width - box.x - box.width, Math.max(-box.x, dx)),
          y: Math.min(source.height - box.y - box.height, Math.max(-box.y, dy)),
        };
        store.translateShape(edit.shapeId, by.x, by.y, 'move shape');
        edit.fromWorld = { x: edit.fromWorld.x + by.x, y: edit.fromWorld.y + by.y };
        return;
      }
      // No snapping on a whole-shape drag: there is no single vertex to pull, and
      // pulling one of them would shear the polygon rather than move it.
      const moved = shape.points.map((point) => clampToImage({ x: point.x + dx, y: point.y + dy }, source));
      store.setPoints(edit.shapeId, moved, 'move shape');
      edit.fromWorld = world;
    }
  }

  function onPointerUp(event) {
    // `pointercancel` means the gesture is over whatever the buttons say -- the OS
    // took the pointer -- so it is forced rather than reconciled.
    if (event.type === 'pointercancel') {
      if (pan) endPan(event);
      // A cancelled lasso is DROPPED, not committed. `pointercancel` means the OS
      // took the pointer away mid-gesture, so the stroke is a fragment of what the
      // user was drawing -- and a fragment traced as if it were finished would add a
      // layer shaped like half a thought.
      if (lasso) {
        lasso = null;
        release(event);
        requestRender();
      }
      // A cancelled marquee leaves whatever it had already selected. Unlike the
      // lasso it has produced nothing to throw away -- the selection it built is
      // real and live, and reverting it would undo work the user watched happen.
      if (marquee) {
        marquee = null;
        release(event);
        requestRender();
      }
    } else {
      syncPan(event);
    }
    // Still panning: the left button came up while the middle is still held. The
    // edit keeps waiting, which is what rule 2 in the header promises.
    if (pan) return;

    // THE RELEASE IS WHERE A DETECT GESTURE IS DECIDED. A drag is a lasso; anything
    // that never crossed the drag threshold is the click it looked like.
    if (lasso && lasso.pointerId === event.pointerId) {
      const stroke = lasso.points;
      const wasDrag = lasso.moved;
      lasso = null;
      release(event);
      requestRender();
      if (wasDrag && stroke.length >= 3) onLasso(stroke);
      else onDetect(stroke[0]);
      return;
    }

    // THE DEGENERATE BOX IS A DELIBERATE DECISION, NOT AN OVERSIGHT. A press on empty
    // canvas that never crosses the drag threshold is not treated as a zero-size box
    // select at all -- it is the bare click it looks like, and a bare click on empty
    // canvas clears the selection, which is what it did before box select existed and
    // what every editor does. The two readings happen to agree (an empty box selects
    // nothing, and nothing is what clearing leaves), but they agree for different
    // reasons and only one of them survives the shift modifier: SHIFT+click on empty
    // canvas clears nothing, because the user is plainly in the middle of building a
    // selection up and a stray click should not throw it away.
    if (marquee && marquee.pointerId === event.pointerId) {
      const wasDrag = marquee.moved;
      const additive = marquee.additive;
      marquee = null;
      release(event);
      if (!wasDrag && !additive) store.select(null);
      requestRender();
      return;
    }

    if (!edit || edit.pointerId !== event.pointerId) return;
    if (edit.transaction) store.end();
    edit = null;
    snapMark = null;
    release(event);
    updateHover(event);
    requestRender();
  }

  function onDoubleClick(event) {
    // In draw mode a double click closes the shape, which is what every polygon
    // tool does and what people try first. The second click of the pair has
    // already placed a vertex, so drop it again before closing.
    if (mode === 'draw') {
      event.preventDefault();
      if (draft.length > MIN_VERTICES) draft.pop();
      closeDraft();
    }
  }

  /** See "WHEEL PANNING" in the header for why each branch is the branch it is. */
  function onWheel(event) {
    event.preventDefault();
    const point = screenPoint(event);

    if (event.ctrlKey || event.metaKey) {
      // A trackpad pinch arrives as ctrl+wheel. Divided down because a pinch emits
      // many small deltas and a per-notch factor would zoom across the whole range
      // in one gesture.
      camera.setZoomAtScreen(point.x, point.y, camera.zoom * Math.exp(-event.deltaY / 220));
      return;
    }

    if (spaceHeld || event.deltaX !== 0) {
      camera.panByScreen(-event.deltaX, -event.deltaY);
      return;
    }

    if (event.shiftKey) {
      camera.panByScreen(-event.deltaY, 0);
      return;
    }

    // A fixed factor per notch rather than something proportional to deltaY:
    // wheel deltas differ wildly between mice, trackpads and browsers, and a
    // proportional zoom makes one of them unusable.
    const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    camera.setZoomAtScreen(point.x, point.y, camera.zoom * factor);
  }

  function capture(event) {
    // Real pointer capture, so a fast drag that leaves the canvas keeps working.
    // The handout editor learned this the hard way; see CLAUDE.md decision 11.
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* a synthetic event from the harness has no real pointer to capture */
    }
  }

  function release(event) {
    // Only release when nothing else still wants the pointer: a pan that ends
    // while a vertex drag is still held must leave the capture in place, or the
    // rest of that drag is lost the moment it leaves the canvas.
    if (pan || edit || marquee) return;
    try {
      canvas.releasePointerCapture(event.pointerId);
    } catch {
      /* see capture() */
    }
  }

  // --- wiring ---------------------------------------------------------------

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('dblclick', onDoubleClick);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('pointerleave', () => {
    // Not while a gesture is in flight. A fast pan or drag genuinely leaves the
    // canvas, and clearing the draft's rubber line mid-pan makes the shape being
    // drawn flicker out of existence. A lasso round the edge of the map does exactly
    // this, routinely.
    if (pan || edit || lasso || marquee) return;
    rubber = null;
    hover = null;
    snapMark = null;
    // The ghost goes with the pointer. Leaving it on screen after the cursor has
    // left the canvas turns a live preview into a stale shape that looks committed.
    clearGhost();
    requestRender();
  });
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  // Middle-click on a page normally starts Chrome's auto-scroll, which hijacks the
  // pointer and leaves a pan half-done. It is cancelled by preventing the aux
  // click's default, which is the only place that can be done.
  canvas.addEventListener('auxclick', (event) => {
    if (event.button === 1) event.preventDefault();
  });

  return {
    get mode() {
      return mode;
    },
    get busy() {
      return isBusy();
    },
    /** True while the camera is being dragged. The harness asserts on this. */
    get panning() {
      return Boolean(pan);
    },
    /** Handed to the renderer every frame; see view.js. */
    get interaction() {
      return {
        draft,
        rubber: mode === 'draw' ? rubber : null,
        hover,
        snap: snapMark,
        ghost: mode === 'detect' ? ghost : null,
        // Only once it IS a drag: a one-point stroke from a press that turns out to
        // be a click would flash a dot on the canvas at the moment of every click.
        lasso: lasso?.moved ? lasso.points : null,
        // Same rule for the box, and for the same reason: a zero-size rectangle
        // flashing under the cursor on every click would be noise.
        marquee: marquee?.moved ? { from: marquee.from, to: marquee.to } : null,
      };
    },
    /** What the pointer is over, for the keyboard. See `hover` and decision 34. */
    get hoveredVertex() {
      return hover?.kind === 'vertex' ? { shapeId: hover.shapeId, index: hover.index } : null;
    },
    /** The stroke in progress, for the harness. Null unless a lasso is being drawn. */
    get lassoStroke() {
      return lasso?.moved ? lasso.points.slice() : null;
    },
    /** The last ghost's measured cost, in ms. The harness reports it; see decision 30. */
    get ghostMs() {
      return ghost?.ms ?? null;
    },
    get draftLength() {
      return draft.length;
    },
    setMode,
    startDrawing: () => setMode('draw'),
    /** Draw a hole in layer `shapeId` with the ordinary draw gesture (decision 47). */
    startDrawingHole(shapeId) {
      setMode('edit');
      setMode('draw');
      holeFor = shapeId;
      onStatus('Drawing a HOLE in the selected layer: click round the courtyard or pit, then close it. Escape cancels.');
      requestRender();
    },
    get drawingHoleFor() {
      return mode === 'draw' ? holeFor : null;
    },
    startDetecting: () => setMode('detect'),
    closeDraft,
    cancelDraft,
    removeLastDraftVertex,
    setSpaceHeld(held) {
      if (spaceHeld === held) return;
      spaceHeld = held;
      // The cursor is the only affordance saying "space pans". Without it, the
      // shortcut is documentation rather than a feature.
      if (!pan && !edit) canvas.style.cursor = cursorFor(hover);
    },
  };
}

/**
 * The selected vertices OTHER than the one being dragged, with their start
 * positions. See the `companions` note in `onPointerDown` for why positions.
 */
function companionsOf(shape, selectedIndices, draggedIndex) {
  if (!shape) return [];
  const vertices = allVertices(shape);
  return selectedIndices
    .filter((index) => index !== draggedIndex && vertices[index])
    .map((index) => ({ index, x: vertices[index].x, y: vertices[index].y }));
}

/** The undo label for a vertex drag, singular or plural. */
function editLabel(edit) {
  return edit.companions.length > 0 ? 'move vertices' : 'move vertex';
}

/**
 * A default name, numbered so two shapes never share one.
 *
 * It goes into the exported filename, so the user is expected to rename it to
 * something they will recognise in a folder of thirteen PNGs -- but an unnamed
 * shape has to export to *something* distinguishable.
 *
 * `shapes.length + 1` was the obvious version and is wrong as soon as there is
 * more than one shape: draw three, delete the second, draw again, and the new one
 * is "layer 3" alongside the existing "layer 3". Both then export to the same
 * filename and one silently replaces the other in the downloads folder --
 * `export/export-all.js` numbers collisions for exactly this reason, but a
 * duplicate name is still confusing in the panel. So take the lowest number
 * nobody is using.
 */
function nextShapeName(store) {
  const taken = new Set(store.shapes.map((shape) => shape.name));
  for (let n = 1; ; n += 1) {
    const candidate = `layer ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}
