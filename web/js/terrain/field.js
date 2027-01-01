/**
 * field.js -- the height map and everything that changes it (CLAUDE.md decision 60).
 *
 * ONE NUMBER PER POINT of a grid laid over the map, 0 to 10, in the Diorama's units: 1
 * is one TTS unit. The grid is coarser than the picture on purpose. A brush stroke has
 * to redraw it many times a second, and a mini cannot feel a five pixel ledge.
 *
 * THE HEIGHTS ARE A STACK, worked out from the bottom up. An item is either an AREA (an
 * outline, a height and a slope, which can be changed for ever) or PAINT (everything the
 * brushes did since the last area). Paint is kept as a cover and a height already
 * multiplied by it, exactly as a picture layer is, so what is under it can change and
 * the paint is still right: `new = under * (1 - cover) + paint`. Its `sides` say what its
 * cliffs are made of, 0 where it leaves that to what is under it. That is what lets an
 * outline be edited without touching the sculpting on top of it.
 *
 * A STROKE IS A MASK OVER WHAT WAS THERE. Every tool writes how strongly it covers each
 * point, and the height is worked out from the height before the stroke. So going over
 * a spot twice in one stroke does nothing more, and a soft edge stays the edge you see.
 *
 * AN OUTLINE WITH WALLS (rooms.js) is kept like paint, a cover and a height multiplied by it,
 * so a room that is open to the ground shows whatever is under it.
 *
 * GROUND AND WALLS ARE WORKED OUT APART, and the walls are put on the ground last. So an
 * outline drawn over a wall changes the ground on both sides of it and leaves it standing,
 * unless it is higher than the wall there or has `cut`. Paint still goes over everything.
 *
 * WHAT IS INSIDE AN OUTLINE WITH WALLS BELONGS TO IT: it stops at the edge of it, moves along
 * with it, and goes up and down with the floor it stands on. That is worked out from where the
 * two are and never kept, so dragging one in or out is all there is to it.
 *
 * Coordinates are map pixels everywhere outside this file.
 */

import { elevations } from '../diorama/model/elevation.js';
import { normaliseSurface } from '../diorama/model/surface.js';
import { newId } from '../model/ids.js';
import { TINTS_MAX, isTint, kindIn, kindOf, tintIn } from './rock.js';
import { heightsOfWalls, isOld, isWalled, movedWalls, planOf, raised, reachOut, renewed, stretchedWalls, topOf } from './rooms.js';
import { FORM_KEYS, PLAIN, arrowOf, formOf, liftOf, merlons, slopeOf } from './shapes.js';

export const MERLON = 100;
export const MAX_HEIGHT = 10;
const LONGEST = 1024;
const UNDO_STEPS = 60;
/** How much one point of the grid has to stand over the next to be a ledge rather than a slope. */
const LEDGE = 0.25;
/** How many points outside a pit its sides reach. */
const FOOT = 3;
/** What paint is made of. */
const PARTS = ['cover', 'value', 'sides'];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const smooth = (t) => t * t * (3 - 2 * t);

export function fieldSize(width, height) {
  const scale = Math.min(1, LONGEST / Math.max(width, height));
  return { cols: Math.max(2, Math.round(width * scale)), rows: Math.max(2, Math.round(height * scale)) };
}

/** @param {{width: number, height: number}} map */
export function createField(map, saved = [], named = [], lines = []) {
  const { cols, rows } = fieldSize(map.width, map.height);
  const heights = new Float32Array(cols * rows);
  /** What the ground at each point is made of, for the cliffs: a kind and a colour (rock.js). */
  const kinds = new Uint8Array(cols * rows);
  /**
   * 1 on a roof, a ramp or stairs, which show the map however steep they are. On a merlon
   * MERLON and how many tenths of a unit it stands above its wall.
   */
  const roofs = new Uint8Array(cols * rows);
  /** Bottom first. Replaced, never changed in place, so undo only has to keep the old list. */
  let items = [];
  /** Numbers with a name (variables.js). Here because undo has to take them along with the areas that use them. */
  let variables = named;
  /** Lines that are only there to snap to (straight.js). Here so that undo has them too. */
  let guides = lines;
  const sx = (cols - 1) / map.width;
  const sy = (rows - 1) / map.height;
  const done = [];
  const undone = [];
  let stroke = null;
  /** While the heights are worked out: how much of each point is wall, and its height times that. */
  const standing = new Float32Array(cols * rows);
  const tops = new Float32Array(cols * rows);
  /** Where in the row at hand the area at hand is behind a wall. */
  const behind = new Uint8Array(cols);
  /** Whether one area is inside another, which stays true for as long as neither is replaced. */
  const within = new WeakMap();
  /** The colours that were chosen for cliffs. The first place means none was. */
  const tints = [null];
  /** The places paint has used. They stay, since undo can bring any of them back. */
  const painted = new Set();

  /** The place of a colour in the list, which is made if there is room. */
  function tintOf(colour) {
    if (!isTint(colour)) return 0;
    const wanted = colour.toLowerCase();
    if (tints.includes(wanted)) return tints.indexOf(wanted);
    // Dragging through the picker leaves many behind that nothing has any more.
    const used = new Set(items.map((item) => item.tint?.toLowerCase()));
    const old = tints.findIndex((tint, i) => i > 0 && !painted.has(i) && !used.has(tint));
    if (old > 0) tints[old] = wanted;
    else if (tints.length <= TINTS_MAX) tints.push(wanted);
    else {
      const parts = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
      const gap = (tint) => Math.hypot(...parts(tint).map((value, c) => value - parts(wanted)[c]));
      return tints.reduce((best, tint, i) => (i > 0 && (!best || gap(tint) < gap(tints[best])) ? i : best), 0);
    }
    return tints.indexOf(wanted);
  }
  const codeOf = (sides, tint) => kindOf(sides) + 4 * tintOf(tint);
  function codeOfPaint(sides, tint) {
    const code = codeOf(sides, tint);
    painted.add(tintIn(code));
    return code;
  }

  /** The rows and columns a circle of map pixels reaches. */
  const boxAround = (x0, y0, x1, y1, r) => ({
    left: clamp(Math.floor((Math.min(x0, x1) - r) * sx), 0, cols - 1),
    top: clamp(Math.floor((Math.min(y0, y1) - r) * sy), 0, rows - 1),
    right: clamp(Math.ceil((Math.max(x0, x1) + r) * sx), 0, cols - 1),
    bottom: clamp(Math.ceil((Math.max(y0, y1) + r) * sy), 0, rows - 1),
  });
  const everything = () => ({ left: 0, top: 0, right: cols - 1, bottom: rows - 1 });
  const grow = (a, b) => (a ? { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) } : { ...b });

  function each(box, visit) {
    for (let row = box.top; row <= box.bottom; row += 1) {
      for (let col = box.left; col <= box.right; col += 1) visit(row * cols + col, col / sx, row / sy);
    }
    stroke.box = grow(stroke.box, box);
    return box;
  }

  /** How strongly a brush covers a point: `d` is 1 at its rim, `fade` the part that slopes. */
  function cover(d, radius, fade) {
    // Never sharper than two points of the grid, or a round brush leaves a staircase.
    return smooth(clamp((1 - d) / Math.max(fade, 2 / (radius * sx)), 0, 1));
  }

  /** Moves a brush along a line, and tells `visit` each point it covers more strongly than before. */
  function sweep(from, to, { size, fade, square = false }, visit) {
    const radius = size / 2;
    const reach = square ? radius * 1.01 : radius;
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / Math.max(radius / 6, field.cell / 2)));
    let touched = null;
    for (let step = 1; step <= steps; step += 1) {
      const x = from.x + ((to.x - from.x) * step) / steps;
      const y = from.y + ((to.y - from.y) * step) / steps;
      const box = each(boxAround(x, y, x, y, reach), (i, px, py) => {
        const d = square ? Math.max(Math.abs(px - x), Math.abs(py - y)) : Math.hypot(px - x, py - y);
        const strength = cover(d / radius, radius, fade);
        if (strength <= stroke.mask[i]) return;
        stroke.mask[i] = strength;
        visit(i, strength);
      });
      touched = grow(touched, box);
    }
    return touched;
  }

  const field = {
    cols,
    rows,
    heights,
    kinds,
    roofs,
    tints,
    map: { width: map.width, height: map.height },
    /** Map pixels from one point to the next. */
    cell: map.width / (cols - 1),

    /** The height at a map pixel, between the points. */
    at(x, y, from = heights) {
      const gx = clamp(x * sx, 0, cols - 1);
      const gy = clamp(y * sy, 0, rows - 1);
      const [ix, iy] = [Math.min(cols - 2, Math.floor(gx)), Math.min(rows - 2, Math.floor(gy))];
      const [fx, fy] = [gx - ix, gy - iy];
      const i = iy * cols + ix;
      return (from[i] * (1 - fx) + from[i + 1] * fx) * (1 - fy) + (from[i + cols] * (1 - fx) + from[i + cols + 1] * fx) * fy;
    },

    tallest: () => heights.reduce((max, value) => Math.max(max, value), 0),

    // --- strokes -------------------------------------------------------------

    /** @param {string} [sides] What the ground this stroke makes is made of, and `tint` its colour. */
    begin(sides = 'rock', tint = null) {
      const top = items.at(-1);
      const paint = top?.kind === 'paint' ? top : blankPaint();
      const layer = layerOf(paint);
      stroke = { ...strokeOver([layer]), ...layer, made: codeOfPaint(sides, tint) + 1 };
      if (paint !== top) items = [...items, paint];
      return stroke.before;
    },
    /** A stroke that takes painting off, from every layer of it that can be seen. */
    beginErase() {
      stroke = strokeOver(items.filter((item) => item.kind === 'paint').map(layerOf));
      return stroke.before;
    },
    get stroking() {
      return stroke !== null;
    },

    /** Paints `height` along a line. Returns what changed, as a box of the grid. */
    brush: (from, to, { height, ...options }) => sweep(from, to, options, (i, strength) => put(i, height, strength)),

    /** Takes painting off along a line, so what is under it shows again. */
    erase: (from, to, options) => compose(sweep(from, to, options, wipe)),

    /** Takes off all the painting that is over an area. Null when there is none. */
    clearPaint(id) {
      const area = field.area(id);
      if (!area) return null;
      const inside = coverage(area.rings, field, 0, area.box);
      field.beginErase();
      let n = 0;
      each(area.box, (i) => {
        if (inside[n] > 0) wipe(i, 1, area);
        n += 1;
      });
      compose(area.box);
      return field.end() ? area.box : null;
    },

    /** Changes what cliffs are made of along a line, and no heights. */
    dress(from, to, { size }) {
      const radius = size / 2;
      const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / Math.max(radius / 4, field.cell)));
      let touched = null;
      for (let step = 1; step <= steps; step += 1) {
        const x = from.x + ((to.x - from.x) * step) / steps;
        const y = from.y + ((to.y - from.y) * step) / steps;
        touched = grow(touched, each(boxAround(x, y, x, y, radius), (i, px, py) => {
          if (Math.hypot(px - x, py - y) <= radius) make(i);
        }));
      }
      return touched;
    },

    /** Evens out what is under the brush. It adds up, so rub until it is right. */
    smooth(from, to, { size, fade }) {
      const radius = size / 2;
      const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / Math.max(radius / 2, field.cell)));
      const gap = Math.max(1, Math.round(radius * sx * 0.12));
      let touched = null;
      for (let step = 1; step <= steps; step += 1) {
        const x = from.x + ((to.x - from.x) * step) / steps;
        const y = from.y + ((to.y - from.y) * step) / steps;
        const old = heights.slice();
        const box = each(boxAround(x, y, x, y, radius), (i, px, py) => {
          const strength = cover(Math.hypot(px - x, py - y) / radius, radius, Math.max(fade, 0.3)) * 0.6;
          if (strength <= 0) return;
          const [col, row] = [i % cols, Math.floor(i / cols)];
          let sum = 0;
          for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) sum += old[clamp(row + dy * gap, 0, rows - 1) * cols + clamp(col + dx * gap, 0, cols - 1)];
          const { paint } = stroke;
          heights[i] += (sum / 9 - heights[i]) * strength;
          paint.cover[i] += (1 - paint.cover[i]) * strength;
          paint.value[i] += (sum / 9 - paint.value[i]) * strength;
          if (paint.cover[i] >= 0.5) roofs[i] = 0;
        });
        touched = grow(touched, box);
      }
      return touched;
    },

    /** A ramp from the height at one point to the height at another. Call again as it is dragged. */
    slope(from, to, { size, fade }) {
      if (stroke.box) rewind();
      const [dx, dy] = [to.x - from.x, to.y - from.y];
      const length = Math.hypot(dx, dy);
      if (length < field.cell) return everything();
      const [low, high] = [field.at(from.x, from.y, stroke.before), field.at(to.x, to.y, stroke.before)];
      const radius = size / 2;
      each(boxAround(from.x, from.y, to.x, to.y, radius), (i, px, py) => {
        const t = ((px - from.x) * dx + (py - from.y) * dy) / (length * length);
        if (t < 0 || t > 1) return;
        put(i, low + (high - low) * t, cover(Math.abs((px - from.x) * dy - (py - from.y) * dx) / length / radius, radius, fade));
      });
      return everything();
    },

    /** Ends the stroke. Only the part it touched is kept for undo. */
    end() {
      const { box, layers } = stroke;
      const started = stroke;
      stroke = null;
      const patches = (box ? layers : [])
        .map((layer) => ({ box, paint: layer.paint, before: PARTS.map((part) => cut(layer[part], box)), after: PARTS.map((part) => cut(layer.paint[part], box)) }))
        .filter((patch) => patch.before.some((part, n) => part.some((value, i) => value !== patch.after[n][i])));
      if (!patches.length) {
        items = started.items;
        return false;
      }
      remember({ before: started.items, after: items, box, patches });
      return true;
    },

    cancel() {
      if (stroke) {
        rewind();
        items = stroke.items;
      }
      stroke = null;
      return everything();
    },

    // --- areas ---------------------------------------------------------------

    /** Every area, bottom first: `{id, name, rings, height, slope, sides, tint}`, what shapes.js calls its form,
     *  and once stepped in the `outer` edge it had and how many pixels `inward` it went. */
    get areas() {
      return items.filter((item) => item.kind === 'area');
    },
    area: (id) => items.find((item) => item.id === id && item.kind === 'area') ?? null,

    /**
     * Puts an outline on top, or straight over the one with the id `over`. `slope` is how
     * many map pixels in from its edge it reaches full height. Unless its `form` is flat
     * `height` is where it starts, and `rise` how far it goes up from there.
     */
    addArea({ name = '', rings, height, slope, sides = 'rock', tint = null, over = null, outer = null, inward = 0, links = {}, merge = null, ...form }) {
      const area = shaped({ kind: 'area', id: newId('area'), name, rings, height, slope, sides, tint, outer, inward, links, ...PLAIN, ...form });
      const at = items.findIndex((item) => over !== null && item.id === over);
      return { id: area.id, box: replace(at < 0 ? [...items, area] : items.toSpliced(at + 1, 0, area), area.box, merge) };
    },
    /** @param {*} [merge] Edits in a row with the same one are a single undo step. */
    editArea: (id, patch, merge = null) => (field.area(id) ? field.editAreas(new Map([[id, patch]]), merge) : null),
    get variables() {
      return variables;
    },
    get guides() {
      return guides;
    },
    setGuides: (next) => replace(items, { left: 0, top: 0, right: 0, bottom: 0 }, null, variables, next),
    /**
     * Changes the variables and the areas that use them, as one step.
     * @param {Map<string, Object>} patches What changes about an area, by its id.
     */
    setVariables(next, patches = new Map(), merge = null) {
      let box = null;
      const list = items.map((item) => {
        if (!patches.has(item.id)) return item;
        const changed = patched(item, patches.get(item.id));
        box = grow(grow(box, item.box), changed.box);
        return changed;
      });
      for (const [id, next] of takenAlong(list, patches, merge)) {
        const n = list.findIndex((item) => item.id === id);
        box = grow(grow(box, list[n].box), next.box);
        list[n] = next;
      }
      return replace(list, box ?? { left: 0, top: 0, right: 0, bottom: 0 }, merge, next);
    },
    /** Several at once, as one step. @param {Map<string, Object>} patches What changes, by id. */
    editAreas: (patches, merge = null) => field.setVariables(variables, patches, merge),
    removeAreas(ids) {
      const old = items.filter((item) => item.kind === 'area' && ids.includes(item.id));
      return old.length ? replace(items.filter((item) => !old.includes(item)), old.reduce((box, item) => grow(box, item.box), null)) : null;
    },
    /**
     * An outline inside another stands on it, whichever was drawn first. Call it after one
     * was drawn, moved or reshaped. What would now be buried is lifted by the ground it got;
     * what stands out by itself keeps its height, and a pit stays a pit.
     * @returns {?Object} What changed, or null.
     */
    settle(id, merge = null) {
      const area = field.area(id);
      if (!area) return null;
      const at = (list, item) => list.indexOf(item);
      let next = items;
      const inIt = field.areas.filter((one) => one !== area && isInside(one, area));
      const under = field.areas.findLast((one) => at(items, one) > at(items, area) && isInside(area, one));
      const lift = (moved, onto) => {
        const rest = next.filter((item) => !moved.includes(item));
        next = rest.toSpliced(rest.indexOf(onto) + 1, 0, ...moved);
      };
      let moved = [];
      if (under) lift((moved = [area, ...inIt].filter((one) => at(items, one) < at(items, under)).sort((a, b) => at(items, a) - at(items, b))), under);
      const buried = inIt.filter((one) => at(next, one) < at(next, area));
      if (buried.length) lift(buried, area);
      moved = next.filter((item) => moved.includes(item) || buried.includes(item));
      if (!moved.length) return null;
      let box = null;
      for (const one of moved) {
        const own = one.height - groundOf(one, items);
        const ground = groundOf(one, next);
        box = grow(box, one.box);
        if ((own > 0.05 || one.form !== 'flat') && one.height < ground + 0.05) {
          next = next.map((item) => (item === one ? patched(one, lifted(one, ground + Math.max(0, own))) : item));
        }
      }
      return replace(next, box, merge);
    },
    /** These areas, and those that go along when they are moved. */
    withInside: (ids) => [...new Set(ids.flatMap((id) => [id, ...insideOf(field.area(id), items).map((one) => one.id)]))],
    /** The area with walls that one belongs to, and how high the floor is that it stands on. Null when there is none. */
    hallOf: (id) => remembered('hall', id, (area) => {
      const hall = hallOf(area, items);
      return hall && { id: hall.id, floor: floorUnder(area, hall, items) };
    }),
    /** Whether an area is over walls of another one, so that it matters whether it cuts through them. */
    crossesWalls: (id) => remembered('crosses', id, (area) => {
      if (isWalled(area)) return false;
      const width = area.box.right - area.box.left + 1;
      return items.slice(0, items.indexOf(area)).some((one) => one.wall && meet(one.box, area.box) && area.mask.some((cover, i) => cover > 0 && at(one, one.wall.cover, area.box.left + (i % width), area.box.top + Math.floor(i / width)) >= 0.5));
    }),
    /** How far an area stands out of what is under it. */
    ownHeight(id) {
      const area = field.area(id);
      return tenth(Math.max(0, area.height - groundOf(area, items)));
    },
    /** Puts an area on top of everything at a height, and what stands on it goes along. */
    stand(id, { height, dx = 0, dy = 0, links }) {
      const area = field.area(id);
      const moved = items.filter((one) => one === area || (one.kind === 'area' && items.indexOf(one) > items.indexOf(area) && isInside(one, area)));
      let box = null;
      const placed = moved.map((one) => {
        let next = patched(one, { ...lifted(one, one.height + height - area.height), ...(one === area && links && { links }) });
        if (dx || dy) next = patched(next, movedBy(next, { dx, dy }));
        box = grow(grow(box, one.box), next.box);
        return next;
      });
      return replace([...items.filter((item) => !moved.includes(item)), ...placed], box);
    },
    /** Over everything else, the painting on it included. */
    raiseArea(id) {
      const old = field.area(id);
      return old && old !== items.at(-1) ? replace([...items.filter((item) => item !== old), old], old.box) : null;
    },

    /** The height there is most of inside an outline: what a roof put there would stand on. */
    levelIn(rings, heights = field.heights) {
      const { box, mask } = shaped({ rings, slope: 0, ...PLAIN });
      const count = new Uint32Array(MAX_HEIGHT * 10 + 1);
      const width = box.right - box.left + 1;
      mask.forEach((cover, i) => cover === 1 && (count[Math.round(heights[(box.top + Math.floor(i / width)) * cols + box.left + (i % width)] * 10)] += 1));
      return count.indexOf(Math.max(...count)) / 10;
    },

    /** What a ramp would join: the ground it is on, and the ground just past either end of it. */
    ends(rings, turn, heights = field.heights) {
      const { middle, way, half } = arrowOf({ rings, form: 'ramp', turn });
      const past = (by) => field.at(middle.x + way.x * by, middle.y + way.y * by, heights);
      const far = half + field.cell * 3;
      return { on: field.levelIn(rings, heights), low: past(-far), high: past(far) };
    },

    /** How high the surface of an area is at a place on its outline. */
    surface(area, p) {
      if (isWalled(area)) return topOf(area, p);
      if (area.form === 'flat' || area.form === 'hip') return area.height;
      return area.height + area.rise * slopeOf(area.form === 'stairs' ? { ...area, form: 'ramp' } : area, field.cell)(p);
    },

    /** The heights as they would be without one area, to look for ledges that are not its own. */
    without: (...ids) => heightsOf(items.filter((item) => !ids.includes(item.id))),

    /**
     * The nearest place, painted ones too, where the ground drops off a ledge.
     * @param {?number} height Only ledges whose top is this high, or null for any.
     */
    ledge(p, reach, height, from = heights) {
      if (!(reach > 0)) return null;
      const box = boxAround(p.x, p.y, p.x, p.y, reach);
      let best = null;
      for (let row = box.top; row <= box.bottom; row += 1) {
        for (let col = box.left; col <= box.right; col += 1) {
          const i = row * cols + col;
          for (const [dx, dy] of [[1, 0], [0, 1]]) {
            if (col + dx >= cols || row + dy >= rows) continue;
            const drop = from[i] - from[i + dx + dy * cols];
            if (Math.abs(drop) < LEDGE) continue;
            const [x, y] = [(col + dx / 2) / sx, (row + dy / 2) / sy];
            const off = Math.hypot(x - p.x, y - p.y);
            if (off > (best?.off ?? reach)) continue;
            // Two points further up is past the soft rim every edge has.
            const up = drop > 0 ? -2 : 3;
            const top = from[clamp(row + dy * up, 0, rows - 1) * cols + clamp(col + dx * up, 0, cols - 1)];
            if (height === null || Math.abs(top - height) < 0.06) best = { x, y, off };
          }
        }
      }
      return best;
    },

    /** The heights there are level places at, lowest first: what a ledge can be the top of. */
    levels() {
      const count = new Uint32Array(MAX_HEIGHT * 10 + 1);
      for (let i = 1; i < heights.length; i += 1) if (heights[i] === heights[i - 1]) count[Math.round(heights[i] * 10)] += 1;
      return [...count.entries()].filter(([tenths, n]) => tenths > 0 && n > heights.length / 2000).map(([tenths]) => tenths / 10);
    },

    /** Everything back to 0, as one step. */
    clear: () => replace([], everything()),

    get isEmpty() {
      return items.length === 0;
    },
    get canUndo() {
      return done.length > 0;
    },
    get canRedo() {
      return undone.length > 0;
    },
    undo: () => step(done, undone, 'before'),
    redo: () => step(undone, done, 'after'),

    /** What to save: areas as they are, paint cut down to the part that has any. */
    save: () =>
      items.map((item) => {
        if (item.kind === 'area') return { kind: 'area', name: item.name, rings: item.rings, height: item.height, slope: item.slope, sides: item.sides, tint: item.tint, outer: item.outer, inward: item.inward, links: item.links, ...formOf(item) };
        let box = null;
        for (let i = 0; i < item.cover.length; i += 1) {
          if (item.cover[i] === 0 && item.sides[i] === 0) continue;
          const [x, y] = [i % cols, Math.floor(i / cols)];
          box = grow(box, { left: x, right: x, top: y, bottom: y });
        }
        return box && { kind: 'paint', box, cover: cut(item.cover, box), value: cut(item.value, box), sides: cut(item.sides, box), tints: tints.slice() };
      }).filter(Boolean),
  };

  items = saved.map((item) => {
    if (item.kind === 'area') return shaped({ name: '', sides: 'rock', tint: null, outer: null, inward: 0, links: {}, ...PLAIN, ...item, id: newId('area') });
    const paint = blankPaint();
    paste(item.cover, paint.cover, item.box);
    paste(item.value, paint.value, item.box);
    // Before cliffs could be anything else, paint was rock.
    const places = (item.tints ?? []).map(() => null);
    const mine = (made) => {
      if (!made) return 0;
      const [kind, old] = [kindIn(made - 1), tintIn(made - 1)];
      if (old) places[old] ??= tintIn(codeOfPaint('rock', item.tints?.[old]));
      return kind + 4 * (old ? places[old] : 0) + 1;
    };
    paste(item.sides?.map(mine) ?? Uint8Array.from(item.cover, (cover) => (cover >= 0.5 ? 1 : 0)), paint.sides, item.box);
    return paint;
  });
  compose(everything());

  function blankPaint() {
    return { kind: 'paint', cover: new Float32Array(cols * rows), value: new Float32Array(cols * rows), sides: new Uint8Array(cols * rows) };
  }

  /** A layer of paint and how it was before the stroke. */
  const layerOf = (paint) => ({ paint, cover: paint.cover.slice(), value: paint.value.slice(), sides: paint.sides.slice() });
  function strokeOver(layers) {
    return { before: heights.slice(), kinds: kinds.slice(), roofs: roofs.slice(), mask: new Float32Array(heights.length), box: null, items, layers };
  }

  /**
   * Takes paint off one point, down to the first area that hides what is under it, or to
   * `floor`. Paint nobody can see is left, or it would be gone without a sign.
   */
  function wipe(i, strength, floor = null) {
    const [col, row] = [i % cols, Math.floor(i / cols)];
    let n = stroke.layers.length;
    for (let at = items.length - 1; at >= 0; at -= 1) {
      const item = items[at];
      if (item === floor) return;
      if (item.kind === 'area') {
        const { left, top, right, bottom } = item.box;
        if (col >= left && col <= right && row >= top && row <= bottom && item.mask[(row - top) * (right - left + 1) + col - left] === 1 && !isBehind(item, col, row)) return;
        continue;
      }
      const layer = stroke.layers[(n -= 1)];
      item.cover[i] = layer.cover[i] * (1 - strength);
      item.value[i] = layer.value[i] * (1 - strength);
      item.sides[i] = strength >= 0.5 ? 0 : layer.sides[i];
    }
  }

  /** One point of a stroke: from what was there before it, never from what it has done so far. */
  function put(i, height, strength) {
    heights[i] = stroke.before[i] + (height - stroke.before[i]) * strength;
    if (strength >= 0.5) make(i);
    stroke.paint.cover[i] = stroke.cover[i] + (1 - stroke.cover[i]) * strength;
    stroke.paint.value[i] = stroke.value[i] + (height - stroke.value[i]) * strength;
    if (stroke.paint.cover[i] >= 0.5) roofs[i] = 0;
  }

  function make(i) {
    stroke.paint.sides[i] = stroke.made;
    kinds[i] = stroke.made - 1;
  }

  function rewind() {
    heights.set(stroke.before);
    for (const layer of stroke.layers) for (const part of PARTS) layer.paint[part].set(layer[part]);
    kinds.set(stroke.kinds);
    roofs.set(stroke.roofs);
  }

  /** An area with its mask, which only covers the part of the grid it is on. */
  function shaped(area) {
    const all = area.rings.flat();
    const [xs, ys] = [all.map((p) => p.x), all.map((p) => p.y)];
    const plan = isWalled(area) ? planOf(area, field.cell) : null;
    const box = boxAround(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), field.cell * (FOOT + 1) + (plan ? reachOut(area, plan) : 0));
    const crown = area.crown && crownOf(area, field, box);
    if (plan) {
      const whole = coverage(area.rings, field, 0, box);
      const { cover, wall, floor, rooms } = heightsOfWalls(area, plan, field, box, whole);
      return { ...area, box, whole, wall, floor, lift: null, merlon: crown && crown.map((strength, i) => (wall.cover[i] >= 0.5 ? strength : 0)), mask: cover, plan: { ...plan, rooms } };
    }
    area = { ...area, plan: null, wall: null, floor: null, whole: null };
    if (area.form === 'flat') return { ...area, box, lift: null, merlon: crown, mask: coverage(area.rings, field, area.slope, box) };
    const mask = coverage(area.rings, field, 0, box);
    const width = box.right - box.left + 1;
    const place = (i) => ({ x: (box.left + (i % width)) / sx, y: (box.top + Math.floor(i / width)) / sy });
    return { ...area, box, mask, merlon: crown, lift: liftOf(area, mask, field.cell, place, () => distanceIn(mask, width, box.bottom - box.top + 1)) };
  }

  function heightsOf(list) {
    const out = new Float32Array(heights.length);
    compose(everything(), out, list);
    return out;
  }
  /** The height of what an area stands on in a stack. */
  const groundOf = (area, list) => field.levelIn(area.rings, heightsOf(list.slice(0, list.indexOf(area))));
  const tenth = (height) => Math.round(clamp(height, 0, MAX_HEIGHT) * 10) / 10;

  /** Moved up or down as a whole. Linked to a variable, it stays linked, that much further off. */
  function lifted(area, to) {
    const height = tenth(to);
    const link = area.links.height;
    return { height, ...(area.walls && { ...raised(area, height - area.height, true), outer: area.outer, inward: area.inward }), links: link ? { ...area.links, height: { ...link, offset: Number((link.offset + height - area.height).toFixed(2)) } } : area.links };
  }

  /** The answer about an area until anything changes: the panel asks at every move of the mouse. */
  let answers = null;
  function remembered(what, id, find) {
    if (answers?.items !== items) answers = { items };
    const area = field.area(id);
    return area ? (answers[`${what}/${id}`] ??= { is: find(area) }).is : null;
  }

  // Functions and not constants: a map that is opened is worked out before this is reached.
  function meet(a, b) {
    return !(a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top);
  }
  /** What one of an area's own grids has at a point of the whole one. */
  function at({ box }, part, col, row) {
    return col < box.left || col > box.right || row < box.top || row > box.bottom ? 0 : part[(row - box.top) * (box.right - box.left + 1) + col - box.left];
  }

  /** The areas in a stack that are over another one and inside it. */
  const insideOf = (area, list) => (area && isWalled(area) ? list.slice(list.indexOf(area) + 1).filter((one) => one.kind === 'area' && isInside(one, area)) : []);
  /** The area with walls that one belongs to: the last one under it that it is inside of. */
  function hallOf(area, list) {
    for (let n = list.indexOf(area) - 1; n >= 0; n -= 1) if (list[n].wall && isInside(area, list[n])) return list[n];
    return null;
  }
  /** Whether at a point an area is lower than a wall that stands through it. */
  const isBehind = (area, col, row) => !area.wall && !area.cut && items.slice(0, items.indexOf(area)).some((one) => {
    const cover = one.wall ? at(one, one.wall.cover, col, row) : 0;
    return cover >= 0.5 && at(one, one.wall.value, col, row) / cover > area.height + (area.lift ? at(area, area.lift, col, row) : 0);
  });

  /** The floor of a hall that most of an area stands on. Null is a room that is open to the ground. */
  function ownFloorUnder(area, hall) {
    const { list, label } = hall.plan.rooms();
    const width = area.box.right - area.box.left + 1;
    const count = new Map();
    area.mask.forEach((cover, i) => {
      const room = cover > 0 && at(hall, label, area.box.left + (i % width), area.box.top + Math.floor(i / width));
      if (!room) return;
      const { floor, open } = list[room - 1];
      const level = open ? null : floor ?? hall.height;
      count.set(level, (count.get(level) ?? 0) + 1);
    });
    return [...count].reduce((most, one) => (one[1] > most[1] ? one : most), [null, 0])[0];
  }
  const floorUnder = (area, hall, list) => ownFloorUnder(area, hall) ?? field.levelIn(area.rings, heightsOf(list.slice(0, list.indexOf(hall))));

  /** How far an area with walls was moved as a whole, or null when its shape changed as well. */
  function shiftOf(old, next) {
    const places = ({ rings, walls }) => [...rings.flat(), ...walls.inner.map((wall) => wall.at)];
    const [from, to] = [places(old), places(next)];
    if (from.length !== to.length) return null;
    const [dx, dy] = [to[0].x - from[0].x, to[0].y - from[0].y];
    return from.every((p, i) => Math.abs(to[i].x - p.x - dx) < 0.01 && Math.abs(to[i].y - p.y - dy) < 0.01) ? { dx, dy } : null;
  }

  /**
   * What stands in an area with walls goes along when that is moved, and up and down with the
   * floor under it. Always from how it all was before the step at hand, so that a slider pulled
   * down to 0 and up again does not press the steps of a stair flat.
   * @returns {Map<string, Object>} The areas that go along, as they are now.
   */
  function takenAlong(list, patches, merge) {
    const last = done.at(-1);
    const from = merge !== null && last?.merge === merge && undone.length === 0 ? last.before : items;
    const along = new Map();
    for (const hall of list) {
      const old = hall.wall && patches.has(hall.id) && from.find((item) => item.id === hall.id);
      const by = old && isWalled(old) ? shiftOf(old, hall) : null;
      if (!by) continue;
      for (const one of insideOf(old, from)) {
        const now = list.find((item) => item.id === one.id);
        const own = patches.get(one.id);
        // One that is changed itself in this very step knows best where it goes.
        if (!now || along.has(one.id) || (own && (own.rings || (own.height ?? one.height) !== one.height))) continue;
        const start = own ? now : one;
        let next = by.dx || by.dy ? patched(start, movedBy(start, by)) : start;
        const [was, is] = [ownFloorUnder(one, old), ownFloorUnder(next, hall)];
        const up = was === is ? 0 : (is ?? floorUnder(next, hall, list)) - (was ?? floorUnder(one, old, from));
        if (up) next = patched(next, lifted(next, next.height + up));
        if (next !== now) along.set(one.id, next);
      }
    }
    return along;
  }
  function movedBy({ rings, outer, inward, walls }, { dx, dy }) {
    const move = (ring) => ring?.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) ?? null;
    return { rings: rings.map(move), outer: move(outer), inward, walls: movedWalls(walls, dx, dy) };
  }

  /** Whether an area is inside a larger one. Sharing an edge is still inside. */
  function isInside(small, large) {
    if (!within.has(small)) within.set(small, new WeakMap());
    const known = within.get(small);
    if (!known.has(large)) known.set(large, measureInside(small, large));
    return known.get(large);
  }
  function measureInside(small, large) {
    const [a, b] = [small.box, large.box];
    if (!meet(a, b)) return false;
    const count = (mask) => mask.reduce((sum, cover) => sum + (cover > 0), 0);
    // With walls it is what they are round, not only where they stand.
    const [mine, its] = [small.whole ?? small.mask, large.whole ?? large.mask];
    const width = a.right - a.left + 1;
    let shared = 0;
    mine.forEach((cover, i) => {
      if (cover === 0) return;
      const [col, row] = [a.left + (i % width), a.top + Math.floor(i / width)];
      if (col < b.left || col > b.right || row < b.top || row > b.bottom) return;
      shared += its[(row - b.top) * (b.right - b.left + 1) + col - b.left] > 0;
    });
    const own = count(mine);
    return own > 0 && shared >= own * 0.95 && own < count(its) * 0.95;
  }

  /** Works the heights out again, for one part of the grid. */
  function compose(box, heights = field.heights, list = items) {
    const real = heights === field.heights;
    const width = box.right - box.left + 1;
    for (let row = box.top; row <= box.bottom; row += 1) {
      for (const part of [heights, standing, tops]) part.fill(0, row * cols + box.left, row * cols + box.left + width);
      if (!real) continue;
      kinds.fill(0, row * cols + box.left, row * cols + box.left + width);
      roofs.fill(0, row * cols + box.left, row * cols + box.left + width);
    }
    for (const item of list) {
      const hall = item.kind === 'area' && !item.wall && !item.cut ? hallOf(item, list) : null;
      const part = item.kind === 'paint' ? box : { left: Math.max(box.left, item.box.left), right: Math.min(box.right, item.box.right), top: Math.max(box.top, item.box.top), bottom: Math.min(box.bottom, item.box.bottom) };
      for (let row = part.top; row <= part.bottom; row += 1) {
        const from = row * cols;
        if (item.kind === 'paint') {
          for (let i = from + part.left; i <= from + part.right; i += 1) {
            heights[i] = heights[i] * (1 - item.cover[i]) + item.value[i];
            tops[i] = tops[i] * (1 - item.cover[i]) + item.value[i] * standing[i];
            if (real && item.sides[i]) kinds[i] = item.sides[i] - 1;
            if (real && item.cover[i] >= 0.5) roofs[i] = 0;
          }
        } else {
          const shift = (row - item.box.top) * (item.box.right - item.box.left + 1) - item.box.left - from;
          for (let i = from + part.left; i <= from + part.right; i += 1) {
            behind[i - from] = 0;
            const cover = item.mask[i + shift] * (hall ? at(hall, hall.whole, i - from, row) : 1);
            if (cover === 0) continue;
            const merlon = item.merlon ? item.merlon[i + shift] : 0;
            const above = merlon && merlon * item.crown.height;
            if (item.wall) {
              const floor = item.floor?.cover[i + shift] ?? 0;
              if (floor > 0) behind[i - from] = lay(heights, i, floor, item.floor.value[i + shift] / floor, false);
              const wall = item.wall.cover[i + shift];
              const shows = wall > 0 && build(i, wall, Math.min(MAX_HEIGHT, item.wall.value[i + shift] / wall + above));
              if (wall >= 0.5) behind[i - from] = !shows;
            } else behind[i - from] = lay(heights, i, cover, Math.min(MAX_HEIGHT, item.height + (item.lift ? item.lift[i + shift] : 0) + above), item.cut);
            if (behind[i - from]) continue;
            if (real && cover >= 0.5) roofs[i] = merlon > 0 ? MERLON + Math.round(merlon * item.crown.height * 10) : item.lift && cover === 1 ? 1 : 0;
          }
          if (real) markKinds(item, from, part, shift);
        }
      }
    }
    if (!list.some((item) => item.wall)) return box;
    for (let row = box.top; row <= box.bottom; row += 1) {
      for (let i = row * cols + box.left; i <= row * cols + box.right; i += 1) heights[i] = heights[i] * (1 - standing[i]) + tops[i];
    }
    return box;
  }

  /** Puts ground at one point. @returns {boolean} Whether a wall stands there that is higher, and hides it. */
  function lay(ground, i, cover, height, cut) {
    ground[i] += (height - ground[i]) * cover;
    if (standing[i] === 0) return false;
    if (!cut && height < tops[i] / standing[i]) return standing[i] >= 0.5;
    tops[i] += (height * standing[i] - tops[i]) * cover;
    // Nothing is left of a wall that is covered all the way, for what comes over it.
    if (cover === 1) standing[i] = tops[i] = 0;
    return false;
  }
  /** Puts a wall at one point, through any that is there: the higher one shows. @returns {boolean} Whether that is this one. */
  function build(i, cover, height) {
    const higher = standing[i] === 0 || height >= tops[i] / standing[i];
    tops[i] = higher ? height * cover + tops[i] * (1 - cover) : tops[i] + height * cover * (1 - standing[i]);
    standing[i] += cover * (1 - standing[i]);
    return higher;
  }

  /**
   * One row of what an area's sides are made of. A cliff takes after the ground it falls
   * from, so an area marks its own points. In a pit that ground is its neighbour's, so one
   * made of anything but plain rock marks a few points outside it as well.
   */
  function markKinds(item, from, { left, right }, shift) {
    const kind = codeOf(item.sides, item.tint);
    const across = item.box.right - item.box.left + 1;
    for (let i = from + left; i <= from + right; i += 1) {
      const at = i + shift;
      if (behind[i - from]) continue;
      if (item.mask[at] > 0) kinds[i] = kind;
      else if (kind && standing[i] < 0.5 && heights[i] > topOf(item) + LEDGE) {
        for (let step = 1; step <= FOOT; step += 1) {
          if ([1, across, across + 1, across - 1].some((by) => item.mask[at + by * step] > 0 || item.mask[at - by * step] > 0)) {
            kinds[i] = kind;
            break;
          }
        }
      }
    }
  }

  function patched(old, patch) {
    // Reshaped by hand, what it was stepped in from no longer says anything about it.
    if (patch.rings && !('outer' in patch)) patch = { ...patch, outer: null, inward: 0 };
    const next = { ...old, ...patch };
    return ['rings', 'slope', ...FORM_KEYS, ...(isWalled(next) ? ['height'] : [])].some((key) => key in patch) ? shaped(next) : next;
  }

  function replace(next, box, merge = null, named = variables, lines = guides) {
    // What is inside walls stops at their edge, so it can show more or less of itself with them.
    if (box && [...items, ...next].some((item) => item.wall)) for (const item of new Set([...items, ...next])) if (item.kind === 'area' && !item.wall && meet(item.box, box)) box = grow(box, item.box);
    const last = done.at(-1);
    if (merge !== null && last?.merge === merge && undone.length === 0) {
      last.after = next;
      last.named.after = named;
      last.guides.after = lines;
      last.box = grow(last.box, box);
    } else remember({ before: items, after: next, box, merge, named: { before: variables, after: named }, guides: { before: guides, after: lines } });
    items = next;
    variables = named;
    guides = lines;
    return compose(box);
  }

  function remember(entry) {
    done.push(entry);
    if (done.length > UNDO_STEPS) done.shift();
    undone.length = 0;
  }

  function cut(from, { left, top, right, bottom }) {
    const width = right - left + 1;
    const out = new from.constructor(width * (bottom - top + 1));
    for (let row = top; row <= bottom; row += 1) out.set(from.subarray(row * cols + left, row * cols + right + 1), (row - top) * width);
    return out;
  }

  function paste(part, onto, { left, top, right, bottom }) {
    const width = right - left + 1;
    for (let row = top; row <= bottom; row += 1) onto.set(part.subarray((row - top) * width, (row - top + 1) * width), row * cols + left);
  }

  function step(from, to, which) {
    const entry = from.pop();
    if (!entry) return null;
    items = entry[which];
    if (entry.named) variables = entry.named[which];
    if (entry.guides) guides = entry.guides[which];
    for (const patch of entry.patches ?? []) PARTS.forEach((part, n) => paste(patch[which][n], patch.paint[part], patch.box));
    to.push(entry);
    return compose(entry.box);
  }

  // Walls from before, from the bottom up, since each can stand on the one before it.
  for (let n = 0; n < items.length; n += 1) if (items[n].kind === 'area' && isOld(items[n])) items = items.with(n, shaped({ ...items[n], ...renewed(items[n], groundOf(items[n], items)) }));
  compose(everything());
  return field;
}

/** 0 to 1 for every point of `box`: inside the rings, rising from the edge over `slope` map pixels. */
function coverage(rings, { cols, rows, map, cell }, slope, box) {
  const [width, height] = [box.right - box.left + 1, box.bottom - box.top + 1];
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // A point of the grid sits in the middle of its pixel.
  ctx.setTransform((cols - 1) / map.width, 0, 0, (rows - 1) / map.height, 0.5 - box.left, 0.5 - box.top);
  ctx.beginPath();
  for (const ring of rings) {
    ring.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
  ctx.fill('evenodd');
  const pixels = new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer);
  const mask = new Float32Array(width * height);
  for (let i = 0; i < mask.length; i += 1) mask[i] = (pixels[i] >>> 24) / 255;
  if (!(slope > cell)) return mask;
  const inside = distanceIn(mask, width, height);
  for (let i = 0; i < mask.length; i += 1) {
    const t = (inside[i] * cell) / slope;
    if (t < 1) mask[i] = Math.min(mask[i], smooth(t));
  }
  return mask;
}

/** Where an area has its battlements, 0 to 1. */
function crownOf({ rings, crown }, { cols, rows, map, cell }, box) {
  const [width, height] = [box.right - box.left + 1, box.bottom - box.top + 1];
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  ctx.setTransform((cols - 1) / map.width, 0, 0, (rows - 1) / map.height, 0.5 - box.left, 0.5 - box.top);
  // The line is on the edge, so half of it is outside, where the area's own mask cuts it off.
  ctx.lineWidth = Math.max(crown.thick, cell * 3) * 2;
  ctx.lineJoin = 'round';
  for (const ring of rings) {
    for (const line of merlons(ring, Math.max(crown.gap, cell * 3))) {
      ctx.beginPath();
      line.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    }
  }
  const pixels = new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer);
  return Float32Array.from(pixels, (pixel) => (pixel >>> 24) / 255);
}

/** How far in each point is, in points. The map's own edge does not count: a hill can run off it. */
function distanceIn(mask, cols, rows) {
  // With a border of "far away" round it, so no point has to ask whether it has a neighbour.
  // Written out plainly because it runs on every step of a drag.
  const wide = cols + 2;
  const far = new Float32Array(wide * (rows + 2)).fill(1e6);
  for (let row = 0; row < rows; row += 1) for (let col = 0; col < cols; col += 1) if (mask[row * cols + col] < 0.5) far[(row + 1) * wide + col + 1] = 0;
  const pass = (i, by) => {
    const near = Math.min(far[i - by], far[i - by * wide]) + 1;
    const across = Math.min(far[i - by * (wide + 1)], far[i - by * (wide - 1)]) + Math.SQRT2;
    const best = near < across ? near : across;
    if (best < far[i]) far[i] = best;
  };
  for (let row = 1; row <= rows; row += 1) for (let col = 1; col <= cols; col += 1) pass(row * wide + col, 1);
  for (let row = rows; row >= 1; row -= 1) for (let col = cols; col >= 1; col -= 1) pass(row * wide + col, -1);
  const inside = new Float32Array(mask.length);
  for (let row = 0; row < rows; row += 1) inside.set(far.subarray((row + 1) * wide + 1, (row + 1) * wide + 1 + cols), row * cols);
  return inside;
}

/**
 * The Diorama's layers as items of a field. Each is an area, so it can still be edited
 * here; only a ramp has no area to be, and arrives as paint.
 */
export function itemsFromLayers(shapes, map) {
  const field = createField(map);
  const layers = shapes.filter((shape) => shape.points.length >= 3);
  const at = elevations(layers);
  const items = [];
  // Lowest top first, so the tallest layer over a spot is the one that shows.
  for (const shape of [...layers].sort((a, b) => at.get(a.id).top - at.get(b.id).top)) {
    const { base, top } = at.get(shape.id);
    const surface = normaliseSurface(shape.surface);
    const rings = [shape.points, ...(shape.holes ?? [])].map((ring) => ring.map(({ x, y }) => ({ x, y })));
    const height = clamp(top, 0, MAX_HEIGHT);
    if (surface.top !== 'ramp') {
      items.push({ kind: 'area', name: shape.name ?? '', rings, height, slope: surface.top === 'hill' ? surface.width : 0, sides: surface.side });
      continue;
    }
    const box = { left: 0, top: 0, right: field.cols - 1, bottom: field.rows - 1 };
    const cover = coverage(rings, field, 0, box);
    const angle = (surface.angle * Math.PI) / 180;
    const along = shape.points.map((p) => p.x * Math.cos(angle) + p.y * Math.sin(angle));
    const [first, last] = [Math.min(...along), Math.max(...along)];
    const value = cover.map((strength, i) => {
      const [x, y] = [(i % field.cols) * field.cell, Math.floor(i / field.cols) * field.cell];
      return strength * clamp(base + (top - base) * clamp((x * Math.cos(angle) + y * Math.sin(angle) - first) / (last - first), 0, 1), 0, MAX_HEIGHT);
    });
    items.push({ kind: 'paint', box, cover, value, sides: Uint8Array.from(cover, (strength) => (strength >= 0.5 ? kindOf(surface.side) + 1 : 0)) });
  }
  return items;
}

/** The same stack for a picture of another size. */
export function stretchItems(items, from, to) {
  const [a, b] = [fieldSize(from.width, from.height), fieldSize(to.width, to.height)];
  const [kx, ky] = [to.width / from.width, to.height / from.height];
  return items.map((item) => {
    if (item.kind === 'area') return { ...item, slope: item.slope * kx, walls: stretchedWalls(item.walls, kx, ky), rings: item.rings.map((ring) => ring.map((p) => ({ ...p, x: p.x * kx, y: p.y * ky }))) };
    const { left, top, right, bottom } = item.box;
    const box = { left: 0, top: 0, right: b.cols - 1, bottom: b.rows - 1 };
    const spread = (part) => part.constructor.from({ length: b.cols * b.rows }, (_, i) => {
      const [col, row] = [Math.round(((i % b.cols) / (b.cols - 1)) * (a.cols - 1)), Math.round((Math.floor(i / b.cols) / (b.rows - 1)) * (a.rows - 1))];
      return col < left || col > right || row < top || row > bottom ? 0 : part[(row - top) * (right - left + 1) + col - left];
    });
    return { kind: 'paint', box, cover: spread(item.cover), value: spread(item.value), ...(item.sides && { sides: spread(item.sides) }) };
  });
}
