/**
 * areas.js -- picking up a filled outline and changing it: which one is selected, what of
 * it is under the pointer, dragging, and drawing it (CLAUDE.md decision 62).
 *
 * Works in screen pixels for "is the pointer on it" and map pixels for everything else.
 * An outline is drawn, and dragged, on the level it was filled at, because that is where
 * it is seen when the view is tilted; one with a slope is drawn on the ground instead,
 * since at its edge it has no height yet.
 */

import { arrowOf, climbs, hasArrow } from './shapes.js';

const GRAB = 9;
const EDGE = 6;
/** How much of its outline the arrow covers. */
const ARROW = 0.65;
/** An arrow this close to the way a side runs, or straight across it, goes that way. */
const SQUARE = Math.PI / 22;
/** Pale green: the tab's own colour, light enough to show on dark art. */
const ACCENT = '#bdf59f';

export function createAreas({ getField, view }) {
  let selected = null;
  let hot = null;
  let drag = null;

  const current = () => getField()?.area(selected) ?? null;
  const levelOf = (area, p) => (area.slope > getField().cell ? getField().at(p.x, p.y) : getField().surface(area, p));
  /** The level to look for the pointer at, when it is not on one of its points. */
  const middleOf = (area) => area.height + (climbs(area.form) ? area.rise / 2 : 0);
  /** Both ends of the arrow that says which way is up. */
  const arrow = (area) => {
    const { middle, way, half } = arrowOf(area);
    return [-ARROW, ARROW].map((by) => ({ x: middle.x + way.x * half * by, y: middle.y + way.y * half * by }));
  };
  const onScreen = (area, p) => view.project(p.x, p.y, levelOf(area, p));

  /** The point, then the edge, then the inside, of the selected area. */
  function find(sx, sy, inside) {
    const area = current();
    if (!area) return null;
    const places = area.rings.map((ring) => ring.map((p) => onScreen(area, p)));
    if (hasArrow(area.form)) {
      const tip = onScreen(area, arrow(area)[1]);
      if (tip && Math.hypot(tip.x - sx, tip.y - sy) <= GRAB + 3) return { kind: 'turn' };
    }
    let best = null;
    const nearer = (hit) => {
      if (hit.off <= (best?.off ?? Infinity)) best = hit;
    };
    places.forEach((ring, r) => ring.forEach((at, i) => at && Math.hypot(at.x - sx, at.y - sy) <= GRAB && nearer({ kind: 'point', r, i, off: Math.hypot(at.x - sx, at.y - sy) })));
    if (best) return best;
    places.forEach((ring, r) =>
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        if (!a || !b) return;
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const t = Math.min(1, Math.max(0, ((sx - a.x) * dx + (sy - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const off = Math.hypot(a.x + dx * t - sx, a.y + dy * t - sy);
        if (off <= EDGE) nearer({ kind: 'edge', r, i, off });
      }),
    );
    if (best) return best;
    return inside && contains(area, view.pickAt(sx, sy, middleOf(area))) ? { kind: 'inside' } : null;
  }

  function outlineEdge(p, reach, height) {
    let [side, corner] = [null, null];
    for (const area of getField().areas) {
      if (area.id === selected || (height !== null && Math.abs(area.height - height) > 0.05)) continue;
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
    get selected() {
      return current();
    },
    get dragging() {
      return drag !== null;
    },
    get hot() {
      return hot;
    },
    select(id) {
      selected = id;
      hot = null;
    },
    /** The topmost area under the pointer, or null. */
    under(sx, sy) {
      return getField().areas.findLast((area) => contains(area, view.pickAt(sx, sy, middleOf(area))))?.id ?? null;
    },
    hover(sx, sy, inside) {
      hot = drag ? hot : find(sx, sy, inside);
      return hot;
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
    press(sx, sy, inside) {
      const hit = find(sx, sy, inside);
      if (!hit) return false;
      const area = current();
      if (hit.kind === 'turn') return this.aim(sx, sy, arrowOf(area).middle);
      const { r, i } = hit;
      const level = hit.kind === 'inside' ? middleOf(area) : levelOf(area, area.rings[r][i]);
      const from = view.pickAt(sx, sy, level);
      let { rings } = area;
      let at = i;
      if (hit.kind === 'edge') {
        // Pressing on a line adds a point there and takes hold of it.
        at = i + 1;
        rings = rings.map((ring, n) => (n === r ? ring.toSpliced(at, 0, { x: from.x, y: from.y }) : ring));
      }
      drag = { id: area.id, outer: area.outer, rings, r, i: at, level, from, whole: hit.kind === 'inside', added: hit.kind === 'edge' };
      hot = drag.whole ? hit : { kind: 'point', r, i: at };
      return true;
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
      const drawn = outlineEdge(p, reach, height);
      const painted = field.ledge(p, Math.min(reach, drawn?.off ?? reach), height, drag?.others);
      // The cliff an outline makes is found in the grid as well, a point or two beside its line.
      return painted && !(drawn && outlineEdge(painted, field.cell * 2.5, null)) ? painted : drawn;
    },

    /**
     * @param {Function} snap Pulls a map point to a ledge or a drawn line.
     * @param {number} reach How far a whole outline is pulled to a ledge; 0 for not at all.
     */
    move(sx, sy, snap, reach, only = null) {
      drag.others ??= getField().without(drag.id);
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
        const old = drag.rings[drag.r][drag.i];
        const place = snap({ x: old.x + dx, y: old.y + dy });
        drag.snap = place.snapped ? { x: place.x, y: place.y } : null;
        return edit(drag.rings.map((ring, r) => (r === drag.r ? ring.with(drag.i, { x: place.x, y: place.y }) : ring)));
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
      const moved = (ring) => ring.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      return edit(drag.rings.map(moved), { outer: drag.outer && moved(drag.outer) });

      function edit(rings, also) {
        drag.moved = true;
        return getField().editArea(drag.id, { rings, ...also }, drag);
      }
    },
    /** @returns {?Object} What changed, when an added point was never moved. */
    release() {
      const { id, rings, added, moved } = drag;
      drag = null;
      return added && !moved ? getField().editArea(id, { rings }) : null;
    },
    stop: () => (drag = null),

    /** Takes out the point under the pointer. Null when there is none, or a ring would be left without an inside. */
    removePoint() {
      const area = current();
      if (hot?.kind !== 'point' || !area || drag) return null;
      const { r, i } = hot;
      hot = null;
      if (area.rings[r].length > 3) return getField().editArea(area.id, { rings: area.rings.map((ring, n) => (n === r ? ring.toSpliced(i, 1) : ring)) });
      // A hole down to its last three points goes as a whole; the outline does not.
      return r > 0 ? getField().editArea(area.id, { rings: area.rings.toSpliced(r, 1) }) : null;
    },

    draw(ctx) {
      const chosen = current();
      for (const area of getField().areas) {
        if (area !== chosen) line(ctx, area, 1.2, 'rgba(255, 255, 255, 0.75)', 3);
      }
      if (!chosen) return;
      line(ctx, chosen, 2, ACCENT, 4.5);
      if (hasArrow(chosen.form)) drawArrow(ctx, chosen);
      // Hundreds of points at full size would hide the outline they are on.
      const size = chosen.rings.flat().length > 80 ? 2.5 : 4;
      chosen.rings.forEach((ring, r) =>
        ring.forEach((p, i) => {
          const at = onScreen(chosen, p);
          if (!at) return;
          const on = hot?.kind === 'point' && hot.r === r && hot.i === i;
          const half = on ? 6 : size;
          ctx.fillStyle = on ? '#ffffff' : ACCENT;
          ctx.strokeStyle = 'rgba(10, 11, 15, 0.95)';
          ctx.lineWidth = 1.5;
          ctx.fillRect(at.x - half, at.y - half, half * 2, half * 2);
          ctx.strokeRect(at.x - half, at.y - half, half * 2, half * 2);
        }),
      );
      const held = drag?.snap && onScreen(chosen, drag.snap);
      if (held) drawSnap(ctx, held);
    },
  };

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

  function line(ctx, area, width, colour, halo) {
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
      ctx.strokeStyle = style;
      ctx.lineWidth = thick;
      ctx.stroke();
    }
  }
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
