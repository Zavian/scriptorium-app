/**
 * wall-edit.js -- the walls and rooms of the selected outline under the mouse. What a wall is
 * and what it does to the ground is rooms.js.
 *
 * The Walls tool only draws walls (`press`). Choosing walls and rooms, and moving walls or their
 * ends, is for Select (`find`, `take` and `pickRoom`), as with everything else.
 *
 * Every drag starts again from the outline as it was when it was pressed, so nothing adds up
 * on the way, and all of it is one step to undo.
 */

import { apartFrom, insideRings, isWalled, joinAt, joined, keepFloors, leanLike, offSegment, portalsKept, portalsOf, setFloor, setLean, setName, setPieces, setPortals, slidWall, spotNear, topOf, turnedWall, wallBetween, withoutEmpty } from './rooms.js';

/** In pixels of the screen. */
const NEAR = 8;
const END = 11;
/** How near a place where walls meet has to be to start or end there too. */
const MEET = 16;
const BESIDE = 10;
const MOVED = 4;
const ACCENT = '#b9e05a';
const DARK = 'rgba(10, 11, 15, 0.92)';
/** How strong the ghost of the walls is over the map. */
const GHOST = 0.32;
/** Portals, in a colour that walls and guides do not have. */
const PORTAL = '#3f8cff';

export function createWallEditor({ getField, view, getArea, isFree, isTracing = () => false, drawsPortals = () => false }) {
  /** A piece is known by its wall and a place on it, since it can be cut in two. */
  let chosen = [];
  /** The portal that is chosen: its wall, and a place on that. */
  let portal = null;
  /** A place in the room that is picked. */
  let picked = null;
  let hot = null;
  let drag = null;
  /** Where a new wall would start: `line` is what it is on, null in the open. */
  let spot = null;
  /** What the ghost is put together on. */
  const sheet = document.createElement('canvas').getContext('2d');

  const area = () => (isWalled(getArea()) ? getArea() : null);
  const pieces = () => area()?.plan.pieces ?? [];
  /** How far along its wall a place is, as `from` and `to` are. */
  const placeOn = ({ line: { a, b } }, p) => ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1);
  const longOf = ({ line: { a, b } }) => Math.hypot(b.x - a.x, b.y - a.y) || 1;
  /** A portal with the piece of wall it is in, by its wall and a place on it. */
  function portalBy(one) {
    for (const piece of one ? pieces() : []) {
      const found = piece.key === one.key && piece.portals.find(({ from, to }) => from <= one.middle && to >= one.middle);
      if (found) return { piece, ...found };
    }
    return null;
  }
  /** The portal under the pointer, and which of its two edges when it is on one. */
  function portalAt(sx, sy) {
    const piece = pieceAt(sx, sy);
    const p = piece?.portals.length && view.pickAt(sx, sy, piece.top);
    if (!p) return null;
    const t = placeOn(piece, p);
    const near = (NEAR * view.scale()) / longOf(piece);
    const found = piece.portals.find(({ from, to }) => t >= from - near / 2 && t <= to + near / 2);
    if (!found) return null;
    const edge = found.to - found.from < near * 3 ? null : Math.abs(t - found.from) < near ? 'from' : Math.abs(t - found.to) < near ? 'to' : null;
    return { piece, edge, key: piece.key, middle: (found.from + found.to) / 2, ...found };
  }
  /** A wall with one of its portals changed, or with null without it. Without an old one it is added. */
  function withPortal(now, { piece, own = null }, next) {
    const portals = portalsOf(piece.line.own).filter((one) => one !== own);
    return { outer: now.outer, inward: now.inward, ...setPortals(now, piece.line, next ? [...portals, { ...next, portal: true }] : portals) };
  }
  /** The pieces of the wall that is being drawn. */
  const inHand = () => (drag?.kind === 'new' && drag.id ? pieces().filter((piece) => piece.key === drag.id) : []);
  const isChosen = (piece) => chosen.some((one) => one.key === piece.key && piece.from <= one.middle && piece.to >= one.middle);
  const theChosen = () => pieces().filter(isChosen);
  const lineOf = (key) => area()?.plan.laid.find((line) => line.key === key);
  const room = () => (picked && area() ? area().plan.rooms().at(picked) : null);
  /** The rooms with another floor than the picked one. A few points between two walls are not a room. */
  const unlike = (mine) => area().plan.rooms().list.filter((one) => one.size > 4 && !(one.open === mine.open && levelOf(one) === levelOf(mine) && sameLink(linkOf(one), linkOf(mine))));
  /** Without a floor of its own a room has the outline's, and what that is linked to. */
  const linkOf = (one) => (one.floor === null ? area().links.height : one.link);
  const sameLink = (a, b) => a?.id === b?.id && a?.offset === b?.offset;

  function pieceAt(sx, sy) {
    // Each is looked for at its own height, where it is seen when the map is tilted.
    const places = new Map();
    const at = (level) => places.get(level) ?? places.set(level, view.pickAt(sx, sy, level)).get(level);
    let best = null;
    for (const piece of pieces()) {
      const p = at(piece.top);
      if (!p) continue;
      const on = !piece.gone && insideRings([piece.shape], p);
      const off = offSegment(piece.a, piece.b, p) / view.scale();
      if (!on && off > NEAR) continue;
      const score = on ? 100 + piece.top : -off;
      if (score >= (best?.score ?? -Infinity)) best = { piece, score };
    }
    return best?.piece ?? null;
  }

  /** How near something is to be snapped to, on these lines. */
  const nearTo = (now, lines) => ({ lines, reach: MEET * view.scale(), near: now.walls.thick + BESIDE * view.scale() });
  function spotAt(sx, sy, piece) {
    const now = area();
    const p = view.pickAt(sx, sy, piece?.top ?? topOf(now));
    if (!p || !(piece || insideRings(now.rings, p))) return null;
    const { sides, laid } = now.plan;
    // A thick wall can be under the pointer with its line further off than that.
    const found = isFree() ? null : spotNear(p, nearTo(now, [...sides, ...laid])) ?? (piece && spotNear(p, { reach: 0, near: Infinity, lines: [piece.line] }));
    return found ?? { x: p.x, y: p.y, line: null, end: null };
  }

  /** The end of a dividing wall under the pointer. */
  function endAt(sx, sy) {
    let best = null;
    for (const { key, a, b } of area().plan.laid) {
      for (const [n, p] of [a, b].entries()) {
        const at = view.project(p.x, p.y, topOf(area(), p));
        const off = at ? Math.hypot(at.x - sx, at.y - sy) : Infinity;
        if (off <= END && off < (best?.off ?? Infinity)) best = { key, n, off };
      }
    }
    if (!best) return null;
    // Where several meet it is the one the others hold on to, so that they all come along.
    let { key, n } = best;
    for (let end = lineOf(key).wall.ends[n]; end?.wall && lineOf(end.wall); end = lineOf(key).wall.ends[n]) [key, n] = [end.wall, end.n];
    return { key, n };
  }
  const pieceAtEnd = ({ key, n }) => pieces().filter((piece) => piece.key === key).at(-n);
  const asChosen = (piece) => ({ key: piece.key, middle: piece.middle });
  function choose(piece, add) {
    const one = asChosen(piece);
    picked = portal = null;
    if (!add) chosen = [one];
    else if (isChosen(piece)) chosen = chosen.filter((other) => !(other.key === piece.key && piece.from <= other.middle && piece.to >= other.middle));
    else chosen = [...chosen, one];
  }
  const holdOf = (sx, sy, level) => {
    const now = area();
    return { area: now, before: now.plan.rooms(), level, from: view.pickAt(sx, sy, level), sx, sy };
  };

  function roomAt(sx, sy) {
    const at = view.pick(sx, sy);
    const found = at && area().plan.rooms().at(at);
    return found ? { room: found, place: { x: at.x, y: at.y } } : null;
  }

  /** Changes the outline, and gives a room that was cut in two its floor on both sides. */
  function edit(patch, merge = {}) {
    const old = area();
    const before = old.plan.rooms();
    const box = getField().editArea(old.id, { outer: old.outer, inward: old.inward, ...patch }, merge);
    return withFloors(box, before, merge);
  }
  function withFloors(box, before, merge) {
    const now = area();
    const walls = now && keepFloors(now.walls, before, now.plan.rooms());
    return !walls || walls === now.walls ? box : getField().editArea(now.id, { walls }, merge);
  }

  return {
    get chosen() {
      return theChosen();
    },
    get dragging() {
      return drag !== null;
    },
    clear() {
      chosen = [];
      picked = hot = drag = spot = portal = null;
    },
    leave() {
      spot = null;
    },
    /** Whether a new wall would start on something, or the one in hand ends on something. */
    get snapped() {
      return !drawsPortals() && Boolean(drag ? drag.on : spot?.line);
    },
    hover(sx, sy) {
      hot = spot = null;
      if (!area()) return null;
      if (drawsPortals()) {
        const piece = pieceAt(sx, sy);
        const p = piece && !piece.gone && view.pickAt(sx, sy, piece.top);
        spot = p ? { piece, t: within(piece, placeOn(piece, p)) } : null;
        return (hot = spot && { kind: 'draw' });
      }
      spot = spotAt(sx, sy, pieceAt(sx, sy));
      hot = spot && { kind: 'draw' };
      return hot;
    },
    /** Chooses the room under the pointer, for its floor. */
    pickRoom(sx, sy) {
      picked = (area() && roomAt(sx, sy)?.place) || null;
      if (picked) [chosen, portal] = [[], null];
    },
    /** The picked room as the view lights it up, on the ground itself so that walls stand in front of it. */
    get lit() {
      const one = room();
      return one && { rooms: area().plan.rooms(), id: one.id };
    },
    /** For Select: the end or the piece of wall under the pointer. `inner` is whether it is a dividing wall. */
    find(sx, sy) {
      hot = null;
      if (!area()) return null;
      const end = endAt(sx, sy);
      const open = end ? null : portalAt(sx, sy);
      if (open) return (hot = { kind: 'portal', key: open.key, middle: open.middle, edge: open.edge });
      const piece = end ? null : pieceAt(sx, sy);
      hot = end ? { kind: 'end', ...end } : piece && { kind: 'wall', key: piece.key, middle: piece.middle, inner: piece.inner };
      return hot;
    },
    unhover() {
      hot = null;
    },
    /** Takes hold of what `find` finds; let go again without moving it is only chosen. */
    take(sx, sy, add) {
      const end = endAt(sx, sy);
      const open = end || add ? null : portalAt(sx, sy);
      if (open) {
        drag = { ...holdOf(sx, sy, open.piece.top), kind: 'portal', piece: open.piece, open };
        return 'drag';
      }
      const piece = end ? pieceAtEnd(end) : pieceAt(sx, sy);
      if (!piece) return false;
      if (add) {
        choose(piece, true);
        return 'done';
      }
      drag = { ...holdOf(sx, sy, piece.top), kind: end ? 'end' : 'slide', piece, ...(end && { ...end, other: end.n ? lineOf(end.key).a : lineOf(end.key).b }) };
      return 'drag';
    },
    /** Chooses the piece under the pointer, if there is one. */
    chooseAt(sx, sy) {
      const open = area() && portalAt(sx, sy);
      if (open) return choosePortal(open);
      const piece = area() && pieceAt(sx, sy);
      if (piece) choose(piece, false);
      return undefined;
    },
    /** The portal that is chosen, how wide it is and how wide it can be, in map pixels. */
    get portal() {
      const open = portalBy(portal);
      return open && { wide: (open.to - open.from) * longOf(open.piece), most: (open.piece.to - open.piece.from) * longOf(open.piece) };
    },
    /** As wide as that, from its middle. */
    setPortalWide(wide, merge) {
      const open = portalBy(portal);
      const half = Math.min(open.piece.to - open.piece.from, wide / longOf(open.piece)) / 2;
      const middle = Math.min(open.piece.to - half, Math.max(open.piece.from + half, (open.from + open.to) / 2));
      portal = { key: portal.key, middle };
      return edit(withPortal(area(), open, { from: middle - half, to: middle + half }), merge);
    },
    removePortal() {
      const open = portalBy(portal);
      portal = null;
      return edit(withPortal(area(), open, null));
    },
    /** Moves the piece that is chosen by so many map pixels, straight across itself. */
    nudge(dx, dy, merge) {
      if (portal) {
        const open = portalBy(portal);
        const { a, b } = open.piece.line;
        const next = moved(open, (dx * (b.x - a.x) + dy * (b.y - a.y)) / longOf(open.piece) ** 2);
        portal = { key: portal.key, middle: (next.from + next.to) / 2 };
        return edit(withPortal(area(), open, next), merge);
      }
      const [piece] = theChosen();
      drag = { area: area(), before: area().plan.rooms(), from: { x: 0, y: 0 }, piece };
      const patch = slide({ x: dx, y: dy }, { reach: 0, guides: [] });
      drag = null;
      return patch && edit({ rings: area().rings, ...patch }, merge);
    },

    /** @returns {?string} 'drag' when a drag began, 'done' when the press was all there was to it. */
    press(sx, sy) {
      const now = area();
      if (!now) return null;
      spot = null;
      const piece = pieceAt(sx, sy);
      if (drawsPortals()) {
        if (!piece || piece.gone) return null;
        drag = { ...holdOf(sx, sy, piece.top), kind: 'portal', piece, open: null };
        drag.first = within(piece, placeOn(piece, drag.from));
        return 'drag';
      }
      const start = spotAt(sx, sy, piece);
      if (start) drag = { ...holdOf(sx, sy, piece?.top ?? topOf(now)), kind: 'new', start, turns: 0 };
      return start && 'drag';
    },

    /**
     * @param {number} options.reach How near something has to be to snap, in map pixels; 0 for not at all.
     * @returns {?Object} What changed, or null.
     */
    move(sx, sy, { reach, slack, guides }) {
      const to = view.pickAt(sx, sy, drag.level);
      if (!to || !drag.from) return null;
      drag.moved ||= Math.hypot(sx - drag.sx, sy - drag.sy) > MOVED;
      if (!drag.moved) return null;
      const { rings, walls } = drag.area;
      if (drag.kind === 'portal') {
        const { piece, open, first } = drag;
        const t = within(piece, placeOn(piece, to));
        const least = Math.min((piece.to - piece.from) / 2, (getField().cell * 2) / longOf(piece));
        let next = null;
        if (!open || open.edge) {
          const other = open ? open[open.edge === 'from' ? 'to' : 'from'] : first;
          if (Math.abs(t - other) >= least) next = { from: Math.min(t, other), to: Math.max(t, other) };
        } else next = moved(open, placeOn(piece, to) - placeOn(piece, drag.from));
        if (!next) return null;
        drag.changed = true;
        drag.next = { key: piece.key, middle: (next.from + next.to) / 2 };
        return getField().editArea(drag.area.id, withPortal(drag.area, { piece, own: open?.own }, next), drag);
      }
      const free = reach === 0;
      const near = walls.thick + slack;
      let patch = null;
      drag.on = false;
      /** A wall from one place to another, sharing the points of what is there. */
      const put = (places, slacks, { older, younger }, more) => {
        let out = rings;
        const joins = places.map((place) => {
          if (place.join) return place.join;
          if (!place.line) return null;
          const made = joinAt(out, place);
          out = made.rings;
          return made.join;
        });
        let wall = wallBetween(...places, { rings: out, inner: older, slack: slacks, free, joins, ...more });
        if (!wall) return null;
        if (drag.kind === 'new') wall = turnedWall({ ...wall, lean: leanLike(wall.d, joins, { rings: out, inner: older }) }, walls, drag.turns);
        return { rings: out, outer: drag.area.outer, inward: drag.area.inward, walls: { ...walls, inner: [...older, wall, ...younger] } };
      };
      /** Where the end in hand goes. On a line it is the wall that finds the place, by its direction. */
      const endOn = (older, start) => {
        const ids = new Set(older.map(({ id }) => id));
        const lines = [...drag.area.plan.sides, ...drag.area.plan.laid.filter(({ key }) => ids.has(key))].filter((line) => line !== start.line || start.end !== null);
        const found = free ? null : spotNear(to, { ...nearTo(drag.area, lines), not: start });
        drag.on = Boolean(found);
        return found?.end === null || !found ? to : found;
      };
      if (drag.kind === 'new') {
        const { start } = drag;
        if (Math.hypot(to.x - start.x, to.y - start.y) > slack) {
          patch = put([start, endOn(walls.inner, start)], [start.line ? near : 0, free ? 0 : near], { older: walls.inner, younger: [] }, { from: start.line, ...(drag.id && { id: drag.id }) });
          if (patch) drag.id = patch.walls.inner.at(-1).id;
        }
      } else if (drag.kind === 'end') {
        const { own, ends, lean, side } = walls.inner.find((wall) => wall.id === drag.key);
        const list = apartFrom(walls.inner, drag.key);
        const kept = ends[1 - drag.n];
        const other = { ...drag.other, line: null, end: null, join: typeof kept === 'object' ? kept : null };
        const mine = endOn(list.older, other);
        // An end that was left short of a wall stays short of it.
        const [hand, still] = [free ? 0 : near, typeof kept === 'number' ? 0 : near];
        if (Math.hypot(mine.x - other.x, mine.y - other.y) > slack) patch = put(drag.n ? [other, mine] : [mine, other], drag.n ? [still, hand] : [hand, still], list, { id: drag.key, own, lean, side });
      } else patch = slide(to, { reach, guides });
      if (!patch) return null;
      drag.changed = true;
      const kept = portalsKept(drag.area, { rings, walls, ...patch });
      patch = { ...patch, walls: kept.walls, ...((patch.rings || kept.rings !== rings) && { rings: kept.rings }) };
      const same = 'rings' in patch ? {} : { outer: drag.area.outer, inward: drag.area.inward };
      return getField().editArea(drag.area.id, { rings, ...same, ...patch }, drag);
    },

    release() {
      const ended = drag;
      drag = null;
      if (ended.kind === 'portal') {
        // Of one that was only drawn, the next can be drawn at once.
        if (ended.open) choosePortal(ended.next ?? ended.open);
        return ended.changed ? { top: 0, bottom: getField().rows - 1 } : null;
      }
      if (ended.changed) {
        const now = area();
        const whole = joined(now, 1);
        if (whole.walls !== now.walls) getField().editArea(now.id, { outer: now.outer, inward: now.inward, ...whole }, ended);
        return withFloors({ top: 0, bottom: getField().rows - 1 }, ended.before, ended);
      }
      if (ended.kind !== 'new' && !ended.moved) choose(ended.piece, false);
      return null;
    },
    /** Lets go without keeping anything. @returns {boolean} Whether something had changed. */
    stop() {
      const changed = Boolean(drag?.changed);
      drag = null;
      return changed;
    },
    /** The wall in hand to the other side of its line, then onto the middle of it. It shows with the next move. @returns {boolean} Whether there is one. */
    flip() {
      if (drag?.kind !== 'new') return false;
      drag.turns += 1;
      return true;
    },
    /** Where the wall in hand is from its line, as it is seen now. Null without one. */
    get sideInHand() {
      const piece = inHand()[0];
      if (!piece) return null;
      if (!piece.lean) return 'Centred on the line';
      const { a, b, top } = piece;
      const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const by = (piece.lean * 20 * view.scale()) / long;
      const [from, to] = [view.project(m.x, m.y, top), view.project(m.x - (b.y - a.y) * by, m.y + (b.x - a.x) * by, top)];
      if (!from || !to) return null;
      const [x, y] = [to.x - from.x, to.y - from.y];
      return Math.abs(y) >= Math.abs(x) ? (y < 0 ? 'Above the line' : 'Below the line') : x < 0 ? 'Left of the line' : 'Right of the line';
    },
    /** The side the chosen dividing walls are on, null when they differ, undefined when there are none or a side of the outline is with them. */
    get lean() {
      const all = theChosen();
      if (!all.length || !all.every((piece) => piece.inner)) return undefined;
      return all.every((piece) => piece.lean === all[0].lean) ? all[0].lean : null;
    },
    setLean: (lean) => edit({ walls: setLean(area().walls, new Set(theChosen().map((piece) => piece.key)), lean) }),
    /** Whether a new wall has its start and nothing more yet. */
    get started() {
      return (drag?.kind === 'new' || (drag?.kind === 'portal' && !drag.open)) && !drag.moved;
    },

    /** What to change about the outline so that the room, or the chosen pieces, get a number and where it came from. */
    placed(key, value, link) {
      if (key === 'floor') return { walls: setFloor(area().walls, area().plan.rooms(), [room()], value, { link }) };
      const name = key === 'pieceHigh' ? 'high' : 'thick';
      // Their rings are the same ones, so what it was stepped in from stays.
      return { outer: area().outer, inward: area().inward, ...setPieces(area(), theChosen(), { [name]: value, ...(link && { [`${name}Link`]: link }) }) };
    },
    /** The number of one of those and its link, or null when nothing is chosen or they differ. */
    placeOf(key) {
      if (key === 'floor') {
        const now = room();
        return now && { value: levelOf(now), link: linkOf(now) };
      }
      const name = key === 'pieceHigh' ? 'high' : 'thick';
      const all = theChosen().map((piece) => ({ value: piece.own?.[name] ?? piece[name], link: piece.own?.[name] === undefined ? null : piece.own[`${name}Link`] ?? null }));
      const [first] = all;
      return first ? { value: first.value, link: all.every(({ value, link }) => value === first.value && sameLink(link, first.link)) ? first.link : null } : null;
    },

    /** Gives the chosen pieces something of their own, or with null takes it away. */
    set: (patch, merge) => edit(setPieces(area(), theChosen(), patch), merge),
    /** Takes the chosen pieces out, or puts them back when all of them are out. */
    toggle() {
      const all = theChosen();
      const gone = !all.every((piece) => piece.gone);
      const merge = {};
      edit(setPieces(area(), all, { gone }), merge);
      edit({ walls: withoutEmpty(area(), getField().cell) }, merge);
      return gone;
    },

    /** The room that is picked: its floor, or null while that is the outline's, whether it is `open` to the ground, and how many others have another one. */
    get room() {
      const now = room();
      return now && { name: now.name ?? '', floor: now.floor, open: now.open, level: levelOf(now), unlike: unlike(now).length };
    },
    setFloor: (height, merge) => edit({ walls: setFloor(area().walls, area().plan.rooms(), [room()], height) }, merge),
    /** The room shows the ground, and its walls count from there. */
    openRoom() {
      const { x, y } = room().middle;
      const ground = getField().at(x, y, getField().without(area().id));
      return edit({ walls: setFloor(area().walls, area().plan.rooms(), [room()], Math.round(ground * 10) / 10, { open: true }) });
    },
    setName: (name) => edit({ walls: setName(area().walls, area().plan.rooms(), room(), name) }),
    /** Gives all rooms the floor of the picked one, and its variable. */
    floorForAll() {
      const mine = room();
      return edit({ walls: setFloor(area().walls, area().plan.rooms(), unlike(mine), mine.floor, mine) });
    },

    draw: { walls: drawWalls, rooms: drawRooms },
  };

  function choosePortal({ key, middle }) {
    [chosen, picked, portal] = [[], null, { key, middle }];
  }
  function within(piece, t) {
    return Math.min(piece.to, Math.max(piece.from, t));
  }
  /** A portal moved along its piece of wall, as wide as it was. */
  function moved({ piece, from, to }, by) {
    const shift = Math.min(piece.to - to, Math.max(piece.from - from, by));
    return { from: from + shift, to: to + shift };
  }

  function levelOf(one) {
    return one.open ? Math.round(getField().at(one.middle.x, one.middle.y) * 10) / 10 : one.floor ?? area().height;
  }

  /** A wall moved straight across itself, and with a side of the outline its two corners. */
  function slide(to, { reach, guides }) {
    const { piece, from, area: { rings, walls, plan } } = drag;
    const long = Math.hypot(piece.b.x - piece.a.x, piece.b.y - piece.a.y) || 1;
    const n = { x: -(piece.b.y - piece.a.y) / long, y: (piece.b.x - piece.a.x) / long };
    const off = (p) => (p.x - piece.a.x) * n.x + (p.y - piece.a.y) * n.y;
    let by = (to.x - from.x) * n.x + (to.y - from.y) * n.y;
    const { r, i } = piece.line;
    const next = piece.inner ? -1 : (i + 1) % rings[r].length;
    const still = [
      ...rings.flatMap((ring, k) => ring.filter((_, j) => piece.inner || k !== r || (j !== i && j !== next))),
      ...plan.laid.filter((line) => line.key !== piece.key).flatMap((line) => [line.a, line.b]),
      ...guides.filter((guide) => Math.abs(guide.d.x * n.x + guide.d.y * n.y) < 1e-3),
    ];
    let pull = null;
    for (const p of reach > 0 ? still : []) {
      const gap = off(p) - by;
      if (Math.abs(gap) < Math.abs(pull ?? reach)) pull = gap;
    }
    by += pull ?? 0;
    const moved = (p) => ({ ...p, x: p.x + n.x * by, y: p.y + n.y * by });
    if (!piece.inner) return { rings: rings.map((ring, k) => (k === r ? ring.map((p, j) => (j === i || j === next ? moved(p) : p)) : ring)) };
    const slid = slidWall(drag.area, piece.line, { x: n.x * by, y: n.y * by });
    return slid && { walls: slid };
  }

  function trace(ctx, points, level, close = false) {
    ctx.beginPath();
    points.forEach((p, i) => {
      const at = view.project(p.x, p.y, level);
      if (at) ctx[i ? 'lineTo' : 'moveTo'](at.x, at.y);
    });
    if (close) ctx.closePath();
  }

  /**
   * Draws only where the walls of the outline can stand: round its corners their shapes go on
   * past its edge. In the middle of the line they stand on both sides of that.
   */
  function inBounds(ctx, piece, draw) {
    const { rings, walls: { side } } = area();
    if (side === 'middle' && !piece.inner) return draw();
    ctx.save();
    ctx.beginPath();
    if (side === 'outside' && !piece.inner) ctx.rect(-1e5, -1e5, 2e5, 2e5);
    for (const ring of rings) {
      ring.forEach((p, i) => {
        const at = view.project(p.x, p.y, piece.top);
        if (at) ctx[i ? 'lineTo' : 'moveTo'](at.x, at.y);
      });
      ctx.closePath();
    }
    ctx.clip('evenodd');
    draw();
    return ctx.restore();
  }

  /**
   * All the ground the walls stand on, at the height they come to. Straight from above a wall
   * looks like the map under it, and its line is only one side of it.
   */
  function drawGhost(ctx) {
    const { width, height } = ctx.canvas;
    if (sheet.canvas.width !== width || sheet.canvas.height !== height) Object.assign(sheet.canvas, { width, height });
    const standing = pieces().filter((piece) => !piece.gone);
    /** One after the other on a sheet of their own, since they lie over each other where they meet. */
    const put = (strength, steps) => {
      sheet.setTransform(1, 0, 0, 1, 0, 0);
      sheet.globalCompositeOperation = 'source-over';
      sheet.clearRect(0, 0, width, height);
      sheet.setTransform(ctx.getTransform());
      sheet.lineJoin = 'round';
      for (const { colour, line, out } of steps) {
        sheet.globalCompositeOperation = out ? 'destination-out' : 'source-over';
        sheet.fillStyle = sheet.strokeStyle = colour;
        sheet.lineWidth = line ?? 0;
        for (const piece of standing) {
          for (const shape of [...piece.parts.map((part) => part.shape), piece.corner]) {
            if (!shape) continue;
            inBounds(sheet, piece, () => {
              trace(sheet, shape, piece.top, true);
              if (line) sheet.stroke();
              else sheet.fill();
            });
          }
        }
      }
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = strength;
      ctx.drawImage(sheet.canvas, 0, 0);
      ctx.restore();
    };
    // Tracing, the drawing under it is what has to be seen.
    if (!isTracing()) put(GHOST, [{ colour: ACCENT }]);
    put(0.9, [{ colour: DARK, line: 5 }, { colour: ACCENT, line: 2.4 }, { colour: '#000', out: true }]);
  }

  /** @param {boolean} ends Whether the ends of all walls are there to take hold of. */
  function drawWalls(ctx, ends = false) {
    drawGhost(ctx);
    ctx.lineCap = ctx.lineJoin = 'round';
    const mine = new Set(inHand());
    for (const piece of pieces()) {
      const on = isChosen(piece) || mine.has(piece);
      const near = hot?.kind === 'wall' && hot.key === piece.key && piece.from <= hot.middle && piece.to >= hot.middle;
      if (on && !piece.gone) {
        ctx.fillStyle = 'rgba(185, 224, 90, 0.55)';
        for (const shape of [...piece.parts.map((part) => part.shape), piece.corner ?? []]) {
          inBounds(ctx, piece, () => {
            trace(ctx, shape, piece.top, true);
            ctx.fill();
          });
        }
      }
      if (piece.gone) ctx.setLineDash([2, 8]);
      for (const { a, b } of piece.gone ? [piece] : piece.parts) {
        trace(ctx, [a, b], piece.top);
        stroke(ctx, on || near ? '#ffffff' : ACCENT, on || near);
      }
      ctx.setLineDash([]);
      for (const one of piece.gone ? [] : piece.portals) drawPortal(ctx, piece, one);
    }
    for (const { key, a, b } of ends ? area().plan.laid : []) {
      for (const [n, p] of [a, b].entries()) {
        const at = view.project(p.x, p.y, topOf(area(), p));
        if (!at) continue;
        const on = (hot?.kind === 'end' && hot.key === key && hot.n === n) || (drag?.kind === 'end' && drag.key === key && drag.n === n);
        ctx.beginPath();
        ctx.arc(at.x, at.y, on ? 8 : 5.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = DARK;
        ctx.lineWidth = 2.5;
        ctx.fill();
        ctx.stroke();
      }
    }
    if (drag?.kind === 'new' && drag.id) {
      const line = lineOf(drag.id);
      if (line) for (const [p, end] of [[line.a, line.wall.ends[0]], [line.b, line.wall.ends[1]]]) dot(ctx, p, typeof end === 'object' ? 'point' : typeof end === 'number' ? 'open' : 'line');
    } else if (!drag && spot?.piece) {
      // Where the first edge of a portal would be.
      trace(ctx, acrossAt(spot.piece, spot.t), spot.piece.top);
      stroke(ctx, PORTAL, true);
    } else if (!drag && spot) dot(ctx, spot, spot.end !== null ? 'point' : spot.line ? 'line' : 'open');
    ctx.lineCap = 'butt';
  }

  function stroke(ctx, colour, wide) {
    for (const [style, width] of [[DARK, wide ? 7 : 5], [colour, wide ? 3.5 : 2]]) {
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
  /** From one face of a piece of wall to the other, at a place on it. */
  function acrossAt({ line: { a, b }, shape }, t) {
    const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const n = { x: -(b.y - a.y) / long, y: (b.x - a.x) / long };
    const off = shape.map((one) => (one.x - p.x) * n.x + (one.y - p.y) * n.y);
    return [Math.min(...off), Math.max(...off)].map((by) => ({ x: p.x + n.x * by, y: p.y + n.y * by }));
  }
  /** Blue from edge to edge, where the wall is open. */
  function drawPortal(ctx, piece, { shape, from, to }) {
    const is = (one) => one?.key === piece.key && from <= one.middle && to >= one.middle;
    const on = is(portal) || (drag?.kind === 'portal' && is(drag.next));
    trace(ctx, shape, piece.top, true);
    ctx.globalAlpha = on ? 0.6 : 0.35;
    ctx.fillStyle = PORTAL;
    ctx.fill();
    ctx.globalAlpha = 1;
    stroke(ctx, on || (hot?.kind === 'portal' && is(hot)) ? '#ffffff' : PORTAL, on);
    for (const t of [from, to]) {
      trace(ctx, acrossAt(piece, t), piece.top);
      stroke(ctx, PORTAL, true);
    }
  }

  /** Where a wall starts or ends: hollow in the open, white on a wall, and green on a point it will share. */
  function dot(ctx, p, on) {
    const at = view.project(p.x, p.y, topOf(area(), p));
    if (!at) return;
    for (const [colour, width] of [[DARK, 6], [on === 'point' ? ACCENT : '#ffffff', 2.5]]) {
      ctx.beginPath();
      ctx.arc(at.x, at.y, on === 'point' ? 7 : 5, 0, Math.PI * 2);
      ctx.strokeStyle = ctx.fillStyle = colour;
      ctx.lineWidth = width;
      ctx.stroke();
      if (on !== 'open' && width < 6) ctx.fill();
    }
  }

  function drawRooms(ctx, label) {
    const now = area();
    if (!now) return;
    const rooms = now.plan.rooms();
    const mine = room();
    const least = rooms.list.reduce((sum, one) => sum + one.size, 0) / 400;
    for (const one of rooms.list) {
      const level = levelOf(one);
      const at = (one.name || one.size > least) && view.project(one.middle.x, one.middle.y, level);
      if (at) label(ctx, one.name || String(level), at.x, at.y, one !== mine);
    }
  }
}
