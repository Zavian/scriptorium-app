/**
 * icons.js -- every icon in Scriptorium, by name, from a vendored icon font.
 *
 * THE PROBLEM THIS SOLVES. Until now the app drew its icons with Unicode symbol
 * characters, and whether one appears depends on which fonts the machine happens to
 * have. Stage 2 of the diorama maker shipped a duplicate button drawn with U+29C9
 * and it rendered as an empty box, because Misc Math Symbols-B is thinly covered by
 * UI fonts. Nothing could catch it: `textContent === '⧉'` is true whether the glyph
 * draws or not. The workaround at the time was a rule -- "stay inside Dingbats and
 * Geometric Shapes" -- which nobody will remember in six months and which also caps
 * the icon vocabulary at whatever those blocks contain. There is no magic wand in
 * Dingbats, and the diorama maker now needs one.
 *
 * So the icons come from a font this project ships: `web/vendor/material-symbols/`,
 * a 2.2 KB subset of Google's Material Symbols Outlined holding exactly the glyphs
 * below. Local, offline, no CDN, no build step -- the reasoning is at the top of
 * that folder's CSS.
 *
 * NAMES, NOT CODEPOINTS, AT THE CALL SITES. `icon('duplicate')` rather than
 * `text: ''`. A bare escape in a panel is no more readable than the Unicode
 * glyph it replaced and gives a future reader nothing to search for. The table
 * below is the ONE place a codepoint appears, and each row carries its upstream
 * Material Symbols name so the icon can be looked up, changed, or added to the
 * subset.
 *
 * ADDING AN ICON is two steps and both are here:
 *   1. Add a row below with the upstream name and codepoint (from
 *      fonts.google.com/icons, or the font's own cmap).
 *   2. Re-cut the subset so the glyph is actually in the file:
 *        python -m fontTools.subset material-symbols-outlined.ttf \
 *          --unicodes=<every codepoint in this table> --layout-features= \
 *          --flavor=woff2 --output-file=material-symbols-icons.woff2
 *      The full font is not committed -- it is 970 KB and is only ever input to
 *      that command. Fetch the static instance from Google Fonts when needed.
 *
 * STEP 2 IS THE ONE THAT BITES. A name added here without re-cutting the subset
 * renders as tofu, which is exactly the bug this module exists to end. That is why
 * `server/tools/diorama-smoke.js` MEASURES RENDERED INK for every icon on screen
 * rather than checking that the character is present: the character is always
 * present. Measuring is the check that caught the original tofu box.
 */

import { el } from './dom.js';

/**
 * Icon name -> Material Symbols codepoint.
 *
 * The keys are named for the JOB, not for the picture: `duplicate`, not
 * `content_copy`. A call site that says `icon('visible')` still reads correctly if
 * the glyph is later swapped for a different eye; one that says `icon('eye')` does
 * not. The upstream name is in the comment so the glyph is still findable.
 */
export const ICONS = {
  // --- shared: both workspaces ---------------------------------------------
  close: '', //            close
  duplicate: '', //        content_copy   (was U+29C9: the tofu box)
  remove: '', //           delete
  undo: '', //             undo
  redo: '', //             redo
  zoomIn: '', //           add
  zoomOut: '', //          remove
  visible: '', //          visibility     (was ●)
  hidden: '', //           visibility_off (was ○)
  locked: '', //           lock           (was 🔒 -- an emoji, so it rendered
  unlocked: '', //         lock_open         in colour and at the wrong weight)
  expanded: '', //         expand_more    (was ▾)
  collapsed: '', //        chevron_right  (was ▸)
  favourite: '', //        star           (★/☆ were two glyphs; see below)
  eyedropper: '', //       colorize       (was ⛏, a pickaxe, which is not one)

  // --- the diorama workspace ------------------------------------------------
  draw: '', //             polyline       (was ✎)
  closeShape: '', //       check
  exportAll: '', //        download       (was ⤓)
  fit: '', //              fit_screen
  zoomToLayer: '', //      center_focus_strong (was ⤢)
  detect: '', //           wand_stars -- the magic wand, and the reason an
  //                             icon font was needed: no symbol block has one
  loadMap: '', //          image
  benchmarkMap: '', //     map
  saveProject: '', //      save
  openProject: '', //      folder_open

  // --- the shared workspace shell (2026-10-08, decision 40) ----------------
  // The left tool rail and the right dock are the same component in both
  // workspaces, so their glyphs live here with the shared ones rather than in
  // a per-workspace block.
  select: '', //           arrow_selector_tool
  text: '', //             title
  imageLayer: '', //       image
  texture: '', //          texture
  newHandout: '', //       note_add
  fonts: '', //            text_fields
  isolate: '', //          filter_center_focus
  newGroup: '', //         create_new_folder
  group: '', //            folder
  project: '', //          folder_special
  rename: '', //           edit

  // --- layer masks (2026-10-08, decision 45) -------------------------------
  brush: '', //            brush
  mask: '', //             vignette -- the closest glyph to Photoshop's mask icon
  invertMask: '', //       invert_colors
  swap: '', //             swap_horiz
};

/**
 * ONE STAR, TWO STATES, BY COLOUR. `★` and `☆` were two different characters; the
 * vendored subset is the FILL=0 instance of Material Symbols, so it has an outlined
 * star and not a filled one. Shipping a second font for one filled glyph is not
 * worth 900 KB, so a favourite is the same star in the accent colour and a
 * non-favourite is the same star in the muted one -- which is how the rest of this
 * app's toggles already read (`.is-on` on an icon button).
 */

/**
 * An icon element.
 *
 * `aria-hidden` and `translate="no"`: the glyph is a Private Use Area codepoint, so
 * a screen reader would announce garbage and a page translator would try to
 * translate it. Every icon button in this app carries a `title`, which is what
 * actually names it.
 *
 * @param {keyof typeof ICONS} name
 * @param {Object} [options]
 * @param {string} [options.class] Extra classes, e.g. 'is-on'.
 * @returns {HTMLSpanElement}
 */
export function icon(name, { class: extra = '' } = {}) {
  const codepoint = ICONS[name];
  if (!codepoint) {
    // Loud rather than silent. A missing name would otherwise render as an empty
    // span -- indistinguishable from the tofu box this module replaced, which is
    // the one failure mode worth refusing to reproduce.
    console.warn(`[icons] no icon named "${name}"`);
  }
  return el('span', {
    class: ['ms-icon', extra].filter(Boolean).join(' '),
    text: codepoint ?? '?',
    'aria-hidden': 'true',
    translate: 'no',
  });
}

/**
 * An icon with a text label beside it, for the buttons that have both.
 *
 * Returns an ARRAY rather than a wrapper element, so it drops straight into `el()`'s
 * children without adding a box that the existing button CSS would then have to
 * know about. Keeping the icon pass from touching layout is what makes it a
 * like-for-like swap rather than a redesign.
 *
 * @returns {Array<Node>}
 */
export function iconLabel(name, label) {
  return [icon(name), el('span', { class: 'button-label', text: label })];
}

/**
 * Replaces an existing button's text content with an icon (and optionally a label).
 *
 * For the buttons that live in the HTML rather than being built by a panel. Doing
 * it from JS keeps the codepoints out of the markup -- an HTML file full of
 * `&#xe14c;` is the unreadable version of this whole problem.
 *
 * @param {string} id
 * @param {keyof typeof ICONS} name
 * @param {?string} [label] Omit for an icon-only button.
 */
export function setButtonIcon(id, name, label = null) {
  const button = document.getElementById(id);
  if (!button) return null;
  button.replaceChildren(...(label === null ? [icon(name)] : iconLabel(name, label)));
  return button;
}
