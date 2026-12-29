/**
 * wheel-cycle.js -- the wheel steps a `<select>` one entry per notch.
 *
 * Lifted out of ui/inspector.js when Blend moved to the head of the layer list
 * (2026-10-08). The behaviour is unchanged; the reasoning is unchanged and is
 * worth keeping next to the code:
 *
 * OPT-IN, NEVER ON BY DEFAULT. A dropdown that changes value when you scroll
 * past it is a notorious way to edit something by accident. Blend is the one
 * control where comparing the options IS the task, and it is the only caller.
 *
 * THREE THINGS MAKE THIS BEHAVE, and each is a way the naive version misbehaves:
 *
 * - **`preventDefault`**, so the panel does not scroll out from under the
 *   control the user is aiming at.
 * - **It stops at the ends** rather than wrapping. Wrapping means one notch too
 *   many at Divide lands on Normal, which is the one value that looks like
 *   nothing happened.
 * - **The whole run is ONE undo step.** Every notch is a real store edit, so
 *   without a transaction a walk through the list costs fourteen Ctrl+Z.
 *
 * The run ends on a pause rather than on an event, because a wheel gesture has
 * no "wheelup". `IDLE_MS` rides out the gap between notches of a slow scroll and
 * closes the undo step before the user does anything else.
 *
 * `isRunning(node)` is how a panel that REBUILDS asks whether it must hold off:
 * a rebuild would replace the element under the pointer and the next notch would
 * aim at a detached node. It asks about the element, not a boolean, so a hold
 * cannot outlive the control it protects (decision 14's shape).
 */

const IDLE_MS = 450;

/** @type {?HTMLElement} */
let running = null;

export function wheelRunActive() {
  if (running && !running.isConnected) running = null;
  return running !== null;
}

/**
 * @param {HTMLSelectElement} node
 * @param {{value: string}[]} options
 * @param {(value: string) => void} onCommit
 * @param {{store: Object, label: string, onEnd?: () => void}} context
 */
export function attachWheelCycle(node, options, onCommit, { store, label, onEnd = () => {} }) {
  let idleTimer = null;

  function endRun() {
    idleTimer = null;
    if (running !== node) return;
    running = null;
    store.commit();
    onEnd();
  }

  node.addEventListener(
    'wheel',
    (event) => {
      if (node.disabled) return;
      const step = Math.sign(event.deltaY || event.deltaX);
      if (!step) return;
      event.preventDefault();

      const index = options.findIndex((option) => option.value === node.value);
      const next = Math.min(options.length - 1, Math.max(0, (index === -1 ? 0 : index) + step));
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(endRun, IDLE_MS);

      if (running !== node) {
        running = node;
        store.begin(label);
      }
      if (next === index) return;
      node.value = options[next].value;
      onCommit(options[next].value);
    },
    // Not passive: the whole point is to stop the panel scrolling instead.
    { passive: false },
  );
}
