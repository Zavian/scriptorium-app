/**
 * number-box.js -- a box for a number that also works out sums (CLAUDE.md decision 68).
 *
 * It is a text box, because a browser's own number box refuses `*` and `/` and reports
 * anything that is not a finished number as empty. The arrow keys are put back by hand.
 */

import { el } from './dom.js';

/** What a sum comes to: `+ - * /` and brackets. Null when it is not one, or not finished. */
export function sum(text) {
  const parts = text.replaceAll(',', '.').replaceAll('×', '*').replaceAll('÷', '/').match(/\d+\.?\d*|\.\d+|\S/g) ?? [];
  let at = 0;
  const one = () => {
    const part = parts[at];
    at += 1;
    if (part === '-') return -one();
    if (part === '+') return one();
    if (part !== '(') return /\d/.test(part ?? '') ? Number(part) : NaN;
    const inside = added();
    at += 1;
    return parts[at - 1] === ')' ? inside : NaN;
  };
  const times = () => {
    let value = one();
    while (parts[at] === '*' || parts[at] === '/') value = parts[at++] === '*' ? value * one() : value / one();
    return value;
  };
  function added() {
    let value = times();
    while (parts[at] === '+' || parts[at] === '-') value = parts[at++] === '+' ? value + times() : value - times();
    return value;
  }
  const value = added();
  // 3.7 - 3.4 is 0.30000000000000027 to a computer.
  return at === parts.length && Number.isFinite(value) ? Number(value.toFixed(4)) : null;
}

const plain = (text) => /^\s*[+-]?(\d+[.,]?\d*|[.,]\d+)\s*$/.test(text);

/**
 * @param {Object} options
 * @param {function(): boolean} [options.plus] Whether it shows a plus in front, for a difference.
 * @param {boolean} [options.live] A plain number counts while it is typed. A sum always
 *   waits for Enter or leaving the box, or half of it would be used on the way.
 */
export function numberBox({ read, write, min, max, step = 1, live = false, plus = () => false, focus = () => {}, ...props }) {
  const text = () => `${plus() && read() >= 0 ? '+' : ''}${Number(read().toFixed(step < 1 ? 2 : 0))}`;
  const put = (value) => {
    const fitted = Math.min(max, Math.max(min, value));
    if (fitted !== read()) write(fitted);
  };
  const settle = (value) => {
    if (value !== null) put(value);
    box.value = text();
  };
  const box = el('input', {
    type: 'text', inputmode: 'decimal', autocomplete: 'off', title: 'A number, or a sum like 3.7-3.4', ...props,
    on: {
      focus,
      input: () => live && plain(box.value) && put(sum(box.value)),
      change: () => settle(sum(box.value)),
      keydown: (event) => {
        const way = { ArrowUp: 1, ArrowDown: -1 }[event.key];
        if (!way) return;
        event.preventDefault();
        settle(Number(((sum(box.value) ?? read()) + way * step).toFixed(4)));
      },
    },
  });
  box.value = text();
  /** Shows the number there is now, unless something is being typed. */
  const update = () => {
    if (document.activeElement !== box) box.value = text();
  };
  return { box, update };
}
