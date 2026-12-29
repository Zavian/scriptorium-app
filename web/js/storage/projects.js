/**
 * projects.js -- the handout editor keeps MANY projects in IndexedDB, not one.
 * (2026-10-08, CLAUDE.md decision 43.)
 *
 * Emanuele's request was a level above the handout: Project 1 holding handouts
 * 1, 2 and 3, Project 2 holding its own, switchable. The model already had that
 * level -- a `Document` is a canvas of handouts (docs/data-model.md) -- so this is
 * NOT a new model layer. A project IS a document. What was missing was storage
 * for more than one of them and a way to switch, and that is this module and
 * handouts/projects-window.js.
 *
 * Content/preset separation (decision 5) is untouched: nothing below looks
 * inside a document. A project is a bundle in, a bundle out.
 *
 * ---------------------------------------------------------------------------
 * THE STORED SHAPE -- designed before the UI, because this is the part that gets
 * more expensive the longer it waits (docs/ui-handoff.md §4).
 *
 *   STORE_DOCUMENTS
 *     'projects.index'      { version: 1, activeId, projects: [{ id, name, savedAt }] }
 *     'project:<docId>'     the same bundle storage/project.js has always built:
 *                           { kind, savedAt, document, assets, view }
 *     'autosave'            THE OLD SINGLE-DOCUMENT KEY. Read once, by the
 *                           migration below, and then left exactly as it was.
 *
 * The bundle did not change shape and neither did `.scriptorium.json`, which is
 * still one project per file. That is what keeps the migration small: every
 * bundle ever written -- the old autosave, every file on disk -- is already a
 * valid project, so "migrating" is copying one key to another and writing an
 * index, never rewriting a document.
 *
 * WHY THE INDEX IS A SEPARATE KEY rather than derived from `idbKeys`: the
 * switcher needs names in order without reading every bundle, and a bundle can be
 * megabytes (images ride inside it). The index is the only thing read on boot
 * apart from the active project.
 *
 * WHY THE OLD KEY IS NOT DELETED: the migration is the one step in this feature
 * that touches existing work, and a migration that destroys its own input cannot
 * be retried or rolled back. Leaving 'autosave' in place costs one stale copy of
 * a document and makes a bug here recoverable. The presence of 'projects.index'
 * is what says the migration has run, so the old key is never read again.
 * ---------------------------------------------------------------------------
 *
 * Like everything over storage/idb.js, every function RESOLVES (decision 16):
 * storage that refuses is a normal condition, and the editor must still open.
 */

import { idbGet, idbSet, idbDelete, STORE_DOCUMENTS } from './idb.js';
import { PROJECT_FILE_KIND } from './project.js';

const INDEX_KEY = 'projects.index';
const LEGACY_KEY = 'autosave';
const INDEX_VERSION = 1;

const projectKey = (id) => `project:${id}`;

/** @returns {Promise<{version: number, activeId: ?string, projects: Array<{id, name, savedAt}>}>} */
export async function readIndex() {
  const stored = await idbGet(STORE_DOCUMENTS, INDEX_KEY, null);
  return sanitiseIndex(stored) ?? { version: INDEX_VERSION, activeId: null, projects: [] };
}

function sanitiseIndex(stored) {
  if (!stored || typeof stored !== 'object' || !Array.isArray(stored.projects)) return null;
  const projects = stored.projects
    .filter((entry) => entry && typeof entry.id === 'string')
    .map((entry) => ({
      id: entry.id,
      name: typeof entry.name === 'string' && entry.name ? entry.name : 'Untitled project',
      savedAt: typeof entry.savedAt === 'string' ? entry.savedAt : null,
    }));
  const activeId = projects.some((entry) => entry.id === stored.activeId) ? stored.activeId : (projects[0]?.id ?? null);
  return { version: INDEX_VERSION, activeId, projects };
}

function writeIndex(index) {
  return idbSet(STORE_DOCUMENTS, INDEX_KEY, index);
}

/**
 * The one-time move from a single autosaved document to a list of projects.
 *
 * Runs on every boot and does nothing once an index exists. If there is no index
 * and the old key holds a bundle, that bundle becomes the first project, under
 * its own document id, and is made active -- so the first boot after this change
 * opens on exactly the work the last boot before it showed.
 *
 * @returns {Promise<{migrated: boolean}>}
 */
export async function migrateLegacyAutosave() {
  const existing = await idbGet(STORE_DOCUMENTS, INDEX_KEY, null);
  if (sanitiseIndex(existing)) return { migrated: false };
  const legacy = await idbGet(STORE_DOCUMENTS, LEGACY_KEY, null);
  if (!legacy || legacy.kind !== PROJECT_FILE_KIND || !legacy.document?.id) return { migrated: false };
  const id = legacy.document.id;
  const wrote = await idbSet(STORE_DOCUMENTS, projectKey(id), legacy);
  if (!wrote) return { migrated: false };
  await writeIndex({
    version: INDEX_VERSION,
    activeId: id,
    projects: [{ id, name: legacy.document.name || 'Untitled project', savedAt: legacy.savedAt ?? null }],
  });
  return { migrated: true };
}

/** @returns {Promise<?Object>} the active project's bundle, or null. */
export async function readActiveProject() {
  const index = await readIndex();
  return index.activeId ? readProject(index.activeId) : null;
}

export function readProject(id) {
  return idbGet(STORE_DOCUMENTS, projectKey(id), null);
}

/**
 * Writes a bundle as a project and records it in the index (adding it if it is
 * new, renaming the entry if the document was renamed). This is what the
 * editor's autosave calls.
 *
 * It does NOT make the project active (unless nothing is): an autosave that was
 * already in flight when the user switched projects lands after the switch, and
 * if writing it also claimed "active" the next boot would reopen the project the
 * user had just left. Switching says what is active, explicitly.
 *
 * @returns {Promise<boolean>}
 */
export async function writeProject(bundle) {
  const id = bundle?.document?.id;
  if (!id) return false;
  const wrote = await idbSet(STORE_DOCUMENTS, projectKey(id), bundle);
  if (!wrote) return false;
  const index = await readIndex();
  const entry = { id, name: bundle.document.name || 'Untitled project', savedAt: bundle.savedAt ?? new Date().toISOString() };
  const at = index.projects.findIndex((project) => project.id === id);
  if (at === -1) index.projects.push(entry);
  else index.projects[at] = entry;
  index.activeId ??= id;
  return writeIndex(index);
}

/** True when a project with this document id is already stored. */
export async function hasProject(id) {
  return (await readIndex()).projects.some((project) => project.id === id);
}

/** Removes a project and its bundle. The caller decides what opens instead. */
export async function deleteProject(id) {
  const index = await readIndex();
  index.projects = index.projects.filter((project) => project.id !== id);
  if (index.activeId === id) index.activeId = index.projects[0]?.id ?? null;
  await idbDelete(STORE_DOCUMENTS, projectKey(id));
  return writeIndex(index);
}

/** Marks which project opens next time, without writing a bundle. */
export async function setActiveProject(id) {
  const index = await readIndex();
  if (!index.projects.some((project) => project.id === id)) return false;
  index.activeId = id;
  return writeIndex(index);
}
