/**
 * shell.js -- the right-hand dock of tabbed panel groups, shared by BOTH
 * workspaces (2026-10-08, CLAUDE.md decision 40).
 *
 * The dock is declared in each page's markup -- `.dock-group`s holding
 * `.dock-pane`s, each pane naming its tab with `data-tab` -- and this module
 * turns that into tabs and a splitter. It knows nothing about handouts or
 * polygons, which is the whole point: decision 39 lists the panel shell as the
 * cheapest consolidation between the two workspaces, and a shell that took a
 * workspace-specific config object would be the first fork of it.
 *
 * WHY THE MARKUP DECLARES THE PANES rather than this module building them.
 * Every panel already mounts into an element by id (`#panel-inspector`,
 * `#panel-shapes`, ...) and three harnesses find those ids. Leaving them in the
 * HTML means a panel and its tests move into a tab without either noticing.
 *
 * WHAT IS REMEMBERED: the selected tab of each group and the splitter position,
 * per workspace, in localStorage. That is a per-viewer convenience -- losing it
 * costs one click -- so every read and write is wrapped and failure is silent.
 * `?fresh=1` ignores it, for the same reason it ignores the autosave: a harness
 * that inherits last run's "Swatches" tab finds the Properties panel hidden and
 * fails against working code.
 *
 * Hidden panes are `hidden`, which app.css makes `display: none !important`
 * (decision 14). A panel in a hidden tab still updates; it simply cannot be seen.
 */

import { el } from './dom.js';

const MIN_TOP = 18; // percent: below this the top group is a tab strip and nothing else
const MAX_TOP = 82;

/**
 * @param {{root: HTMLElement, workspace: string}} options
 * @returns {{show: (tabId: string) => void, selected: (groupIndex: number) => ?string}}
 */
export function createDock({ root, workspace }) {
  const storageKey = `scriptorium.dock.${workspace}`;
  const fresh = new URLSearchParams(location.search).has('fresh');
  const saved = fresh ? {} : readState(storageKey);
  const state = { tabs: { ...(saved.tabs ?? {}) }, top: saved.top ?? null };

  const groups = [...root.querySelectorAll(':scope > .dock-group')];
  const byTab = new Map(); // tabId -> { group, select }

  groups.forEach((group, groupIndex) => {
    const panes = [...group.querySelectorAll(':scope > .dock-pane')];
    const strip = el('div', { class: 'dock-tabs', role: 'tablist' });
    const buttons = panes.map((pane) => {
      const tabId = pane.dataset.tabId;
      return el('button', {
        type: 'button',
        class: 'dock-tab',
        role: 'tab',
        text: pane.dataset.tab,
        id: `tab-${tabId}`,
        dataset: { tabId },
        on: { click: () => select(tabId) },
      });
    });
    strip.append(...buttons);
    group.prepend(strip);

    function select(tabId) {
      panes.forEach((pane, i) => {
        const on = pane.dataset.tabId === tabId;
        pane.hidden = !on;
        buttons[i].setAttribute('aria-selected', String(on));
      });
      state.tabs[groupIndex] = tabId;
      writeState(storageKey, state);
    }

    for (const pane of panes) byTab.set(pane.dataset.tabId, { select });
    const initial = panes.find((pane) => pane.dataset.tabId === state.tabs[groupIndex]) ?? panes[0];
    if (initial) select(initial.dataset.tabId);
  });

  const splitter = root.querySelector(':scope > .dock-split');
  if (splitter) attachSplitter(splitter);
  applySplit();
  for (const pane of root.querySelectorAll('.dock-pane')) watchOverflow(pane);

  /** No saved position means the CSS default: the lower list takes what it needs. */
  function applySplit() {
    root.classList.toggle('is-split', state.top !== null);
    if (state.top !== null) root.style.setProperty('--dock-top', `${state.top}%`);
  }

  /**
   * Drag to share the column between the two groups. Pointer capture, so a drag
   * that leaves the 6px strip keeps working -- the same reason the canvas uses it.
   */
  function attachSplitter(handle) {
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('is-dragging');
      const box = root.getBoundingClientRect();
      const move = (e) => {
        const percent = ((e.clientY - box.top) / box.height) * 100;
        state.top = Math.round(Math.min(MAX_TOP, Math.max(MIN_TOP, percent)));
        applySplit();
      };
      const up = () => {
        handle.classList.remove('is-dragging');
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        handle.removeEventListener('pointercancel', up);
        writeState(storageKey, state);
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
      handle.addEventListener('pointercancel', up);
    });
    handle.addEventListener('dblclick', () => {
      state.top = null;
      applySplit();
      writeState(storageKey, state);
    });
  }

  return {
    /** Brings a pane's tab to the front of its group. Unknown ids are ignored. */
    show(tabId) {
      byTab.get(tabId)?.select(tabId);
    },
    selected(groupIndex) {
      return state.tabs[groupIndex] ?? null;
    },
  };
}

/**
 * Marks a pane `.has-more` while its scroller has content below the fold. The panels
 * rebuild their contents and a `<details>` changes height without telling anyone, so
 * this watches the scroller's box, its children's boxes and its child list.
 */
function watchOverflow(pane) {
  const scroller = pane.querySelector(':scope > .scroll');
  if (!scroller) return;
  const check = () => {
    const below = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    pane.classList.toggle('has-more', below > 8);
  };
  const sizes = new ResizeObserver(check);
  const watchChildren = () => {
    sizes.disconnect();
    sizes.observe(scroller);
    for (const child of scroller.children) sizes.observe(child);
  };
  new MutationObserver(watchChildren).observe(scroller, { childList: true });
  scroller.addEventListener('scroll', check, { passive: true });
  watchChildren();
}

function readState(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeState(key, state) {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    // Private window, blocked storage: the dock still works, it just forgets.
  }
}
