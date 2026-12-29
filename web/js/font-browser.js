/**
 * font-browser.js -- the Stage 1 deliverable: a working browser for the host
 * machine's fonts, grouped into families and sorted into categories, with
 * every family previewed in its own typeface.
 *
 * It is also the proving ground for the pipeline. The badges on each card
 * (which signal classified it, whether it was a name guess, whether the two
 * metadata sources disagreed) exist so misclassifications are findable rather
 * than mysterious.
 */

import { fetchFontLibrary, setFamilyCategory } from './api.js';
import { cssFamilyFor, createLazyFaceLoader } from './font-loader.js';

const PANGRAM = 'The quick brown fox jumps over the lazy dog';
const HANDOUT_SAMPLE = 'By order of the Council, let none pass the gate after dusk.';

const state = {
  library: null,
  filters: { query: '', category: 'all', source: 'all', flag: 'all' },
  sample: { mode: 'name', custom: HANDOUT_SAMPLE },
  size: 34,
  expanded: new Set(),
};

const dom = {};
let lazyLoader = null;

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

init().catch((error) => {
  document.getElementById('status').textContent = `Failed to load fonts: ${error.message}`;
  console.error(error);
});

async function init() {
  cacheDom();
  bindControls();
  await load();
}

function cacheDom() {
  dom.status = document.getElementById('status');
  dom.stats = document.getElementById('stats');
  dom.results = document.getElementById('results');
  dom.query = document.getElementById('query');
  dom.categories = document.getElementById('category-filters');
  dom.source = document.getElementById('source-filter');
  dom.flag = document.getElementById('flag-filter');
  dom.sample = document.getElementById('sample-mode');
  dom.custom = document.getElementById('custom-sample');
  dom.size = document.getElementById('size');
  dom.refresh = document.getElementById('refresh');
  dom.diagnostics = document.getElementById('diagnostics');
}

function bindControls() {
  dom.query.addEventListener('input', () => {
    state.filters.query = dom.query.value.trim().toLowerCase();
    render();
  });
  dom.source.addEventListener('change', () => {
    state.filters.source = dom.source.value;
    render();
  });
  dom.flag.addEventListener('change', () => {
    state.filters.flag = dom.flag.value;
    render();
  });
  dom.sample.addEventListener('change', () => {
    state.sample.mode = dom.sample.value;
    dom.custom.hidden = state.sample.mode !== 'custom';
    render();
  });
  dom.custom.addEventListener('input', () => {
    state.sample.custom = dom.custom.value;
    render();
  });
  dom.size.addEventListener('input', () => {
    state.size = Number(dom.size.value);
    document.documentElement.style.setProperty('--preview-size', `${state.size}px`);
  });
  dom.refresh.addEventListener('click', () => load({ refresh: true }));
  dom.custom.value = state.sample.custom;
  document.documentElement.style.setProperty('--preview-size', `${state.size}px`);
}

async function load({ refresh = false } = {}) {
  dom.refresh.disabled = true;
  dom.status.textContent = refresh ? 'Rescanning installed fonts...' : 'Reading installed fonts...';
  try {
    state.library = await fetchFontLibrary({ refresh });
    renderStats();
    renderCategoryFilters();
    renderDiagnostics();
    render();
    dom.status.textContent = '';
  } finally {
    dom.refresh.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Chrome: stats, filters, diagnostics
// ---------------------------------------------------------------------------

function renderStats() {
  const { stats, scan, durationMs } = state.library;
  const parts = [
    `${stats.familyCount} families`,
    `${stats.faceCount} faces`,
    `${scan.filesFound} files scanned in ${durationMs} ms`,
  ];
  dom.stats.textContent = parts.join('  ·  ');
}

function renderCategoryFilters() {
  const { categories, stats } = state.library;
  dom.categories.replaceChildren();

  const entries = [
    { id: 'all', label: 'All', count: stats.familyCount },
    ...categories
      .map((category) => ({ ...category, count: stats.byCategory[category.id] ?? 0 }))
      .filter((category) => category.count > 0),
  ];

  for (const entry of entries) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip';
    button.dataset.category = entry.id;
    button.title = entry.description ?? 'Every family found';
    button.innerHTML = `${escapeHtml(entry.label)} <span class="chip-count">${entry.count}</span>`;
    button.setAttribute('aria-pressed', String(state.filters.category === entry.id));
    button.addEventListener('click', () => {
      state.filters.category = entry.id;
      for (const chip of dom.categories.children) {
        chip.setAttribute('aria-pressed', String(chip.dataset.category === entry.id));
      }
      render();
    });
    dom.categories.append(button);
  }
}

function renderDiagnostics() {
  const { stats, scan } = state.library;
  const rows = [
    ['Classified from PANOSE', stats.bySource.panose, 'faces'],
    ['Classified from OS/2 sFamilyClass', stats.bySource.familyClass, 'faces'],
    ['Forced to Monospaced by fixed pitch', stats.bySource.fixedPitch, 'faces'],
    ['Forced to Symbol by name veto', stats.bySource['name-veto'], 'faces'],
    ['Fell back to a name guess', stats.bySource.name, 'faces'],
    ['No signal at all (Unclassified)', stats.bySource.none, 'faces'],
    ['Families decided entirely by name', stats.guessedFamilies, 'families'],
    ['Families corrected by hand', stats.overriddenFamilies, 'families'],
    ['Families where PANOSE and sFamilyClass disagreed', stats.conflictedFamilies, 'families'],
    ['Families whose faces classified differently', stats.mixedFamilies, 'families'],
    ['Variable families', stats.variableFamilies, 'families'],
    ['Duplicate faces dropped', scan.duplicateFacesDropped, 'faces'],
    ['Files skipped (not outline fonts)', scan.filesSkipped, 'files'],
    ['Files that failed to parse', scan.errors.length, 'files'],
  ];

  const sourceList = scan.sources
    .map((source) =>
      source.available
        ? `<li><code>${escapeHtml(source.dir)}</code> — ${source.fileCount} files</li>`
        : `<li><code>${escapeHtml(source.dir)}</code> — unavailable (${escapeHtml(source.error ?? 'unknown')})</li>`,
    )
    .join('');

  dom.diagnostics.innerHTML = `
    <summary>Pipeline diagnostics</summary>
    <div class="diagnostics-body">
      <h3>Sources</h3>
      <ul class="plain">${sourceList}</ul>
      <h3>Where the categories came from</h3>
      <table>
        ${rows.map(([label, value, unit]) => `<tr><th>${escapeHtml(label)}</th><td>${value}</td><td>${unit}</td></tr>`).join('')}
      </table>
      ${scan.errors.length ? `<h3>Unreadable files</h3><ul class="plain">${scan.errors
        .slice(0, 20)
        .map((e) => `<li>${escapeHtml(e.file ?? '?')} — ${escapeHtml(e.message)}</li>`)
        .join('')}</ul>` : ''}
    </div>`;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

function matchesFilters(family) {
  const { query, category, source, flag } = state.filters;
  if (category !== 'all' && family.category !== category) return false;
  if (source !== 'all' && !family.sources.includes(source)) return false;
  if (flag === 'guessed' && !family.partiallyGuessed) return false;
  if (flag === 'conflicted' && !family.conflicted) return false;
  if (flag === 'mixed' && !family.mixedFaceCategories) return false;
  if (flag === 'variable' && !family.isVariable) return false;
  if (flag === 'overridden' && !family.overridden) return false;
  if (query && !family.name.toLowerCase().includes(query)) return false;
  return true;
}

function sampleTextFor(family) {
  switch (state.sample.mode) {
    case 'pangram':
      return PANGRAM;
    case 'handout':
      return HANDOUT_SAMPLE;
    case 'custom':
      return state.sample.custom || family.name;
    default:
      return family.name;
  }
}

function render() {
  if (!state.library) return;
  lazyLoader?.disconnect();
  lazyLoader = createLazyFaceLoader((element, ok) => {
    element.classList.toggle('is-loaded', ok);
    element.classList.toggle('is-broken', !ok);
  });

  const visible = state.library.families.filter(matchesFilters);
  const byCategory = new Map(state.library.categories.map((c) => [c.id, []]));
  for (const family of visible) {
    if (!byCategory.has(family.category)) byCategory.set(family.category, []);
    byCategory.get(family.category).push(family);
  }

  const fragment = document.createDocumentFragment();
  for (const category of state.library.categories) {
    const families = byCategory.get(category.id) ?? [];
    if (families.length === 0) continue;
    fragment.append(renderCategorySection(category, families));
  }

  dom.results.replaceChildren(fragment);
  dom.status.textContent = visible.length === 0 ? 'No families match these filters.' : '';
}

function renderCategorySection(category, families) {
  const section = document.createElement('section');
  section.className = 'category';
  section.innerHTML = `
    <header class="category-header">
      <h2>${escapeHtml(category.label)} <span class="count">${families.length}</span></h2>
      <p>${escapeHtml(category.description)}</p>
    </header>`;

  const grid = document.createElement('div');
  grid.className = 'family-grid';
  for (const family of families) grid.append(renderFamilyCard(family));
  section.append(grid);
  return section;
}

function renderFamilyCard(family) {
  const card = document.createElement('article');
  card.className = 'family-card';

  const preview = document.createElement('div');
  preview.className = 'preview';
  preview.style.fontFamily = `"${cssFamilyFor(family.defaultFaceId)}", "Segoe UI", sans-serif`;
  preview.textContent = sampleTextFor(family);
  lazyLoader.observe(preview, family.defaultFaceId);

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.innerHTML = `
    <span class="family-name">${escapeHtml(family.name)}</span>
    <span class="dot">·</span>
    <span>${family.faceCount} ${family.faceCount === 1 ? 'face' : 'faces'}</span>
    <span class="dot">·</span>
    <span>${family.weights.join(' / ')}</span>
    ${family.hasItalic ? '<span class="dot">·</span><span>italic</span>' : ''}
    ${family.isVariable ? '<span class="dot">·</span><span>variable</span>' : ''}`;

  const badges = document.createElement('div');
  badges.className = 'badges';
  badges.append(...badgesFor(family));

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'toggle';
  toggle.textContent = state.expanded.has(family.id) ? 'Hide faces' : 'Show faces';
  const faceList = document.createElement('div');
  faceList.className = 'face-list';
  faceList.hidden = !state.expanded.has(family.id);
  if (!faceList.hidden) fillFaceList(faceList, family);

  toggle.addEventListener('click', () => {
    const nowOpen = faceList.hidden;
    faceList.hidden = !nowOpen;
    toggle.textContent = nowOpen ? 'Hide faces' : 'Show faces';
    if (nowOpen) {
      state.expanded.add(family.id);
      if (faceList.childElementCount === 0) fillFaceList(faceList, family);
    } else {
      state.expanded.delete(family.id);
    }
  });

  card.append(preview, meta, ...(badges.children.length ? [badges] : []), renderCategoryPicker(family), toggle, faceList);
  return card;
}

/**
 * Lets you correct a category from the browser. The correction is saved to
 * data/font-overrides.json and outranks the derived one from then on -- which
 * is the practical answer to fonts that ship with no usable metadata.
 */
function renderCategoryPicker(family) {
  const wrapper = document.createElement('label');
  wrapper.className = 'recategorise';

  const select = document.createElement('select');
  const derivedLabel =
    state.library.categories.find((c) => c.id === family.derived.category)?.label ?? family.derived.category;

  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = `Auto — ${derivedLabel}`;
  select.append(auto);

  for (const category of state.library.categories) {
    const option = document.createElement('option');
    option.value = category.id;
    option.textContent = category.label;
    select.append(option);
  }
  select.value = family.overridden ? family.category : '';

  select.addEventListener('change', async () => {
    select.disabled = true;
    try {
      const result = await setFamilyCategory(family.name, select.value || null);
      if (result.family) {
        const index = state.library.families.findIndex((f) => f.id === family.id);
        if (index >= 0) state.library.families[index] = result.family;
      }
      recomputeCategoryCounts();
      renderCategoryFilters();
      render();
    } catch (error) {
      dom.status.textContent = error.message;
      select.disabled = false;
    }
  });

  wrapper.append(Object.assign(document.createElement('span'), { textContent: 'Category' }), select);
  return wrapper;
}

/** Keeps the chip counts honest after an override without a server round-trip. */
function recomputeCategoryCounts() {
  const counts = Object.fromEntries(state.library.categories.map((c) => [c.id, 0]));
  for (const family of state.library.families) counts[family.category] = (counts[family.category] ?? 0) + 1;
  state.library.stats.byCategory = counts;
  state.library.stats.overriddenFamilies = state.library.families.filter((f) => f.overridden).length;
}

function fillFaceList(container, family) {
  for (const face of family.faces) {
    const row = document.createElement('div');
    row.className = 'face-row';

    const sample = document.createElement('div');
    sample.className = 'face-sample';
    sample.style.fontFamily = `"${cssFamilyFor(face.id)}", "Segoe UI", sans-serif`;
    sample.textContent = face.subfamily || 'Regular';
    lazyLoader.observe(sample, face.id);

    const detail = document.createElement('div');
    detail.className = 'face-detail';
    detail.innerHTML = `
      <strong>${escapeHtml(face.fullName)}</strong>
      <span>${face.style.weightName} · ${face.style.widthName}${face.style.italic ? ' · italic' : ''}</span>
      <span class="muted">${escapeHtml(face.file.name)} · ${face.file.source} · ${face.format}</span>
      <span class="muted">${escapeHtml(face.classification.category)} via ${escapeHtml(face.classification.source)} (${face.classification.confidence})</span>
      <details><summary>why</summary><ul class="plain">${face.classification.notes
        .map((note) => `<li>${escapeHtml(note)}</li>`)
        .join('')}</ul>
      <p class="muted">PANOSE: ${(face.classification.signals.panoseBytes ?? []).join(' ') || 'absent'}</p></details>`;

    row.append(sample, detail);
    container.append(row);
  }
}

function badgesFor(family) {
  const badges = [];
  const add = (text, kind, title) => {
    const span = document.createElement('span');
    span.className = `badge badge-${kind}`;
    span.textContent = text;
    span.title = title;
    badges.push(span);
  };

  if (family.overridden) {
    add('manual', 'ok', `Set by hand. The metadata said "${family.derived.category}".`);
  } else if (family.guessed) {
    add('name guess', 'warn', 'No usable OS/2 metadata — the category came from the font name.');
  } else if (family.partiallyGuessed) {
    add('partial guess', 'warn', 'Some faces had no metadata and were categorised by name.');
  } else {
    // A confident answer needs no badge; one on every card hid the few worth checking.
    if (family.confidence !== 'high') add(`${family.confidence} confidence`, 'info', 'How sure the category is, from the font’s own metadata.');
  }
  if (family.conflicted) add('check category', 'warn', 'The font’s own metadata disagrees with itself (PANOSE and OS/2 sFamilyClass); PANOSE was used.');
  if (family.mixedFaceCategories) add('mixed faces', 'info', 'Faces in this family classified differently; the family took a weighted vote.');
  return badges;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}
