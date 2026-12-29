/**
 * camera.js -- the view onto the infinite canvas.
 *
 * One coordinate convention, used everywhere:
 *
 *   WORLD  px on the infinite canvas. Handout positions live here. 1 world px
 *          == 1 CSS px at zoom 1, which decision 4 (screen-resolution export)
 *          lets us get away with and which makes font sizes mean what they say.
 *   PAGE   px relative to one handout's top-left corner. Layer frames live here
 *          so that moving a handout never rewrites its layers.
 *   SCREEN css px in the canvas element. Pointer events arrive here.
 *
 * The camera holds the world point at the viewport's top-left plus a zoom, and
 * converts between WORLD and SCREEN. Nothing else in the app is allowed to do
 * that arithmetic; when a bug puts things half a handout away from the pointer,
 * this is the only file it can be in.
 */

import { animate, isStill } from '../ui/motion.js';

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 16;

export function createCamera({ onChange = () => {} } = {}) {
  const state = { x: 0, y: 0, zoom: 1 };
  /** Stops the glide that is under way. */
  let stop = () => {};

  function clampZoom(zoom) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
  }

  const camera = {
    get x() {
      return state.x;
    },
    get y() {
      return state.y;
    },
    get zoom() {
      return state.zoom;
    },

    worldToScreen(worldX, worldY) {
      return { x: (worldX - state.x) * state.zoom, y: (worldY - state.y) * state.zoom };
    },

    screenToWorld(screenX, screenY) {
      return { x: screenX / state.zoom + state.x, y: screenY / state.zoom + state.y };
    },

    /** Screen distance -> world distance. Useful for hit-test tolerances. */
    screenToWorldDistance(distance) {
      return distance / state.zoom;
    },

    /**
     * Goes to where `change` puts the view, instead of jumping there: `() => camera.fitBounds(...)`.
     * Every point of the map crosses the screen in a straight line. Any other move stops it.
     */
    glide(change) {
      stop();
      const from = { ...state };
      change();
      const to = { ...state };
      const step = (t) => {
        if (t === 1) Object.assign(state, to);
        else {
          state.zoom = from.zoom * (to.zoom / from.zoom) ** t;
          const share = Math.abs(to.zoom - from.zoom) > 1e-9 ? (state.zoom - from.zoom) / (to.zoom - from.zoom) : t;
          for (const axis of ['x', 'y']) state[axis] = (from[axis] * from.zoom + (to[axis] * to.zoom - from[axis] * from.zoom) * share) / state.zoom;
        }
        onChange();
      };
      if (!isStill()) step(0);
      stop = animate(320, step);
    },

    /** Pans by a screen-space delta, so dragging tracks the pointer exactly. */
    panByScreen(dx, dy) {
      stop();
      state.x -= dx / state.zoom;
      state.y -= dy / state.zoom;
      onChange();
    },

    /**
     * Zooms while keeping one screen point pinned to the same world point --
     * i.e. the thing under the cursor does not move. Any other zoom behaviour
     * feels broken on a large canvas.
     */
    zoomAtScreen(screenX, screenY, factor) {
      stop();
      const before = camera.screenToWorld(screenX, screenY);
      state.zoom = clampZoom(state.zoom * factor);
      const after = camera.screenToWorld(screenX, screenY);
      state.x += before.x - after.x;
      state.y += before.y - after.y;
      onChange();
    },

    setZoomAtScreen(screenX, screenY, zoom) {
      camera.zoomAtScreen(screenX, screenY, clampZoom(zoom) / state.zoom);
    },

    /** Centres a world rectangle in the viewport at a zoom that fits it. */
    fitBounds(bounds, viewport, { padding = 48, side = padding, maxZoom = 2 } = {}) {
      if (!bounds || bounds.width <= 0 || bounds.height <= 0) return;
      stop();
      const usableWidth = Math.max(1, viewport.width - side * 2);
      const usableHeight = Math.max(1, viewport.height - padding * 2);
      const zoom = clampZoom(
        Math.min(usableWidth / bounds.width, usableHeight / bounds.height, maxZoom),
      );
      state.zoom = zoom;
      state.x = bounds.x + bounds.width / 2 - viewport.width / 2 / zoom;
      state.y = bounds.y + bounds.height / 2 - viewport.height / 2 / zoom;
      onChange();
    },

    /** Keeps the zoom, centres the view on a world rectangle. */
    centreOn(bounds, viewport) {
      stop();
      state.x = bounds.x + bounds.width / 2 - viewport.width / 2 / state.zoom;
      state.y = bounds.y + bounds.height / 2 - viewport.height / 2 / state.zoom;
      onChange();
    },

    /** The visible world rectangle, used to skip drawing off-screen handouts. */
    visibleWorld(viewport) {
      return {
        x: state.x,
        y: state.y,
        width: viewport.width / state.zoom,
        height: viewport.height / state.zoom,
      };
    },

    serialise() {
      return { ...state };
    },

    /**
     * Puts the view back where `serialise` found it.
     *
     * Deliberately viewport-independent: the state is a world point and a zoom,
     * not a rectangle, so it can be restored before the canvas has been laid out
     * and does not need the window to be the size it was when it was saved. A
     * different window size shifts what is visible slightly, which is right --
     * the alternative is re-fitting and losing the position entirely.
     */
    restore(saved) {
      if (!saved || !Number.isFinite(saved.zoom)) return false;
      stop();
      state.x = Number.isFinite(saved.x) ? saved.x : 0;
      state.y = Number.isFinite(saved.y) ? saved.y : 0;
      state.zoom = clampZoom(saved.zoom);
      onChange();
      return true;
    },
  };

  return camera;
}

/** Union of world rectangles, or null for none. Used by every zoom-to-* action. */
export function unionBounds(rects) {
  let result = null;
  for (const rect of rects) {
    if (!rect) continue;
    if (!result) {
      result = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      continue;
    }
    const right = Math.max(result.x + result.width, rect.x + rect.width);
    const bottom = Math.max(result.y + result.height, rect.y + rect.height);
    result.x = Math.min(result.x, rect.x);
    result.y = Math.min(result.y, rect.y);
    result.width = right - result.x;
    result.height = bottom - result.y;
  }
  return result;
}
