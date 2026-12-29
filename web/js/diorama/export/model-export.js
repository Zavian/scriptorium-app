/**
 * model-export.js -- the stack as one 3D model: mesh, pictures and .glb file
 * (CLAUDE.md decision 59). The preview and the saved file both come from `buildModel`,
 * so what is on screen is what is written.
 */

import { normaliseSurface } from '../model/surface.js';
import { buildGlb } from './glb.js';
import { addWalls, buildModelMesh } from './model-mesh.js';
import { normaliseShadows, renderShadowOverlay } from './shadows.js';
import { paintWalls } from './wall-texture.js';

/** The largest picture the TTS guide recommends. */
const TEXTURE_MAX = 4096;
const SHADOW_MAX = 1800;
const JPEG_QUALITY = 0.92;

/** @returns {{mesh: Object, top: HTMLCanvasElement, walls: ?HTMLCanvasElement, report: Object}} */
export function buildModel({ source, shapes, model, shadows }) {
  const mesh = buildModelMesh({ shapes, source, model });
  const { canvas, placed } = paintWalls(mesh.walls, mesh);
  addWalls(mesh, placed);
  return { mesh, top: paintTop({ source, shapes, shadows, mesh }), walls: canvas, report: mesh.report };
}

export async function modelFile(built, name) {
  const [top, walls] = await Promise.all([built.top, built.walls].map((canvas) => canvas && jpeg(canvas)));
  return new Blob([buildGlb(built.mesh, { top, walls }, name)], { type: 'model/gltf-binary' });
}

async function jpeg(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
  if (!blob) throw new Error('the browser could not write the picture');
  return new Uint8Array(await blob.arrayBuffer());
}

/** The map from above, with the painted shadows when they are on. */
function paintTop({ source, shapes, shadows, mesh }) {
  const scale = Math.min(1, TEXTURE_MAX / Math.max(source.width, source.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(source.width * scale);
  canvas.height = Math.round(source.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source.image, 0, 0, canvas.width, canvas.height);
  const settings = normaliseShadows(shadows);
  if (!settings.on) return canvas;
  // Hidden layers are in the model, so their shadows are too. A slope is shaded by how
  // it leans instead: the shadow of a cliff it does not have would look like a step.
  const cast = shapes.map((shape) => ({ ...shape, hidden: false, noShadow: normaliseSurface(shape.surface).top !== 'flat' }));
  const overlay = renderShadowOverlay(source, cast, shadows, SHADOW_MAX);
  if (overlay) ctx.drawImage(overlay, 0, 0, canvas.width, canvas.height);
  const leaning = shadeSlopes(mesh, settings);
  if (leaning) ctx.drawImage(leaning, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Slopes facing the light a little lighter, the ones facing away darker. */
function shadeSlopes({ top, positions, normals, uvs }, { angle, strength }) {
  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width: 1024, height: 1024 });
  const ctx = canvas.getContext('2d');
  const [dx, dz] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  let any = false;
  for (let i = 0; i < top.length; i += 3) {
    const corners = [top[i], top[i + 1], top[i + 2]];
    const [nx, ny, nz] = [0, 1, 2].map((axis) => corners.reduce((sum, v) => sum + normals[v * 3 + axis], 0) / 3);
    const lean = nx * dx + nz * dz;
    if (ny <= 0 || Math.abs(lean) < 0.02) continue;
    any = true;
    const alpha = Math.min(0.6, Math.abs(lean) * (strength / 100) * (lean > 0 ? 1.1 : 0.45));
    ctx.fillStyle = `rgba(${lean > 0 ? '0,0,0' : '255,255,255'},${alpha.toFixed(3)})`;
    ctx.beginPath();
    for (const v of corners) ctx.lineTo(uvs[v * 2] * canvas.width, uvs[v * 2 + 1] * canvas.height);
    ctx.fill();
  }
  if (!any) return null;
  // Evens out the triangles.
  const soft = document.createElement('canvas');
  Object.assign(soft, { width: canvas.width, height: canvas.height });
  const softCtx = soft.getContext('2d');
  softCtx.filter = 'blur(2px)';
  softCtx.drawImage(canvas, 0, 0);
  return soft;
}
