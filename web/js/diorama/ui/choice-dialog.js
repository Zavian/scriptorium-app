/**
 * choice-dialog.js -- a modal that asks one question, offers two or three answers,
 * and resolves to the one that was picked. Optionally with a text field in it.
 *
 * ============================================================================
 * WHY NOT `window.confirm` / `window.prompt`.
 * ============================================================================
 *
 * Three of this stage's four features need to ask the user something before doing
 * something irreversible, and all three questions have the same shape: a short
 * explanation, and two or three named outcomes.
 *
 *   - "Load map…" on a workspace with layers in it: replace the image and keep the
 *     layers, or start again and lose them? CLAUDE.md recorded that this button
 *     silently discarded the layers, and a silent discard is the defect.
 *   - The replacement map is a different size: scale the polygons, or keep their
 *     pixel coordinates? Both are reasonable and the tool cannot know which.
 *   - Where should exports go? One path, typed.
 *
 * `confirm` can express exactly one of those (two outcomes, both unnamed -- "OK"
 * and "Cancel"), so the user reads the question and then guesses which button means
 * which. `prompt` can express the third and cannot explain itself. Both are also
 * unstyled OS dialogs in an app that has a modal of its own already, and in Chrome
 * both are blocked outright in some contexts, which would turn "ask the user" into
 * "do nothing".
 *
 * ============================================================================
 * WHAT MAKES IT REUSABLE RATHER THAN JUST GENERAL.
 * ============================================================================
 *
 * The thing every one of these questions needs is that THE BUTTONS ARE NAMED AFTER
 * WHAT THEY DO. "Scale the layers" / "Keep pixel coordinates" / "Cancel" is readable
 * without the question above it; "OK" / "Cancel" is not readable even with it. So
 * the API is a list of `{ id, label, hint }` and nothing else -- no "variant", no
 * `danger: true`, no icon slot. Those are the parts of a dialog component that get
 * added speculatively and then make the next caller work around them.
 *
 * It borrows `.export-overlay` and `.export-dialog` from the export panel rather
 * than growing a second modal style. One app, one modal.
 *
 * Escape and a backdrop click both resolve to `null`, which every caller has to
 * handle anyway, because "the user closed the question" and "the user chose cancel"
 * are the same outcome and giving them two spellings would mean every caller
 * checking for both.
 */

import { el, render } from '../../ui/dom.js';

/**
 * Asks a question and resolves with the id of the chosen answer, or null.
 *
 * @param {Object} options
 * @param {HTMLElement} options.host Where the overlay is appended (the page body).
 * @param {string} options.title
 * @param {string|string[]} options.message One paragraph, or several.
 * @param {Array<{id: string, label: string, hint?: string}>} options.choices
 *   In order. The FIRST is focused and is what Enter picks, so put the one you would
 *   recommend first -- a dialog whose default answer is the destructive one is a
 *   dialog that destroys things.
 * @param {?{label: string, value: string, placeholder?: string}} [options.field]
 *   An optional text input. Its value is handed to the resolver alongside the id.
 * @returns {Promise<?{choice: string, value: string}>}
 */
export function askChoice({ host, title, message, choices, field = null }) {
  return new Promise((resolve) => {
    let input = null;
    /** Guards against a second resolve from, say, Escape landing after a click. */
    let settled = false;

    const finish = (choice) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(choice === null ? null : { choice, value: input ? input.value : '' });
    };

    /**
     * CAPTURING, on the document.
     *
     * The workspace's own keydown handler is on `window` and answers to Escape, P, D,
     * Delete and the arrow keys. While this dialog is up, none of those should reach
     * the canvas -- an Escape meant for the question would also cancel a draft, and
     * a Delete would remove a layer behind the modal. A capturing listener runs
     * before the bubbling one on `window`, and `stopPropagation` there means the
     * workspace never sees the key.
     */
    function onKey(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
        return;
      }
      if (event.key === 'Enter' && (!input || event.target === input)) {
        event.preventDefault();
        event.stopPropagation();
        finish(choices[0]?.id ?? null);
        return;
      }
      // Everything else is swallowed too, but only for keys the workspace would
      // have acted on -- typing into the field has to keep working.
      if (!input || event.target !== input) event.stopPropagation();
    }

    const paragraphs = Array.isArray(message) ? message : [message];

    if (field) {
      input = el('input', {
        type: 'text',
        class: 'choice-field',
        id: 'choice-dialog-field',
        value: field.value ?? '',
        placeholder: field.placeholder ?? '',
        spellcheck: false,
      });
    }

    const overlay = el('div', {
      class: 'export-overlay',
      id: 'choice-overlay',
      on: {
        click: (event) => {
          if (event.target === overlay) finish(null);
        },
      },
    });
    host.append(overlay);

    render(
      overlay,
      el(
        'div',
        { class: 'export-dialog choice-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        el('h2', { text: title }),
        paragraphs.map((text) => el('p', { class: 'hint', text })),
        field
          ? el('label', { class: 'field' }, el('span', { text: field.label }), input)
          : null,
        el(
          'div',
          { class: 'choice-actions' },
          choices.map((choice, index) =>
            el(
              'button',
              {
                type: 'button',
                class: 'button',
                id: `choice-${choice.id}`,
                // `is-primary` on the first one, which is also the one Enter picks.
                // The two have to agree or the keyboard and the eye disagree about
                // what the default is.
                ...(index === 0 ? { 'data-primary': 'yes' } : {}),
                on: { click: () => finish(choice.id) },
              },
              el('span', { class: 'choice-label', text: choice.label }),
              choice.hint ? el('span', { class: 'choice-hint', text: choice.hint }) : null,
            ),
          ),
        ),
      ),
    );

    document.addEventListener('keydown', onKey, true);
    // The field first when there is one, so a typed answer needs no click to begin.
    (input ?? overlay.querySelector('[data-primary]'))?.focus();
    input?.select();
  });
}
