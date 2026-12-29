/**
 * export-names.js -- what a project folder name and a layer file name are allowed
 * to be. Pure string rules, no DOM and no Node.
 *
 * IT LIVES UNDER web/ AND THE SERVER IMPORTS IT, which is unusual in this project
 * and is the point. Stage 4 added a route that WRITES FILES on Emanuele's machine
 * from two strings supplied by a browser (`server/diorama-exports.js`). The server
 * is where that has to be enforced -- a client-side check is a convenience, never a
 * control -- but the browser also has to be able to tell the user "that name will
 * be refused" before it sends twelve megabytes. Two copies of a security rule is
 * one copy and one stale copy, so there is one module and both sides import it:
 * the browser over HTTP, the server by relative path. Plain ES modules, no build
 * step, so this costs nothing.
 *
 * ============================================================================
 * THE RULE: VALIDATE, NEVER SANITISE.
 * ============================================================================
 *
 * The tempting version strips the dangerous parts out of whatever arrives --
 * replace `..`, drop slashes, keep what is left. That is the approach most
 * path-traversal write-ups are about, because "what is left after stripping" is a
 * surprisingly hard question: `....//` survives one pass of removing `../`, an
 * encoded separator is not the character you compared against, and a NUL byte
 * truncates the string somewhere else in the stack than where you checked it.
 *
 * So nothing here transforms its input. A name is either DRAWN ENTIRELY FROM AN
 * ALLOWED ALPHABET -- which contains no separator, no colon, no NUL and no dot
 * sequence that can begin a traversal -- or it is refused and no file is written.
 * `..` cannot survive because a dot is only legal between two other characters;
 * `a/b` cannot survive because `/` is not in the alphabet; an absolute path cannot
 * survive because `:` and a leading separator are both outside it. There is no
 * escaping to get right, because nothing is escaped.
 *
 * `suggestProjectName` is the one function here that transforms, and it is a
 * CONVENIENCE for pre-filling a field: its output goes through `safeSegment` like
 * anything else, so a bad suggestion costs the user a prompt rather than producing
 * a surprising file.
 */

/** Longest a project folder or file name may be. Comfortably past any real one. */
export const MAX_SEGMENT = 80;

/**
 * The allowed alphabet, as a whole-string pattern.
 *
 * Read it as: starts and ends with a letter, digit or underscore; in between,
 * those plus space, dot and hyphen. A single character is legal.
 *
 * THE ANCHORED ENDS ARE THE LOAD-BEARING PART. Permitting a leading dot would
 * permit `..`; permitting a trailing dot or space would permit `name.` and
 * `name `, which Windows silently trims when opening a file -- so two different
 * validated names could resolve to one file, and a caller could overwrite
 * `wall.png` by asking for `wall.png `. Requiring a real character at both ends
 * removes that whole family.
 */
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9 ._-]*[A-Za-z0-9_]$|^[A-Za-z0-9_]$/;

/**
 * Windows device names, which are not files and never have been.
 *
 * `CON`, `NUL`, `COM1` and friends resolve to devices in EVERY directory, with or
 * without an extension -- so `exports/map/NUL.png` is not a file in that folder, it
 * is the null device, and writing to it succeeds while producing nothing. This is a
 * Windows machine, so the check is not academic.
 */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

/**
 * One acceptable path segment, or null.
 *
 * NULL AND NOT A REPAIRED STRING: the caller's only two options are "use exactly
 * this" and "refuse", which is the whole point. A function that returned a cleaned
 * name would put the cleaning logic back.
 *
 * @param {unknown} raw
 * @returns {?string} `raw` itself when it is acceptable, otherwise null.
 */
export function safeSegment(raw) {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_SEGMENT) return null;
  if (!SEGMENT.test(raw)) return null;
  // Redundant given the alphabet -- `..` cannot be built from it -- and kept
  // because this is the specific thing the rule exists to stop, and a reader
  // should be able to find it by searching for it.
  if (raw.includes('..')) return null;
  if (RESERVED.test(raw)) return null;
  return raw;
}

/**
 * An acceptable PNG file name, or null.
 *
 * The extension is required rather than appended. This route writes image bytes
 * and only image bytes; a request for `notes.txt` is one this endpoint should not
 * be answering, and quietly renaming it to `notes.txt.png` would hide that.
 */
export function safeFileName(raw) {
  const segment = safeSegment(raw);
  if (segment === null) return null;
  if (!segment.toLowerCase().endsWith('.png')) return null;
  // `.png` alone has no stem: it passes the alphabet (a dot between two legal
  // characters) and is not a file anybody meant to write.
  if (segment.length <= 4) return null;
  return segment;
}

/**
 * An acceptable diorama project file name, or null.
 *
 * SAME ALPHABET, DIFFERENT EXTENSION, AND IT IS A SEPARATE FUNCTION ON PURPOSE.
 * `safeFileName` requires `.png` because the export route writes rendered layers and
 * nothing else; the project-file route writes this app's own JSON and nothing else.
 * Widening `safeFileName` to "png or json" would have made one route able to write
 * the other's kind of file, and the content checks on the server side
 * (`looksLikePng`, `looksLikeDioramaProject`) are paired with these two names
 * precisely so that the name and the bytes have to agree.
 *
 * `.diorama.json` rather than `.json`: two dots, both legal in the alphabet because
 * a dot is permitted between two other characters, and the double extension is what
 * `projectFileName` in storage/diorama-workspace.js has always produced.
 */
export function safeProjectFileName(raw) {
  const segment = safeSegment(raw);
  if (segment === null) return null;
  if (!segment.toLowerCase().endsWith(PROJECT_EXTENSION)) return null;
  // A stem is required, for the same reason `.png` alone is refused: it passes the
  // alphabet and is not a file anybody meant to write.
  if (segment.length <= PROJECT_EXTENSION.length) return null;
  return segment;
}

/** The one extension the project-file route will write. */
export const PROJECT_EXTENSION = '.diorama.json';

/**
 * The TTS stack JSON's name (decision 49): `<project>.stack.json`, written beside
 * the layers. A THIRD function with a THIRD extension and its own content check on
 * the server, for the reason `safeProjectFileName` gives: no route may write
 * another route's kind of file. `.stack.json` and `.diorama.json` cannot match each
 * other's rule.
 */
export function safeStackFileName(raw) {
  const segment = safeSegment(raw);
  if (segment === null) return null;
  if (!segment.toLowerCase().endsWith(STACK_EXTENSION)) return null;
  if (segment.length <= STACK_EXTENSION.length) return null;
  return segment;
}

export const STACK_EXTENSION = '.stack.json';

/** The 3D model's name (decision 59): its own rule, so no other route can write a .glb. */
export function safeModelFileName(raw) {
  const segment = safeSegment(raw);
  if (segment === null) return null;
  if (!segment.toLowerCase().endsWith(MODEL_EXTENSION)) return null;
  if (segment.length <= MODEL_EXTENSION.length) return null;
  return segment;
}

export const MODEL_EXTENSION = '.glb';

/**
 * A suggested project folder name from a map name, for pre-filling the field.
 *
 * Transforms, unlike everything else here -- see the header for why that is safe.
 * Falls back to a fixed name rather than to something derived, because a map called
 * `...` has no usable stem and an empty folder name is not a thing.
 */
export function suggestProjectName(mapName) {
  const cleaned = String(mapName ?? '')
    .replace(/[^A-Za-z0-9 ._-]+/g, '-')
    .replace(/^[^A-Za-z0-9_]+/, '')
    .replace(/[^A-Za-z0-9_]+$/, '')
    .slice(0, MAX_SEGMENT);
  return safeSegment(cleaned) ?? 'diorama';
}

/**
 * Why a name was refused, in words a person can act on. Null when it is fine.
 *
 * The panel shows this next to the field. "Invalid name" is a dead end; "letters,
 * digits, spaces, dots and hyphens only" is a thing you can do something about.
 */
export function describeNameProblem(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return 'Give the folder a name.';
  if (raw.length > MAX_SEGMENT) return `At most ${MAX_SEGMENT} characters.`;
  if (RESERVED.test(raw)) return 'That is a reserved Windows device name.';
  if (safeSegment(raw) === null) {
    return 'Letters, digits, spaces, dots and hyphens only, starting and ending with a letter or digit.';
  }
  return null;
}
