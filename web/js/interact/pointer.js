/**
 * pointer.js -- one state machine for every drag on the canvas.
 *
 * Modes: pan, marquee, move-layers, resize-layer, rotate-layer, move-handout.
 * A single machine rather than a listener per tool, because the hard part of
 * direct manipulation is that only one gesture may be live at a time and every
 * one of them has to end cleanly -- including when the pointer leaves the
 * window mid-drag. Pointer capture plus one `mode` variable makes that
 * provable by reading; several cooperating handlers do not.
 *
 * Everything the gesture writes goes through the store inside a transaction, so
 * a drag is one undo step and a cancelled drag (Escape) leaves nothing behind.
 *
 * CONTROLS, in one place because they are a promise to the user:
 *   wheel                  zoom at the cursor
 *   shift + wheel          pan sideways
 *   middle drag            pan
 *   space + drag           pan
 *   drag on empty paper    rubber-band select
 *   drag a layer           move it (ctrl: ignore snapping)
 *   shift + click a layer  add it to / remove it from the selection
 *   drag a handle          resize; shift keeps the aspect ratio
 *   drag the round handle  rotate; shift snaps to 15 degrees
 *   alt + drag             move the whole handout
 *   drag the name plate    move the whole handout
 *   BRUSH TOOL (B)         drag paints the selected layer's mask -- or the
 *                          layer under the pointer, which it selects first.
 *                          See interact/mask-brush.js; decision 45.
 *   drag a PAGE handle     resize the handout; its layers stay where they are
 *     (nothing selected)   on the canvas. Alt: they scale with the page.
 *                          Shift on a corner keeps the page's aspect ratio.
 *   double click text      edit it in place
 */

import { coversPage, topLayerAt, handoutAt, hitTestHandles, hitTestPageHandles, layersInRect, screenToLayerLocal } from './hit-test.js';
import { buildSnapTargets, snapBounds, guidesToScreen, SNAP_TOLERANCE_SCREEN } from './snapping.js';
import { RESIZE_HANDLES } from '../render/handles.js';

const MIN_SIZE = 12;
/** The smallest a page can be dragged to, in page px. Smaller is not a handout. */
const MIN_PAGE = 48;
/** Pointer travel before a press becomes a drag, in screen px. */
const DRAG_THRESHOLD = 3;
/** Height of the clickable name plate above each sheet, in screen px. */
const NAME_PLATE_HEIGHT = 20;

/**
 * @param {Object} options
 * @param {HTMLCanvasElement} options.canvas
 * @param {Object} options.camera
 * @param {Object} options.store
 * @param {() => Array<{handout: Object, resolved: Object}>} options.getScenes
 * @param {(patch: Object) => void} options.setInteraction Marquee/guides/hover.
 * @param {(blockId: string) => void} options.startTextEdit
 * @param {() => void} options.requestRender
 */
export function createPointerController({
  canvas,
  camera,
  store,
  getScenes,
  setInteraction,
  startTextEdit,
  requestRender,
  getTool = () => 'move',
  brush = null,
}) {
  /** @type {null|{mode: string, ...}} */
  let gesture = null;
  let spaceDown = false;

  function screenPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function activeScene() {
    return getScenes().find((scene) => scene.handout.id === store.activeHandoutId) ?? null;
  }

  function layerById(scene, blockId) {
    return scene?.resolved.layers.find((layer) => layer.id === blockId) ?? null;
  }

  /** True when the point is on a handout's name plate (the drag grip). */
  function namePlateAt(point) {
    for (const scene of [...getScenes()].reverse()) {
      const origin = camera.worldToScreen(scene.handout.position.x, scene.handout.position.y);
      const width = Math.max(140, scene.handout.size.width * camera.zoom);
      if (
        point.x >= origin.x &&
        point.x <= origin.x + width &&
        point.y >= origin.y - NAME_PLATE_HEIGHT &&
        point.y <= origin.y
      ) {
        return scene.handout;
      }
    }
    return null;
  }

  // --- gesture starts ------------------------------------------------------

  function beginPan(point) {
    gesture = { mode: 'pan', last: point };
    canvas.style.cursor = 'grabbing';
  }

  function beginMarquee(point) {
    gesture = { mode: 'marquee', origin: point, additive: false };
  }

  function beginMoveHandout(handout, point) {
    store.begin('move handout');
    gesture = {
      mode: 'move-handout',
      handoutId: handout.id,
      origin: point,
      start: { ...handout.position },
      moved: false,
    };
    canvas.style.cursor = 'grabbing';
  }

  function beginMoveLayers(point) {
    const scene = activeScene();
    if (!scene) return;
    const layers = store.selection
      .map((id) => layerById(scene, id))
      .filter((layer) => layer && !layer.locked);
    if (layers.length === 0) return;

    store.begin('move layer');
    gesture = {
      mode: 'move',
      origin: point,
      moved: false,
      handoutId: scene.handout.id,
      // The starting frames are the RESOLVED ones, so dragging a layer that was
      // placed by its preset works and simply writes the first override.
      starts: layers.map((layer) => ({ id: layer.id, frame: { ...layer.frame } })),
      targets: buildSnapTargets(scene.handout, scene.resolved, layers.map((layer) => layer.id)),
    };
  }

  function beginResize(layer, handle, point) {
    const scene = activeScene();
    store.begin('resize layer');
    gesture = {
      mode: 'resize',
      handoutId: scene.handout.id,
      blockId: layer.id,
      handle,
      start: { ...layer.frame },
      origin: point,
      moved: false,
    };
  }

  /**
   * RESIZING THE PAGE (2026-10-08, CLAUDE.md decision 42).
   *
   * What happens to the layers was Emanuele's call: they STAY WHERE THEY ARE on
   * the canvas, and Alt makes them scale with the page instead. So by default
   * the edge you drag moves like a crop -- drag the left edge in and the page
   * loses its left margin while the writing does not move -- and Alt turns it
   * into "make the whole sheet bigger". Alt is read on EVERY move, not at the
   * press, so you can change your mind mid-drag and see both.
   *
   * Two consequences, both deliberate:
   *  - "Stay put" pins every layer, including ones placed by the preset: their
   *    resolved frame is written as a per-sheet override (exactly what dragging a
   *    layer does), because a preset frame is normalised to the page and would
   *    otherwise move. The inspector's "Reset to preset placement" undoes it per
   *    layer.
   *  - "Scale" scales FRAMES, not type. A preset-placed layer follows the page by
   *    itself; a hand-placed one has its frame scaled. Font sizes are style and
   *    are left alone -- text reflows into its bigger box rather than growing.
   *
   * Every layer's start frame is captured at the press and every move recomputes
   * from it, so the drag is one undo step (decision 10) and Escape rolls it back.
   */
  function beginResizePage(scene, handleId, point) {
    store.begin('resize handout');
    gesture = {
      mode: 'resize-page',
      handoutId: scene.handout.id,
      handle: handleId,
      origin: point,
      moved: false,
      startPosition: { ...scene.handout.position },
      startSize: { ...scene.handout.size },
      starts: scene.resolved.layers.map((layer) => ({
        id: layer.id,
        frame: { ...layer.frame },
        placed: layer.frameSource === 'override',
      })),
    };
  }

  function updateResizePage(point, event) {
    const spec = RESIZE_HANDLES.find((handle) => handle.id === gesture.handle);
    if (!spec) return;
    const { startPosition: p0, startSize: s0 } = gesture;
    const world = camera.screenToWorld(point.x, point.y);
    let left = p0.x;
    let top = p0.y;
    let right = p0.x + s0.width;
    let bottom = p0.y + s0.height;
    if (spec.fx === 0) left = Math.min(world.x, right - MIN_PAGE);
    if (spec.fx === 1) right = Math.max(world.x, left + MIN_PAGE);
    if (spec.fy === 0) top = Math.min(world.y, bottom - MIN_PAGE);
    if (spec.fy === 1) bottom = Math.max(world.y, top + MIN_PAGE);

    if (event.shiftKey && spec.fx !== 0.5 && spec.fy !== 0.5) {
      // Corner + Shift keeps the page's proportions, anchored at the far corner.
      const scale = Math.max((right - left) / s0.width, (bottom - top) / s0.height);
      const width = s0.width * scale;
      const height = s0.height * scale;
      if (spec.fx === 0) left = right - width;
      else right = left + width;
      if (spec.fy === 0) top = bottom - height;
      else bottom = top + height;
    }

    const position = { x: Math.round(left), y: Math.round(top) };
    const size = { width: Math.round(right - left), height: Math.round(bottom - top) };
    store.updateHandout(gesture.handoutId, { position, size }, 'resize handout');

    const scale = event.altKey;
    const sx = size.width / s0.width;
    const sy = size.height / s0.height;
    const dx = position.x - p0.x;
    const dy = position.y - p0.y;
    for (const entry of gesture.starts) {
      const f = entry.frame;
      if (scale) {
        // A preset-placed layer is normalised to the page and follows it by
        // itself; writing a frame would only take it off its preset.
        if (!entry.placed) {
          store.clearFrame(gesture.handoutId, entry.id);
          continue;
        }
        store.setFrame(
          gesture.handoutId,
          entry.id,
          { x: Math.round(f.x * sx), y: Math.round(f.y * sy), w: Math.round(f.w * sx), h: Math.round(f.h * sy), rotation: f.rotation ?? 0 },
          'resize handout',
        );
      } else {
        // Same place on the canvas: the page origin moved by (dx, dy), so the
        // page-relative frame moves the other way.
        store.setFrame(gesture.handoutId, entry.id, { ...f, x: Math.round(f.x - dx), y: Math.round(f.y - dy) }, 'resize handout');
      }
    }
  }

  function beginRotate(layer, point) {
    const scene = activeScene();
    const centreWorld = {
      x: scene.handout.position.x + layer.frame.x + layer.frame.w / 2,
      y: scene.handout.position.y + layer.frame.y + layer.frame.h / 2,
    };
    const centre = camera.worldToScreen(centreWorld.x, centreWorld.y);
    store.begin('rotate layer');
    gesture = {
      mode: 'rotate',
      handoutId: scene.handout.id,
      blockId: layer.id,
      start: { ...layer.frame },
      centre,
      startAngle: Math.atan2(point.y - centre.y, point.x - centre.x),
      moved: false,
    };
    canvas.style.cursor = 'grabbing';
  }

  // --- gesture updates ----------------------------------------------------

  function updateMove(point, event) {
    const scene = activeScene();
    if (!scene) return;
    const worldDelta = {
      x: (point.x - gesture.origin.x) / camera.zoom,
      y: (point.y - gesture.origin.y) / camera.zoom,
    };

    // Union of the dragged boxes, so a multi-selection snaps as one object.
    const union = unionOfFrames(gesture.starts.map((entry) => entry.frame));
    let snap = { dx: 0, dy: 0, guides: [] };
    // Ctrl suspends snapping. Not shift: shift already means "toggle this layer
    // in the selection" on the way down, so a shift-drag never becomes a move.
    if (!event.ctrlKey && !event.metaKey) {
      const moved = { ...union, x: union.x + worldDelta.x, y: union.y + worldDelta.y };
      snap = snapBounds(moved, gesture.targets, SNAP_TOLERANCE_SCREEN / camera.zoom);
    }

    for (const entry of gesture.starts) {
      store.setFrame(
        gesture.handoutId,
        entry.id,
        {
          ...entry.frame,
          x: Math.round(entry.frame.x + worldDelta.x + snap.dx),
          y: Math.round(entry.frame.y + worldDelta.y + snap.dy),
        },
        'move layer',
      );
    }
    setInteraction({ guides: guidesToScreen(snap.guides, scene.handout, camera) });
  }

  function updateResize(point, event) {
    const scene = activeScene();
    const start = gesture.start;
    const spec = RESIZE_HANDLES.find((handle) => handle.id === gesture.handle);
    if (!spec || !scene) return;

    // Work in the box's own unrotated space, then put the centre back so that
    // the handle's opposite corner stays exactly where it was on screen.
    const local = screenToLayerLocal(
      point,
      { frame: start },
      scene.handout,
      camera,
    );
    const signX = spec.fx === 1 ? 1 : spec.fx === 0 ? -1 : 0;
    const signY = spec.fy === 1 ? 1 : spec.fy === 0 ? -1 : 0;

    let width = signX === 1 ? local.x : signX === -1 ? start.w - local.x : start.w;
    let height = signY === 1 ? local.y : signY === -1 ? start.h - local.y : start.h;
    width = Math.max(MIN_SIZE, width);
    height = Math.max(MIN_SIZE, height);

    if (event.shiftKey && signX !== 0 && signY !== 0) {
      const scale = Math.max(width / start.w, height / start.h);
      width = start.w * scale;
      height = start.h * scale;
    }

    const angle = ((start.rotation ?? 0) * Math.PI) / 180;
    const anchorLocal = { x: (1 - spec.fx) * start.w, y: (1 - spec.fy) * start.h };
    const startCentre = { x: start.x + start.w / 2, y: start.y + start.h / 2 };
    const anchorPage = rotateAround(anchorLocal, start, angle, startCentre);
    const centrePage = {
      x: anchorPage.x + ((signX * width) / 2) * Math.cos(angle) - ((signY * height) / 2) * Math.sin(angle),
      y: anchorPage.y + ((signX * width) / 2) * Math.sin(angle) + ((signY * height) / 2) * Math.cos(angle),
    };

    store.setFrame(
      gesture.handoutId,
      gesture.blockId,
      {
        x: Math.round(centrePage.x - width / 2),
        y: Math.round(centrePage.y - height / 2),
        w: Math.round(width),
        h: Math.round(height),
        rotation: start.rotation ?? 0,
      },
      'resize layer',
    );
  }

  function updateRotate(point, event) {
    const angleNow = Math.atan2(point.y - gesture.centre.y, point.x - gesture.centre.x);
    let degrees = (gesture.start.rotation ?? 0) + ((angleNow - gesture.startAngle) * 180) / Math.PI;
    if (event.shiftKey) degrees = Math.round(degrees / 15) * 15;
    store.setFrame(
      gesture.handoutId,
      gesture.blockId,
      { ...gesture.start, rotation: Number(degrees.toFixed(2)) },
      'rotate layer',
    );
  }

  function updateMarquee(point) {
    const rect = rectBetween(gesture.origin, point);
    setInteraction({ marquee: rect });
    const scene = activeScene();
    if (!scene) return;
    const hits = layersInRect(rect, scene.resolved, scene.handout, camera);
    store.select(hits, { additive: gesture.additive });
  }

  // --- event wiring -------------------------------------------------------

  function onPointerDown(event) {
    if (event.button === 2) return; // the right-click menu, handouts/right-click.js
    capturePointer(event.pointerId);
    const point = screenPoint(event);

    if (event.button === 1 || spaceDown) {
      beginPan(point);
      return;
    }

    const scenes = getScenes();
    const scene = activeScene();

    // The mask brush owns every left-button drag while it is the tool. Panning
    // (space, middle button) was handled above and still works mid-brush.
    if (getTool() === 'brush' && brush) {
      beginBrush(point);
      return;
    }

    // 0. The page's own handles, only while nothing is selected (see chrome.js).
    //    Before Alt is consulted, so Alt+handle scales rather than moving the sheet.
    if (scene && store.selection.length === 0) {
      const pageHandle = hitTestPageHandles(point, scene.handout, camera);
      if (pageHandle) return beginResizePage(scene, pageHandle.id, point);
    }

    // 1. A handle on the single selected layer wins over everything under it.
    if (scene && store.selection.length === 1) {
      const layer = layerById(scene, store.selection[0]);
      if (layer) {
        const handle = hitTestHandles(point, layer, scene.handout, camera);
        if (handle?.kind === 'rotate') return beginRotate(layer, point);
        if (handle?.kind === 'resize') return beginResize(layer, handle.id, point);
      }
    }

    // 2. The name plate above a sheet drags the sheet.
    const plate = namePlateAt(point);
    if (plate) {
      store.setActiveHandout(plate.id);
      return beginMoveHandout(plate, point);
    }

    const underPointer = handoutAt(point, scenes, camera);
    if (!underPointer) {
      if (!event.shiftKey) store.clearSelection();
      beginMarquee(point);
      return;
    }

    if (underPointer.id !== store.activeHandoutId) store.setActiveHandout(underPointer.id);
    const current = activeScene();

    // 3. Alt turns any drag on the page into a sheet move.
    if (event.altKey) return beginMoveHandout(underPointer, point);

    const hit = topLayerAt(point, current.resolved, current.handout, camera);
    if (!hit) {
      // A paper picked from its button can still be dragged; a click on it goes to the page.
      const paper = store.selection.length === 1 && layerById(current, store.selection[0]);
      if (paper && !paper.locked && coversPage(paper, current.handout)) {
        beginMoveLayers(point);
        if (gesture) gesture.toPage = true;
        return;
      }
      if (!event.shiftKey) store.clearSelection();
      gesture = { mode: 'marquee', origin: point, additive: event.shiftKey };
      return;
    }

    if (event.shiftKey) store.select(hit.id, { toggle: true });
    else if (!store.isSelected(hit.id)) store.select(hit.id);
    if (store.isSelected(hit.id)) beginMoveLayers(point);
  }

  /**
   * Paints the single selected layer, or the layer under the pointer (selecting
   * it), so "pick the brush and paint over the word" works without a separate
   * click to select first. A locked layer is left alone, as it is by every other
   * gesture.
   */
  function beginBrush(point) {
    const scenes = getScenes();
    const underPointer = handoutAt(point, scenes, camera);
    if (underPointer && underPointer.id !== store.activeHandoutId) store.setActiveHandout(underPointer.id);
    const scene = activeScene();
    if (!scene) return;
    let layer = store.selection.length === 1 ? layerById(scene, store.selection[0]) : null;
    if (!layer) {
      layer = topLayerAt(point, scene.resolved, scene.handout, camera, { includePapers: true });
      if (layer) store.select(layer.id);
    }
    if (!layer || layer.locked) return;
    gesture = { mode: 'brush' };
    brush.begin(scene, layer, point);
  }

  function onPointerMove(event) {
    const point = screenPoint(event);
    if (getTool() === 'brush' && brush) {
      setInteraction({ brush: { x: point.x, y: point.y, radius: (brush.settings.size / 2) * camera.zoom, mode: brush.settings.mode } });
    }

    if (!gesture) {
      updateHover(point);
      return;
    }

    if (
      !gesture.moved &&
      gesture.origin &&
      Math.hypot(point.x - gesture.origin.x, point.y - gesture.origin.y) < DRAG_THRESHOLD
    ) {
      return; // a click with a twitch in it is still a click
    }
    if (gesture.origin) gesture.moved = true;

    switch (gesture.mode) {
      case 'pan':
        camera.panByScreen(point.x - gesture.last.x, point.y - gesture.last.y);
        gesture.last = point;
        break;
      case 'move':
        updateMove(point, event);
        break;
      case 'resize':
        updateResize(point, event);
        break;
      case 'rotate':
        updateRotate(point, event);
        break;
      case 'resize-page':
        updateResizePage(point, event);
        break;
      case 'brush':
        brush.move(point);
        break;
      case 'marquee':
        updateMarquee(point);
        break;
      case 'move-handout':
        store.updateHandout(
          gesture.handoutId,
          {
            position: {
              x: Math.round(gesture.start.x + (point.x - gesture.origin.x) / camera.zoom),
              y: Math.round(gesture.start.y + (point.y - gesture.origin.y) / camera.zoom),
            },
          },
          'move handout',
        );
        break;
      default:
        break;
    }
    requestRender();
  }

  /**
   * Pointer capture keeps a drag alive when the pointer leaves the canvas.
   * Wrapped because it throws for a pointer id the browser does not know about
   * -- which happens with synthetic events (the dev self-test drives the editor
   * that way) and must not take the whole gesture down with it.
   */
  function capturePointer(pointerId) {
    try {
      canvas.setPointerCapture(pointerId);
    } catch {
      /* not capturable; the drag still works, it just ends at the canvas edge */
    }
  }

  function releasePointer(pointerId) {
    try {
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    } catch {
      /* nothing to release */
    }
  }

  function onPointerUp(event) {
    releasePointer(event.pointerId);
    // The stroke commits itself, asynchronously (it encodes a PNG); the store has
    // no transaction open for it, so there is nothing to commit here.
    if (gesture?.mode === 'brush') brush.end();
    if (gesture) {
      store.commit();
      if (gesture.toPage && !gesture.moved) store.clearSelection();
      setInteraction({ marquee: null, guides: [] });
    }
    gesture = null;
    canvas.style.cursor = spaceDown ? 'grab' : 'default';
    updateHover(screenPoint(event));
    requestRender();
  }

  /** Cursor feedback and the hover outline, when no gesture is running. */
  function updateHover(point) {
    if (getTool() === 'brush' && brush && !spaceDown) {
      // The brush draws its own cursor -- a circle the size of the brush -- so the
      // system arrow would only sit in the middle of it and hide the centre.
      canvas.style.cursor = 'none';
      return;
    }
    const scene = activeScene();
    let cursor = spaceDown ? 'grab' : 'default';
    let hoverBlockId = null;

    if (scene && store.selection.length === 1) {
      const layer = layerById(scene, store.selection[0]);
      const handle = layer ? hitTestHandles(point, layer, scene.handout, camera) : null;
      if (handle) cursor = handle.cursor;
    }
    if (scene && store.selection.length === 0) {
      const pageHandle = hitTestPageHandles(point, scene.handout, camera);
      if (pageHandle) cursor = pageHandle.cursor;
    }
    if (cursor === 'default') {
      if (namePlateAt(point)) cursor = 'grab';
      else if (scene) {
        const hit = topLayerAt(point, scene.resolved, scene.handout, camera);
        if (hit) {
          hoverBlockId = hit.id;
          cursor = 'move';
        }
      }
    }
    canvas.style.cursor = cursor;
    setInteraction({ hoverBlockId });
  }

  function onDoubleClick(event) {
    const point = screenPoint(event);
    const scene = activeScene();
    if (!scene) return;
    const hit = topLayerAt(point, scene.resolved, scene.handout, camera);
    if (hit && hit.type === 'text' && !hit.locked) {
      store.select(hit.id);
      startTextEdit(hit.id);
    }
  }

  function onWheel(event) {
    event.preventDefault();
    const point = screenPoint(event);
    if (event.shiftKey) {
      camera.panByScreen(-event.deltaY, 0);
      return;
    }
    // A fixed ratio per notch, so zoom feels the same on a mouse wheel and on a
    // trackpad, where deltaY is tiny and continuous.
    const factor = Math.exp(-event.deltaY * 0.0015);
    camera.zoomAtScreen(point.x, point.y, factor);
  }

  function onKeyDown(event) {
    if (event.code === 'Space' && !event.repeat) {
      spaceDown = true;
      if (!gesture) canvas.style.cursor = 'grab';
      if (event.target === document.body) event.preventDefault();
    }
    if (event.key === 'Escape' && gesture?.mode === 'brush') {
      brush.cancel();
      gesture = null;
      return;
    }
    if (event.key === 'Escape' && gesture) {
      store.rollback();
      gesture = null;
      setInteraction({ marquee: null, guides: [] });
      requestRender();
    }
  }

  function onKeyUp(event) {
    if (event.code === 'Space') {
      spaceDown = false;
      if (!gesture) canvas.style.cursor = 'default';
    }
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('dblclick', onDoubleClick);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  return {
    /** True while a drag is in progress -- the UI suppresses rebuilds then. */
    get busy() {
      return gesture !== null;
    },
    destroy() {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    },
  };
}

// --- small geometry helpers -----------------------------------------------

function unionOfFrames(frames) {
  const x = Math.min(...frames.map((frame) => frame.x));
  const y = Math.min(...frames.map((frame) => frame.y));
  const right = Math.max(...frames.map((frame) => frame.x + frame.w));
  const bottom = Math.max(...frames.map((frame) => frame.y + frame.h));
  return { x, y, w: right - x, h: bottom - y };
}

function rectBetween(a, b) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/** A point in a box's local space -> page space, given the box and its angle. */
function rotateAround(local, frame, angle, centre) {
  const dx = local.x - frame.w / 2;
  const dy = local.y - frame.h / 2;
  return {
    x: centre.x + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: centre.y + dx * Math.sin(angle) + dy * Math.cos(angle),
  };
}
