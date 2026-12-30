/**
 * preview-3d.js -- the stack as it will stand in TTS, to look round before
 * exporting (2026-12-28, docs/diorama-maker.md D5, CLAUDE.md decision 56).
 *
 * VERIFICATION, NOT A RENDERER: it answers "is the stack right?" -- a layer at the
 * wrong height, a step inverted, a wall floating. So the textures are the very
 * canvases the exporter writes, and there is no lighting beyond a fixed tone per
 * wall so that corners read.
 *
 * NO TRIANGULATION. A layer's top is one flat rectangle carrying the exported PNG,
 * and the transparent part is discarded, which is how the alpha outline becomes a
 * shape for free, holes included. Its sides are one quad per polygon edge, coloured
 * from the layer's own edge pixels, as TTS colours them.
 *
 * HOW TALL HEIGHTS LOOK IS A SLIDER, because it is not knowable here: a height is in
 * TTS units and the map's size in TTS depends on how the token was scaled.
 *
 * TWO THINGS TO LOOK AT (decision 59): `open()` shows the stack of PNG layers as TTS
 * builds it from tokens; `open({ model: true })` shows the 3D model, at its real
 * proportions, with its size and a button to save it.
 */

import { el } from '../../ui/dom.js';
import { button, createSync, note as line, roundButton, setText, slider } from '../../ui/parts.js';
import { createSendButton } from '../../ui/send-button.js';
import { openExportFolder } from '../export/export-destination.js';
import { elevations } from '../model/elevation.js';
import { polygonBounds } from '../model/shape.js';
import { MODEL_LIMITS } from '../model/surface.js';
import { SLIDE_DEGREES, VERTEX_ADVICE } from '../export/model-mesh.js';

const TEXTURE_MAX = 2048;
const DEFAULT_TALLEST = 14; // the tallest top, as a percentage of the map's longer side
const FIELD_OF_VIEW = 0.65;

const VERTEX = `#version 300 es
in vec3 at; in vec2 uv; in float tone;
uniform mat4 view; uniform float rise;
out vec2 vUv; out float vTone;
void main() { vUv = uv; vTone = tone; gl_Position = view * vec4(at.x, at.y, at.z * rise, 1.0); }`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec2 vUv; in float vTone;
uniform sampler2D art;
out vec4 colour;
void main() {
  vec4 texel = texture(art, vUv);
  if (texel.a < 0.5) discard;
  colour = vec4(texel.rgb / texel.a * vTone, 1.0);
}`;

/**
 * @param {Object} options
 * @param {() => Object} options.getSource
 * @param {() => Array<Object>} options.getShapes Bottom of the stack first.
 * @param {(shape: Object) => HTMLCanvasElement} options.renderLayer The exported PNG of a whole layer.
 * @param {() => HTMLCanvasElement} options.renderGround
 */
export function createPreview3d({ host, getSource, getShapes, renderLayer, renderGround, buildModel, getModelSettings, setModelSettings, saveModel, sendModel, modelControls = () => [] }) {
  let current = null;

  async function open({ model = false } = {}) {
    if (current || !getSource()) return false;
    const returnFocus = document.activeElement;
    const canvas = el('canvas', { class: 'preview3d-canvas', tabindex: 0, 'aria-label': 'The stack in 3D. Drag to turn it.' });
    const note = el('p', { class: 'note', id: 'preview3d-note', text: 'Building the stack…' });
    const { watch, update } = createSync();
    let tallness = DEFAULT_TALLEST;
    const number = (label, id, key, min, max, step, unit, title) => slider({ watch, label, id, min, max, step, unit, title, read: () => getModelSettings()[key], write: (value) => setModelSettings({ [key]: value }), done: () => rebuild() });
    const saveButton = model && button({ id: 'model-save', icon: 'solid', text: 'Save the file', disabled: true, onClick: () => save() });
    let savedIn = null;
    const folderButton = model && button({ id: 'model-folder', line: 'open', text: 'Open the folder', hidden: true, onClick: async () => {
      const opened = await openExportFolder(savedIn);
      if (!opened.ok) say(`The folder did not open: ${opened.error}`, true);
    } });
    const say = (text, isProblem) => {
      note.classList.toggle('is-problem', isProblem);
      note.textContent = text;
    };
    const sendButton = model && createSendButton({ id: 'model-send', disabled: true, send: (to) => sendModel(built, to), say });
    const overlay = el(
      'div',
      { class: 'preview3d', role: 'dialog', 'aria-modal': 'true', 'aria-label': model ? '3D model' : '3D preview' },
      canvas,
      el('div', { class: 'floating preview3d-panel' },
        el('div', { class: 'head' }, el('div', { class: 'head-text' }, el('h2', { class: 'title', text: model ? 'One 3D model' : 'In 3D' }), line(model ? 'A .glb file with the picture inside it' : 'How the layers will stand on the table')), roundButton({ line: 'close', label: 'Close', id: 'preview3d-close', onClick: close })),
        el('div', { class: 'body' },
          model
            ? [
                number('Width', 'model-width', 'width', MODEL_LIMITS.minWidth, Math.min(200, MODEL_LIMITS.maxWidth), 1, '', 'How wide the map is next to its heights: more makes the hills lower. Scale it on the table in TTS, and it keeps that size when you send it again.'),
                number('Taller or flatter', 'model-height-scale', 'heightScale', MODEL_LIMITS.minScale, 5, 0.1, '×', 'At 1, a height of 1 is one TTS unit tall.'),
                ...modelControls({ watch, rebuild: () => rebuild() }),
              ]
            : [slider({ watch, label: 'Height', id: 'preview3d-rise', title: 'How tall it looks in TTS depends on the size you scaled the map to. Set it to match.', min: 2, max: 50, read: () => tallness, write: (value) => { tallness = value; draw(); } })],
          note,
          sendButton,
          saveButton,
          folderButton,
          el('div', { class: 'row' },
            button({ id: 'preview3d-top', text: 'From above', onClick: () => look({ turn: 0, tilt: 1.55 }) }),
            button({ id: 'preview3d-reset', text: 'Reset view', onClick: () => look(START) })))),
    );
    // After any control has done its own work, all of them show what there is now.
    for (const kind of ['input', 'change', 'click', 'keydown']) overlay.addEventListener(kind, update);
    host.append(overlay);

    const gl = canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true });
    if (!gl) {
      note.textContent = 'This PC does not offer 3D graphics (WebGL 2), so the stack cannot be shown.';
      current = { overlay, close: () => {}, returnFocus };
      return false;
    }

    const START = { turn: -0.5, tilt: 0.8, distance: 1.75, panX: 0, panY: 0 };
    const camera = { ...START };
    const look = (patch) => {
      Object.assign(camera, patch);
      draw();
    };
    const scene = createScene(gl);
    let built = null;
    const observer = new ResizeObserver(() => draw());

    function draw() {
      const ratio = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
      const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      scene.draw(viewMatrix(camera, width / height), model ? 1 : tallness / 100);
    }

    // Drag turns it, the right button or Shift slides it, the wheel moves closer.
    canvas.addEventListener('pointerdown', (event) => {
      canvas.setPointerCapture(event.pointerId);
      const slide = event.button !== 0 || event.shiftKey;
      let last = event;
      const move = (next) => {
        const dx = (next.clientX - last.clientX) / canvas.clientHeight;
        const dy = (next.clientY - last.clientY) / canvas.clientHeight;
        last = next;
        if (slide) look({ panX: camera.panX + dx * camera.distance, panY: camera.panY - dy * camera.distance });
        else look({ turn: camera.turn + dx * 4, tilt: Math.min(1.55, Math.max(0.05, camera.tilt + dy * 3)) });
      };
      const up = () => {
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
        canvas.removeEventListener('pointercancel', up);
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('pointerup', up);
      canvas.addEventListener('pointercancel', up);
    });
    canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      look({ distance: Math.min(5, Math.max(0.25, camera.distance * Math.exp(event.deltaY * 0.001))) });
    }, { passive: false });

    // Everything stops here: the workspace's shortcuts must not edit the map behind this.
    overlay.addEventListener('keydown', (event) => {
      event.stopPropagation();
      const turn = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, 0.08], ArrowDown: [0, -0.08] }[event.key];
      if (event.key === 'Escape') close();
      else if (turn && event.target === canvas) {
        event.preventDefault();
        look({ turn: camera.turn + turn[0], tilt: Math.min(1.55, Math.max(0.05, camera.tilt + turn[1])) });
      }
    });

    let stopped = false;
    current = {
      overlay,
      returnFocus,
      scene,
      look,
      close: () => {
        stopped = true;
        observer.disconnect();
        scene.dispose();
      },
    };
    observer.observe(canvas);
    canvas.focus();

    if (model) {
      await rebuild();
      current && (current.ready = true);
      return true;
    }

    async function rebuild() {
      saveButton.disabled = true;
      sendButton.disabled = true;
      note.classList.remove('is-problem');
      note.textContent = 'Building the model…';
      await nextTurn();
      if (stopped) return;
      try {
        built = buildModel();
      } catch (error) {
        note.classList.add('is-problem');
        note.textContent = `Could not build the model: ${error.message}`;
        return;
      }
      scene.clear();
      const size = Math.max(built.report.width, built.report.depth);
      scene.add(modelMesh(built.mesh, built.mesh.top, size), built.top);
      if (built.walls) scene.add(modelMesh(built.mesh, built.mesh.wallIndices, size), built.walls, built.mesh.repeats);
      const { text, problem } = describeModel(built.report, getShapes());
      note.textContent = text;
      note.classList.toggle('is-problem', problem);
      saveButton.disabled = false;
      sendButton.disabled = false;
      draw();
    }

    async function save() {
      saveButton.disabled = true;
      setText(saveButton, 'Saving…');
      const result = await saveModel(built);
      setText(saveButton, 'Save the file');
      saveButton.disabled = false;
      savedIn = result.project ?? null;
      folderButton.hidden = !savedIn;
      say(result.ok ? `Saved ${savedIn ? result.fileName : result.where}, ${(result.bytes / 1e6).toFixed(1)} MB` : `Not saved: ${result.error}`, !result.ok);
      note.title = result.path ?? '';
    }

    // One layer per turn of the event loop: each is a full-size render, and the
    // stack growing on screen says more than a frozen window.
    const source = getSource();
    const shapes = getShapes().filter((shape) => shape.points.length >= 3);
    const heights = elevations(shapes);
    const tallest = Math.max(...[...heights.values()].map((at) => at.top), 1e-6);
    await nextTurn();
    if (stopped) return false;
    scene.add(groundMesh(source), shrink(renderGround(), { x: 0, y: 0, width: source.width, height: source.height }, source));
    draw();
    for (const [index, shape] of shapes.entries()) {
      note.textContent = `Building the stack… ${index + 1} of ${shapes.length}`;
      await nextTurn();
      if (stopped) return false;
      const box = textureBox(shape, source);
      scene.add(layerMesh(shape, box, heights.get(shape.id), tallest, source, index), shrink(renderLayer(shape), box, source));
      draw();
    }
    note.textContent = shapes.length === 0 ? 'No layers yet.' : 'Drag to turn it, the wheel zooms, a right drag slides it';
    current.ready = true;
    return true;
  }

  function close() {
    if (!current) return false;
    const { overlay, returnFocus } = current;
    current.close();
    current = null;
    overlay.remove();
    returnFocus?.focus?.();
    return true;
  }

  return { open, close, isOpen: () => Boolean(current), isReady: () => Boolean(current?.ready), look: (patch) => current?.look?.(patch), stats: () => current?.scene?.stats() ?? null };
}

/** What the model comes to, and whether anything about it is likely to go wrong in TTS. */
function describeModel(report, shapes) {
  const round = (value) => Number(value.toFixed(1));
  const text = `${round(report.width)} × ${round(report.depth)} units, ${round(report.height)} tall · ${report.vertices.toLocaleString('en')} points`;
  if (report.vertices > VERTEX_ADVICE) return { text: `${text}. TTS advises under ${VERTEX_ADVICE.toLocaleString('en')}: use fewer sloped layers.`, problem: true };
  if (report.steepest.degrees > SLIDE_DEGREES) {
    const name = shapes.find((shape) => shape.id === report.steepest.id)?.name;
    return { text: `${text}. “${name}” slopes at ${Math.round(report.steepest.degrees)}°; minis may slide above ${SLIDE_DEGREES}°.`, problem: true };
  }
  return { text, problem: false };
}

/** The exported mesh as this scene draws it: the longer side 1 long, lit from one side. */
function modelMesh(mesh, indices, size) {
  const data = [];
  for (const i of indices) {
    const [x, y, z] = mesh.positions.slice(i * 3, i * 3 + 3);
    const [nx, ny, nz] = mesh.normals.slice(i * 3, i * 3 + 3);
    data.push(x / size, -z / size, y / size, mesh.uvs[i * 2], mesh.uvs[i * 2 + 1], 0.6 + 0.4 * Math.max(0, -0.35 * nx + 0.87 * ny + 0.35 * nz));
  }
  return data;
}

const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Map pixels to the scene's: centred on the map, the longer side 1 long, y away from you. */
function placer(source) {
  const size = Math.max(source.width, source.height);
  return (x, y) => [(x - source.width / 2) / size, (source.height / 2 - y) / size];
}

function groundMesh(source) {
  const place = placer(source);
  return quad([...place(0, 0), 0], [...place(source.width, 0), 0], [...place(source.width, source.height), 0], [...place(0, source.height), 0], [0, 0, 1, 1], 1);
}

/** The part of the map a layer's PNG has ink in, with room for the bleed. */
function textureBox(shape, source) {
  const own = polygonBounds(shape.points);
  const x = Math.max(0, Math.floor(own.x) - 24);
  const y = Math.max(0, Math.floor(own.y) - 24);
  return { x, y, width: Math.min(source.width, Math.ceil(own.x + own.width) + 24) - x, height: Math.min(source.height, Math.ceil(own.y + own.height) + 24) - y };
}

/** One flat top and one quad per edge. Heights are 0 to 1, the tallest being 1. */
function layerMesh(shape, box, at, tallest, source, index) {
  const place = placer(source);
  const u = (x) => (x - box.x) / box.width;
  const v = (y) => (y - box.y) / box.height;
  // A hair per layer, so two tops at one height do not flicker through each other.
  const top = at.top / tallest + (index + 1) * 0.0004;
  const base = at.base / tallest;
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const data = quad([...place(box.x, box.y), top], [...place(right, box.y), top], [...place(right, bottom), top], [...place(box.x, bottom), top], [0, 0, 1, 1], 1);
  for (const ring of [shape.points, ...(shape.holes ?? [])]) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length === 0) return;
      const tone = 0.56 + 0.26 * Math.abs((b.x - a.x) / length);
      const [ax, ay] = place(a.x, a.y);
      const [bx, by] = place(b.x, b.y);
      const corner = (x, y, z, p) => [x, y, z, u(p.x), v(p.y), tone];
      const [a0, b0, b1, a1] = [corner(ax, ay, base, a), corner(bx, by, base, b), corner(bx, by, top, b), corner(ax, ay, top, a)];
      data.push(...a0, ...b0, ...b1, ...a0, ...b1, ...a1);
    });
  }
  return data;
}

function quad(a, b, c, d, [u0, v0, u1, v1], tone) {
  const [A, B, C, D] = [[...a, u0, v0, tone], [...b, u1, v0, tone], [...c, u1, v1, tone], [...d, u0, v1, tone]];
  return [...A, ...B, ...C, ...A, ...C, ...D];
}

/** `box` of a full-size canvas, small enough for a texture. */
function shrink(canvas, box, source) {
  const scale = Math.min(1, TEXTURE_MAX / Math.max(source.width, source.height));
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(box.width * scale));
  small.height = Math.max(1, Math.round(box.height * scale));
  const ctx = small.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, small.width, small.height);
  return small;
}

function createScene(gl) {
  const program = gl.createProgram();
  for (const [type, text] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`3D preview: ${gl.getProgramInfoLog(program)}`);
  const view = gl.getUniformLocation(program, 'view');
  const rise = gl.getUniformLocation(program, 'rise');
  const meshes = [];
  const release = (mesh) => {
    gl.deleteVertexArray(mesh.array);
    gl.deleteBuffer(mesh.buffer);
    gl.deleteTexture(mesh.texture);
  };

  return {
    add(data, art, repeats = false) {
      const array = gl.createVertexArray();
      gl.bindVertexArray(array);
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      for (const [name, size, offset] of [['at', 3, 0], ['uv', 2, 12], ['tone', 1, 20]]) {
        const location = gl.getAttribLocation(program, name);
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, gl.FLOAT, false, 24, offset);
      }
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      // Premultiplied, so smaller mip levels do not blend in the black of clear pixels.
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, art);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeats ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      meshes.push({ array, buffer, texture, count: data.length / 6 });
    },
    draw(matrix, tallness) {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clearColor(0.063, 0.078, 0.094, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.useProgram(program);
      gl.uniformMatrix4fv(view, false, matrix);
      gl.uniform1f(rise, tallness);
      for (const mesh of meshes) {
        gl.bindVertexArray(mesh.array);
        gl.bindTexture(gl.TEXTURE_2D, mesh.texture);
        gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      }
    },
    clear() {
      for (const mesh of meshes.splice(0)) release(mesh);
    },
    stats: () => ({ meshes: meshes.length, triangles: meshes.reduce((sum, mesh) => sum + mesh.count / 3, 0), error: gl.getError() }),
    dispose() {
      for (const mesh of meshes) release(mesh);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}

/** Column-major perspective * (step back) * tilt * turn, looking at the middle of the map. */
function viewMatrix({ turn, tilt, distance, panX, panY }, aspect) {
  const near = 0.02;
  const far = 20;
  const f = 1 / Math.tan(FIELD_OF_VIEW / 2);
  const [ct, st] = [Math.cos(turn), Math.sin(turn)];
  // tilt is the camera's height above the table: 0 along it, about 1.57 straight down.
  const [cp, sp] = [Math.sin(tilt), Math.cos(tilt)];
  // Rows of the rotation that takes the map (z up) to the eye (y up, z towards you).
  const right = [ct, -st, 0];
  const up = [st * cp, ct * cp, sp];
  const back = [-st * sp, -ct * sp, cp];
  const m = new Float32Array(16);
  for (let i = 0; i < 3; i += 1) {
    m[i * 4] = (f / aspect) * right[i];
    m[i * 4 + 1] = f * up[i];
    m[i * 4 + 2] = ((far + near) / (near - far)) * back[i];
    m[i * 4 + 3] = -back[i];
  }
  m[12] = (f / aspect) * panX;
  m[13] = f * panY;
  m[14] = ((far + near) / (near - far)) * -distance + (2 * far * near) / (near - far);
  m[15] = distance;
  return m;
}
