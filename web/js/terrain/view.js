/**
 * view.js -- the terrain on screen, in WebGL 2 (CLAUDE.md decision 60).
 *
 * ONE VIEW, NOT A MAP AND A PREVIEW. The camera is a real one looking straight down, so
 * sliding the map already shows its depth, and tilting is only turning that camera. You
 * can paint from any angle, because the pointer is followed into the scene (`pick`).
 *
 * The map is a fixed grid whose points the graphics card lifts by the height map, so a
 * stroke costs one small upload. A steep place shows rock instead of the picture: seen
 * from above, a cliff has only a few pixels of art, and stretched they look smeared.
 */

import { animate, isStill } from '../ui/motion.js';
import { GAIN, GREYER, KINDS, TILE, tileOf } from './rock.js';

const FIELD_OF_VIEW = 0.5;
const GRID_MAX = 1024;
const TEXTURE_MAX = 4096;
/** The board under the terrain, in units of height. */
const SLAB = 0.2;

const VERTEX = `#version 300 es
precision highp float;
uniform highp sampler2D heights;
uniform mat4 view; uniform vec2 map; uniform ivec2 grid; uniform float rise; uniform int skirt; uniform float slab;
out vec2 uv; out vec3 at; out float side;
void main() {
  ivec2 g; float foot = 0.0;
  if (skirt == 0) { g = ivec2(gl_VertexID % grid.x, gl_VertexID / grid.x); side = 0.0; }
  else {
    // Round the edge, a point at the top and one at the bottom of each step.
    int i = gl_VertexID / 2; foot = float(gl_VertexID % 2); side = 1.0;
    int w = grid.x - 1; int h = grid.y - 1; i = i % (2 * (w + h));
    if (i < w) g = ivec2(i, 0);
    else if (i < w + h) g = ivec2(w, i - w);
    else if (i < 2 * w + h) g = ivec2(2 * w + h - i, h);
    else g = ivec2(0, 2 * (w + h) - i);
  }
  uv = vec2(g) / vec2(grid - 1);
  vec2 size = vec2(textureSize(heights, 0));
  float y = textureLod(heights, (uv * (size - 1.0) + 0.5) / size, 0.0).r * rise;
  at = vec3(uv.x * map.x, mix(y, -slab, foot), uv.y * map.y);
  gl_Position = view * vec4(at, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv; in vec3 at; in float side;
uniform highp sampler2D heights; uniform sampler2D art; uniform sampler2D light; uniform sampler2D kinds; uniform sampler2D walls; uniform sampler2D roofs;
uniform mediump sampler2DArray tiles; uniform float across;
uniform vec2 map; uniform float rise; uniform float unit; uniform float overlay; uniform int style;
uniform vec4 brush; uniform int brushShape; uniform int plain;
uniform sampler2D room; uniform int hasRoom;
out vec4 colour;

const float greyer[3] = float[3](${KINDS.map((kind) => GREYER[kind].toFixed(2)).join(', ')});
vec3 band(float h) {
  float t = clamp(h / 10.0, 0.0, 1.0) * 4.0;
  vec3 c = mix(vec3(0.10, 0.24, 0.52), vec3(0.12, 0.60, 0.55), clamp(t, 0.0, 1.0));
  c = mix(c, vec3(0.93, 0.78, 0.25), clamp(t - 1.0, 0.0, 1.0));
  c = mix(c, vec3(0.86, 0.32, 0.18), clamp(t - 2.0, 0.0, 1.0));
  return mix(c, vec3(1.0, 0.94, 0.92), clamp(t - 3.0, 0.0, 1.0));
}
void main() {
  vec2 size = vec2(textureSize(heights, 0));
  vec2 step1 = 1.0 / size; vec2 st = (uv * (size - 1.0) + 0.5) / size;
  float h = texture(heights, st).r;
  vec2 cell = map / (size - 1.0);
  vec2 slope = vec2(texture(heights, st + vec2(step1.x, 0)).r - texture(heights, st - vec2(step1.x, 0)).r,
                    texture(heights, st + vec2(0, step1.y)).r - texture(heights, st - vec2(0, step1.y)).r) * rise / (2.0 * cell);
  vec3 normal = side > 0.5 ? normalize(cross(dFdx(at), dFdy(at))) : normalize(vec3(-slope.x, 1.0, -slope.y));
  float steep = max(side, smoothstep(1.1, 1.9, length(slope)));
  // Roofs, ramps and stairs show the map's own.
  // Only between four points of one, or its edge would run down the wall under it.
  ivec2 corner = min(ivec2(uv * (size - 1.0)), ivec2(size) - 2);
  bvec4 roofed = lessThan(abs(vec4(texelFetch(roofs, corner, 0).r, texelFetch(roofs, corner + ivec2(1, 0), 0).r, texelFetch(roofs, corner + ivec2(0, 1), 0).r, texelFetch(roofs, corner + 1, 0).r) * 255.0 - 1.0), vec4(0.5));
  if (side < 0.5 && all(roofed)) steep = 0.0;
  vec3 base = texture(art, uv).rgb;
  // To trace from, the picture as it was drawn, with no shadows of ours on it.
  float lit = plain == 1 ? 1.0 : texture(light, st).r * 1.5;
  if (steep > 0.0) {
    // The map's colour round here, or the wall's own, on what the ground above is made of.
    vec2 up = side > 0.5 ? vec2(0.0) : normalize(slope + vec2(1e-6)) * 2.0;
    ivec2 above = clamp(ivec2(uv * (size - 1.0) + up + 0.5), ivec2(0), ivec2(size) - 1);
    int kind = int(texelFetch(kinds, above, 0).r * 255.0 + 0.5) & 3;
    vec3 near = textureLod(art, uv, 6.0).rgb;
    vec4 wall = texelFetch(walls, above / 2, 0);
    if (wall.a > 0.0) near = wall.rgb;
    // One that was chosen is used as it is. A built wall with none, as while painting, is grey.
    float dull = wall.a == 0.0 ? (kind > 0 ? 1.0 : greyer[kind]) : wall.a < 0.9 ? 0.0 : greyer[kind];
    near = mix(near, vec3(dot(near, vec3(0.3, 0.59, 0.11))), dull);
    vec3 p = vec3(at.x, at.y + ${SLAB} * unit, at.z) / across / vec3(${TILE.wide.toFixed(1)}, ${TILE.tall.toFixed(1)}, ${TILE.wide.toFixed(1)});
    vec2 facing = pow(abs(normal.xz) + 1e-4, vec2(6.0));
    float rock = dot(vec2(texture(tiles, vec3(p.zy, kind)).r, texture(tiles, vec3(p.xy, kind)).r), facing) / (facing.x + facing.y) * ${GAIN};
    base = mix(base, near * rock * (0.82 + 0.3 * dot(normal, normalize(vec3(-0.5, 0.4, 0.6)))), steep);
    lit = mix(lit, max(lit, 0.72), steep);
  }
  vec3 c = base * lit;
  if (side < 0.5 && style > 0) {
    // A line at each whole height, on slopes only: a plateau at 3 is not one big line.
    float change = fwidth(h);
    float line = abs(fract(h + 0.5) - 0.5) / max(change, 0.0001);
    if (h > 0.02) c = mix(c, mix(band(h), c, 0.15), overlay * 0.9);
    c = mix(c, vec3(0.05), overlay * (1.0 - smoothstep(0.6, 1.6, line)) * step(0.5, h) * smoothstep(0.001, 0.004, change));
  }
  if (hasRoom == 1 && side < 0.5) c = mix(c, vec3(0.725, 0.878, 0.353), 0.4 * texture(room, st).r * (1.0 - steep));
  if (brush.z > 0.0 && side < 0.5) {
    vec2 d2 = abs(uv * map - brush.xy);
    float d = brushShape == 1 ? max(d2.x, d2.y) : length(d2);
    float px = max(length(fwidth(uv * map)), 0.0001);
    float rim = abs(d - brush.z) / px;
    c = mix(c, vec3(0.0), (1.0 - smoothstep(1.4, 2.4, rim)) * 0.7);
    c = mix(c, vec3(1.0), 1.0 - smoothstep(0.6, 1.4, rim));
    float inner = abs(d - brush.z * (1.0 - brush.w)) / px;
    if (brush.w > 0.02) c = mix(c, vec3(1.0), (1.0 - smoothstep(0.4, 1.2, inner)) * 0.45);
  }
  colour = vec4(c, 1.0);
}`;

const UNIFORMS = ['heights', 'art', 'light', 'kinds', 'walls', 'roofs', 'tiles', 'across', 'view', 'map', 'grid', 'rise', 'skirt', 'slab', 'unit', 'overlay', 'style', 'brush', 'brushShape', 'plain', 'room', 'hasRoom'];

export function createView(canvas, { onChange }) {
  const gl = canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  const program = link(gl);
  const at = Object.fromEntries(UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)]));
  const textures = ['heights', 'art', 'light', 'kinds', 'walls', 'roofs', 'tiles', 'room'].map(() => gl.createTexture());
  /** Made with the first map, so an empty tab opens at once. */
  let tiles = null;
  const empty = gl.createVertexArray();
  const indices = gl.createBuffer();
  const camera = { x: 0, y: 0, distance: 1000, tilt: 90, turn: 0 };
  let field = null;
  let grid = [2, 2];
  let count = 0;
  /** Map pixels to one unit of height, and 0 while the terrain is shown flat. */
  let unit = 100;
  /** Map pixels to one TTS unit along the ground, which the rock is measured in. */
  let across = 100;
  let raised = true;
  /** The room that is lit up. */
  let lit = null;
  let frame = null;

  const rise = () => (raised ? unit : 0);
  /** Stops the glide of the camera, and the ground that is still on its way up. */
  let stopGlide = () => {};
  let stopGrowing = () => {};
  /** The heights the graphics card has, which are behind the field while the ground is moving. */
  let shown = null;
  /** The rows that are not there yet. */
  let growing = null;

  function sendHeights({ top, bottom }) {
    const { cols } = field;
    use(0, gl.LINEAR);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, top, cols, bottom - top + 1, gl.RED, gl.FLOAT, shown.subarray(top * cols, (bottom + 1) * cols));
  }

  function use(index, filter) {
    gl.activeTexture(gl.TEXTURE0 + index);
    gl.bindTexture(gl.TEXTURE_2D, textures[index]);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  function place(patch) {
    Object.assign(camera, patch);
    const long = field ? Math.max(field.map.width, field.map.height) : 1000;
    camera.tilt = Math.min(90, Math.max(12, camera.tilt));
    // Never inside the highest ground.
    camera.distance = Math.min(long * 6, Math.max(long * 0.06 + (rise() * 10) / Math.sin((camera.tilt * Math.PI) / 180), camera.distance));
    if (field) {
      camera.x = Math.min(field.map.width, Math.max(0, camera.x));
      camera.y = Math.min(field.map.height, Math.max(0, camera.y));
    }
    frame = null;
    onChange();
  }

  const view = {
    camera,
    /** Whether the ground is still on its way up. */
    get growing() {
      return growing !== null;
    },
    get raised() {
      return raised;
    },
    setRaised(on) {
      raised = on;
      onChange();
    },
    setUnit(pixels, flat) {
      unit = pixels;
      across = flat;
      onChange();
    },

    setTerrain(next, image) {
      tiles ??= tileTexture(gl);
      field = next;
      const { width, height } = field.map;
      const small = Math.min(1, TEXTURE_MAX / Math.max(width, height), gl.getParameter(gl.MAX_TEXTURE_SIZE) / Math.max(width, height));
      const picture = document.createElement('canvas');
      Object.assign(picture, { width: Math.round(width * small), height: Math.round(height * small) });
      picture.getContext('2d').drawImage(image, 0, 0, picture.width, picture.height);
      use(1, gl.LINEAR_MIPMAP_LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
      gl.generateMipmap(gl.TEXTURE_2D);
      stopGrowing();
      growing = null;
      shown = field.heights.slice();
      use(0, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, field.cols, field.rows, 0, gl.RED, gl.FLOAT, field.heights);
      use(3, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, field.cols, field.rows, 0, gl.RED, gl.UNSIGNED_BYTE, field.kinds);
      use(5, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, field.cols, field.rows, 0, gl.RED, gl.UNSIGNED_BYTE, field.roofs);

      const share = Math.min(1, GRID_MAX / Math.max(field.cols, field.rows));
      grid = [Math.max(2, Math.round(field.cols * share)), Math.max(2, Math.round(field.rows * share))];
      const [w, h] = grid;
      const list = new Uint32Array((w - 1) * (h - 1) * 6);
      let i = 0;
      for (let row = 0; row < h - 1; row += 1) {
        for (let col = 0; col < w - 1; col += 1) {
          const a = row * w + col;
          list.set([a, a + w, a + 1, a + 1, a + w, a + w + 1], i);
          i += 6;
        }
      }
      count = list.length;
      gl.bindVertexArray(empty);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, list, gl.STATIC_DRAW);
      view.fit();
    },

    /** Sends the changed rows to the graphics card. */
    updateHeights(box, { grow = false } = {}) {
      if (!box) return;
      const { cols } = field;
      stopGrowing();
      // What was still moving is part of this too, or it would stay where it was stopped.
      const rows = growing ? { top: Math.min(box.top, growing.top), bottom: Math.max(box.bottom, growing.bottom) } : { top: box.top, bottom: box.bottom };
      growing = null;
      const [first, last] = [rows.top * cols, (rows.bottom + 1) * cols];
      if (grow && !isStill() && shown.subarray(first, last).some((height, i) => height !== field.heights[first + i])) {
        const from = shown.slice(first, last);
        growing = rows;
        stopGrowing = animate(420, (t) => {
          for (let i = first; i < last; i += 1) shown[i] = from[i - first] + (field.heights[i] - from[i - first]) * t;
          sendHeights(rows);
          if (t === 1) growing = null;
          onChange();
        });
      } else {
        shown.set(field.heights.subarray(first, last), first);
        sendHeights(rows);
      }
      use(3, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, box.top, cols, box.bottom - box.top + 1, gl.RED, gl.UNSIGNED_BYTE, field.kinds.subarray(box.top * cols, (box.bottom + 1) * cols));
      use(5, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, box.top, cols, box.bottom - box.top + 1, gl.RED, gl.UNSIGNED_BYTE, field.roofs.subarray(box.top * cols, (box.bottom + 1) * cols));
      onChange();
    },

    setLight({ width, height, data }) {
      use(2, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, data);
      onChange();
    },

    /** @param {?{rooms: Object, id: number}} next A room of `plan.rooms()`, or null for none. */
    setRoom(next) {
      if (next?.rooms === lit?.rooms && next?.id === lit?.id) return;
      lit = next;
      if (!next) return;
      const { label, box } = next.rooms;
      const mask = new Uint8Array(field.cols * field.rows);
      const width = box.right - box.left + 1;
      label.forEach((id, i) => {
        if (id === next.id) mask[(box.top + Math.floor(i / width)) * field.cols + box.left + (i % width)] = 255;
      });
      use(7, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, field.cols, field.rows, 0, gl.RED, gl.UNSIGNED_BYTE, mask);
    },

    /** From `wallColours`. */
    setWalls({ cols, rows, data }) {
      use(4, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, cols, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      onChange();
    },

    // --- the camera ------------------------------------------------------------

    look(patch) {
      stopGlide();
      place(patch);
    },
    /** Goes to where `change` puts the view, instead of jumping there. Any other move stops it. */
    glide(change) {
      stopGlide();
      const from = { ...camera };
      change();
      const to = { ...camera };
      to.turn = from.turn + ((((to.turn - from.turn) % 360) + 540) % 360) - 180;
      const step = (t) => {
        const now = Object.fromEntries(['x', 'y', 'tilt', 'turn'].map((key) => [key, from[key] + (to[key] - from[key]) * t]));
        place({ ...now, distance: from.distance * (to.distance / from.distance) ** t });
      };
      if (!isStill()) step(0);
      stopGlide = animate(420, step);
    },
    fit(patch = { tilt: 90, turn: 0 }) {
      const { width, height } = field.map;
      const shape = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      const tall = Math.max(height, width / shape) * 1.06;
      view.look({ x: width / 2, y: height / 2, distance: tall / 2 / Math.tan(FIELD_OF_VIEW / 2), ...patch });
    },
    /** Map pixels to one screen pixel, at the middle of the view. */
    scale: () => (2 * camera.distance * Math.tan(FIELD_OF_VIEW / 2)) / Math.max(1, canvas.clientHeight),
    /** Slides the ground with the pointer. */
    slide(dx, dy) {
      const scale = view.scale();
      const turn = (camera.turn * Math.PI) / 180;
      const [right, down] = [-dx * scale, (-dy * scale) / Math.max(0.35, Math.sin((camera.tilt * Math.PI) / 180))];
      view.look({ x: camera.x + right * Math.cos(turn) + down * Math.sin(turn), y: camera.y - right * Math.sin(turn) + down * Math.cos(turn) });
    },
    zoom(factor, sx, sy) {
      const before = view.pick(sx, sy);
      view.look({ distance: camera.distance * factor });
      const after = view.pick(sx, sy);
      if (before && after) view.look({ x: camera.x + before.x - after.x, y: camera.y + before.y - after.y });
    },

    /** The map pixel under a point of the screen, on the ground as it is raised. */
    pick(sx, sy, heights = field?.heights) {
      if (!field) return null;
      const { eye, ray } = rayAt(sx, sy);
      if (ray[1] >= -1e-6) return null;
      const point = (t) => eye.map((value, i) => value + ray[i] * t);
      const under = (t) => {
        const [x, y, z] = point(t);
        return x >= 0 && z >= 0 && x <= field.map.width && z <= field.map.height && field.at(x, z, heights) * rise() >= y;
      };
      const ground = -eye[1] / ray[1];
      let found = ground;
      if (rise() > 0) {
        const start = Math.max(0, (rise() * 10 - eye[1]) / ray[1]);
        const steps = Math.min(600, Math.ceil((Math.hypot(ray[0], ray[2]) * (ground - start)) / field.cell) + 1);
        for (let step = 0; step <= steps; step += 1) {
          const t = start + ((ground - start) * step) / steps;
          if (!under(t)) continue;
          let [out, into] = [Math.max(start, t - (ground - start) / steps), t];
          for (let i = 0; i < 8; i += 1) {
            const middle = (out + into) / 2;
            if (under(middle)) into = middle;
            else out = middle;
          }
          found = into;
          break;
        }
      }
      const [x, , y] = point(found);
      return { x, y, inside: x >= 0 && y >= 0 && x <= field.map.width && y <= field.map.height };
    },

    /** The map pixel under a point of the screen on one level, as if the ground were flat there. */
    pickAt(sx, sy, height) {
      const { eye, ray } = rayAt(sx, sy);
      if (ray[1] >= -1e-6) return null;
      const t = (height * rise() - eye[1]) / ray[1];
      return { x: eye[0] + ray[0] * t, y: eye[2] + ray[2] * t };
    },

    /** Where a map pixel is on the screen, at the ground's height there. */
    project(x, y, height = field.at(x, y)) {
      const m = matrix();
      const p = [x, height * rise(), y, 1];
      const [cx, cy, , w] = [0, 1, 2, 3].map((row) => m[row] * p[0] + m[4 + row] * p[1] + m[8 + row] * p[2] + m[12 + row]);
      return w <= 0 ? null : { x: ((cx / w + 1) / 2) * canvas.clientWidth, y: ((1 - cy / w) / 2) * canvas.clientHeight };
    },

    draw({ overlay, style, brush, plain = false }) {
      const ratio = window.devicePixelRatio || 1;
      const [width, height] = [Math.max(1, Math.round(canvas.clientWidth * ratio)), Math.max(1, Math.round(canvas.clientHeight * ratio))];
      if (canvas.width !== width || canvas.height !== height) {
        Object.assign(canvas, { width, height });
        frame = null;
      }
      gl.viewport(0, 0, width, height);
      gl.clearColor(0.055, 0.059, 0.078, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!field) return;
      gl.enable(gl.DEPTH_TEST);
      gl.useProgram(program);
      gl.bindVertexArray(empty);
      textures.forEach((texture, i) => {
        if (i === 6) return; // the tiles, which are another sort of texture
        gl.activeTexture(gl.TEXTURE0 + i);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform1i(at[['heights', 'art', 'light', 'kinds', 'walls', 'roofs', 'tiles', 'room'][i]], i);
      });
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tiles);
      gl.uniform1i(at.tiles, 6);
      gl.uniform1f(at.across, across);
      gl.uniformMatrix4fv(at.view, false, matrix());
      gl.uniform2f(at.map, field.map.width, field.map.height);
      gl.uniform2i(at.grid, ...grid);
      gl.uniform1f(at.rise, rise());
      gl.uniform1f(at.unit, unit);
      gl.uniform1f(at.slab, SLAB * unit);
      gl.uniform1f(at.overlay, overlay);
      gl.uniform1i(at.style, style);
      gl.uniform4f(at.brush, ...(brush ? [brush.x, brush.y, brush.radius, brush.fade] : [0, 0, 0, 0]));
      gl.uniform1i(at.brushShape, brush?.square ? 1 : 0);
      gl.uniform1i(at.plain, plain ? 1 : 0);
      gl.uniform1i(at.hasRoom, lit ? 1 : 0);
      gl.uniform1i(at.skirt, 0);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
      gl.uniform1i(at.skirt, 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, (2 * (grid[0] - 1 + grid[1] - 1) + 1) * 2);
    },
    /** The whole map raised, as a canvas of its own. The view has to be drawn again after it. */
    picture() {
      const before = [{ ...camera }, raised, lit];
      const { width, height } = field.map;
      const shape = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      // So close that the map fills the picture, and its corners are cut off.
      const tall = Math.max(height, width / Math.min(shape, 1.25)) * 0.58;
      [raised, lit, frame] = [true, null, null];
      Object.assign(camera, { x: width / 2, y: height / 2, tilt: 42, turn: -24, distance: tall / 2 / Math.tan(FIELD_OF_VIEW / 2) });
      view.draw({ overlay: 0, style: 0, brush: null });
      const copy = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height });
      copy.getContext('2d').drawImage(canvas, 0, 0);
      Object.assign(camera, before[0]);
      [raised, lit, frame] = [before[1], before[2], null];
      return copy;
    },
    error: () => gl.getError(),
  };

  function rayAt(sx, sy) {
    const { eye, right, up, forward } = basis();
    const half = Math.tan(FIELD_OF_VIEW / 2);
    const [px, py] = [((sx / canvas.clientWidth) * 2 - 1) * half * (canvas.clientWidth / canvas.clientHeight), (1 - (sy / canvas.clientHeight) * 2) * half];
    const ray = forward.map((value, i) => value + right[i] * px + up[i] * py);
    return { eye, ray };
  }

  function basis() {
    const [tilt, turn] = [(camera.tilt * Math.PI) / 180, (camera.turn * Math.PI) / 180];
    const back = [Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), Math.cos(turn) * Math.cos(tilt)];
    const forward = back.map((value) => -value);
    const right = [Math.cos(turn), 0, -Math.sin(turn)];
    const up = [right[1] * forward[2] - right[2] * forward[1], right[2] * forward[0] - right[0] * forward[2], right[0] * forward[1] - right[1] * forward[0]];
    return { eye: [camera.x + back[0] * camera.distance, back[1] * camera.distance, camera.y + back[2] * camera.distance], right, up, forward };
  }

  function matrix() {
    if (frame) return frame;
    const { eye, right, up, forward } = basis();
    const zoom = 1 / Math.tan(FIELD_OF_VIEW / 2);
    const wide = zoom / (canvas.clientWidth / Math.max(1, canvas.clientHeight));
    const [near, far] = [camera.distance * 0.02, camera.distance + Math.max(field.map.width, field.map.height) * 4];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const rows = [right.map((v) => v * wide), up.map((v) => v * zoom), forward.map((v) => (v * (far + near)) / (far - near)), forward];
    const moves = [-dot(right, eye) * wide, -dot(up, eye) * zoom, (-dot(forward, eye) * (far + near) - 2 * far * near) / (far - near), -dot(forward, eye)];
    const m = new Float32Array(16);
    rows.forEach((row, r) => {
      row.forEach((value, c) => (m[c * 4 + r] = value));
      m[12 + r] = moves[r];
    });
    // Only kept while the canvas is the size it was worked out for.
    frame = m;
    return m;
  }

  return view;
}

/** What cliffs are made of, a layer for each kind. */
function tileTexture(gl) {
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE6);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, TILE.width, TILE.height, KINDS.length, 0, gl.RED, gl.UNSIGNED_BYTE, null);
  KINDS.forEach((kind, i) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, TILE.width, TILE.height, 1, gl.RED, gl.UNSIGNED_BYTE, tileOf(kind)));
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  const sharper = gl.getExtension('EXT_texture_filter_anisotropic');
  if (sharper) gl.texParameteri(gl.TEXTURE_2D_ARRAY, sharper.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  return texture;
}

function link(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  return program;
}
