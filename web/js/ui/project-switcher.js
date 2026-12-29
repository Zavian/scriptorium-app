/**
 * project-switcher.js -- the handout editor's project menu, in the top bar.
 * (2026-10-08, CLAUDE.md decision 43; storage is storage/projects.js.)
 *
 * A dropdown of projects plus three small actions: new, rename, delete. It owns
 * no state: it is handed the stored index and the open document on every
 * `refresh`, and reports what the user chose through callbacks. The switching,
 * saving and restoring are the editor's job, because only the editor knows how
 * to flush the autosave and restore a bundle.
 *
 * DELETE ASKS TWICE, INLINE. The first click turns the button into "Delete?";
 * a second click within a few seconds deletes. That is the cheapest honest
 * confirmation for the one action here that throws work away, without a modal
 * (a native `confirm()` freezes the page and the render loop with it).
 */

import { el, render } from './dom.js';
import { icon } from './icons.js';

const CONFIRM_MS = 3500;

/**
 * @param {{container: HTMLElement,
 *          onSwitch: (id: string) => void, onNew: () => void,
 *          onRename: (name: string) => void, onDelete: () => void}} options
 */
export function createProjectSwitcher({ container, onSwitch, onNew, onRename, onDelete }) {
  let armedTimer = null;

  const select = el('select', {
    id: 'project-select',
    class: 'compact',
    title: 'Switch project. Each project is its own canvas of handouts, saved separately in this browser.',
    on: {
      change: (event) => {
        const id = event.target.value;
        if (id) onSwitch(id);
      },
    },
  });

  const iconButton = (id, name, title, onClick) =>
    el('button', { type: 'button', id, class: 'icon-button', title, on: { click: onClick } }, icon(name));

  const newButton = iconButton('project-new', 'zoomIn', 'New project', () => onNew());
  const renameButton = iconButton('project-rename', 'rename', 'Rename this project', () => startRename());
  const deleteButton = iconButton('project-delete', 'remove', 'Delete this project', () => {
    if (deleteButton.classList.contains('is-armed')) {
      disarm();
      onDelete();
      return;
    }
    deleteButton.classList.add('is-armed');
    deleteButton.title = 'Click again to delete this project and every handout in it';
    armedTimer = setTimeout(disarm, CONFIRM_MS);
  });

  function disarm() {
    clearTimeout(armedTimer);
    armedTimer = null;
    deleteButton.classList.remove('is-armed');
    deleteButton.title = 'Delete this project';
  }

  function startRename() {
    const current = select.selectedOptions[0]?.textContent ?? '';
    const input = el('input', {
      type: 'text',
      class: 'inline-input project-name-input',
      value: current,
      on: {
        keydown: (event) => {
          event.stopPropagation();
          if (event.key === 'Enter') input.blur();
          if (event.key === 'Escape') {
            input.dataset.cancelled = 'yes';
            input.blur();
          }
        },
        blur: () => {
          const value = input.value.trim();
          input.replaceWith(select);
          if (input.dataset.cancelled !== 'yes' && value && value !== current) onRename(value);
        },
      },
    });
    select.replaceWith(input);
    input.focus();
    input.select();
  }

  render(
    container,
    el('span', { class: 'project-label' }, icon('project'), el('span', { class: 'button-label', text: 'Project' })),
    select,
    newButton,
    renameButton,
    deleteButton,
  );

  return {
    /**
     * @param {{projects: Array<{id: string, name: string}>}} index
     * @param {{id: string, name: string}} current The open document, which may
     *   not be in the index yet (its first save has not landed).
     */
    refresh(index, current) {
      const entries = [...index.projects];
      if (!entries.some((entry) => entry.id === current.id)) entries.push({ id: current.id, name: current.name });
      render(
        select,
        entries.map((entry) =>
          el('option', { value: entry.id, text: entry.id === current.id ? current.name : entry.name }),
        ),
      );
      select.value = current.id;
      deleteButton.disabled = false;
    },
  };
}
