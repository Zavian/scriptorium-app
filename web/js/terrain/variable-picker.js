/**
 * variable-picker.js -- the little list of variables beside a number box, and the tab where
 * they are renamed and changed (CLAUDE.md decision 66).
 */

import { el } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { numberBox } from './number-box.js';
import { VALUE, fits, readSetting, signed, valueOf } from './variables.js';

const SIGN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4C5.5 4 6.5 7 6.5 9S5.5 12 4 12c1.5 0 2.5 1 2.5 3S5.5 20 8 20M16 4c2.5 0 1.5 3 1.5 5s1 3 2.5 3c-1.5 0-2.5 1-2.5 3s1 5-1.5 5M10 9.5l4 5M14 9.5l-4 5"/></svg>';
const nice = (value) => String(Number(value.toFixed(2)));

export function createVariablePicker({ state, actions, watch }) {
  let open = null;
  const popover = el('div', { class: 'tp-variables', id: 'variable-popover', role: 'dialog', 'aria-label': 'Variables', hidden: true });
  document.body.append(popover);

  const linked = (key) => actions.variables().find((one) => one.id === state.links[key]?.id) ?? null;

  function close(refocus = false) {
    if (!open) return;
    const { anchor } = open;
    open = null;
    popover.hidden = true;
    anchor.setAttribute('aria-expanded', 'false');
    if (refocus) anchor.focus();
  }

  function show(anchor, key, label) {
    if (open?.anchor === anchor) return close();
    close();
    open = { anchor };
    anchor.setAttribute('aria-expanded', 'true');
    const now = linked(key);
    const value = readSetting(key, state);
    const name = el('input', { type: 'text', id: 'variable-name', maxlength: 40, placeholder: 'Name, like Castle tower', 'aria-label': 'Name of the new variable' });
    const save = (event) => {
      event.preventDefault();
      if (!name.value.trim()) return name.focus();
      actions.saveVariable(key, name.value);
      close(true);
    };
    let by = state.links[key]?.offset ?? 0;
    const offset = numberBox({ id: 'variable-offset', min: -VALUE.max, max: VALUE.max, step: 0.1, live: true, read: () => by, write: (value) => {
      by = Number(value.toFixed(2));
      // On something linked it shows at once; otherwise it waits for a variable to be picked.
      const one = linked(key);
      if (one && fits(key, valueOf({ offset: by }, one))) actions.link(key, one.id, by);
      refresh();
    } });
    const choose = (id) => () => {
      actions.link(key, id, by);
      close(true);
    };
    const list = actions.variables();
    const buttons = list.map((one) => el('button', { type: 'button', class: one === now ? 'is-on' : '', on: { click: choose(one.id) } }, el('span', { text: one.name }), el('span', {})));
    const refresh = () => buttons.forEach((button, i) => {
      const result = valueOf({ offset: by }, list[i]);
      button.disabled = !fits(key, result);
      button.title = button.disabled ? `${nice(result)} does not fit here` : '';
      button.lastChild.textContent = nice(result);
    });
    refresh();
    popover.replaceChildren(
      el('h3', { text: label }),
      list.length
        ? el('div', { class: 'tp-variable-list' }, buttons)
        : el('p', { class: 'tp-hint', text: 'No variables yet. Save this number as the first one.' }),
      list.length ? el('label', { class: 'tp-variable-offset' }, el('span', { class: 'tp-hint', text: 'Offset, like 0.3 or -0.1' }), offset.box) : '',
      now ? el('button', { type: 'button', class: 'button', id: 'variable-unlink', text: `Unlink from ${now.name}`, on: { click: choose(null) } }) : '',
      el('form', { on: { submit: save } }, el('label', { class: 'tp-hint', for: 'variable-name', text: `Save ${nice(value)} as a variable` }), el('div', { class: 'tp-variable-new' }, name, el('button', { type: 'submit', class: 'button', id: 'variable-save', text: 'Save' }))),
    );
    popover.hidden = false;
    const at = anchor.parentElement.getBoundingClientRect();
    popover.style.left = `${Math.min(at.right + 20, innerWidth - popover.offsetWidth - 8)}px`;
    popover.style.top = `${Math.max(8, Math.min(at.top - 10, innerHeight - popover.offsetHeight - 8))}px`;
    (list.length ? popover.querySelector('button:not(:disabled)') : name).focus();
  }

  // In the capture phase, because the canvas keeps its own presses to itself.
  document.addEventListener('pointerdown', (event) => open && !popover.contains(event.target) && !open.anchor.contains(event.target) && close(), true);
  window.addEventListener('resize', () => close());
  popover.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') close(true);
  });

  return {
    /** The button in a number box, and the name of the variable it is linked to under it. */
    forSetting(key, label) {
      const button = el('button', { type: 'button', class: 'tp-link', id: `link-${key}`, html: SIGN, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', on: { click: () => show(button, key, label) } });
      const name = el('span', { class: 'tp-linked' });
      watch(() => {
        const now = linked(key);
        button.classList.toggle('is-on', now !== null);
        button.title = now ? `${label} is ${now.name}${signed(state.links[key].offset)}` : `Use a variable for ${label}, or save this number as one`;
        button.setAttribute('aria-label', button.title);
        name.hidden = !now;
        name.textContent = now ? now.name + signed(state.links[key].offset) : '';
      });
      return { button, name };
    },
  };
}

/** Every variable with its name, its number and what uses it. */
export function createVariableList({ actions, watch }) {
  const list = el('div', { class: 'tp-stack', id: 'variable-rows' });
  const empty = el('p', { class: 'tp-hint', text: 'A variable is a number with a name, like how tall your castle towers are. Pick it in any number box with the button beside the number.' });
  const rows = new Map();

  function row(id) {
    // Everything typed between coming into a box and leaving it is one undo step.
    let typing = {};
    const name = el('input', { type: 'text', maxlength: 40, 'aria-label': 'Name', on: { change: () => actions.setVariable(id, { name: name.value }) } });
    const value = numberBox({
      'aria-label': 'Value', ...VALUE, step: 0.1, live: true, focus: () => (typing = {}),
      read: () => actions.variables().find((one) => one.id === id)?.value ?? 0,
      write: (next) => actions.setVariable(id, { value: next }, typing),
    });
    const remove = el('button', { type: 'button', class: 'tp-remove', title: 'Delete this variable. What uses it keeps its number.', 'aria-label': 'Delete', on: { click: () => actions.removeVariable(id) } }, icon('remove'));
    const uses = el('p', { class: 'tp-hint' });
    const element = el('div', { class: 'tp-variable' }, name, value.box, remove, uses);
    const update = () => {
      const one = actions.variables().find((each) => each.id === id);
      if (!one) return;
      if (document.activeElement !== name) name.value = one.name;
      value.update();
      const count = actions.usesOf(id);
      uses.textContent = count ? `Used by ${count} outline${count === 1 ? '' : 's'}` : 'Not used by an outline yet';
    };
    return { element, name, update };
  }

  watch(() => {
    const ids = actions.variables().map((one) => one.id);
    for (const id of [...rows.keys()]) {
      if (ids.includes(id)) continue;
      rows.get(id).element.remove();
      rows.delete(id);
    }
    for (const id of ids) {
      if (!rows.has(id)) rows.set(id, row(id));
      if (!rows.get(id).element.isConnected) list.append(rows.get(id).element);
      rows.get(id).update();
    }
    empty.hidden = ids.length > 0;
  });
  const add = el('button', { type: 'button', class: 'button', id: 'variable-add', text: 'New variable', on: { click: () => {
    const id = actions.addVariable();
    if (id) rows.get(id).name.select();
  } } });
  return [
    el('section', {}, empty, list, add),
    el('p', { class: 'tp-hint', text: 'Change a number here and every outline linked to it follows. Moving a slider on an outline unlinks just that setting. Brush strokes use the number once and stay as they are.' }),
  ];
}
