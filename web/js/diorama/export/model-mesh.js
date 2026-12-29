/**
 * model-mesh.js -- the whole stack as one 3D mesh (2026-12-28, CLAUDE.md decision 59).
 * Arithmetic only, no canvas, so it can be checked on its own.
 *
 * UNITY'S RULES, because TTS is Unity: 1 unit is 1 Unity unit, Y is up, every face
 * is wound to point outwards, and the vertex count decides the index size (16-bit up
 * to 65,535). The TTS guide's own advice for a model is under 25,000.
 *
 * ONE VERTEX BUFFER, TWO SURFACES. Everything seen from above carries the map; every
 * wall carries the texture `wall-texture.js` paints. Sharing the vertices is what
 * lets Unity load it as one mesh with two materials, which can then be its own
 * collider.
 *
 * TOPS ARE SEEN FROM ABOVE: a point's place in the picture is its place on the map.
 * So a slope meets the ground with the same pixels on both sides, and layers at the
 * same height cannot flicker, because they show the same picture.
 *
 * A HILL is a grid only where it slopes. Its flat middle is cut out and filled with
 * as few triangles as it needs, joined to the slope point for point.
 */

import { elevations } from '../model/elevation.js';
import { closestPointOnSegment, pointInPolygon, polygonBounds, signedArea } from '../model/shape.js';
import { normaliseModel, normaliseSurface } from '../model/surface.js';
import { triangulate } from './triangulate.js';

/** The board the layers stand on, in units. */
export const SLAB = 0.2;
/** What the TTS guide advises for one model. */
export const VERTEX_ADVICE = 25000;
/** Unity's default friction is 0.6, which lets go at about 31 degrees. */
export const SLIDE_DEGREES = 30;

const HILL_STEPS = 6;
/** A long, wide slope gets bigger squares rather than more than about this many points. */
const HILL_BUDGET = 3000;
/** How near the map's edge, in map pixels, counts as running off it. As in terraces.js. */
const MAP_EDGE = 10;
const FLAT = 1e-6;

/**
 * @returns {{positions: number[], normals: number[], uvs: number[], top: number[],
 *   walls: Array<Object>, report: Object}} `walls` have no triangles yet: the wall
 *   texture decides where each goes, then `addWalls` puts them in.
 */
export function buildModelMesh({ shapes: allShapes, source, model }) {
  const { width, heightScale } = normaliseModel(model);
  const unit = width / source.width;
  const mesh = { positions: [], normals: [], uvs: [], top: [], walls: [], unit, source };
  const shapes = allShapes.filter((shape) => shape.points.length >= 3);
  const heights = elevations(shapes);

  const board = [{ x: 0, y: 0 }, { x: source.width, y: 0 }, { x: source.width, y: source.height }, { x: 0, y: source.height }];
  const slab = { mesh, id: null, base: -SLAB, height: SLAB, side: 'plain', colour: null, slope: 0 };
  addFlat(slab, [board], () => 1, true);

  let steepest = { degrees: 0, id: null };
  for (const shape of shapes) {
    const at = heights.get(shape.id);
    const surface = normaliseSurface(shape.surface);
    const layer = {
      mesh,
      id: shape.id,
      base: at.base * heightScale,
      height: shape.height * heightScale,
      side: surface.side,
      colour: shape.border?.width > 0 ? shape.border.colour : null,
      slope: 0,
    };
    if (!(layer.height > 0)) continue;
    const rings = [shape.points, ...(shape.holes ?? [])].map(cleanRing).filter((ring) => ring.length >= 3);
    if (rings.length === 0) continue;
    // Only what is off the ground can be seen from underneath.
    const lifted = layer.base > FLAT;
    if (surface.top === 'hill') addHill(layer, rings, surface.width, source, lifted);
    else addFlat(layer, rings, surface.top === 'ramp' ? rampOf(layer, rings[0], surface.angle) : () => 1, lifted);
    if (layer.slope > steepest.degrees) steepest = { degrees: layer.slope, id: shape.id };
  }

  const tallest = Math.max(0, ...[...heights.values()].map((at) => at.top)) * heightScale;
  mesh.report = { width, depth: source.height * unit, height: tallest + SLAB, steepest, layers: shapes.length };
  return mesh;
}

/**
 * The walls' triangles, once each has its place in the wall texture.
 * @param {Array<{a: Object, b: Object, u0: number, u1: number, v0: number, v1: number}>} placed
 *   v0 is the texture row at the layer's top, v1 at its base.
 */
export function addWalls(mesh, placed) {
  const indices = [];
  for (const { wall, a, b, u0, u1, v0, v1 } of placed) {
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length === 0) continue;
    const normal = [(b.y - a.y) / length, 0, -(b.x - a.x) / length];
    const v = (z) => v1 + (v0 - v1) * ((z - wall.base) / wall.height);
    const corner = (p, z, u) => vertex(mesh, p, z, normal, [u, v(z)]);
    const low = [corner(a, wall.base, u0), corner(b, wall.base, u1)];
    const risen = [a.z - wall.base > FLAT, b.z - wall.base > FLAT];
    const a1 = risen[0] ? corner(a, a.z, u0) : low[0];
    const b1 = risen[1] ? corner(b, b.z, u1) : low[1];
    if (risen[1]) indices.push(low[0], b1, low[1]);
    if (risen[0]) indices.push(low[0], a1, b1);
  }
  mesh.wallIndices = indices;
  const vertices = mesh.positions.length / 3;
  Object.assign(mesh.report, { vertices, triangles: (mesh.top.length + indices.length) / 3 });
  return mesh;
}

// --- one layer ---------------------------------------------------------------

/** A flat top or a ramp: any height that is a plane needs no points but the outline's. */
function addFlat(layer, rings, rise, underside) {
  const { mesh } = layer;
  const points = rings.flat().map((p) => ({ ...p, z: layer.base + layer.height * rise(p) }));
  const triangles = triangulate(rings);
  if (triangles.length === 0) return;
  const [i, j, k] = triangles.reduce((best, t) => (areaOf(points, t) > areaOf(points, best) ? t : best));
  const normal = faceNormal(mesh, points[i], points[j], points[k]);
  const tops = points.map((p) => vertex(mesh, p, p.z, normal, mapUv(mesh, p)));
  for (const [a, b, c] of triangles) mesh.top.push(tops[a], tops[c], tops[b]);
  if (underside) addUnderside(layer, points, triangles);
  let start = 0;
  rings.forEach((ring, at) => {
    const own = points.slice(start, start + ring.length);
    start += ring.length;
    addWallRing(layer, signedArea(ring) > 0 === (at === 0) ? own : own.reverse());
  });
}

function rampOf(layer, outline, angle) {
  const dx = Math.cos((angle * Math.PI) / 180);
  const dy = Math.sin((angle * Math.PI) / 180);
  const along = outline.map((p) => p.x * dx + p.y * dy);
  const from = Math.min(...along);
  const run = Math.max(...along) - from;
  layer.slope = degrees(layer.height / (run * layer.mesh.unit));
  return (p) => Math.min(1, Math.max(0, (p.x * dx + p.y * dy - from) / run));
}

function addHill(layer, rings, wanted, source, underside) {
  const { mesh } = layer;
  const box = polygonBounds(rings[0]);
  const edges = rings.flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]]));
  // The map's own edge is not an edge of the hill: it runs on past it.
  const onEdge = (a, b, axis, limit) => Math.abs(a[axis] - limit) <= MAP_EDGE && Math.abs(b[axis] - limit) <= MAP_EDGE;
  const slopes = edges.filter(([a, b]) => !(onEdge(a, b, 'x', 0) || onEdge(a, b, 'x', source.width) || onEdge(a, b, 'y', 0) || onEdge(a, b, 'y', source.height)));
  const nearest = (p, list) => {
    let best = { distance: Infinity, point: p };
    for (const [a, b] of list) {
      const hit = closestPointOnSegment(p, a, b);
      if (hit.distance < best.distance) best = hit;
    }
    return best;
  };

  const around = edges.reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0);
  let run = Math.min(wanted, Math.max(box.width, box.height) / 2);
  const cell = Math.max(run / HILL_STEPS, Math.sqrt((around * run) / HILL_BUDGET), 1);
  const columns = Math.ceil(box.width / cell) + 1;
  const rows = Math.ceil(box.height / cell) + 1;
  const left = box.x - (columns * cell - box.width) / 2;
  const top = box.y - (rows * cell - box.height) / 2;
  const across = columns + 1;

  // Points inside stay on the grid; the ring just outside is pulled onto the outline.
  const grid = [];
  let deepest = 0;
  for (let y = 0; y <= rows; y += 1) {
    for (let x = 0; x <= columns; x += 1) {
      const p = { x: left + x * cell, y: top + y * cell };
      const inside = pointInPolygon(p, rings[0]) && !rings.slice(1).some((hole) => pointInPolygon(p, hole));
      if (inside) deepest = Math.max(deepest, slopes.length ? nearest(p, slopes).distance : Infinity);
      grid.push({ ...p, inside });
    }
  }
  if (deepest === 0) return addFlat(layer, rings, () => 1, underside);
  // Too narrow for the slope asked for: steeper, so it still reaches the height typed.
  run = Math.min(run, deepest);
  const cells = [];
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const corners = [y * across + x, y * across + x + 1, (y + 1) * across + x + 1, (y + 1) * across + x];
      if (corners.some((i) => grid[i].inside)) cells.push(corners);
    }
  }
  for (const i of new Set(cells.flat())) {
    const p = grid[i];
    if (!p.inside) Object.assign(p, nearest(p, edges).point);
    const t = Math.min(1, (slopes.length ? nearest(p, slopes).distance : Infinity) / run);
    p.flat = p.inside && t >= 1;
    p.z = layer.base + layer.height * ease(t);
  }

  const level = cells.filter((corners) => corners.every((i) => grid[i].flat));
  const sloped = cells.filter((corners) => !corners.every((i) => grid[i].flat));
  const triangles = level.length ? fillCells(level, grid) : [];
  for (const [a, b, c, d] of sloped) {
    // Cut each square along the diagonal that bends least.
    const pair = Math.abs(grid[a].z - grid[c].z) <= Math.abs(grid[b].z - grid[d].z) ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]];
    for (const triangle of pair) if (areaOf(grid, triangle) > cell * cell * 1e-4) triangles.push(triangle);
  }

  // Smooth shading: each point's normal is the average of the faces round it.
  const sums = new Map();
  for (const triangle of triangles) {
    const area = areaOf(grid, triangle);
    const normal = faceNormal(mesh, ...triangle.map((i) => grid[i]));
    // Slivers at the outline say nothing about where a mini could stand.
    if (normal[1] > 0 && area > cell * cell * 0.25) layer.slope = Math.max(layer.slope, degrees(Math.hypot(normal[0], normal[2]) / normal[1]));
    for (const i of triangle) {
      const sum = sums.get(i) ?? [0, 0, 0];
      normal.forEach((n, axis) => { sum[axis] += n * area; });
      sums.set(i, sum);
    }
  }
  const index = new Map();
  for (const [i, sum] of sums) {
    const length = Math.hypot(...sum);
    index.set(i, vertex(mesh, grid[i], grid[i].z, sum.map((n) => n / length), mapUv(mesh, grid[i])));
  }
  for (const [a, b, c] of triangles) mesh.top.push(index.get(a), index.get(c), index.get(b));
  if (underside) addUnderside(layer, grid, triangles);
  // A wall wherever it stops above its base: at the map's edge.
  for (const [a, b] of borderOf(triangles)) addWall(layer, grid[a], grid[b], grid[a].x + grid[a].y);
}

/** 0 to 1, straight but for a rounded foot and brow, so it is never much steeper than its average. */
function ease(t) {
  const round = 0.2;
  const slope = 1 / (1 - round);
  if (t < round) return (slope * t * t) / (2 * round);
  if (t > 1 - round) return 1 - (slope * (1 - t) ** 2) / (2 * round);
  return slope * (t - round / 2);
}

/** Grid squares as few triangles, keeping every point on their border. */
function fillCells(cells, grid) {
  const outgoing = new Map();
  const edges = new Map();
  cells.forEach((corners, cell) => corners.forEach((a, i) => edges.set(`${a},${corners[(i + 1) % 4]}`, { a, b: corners[(i + 1) % 4], cell })));
  for (const edge of edges.values()) {
    if (edges.has(`${edge.b},${edge.a}`)) continue;
    if (!outgoing.has(edge.a)) outgoing.set(edge.a, []);
    outgoing.get(edge.a).push(edge);
  }
  const outlines = [];
  const holes = [];
  for (const start of [...outgoing.values()].flat()) {
    if (start.used) continue;
    const loop = [];
    for (let edge = start; edge && !edge.used; ) {
      edge.used = true;
      loop.push(edge.a);
      const choices = (outgoing.get(edge.b) ?? []).filter((next) => !next.used);
      // Where two squares touch at a corner only, stay on the same square.
      edge = choices.find((next) => next.cell === edge.cell) ?? choices[0];
    }
    if (loop.length >= 3) (signedArea(loop.map((i) => grid[i])) > 0 ? outlines : holes).push(loop);
  }
  const owned = outlines.map(() => []);
  for (const hole of holes) {
    const owner = outlines.findIndex((outline) => {
      const own = new Set(outline);
      const probe = hole.find((i) => !own.has(i)) ?? hole[0];
      return pointInPolygon(grid[probe], outline.map((i) => grid[i]));
    });
    owned[Math.max(0, owner)].push(hole);
  }
  return outlines.flatMap((outline, at) => {
    const flat = [outline, ...owned[at]].flat();
    return triangulate([outline, ...owned[at]].map((loop) => loop.map((i) => grid[i]))).map((t) => t.map((i) => flat[i]));
  });
}

/** Directed edges with nothing on their other side. */
function borderOf(triangles) {
  const edges = new Map();
  for (const t of triangles) t.forEach((a, i) => edges.set(`${a},${t[(i + 1) % 3]}`, [a, t[(i + 1) % 3]]));
  return [...edges.values()].filter(([a, b]) => !edges.has(`${b},${a}`));
}

function addUnderside(layer, points, triangles) {
  const { mesh } = layer;
  const index = new Map();
  const at = (i) => {
    if (!index.has(i)) index.set(i, vertex(mesh, points[i], layer.base, [0, -1, 0], mapUv(mesh, points[i])));
    return index.get(i);
  };
  for (const [a, b, c] of triangles) mesh.top.push(at(a), at(b), at(c));
}

function addWallRing(layer, points) {
  let along = 0;
  points.forEach((a, i) => {
    const b = points[(i + 1) % points.length];
    addWall(layer, a, b, along);
    along += Math.hypot(b.x - a.x, b.y - a.y);
  });
}

function addWall(layer, a, b, along) {
  if (a.z - layer.base <= FLAT && b.z - layer.base <= FLAT) return;
  layer.mesh.walls.push({ a, b, along, base: layer.base, height: layer.height, side: layer.side, colour: layer.colour, id: layer.id });
}

// --- small things ------------------------------------------------------------

/** Map x is X, map y (down the map) is Z, height is Y. Centred, and standing on Y = 0. */
function vertex(mesh, p, z, normal, uv) {
  const { source, unit } = mesh;
  mesh.positions.push((p.x - source.width / 2) * unit, z + SLAB, (p.y - source.height / 2) * unit);
  mesh.normals.push(...normal);
  mesh.uvs.push(...uv);
  return mesh.positions.length / 3 - 1;
}

const mapUv = ({ source }, p) => [p.x / source.width, p.y / source.height];
const areaOf = (points, [a, b, c]) => (points[b].x - points[a].x) * (points[c].y - points[a].y) - (points[b].y - points[a].y) * (points[c].x - points[a].x);
const degrees = (slope) => (Math.atan(slope) * 180) / Math.PI;

/** The upward normal of a triangle of map points with a z in units. */
function faceNormal({ unit }, a, b, c) {
  const [ux, uy, uz] = [(b.x - a.x) * unit, b.z - a.z, (b.y - a.y) * unit];
  const [vx, vy, vz] = [(c.x - a.x) * unit, c.z - a.z, (c.y - a.y) * unit];
  const n = [vy * uz - vz * uy, vz * ux - vx * uz, vx * uy - vy * ux];
  const length = Math.hypot(...n) || 1;
  return n.map((value) => value / length);
}

/** Without repeated points, which have no direction and break the ear clipping. */
function cleanRing(ring) {
  return ring.filter((p, i) => {
    const before = ring[(i + ring.length - 1) % ring.length];
    return Math.hypot(p.x - before.x, p.y - before.y) > 0.01;
  });
}
