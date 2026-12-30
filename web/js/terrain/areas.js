/**
 * areas.js -- picking up a filled outline and changing it: which one is selected, what of
 * it is under the pointer, dragging, and drawing it (CLAUDE.md decision 62).
 *
 * Works in screen pixels for "is the pointer on it" and map pixels for everything else.
 * An outline is drawn, and dragged, on the level it was filled at, because that is where
 * it is seen when the view is tilted; one with a slope is drawn on the ground instead,
 * since at its edge it has no height yet.
 */

import { linePath } from '../ui/drawn.js';
import { MAX_HEIGHT } from './field.js';
import { arrowOf, climbs, hasArrow } from './shapes.js';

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

export function createAreas({ getField, view, isTracing = () => false }) {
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

  const current = () => getField()?.area(selected) ?? null;
  const levelOf = (area, p) => (area.slope > getField().cell ? getField().at(p.x, p.y) : getField().surface(area, p));
  /** The level to look for the pointer at, when it is not on one of its points. */
  const middleOf = (area) => area.height + (climbs(area.form) ? area.rise / 2 : 0);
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
  /** The face under the pointer that the waiting outline would stand on. */
  function faceAt(sx, sy) {
    if (placing.kind === 'match') {
      const area = getField().area(under(sx, sy, placing.ids));
      return area && { ...arrowOf(area).middle, area, height: area.height };
    }
    const at = seen(sx, sy, placing.heights);
    if (!at?.inside) return null;
    const area = getField().areas.findLast((one) => !placing.ids.includes(one.id) && contains(one, at)) ?? null;
    const here = getField().at(at.x, at.y, placing.heights);
    // Battlements and the soft rim of a wall are not what it is asked to stand on.
    const flat = area?.form === 'flat' && Math.abs(here - area.height) <= (area.crown?.height ?? 0) + 0.3;
    return { x: at.x, y: at.y, area, height: Math.round((flat ? area.height : here) * 10) / 10 };
  }
  const onScreen = (area, p) => view.project(p.x, p.y, levelOf(area, p));
  /** Where the arrow that sets the height stands, and how many pixels one unit is there. */
  function lift(area) {
    if (!view.raised || view.camera.tilt > LIFT_TILT) return null;
    const { middle } = arrowOf(area);
    const top = getField().at(middle.x, middle.y);
    const [foot, higher] = [view.project(middle.x, middle.y, top), view.project(middle.x, middle.y, top + 1)];
    if (!foot || !higher) return null;
    return { foot, tip: { x: foot.x, y: foot.y - LIFT }, unit: Math.max(4, foot.y - higher.y) };
  }

  /** The handle, point or line of the selected area under the pointer. */
  function find(sx, sy) {
    const area = current();
    if (!area) return null;
    const places = area.rings.map((ring) => ring.map((p) => onScreen(area, p)));
    const round = rounds.find(({ at }) => Math.hypot(at.x - sx, at.y - sy) <= ROUND + 1);
    if (round) return { kind: round.kind };
    const up = lift(area);
    if (up && Math.abs(sx - up.tip.x) <= GRAB + 2 && sy >= up.tip.y - GRAB && sy <= up.foot.y - 16) return { kind: 'lift' };
    // Several move and rise together; their points are for one at a time.
    if (more.length) return null;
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
        const off = offSegment(a, b, sx, sy);
        if (off <= EDGE) nearer({ kind: 'edge', r, i, off });
      }),
    );
    return best;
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
    hover(sx, sy, inside) {
      if (drag) return hot;
      hot = find(sx, sy);
      near = null;
      if (hot || !inside) return hot;
      const id = under(sx, sy);
      if (chosen().includes(id)) hot = { kind: 'inside' };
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
    press(sx, sy) {
      const hit = find(sx, sy);
      if (!hit || hit.kind in ICONS) return false;
      const area = current();
      if (hit.kind === 'lift') {
        drag = { id: area.id, lift: true, from: sy, height: area.height, unit: lift(area).unit, all: chosen().map((one) => getField().area(one)) };
        hot = hit;
        return true;
      }
      if (hit.kind === 'turn') return this.aim(sx, sy, arrowOf(area).middle);
      const { r, i } = hit;
      const level = levelOf(area, area.rings[r][i]);
      const from = view.pickAt(sx, sy, level);
      let { rings } = area;
      let at = i;
      if (hit.kind === 'edge') {
        // Pressing on a line adds a point there and takes hold of it.
        at = i + 1;
        rings = rings.map((ring, n) => (n === r ? ring.toSpliced(at, 0, { x: from.x, y: from.y }) : ring));
      }
      drag = { id: area.id, outer: area.outer, rings, r, i: at, level, from, added: hit.kind === 'edge' };
      hot = { kind: 'point', r, i: at };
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
      if (drag.lift) {
        const height = Math.round((drag.height + (drag.from - sy) / drag.unit) * 10) / 10;
        const by = Math.min(MAX_HEIGHT, Math.max(0, height)) - drag.height;
        return getField().editAreas(new Map(drag.all.map((one) => [one.id, { height: Math.round(Math.min(MAX_HEIGHT, Math.max(0, one.height + by)) * 10) / 10 }])), drag);
      }
      drag.others ??= getField().without(...(drag.all ?? [drag]).map((one) => one.id));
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
      drag.moved = true;
      return getField().editAreas(new Map(drag.all.map((one) => [one.id, { rings: one.rings.map(moved), outer: one.outer && moved(one.outer) }])), drag);

      function edit(rings) {
        drag.moved = true;
        return getField().editArea(drag.id, { rings }, drag);
      }
    },
    /** @returns {{box: ?Object, settled: boolean}} What changed after the last move, and whether something was put on top of something else. */
    release() {
      const ended = drag;
      drag = null;
      if (ended.added && !ended.moved) return { box: getField().editArea(ended.id, { rings: ended.rings }), settled: false };
      let settled = false;
      if (ended.moved) for (const { id } of ended.all ?? [ended]) if (getField().settle(id, ended)) settled = true;
      return { box: settled ? { top: 0, bottom: getField().rows - 1 } : null, settled };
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
      line(ctx, main, bare ? 1.4 : 2, ACCENT, bare ? 3 : 4.5);
      if (placing) return drawFace(ctx);
      if (more.length) return bare ? undefined : drawLift(ctx, main);
      if (hasArrow(main.form)) drawArrow(ctx, main);
      // Hundreds of points at full size would hide the outline they are on.
      const size = main.rings.flat().length > 80 ? 2.5 : 4;
      main.rings.forEach((ring, r) =>
        ring.forEach((p, i) => {
          const at = onScreen(main, p);
          if (!at) return;
          const on = hot?.kind === 'point' && hot.r === r && hot.i === i;
          const half = on ? 6 : size;
          ctx.fillStyle = on ? '#ffffff' : ACCENT;
          ctx.strokeStyle = 'rgba(10, 11, 15, 0.95)';
          ctx.lineWidth = 1.5;
          if (bare && !on) {
            ctx.lineWidth = 3;
            ctx.strokeRect(at.x - half, at.y - half, half * 2, half * 2);
            ctx.strokeStyle = ACCENT;
            ctx.lineWidth = 1.4;
          } else ctx.fillRect(at.x - half, at.y - half, half * 2, half * 2);
          ctx.strokeRect(at.x - half, at.y - half, half * 2, half * 2);
        }),
      );
      if (!bare) drawLift(ctx, main);
      const held = drag?.snap && onScreen(main, drag.snap);
      if (held) drawSnap(ctx, held);
    },
  };

  /** Its height on a label, and an arrow to pull it up or down by. */
  function drawLift(ctx, area) {
    const up = lift(area);
    const { middle } = arrowOf(area);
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
  function drawLabel(ctx, text, x, y) {
    ctx.font = "800 19px 'Bricolage Grotesque', 'Segoe UI', sans-serif";
    const width = ctx.measureText(text).width + 24;
    ctx.beginPath();
    ctx.roundRect(x - width / 2, y - 15, width, 30, 15);
    ctx.fillStyle = ACCENT;
    ctx.strokeStyle = EDGE_LINE;
    ctx.lineWidth = 3;
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#12301f';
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
