/**
 * choice-dialog.js -- one question, two or three named answers, and optionally a text field.
 *
 * NOT `window.confirm`: the answers are named after what they do, so they read without the
 * question over them. The FIRST is the one you would recommend: it has the focus and Enter
 * takes it. Escape and a press outside both answer `null`, the same as cancelling.
 */

import { el } from './dom.js';
import { button, modal, note } from './parts.js';

/**
 * @param {Object} options
 * @param {string} options.title
 * @param {string|string[]} options.message One paragraph, or several.
 * @param {Array<{id: string, label: string, hint?: string}>} options.choices
 * @param {?{label: string, value: string, placeholder?: string}} [options.field]
 * @returns {Promise<?{choice: string, value: string}>}
 */
export function askChoice({ title, message, choices, field = null }) {
  return new Promise((resolve) => {
    const input = field && el('input', { type: 'text', class: 'box', id: 'choice-dialog-field', 'aria-label': field.label, value: field.value ?? '', placeholder: field.placeholder ?? '', spellcheck: false, on: {
      keydown: (event) => event.key === 'Enter' && answer(choices[0].id),
    } });
    const answer = (choice) => {
      resolve(choice && { choice, value: input?.value ?? '' });
      shown.close();
    };
    const buttons = choices.map(({ id, label, hint }, i) => el('button', { type: 'button', class: `answer${i ? '' : ' is-main'}`, id: `choice-${id}`, on: { click: () => answer(id) } }, el('strong', { text: label }), hint && el('span', { text: hint })));
    const shown = modal({ id: 'choice-overlay', label: title, onClose: () => resolve(null), inside: [
      el('h2', { text: title }),
      [message].flat().filter(Boolean).map((text) => note(text)),
      field && el('label', { class: 'block' }, el('span', { class: 'name', text: field.label }), input),
      el('div', { class: 'answers' }, buttons),
      button({ id: 'choice-cancel', text: 'Cancel', onClick: () => shown.close() }),
    ].flat() });
    (input ?? buttons[0]).focus();
    input?.select();
  });
}
