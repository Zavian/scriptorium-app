/**
 * api.js -- the single place that knows the server's URL shape.
 *
 * Everything else in web/ talks to the font pipeline through here, so if the
 * endpoints move, this file changes and nothing else does.
 */

/** @returns {Promise<Object>} The full font library payload. */
export async function fetchFontLibrary({ refresh = false } = {}) {
  const response = await fetch(refresh ? '/api/fonts?refresh=1' : '/api/fonts');
  if (!response.ok) {
    throw new Error(`Font library request failed: ${response.status} ${response.statusText}`);
  }
  return response.json();
}

/** URL of the binary for one face. */
export function faceFileUrl(faceId) {
  return `/api/fonts/file/${encodeURIComponent(faceId)}`;
}

/**
 * Sets (or, with category === null, clears) a manual category for a family.
 * The correction is persisted server-side in data/font-overrides.json.
 *
 * @returns {Promise<{ok: boolean, family: ?Object, overrideCount: number}>}
 */
export async function setFamilyCategory(family, category) {
  const response = await fetch('/api/fonts/override', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ family, category }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Could not save category: ${response.status} ${detail}`);
  }
  return response.json();
}

/** The free fonts that can be added, from the internet. */
export async function fetchMoreFonts() {
  const response = await fetch('/api/fonts/more');
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

/** Puts one of them on this PC, or takes it off again. @returns {Promise<{family?: string}>} */
export async function addFont(id, { remove = false } = {}) {
  const response = await fetch('/api/fonts/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, remove }) });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}
