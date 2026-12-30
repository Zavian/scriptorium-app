/**
 * share.js -- pages as pictures on upload.zaes.dev, and on the open TTS table.
 *
 * A page goes to TTS as a link to zaes.dev, which everyone at the table can open, or as a file on
 * this PC, which only this PC can.
 */

import { suggestProjectName } from '../diorama/export/export-names.js';
import { writeToServer } from '../diorama/export/export-destination.js';
import { slugSegment, urlForLayer } from '../diorama/export/zaes-upload.js';
import { canvasToBlob } from '../export/export-png.js';
import { ensureFontsReady, renderArtboard } from '../export/render-artboard.js';

/** The page's own id is in it, so a page keeps its place and no two pages share one. */
const nameOf = ({ handout }, clean) => `${clean(handout.name).slice(0, 40).replace(/[^A-Za-z0-9_]+$/, '')}-${handout.id}`;

/**
 * A page is kept there by its id alone: renaming it replaces it too, and its name is not in a
 * link that players can read.
 * @returns {Promise<Array<{id: string, title: string, wide: number, url: string}>>}
 */
export async function uploadPages(scenes, project, { scale, transparent, onPage = () => {}, upload }) {
  return eachPage(scenes, { scale, transparent, onPage }, async (scene, blob) => {
    const name = slugSegment(`page-${scene.handout.id}`, 'page');
    const { url } = await urlForLayer(blob, `${name}.png`, { folder: `${slugSegment(project, 'project').slice(0, 50)}-handouts`, name }, upload);
    return { url };
  });
}

/** Puts pages on the table; one that is there already is replaced where it lies. */
export async function sendPages(scenes, projectName, options) {
  const project = suggestProjectName(projectName);
  try {
    const shared = options.to === 'zaes';
    const pages = shared ? await uploadPages(scenes, projectName, options) : await eachPage(scenes, options, async (scene, blob) => {
      const fileName = `${nameOf(scene, suggestProjectName)}.png`;
      const saved = await writeToServer({ project, fileName, blob });
      if (!saved.ok) throw new Error(saved.error);
      return { file: fileName };
    });
    const response = await fetch('/api/tts/pages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project, pages }) });
    const body = await response.json().catch(() => ({}));
    return response.ok ? { ...body, pages: pages.length, shared } : { ok: false, error: body.error ?? `the app said ${response.status}` };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function eachPage(scenes, { scale = 2, transparent = false, onPage = () => {} }, put) {
  await ensureFontsReady(scenes);
  const pages = [];
  for (const [i, scene] of scenes.entries()) {
    onPage(i, scene.handout.name);
    const { id, name, size } = scene.handout;
    pages.push({ id, title: name, wide: size.width / size.height, ...(await put(scene, await canvasToBlob(renderArtboard(scene, { scale, transparent })))) });
  }
  return pages;
}
