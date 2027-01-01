/**
 * model.js -- the terrain as one 3D model for TTS (CLAUDE.md decision 60). The same kind
 * of mesh the Diorama saves (decision 59), so the same viewer and .glb writer take it:
 * Y up, 1 unit is 1 Unity unit, standing on 0, one set of points, two materials.
 *
 * WHERE IT IS STEEP IT GETS ROCK, not the picture. From above a cliff is a few pixels
 * wide, and stretched down its face they are streaks. The rock is one picture that
 * repeats sideways, in a few rows, each one kind of side (rock.js) in one of the map's own
 * colours near its cliffs. Height is height in the picture too, so beds run level round one.
 */

import { VERTEX_ADVICE } from '../diorama/export/model-mesh.js';
import { normaliseModel } from '../diorama/model/surface.js';
import { LIGHT_ONE, lightTerrain } from './light.js';
import { GAIN, GREYER, KINDS, TILE, kindIn, tileOf } from './rock.js';
import { simplify } from './simplify.js';
import { CHOSEN, wallColours } from './walls.js';

const SLAB = 0.2;
/** Off by more than this, in units of height, a wall has a gap or a slab in it that shows. */
const BROKEN = 0.1;
/** A cliff smaller than this part of what is round it is a sliver, and does as those do. */
const SLIVER = 0.15;
/** Rise over run from which a triangle is a cliff: about 58 degrees. */
const STEEP = 1.6;
/** A drop at the edge of a roof or a ramp smaller than this is no wall. */
const EAVES = 0.3;
/** How many rows the rock can have, shared by the kinds and colours there are. */
const ROWS = 8;
/** Pixels to a row of the rock. */
const ROW = 512;
const TEXTURE_MAX = 4096;

export const DETAIL = Object.freeze({ min: 2000, max: 24000, default: 12000 });

export function buildTerrainModel({ field, source, model, light, points = DETAIL.default }) {
  const { width, heightScale } = normaliseModel(model);
  const unit = width / source.width;
  // Cliffs and the edge need points of their own, so aim lower until it all fits.
  let mesh = null;
  let most = points;
  for (let limit = Math.round(points * 0.75); ;) {
    const flat = simplify(field, { limit, tolerance: 0.015 });
    mesh = raise(flat, { field, source, unit, heightScale });
    const fits = mesh.positions.length / 3 <= most;
    // A map with many walls gets more than was asked for, or they come out broken.
    if (flat.error > BROKEN && most < DETAIL.max) {
      most = Math.min(DETAIL.max, most * 1.5);
      limit = Math.round(most * 0.75);
    } else if (fits || limit < 200) break;
    else limit = Math.round(limit * 0.8);
  }
  const vertices = mesh.positions.length / 3;
  mesh.report = {
    width,
    depth: source.height * unit,
    height: mesh.tallest + SLAB,
    // Cliffs are meant to be steep; nothing here to warn about.
    steepest: { degrees: 0, id: null },
    vertices,
    triangles: (mesh.top.length + mesh.wallIndices.length) / 3,
  };
  return { mesh, top: paintTop(source, lightTerrain(field, (heightScale / unit), light)), walls: paintRock(mesh.rows, mesh.tallest + SLAB), report: mesh.report, overAdvice: vertices > VERTEX_ADVICE };
}

function raise({ points, triangles }, { field, source, unit, heightScale }) {
  const mesh = { positions: [], normals: [], uvs: [], top: [], wallIndices: [], unit, source, tallest: 0, rows: [], repeats: true };
  const [across, down] = [(field.map.width * unit) / (field.cols - 1), (field.map.height * unit) / (field.rows - 1)];
  const [halfWidth, halfDepth] = [(field.map.width * unit) / 2, (field.map.height * unit) / 2];
  const place = (i) => {
    const [col, row] = [points[i * 2], points[i * 2 + 1]];
    return [col * across - halfWidth, field.heights[row * field.cols + col] * heightScale + SLAB, row * down - halfDepth];
  };
  const pointAt = (i) => points[i * 2 + 1] * field.cols + points[i * 2];
  const places = Array.from({ length: points.length / 2 }, (_, i) => place(i));
  mesh.tallest = places.reduce((max, p) => Math.max(max, p[1] - SLAB), 0);
  const full = mesh.tallest + SLAB;

  const made = new Map();
  const vertex = (key, position, uv) => {
    if (!made.has(key)) {
      made.set(key, mesh.positions.length / 3);
      mesh.positions.push(...position);
      mesh.normals.push(0, 0, 0);
      mesh.uvs.push(...uv);
    }
    return made.get(key);
  };
  /** Adds a face, and its lean to the points it shares. */
  const face = (list, corners) => {
    const [a, b, c] = corners.map((i) => mesh.positions.slice(i * 3, i * 3 + 3));
    const n = cross(sub(b, a), sub(c, a));
    for (const i of corners) n.forEach((value, axis) => (mesh.normals[i * 3 + axis] += value));
    list.push(...corners);
  };

  const colours = nearColours(source);
  const steep = [];
  /** Roofs, ramps and stairs keep the map's own art however steep they are, and so does the strip along their edge. */
  const onRoof = (corners) => {
    const under = corners.filter((i) => field.roofs[pointAt(i)] === 1).length;
    if (under === 3) return true;
    const tall = corners.map((i) => places[i][1]);
    return under > 0 && Math.max(...tall) - Math.min(...tall) < EAVES * heightScale;
  };
  for (let t = 0; t < triangles.length; t += 3) {
    let corners = [triangles[t], triangles[t + 1], triangles[t + 2]];
    let n = cross(sub(places[corners[1]], places[corners[0]]), sub(places[corners[2]], places[corners[0]]));
    if (n[1] < 0) {
      corners = [corners[0], corners[2], corners[1]];
      n = n.map((value) => -value);
    }
    if (Math.hypot(n[0], n[2]) > STEEP * n[1] && !onRoof(corners)) steep.push({ corners, n });
    else {
      face(mesh.top, corners.map((i) => vertex(`t${i}`, places[i], [points[i * 2] / (field.cols - 1), points[i * 2 + 1] / (field.rows - 1)])));
    }
  }

  // The sides of the board, from the ground at the map's edge to the bottom.
  const rim = [];
  for (const [axis, value] of [[1, 0], [0, field.cols - 1], [1, field.rows - 1], [0, 0]]) {
    const line = [];
    for (let i = 0; i < points.length / 2; i += 1) if (points[i * 2 + axis] === value) line.push(i);
    rim.push({ axis, value, line: line.sort((a, b) => points[a * 2 + 1 - axis] - points[b * 2 + 1 - axis]) });
  }

  const colourAt = (p, kind) => colours((p[0] + halfWidth) / (halfWidth * 2), (p[2] + halfDepth) / (halfDepth * 2), GREYER[KINDS[kind]]);
  const middle = (corners) => [0, 1, 2].map((axis) => corners.reduce((sum, i) => sum + places[i][axis], 0) / corners.length);
  /** A cliff is made of what the ground is, two points in from its highest corner. */
  const above = ({ corners, n }) => {
    const top = corners.reduce((best, i) => (places[i][1] > places[best][1] ? i : best));
    const long = Math.hypot(n[0], n[2]);
    const at = (value, most) => Math.min(most, Math.max(0, Math.round(value)));
    return at(points[top * 2 + 1] - (n[2] / long) * 2, field.rows - 1) * field.cols + at(points[top * 2] - (n[0] / long) * 2, field.cols - 1);
  };
  // A sliver can lean any way, and would get a strip of another rock than the wall it is in.
  const leans = new Map();
  for (const { corners, n } of steep) for (const i of corners) leans.set(i, (leans.get(i) ?? [0, 0, 0]).map((sum, axis) => sum + n[axis]));
  for (const cliff of steep) {
    const round = [0, 1, 2].map((axis) => cliff.corners.reduce((sum, i) => sum + leans.get(i)[axis], 0));
    if (Math.hypot(...cliff.n) < Math.hypot(...round) * SLIVER) cliff.n = round;
  }
  const walls = wallColours(field, source);
  /** The kind and colour of a cliff at `place` with this point of the grid above it. */
  const sideFrom = (point, place) => {
    const kind = kindIn(field.kinds[point]);
    const at = ((point / field.cols) >> 1) * walls.cols + ((point % field.cols) >> 1);
    const [r, g, b, there] = walls.data.subarray(at * 4, at * 4 + 4);
    // Rock with no colour of its own is part of the ground. A wall gets one from the others.
    if (!there) return { kind, colour: kind ? null : colourAt(place, kind) };
    const grey = r * 0.3 + g * 0.59 + b * 0.11;
    const greyer = there === CHOSEN ? 0 : GREYER[KINDS[kind]];
    return { kind, colour: [r, g, b].map((value) => value * (1 - greyer) + grey * greyer) };
  };
  for (const cliff of steep) {
    Object.assign(cliff, sideFrom(above(cliff), middle(cliff.corners)));
  }
  const rims = rim.flatMap(({ line, axis, value }) => line.slice(1).map((b, i) => ({ a: line[i], b, axis, value, ...sideFrom(pointAt(line[i]), middle([line[i], b])) })));
  mesh.rows = chooseRows([...steep, ...rims], ({ corners, a, b }) => middle(corners ?? [a, b]), colourAt);
  const rowOf = ({ kind, colour }) => mesh.rows.reduce((best, row, i) => (row.kind === kind && (mesh.rows[best].kind !== kind || (colour && far(row.tint, colour) < far(mesh.rows[best].tint, colour))) ? i : best), 0);
  // Just inside its row, so the one next to it never shows.
  const rockUv = (p, sideways, row) => [(p[sideways] + (sideways ? halfDepth : halfWidth)) / TILE.wide, (row + 0.99 - 0.98 * (p[1] / full)) / pictureRows(mesh.rows)];

  for (const cliff of steep) {
    const { corners, n } = cliff;
    const sideways = Math.abs(n[0]) > Math.abs(n[2]) ? 2 : 0;
    const row = rowOf(cliff);
    face(mesh.wallIndices, corners.map((i) => vertex(`c${i}/${sideways}/${row}`, places[i], rockUv(places[i], sideways, row))));
  }
  for (const edge of rims) {
    const { a, b, axis, value } = edge;
    const row = rowOf(edge);
    const sideways = axis === 1 ? 0 : 2;
    const foot = (i) => [places[i][0], 0, places[i][2]];
    const [topA, topB, lowA, lowB] = [
      vertex(`r${axis}${value}/${a}/${row}`, places[a], rockUv(places[a], sideways, row)),
      vertex(`r${axis}${value}/${b}/${row}`, places[b], rockUv(places[b], sideways, row)),
      vertex(`f${axis}${value}/${a}/${row}`, foot(a), rockUv(foot(a), sideways, row)),
      vertex(`f${axis}${value}/${b}/${row}`, foot(b), rockUv(foot(b), sideways, row)),
    ];
    // Along the back and the right-hand side the outside is the other way round.
    const flip = (axis === 1) === (value === 0);
    const quad = [[topA, lowA, lowB], [topA, lowB, topB]];
    for (const corners of quad) face(mesh.wallIndices, flip ? [corners[0], corners[2], corners[1]] : corners);
  }
  const under = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z], i) => vertex(`u${i}`, [x * halfWidth, 0, z * halfDepth], rockUv([x * halfWidth, 0, z * halfDepth], 0, 0)));
  face(mesh.wallIndices, [under[0], under[1], under[2]]);
  face(mesh.wallIndices, [under[0], under[2], under[3]]);

  for (let i = 0; i < mesh.normals.length; i += 3) {
    const size = Math.hypot(mesh.normals[i], mesh.normals[i + 1], mesh.normals[i + 2]) || 1;
    for (let axis = 0; axis < 3; axis += 1) mesh.normals[i + axis] /= size;
  }
  return mesh;
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const far = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/**
 * The map's colours, evened out over a wide area and half way to grey, for the rock. Wide,
 * and never far from the map's average, because each triangle gets ONE of four tints: next
 * to each other, two very different ones look like a wall of patches.
 */
function nearColours(source) {
  const small = document.createElement('canvas');
  Object.assign(small, { width: 10, height: Math.max(1, Math.round((10 * source.height) / source.width)) });
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source.image, 0, 0, small.width, small.height);
  const { data, width, height } = ctx.getImageData(0, 0, small.width, small.height);
  const average = [0, 1, 2].map((c) => data.reduce((sum, value, i) => sum + (i % 4 === c ? value : 0), 0) / (width * height));
  return (u, v, greyer) => {
    const i = (Math.min(height - 1, Math.max(0, Math.floor(v * height))) * width + Math.min(width - 1, Math.max(0, Math.floor(u * width)))) * 4;
    const grey = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
    return [0, 1, 2].map((c) => (data[i + c] * (1 - greyer) + average[c] * (1 - greyer)) / 2 + grey * greyer);
  };
}

/**
 * The rows to paint: the commonest colour of each kind, then whichever would be missed most.
 * Never an average of two, which would be the colour of neither building.
 */
function chooseRows(cliffs, middleOf, colourAt) {
  const uses = new Map();
  for (const { kind, colour } of cliffs) {
    if (!colour) continue;
    const key = `${kind}/${colour.map(Math.round)}`;
    uses.set(key, { kind, tint: colour, times: (uses.get(key)?.times ?? 0) + 1 });
  }
  // A kind that has no colour anywhere takes the map's, all grey.
  for (const cliff of cliffs) {
    const { kind } = cliff;
    if ([...uses.values()].some((use) => use.kind === kind)) continue;
    const [r, g, b] = colourAt(middleOf(cliff), kind);
    uses.set(`${kind}`, { kind, tint: Array(3).fill(r * 0.3 + g * 0.59 + b * 0.11), times: 1 });
  }
  const all = [...uses.values()].sort((a, b) => b.times - a.times);
  const rows = all.filter((use, i) => all.findIndex(({ kind }) => kind === use.kind) === i);
  const missed = (use) => use.times * Math.min(...rows.filter(({ kind }) => kind === use.kind).map(({ tint }) => far(tint, use.tint)));
  while (rows.length < ROWS) {
    const next = all.reduce((best, use) => (missed(use) > missed(best) ? use : best), all[0]);
    if (!next || missed(next) < 1) break;
    rows.push(next);
  }
  return rows.map(({ kind, tint }) => ({ kind, tint }));
}

/** Rows in the picture: a power of two of them, which old graphics cards want for a repeat. */
const pictureRows = (rows) => 2 ** Math.ceil(Math.log2(rows.length));

/** The sides, a row for each kind and colour. Each repeats sideways, and up as often as it is tall. */
function paintRock(rows, full) {
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width: TILE.width, height: ROW * pictureRows(rows) });
  const ctx = canvas.getContext('2d');
  rows.forEach(({ kind, tint }, row) => {
    const tile = document.createElement('canvas');
    Object.assign(tile, { width: TILE.width, height: TILE.height });
    const tileCtx = tile.getContext('2d');
    const image = tileCtx.createImageData(TILE.width, TILE.height);
    tileOf(KINDS[kind]).forEach((value, i) => {
      // Its foot is the tile's first row and the picture's last.
      const at = ((TILE.height - 1 - Math.floor(i / TILE.width)) * TILE.width + (i % TILE.width)) * 4;
      for (let c = 0; c < 3; c += 1) image.data[at + c] = tint[c] * (value / 255) * GAIN;
      image.data[at + 3] = 255;
    });
    tileCtx.putImageData(image, 0, 0);
    const pattern = ctx.createPattern(tile, 'repeat');
    // The same place `rockUv` looks for a height of 0, and the same stretch.
    pattern.setTransform(new DOMMatrix([1, 0, 0, (ROW * 0.98 * TILE.tall) / full / TILE.height, 0, (row + 0.99) * ROW]));
    ctx.fillStyle = pattern;
    ctx.fillRect(0, row * ROW, canvas.width, ROW);
  });
  return canvas;
}

/** The map from above with the terrain's light painted into it. */
function paintTop(source, { width, height, data }) {
  const scale = Math.min(1, TEXTURE_MAX / Math.max(source.width, source.height));
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width: Math.round(source.width * scale), height: Math.round(source.height * scale) });
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source.image, 0, 0, canvas.width, canvas.height);
  if (data.every((value) => value === LIGHT_ONE)) return canvas;
  // Darker by multiplying, lighter by dodging: two passes, one picture each.
  for (const [mode, value] of [['multiply', (v) => Math.min(1, v)], ['color-dodge', (v) => (v > 1 ? 1 - 1 / v : 0)]]) {
    const shade = document.createElement('canvas');
    Object.assign(shade, { width, height });
    const shadeCtx = shade.getContext('2d');
    const image = shadeCtx.createImageData(width, height);
    for (let i = 0; i < data.length; i += 1) {
      image.data.fill(value(data[i] / LIGHT_ONE) * 255, i * 4, i * 4 + 3);
      image.data[i * 4 + 3] = 255;
    }
    shadeCtx.putImageData(image, 0, 0);
    ctx.globalCompositeOperation = mode;
    ctx.drawImage(shade, 0, 0, canvas.width, canvas.height);
  }
  ctx.globalCompositeOperation = 'source-over';
  return canvas;
}
