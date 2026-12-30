/**
 * variable-picker.js -- variables (CLAUDE.md decision 66): the list beside the card to pick one
 * for a setting, and the window with all of them, to name, change and put on each other.
 */

import { el } from '../ui/dom.js';
import { lineIcon } from '../ui/drawn.js';
import { numberBox } from '../ui/number-box.js';
import { apart, box, button, choice, note, sizedWindow, smallButton } from '../ui/parts.js';
import { VALUE, fits, follows, readSetting, signed, valueOf } from './variables.js';

const nice = (value) => String(Number(value.toFixed(2)));
const some = (count, word) => count > 0 && `${count} ${word}${count === 1 ? '' : 's'}`;
/** @param {number} outlines, variables How many use it. */
const used = (outlines, variables = 0) => {
  const by = [some(outlines, 'outline'), some(variables, 'variable')].filter(Boolean);
  return by.length ? `Used by ${by.join(' and ')}` : 'Not used yet';
};

export function createVariablePicker({ host, state, actions, sync }) {
  const { watch } = sync;
  /** The button it was opened from. */
  let open = null;
  const inside = el('div', { class: 'block' });
  const about = note();
  const popover = box({ place: 'beside', id: 'variable-popover', title: 'Variables', about, onClose: () => close(true), inside: [inside] });
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Variables');
  popover.hidden = true;
  host.append(popover);

  const basedOn = (id) => actions.variables().filter((one) => one.from?.id === id).length;
  const linked = (key) => actions.variables().find((one) => one.id === state.links[key]?.id) ?? null;

  function close(refocus = false) {
    if (!open) return;
    const { anchor } = open;
    open = null;
    popover.hidden = true;
    anchor.setAttribute('aria-expanded', 'false');
    if (refocus) anchor.focus();
    sync.update();
  }

  function show(anchor, key, label) {
    if (open?.anchor === anchor) return close();
    close();
    all.close();
    open = { anchor };
    anchor.setAttribute('aria-expanded', 'true');
    const now = linked(key);
    const value = readSetting(key, state);
    const name = el('input', { type: 'text', class: 'box', id: 'variable-name', maxlength: 40, placeholder: 'Name, like Castle tower', 'aria-label': 'Name of the new variable' });
    const save = (event) => {
      event.preventDefault();
      if (!name.value.trim()) return name.focus();
      actions.saveVariable(key, name.value);
      close(true);
    };
    let by = state.links[key]?.offset ?? 0;
    const offset = numberBox({ id: 'variable-offset', class: 'box', 'aria-label': 'Plus or minus', min: -VALUE.max, max: VALUE.max, step: 0.1, live: true, read: () => by, write: (next) => {
      by = Number(next.toFixed(2));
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
    const buttons = list.map((one) => el('button', { type: 'button', class: `variable-pick${one === now ? ' is-on' : ''}`, on: { click: choose(one.id) } }, el('span', {}, el('strong', { text: one.name }), el('small', { text: used(actions.usesOf(one.id), basedOn(one.id)) })), el('strong', {})));
    const refresh = () => buttons.forEach((node, i) => {
      const result = valueOf({ offset: by }, list[i]);
      node.disabled = !fits(key, result);
      node.title = node.disabled ? `${nice(result)} does not fit here` : '';
      node.lastChild.textContent = nice(result);
    });
    refresh();
    about.textContent = list.length ? `Pick one for ${label}` : 'A number with a name, to use in many places';
    inside.replaceChildren(...[
      list.length && el('div', { class: 'variable-list' }, buttons),
      list.length && el('label', { class: 'offset' }, el('span', {}, el('span', { class: 'name', text: 'Plus or minus' }), note('Keeps a roof above its tower')), offset.box),
      list.length && button({ id: 'variable-change', text: 'Change them', onClick: manage }),
      now && button({ id: 'variable-unlink', text: 'Stop using a variable here', onClick: choose(null) }),
      apart(el('form', { class: 'block', on: { submit: save } }, el('label', { class: 'name', for: 'variable-name', text: `Save ${now && by ? `${now.name}${signed(by)}` : nice(value)} as a new one` }), el('div', { class: 'save-new' }, name, el('button', { type: 'submit', class: 'button', id: 'variable-save', text: 'Save' })))),
    ].filter(Boolean));
    if (!list.length) inside.lastChild.classList.remove('is-apart');
    popover.hidden = false;
    (list.length ? popover.querySelector('.variable-pick:not(:disabled)') : name)?.focus();
  }

  // --- all of them ---------------------------------------------------------------------

  const rows = new Map();
  const list = el('div', { class: 'variable-list', id: 'variable-rows' });
  const empty = note('There are none yet. A variable is a number with a name, like how tall your castle towers are.');
  const add = button({ id: 'variable-add', text: 'New variable', line: 'plus', onClick: () => {
    const id = actions.addVariable();
    if (id) rows.get(id).name.select();
  } });
  const all = sizedWindow({
    id: 'variable-window', title: 'Variables', about: 'Change one and all that use it follow', host, width: '88rem',
    content: el('div', { class: 'block' }, empty, list, add),
    // The map is behind it, but undoing still works. In a box, the browser undoes the typing.
    keys: (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.target.matches?.('input, select')) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      actions[key === 'y' || event.shiftKey ? 'redo' : 'undo']();
    },
    onClose: () => sync.update(),
  });

  function manage() {
    close();
    all.open();
    sync.update();
    (list.querySelector('input') ?? add).focus();
  }

  function row(id) {
    const one = () => actions.variables().find((each) => each.id === id);
    const updates = [];
    const watchRow = (fn) => updates.push(fn);
    // Everything typed between coming into a box and leaving it is one undo step.
    let typing = {};
    const name = el('input', { type: 'text', class: 'box', maxlength: 40, 'aria-label': 'Name', on: { change: () => actions.setVariable(id, { name: name.value }) } });
    // On another one, it is how much over or under that.
    const value = numberBox({
      class: 'box', 'aria-label': 'Value', min: -VALUE.max, max: VALUE.max, step: 0.1, live: true, plus: () => Boolean(one()?.from), focus: () => (typing = {}),
      read: () => one()?.from?.offset ?? one()?.value ?? 0,
      write: (next) => actions.setVariable(id, one().from ? { offset: next } : { value: next }, typing),
    });
    const base = choice({
      watch: watchRow, label: 'Based on', id: `variable-from-${id}`, title: 'Another variable it stays a little over or under',
      items: () => [['', 'Nothing'], ...actions.variables().filter((each) => each.id !== id && !follows(actions.variables(), each.id, id)).map((each) => [each.id, each.name])],
      read: () => one().from?.id ?? '',
      write: (from) => actions.setVariable(id, { from: from || null }),
    });
    const comes = el('strong', { class: 'variable-total' });
    const uses = note();
    const element = el('div', { class: 'variable-row' }, name, value.box, smallButton({ icon: 'bin', label: 'Delete', title: 'Delete this variable. What uses it keeps its number.', onClick: () => actions.removeVariable(id) }), base, comes, uses);
    const update = () => {
      for (const fn of updates) fn();
      const { from, value: total, name: called } = one();
      if (document.activeElement !== name) name.value = called;
      value.update();
      value.box.setAttribute('aria-label', from ? 'Plus or minus' : 'Value');
      element.classList.toggle('is-based', Boolean(from));
      comes.textContent = from ? `= ${nice(total)}` : '';
      uses.textContent = used(actions.usesOf(id), basedOn(id));
    };
    return { element, name, update };
  }

  function refreshRows() {
    if (!all.isOpen) return;
    const ids = actions.variables().map((one) => one.id);
    for (const [id, { element }] of rows) {
      if (ids.includes(id)) continue;
      element.remove();
      rows.delete(id);
    }
    for (const id of ids) {
      if (!rows.has(id)) {
        rows.set(id, row(id));
        list.append(rows.get(id).element);
      }
      rows.get(id).update();
    }
    empty.hidden = ids.length > 0;
  }
  watch(refreshRows);

  // In the capture phase, because the canvas keeps its own presses to itself. The window
  // with all of them stays open: numbers are changed there while looking at what they do.
  document.addEventListener('pointerdown', (event) => open && !popover.contains(event.target) && !open.anchor.contains(event.target) && close(), true);
  popover.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') close(true);
  });

  return {
    close() {
      close();
      all.close();
    },
    isManaging: () => all.isOpen,
    toggle: () => (all.isOpen ? all.close() : manage()),
    /** The button beside a number, and the variable it is linked to, which opens the same list. */
    forSetting(key, label) {
      const node = el('button', { type: 'button', class: 'link-button', id: `link-${key}`, 'aria-haspopup': 'dialog', 'aria-expanded': 'false', on: { click: () => show(node, key, label) } }, lineIcon('link'));
      const text = el('span', {});
      const below = el('button', { type: 'button', class: 'linked', title: 'Change the variable', on: { click: () => show(node, key, label) } }, text, lineIcon('right'));
      // A press on it must not count as one outside the list, or the click would open it again.
      below.addEventListener('pointerdown', (event) => event.stopPropagation());
      watch(() => {
        const now = linked(key);
        const offset = now && signed(state.links[key].offset);
        node.classList.toggle('is-on', now !== null);
        const about = now ? `${label} is ${now.name}${offset}` : `Use a variable for ${label}, or save this number as one`;
        if (node.getAttribute('aria-label') !== about) node.title = about;
        node.setAttribute('aria-label', about);
        below.hidden = !now;
        text.replaceChildren(...(now ? [now.name, ...(offset ? [el('b', { text: offset })] : [])] : []));
      });
      return { beside: node, below };
    },
  };
}
