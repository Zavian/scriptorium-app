/**
 * export-destination.js -- where exported layers go: a real folder on disk via the
 * app's own server, or the browser's downloads folder when that is not available.
 *
 * ============================================================================
 * WHY THE SERVER AND NOT A ZIP.
 * ============================================================================
 *
 * Emanuele asked for "either zipped, or we can create a folder within the diorama
 * folder and save it there with a project name". The folder is the better half of
 * that offer and this app is unusually well placed to do it, because it already
 * runs its own local Node server -- so there is a process with filesystem access on
 * the other end of a `fetch`, and no new dependency.
 *
 * A zip would have meant vendoring a deflate implementation (the project has no
 * dependencies and no build step), producing one more file the user then has to
 * find and unpack, and leaving the result in Downloads anyway -- which is the
 * folder he was asking to get out of. Thirteen PNGs in
 * `handout-editor/exports/Fleetbreaker_Castle/` is the thing he can drag into
 * Tabletop Simulator. The zip remains the fallback if the server route is ever
 * unavailable, and it is still not built, because this path works.
 *
 * ============================================================================
 * THE SECURITY POSTURE, FROM THIS SIDE.
 * ============================================================================
 *
 * Nothing in this module makes a file land anywhere. It sends two names and some
 * bytes; the server decides whether those names are acceptable and what directory
 * they go under (`server/diorama-exports.js`). The validation here, via the shared
 * `export-names.js`, is there so the user is told "that name will be refused"
 * before twelve megabytes are uploaded one layer at a time -- it is a convenience,
 * not a control, and removing it would change the user experience and not the
 * safety.
 *
 * ONE REQUEST PER LAYER, with the PNG as the raw body. The alternative -- one
 * request carrying every layer as base64 in a JSON array -- inflates the payload by
 * a third, needs the whole export in memory twice, and turns thirteen independent
 * outcomes into one. Per-layer means the panel can show each file landing as it
 * lands, and a single failure names itself instead of taking the batch with it.
 *
 * ============================================================================
 * STAGE 5.3: CHANGING THE DESTINATION, AND WHY THERE IS NO CLIENT-SIDE PATH RULE.
 * ============================================================================
 *
 * The module validates NAMES on this side, which the header above calls a
 * convenience -- the user should be told "that name will be refused" before twelve
 * megabytes go up. A PATH gets no such treatment, and the asymmetry is deliberate:
 *
 *   1. IT COULD NOT BE CORRECT HERE ANYWAY. Deciding whether `D:\maps\..\maps` is
 *      acceptable means resolving it the way the operating system would and then
 *      asking the filesystem whether it is a directory. A browser can do neither.
 *      A client-side approximation of a path rule would be a second, weaker copy of
 *      a security check -- which `export-names.js` exists specifically to avoid.
 *   2. THE REASON FOR THE CLIENT COPY DOES NOT APPLY. A path is two hundred bytes.
 *      The round trip that produces the refusal is free, so the server's own
 *      sentence can simply be shown to the user, and there is exactly one place
 *      where the rules live.
 *
 * So `setExportRoot` posts the candidate and renders whatever the server says.
 */

import { safeSegment, safeFileName, safeProjectFileName, safeStackFileName, safeModelFileName, suggestProjectName, describeNameProblem } from './export-names.js';
import { slugSegment } from './zaes-upload.js';

export { safeSegment, safeFileName, safeProjectFileName, suggestProjectName, describeNameProblem };

const ENDPOINT = '/api/diorama/export';
const PROJECT_ENDPOINT = '/api/diorama/project';
const STACK_ENDPOINT = '/api/diorama/stack';
const MODEL_ENDPOINT = '/api/diorama/model';
const ROOT_ENDPOINT = '/api/diorama/export-root';
const OPEN_ENDPOINT = '/api/diorama/open-folder';

/**
 * Asks the server where exports would go.
 *
 * Returns `{ available: false }` rather than throwing when there is no server
 * route -- the app must keep working when it is opened from a file or served by
 * something else, and "export quietly does nothing" would be the worst outcome of
 * a missing endpoint.
 *
 * @returns {Promise<{available: boolean, root: ?string, defaultRoot: ?string,
 *                    isDefault: boolean, reason: ?string}>}
 */
export async function probeDestination() {
  try {
    const response = await fetch(ENDPOINT, { method: 'GET' });
    if (!response.ok) return unavailable(`the app said ${response.status}`);
    const body = await response.json();
    return {
      available: true,
      root: body.root ?? null,
      defaultRoot: body.defaultRoot ?? null,
      // Reported rather than derived from comparing two strings, because the server
      // is the thing that knows, and a client-side comparison would have to get
      // Windows path case-insensitivity right to answer a cosmetic question.
      isDefault: body.isDefault !== false,
      reason: null,
    };
  } catch (error) {
    return unavailable(error.message);
  }
}

const unavailable = (reason) => ({ available: false, root: null, defaultRoot: null, isDefault: true, reason });

/**
 * Asks the server to use `root` for exports from now on, or `null` for the default.
 *
 * The server's refusal message is passed straight through; see the header for why
 * there is no path rule on this side to pre-empt it.
 *
 * @param {?string} root
 * @returns {Promise<{ok: true, root: string, defaultRoot: ?string, isDefault: boolean}
 *                  | {ok: false, error: string}>}
 */
export async function setExportRoot(root) {
  try {
    const response = await fetch(ROOT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: body.error ?? `the app said ${response.status}` };
    return { ok: true, root: body.root, defaultRoot: body.defaultRoot ?? null, isDefault: body.isDefault !== false };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Asks the server to show the export folder in the user's file manager.
 *
 * NO PATH IS SENT. The project name is a segment and the server composes the
 * directory from the root it holds -- see the route's own note, and control 4 in
 * `server/diorama-export-root.js`. Sending a path from here would make this the
 * most dangerous function in the app.
 *
 * @param {?string} project Optional: the per-project subfolder, if it exists yet.
 */
export async function openExportFolder(project = null) {
  try {
    const response = await fetch(OPEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: body.error ?? `the app said ${response.status}` };
    return { ok: true, path: body.path };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Writes the project's own `.diorama.json` into its folder on disk.
 *
 * SAME SHAPE AS `writeToServer` AND A SEPARATE FUNCTION, mirroring the server's two
 * routes. The two are different kinds of file with different name rules and
 * different content checks, and one function with a `kind` flag would be one
 * function that can post a project to the PNG route.
 *
 * @param {Object} options
 * @param {string} options.project
 * @param {string} options.fileName `something.diorama.json`.
 * @param {Blob} options.blob The JSON.
 */
export async function writeProjectToServer({ project, fileName, blob }) {
  if (safeSegment(project) === null) return { ok: false, error: describeNameProblem(project) ?? 'bad project name' };
  if (safeProjectFileName(fileName) === null) return { ok: false, error: `the app will not accept the name “${fileName}”` };

  const query = `project=${encodeURIComponent(project)}&name=${encodeURIComponent(fileName)}`;
  try {
    const response = await fetch(`${PROJECT_ENDPOINT}?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: blob,
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: body.error ?? `the app said ${response.status}` };
    return { ok: true, path: body.path, relative: body.relative, bytes: body.bytes };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Writes `<project>.stack.json` beside the layers (decision 49). Its own route, like the project file. */
export async function writeStackToServer({ project, fileName, json }) {
  if (safeSegment(project) === null) return { ok: false, error: describeNameProblem(project) ?? 'bad project name' };
  if (safeStackFileName(fileName) === null) return { ok: false, error: `the app will not accept the name “${fileName}”` };
  const query = `project=${encodeURIComponent(project)}&name=${encodeURIComponent(fileName)}`;
  try {
    const response = await fetch(`${STACK_ENDPOINT}?${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: json });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: body.error ?? `the app said ${response.status}` };
    return { ok: true, path: body.path, relative: body.relative, bytes: body.bytes };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Writes `<project>.glb` beside the layers (decision 59). Its own route, like the project file. */
export async function writeModelToServer({ project, fileName, blob }) {
  if (safeSegment(project) === null) return { ok: false, error: describeNameProblem(project) ?? 'bad project name' };
  if (safeModelFileName(fileName) === null) return { ok: false, error: `the app will not accept the name “${fileName}”` };
  const query = `project=${encodeURIComponent(project)}&name=${encodeURIComponent(fileName)}`;
  try {
    const response = await fetch(`${MODEL_ENDPOINT}?${query}`, { method: 'POST', headers: { 'Content-Type': 'model/gltf-binary' }, body: blob });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: body.error ?? `the app said ${response.status}` };
    return { ok: true, path: body.path, relative: body.relative, bytes: body.bytes };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Puts a model that is saved already on the table of the Tabletop Simulator open on this PC.
 * With `to: 'zaes'` it is uploaded first, over the version that was there.
 * @returns {Promise<{ok: true, heard: boolean, replaced?: boolean, wide?: number, deep?: number, shared: boolean} | {ok: false, error: string}>}
 */
export async function putOnTable({ project, fileName, to = 'here', tiles = null }) {
  const shared = to === 'zaes';
  const query = new URLSearchParams({ project, name: fileName });
  // How many tiles wide the map is, and how wide one of them is; without that, as wide as the table's grid.
  if (tiles) query.set('tiles', tiles.across);
  if (tiles?.unit) query.set('tile', tiles.unit);
  // The end of a long name is what tells a terrain from a diorama.
  if (shared) for (const [name, value] of Object.entries({ to, folder: slugSegment(project, 'project'), target: slugSegment(fileName.replace(/\.glb$/i, '').slice(-64), 'model') })) query.set(name, value);
  try {
    const response = await fetch(`/api/tts/send?${query}`, { method: 'POST' });
    const body = await response.json().catch(() => ({}));
    return response.ok ? { ...body, shared } : { ok: false, error: body.error ?? `the app said ${response.status}` };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/**
 * Sends one rendered layer to the server.
 *
 * @param {Object} options
 * @param {string} options.project Folder name inside `exports/`.
 * @param {string} options.fileName `something.png`.
 * @param {Blob} options.blob The PNG.
 * @returns {Promise<{ok: true, path: string, relative: string, bytes: number}
 *                  | {ok: false, error: string}>}
 */
export async function writeToServer({ project, fileName, blob }) {
  if (safeSegment(project) === null) return { ok: false, error: describeNameProblem(project) ?? 'bad project name' };
  if (safeFileName(fileName) === null) return { ok: false, error: `the app will not accept the name “${fileName}”` };

  const query = `project=${encodeURIComponent(project)}&name=${encodeURIComponent(fileName)}`;
  try {
    const response = await fetch(`${ENDPOINT}?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: blob,
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, error: body.error ?? `the app said ${response.status}` };
    return { ok: true, path: body.path, relative: body.relative, bytes: body.bytes };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}
