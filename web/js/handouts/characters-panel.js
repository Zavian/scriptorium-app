/** characters-panel.js -- the people whose writing is kept. Press one to write as they do. */

import { el } from '../ui/dom.js';
import { lineIcon } from '../ui/drawn.js';
import { button, note } from '../ui/parts.js';
import { askChoice } from '../ui/choice-dialog.js';
import { fonts, onFontsChange, showInFont } from '../ui/font-library.js';
import { renameInPlace } from '../ui/rename.js';
import { addCharacter, characters, inkName, onCharactersChange, removeCharacter, updateCharacter } from './characters.js';

/**
 * @param {() => ?Object} options.textLayer The selected text, or null.
 * @param {() => Object} options.page What it is written on: its colour goes behind the samples.
 */
export function createCharactersPanel({ watch, textLayer, page, onUse }) {
  const list = el('div', { class: 'layers', id: 'characters' });
  const save = button({ id: 'character-save', text: 'Save this writing as new', line: 'plus', title: 'Keeps the font, size, spacing and ink under a name, for every project', onClick: saveNew });
  let shown = null;

  async function saveNew() {
    const layer = textLayer();
    if (!layer) return;
    const answer = await askChoice({ title: 'Who writes like this?', field: { label: 'Name', placeholder: 'Ser Aldric' }, choices: [{ id: 'save', label: 'Save', hint: 'Font, size, spacing and ink' }] });
    if (answer?.value.trim()) onUse(addCharacter(answer.value.trim(), layer.style));
  }

  function row(one) {
    const sample = el('span', { class: 'character-sample', text: one.name.replace(/^(the|a|ser|sir|old|lady|lord) /i, '').slice(0, 2), style: { color: one.style.colour, background: page()?.background } });
    showInFont(sample, one.style.fontFaceId);
    const font = fonts().byFace.get(one.style.fontFaceId)?.name ?? (one.style.fontFaceLabel || 'Plain font');
    const node = el('div', { class: `layer-row character${textLayer()?.style.writer === one.id ? ' is-selected is-primary' : ''}`, dataset: { characterId: one.id }, title: 'Write the selected text like this', on: { click: () => textLayer() && onUse(one) } },
      sample,
      el('div', { class: 'layer-main' }, el('span', { class: 'layer-name', text: one.name, title: 'Double-click to rename' }), el('span', { class: 'layer-meta', text: `${font}, ${inkName(one.style.colour)} ink` })),
      el('button', { type: 'button', class: 'row-button character-remove', title: `Forget ${one.name}. Letters already written stay as they are`, 'aria-label': 'Forget', on: { click: (event) => {
        event.stopPropagation();
        removeCharacter(one.id);
      } } }, lineIcon('close')));
    node.querySelector('.layer-name').addEventListener('dblclick', (event) => renameInPlace(event.target, one.name, (name) => updateCharacter(one.id, { name })));
    return node;
  }

  const paint = () => {
    const now = JSON.stringify([textLayer()?.style.writer, page()?.background, characters()]);
    save.disabled = !textLayer();
    if (now === shown || list.querySelector('.inline-input')) return;
    shown = now;
    list.replaceChildren(...(characters().length ? characters().map(row) : [note('Nobody yet. Make a text look the way someone writes, then save it here and use it in any project.')]));
  };
  watch(paint);
  onCharactersChange(paint);
  onFontsChange(() => {
    shown = null;
    paint();
  });

  return { element: el('div', { class: 'panel-inside' }, list, save) };
}
