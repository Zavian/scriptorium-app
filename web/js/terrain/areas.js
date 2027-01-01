/**
 * areas.js -- picking up a filled outline and changing it: which one is selected, what of
 * it is under the pointer, dragging, and drawing it (CLAUDE.md decision 62).
 *
 * Works in screen pixels for "is the pointer on it" and map pixels for everything else.
 * An outline is drawn, and dragged, on the level it was filled at, because that is where
 * it is seen when the view is tilted; one with a slope is drawn on the ground instead,
 * since at its edge it has no height yet.
 *
 * What of the selected outline is worked on is its PART: its points, its lines, the guides
 * beside it, or with the Walls tool its walls or rooms (wall-edit.js). With its points and
 * lines the walls are there to take hold of as well. `picks` are the points or lines chosen.
 */

import { linePath } from '../ui/drawn.js';
import { MAX_HEIGHT } from './field.js';
import { insertPoint, isWalled, joined, largestOf, loosened, movedWalls, portalsKept, removePoints, topOf } from './rooms.js';
import { arrowOf, climbs, hasArrow } from './shapes.js';
import { cornerAt, cornersNear, endsOf, guideAt, guideBetween, keyAt, placeOf, pullStraight, straightened } from './straight.js';
import { createWallEditor } from './wall-edit.js';

const GRAB = 9;
const EDGE = 6;
/** How near the line of an outline that is not selected yet a click still takes it. */
const LINE = 8;
/** The round buttons at both sides of the height: the height of another outline, and a face to stand on. */
const ROUND = 14;
const ICONS = { match: linePath('magnet'), stand: linePath('stand') };
/** How much of its outline the arrow covers. */
const ARROW = 0.65;
/** An arrow this close to the way a side runs, or straight across it, goes that way. */
const SQUARE = Math.PI / 22;
/** The tool's own colour with its dark line round it, as everywhere else. */
const ACCENT = '#b9e05a';
const EDGE_LINE = '#0c2a1b';
/** Laid over what a click would select, and over the face it would stand on. */
const NEAR = 'rgba(255, 255, 255, 0.14)';
const FACE = 'rgba(185, 224, 90, 0.34)';
/** How long the arrow that sets the height is, in pixels of the screen. */
const LIFT = 62;
/** Seen steeper than this from above, up is hardly a direction any more. */
const LIFT_TILT = 78;

/** A guide, in a colour nothing else on the map has. */
const GUIDE = '#5cc8ff';
/** How near a guide or a side a click still takes it, and how much of the usual reach a straight line pulls from. */
const PULL = 0.7;

export function createAreas({ getField, view, isTracing = () => false, getPart = () => 'points', isFree = () => false, drawsPortals = () => false }) {
  let selected = null;
  /** What is selected along with it. */
  let more = [];
  let hot = null;
  /** The outline a click would select. */
  let near = null;
  /** While an outline waits for a click on what it should `stand` on or `match`: the ground without it, and what is under the pointer. */
  let placing = null;
  /** Where the round buttons by the height were drawn. */
  let rounds = [];
  let drag = null;
  /** The points or lines that are chosen, as "ring.point", and the guide that is. */
  let picks = new Set();
  let guide = null;

  const current = () => getField()?.area(selected) ?? null;
  const walls = createWallEditor({ getField, view, getArea: () => (more.length ? null : current()), isFree, isTracing, drawsPortals });
  /** What of the outline is worked on: 'solid' is one that has no walls or rooms yet. */
  const part = () => (getPart() === 'walls' && !isWalled(current()) ? 'solid' : getPart());
  /** Whether Select can take hold of the walls of the outline. */
  const hasWalls = () => !more.length && ['points', 'lines'].includes(part()) && isWalled(current());
  const onWalls = () => !more.length && part() === 'walls';
  const letGo = () => {
    picks = new Set();
    guide = null;
    walls.clear();
  };
  const levelOf = (area, p) => (area.slope > getField().cell && !isWalled(area) ? getField().at(p.x, p.y) : getField().surface(area, p));
  /** The level to look for the pointer at, when it is not on one of its points. */
  const middleOf = (area) => topOf(area) + (climbs(area.form) ? area.rise / 2 : 0);
  /** Both ends of the arrow that says which way is up. */
  const arrow = (area) => {
    const { middle, way, half } = arrowOf(area);
    return [-ARROW, ARROW].map((by) => ({ x: middle.x + way.x * half * by, y: middle.y + way.y * half * by }));
  };
  const chosen = () => [selected, ...more].filter((id) => getField()?.area(id));
  /** The ground the pointer sees. On the side of a cliff that is the top of the cliff. */
  function seen(sx, sy, heights = getField().heights) {
    const at = view.pick(sx, sy, heights);
    if (!at) return null;
    const { turn, tilt } = view.camera;
    const by = Math.cos((tilt * Math.PI) / 180) > 0.02 && view.raised ? getField().cell * 3 : 0;
    const behind = { ...at, x: at.x - Math.sin((turn * Math.PI) / 180) * by, y: at.y - Math.cos((turn * Math.PI) / 180) * by };
    return getField().at(behind.x, behind.y, heights) > getField().at(at.x, at.y, heights) + 0.25 ? behind : at;
  }
  /** How far the pointer is from the line of an area, in pixels of the screen. */
  function offLine(area, sx, sy) {
    let least = Infinity;
    for (const ring of area.rings) {
      let a = onScreen(area, ring.at(-1));
      for (const p of ring) {
        const b = onScreen(area, p);
        if (a && b) least = Math.min(least, offSegment(a, b, sx, sy));
        a = b;
      }
    }
    return least;
  }
  /** What a click takes: the nearest line, since every line can be seen, or else the ground it is on. */
  function under(sx, sy, not = []) {
    let best = null;
    for (const area of getField().areas) {
      if (not.includes(area.id)) continue;
      const off = offLine(area, sx, sy);
      if (off <= Math.min(LINE, (best?.off ?? LINE) + 0.5)) best = { id: area.id, off };
    }
    if (best) return best.id;
    const at = seen(sx, sy, placing?.heights);
    return at && (getField().areas.findLast((area) => !not.includes(area.id) && contains(area, at))?.id ?? null);
  }
  /** Chooses the dividing wall that is clicked, once its outline is selected. A side is for the outline itself. */
  function pickWall(sx, sy) {
    if (!hasWalls() || walls.find(sx, sy)?.inner === false) return false;
    walls.chooseAt(sx, sy);
    return walls.chosen.length > 0 || walls.portal !== null;
  }
  /** The face under the pointer that the waiting outline would stand on. */
  function faceAt(sx, sy) {
    if (placing.kind === 'match') {
      const area = getField().area(under(sx, sy, placing.ids));
      if (!area) return null;
      // Inside walls it is the floor that is pointed at. How high those walls are says nothing about it.
      const at = isWalled(area) && seen(sx, sy, placing.heights);
      const room = at && area.plan.rooms().at(at);
      if (room) return { x: at.x, y: at.y, area, room, height: room.open ? Math.round(getField().at(at.x, at.y, placing.heights) * 10) / 10 : room.floor ?? area.height };
      return { ...arrowOf(area).middle, area, height: topOf(area) };
    }
    const at = seen(sx, sy, placing.heights);
    if (!at?.inside) return null;
    const area = getField().areas.findLast((one) => !placing.ids.includes(one.id) && contains(one, at)) ?? null;
    const here = getField().at(at.x, at.y, placing.heights);
    // Battlements and the soft rim of a wall are not what it is asked to stand on.
    const flat = area?.form === 'flat' && Math.abs(here - topOf(area)) <= (area.crown?.height ?? 0) + 0.3;
    return { x: at.x, y: at.y, area, height: Math.round((flat ? topOf(area) : here) * 10) / 10 };
  }
  const onScreen = (area, p) => view.project(p.x, p.y, levelOf(area, p));
  /** Where the height is shown. Between walls that is the largest room: in the middle there is often a wall to take hold of. */
  const middles = new WeakMap();
  function heightPlace(area) {
    if (!isWalled(area)) return arrowOf(area).middle;
    if (!middles.has(area.plan)) {
      // Its height is the floor, so a room that has just that is the better place.
      const { list } = area.plan.rooms();
      middles.set(area.plan, (largestOf(list.filter((room) => room.floor === null)) ?? largestOf(list))?.middle ?? arrowOf(area).middle);
    }
    return middles.get(area.plan);
  }
  /** Where the arrow that sets the height stands, and how many pixels one unit is there. */
  function lift(area) {
    if (!view.raised || view.camera.tilt > LIFT_TILT) return null;
    const middle = heightPlace(area);
    const top = getField().at(middle.x, middle.y);
    const [foot, higher] = [view.project(middle.x, middle.y, top), view.project(middle.x, middle.y, top + 1)];
    if (!foot || !higher) return null;
    return { foot, tip: { x: foot.x, y: foot.y - LIFT }, unit: Math.max(4, foot.y - higher.y) };
  }

  /** The handle, point or line of the selected area under the pointer. */
  function find(sx, sy) {
    const area = current();
    walls.unhover();
    if (!area) return null;
    const places = area.rings.map((ring) => ring.map((p) => onScreen(area, p)));
    const round = rounds.find(({ at }) => Math.hypot(at.x - sx, at.y - sy) <= ROUND + 1);
    if (round) return { kind: round.kind };
    if (onWalls()) return walls.hover(sx, sy);
    if (part() === 'solid') return null;
    const up = part() !== 'guide' && lift(area);
    if (up && Math.abs(sx - up.tip.x) <= GRAB + 2 && sy >= up.tip.y - GRAB && sy <= up.foot.y - 16) return { kind: 'lift' };
    // Several move and rise together; their points are for one at a time.
    if (more.length) return null;
    if (part() === 'guide') return guideUnder(area, sx, sy);
    if (hasArrow(area.form) && !isWalled(area)) {
      const tip = onScreen(area, arrow(area)[1]);
      if (tip && Math.hypot(tip.x - sx, tip.y - sy) <= GRAB + 3) return { kind: 'turn' };
    }
    let best = null;
    const nearer = (hit) => {
      if (hit.off <= (best?.off ?? Infinity)) best = hit;
    };
    if (part() === 'points') places.forEach((ring, r) => ring.forEach((at, i) => at && Math.hypot(at.x - sx, at.y - sy) <= GRAB && nearer({ kind: 'point', r, i, off: Math.hypot(at.x - sx, at.y - sy) })));
    if (best) return best;
    const wall = hasWalls() ? walls.find(sx, sy) : null;
    // On the line of a side it is that line, and anywhere else on the wall it is the wall.
    if (wall && wall.inner !== false) return wall;
    places.forEach((ring, r) =>
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        if (!a || !b) return;
        const off = offSegment(a, b, sx, sy);
        if (off <= EDGE) nearer({ kind: part() === 'lines' ? 'side' : 'edge', r, i, off });
      }),
    );
    if (best) walls.unhover();
    return best ?? wall;
  }

  function guideUnder(area, sx, sy) {
    const at = view.pickAt(sx, sy, area.height);
    const hit = at && guideAt(getField().guides, at, GRAB * view.scale());
    return hit && { kind: 'guide', i: hit.i };
  }

  /** The chosen points, or the ones at both ends of the chosen lines. */
  const moving = (rings) => (part() === 'lines' ? endsOf(rings, picks) : new Set(picks));
  /** Some of the points of some rings, moved. */
  const shifted = (rings, set, dx, dy) => rings.map((ring, r) => ring.map((p, i) => (set.has(keyAt(r, i)) ? { ...p, x: p.x + dx, y: p.y + dy } : p)));

  /**
   * Where the points in hand go: onto a ledge if there is one near, or in line with the rest
   * of the outline, or for a single point onto a drawn line.
   */
  function settled(dx, dy, { snap, reach, only, api }) {
    drag.snap = null;
    drag.marks = [];
    if (reach === 0) return [dx, dy];
    let pull = null;
    for (const key of drag.set) {
      const [r, i] = placeOf(key);
      const p = { x: drag.rings[r][i].x + dx, y: drag.rings[r][i].y + dy };
      const hit = wallEnd(p, Math.min(reach * 0.6, pull?.off ?? Infinity)) ?? api.ledge(p, pull?.off ?? reach, only);
      if (hit && hit.off < (pull?.off ?? Infinity)) pull = { x: hit.x - p.x, y: hit.y - p.y, off: hit.off, at: hit, p };
    }
    const straight = (x, y) => pullStraight(drag.rings, drag.set, x, y, { guides: getField().guides, reach: reach * PULL });
    if (pull) {
      const [x, y] = [dx + pull.x, dy + pull.y];
      drag.snap = { x: pull.at.x, y: pull.at.y };
      // Along the ledge there may be a place that is straight as well.
      const both = straight(x, y);
      const there = { x: pull.at.x + both.dx - x, y: pull.at.y + both.dy - y };
      const still = both.marks.length && api.ledge(there, 1, only);
      if (!still) return [x, y];
      drag.snap = there;
      drag.marks = both.marks;
      return [both.dx, both.dy];
    }
    const line = straight(dx, dy);
    drag.marks = line.marks;
    if (line.marks.length || drag.set.size > 1) return [line.dx, line.dy];
    const [r, i] = placeOf([...drag.set][0]);
    const old = drag.rings[r][i];
    const place = snap({ x: old.x + dx, y: old.y + dy });
    if (place.snapped) drag.snap = { x: place.x, y: place.y };
    return [place.x - old.x, place.y - old.y];
  }

  /** The end of a dividing wall of this outline that does not come along with the drag. */
  function wallEnd(p, reach) {
    const area = drag.area;
    if (!isWalled(area)) return null;
    drag.stays ??= area.plan.laid.flatMap(({ a, b, onA, onB }) => [[a, onA], [b, onB]]).filter(([, hit]) => {
      const { r, i, wall } = hit?.on ?? {};
      return hit && !wall && !drag.set.has(keyAt(r, i)) && !drag.set.has(keyAt(r, (i + 1) % drag.rings[r].length));
    }).map(([at]) => at);
    let best = null;
    for (const at of drag.stays) {
      const off = Math.hypot(at.x - p.x, at.y - p.y);
      if (off <= (best?.off ?? reach)) best = { x: at.x, y: at.y, off };
    }
    return best;
  }

  function outlineEdge(p, reach, height) {
    let [side, corner] = [null, null];
    for (const area of getField().areas) {
      if (area.id === selected || (height !== null && Math.abs(topOf(area) - height) > 0.05)) continue;
      for (const ring of area.rings) {
        let a = ring.at(-1);
        for (const b of ring) {
          const [dx, dy] = [b.x - a.x, b.y - a.y];
          const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          const on = { x: a.x + dx * t, y: a.y + dy * t };
          const off = Math.hypot(on.x - p.x, on.y - p.y);
          if (off <= (side?.off ?? reach)) side = { ...on, off };
          const far = Math.hypot(b.x - p.x, b.y - p.y);
          if (far <= (corner?.off ?? reach * 0.6)) corner = { x: b.x, y: b.y, off: far };
          a = b;
        }
      }
    }
    return corner ?? side;
  }

  return {
    pickWall,
    get selected() {
      return current();
    },
    get dragging() {
      return drag !== null;
    },
    get hot() {
      return hot;
    },
    /** The ids of all that is selected, the one the card is about first. */
    get ids() {
      return chosen();
    },
    get near() {
      return near;
    },
    get placing() {
      return placing;
    },
    select(id, others = []) {
      selected = id;
      more = others.filter((one) => one !== id);
      hot = near = placing = null;
      rounds = [];
      letGo();
    },
    /** Adds one to what is selected, or takes it out. */
    toggle(id) {
      const ids = chosen();
      const next = ids.includes(id) ? ids.filter((one) => one !== id) : [id, ...ids];
      this.select(next[0] ?? null, next.slice(1));
    },
    /** What is wholly inside a box of the screen. */
    inBox(a, b) {
      const [left, right] = [Math.min(a.sx, b.sx), Math.max(a.sx, b.sx)];
      const [top, bottom] = [Math.min(a.sy, b.sy), Math.max(a.sy, b.sy)];
      return getField().areas.filter((area) => area.rings[0].every((p) => {
        const at = onScreen(area, p);
        return at && at.x >= left && at.x <= right && at.y >= top && at.y <= bottom;
      })).map((area) => area.id);
    },
    /** The area a click takes, or null. */
    under,
    walls,
    get part() {
      return part();
    },
    /** How many points or lines are chosen, and whether a guide is. */
    get picked() {
      return { count: picks.size, guide: guide !== null, pieces: walls.chosen.length };
    },
    /** Lets go of the chosen points, lines, guide or pieces of wall. False when there were none. */
    letGo() {
      const had = picks.size > 0 || guide !== null || walls.chosen.length > 0 || Boolean(walls.room) || walls.portal !== null;
      letGo();
      return had;
    },
    /** The pointer left the map. */
    leave: () => walls.leave(),
    get snappedTo() {
      return Boolean(drag?.marks?.length || drag?.snap || walls.snapped);
    },
    /**
     * The points or lines of the selected outline in a box of the screen, chosen. False when
     * the box is about whole outlines: it has none of them in it, or another outline as well.
     */
    pickIn(a, b, add) {
      const area = current();
      if (!area || more.length || !['points', 'lines'].includes(part())) return false;
      const [left, right] = [Math.min(a.sx, b.sx), Math.max(a.sx, b.sx)];
      const [top, bottom] = [Math.min(a.sy, b.sy), Math.max(a.sy, b.sy)];
      const inside = area.rings.map((ring) => ring.map((p) => {
        const at = onScreen(area, p);
        return Boolean(at && at.x >= left && at.x <= right && at.y >= top && at.y <= bottom);
      }));
      const whole = this.inBox(a, b);
      if (!inside.flat().some(Boolean) || (whole.includes(area.id) && whole.length > 1)) return false;
      if (!add) letGo();
      inside.forEach((ring, r) => ring.forEach((on, i) => on && (part() === 'points' || ring[(i + 1) % ring.length]) && picks.add(keyAt(r, i))));
      return true;
    },
    /** Moves what is chosen, or all of the selected outlines, by so many map pixels. */
    nudge(dx, dy, merge) {
      const area = current();
      if (!area || drag || onWalls() || ['guide', 'solid'].includes(part())) return null;
      if (hasWalls() && (walls.chosen.length || walls.portal)) return walls.nudge(dx, dy, merge);
      if (picks.size && !more.length) return getField().editArea(area.id, { rings: shifted(area.rings, moving(area.rings), dx, dy) }, merge);
      return getField().editAreas(new Map(chosen().map((id) => [id, movedArea(getField().area(id), dx, dy)])), merge);
    },
    /** Every side that is nearly level or upright, made exactly that. Only the chosen ones when some are. */
    straighten() {
      const area = current();
      const rings = straightened(area.rings, part() === 'lines' && picks.size ? picks : null);
      const same = rings.every((ring, r) => ring.every((p, i) => Math.hypot(p.x - area.rings[r][i].x, p.y - area.rings[r][i].y) < 0.01));
      return same ? null : getField().editArea(area.id, { rings });
    },
    hover(sx, sy, inside) {
      if (drag) return hot;
      hot = find(sx, sy);
      near = null;
      if (hot || !inside || (part() === 'guide' && current())) return hot;
      const id = under(sx, sy);
      if (chosen().includes(id)) hot = { kind: onWalls() || part() === 'solid' ? 'still' : 'inside' };
      else near = id;
      return hot;
    },

    /** Waits for a face to `stand` the selected area on, or an outline to `match` the height of. Null stops it. */
    place(kind) {
      placing = kind ? { kind, ids: chosen(), heights: getField().without(...chosen()), face: null } : null;
      hot = near = null;
    },
    face(sx, sy) {
      placing.face = faceAt(sx, sy);
      return placing.face;
    },
    /** Whether an area has a place of the map inside it. */
    holds: contains,

    /** Takes hold of all that is selected, by the one under the pointer. */
    grab(sx, sy, id) {
      const by = getField().area(id);
      const area = current();
      const level = middleOf(by);
      const from = view.pickAt(sx, sy, level);
      if (!from) return false;
      drag = { id: area.id, outer: area.outer, rings: area.rings, level, from, whole: true, all: chosen().map((one) => getField().area(one)) };
      hot = { kind: 'inside' };
      return true;
    },

    /**
     * Starts drawing the arrow of the selected area: from the pointer, or round `from`.
     * Drawn from the pointer it also joins the ground it is on to the ledge it ends at.
     */
    aim(sx, sy, from = null) {
      const area = current();
      const level = middleOf(area);
      const start = from ?? view.pickAt(sx, sy, level);
      if (!start) return false;
      drag = { id: area.id, aim: true, level, from: start, join: from === null && climbs(area.form) };
      hot = { kind: 'turn' };
      return true;
    },

    /** Starts a drag of what is under the pointer; false when there is nothing of it there. */
    press(sx, sy, add = false) {
      const area = current();
      if (!area) return false;
      if (onWalls()) return walls.press(sx, sy) ?? false;
      const hit = find(sx, sy);
      if (part() === 'guide' && !more.length && !(hit && hit.kind !== 'guide')) {
        guide = hit ? hit.i : null;
        if (hit) return 'done';
        const from = view.pickAt(sx, sy, area.height);
        if (!from) return false;
        drag = { id: area.id, guide: true, from, level: area.height };
        return 'drag';
      }
      if (!hit || hit.kind in ICONS) return false;
      if (hit.kind === 'wall' || hit.kind === 'end' || hit.kind === 'portal') {
        picks = new Set();
        return walls.take(sx, sy, add);
      }
      if (add) {
        if (hit.kind !== 'point' && hit.kind !== 'side') return false;
        const key = keyAt(hit.r, hit.i);
        if (!picks.delete(key)) picks.add(key);
        return 'done';
      }
      if (hit.kind === 'lift') {
        drag = { id: area.id, lift: true, from: sy, height: area.height, unit: lift(area).unit, all: chosen().map((one) => getField().area(one)) };
        hot = hit;
        return 'drag';
      }
      if (hit.kind === 'turn') return this.aim(sx, sy, arrowOf(area).middle) && 'drag';
      walls.clear();
      const { r, i } = hit;
      const level = levelOf(area, area.rings[r][i]);
      const from = view.pickAt(sx, sy, level);
      let { rings } = area;
      let at = i;
      if (hit.kind === 'edge') {
        // Pressing on a line adds a point there and takes hold of it.
        at = i + 1;
        rings = rings.map((ring, n) => (n === r ? insertPoint(ring, i, from) : ring));
        picks = new Set();
      }
      if (!picks.has(keyAt(r, at))) picks = new Set([keyAt(r, at)]);
      drag = { id: area.id, outer: area.outer, rings, set: moving(rings), level, from, added: hit.kind === 'edge', line: hit.kind !== 'point' && { sx, sy } };
      hot = hit.kind === 'side' ? hit : { kind: 'point', r, i: at };
      return 'drag';
    },
    /**
     * The nearest place on the edge of another outline or a painted ledge, so two cliffs can
     * share a line. A corner is taken before the side it is on, or two outlines would never
     * quite meet. The outline's own line is exact and the painted one only as fine as the
     * grid, so an outline wins when they are the same ledge.
     * @param {?number} height Only ledges this high, or null for any.
     */
    ledge(p, reach, height = null) {
      const field = getField();
      const guided = guideAt(field.guides, p, reach);
      if (guided) return guided;
      const drawn = outlineEdge(p, reach, height);
      const painted = field.ledge(p, Math.min(reach, drawn?.off ?? reach), height, drag?.others);
      // The cliff an outline makes is found in the grid as well, a point or two beside its line.
      return painted && !(drawn && outlineEdge(painted, field.cell * 2.5, null)) ? painted : drawn;
    },

    /**
     * @param {Function} snap Pulls a map point to a ledge or a drawn line.
     * @param {number} reach How far a whole outline is pulled to a ledge; 0 for not at all.
     */
    move(sx, sy, snap, reach, only = null, axis = false) {
      if (walls.dragging) return walls.move(sx, sy, { reach: reach * PULL, slack: 10 * view.scale(), guides: getField().guides });
      if (drag.lift) {
        const height = Math.round((drag.height + (drag.from - sy) / drag.unit) * 10) / 10;
        const by = Math.min(MAX_HEIGHT, Math.max(0, height)) - drag.height;
        return getField().editAreas(new Map(drag.all.map((one) => [one.id, { height: Math.round(Math.min(MAX_HEIGHT, Math.max(0, one.height + by)) * 10) / 10 }])), drag);
      }
      if (drag.guide) {
        drag.to = view.pickAt(sx, sy, drag.level) ?? drag.to;
        drag.free = reach === 0;
        return null;
      }
      drag.others ??= getField().without(...(drag.all ? getField().withInside(drag.all.map((one) => one.id)) : [drag.id]));
      const to = view.pickAt(sx, sy, drag.level);
      if (!to) return null;
      let [dx, dy] = [to.x - drag.from.x, to.y - drag.from.y];
      if (drag.aim) {
        if (Math.hypot(dx, dy) < 12 * view.scale()) return null;
        const { rings } = current();
        const turn = reach > 0 ? squared(Math.atan2(dy, dx), rings[0]) : Math.atan2(dy, dx);
        if (!drag.join) return getField().editArea(drag.id, { turn }, drag);
        const { on, high } = getField().ends(rings, turn, drag.others);
        return getField().editArea(drag.id, { turn, height: on, ...(high > on + 0.1 && { rise: high - on }) }, drag);
      }
      if (!drag.whole) {
        // Straight along one axis, whichever it was moved along most.
        const only1 = axis && (Math.abs(dx) > Math.abs(dy) ? 'x' : 'y');
        if (only1) [dx, dy] = only1 === 'x' ? [dx, 0] : [0, dy];
        if (!drag.area) {
          drag.area = { ...current(), rings: drag.rings };
          // Walls that end as good as on a corner in hand are held by it from here on.
          if (isWalled(drag.area) && !drag.added) {
            const { rings, walls: held } = joined(drag.area, drag.area.walls.thick / 2, drag.set);
            [drag.rings, drag.walls] = [rings, held];
          }
        }
        [dx, dy] = settled(dx, dy, { snap, reach, only, api: this });
        if (only1) [dx, dy] = only1 === 'x' ? [dx, 0] : [0, dy];
        return edit(shifted(drag.rings, drag.set, dx, dy));
      }
      // At least a corner stays on the map, or there would be no way to get it back.
      const { width, height } = getField().map;
      const outer = drag.rings[0];
      dx = Math.min(width - Math.min(...outer.map((p) => p.x)), Math.max(-Math.max(...outer.map((p) => p.x)), dx));
      dy = Math.min(height - Math.min(...outer.map((p) => p.y)), Math.max(-Math.max(...outer.map((p) => p.y)), dy));
      // The whole of it goes by whichever of its points is nearest to a ledge.
      let pull = null;
      if (reach > 0) {
        for (const p of outer) {
          const moved = { x: p.x + dx, y: p.y + dy };
          const hit = this.ledge(moved, pull?.off ?? reach, only);
          if (hit && hit.off < (pull?.off ?? Infinity)) pull = { x: hit.x - moved.x, y: hit.y - moved.y, off: hit.off, at: hit };
        }
      }
      if (pull) [dx, dy] = [dx + pull.x, dy + pull.y];
      drag.snap = pull && { x: pull.at.x, y: pull.at.y };
      drag.moved = true;
      return getField().editAreas(new Map(drag.all.map((one) => [one.id, movedArea(one, dx, dy)])), drag);

      function edit(rings) {
        drag.moved = true;
        if (isWalled(current())) {
          drag.held ??= drag.walls ?? current().walls;
          return getField().editArea(drag.id, portalsKept({ rings: drag.rings, walls: drag.held }, { rings, walls: drag.held }), drag);
        }
        return getField().editArea(drag.id, { rings, ...(drag.walls && { walls: drag.walls }) }, drag);
      }
    },
    /** @returns {{box: ?Object, settled: boolean}} What changed after the last move, and whether something was put on top of something else. */
    release() {
      if (walls.dragging) return { box: walls.release(), settled: false };
      const ended = drag;
      drag = null;
      // A click on the line of a wall is about that wall. Only pulling at it makes a point.
      if (ended.line && !ended.moved && hasWalls()) {
        if (ended.added) picks = new Set();
        walls.chooseAt(ended.line.sx, ended.line.sy);
        return { box: null, settled: false };
      }
      if (ended.guide) {
        if (!ended.to || Math.hypot(ended.to.x - ended.from.x, ended.to.y - ended.from.y) < GRAB * view.scale()) return { box: null, settled: false };
        guide = null;
        return { box: getField().setGuides([...getField().guides, guideBetween(ended.from, ended.to, ended.free)]), settled: false, guide: true };
      }
      if (ended.added && !ended.moved) return { box: getField().editArea(ended.id, { rings: ended.rings }), settled: false };
      let settled = false;
      const now = ended.moved && !ended.whole && current();
      if (now && isWalled(now)) {
        const whole = joined(now, 1);
        if (whole.walls !== now.walls) getField().editArea(now.id, { outer: now.outer, inward: now.inward, ...whole }, ended);
      }
      if (ended.moved) for (const { id } of ended.all ?? [ended]) if (getField().settle(id, ended)) settled = true;
      return { box: settled ? { top: 0, bottom: getField().rows - 1 } : null, settled };
    },
    /** @returns {boolean} Whether anything had changed. */
    stop() {
      const changed = walls.stop() || Boolean(drag?.moved);
      drag = null;
      return changed;
    },

    /**
     * Takes out the point under the pointer, or all that are chosen when that is one of them
     * or none. Null when there is none, or the outline would be left without an inside.
     */
    removePoints() {
      const area = current();
      if (!area || drag || part() !== 'points') return null;
      const under = hot?.kind === 'point' ? keyAt(hot.r, hot.i) : null;
      const gone = under && !picks.has(under) ? new Set([under]) : picks;
      if (!gone.size) return null;
      const rings = area.rings.map((ring, r) => {
        const mine = new Set(ring.map((_, i) => i).filter((i) => gone.has(keyAt(r, i))));
        return mine.size ? removePoints(ring, mine) : ring;
      });
      if (rings[0].length < 3) return null;
      hot = null;
      picks = new Set();
      // Walls that were held by a corner that goes stay where they are.
      const ids = new Set([...gone].map(placeOf).map(([r, i]) => area.rings[r][i].id).filter(Boolean));
      const kept = ids.size && isWalled(area) ? { walls: { ...area.walls, inner: area.plan.laid.map((line) => (line.wall.ends.some((end) => ids.has(end?.corner)) ? loosened(line, (end) => ids.has(end.corner)) : line.wall)) } } : {};
      // A hole down to its last points goes as a whole; the outline does not.
      return getField().editArea(area.id, { rings: rings.filter((ring) => ring.length > 2), ...kept });
    },
    removeGuide() {
      if (guide === null) return null;
      const box = getField().setGuides(getField().guides.toSpliced(guide, 1));
      guide = hot = null;
      return box;
    },

    /** The lines alone, for when they are not what is being worked on. */
    drawLines(ctx) {
      for (const area of getField().areas) line(ctx, area, 1.2, 'rgba(255, 255, 255, 0.85)', 2.6);
    },

    draw(ctx) {
      const main = current();
      const ids = chosen();
      // Tracing, the drawing under it is what has to be seen.
      const bare = isTracing();
      rounds = [];
      if (placing?.face?.area) line(ctx, placing.face.area, 3, ACCENT, 6, FACE);
      for (const area of getField().areas) {
        if (area.id === near) line(ctx, area, 3, '#ffffff', 6, NEAR);
        else if (!ids.includes(area.id)) line(ctx, area, 1.2, 'rgba(255, 255, 255, 0.75)', 3);
        else if (area !== main) line(ctx, area, 2, ACCENT, 4.5);
      }
      if (!main) return;
      drawGuides(ctx, main.height);
      if (!placing && onWalls()) return walls.draw.walls(ctx, true);
      if (hasWalls() && !placing) walls.draw.walls(ctx, part() === 'points');
      else line(ctx, main, bare ? 1.4 : 2, ACCENT, bare ? 3 : 4.5);
      if (placing) return drawFace(ctx);
      if (part() === 'solid') return undefined;
      if (more.length) return bare ? undefined : drawLift(ctx, main);
      for (const mark of drag?.marks ?? []) endless(ctx, mark, levelOfDrag(main), [['#ffffff', 1.6]], [6, 6]);
      if (hasArrow(main.form) && !isWalled(main)) drawArrow(ctx, main);
      if (part() === 'lines') drawSides(ctx, main);
      // Hundreds of points at full size would hide the outline they are on.
      const size = part() !== 'points' || main.rings.flat().length > 80 ? 2.5 : 4;
      main.rings.forEach((ring, r) =>
        ring.forEach((p, i) => {
          const at = onScreen(main, p);
          if (!at) return;
          const on = hot?.kind === 'point' && hot.r === r && hot.i === i;
          const chosen = part() === 'points' && picks.has(keyAt(r, i));
          const half = on || chosen ? 6 : size;
          ctx.fillStyle = on || chosen ? '#ffffff' : ACCENT;
          ctx.strokeStyle = 'rgba(10, 11, 15, 0.95)';
          ctx.lineWidth = 1.5;
          if (bare && !on && !chosen) {
            ctx.lineWidth = 3;
            ctx.strokeRect(at.x - half, at.y - half, half * 2, half * 2);
            ctx.strokeStyle = ACCENT;
            ctx.lineWidth = 1.4;
          } else ctx.fillRect(at.x - half, at.y - half, half * 2, half * 2);
          ctx.strokeRect(at.x - half, at.y - half, half * 2, half * 2);
        }),
      );
      if (walls.room) walls.draw.rooms(ctx, (...label) => drawLabel(...label));
      else if (!bare && part() !== 'guide') drawLift(ctx, main);
      if (drag?.set && drag.moved) drawCorners(ctx, main);
      const held = drag?.snap && onScreen(main, drag.snap);
      if (held) drawSnap(ctx, held);
    },
  };

  /** An outline and all that is in it, somewhere else. */
  function movedArea(area, dx, dy) {
    const move = (ring) => ring?.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy })) ?? null;
    return { rings: area.rings.map(move), outer: move(area.outer), inward: area.inward, walls: movedWalls(area.walls, dx, dy) };
  }

  function levelOfDrag(area) {
    return drag?.level ?? area.height;
  }

  /** A line right across the map. */
  function endless(ctx, { x, y, d }, level, strokes, dash = []) {
    const { width, height } = getField().map;
    // As far as it is over the map, in short pieces, since part of it can be behind the eye.
    let [from, to] = [-Infinity, Infinity];
    for (const [at, by, most] of [[x, d.x, width], [y, d.y, height]]) {
      if (Math.abs(by) < 1e-9) continue;
      const ends = [-at / by, (most - at) / by].sort((a, b) => a - b);
      [from, to] = [Math.max(from, ends[0]), Math.min(to, ends[1])];
    }
    if (!(to > from)) return;
    const places = Array.from({ length: 33 }, (_, i) => view.project(x + d.x * (from + ((to - from) * i) / 32), y + d.y * (from + ((to - from) * i) / 32), level));
    for (const [colour, wide] of strokes) {
      ctx.beginPath();
      places.forEach((at, i) => at && ctx[i && places[i - 1] ? 'lineTo' : 'moveTo'](at.x, at.y));
      ctx.setLineDash(dash);
      ctx.strokeStyle = colour;
      ctx.lineWidth = wide;
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  function drawGuides(ctx, level) {
    getField().guides.forEach((one, i) => {
      const on = part() === 'guide' && (guide === i || (hot?.kind === 'guide' && hot.i === i));
      endless(ctx, one, level, [['rgba(10, 26, 36, 0.6)', 4]]);
      endless(ctx, one, level, [[on ? '#ffffff' : GUIDE, on ? 3 : 2]], [10, 6]);
    });
    if (drag?.guide && drag.to) endless(ctx, guideBetween(drag.from, drag.to, drag.free), level, [[GUIDE, 2]], [10, 6]);
  }

  function drawSides(ctx, area) {
    ctx.lineCap = 'round';
    area.rings.forEach((ring, r) => ring.forEach((p, i) => {
      const chosen = picks.has(keyAt(r, i));
      if (!chosen && !(hot?.kind === 'side' && hot.r === r && hot.i === i)) return;
      const [a, b] = [onScreen(area, p), onScreen(area, ring[(i + 1) % ring.length])];
      if (!a || !b) return;
      for (const [colour, wide] of [[EDGE_LINE, 9], [chosen ? '#ffffff' : ACCENT, 5]]) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = colour;
        ctx.lineWidth = wide;
        ctx.stroke();
      }
    }));
    ctx.lineCap = 'butt';
  }

  /** How wide the corners are that change, green when exactly square or halfway. */
  function drawCorners(ctx, area) {
    if (drag.set.size > 2) return;
    ctx.font = "800 14px 'Bricolage Grotesque', 'Segoe UI', sans-serif";
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const key of cornersNear(area.rings, drag.set)) {
      const { p, degrees, exact, into } = cornerAt(area.rings, key);
      const by = 40 * view.scale();
      const at = onScreen(area, p) && view.project(p.x + into.x * by, p.y + into.y * by, levelOfDrag(area));
      if (!at) continue;
      const text = `${degrees}°`;
      const width = ctx.measureText(text).width + 18;
      ctx.beginPath();
      ctx.roundRect(at.x - width / 2, at.y - 12, width, 24, 12);
      ctx.fillStyle = exact ? ACCENT : EDGE_LINE;
      ctx.fill();
      ctx.fillStyle = exact ? '#12301f' : '#ffffff';
      ctx.fillText(text, at.x, at.y + 1);
    }
  }

  /** Its height on a label, and an arrow to pull it up or down by. */
  function drawLift(ctx, area) {
    const up = lift(area);
    const middle = heightPlace(area);
    const at = up?.tip ?? view.project(middle.x, middle.y);
    if (!at) return;
    if (up) {
      ctx.lineJoin = ctx.lineCap = 'round';
      for (const [style, width] of [[EDGE_LINE, 8], [hot?.kind === 'lift' ? '#ffffff' : ACCENT, 3.5]]) {
        ctx.beginPath();
        ctx.moveTo(up.foot.x, up.foot.y);
        ctx.lineTo(at.x, at.y);
        ctx.moveTo(at.x - 9, at.y + 10);
        ctx.lineTo(at.x, at.y);
        ctx.lineTo(at.x + 9, at.y + 10);
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
    }
    // Over the arrow; without one it stands beside the middle, where it hides least.
    const y = up ? at.y - 24 : at.y;
    const width = drawLabel(ctx, String(Number(area.height.toFixed(1))), at.x, y);
    drawRound(ctx, 'match', { x: at.x - width / 2 - 19, y });
    drawRound(ctx, 'stand', { x: at.x + width / 2 + 19, y });
  }

  /** @returns {number} How wide it came out. */
  function drawLabel(ctx, text, x, y, quiet = false) {
    ctx.font = "800 19px 'Bricolage Grotesque', 'Segoe UI', sans-serif";
    const width = ctx.measureText(text).width + 24;
    ctx.beginPath();
    ctx.roundRect(x - width / 2, y - 15, width, 30, 15);
    ctx.fillStyle = quiet ? EDGE_LINE : ACCENT;
    ctx.strokeStyle = quiet ? ACCENT : EDGE_LINE;
    ctx.lineWidth = quiet ? 2 : 3;
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = quiet ? '#ffffff' : '#12301f';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 1);
    return width;
  }

  function drawRound(ctx, kind, at) {
    rounds.push({ kind, at });
    const on = hot?.kind === kind;
    ctx.beginPath();
    ctx.arc(at.x, at.y, ROUND, 0, Math.PI * 2);
    ctx.fillStyle = on ? '#ffffff' : EDGE_LINE;
    ctx.strokeStyle = on ? EDGE_LINE : ACCENT;
    ctx.lineWidth = 2.5;
    ctx.fill();
    ctx.stroke();
    ctx.save();
    ctx.translate(at.x - 9, at.y - 9);
    ctx.scale(0.75, 0.75);
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.stroke(ICONS[kind]);
    ctx.restore();
  }

  /** What height a click would put it on. */
  function drawFace(ctx) {
    const { face } = placing;
    const at = face && view.project(face.x, face.y, face.height);
    if (!at) return;
    drawSnap(ctx, at);
    drawLabel(ctx, placing.kind === 'match' ? String(face.height) : `On ${face.height}`, at.x, at.y - 34);
  }

  function drawArrow(ctx, area) {
    const [from, to] = arrow(area).map((p) => onScreen(area, p));
    if (!from || !to) return;
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const head = (at, way) => [-0.45, 0.45].map((off) => ({ x: at.x - Math.cos(way + off) * 15, y: at.y - Math.sin(way + off) * 15 }));
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const [style, width] of [['rgba(10, 11, 15, 0.9)', 7], [hot?.kind === 'turn' ? '#ffffff' : ACCENT, 3]]) {
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      // A roof with two slopes goes down both ways.
      for (const [at, way] of area.form === 'gable' ? [[to, angle], [from, angle + Math.PI]] : [[to, angle]]) {
        const [a, b] = head(at, way);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(at.x, at.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  }

  function line(ctx, area, width, colour, halo, fill = null) {
    ctx.lineJoin = 'round';
    for (const [style, thick] of [['rgba(10, 11, 15, 0.85)', halo], [colour, width]]) {
      ctx.beginPath();
      for (const ring of area.rings) {
        ring.forEach((p, i) => {
          const at = onScreen(area, p);
          if (at) ctx[i ? 'lineTo' : 'moveTo'](at.x, at.y);
        });
        ctx.closePath();
      }
      for (const wall of isWalled(area) ? area.plan.laid : []) {
        const [a, b] = [wall.a, wall.b].map((p) => view.project(p.x, p.y, topOf(area, p)));
        if (!a || !b) continue;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      if (fill && thick === halo) {
        ctx.fillStyle = fill;
        ctx.fill('evenodd');
      }
      ctx.strokeStyle = style;
      ctx.lineWidth = thick;
      ctx.stroke();
    }
  }
}

function offSegment(a, b, x, y) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
}


/** An arrow pulled to run along a side of the outline, or straight across it. */
function squared(turn, ring) {
  let best = null;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const side = Math.atan2(b.y - a.y, b.x - a.x);
    const near = side + Math.round((turn - side) / (Math.PI / 2)) * (Math.PI / 2);
    const off = Math.abs(near - turn);
    // Of two sides as good as each other the longer one says how a building stands.
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    if (off <= SQUARE && (!best || long > best.long)) best = { near, long };
  });
  return best?.near ?? turn;
}

/** A ring round the place something has snapped to. */
export function drawSnap(ctx, { x, y }) {
  for (const [colour, width] of [['rgba(10, 11, 15, 0.9)', 5], ['#ffffff', 2]]) {
    ctx.beginPath();
    ctx.arc(x, y, 12, 0, Math.PI * 2);
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function contains(area, at) {
  if (!at) return false;
  let inside = false;
  for (const ring of area.rings) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      if (a.y > at.y !== b.y > at.y && at.x < ((b.x - a.x) * (at.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    });
  }
  return inside;
}
