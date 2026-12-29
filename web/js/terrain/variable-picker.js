/**
 * variable-picker.js -- the panel of variables beside the card (CLAUDE.md decision 66): one
 * to pick for a setting, or all of them to rename and change.
 */

import { el } from '../ui/dom.js';
import { lineIcon } from '../ui/drawn.js';
import { numberBox } from '../ui/number-box.js';
import { apart, box, button, note, smallButton } from '../ui/parts.js';
import { VALUE, fits, readSetting, signed, valueOf } from './variables.js';

const nice = (value) => String(Number(value.toFixed(2)));
const used = (count) => (count ? `Used by ${count} outline${count === 1 ? '' : 's'}` : 'Not used yet');

export function createVariablePicker({ host, state, actions, sync }) {
  const { watch } = sync;
  /** What it was opened for: `{anchor, key, label}`, or `{all: true}` to change them. */
  let open = null;
  let rows = null;
  const inside = el('div', { class: 'block' });
  const about = note();
  const popover = box({ place: 'beside', id: 'variable-popover', title: 'Variables', about, onClose: () => close(true), inside: [inside] });
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Variables');
  popover.hidden = true;
  host.append(popover);

  const linked = (key) => actions.variables().find((one) => one.id === state.links[key]?.id) ?? null;

  function close(refocus = false) {
    if (!open) return;
    const { anchor } = open;
    open = null;
    rows = null;
    popover.hidden = true;
    anchor?.setAttribute('aria-expanded', 'false');
    if (refocus) anchor?.focus();
    sync.update();
  }

  function show(anchor, key, label) {
    if (open?.anchor === anchor && anchor) return close();
    close();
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
    const buttons = list.map((one) => el('button', { type: 'button', class: `variable-pick${one === now ? ' is-on' : ''}`, on: { click: choose(one.id) } }, el('span', {}, el('strong', { text: one.name }), el('small', { text: used(actions.usesOf(one.id)) })), el('strong', {})));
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
      apart(el('form', { class: 'block', on: { submit: save } }, el('label', { class: 'name', for: 'variable-name', text: `Save ${nice(value)} as a new one` }), el('div', { class: 'save-new' }, name, el('button', { type: 'submit', class: 'button', id: 'variable-save', text: 'Save' })))),
    ].filter(Boolean));
    if (!list.length) inside.lastChild.classList.remove('is-apart');
    popover.hidden = false;
    (list.length ? popover.querySelector('.variable-pick:not(:disabled)') : name)?.focus();
  }

  /** All of them, to rename, change and delete. */
  function manage() {
    close();
    open = { all: true };
    about.textContent = 'Change one and all that use it follow';
    const list = el('div', { class: 'variable-list', id: 'variable-rows' });
    const empty = note('There are none yet. A variable is a number with a name, like how tall your castle towers are.');
    const add = button({ id: 'variable-add', text: 'New variable', line: 'plus', onClick: () => {
      const id = actions.addVariable();
      if (id) rows.of.get(id).name.select();
    } });
    inside.replaceChildren(empty, list, add);
    rows = { list, empty, of: new Map() };
    popover.hidden = false;
    sync.update();
    (list.querySelector('input') ?? add).focus();
  }

  function row(id) {
    // Everything typed between coming into a box and leaving it is one undo step.
    let typing = {};
    const name = el('input', { type: 'text', class: 'box', maxlength: 40, 'aria-label': 'Name', on: { change: () => actions.setVariable(id, { name: name.value }) } });
    const value = numberBox({
      class: 'box', 'aria-label': 'Value', ...VALUE, step: 0.1, live: true, focus: () => (typing = {}),
      read: () => actions.variables().find((one) => one.id === id)?.value ?? 0,
      write: (next) => actions.setVariable(id, { value: next }, typing),
    });
    const uses = note();
    const element = el('div', { class: 'variable-row' }, name, value.box, smallButton({ icon: 'bin', label: 'Delete', title: 'Delete this variable. What uses it keeps its number.', onClick: () => actions.removeVariable(id) }), uses);
    const update = () => {
      const one = actions.variables().find((each) => each.id === id);
      if (document.activeElement !== name) name.value = one.name;
      value.update();
      uses.textContent = used(actions.usesOf(id));
    };
    return { element, name, update };
  }

  function refreshRows() {
    if (!rows) return;
    const ids = actions.variables().map((one) => one.id);
    for (const [id, { element }] of rows.of) {
      if (ids.includes(id)) continue;
      element.remove();
      rows.of.delete(id);
    }
    for (const id of ids) {
      if (!rows.of.has(id)) {
        rows.of.set(id, row(id));
        rows.list.append(rows.of.get(id).element);
      }
      rows.of.get(id).update();
    }
    rows.empty.hidden = ids.length > 0;
  }
  watch(refreshRows);

  // In the capture phase, because the canvas keeps its own presses to itself. The list stays
  // open: numbers are changed there while looking at what they do.
  document.addEventListener('pointerdown', (event) => open?.anchor && !popover.contains(event.target) && !open.anchor.contains(event.target) && close(), true);
  popover.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') close(true);
  });

  return {
    close,
    isManaging: () => open?.all === true,
    toggle: () => (open?.all ? close() : manage()),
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
