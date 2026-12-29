/**
 * project-file.js -- keeping the project's own `.diorama.json` up to date on disk,
 * in the folder its exported layers go into.
 *
 * ============================================================================
 * THE REQUEST, AND THE THREE THINGS IT TURNS OUT TO BE ABOUT.
 * ============================================================================
 *
 * "when saving the project it should auto save within the project's folder, not
 * download the json. download the json should be a 'save as' option or smth, this
 * might require some extra thought for the ui."
 *
 * He is right that it needs thought, and the reason is that after this change there
 * are THREE places the work exists, not two:
 *
 *   1. INDEXEDDB, written constantly (`storage/autosave.js` + `diorama-workspace.js`).
 *      What stops a closed tab or a crash costing anything. Invisible, inside the
 *      browser profile, and gone if he clears site data or opens the app in a
 *      different browser.
 *   2. THE PROJECT FILE ON DISK -- this module. A real file in a real folder, beside
 *      the PNGs it describes, that survives the browser entirely and can be backed up
 *      or copied to another machine.
 *   3. A DOWNLOADED COPY. Was the only way to get (2); is now "Save a copy…", for
 *      when he wants a snapshot to keep rather than the live file.
 *
 * THE UI RULE THAT FELL OUT OF THAT, and it is the whole of the "extra thought": each
 * of the three has its own name, its own indicator or its own button, and no two of
 * them share one. The toolbar carries two indicators side by side -- "Saved 14:32"
 * for (1), which is the one the handout editor already has, and a second that names
 * (2) with its own time and its own path. (3) is a button and produces a status line.
 * The one thing that would have made this confusing is a single "Saved" that
 * sometimes meant one and sometimes the other, so there is no such label anywhere.
 *
 * It is deliberately NOT a save-state machine. There is no dirty/clean modelling, no
 * conflict resolution, no "unsaved changes" guard. Five states -- off, idle, saving,
 * saved, failed -- each of which is a sentence the indicator can show, and the last
 * path and time it actually wrote. Honest and obvious was the instruction.
 *
 * ============================================================================
 * THROTTLED, NOT DEBOUNCED, AND THAT IS THE ONE INTERESTING ENGINEERING CHOICE.
 * ============================================================================
 *
 * `storage/autosave.js` uses a quiet-period debounce with a ceiling, which is right
 * for IndexedDB: the write is a structured clone into a local database and the map
 * blob is stored once under its own key, so a save costs a few hundred kilobytes at
 * most (that split is the whole of the note at the top of `diorama-workspace.js`).
 *
 * A PROJECT FILE CANNOT DO THAT. It is one self-contained document, so the map rides
 * inside it as a base64 data URL and a 3 MB JPEG becomes roughly 4 MB of JSON. At the
 * autosave's cadence that is four megabytes through `JSON.stringify`, an HTTP POST
 * and a disk write roughly every second of an editing session -- for moving one
 * vertex. So this module has its own, much slower clock: at most one write every
 * `MIN_INTERVAL_MS`, and the first change after a quiet period waits
 * `SETTLE_MS` rather than firing instantly, so finishing a drag does not produce a
 * write per drag.
 *
 * SELF-CONTAINED WAS KEPT ON PURPOSE. The alternative -- document JSON on disk with
 * the map as a sibling image file, which would make each write a few kilobytes -- was
 * considered and rejected: `bundleFromFile` takes ONE file from a file picker and a
 * browser cannot read a sibling, so "Open project…" would have stopped working on the
 * very files this feature writes. A slower clock is a cheaper price than a file that
 * cannot be reopened. If the write cost ever becomes a real problem, the fix is a
 * server-side read route, not a split file.
 *
 * AND IT SKIPS A WRITE WHOSE DOCUMENT IS UNCHANGED. The serialised document without
 * the map is small, so comparing it against the last one written costs nothing and
 * removes the whole class of "the camera moved, write four megabytes". The camera and
 * the panel settings are in the bundle too and are deliberately NOT part of the
 * comparison: they are worth saving when something else is saved, and not worth four
 * megabytes on their own.
 *
 * A LAST WRITE ON `visibilitychange`, like the IndexedDB autosave and bypassing the
 * throttle -- closing the tab is exactly when the slow clock would otherwise lose the
 * last twenty seconds of work from the file.
 */

import { bundleToFile, projectFileName } from './diorama-workspace.js';
import { writeProjectToServer } from '../export/export-destination.js';

/**
 * Shortest gap between two writes.
 *
 * Twenty seconds. The number is a judgement rather than a measurement, and the
 * judgement is: the project file is the SECOND line of defence, so what it must not
 * lose is a session, and losing the last few seconds of one is already covered by
 * IndexedDB and by the write on tab-hide. Twenty seconds of a four-megabyte write is
 * 200 kB/s of background disk traffic in the worst case, which is nothing.
 */
const MIN_INTERVAL_MS = 20_000;

/**
 * How long a change waits before the first write of a quiet period.
 *
 * Long enough that a drag, a nudge and a rename in quick succession are one write,
 * short enough that "I changed something and the file is current" is true within a
 * couple of seconds of stopping.
 */
const SETTLE_MS = 1_500;

/**
 * @param {Object} options
 * @param {() => Object} options.buildBundle The whole workspace, as `buildBundle` in
 *   diorama-workspace.js produces it.
 * @param {() => ?Object} options.getSource Null before a map is loaded.
 * @param {() => string} options.getProjectName The folder, inside the export root.
 * @param {() => {available: boolean}} options.getDestination
 * @param {(status: {state: 'off'|'idle'|'saving'|'saved'|'failed', at: ?Date,
 *                   path: ?string, relative: ?string, error: ?string}) => void} options.onStatus
 */
export function createProjectFileSaver({ buildBundle, getSource, getProjectName, getDestination, onStatus = () => {} }) {
  let timer = null;
  let running = false;
  /** A change arrived while a write was in flight; write once more when it lands. */
  let queued = false;
  let enabled = true;
  let lastWriteAt = 0;
  /** The document (no map, no view) as last written, so an unchanged one is skipped. */
  let lastDocument = null;
  let status = { state: 'off', at: null, path: null, relative: null, error: null };

  function report(next) {
    status = { ...status, ...next };
    onStatus(status);
  }

  /** Whether a write is possible at all: a server to write to, and a map to write. */
  function canWrite() {
    return enabled && getDestination().available && Boolean(getSource());
  }

  /**
   * Asks for a write soon, subject to the throttle.
   *
   * The wait is whichever is LONGER of the settle delay and the remainder of the
   * minimum interval, so a burst of changes right after a write waits out the
   * interval rather than queueing a second write behind it.
   */
  function schedule() {
    if (!canWrite()) return;
    if (timer) return; // one pending write is enough; it will serialise current state
    const sinceLast = Date.now() - lastWriteAt;
    const wait = Math.max(SETTLE_MS, MIN_INTERVAL_MS - sinceLast);
    timer = setTimeout(() => {
      timer = null;
      saveNow();
    }, wait);
  }

  /**
   * Writes now, ignoring the throttle. What Ctrl+S and the tab-hide handler call.
   *
   * @param {{force?: boolean}} [options] `force` writes even when the document is
   *   unchanged -- which is what an explicit Ctrl+S means. "Nothing to do" is the
   *   right answer for a timer and an unhelpful one for a key the user pressed.
   * @returns {Promise<boolean>}
   */
  async function saveNow({ force = false } = {}) {
    if (!canWrite()) {
      report({ state: 'off', error: getDestination().available ? null : 'the project folder cannot be reached' });
      return false;
    }
    if (running) {
      queued = true;
      return false;
    }
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }

    const bundle = buildBundle();
    const document = JSON.stringify(bundle.document);
    if (!force && document === lastDocument) {
      // Not reported as anything: the file on disk is already correct, so the
      // indicator's existing "saved at 14:31" is still true and overwriting it with
      // a fresh timestamp would claim a write that did not happen.
      return true;
    }

    const project = getProjectName();
    const fileName = projectFileName(getSource().name);
    running = true;
    report({ state: 'saving' });
    let ok = false;
    try {
      const blob = await bundleToFile(bundle);
      const written = await writeProjectToServer({ project, fileName, blob });
      ok = written.ok === true;
      if (ok) {
        lastWriteAt = Date.now();
        lastDocument = document;
        report({ state: 'saved', at: new Date(), path: written.path ?? null, relative: written.relative ?? null, error: null });
      } else {
        // The reason is kept and shown. "Could not save" is a dead end; "the server
        // will not accept the name “my/map”" is a thing he can fix in one field.
        report({ state: 'failed', error: written.error ?? 'the app refused it' });
      }
    } catch (error) {
      report({ state: 'failed', error: error.message });
    } finally {
      running = false;
      if (queued) {
        queued = false;
        schedule();
      }
    }
    return ok;
  }

  const onHide = () => {
    if (document.visibilityState === 'hidden') saveNow();
  };
  document.addEventListener('visibilitychange', onHide);

  return {
    schedule,
    saveNow,
    get status() {
      return { ...status };
    },
    /**
     * Turned off while restoring, exactly as the IndexedDB autosave is: opening a
     * project should not immediately write it back out and stamp the file with the
     * time it was opened rather than the time the work was done.
     */
    setEnabled(on) {
      enabled = on;
      if (!on && timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    /**
     * Forgets what was last written, so the next save is not skipped as unchanged.
     *
     * Called when the DESTINATION changes -- a new export root or a new project
     * folder means the file this module has been keeping current does not exist at
     * the new path, and the "unchanged document" shortcut would otherwise leave it
     * un-written until the next edit. The same applies after a restore, where the
     * document legitimately came from somewhere else.
     */
    forget() {
      lastDocument = null;
      lastWriteAt = 0;
    },
    stop() {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onHide);
    },
  };
}
