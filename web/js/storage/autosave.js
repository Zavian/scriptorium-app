/**
 * autosave.js -- keeps the open document in IndexedDB while the user works.
 *
 * The rule this exists to satisfy: closing the tab must not cost work. Before
 * stage 3 it always did, and it did so within minutes of real use.
 *
 * SHARED BY BOTH WORKSPACES, and it takes the `save` function as a parameter for
 * that reason. Everything in here -- the debounce, the hard ceiling, the
 * no-concurrent-saves rule, the last-chance save on `visibilitychange`, the
 * status reporting -- is about *when* to write, and none of it knows or should
 * know what a document is. It used to import the handout project builder
 * directly, which was the only thing tying it to one workspace; the diorama maker
 * needs identical timing behaviour over a completely different document, so the
 * one coupling was lifted rather than the file copied. That is the genuine version
 * of "reuse the machinery, not the document" (CLAUDE.md decision 20).
 *
 * HOW OFTEN. Debounced, not on every change: a drag produces hundreds of store
 * notifications and serialising the document on each would turn a smooth gesture
 * into a stutter. A quiet-period debounce alone is not enough either, because
 * someone who keeps typing never goes quiet -- so there is also a hard ceiling
 * (`MAX_INTERVAL`) after which a save happens regardless.
 *
 * A save is skipped while a save is already running, and one more is queued
 * instead. Two concurrent `structuredClone`s of the same document is wasted work
 * and the later one always wins anyway.
 *
 * FAILURE IS VISIBLE BUT NOT FATAL. A `save` is expected to resolve false rather
 * than throw (see storage/idb.js); this module reports that through `onStatus` so
 * the toolbar can say "not saving" rather than lying with a tick.
 */

const QUIET_MS = 900;
const MAX_INTERVAL_MS = 10_000;

/**
 * @param {Object} options
 * @param {Object} options.store Anything with `subscribe(({kind}) => …)`.
 * @param {() => Promise<boolean>} options.save Writes the document. Resolves
 *   whether it definitely landed; must not throw for an ordinary storage failure.
 * @param {(status: {state: 'saving'|'saved'|'failed'|'idle', at: ?Date}) => void} [options.onStatus]
 * @returns {{schedule: () => void, saveNow: () => Promise<boolean>, stop: () => void,
 *            get enabled(): boolean, setEnabled: (on: boolean) => void}}
 */
export function createAutosave({ store, save, onStatus = () => {} }) {
  let timer = null;
  let firstDirtyAt = 0;
  let running = false;
  let queued = false;
  let enabled = true;
  let unsubscribe = null;

  function schedule() {
    if (!enabled) return;
    if (firstDirtyAt === 0) firstDirtyAt = Date.now();
    if (timer) clearTimeout(timer);

    // Someone typing continuously never hits the quiet period, so cap the wait.
    const sinceFirstChange = Date.now() - firstDirtyAt;
    const wait = Math.min(QUIET_MS, Math.max(0, MAX_INTERVAL_MS - sinceFirstChange));
    timer = setTimeout(() => {
      timer = null;
      saveNow();
    }, wait);
  }

  async function saveNow() {
    if (!enabled) return false;
    if (running) {
      queued = true;
      return false;
    }
    running = true;
    firstDirtyAt = 0;
    onStatus({ state: 'saving', at: null });
    let ok = false;
    try {
      ok = await save();
    } catch (error) {
      console.warn('[autosave] failed:', error.message);
      ok = false;
    } finally {
      running = false;
      onStatus({ state: ok ? 'saved' : 'failed', at: ok ? new Date() : null });
      if (ok) dispatchEvent(new Event('scriptorium-saved')); // ui/recent.js takes its picture
      if (queued) {
        queued = false;
        schedule();
      }
    }
    return ok;
  }

  unsubscribe = store.subscribe(({ kind }) => {
    // Selection changes are not worth a save on their own: they happen on every
    // click and nothing about them is work the user would mourn.
    if (kind === 'document') schedule();
  });

  // A last-chance save when the tab goes away. `visibilitychange` rather than
  // `beforeunload`, because it is the one browsers still honour on mobile and
  // on a tab discard -- and it fires on a plain tab switch too, which is
  // exactly when a save is free.
  const onHide = () => {
    if (document.visibilityState === 'hidden') saveNow();
  };
  document.addEventListener('visibilitychange', onHide);

  return {
    schedule,
    saveNow,
    get enabled() {
      return enabled;
    },
    /** Turned off while restoring a document, so the restore does not save itself back. */
    setEnabled(on) {
      enabled = on;
      if (!on && timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
    stop() {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onHide);
      unsubscribe?.();
    },
  };
}
