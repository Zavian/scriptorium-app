/**
 * card.js -- the card at the left: the selected text or picture, or the page when nothing is
 * selected, or the brush while it is in hand. What is needed less often opens beside it.
 *
 * Built once from ui/parts.js and told what changed, so nothing is replaced under a hand.
 */

import { el } from '../ui/dom.js';
import { drawn, lineIcon } from '../ui/drawn.js';
import { body, box, button, choice, doubling, note, part, setText, slider, smallButton, tile, tiles, toggle } from '../ui/parts.js';
import { numberBox } from '../ui/number-box.js';
import { createColourField } from '../ui/colour-picker.js';
import { attachWheelCycle } from '../ui/wheel-cycle.js';
import { fonts, onFontsChange, pickOf, showInFont } from '../ui/font-library.js';
import { BLEND_MODES } from '../render/blend-modes.js';
import { layoutText } from '../render/text-layout.js';
import { ROLES, roleInfo } from '../model/content.js';
import { PAGE_SIZES } from '../model/handout.js';
import { STYLE_DEFAULTS } from '../model/preset.js';
import { invertedMaskCanvas, maskAssetFrom } from '../model/masks.js';
import { coversPage } from '../interact/hit-test.js';
import { BRUSH_LIMITS } from '../interact/mask-brush.js';
import { noteColourUsed, onPrefsChange, prefs } from '../storage/prefs.js';
import { changesFrom, characterById } from './characters.js';

const INKS = 4;
const EFFECT_BLENDS = [['multiply', 'Darken'], ['normal', 'Plain'], ['screen', 'Lighten']];
const words = (list) => [list.slice(0, -1).join(', '), list.at(-1)].filter(Boolean).join(' and ');

export function createCard({ host, sync, store, brush, getScene, getTool, actions }) {
  const { watch } = sync;
  const layers = () => getScene()?.resolved.layers.filter((layer) => store.isSelected(layer.id)) ?? [];
  const first = () => layers()[0] ?? null;
  const style = () => first()?.style ?? STYLE_DEFAULTS;
  const hid = () => store.activeHandoutId;
  const handout = () => getScene()?.handout ?? null;
  const mode = () => (!getScene() ? 'none' : getTool() === 'brush' ? 'brush' : layers().length === 0 ? 'page' : layers().every((layer) => layer.type === 'text') ? 'text' : layers().every((layer) => layer.type === 'image') ? 'picture' : 'both');
  const when = (modes, ...inside) => part({ watch, when: () => modes.includes(mode()) }, ...inside);
  const only = (test, ...inside) => part({ watch, when: () => Boolean(getScene()) && test() }, ...inside);

  // --- one undo step for a whole drag --------------------------------------------

  const oneStep = (label, set) => {
    let open = false;
    return {
      write(value) {
        if (!open) store.begin(label);
        open = true;
        set(value);
      },
      done() {
        if (open) store.commit();
        open = false;
      },
    };
  };
  const setStyle = (patch, label = 'change style') => store.setStyleOverride(hid(), layers().map((layer) => layer.id), patch, label);
  const styleSlider = (label, id, key, options) => slider({ watch, label, id, read: () => (style()[key] ?? 0) * (options.unit === '%' ? 100 : 1), ...oneStep(`change ${label.toLowerCase()}`, (value) => setStyle({ [key]: options.unit === '%' ? value / 100 : value })), ...options });
  const percent = { min: 0, max: 100, unit: '%' };
  function colour({ id, title, read, write, alpha = false }) {
    const step = oneStep(`change ${title.toLowerCase()}`, write);
    const field = createColourField({ value: '#000000', allowAlpha: alpha, title, onChange: (value, live) => {
      step.write(value);
      if (!live) step.done();
    }, onClose: step.done });
    field.element.id = id;
    watch(() => field.setValue(read()));
    return field.element;
  }
  function number(label, id, read, write, limits = {}) {
    const typed = numberBox({ id, class: 'box is-number', read, write, min: -20000, max: 20000, ...limits });
    watch(typed.update);
    return el('label', { class: 'between' }, el('span', { class: 'name', text: label }), typed.box);
  }

  // --- what everything beside the card is ----------------------------------------

  let beside = null;
  const openBeside = (id) => {
    beside = beside === id ? null : id;
    sync.update();
  };
  function besideBox(id, title, test, ...inside) {
    const node = box({ place: 'beside', id: `box-${id}`, title, onClose: () => openBeside(id), inside });
    document.body.append(node);
    watch(() => (node.hidden = beside !== id || getTool() === 'brush' || !test()));
  }
  function more(id, text, icon, title) {
    const node = tile({ id: `open-${id}`, text, art: drawn(icon), title, low: true, onClick: () => openBeside(id) });
    watch(() => {
      node.classList.toggle('is-on', beside === id);
      node.setAttribute('aria-pressed', String(beside === id));
    });
    return node;
  }

  // --- the page ------------------------------------------------------------------

  const looks = () => store.presets.map((preset) => [preset.id, preset.name]);
  const resize = (size) => store.updateHandout(hid(), { size }, 'resize handout');
  const siblings = note('', { id: 'page-siblings' });
  watch(() => {
    const others = handout() ? store.variantsOf(hid()).filter((one) => one.id !== hid()) : [];
    siblings.hidden = others.length === 0;
    siblings.textContent = `Has the same words as ${words(others.map((one) => `“${one.name}”`))}. Change them on one and they change on all.`;
  });
  // Clicks go through a paper that covers the page, so it is picked here.
  const covers = () => getScene()?.resolved.layers.filter((layer) => coversPage(layer, handout())) ?? [];
  const papersOn = el('div', { class: 'block', id: 'page-papers' });
  let papersShown = '';
  watch(() => {
    const now = covers();
    const key = now.map(({ id, name }) => `${id} ${name}`).join('|');
    papersOn.hidden = now.length === 0;
    if (key === papersShown) return;
    papersShown = key;
    papersOn.replaceChildren(el('span', { class: 'name', text: 'Over the whole page' }), ...now.map(({ id, name }) => button({ text: name, title: 'Select it, to change or delete it', dataset: { paperId: id }, onClick: () => store.select(id) })));
  });
  const page = when(['page'],
    choice({ watch, label: 'Shape', id: 'page-shape', items: () => [...PAGE_SIZES.map(({ id, label }) => [id, label]), ['own', 'Its own size', true]], read: () => PAGE_SIZES.find(({ width, height }) => width === handout()?.size.width && height === handout()?.size.height)?.id ?? 'own', write: (id) => {
      const { width, height } = PAGE_SIZES.find((size) => size.id === id);
      resize({ width, height });
    } }),
    el('div', { class: 'number-pairs' },
      number('Wide', 'page-width', () => handout()?.size.width ?? 0, (width) => resize({ width }), { min: 64 }),
      number('High', 'page-height', () => handout()?.size.height ?? 0, (height) => resize({ height }), { min: 64 })),
    choice({ watch, label: 'Look', id: 'page-look', title: 'The fonts, colours and places everything starts from', items: looks, read: () => handout()?.presetId, write: (presetId) => store.updateHandout(hid(), { presetId }, 'swap preset') }),
    el('div', { class: 'block' }, el('span', { class: 'name', text: 'Page colour' }), colour({ id: 'page-colour', title: 'Page colour', alpha: true, read: () => getScene()?.resolved.page.background ?? '#ffffff', write: (background) => store.setPageOverride(hid(), { background }) })),
    papersOn,
    button({ id: 'page-paper', text: 'Choose a paper', icon: 'paper', onClick: () => actions.addPaper() }),
    button({ id: 'page-variant', text: 'Same words, new look', icon: 'copy', title: 'Another page that shares these words, in the next look', onClick: () => {
      const ids = store.presets.map(({ id }) => id);
      store.createVariant(hid(), ids[(ids.indexOf(handout().presetId) + 1) % ids.length]);
      actions.zoomToHandout();
    } }),
    siblings);

  // --- a text --------------------------------------------------------------------

  const fontName = el('span', { class: 'font-button-name' });
  const fontButton = el('button', { type: 'button', class: 'font-button', id: 'text-font', title: 'Try on fonts (F). The arrow keys change the page as you go', on: { click: () => actions.browseFonts() } }, fontName, lineIcon('down'));
  const paintFont = () => {
    const { fontFaceId, fontFaceLabel } = style();
    setText(fontName, fonts().byFace.get(fontFaceId)?.name ?? (fontFaceLabel || 'Choose a font'));
    showInFont(fontName, fontFaceId);
  };
  watch(paintFont);
  onFontsChange(paintFont);
  const faces = () => fonts().byFace.get(style().fontFaceId)?.faces ?? [];

  const dots = el('span', { class: 'inks' });
  let dotsShown = '';
  const paintDots = () => {
    const now = style().colour.toLowerCase();
    const kept = prefs().savedSwatches.slice(0, INKS);
    const key = kept.join() + now;
    if (key === dotsShown) return;
    dotsShown = key;
    dots.replaceChildren(...kept.map((ink) => el('button', { type: 'button', class: `cp-swatch${ink.toLowerCase() === now ? ' is-on' : ''}`, title: ink, 'aria-label': `Ink ${ink}`, dataset: { colour: ink }, on: { click: () => {
      setStyle({ colour: ink }, 'change ink');
      noteColourUsed(ink);
    } } }, el('span', { class: 'colour-ink', style: { background: ink } }))));
  };
  watch(paintDots);
  onPrefsChange(paintDots);

  // Who a change is for, once a character's writing has been changed here.
  const writer = () => (layers().length && layers().every((layer) => layer.style.writer === style().writer) ? characterById(style().writer) : null);
  const changes = () => (writer() && !style().writerOwn ? changesFrom(writer(), style()) : []);
  const question = el('p', { class: 'name', id: 'writer-question' });
  const everywhere = button({ id: 'writer-everywhere', main: true, title: 'Changes how they write from now on, and every text of theirs in this project', onClick: () => actions.changeCharacter(writer(), style()) });
  everywhere.append(el('span'));
  watch(() => {
    if (!changes().length) return;
    question.textContent = `You changed the ${words(changes())}. Who is it for?`;
    setText(everywhere, `${writer().name}, everywhere`);
  });
  const asks = only(() => changes().length > 0, question, everywhere, button({ id: 'writer-own', text: 'Only this text', onClick: () => setStyle({ writerOwn: true }, 'keep this change') }));
  asks.classList.add('is-apart');

  const text = when(['text'],
    fontButton,
    only(() => faces().length > 1, choice({ watch, label: 'Style', id: 'text-face', items: () => faces().map((face) => [face.id, face.subfamily]), read: () => style().fontFaceId, write: (id) => {
      const { faceId, label } = pickOf(fonts().byFace.get(id), faces().find((face) => face.id === id));
      setStyle({ fontFaceId: faceId, fontFaceLabel: label }, 'change font');
    } })),
    styleSlider('Size', 'text-size', 'size', { min: 6, max: 240, limit: 2000, curve: doubling(6, 240) }),
    tiles({ watch, id: 'text-align', label: 'Line up', items: [['left', 'Left', drawn('textleft')], ['center', 'Middle', drawn('textmiddle')], ['right', 'Right', drawn('textright')]], read: () => style().align, write: (align) => setStyle({ align }, 'change alignment') }),
    el('div', { class: 'between ink-row' }, el('span', { class: 'name', text: 'Ink' }), dots, colour({ id: 'text-ink', title: 'Ink', alpha: true, read: () => style().colour, write: (value) => setStyle({ colour: value }) })),
    asks);

  // --- a picture -----------------------------------------------------------------

  text.classList.add('part-text');

  const picture = when(['picture'],
    button({ id: 'picture-change', text: 'Choose a picture', icon: 'picture', onClick: () => actions.choosePicture() }),
    tiles({ watch, id: 'picture-fit', label: 'How it fits', low: true, items: [['contain', 'Whole'], ['cover', 'Fill'], ['fill', 'Stretch']], read: () => style().fit, write: (fit) => setStyle({ fit }, 'change fit') }));

  // --- both ----------------------------------------------------------------------

  const blendChoice = choice({ watch, label: 'Blend', id: 'layer-blend', title: 'How it mixes with the paper under it. Scroll over it to try them all', items: BLEND_MODES.map(({ id, label }) => [id, label]), read: () => style().blendMode, write: (blendMode) => setStyle({ blendMode }, 'change blend mode') });
  attachWheelCycle(blendChoice.querySelector('select'), BLEND_MODES.map(({ id }) => ({ value: id })), (blendMode) => setStyle({ blendMode }, 'change blend mode'), { store, label: 'change blend mode', onEnd: () => sync.update() });
  const single = () => layers().length === 1;
  const isText = () => layers().length > 0 && layers().every((layer) => layer.type === 'text');
  besideBox('spacing', 'Spacing', isText,
    styleSlider('Between letters', 'text-spacing', 'letterSpacing', { min: -5, max: 30, limit: 200, step: 0.1 }),
    styleSlider('Between lines', 'text-lines', 'lineHeight', { min: 0.7, max: 3, limit: 10, step: 0.05 }));
  const look = when(['text', 'picture', 'both'],
    styleSlider('Strength', 'layer-opacity', 'opacity', percent),
    blendChoice,
    el('div', { class: 'tiles is-doors' },
      only(isText, more('spacing', 'Spacing', 'spacing', 'The room between letters and between lines')),
      more('shadow', 'Shadow', 'sun', 'A shadow under it, or a glow round it'),
      more('place', 'Place', 'place', 'Where it is, how big, and what it is')));

  look.classList.add('part-look');

  const effect = (key, label, ...inside) => [
    toggle({ watch, label, id: `effect-${key}`, read: () => Boolean(style()[key]), write: (on) => setStyle({ [key]: on }, `toggle ${label.toLowerCase()}`) }),
    only(() => Boolean(style()[key]),
      colour({ id: `${key}-colour`, title: `${label} colour`, read: () => style()[`${key}Colour`], write: (value) => setStyle({ [`${key}Colour`]: value }) }),
      styleSlider('Strength', `${key}-opacity`, `${key}Opacity`, percent),
      ...inside,
      styleSlider('Softness', `${key}-size`, `${key}Size`, { min: 0, max: 100 }),
      choice({ watch, label: 'Blend', id: `${key}-blend`, items: EFFECT_BLENDS, read: () => style()[`${key}Blend`], write: (value) => setStyle({ [`${key}Blend`]: value }) })),
  ];
  besideBox('shadow', 'Shadow and glow', () => layers().length > 0,
    ...effect('shadow', 'Shadow',
      styleSlider('Light from', 'shadow-angle', 'shadowAngle', { min: -180, max: 360, unit: '°' }),
      styleSlider('Distance', 'shadow-distance', 'shadowDistance', { min: 0, max: 200 })),
    ...effect('glow', 'Glow'),
    el('div', { class: 'is-apart' }, styleSlider('The words themselves', 'layer-fill', 'fill', { ...percent, title: 'Fades the writing and leaves its shadow and glow' })));

  const frame = () => first()?.frame ?? { x: 0, y: 0, w: 0, h: 0, rotation: 0 };
  const setFrame = (patch) => store.setFrame(hid(), first().id, { ...frame(), ...patch }, 'change placement');
  const place = (label, key, limits) => number(label, `place-${key}`, () => frame()[key], (value) => setFrame({ [key]: value }), limits);
  besideBox('place', 'Place', () => layers().length > 0,
    only(single,
      el('div', { class: 'number-pairs' }, place('Across', 'x'), place('Down', 'y'), place('Wide', 'w', { min: 12 }), place('High', 'h', { min: 12 }), place('Turned', 'rotation', { min: -360, max: 360, step: 0.5 })),
      only(() => first()?.type === 'text',
        choice({ watch, label: 'In its box', id: 'text-valign', items: [['top', 'At the top'], ['middle', 'In the middle'], ['bottom', 'At the bottom']], read: () => style().valign, write: (valign) => setStyle({ valign }, 'change alignment') }),
        button({ id: 'place-fit', text: 'As high as its words', onClick: () => setFrame({ h: Math.ceil(layoutText(first().text, first().style, frame().w).height) }) })),
      only(() => first()?.frameSource === 'override', button({ id: 'place-reset', text: 'Back to where it began', onClick: () => store.clearFrame(hid(), first().id) }))),
    choice({ watch, label: 'What it is', id: 'layer-role', title: 'Decides where it starts and how it looks in another look', items: () => [...ROLES.map(({ id, label }) => [id, label]), ['', 'Different things', true]], read: () => (layers().every((layer) => layer.role === first().role) ? (first()?.role ?? '') : ''), write: (role) => layers().forEach((layer) => store.setBlockRole(hid(), layer.id, role)) }),
    only(() => layers().some((layer) => layer.overriddenKeys.length > 0), button({ id: 'layer-plain', text: 'Undo every change to its look', onClick: () => store.clearStyleOverride(hid(), layers().map((layer) => layer.id)) })));

  // --- the brush -----------------------------------------------------------------

  const setBrush = (patch) => {
    brush.set(patch);
    sync.update();
  };
  const worn = () => (single() ? first().mask : null);
  const brushing = when(['brush'],
    tiles({ watch, id: 'brush-mode', label: 'The brush', columns: 2, items: [['hide', 'Wear away', drawn('erase')], ['reveal', 'Bring back', drawn('round')]], read: () => brush.settings.mode, write: (brushMode) => setBrush({ mode: brushMode }) }),
    slider({ watch, label: 'Size', id: 'brush-size', min: BRUSH_LIMITS.minSize, max: BRUSH_LIMITS.maxSize, unit: 'px', curve: doubling(BRUSH_LIMITS.minSize, BRUSH_LIMITS.maxSize), read: () => brush.settings.size, write: (size) => setBrush({ size }) }),
    slider({ watch, label: 'Hard edge', id: 'brush-hardness', ...percent, read: () => brush.settings.hardness * 100, write: (value) => setBrush({ hardness: value / 100 }) }),
    slider({ watch, label: 'Strength', id: 'brush-opacity', ...percent, min: 1, read: () => brush.settings.opacity * 100, write: (value) => setBrush({ opacity: value / 100 }) }),
    only(() => Boolean(worn()),
      toggle({ watch, label: 'Show the wear', id: 'mask-toggle', read: () => Boolean(worn()?.enabled), write: (enabled) => store.setLayerMask(hid(), first().id, { enabled }, enabled ? 'enable mask' : 'disable mask') }),
      el('div', { class: 'row' },
        button({ id: 'mask-invert', text: 'Swap', title: 'What is worn comes back, and the rest goes', onClick: async () => {
          const { id } = first();
          store.setLayerMask(hid(), id, { assetId: await maskAssetFrom(invertedMaskCanvas(first())) }, 'invert mask');
        } }),
        button({ id: 'mask-delete', text: 'Undo all wear', onClick: () => store.removeLayerMask(hid(), first().id) }))));

  // --- the card ------------------------------------------------------------------

  const name = el('input', { type: 'text', class: 'head-name', id: 'card-name', 'aria-label': 'Name', spellcheck: false, on: {
    keydown: (event) => event.key === 'Enter' && name.blur(),
    change: () => {
      const value = name.value.trim();
      if (mode() === 'page') store.updateHandout(hid(), { name: value || handout().name }, 'rename handout');
      else if (single()) store.setBlockLabel(hid(), first().id, value);
      sync.update();
    },
  } });
  const about = note('', { id: 'card-about' });
  watch(() => {
    const is = mode();
    const many = layers().length > 1;
    name.readOnly = is === 'brush' || many;
    if (document.activeElement !== name) name.value = { none: 'No page yet', brush: 'Wear away', page: handout()?.name }[is] ?? (many ? `${layers().length} things` : first().name);
    about.textContent = { none: 'Add one with 6', page: `${handout()?.size.width} × ${handout()?.size.height}`, brush: layers().length ? first().name : 'Paint over anything on the page' }[is] ?? (writer() ? `Written by ${writer().name}` : many ? 'Changes go to all of them' : (roleInfo(first().role)?.label ?? ''));
  });
  const small = (icon, label, id, onClick) => {
    const node = smallButton({ icon, label, id, onClick });
    watch(() => (node.hidden = mode() === 'brush' || mode() === 'none'));
    return node;
  };
  host.append(
    el('div', { class: 'head' }, el('div', { class: 'head-text' }, name, about),
      small('copy', 'Copy', 'card-copy', () => (mode() === 'page' ? actions.duplicateHandout() : actions.duplicateSelection())),
      small('bin', 'Delete', 'card-delete', () => (mode() === 'page' ? store.removeHandout(hid()) : actions.deleteSelection()))),
    body(page, text, picture, look, brushing));

  return { mode, close: () => beside && (openBeside(beside), true) };
}
