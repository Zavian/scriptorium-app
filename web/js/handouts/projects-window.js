/** projects-window.js -- every project kept in the app: open one, rename it, or throw it away. */

import { el } from '../ui/dom.js';
import { lineIcon } from '../ui/drawn.js';
import { button, modal, roundButton } from '../ui/parts.js';
import { askChoice } from '../ui/choice-dialog.js';
import { renameInPlace } from '../ui/rename.js';

const when = (at) => (at ? new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Not saved yet');

/** @param {() => Promise<Array<{id: string, name: string, savedAt: *, open: boolean}>>} options.read */
export async function openProjects({ read, onOpen, onNew, onRename, onDelete }) {
  const list = el('div', { class: 'layers', id: 'projects' });
  const shown = modal({ id: 'projects-window', label: 'Your projects', inside: [
    el('div', { class: 'between' }, el('h2', { text: 'Your projects' }), roundButton({ line: 'close', label: 'Close', onClick: () => shown.close() })),
    el('div', { class: 'papers-body' }, list),
    button({ id: 'project-new', text: 'New project', line: 'plus', main: true, onClick: () => { shown.close(); onNew(); } }),
  ] });
  async function draw() {
    list.replaceChildren(...(await read()).map((project) => {
      const name = el('span', { class: 'layer-name', text: project.name });
      const act = (line, title, id, run) => el('button', { type: 'button', class: 'row-button', dataset: { act: id }, title, 'aria-label': title, on: { click: (event) => { event.stopPropagation(); run(); } } }, lineIcon(line));
      return el('div', { class: `layer-row project-row${project.open ? ' is-selected is-primary' : ''}`, dataset: { projectId: project.id }, on: { click: () => { shown.close(); onOpen(project.id); } } },
        el('div', { class: 'layer-main' }, name, el('span', { class: 'layer-meta', text: project.open ? 'Open now' : when(project.savedAt) })),
        project.open && act('more', 'Rename', 'rename', () => renameInPlace(name, project.name, async (value) => { await onRename(value); draw(); })),
        act('close', 'Delete', 'delete', async () => {
          const answer = await askChoice({ title: `Delete “${project.name}”?`, message: 'All of its pages go, and this cannot be undone.', choices: [{ id: 'delete', label: 'Delete it' }] });
          if (!answer) return;
          await onDelete(project.id);
          draw();
        }));
    }));
  }
  await draw();
}
