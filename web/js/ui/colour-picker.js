/**
 * colour-picker.js -- the app's own colour picker.
 *
 * WHY NOT `<input type="color">`. It opens the operating system's colour
 * dialog: a separate window with its own look, its own idea of recent colours,
 * no alpha channel, no eyedropper on Windows, and no way to show the swatches
 * this app knows about. For a tool whose entire job is choosing how something
 * looks, handing that moment to a modal OS dialog is the wrong seam. The user
 * asked for this explicitly.
 *
 * SHAPE. Saturation/value square, hue strip, alpha strip, hex and RGB entry,
 * recent colours, saved swatches, eyedropper. The square works in HSV because
 * that is the geometry of the control (util/colour.js says more about why).
 *
 * ONE POPOVER, MANY FIELDS. Every colour in the app opens the same instance,
 * which is what makes "only one is ever open" true without a manager, and keeps
 * the swatch rows in one place rather than one copy per field.
 *
 * LIVE, THEN COMMITTED. Dragging reports `live: true` on every move and
 * `live: false` when the gesture ends. Callers use that to wrap a drag in one
 * store transaction, so pushing the hue strip around is one undo step rather
 * than ninety.
 *
 * THE EYEDROPPER IS CHROMIUM-ONLY. `window.EyeDropper` exists in Chrome and
 * Edge and nowhere else. Where it is missing the button stays visible and
 * disabled with a tooltip saying which browsers have it -- a hidden button
 * would read as "this app has no eyedropper", which is a different and wrong
 * message.
 *
 * DISMISSAL IS A CONTRACT, NOT A SIDE EFFECT. Every way out of the picker --
 * clicking away, Escape, clicking the swatch again, another field stealing it,
 * `closePicker()` from the editor's Escape handler -- goes through one `close()`
 * which calls the caller's `onClose` exactly once. That matters because callers
 * open a store transaction on the first live change (so a drag is one undo
 * step) and something has to close it. Before this contract existed the picker
 * could vanish with a transaction still open, and the panel behind it stopped
 * refreshing until the next unrelated edit. If you add a new way to close this
 * thing, route it through `close()`.
 */

import { el, render } from './dom.js';
import { icon, iconLabel } from './icons.js';
import {
  parseColour,
  formatColour,
  rgbToHsv,
  hsvToRgb,
  contrastingInk,
  opaqueHex,
  alphaOf,
} from '../util/colour.js';
import { prefs, loadPrefs, onPrefsChange, noteColourUsed, saveSwatch, removeSwatch } from '../storage/prefs.js';

/** @type {?ReturnType<typeof buildPopover>} Built on first use, then reused. */
let popover = null;

const hasEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;

/**
 * A colour control: a swatch button that opens the shared popover.
 *
 * Clicking the swatch while its own picker is open CLOSES it, the way every
 * other popover trigger in every other app behaves. Getting that right takes
 * the two-step dance below, because the picker is dismissed on `pointerdown`
 * (so a click on the canvas still closes it even though the canvas stops
 * propagation) while a button is activated on `click`. Without the suppression
 * flag the sequence is "pointerdown closes it, click immediately reopens it"
 * and the picker looks like it cannot be dismissed at all -- which is exactly
 * the bug this was reported as.
 *
 * @param {Object} options
 * @param {string} options.value Current colour, `#rrggbb` or `#rrggbbaa`.
 * @param {(colour: string, live: boolean) => void} options.onChange
 * @param {boolean} [options.allowAlpha] Page backgrounds want it; ink usually does too.
 * @param {() => void} [options.onOpen] Called when this field takes the picker.
 * @param {() => void} [options.onClose] Called once when the picker this field
 *   opened goes away, however it went away. Finalise transactions here.
 * @param {string} [options.title]
 * @returns {{element: HTMLElement, setValue: (colour: string) => void}}
 */
export function createColourField({
  value,
  onChange,
  onOpen = () => {},
  onClose = () => {},
  allowAlpha = true,
  title = 'Choose a colour',
}) {
  let current = value;

  const swatch = el('button', {
    type: 'button',
    class: 'colour-field',
    title,
    on: {
      click: (event) => {
        event.preventDefault();
        // The pointerdown that preceded this click already closed the picker
        // this button owns. Swallow the click so it does not reopen it.
        if (consumeToggleSuppression(swatch)) return;
        openPicker({ anchor: swatch, value: current, allowAlpha, onChange: report, onClose });
        onOpen();
      },
    },
  });

  const label = el('span', { class: 'colour-field-label' });
  // The chip keeps the checkerboard; a child carries the colour on top of it.
  // Setting `background` on the chip itself would replace the checkerboard, and
  // a half-transparent swatch would then be indistinguishable from a pale one.
  const ink = el('span', { class: 'colour-ink' });
  swatch.append(el('span', { class: 'colour-field-chip' }, ink), label);
  paint();

  function paint() {
    ink.style.background = current;
    label.textContent = current.toUpperCase();
  }

  function report(colour, live) {
    current = colour;
    paint();
    onChange(colour, live);
  }

  return {
    element: swatch,
    setValue(colour) {
      current = colour;
      paint();
    },
  };
}

/**
 * Opens the shared popover against an anchor element. Exported for callers that
 * are not a `createColourField` swatch.
 *
 * Opening while another field owns the picker closes that one properly first,
 * so the previous caller's `onClose` still runs.
 */
export function openPicker({ anchor, value, allowAlpha = true, onChange, onClose = () => {} }) {
  if (!popover) popover = buildPopover();
  popover.open({ anchor, value, allowAlpha, onChange, onClose });
}

/** Dismisses the picker from anywhere. The owner's `onClose` still fires. */
export function closePicker() {
  popover?.close();
}

/** True when the picker is currently open against this element. */
export function isPickerOpenFor(anchor) {
  return popover?.isOpenFor(anchor) ?? false;
}

/**
 * Set on `pointerdown` when the dismissal was a click on the anchor itself, and
 * read by that anchor's `click` handler a moment later. Module state rather than
 * a field on the element because exactly one can be pending at a time.
 * @type {?EventTarget}
 */
let toggleSuppressedFor = null;

function consumeToggleSuppression(anchor) {
  if (toggleSuppressedFor !== anchor) return false;
  toggleSuppressedFor = null;
  return true;
}

// ---------------------------------------------------------------------------

function buildPopover() {
  let hsv = { h: 0, s: 0, v: 0 };
  let alpha = 1;
  let openingValue = '#000000';
  let allowAlpha = true;
  let report = () => {};
  let reportClosed = () => {};
  let isOpen = false;
  /** The element the picker is currently anchored to, for the toggle. */
  let currentAnchor = null;

  const field = el('div', { class: 'cp-field' }, el('div', { class: 'cp-field-thumb' }));
  const hueStrip = el('div', { class: 'cp-strip cp-hue' }, el('div', { class: 'cp-strip-thumb' }));
  const alphaStrip = el(
    'div',
    { class: 'cp-strip cp-alpha' },
    el('div', { class: 'cp-alpha-ink' }),
    el('div', { class: 'cp-strip-thumb' }),
  );

  const hexInput = el('input', { type: 'text', class: 'cp-hex', spellcheck: false, autocomplete: 'off' });
  const rInput = channelInput('R');
  const gInput = channelInput('G');
  const bInput = channelInput('B');
  const aInput = el('input', { type: 'number', class: 'cp-channel', min: 0, max: 100, step: 1 });

  // The glyph here was ⛏, a pickaxe, chosen because the button says "Pick". The
  // icon font has an actual eyedropper, which is what the control does.
  const eyedropper = el(
    'button',
    {
      type: 'button',
      class: 'button cp-eyedropper',
      disabled: !hasEyeDropper,
      title: hasEyeDropper
        ? 'Pick a colour from anywhere on screen'
        : 'Screen colour picking needs the EyeDropper API, which today only Chrome and Edge have. ' +
          'Everything else in this picker works here.',
      on: { click: () => pickFromScreen() },
    },
    ...iconLabel('eyedropper', 'Pick'),
  );

  const recentRow = el('div', { class: 'cp-swatch-row' });
  const savedRow = el('div', { class: 'cp-swatch-row' });

  const saveButton = el('button', {
    type: 'button',
    class: 'icon-button',
    text: '+',
    title: 'Keep this colour as a swatch',
    on: {
      click: async () => {
        await saveSwatch(currentColour());
        renderSwatches();
      },
    },
  });

  /**
   * A visible way out.
   *
   * The font panel and the export dialog both carry one, and this popover did
   * not -- so when dismissal misbehaved there was nothing on screen telling the
   * user what to press, and "it will not close" is the only conclusion left.
   * The keyboard and click routes are the real mechanism; this is the sign
   * saying they exist.
   */
  const doneButton = el(
    'button',
    {
      type: 'button',
      class: 'icon-button cp-done',
      title: 'Close (Esc). The colour you picked is already applied.',
      on: { click: () => close() },
    },
    icon('close'),
  );

  const root = el(
    'div',
    { class: 'colour-popover', hidden: true },
    el('div', { class: 'cp-head' }, el('span', { class: 'hint', text: 'Colour' }), doneButton),
    field,
    el('div', { class: 'cp-strips' }, hueStrip, alphaStrip),
    el(
      'div',
      { class: 'cp-entry' },
      el('label', { class: 'cp-entry-item' }, el('span', { text: 'HEX' }), hexInput),
      el('label', { class: 'cp-entry-item' }, el('span', { text: 'R' }), rInput),
      el('label', { class: 'cp-entry-item' }, el('span', { text: 'G' }), gInput),
      el('label', { class: 'cp-entry-item' }, el('span', { text: 'B' }), bInput),
      el('label', { class: 'cp-entry-item cp-alpha-entry' }, el('span', { text: 'A%' }), aInput),
    ),
    el('div', { class: 'cp-row' }, eyedropper, el('span', { class: 'hint', text: 'Recent' })),
    recentRow,
    el('div', { class: 'cp-row' }, el('span', { class: 'hint', text: 'Swatches' }), saveButton),
    savedRow,
  );
  document.body.append(root);

  loadPrefs().then(renderSwatches);
  onPrefsChange(() => {
    if (isOpen) renderSwatches();
  });

  function channelInput(name) {
    return el('input', { type: 'number', class: 'cp-channel', min: 0, max: 255, step: 1, title: name });
  }

  function currentColour() {
    return formatColour({ ...hsvToRgb(hsv), a: allowAlpha ? alpha : 1 });
  }

  /** Pushes the model into every control. Never called from an input handler. */
  function paint({ skipHex = false } = {}) {
    const rgb = hsvToRgb(hsv);
    const opaque = formatColour({ ...rgb, a: 1 });

    field.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent), hsl(${hsv.h} 100% 50%)`;
    const thumb = field.querySelector('.cp-field-thumb');
    thumb.style.left = `${hsv.s * 100}%`;
    thumb.style.top = `${(1 - hsv.v) * 100}%`;
    thumb.style.background = opaque;
    thumb.style.borderColor = contrastingInk(opaque);

    hueStrip.querySelector('.cp-strip-thumb').style.left = `${(hsv.h / 360) * 100}%`;
    alphaStrip.querySelector('.cp-alpha-ink').style.background =
      `linear-gradient(to right, ${opaque}00, ${opaque})`;
    alphaStrip.querySelector('.cp-strip-thumb').style.left = `${alpha * 100}%`;

    if (!skipHex) hexInput.value = currentColour().toUpperCase();
    rInput.value = rgb.r;
    gInput.value = rgb.g;
    bInput.value = rgb.b;
    aInput.value = Math.round(alpha * 100);
    root.classList.toggle('no-alpha', !allowAlpha);
  }

  function emit(live) {
    const colour = currentColour();
    paint();
    report(colour, live);
    if (!live) noteColourUsed(colour);
  }

  // --- dragging the two-dimensional field and the strips --------------------

  /**
   * Pointer capture, so a drag that leaves the element keeps tracking. Without
   * it, dragging the hue strip past its end abandons the gesture mid-colour and
   * leaves the store transaction open.
   */
  function draggable(element, onMove) {
    let dragging = false;
    const position = (event) => {
      const box = element.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
        y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
      };
    };
    element.addEventListener('pointerdown', (event) => {
      dragging = true;
      element.setPointerCapture(event.pointerId);
      onMove(position(event), true);
      event.preventDefault();
    });
    element.addEventListener('pointermove', (event) => {
      if (dragging) onMove(position(event), true);
    });
    const end = (event) => {
      if (!dragging) return;
      dragging = false;
      element.releasePointerCapture?.(event.pointerId);
      onMove(position(event), false);
    };
    element.addEventListener('pointerup', end);
    element.addEventListener('pointercancel', end);
  }

  draggable(field, ({ x, y }, live) => {
    hsv = { ...hsv, s: x, v: 1 - y };
    emit(live);
  });
  draggable(hueStrip, ({ x }, live) => {
    hsv = { ...hsv, h: x * 360 };
    emit(live);
  });
  draggable(alphaStrip, ({ x }, live) => {
    alpha = x;
    emit(live);
  });

  // --- typed entry ---------------------------------------------------------

  /**
   * Enter in any of the value boxes means "that is the colour, I am done".
   *
   * The `change` handlers below already commit the value, but committing is not
   * finishing: a user who types a hex and presses Enter has made a discrete
   * choice exactly as much as one who clicked a swatch, and leaving the popover
   * up afterwards reads as the app having ignored the Enter.
   *
   * Bound on the row rather than per input so a new field cannot be added
   * without it. The `change` fires first, because Enter commits an input before
   * keydown finishes propagating.
   */
  function commitOnEnter(event) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    event.target.blur(); // fires `change`, which commits
    close();
  }

  for (const input of [hexInput, rInput, gInput, bInput, aInput]) {
    input.addEventListener('keydown', commitOnEnter);
  }

  hexInput.addEventListener('input', () => {
    const rgb = parseColour(hexInput.value);
    if (!rgb) return; // mid-typing; leave the swatch alone rather than flashing black
    hsv = rgbToHsv(rgb);
    alpha = rgb.a;
    paint({ skipHex: true });
    report(currentColour(), true);
  });
  hexInput.addEventListener('change', () => {
    const rgb = parseColour(hexInput.value);
    if (!rgb) {
      paint(); // put back what the colour actually is
      return;
    }
    emit(false);
  });

  for (const [input, key] of [
    [rInput, 'r'],
    [gInput, 'g'],
    [bInput, 'b'],
  ]) {
    input.addEventListener('change', () => {
      const rgb = { ...hsvToRgb(hsv), [key]: Number(input.value) };
      hsv = rgbToHsv(rgb);
      emit(false);
    });
  }
  aInput.addEventListener('change', () => {
    alpha = Math.min(1, Math.max(0, Number(aInput.value) / 100));
    emit(false);
  });

  async function pickFromScreen() {
    if (!hasEyeDropper) return;
    try {
      const { sRGBHex } = await new window.EyeDropper().open();
      const rgb = parseColour(sRGBHex);
      if (!rgb) return;
      hsv = rgbToHsv(rgb);
      emit(false);
      close(); // picking off the screen is a completed choice, like a swatch
    } catch {
      /* the user pressed Escape during the pick; nothing to report */
    }
  }

  // --- swatches ------------------------------------------------------------

  function swatchButton(colour, { removable = false } = {}) {
    return el(
      'button',
      {
        type: 'button',
        class: 'cp-swatch',
        title: removable ? `${colour} — alt-click to remove` : colour,
        on: {
          click: (event) => {
            // Alt-click removes the swatch. That is housekeeping, not a choice
            // of colour, so the picker stays up for the next one.
            if (removable && event.altKey) {
              removeSwatch(colour).then(renderSwatches);
              return;
            }
            const rgb = parseColour(colour);
            if (!rgb) return;
            hsv = rgbToHsv(rgb);
            alpha = rgb.a;
            emit(false);
            // A swatch is a DISCRETE choice -- the user picked a colour, in one
            // click, and is done. Leaving the picker up after it is the
            // difference between a menu and a thing you have to dismiss.
            // (The square and the strips are continuous controls and stay open:
            // you drag those until they look right.)
            close();
          },
        },
      },
      el('span', { class: 'colour-ink', style: { background: colour } }),
    );
  }

  function renderSwatches() {
    const { recentColours, savedSwatches } = prefs();
    render(
      recentRow,
      recentColours.length === 0
        ? el('span', { class: 'hint', text: 'None yet.' })
        : recentColours.map((colour) => swatchButton(colour)),
    );
    render(
      savedRow,
      savedSwatches.length === 0
        ? el('span', { class: 'hint', text: 'Press + to keep one.' })
        : savedSwatches.map((colour) => swatchButton(colour, { removable: true })),
    );
  }

  // --- opening and closing -------------------------------------------------

  function place(anchor) {
    const box = anchor.getBoundingClientRect();
    const width = root.offsetWidth || 260;
    const height = root.offsetHeight || 360;
    const left = Math.min(Math.max(8, box.left), window.innerWidth - width - 8);
    // Below the field, unless that would run off the bottom -- then above it.
    const below = box.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, box.top - height - 6) : below;
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
  }

  /**
   * Everything outside the popover dismisses it. Two cases need naming:
   *
   * - A press on the anchor that opened it is a TOGGLE. It closes here, and
   *   `toggleSuppressedFor` stops the click that follows from reopening it.
   * - A press on a *different* colour field also closes properly (so the old
   *   owner's `onClose` runs) and then lets that field open itself on click.
   */
  function onDocumentPointerDown(event) {
    if (root.contains(event.target)) return;
    const field = event.target.closest?.('.colour-field');
    if (field && field === currentAnchor) toggleSuppressedFor = field;
    close();
  }

  function onDocumentKeyDown(event) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      const rgb = parseColour(openingValue);
      if (rgb) {
        hsv = rgbToHsv(rgb);
        alpha = rgb.a;
        paint();
        report(openingValue, false);
      }
      close();
    }
  }

  /**
   * The single exit. Idempotent, and it hands `onClose` back to the caller
   * before clearing it, so a handler that reopens the picker (a field being
   * re-clicked) cannot be mistaken for the old owner.
   */
  function close() {
    if (!isOpen) return;
    isOpen = false;
    currentAnchor = null;
    root.hidden = true;
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    const notify = reportClosed;
    reportClosed = () => {};
    report = () => {};
    notify();
  }

  return {
    element: root,
    close,
    isOpenFor: (anchor) => isOpen && currentAnchor === anchor,
    open(options) {
      // Whoever had it gets told before anyone else takes it.
      close();
      openingValue = options.value;
      allowAlpha = options.allowAlpha;
      report = options.onChange;
      reportClosed = options.onClose ?? (() => {});
      currentAnchor = options.anchor;
      const rgb = parseColour(options.value) ?? { r: 0, g: 0, b: 0, a: 1 };
      hsv = rgbToHsv(rgb);
      alpha = allowAlpha ? rgb.a : 1;

      root.hidden = false;
      isOpen = true;
      paint();
      renderSwatches();
      place(options.anchor);
      hexInput.focus({ preventScroll: true });
      hexInput.select();

      // Capture phase, so a click on a canvas that stops propagation still closes us.
      document.addEventListener('pointerdown', onDocumentPointerDown, true);
      document.addEventListener('keydown', onDocumentKeyDown, true);
    },
  };
}

/** True when this browser can pick a colour off the screen. For the UI to explain. */
export function eyedropperAvailable() {
  return hasEyeDropper;
}

/** Re-exported so callers styling a native control still have one place to ask. */
export { opaqueHex, alphaOf };
