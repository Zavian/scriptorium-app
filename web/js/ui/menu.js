/**
 * menu.js -- a drop-down menu for the top bar (2026-12-28, CLAUDE.md decision 53).
 *
 * The page declares it: a `.menu` holding a `.menu-button` and a hidden
 * `.menu-list` of ordinary buttons or links. Those buttons keep their ids and their click
 * handlers, so moving an action from the bar into a menu changes nothing else.
 *
 * Closes on a choice, on Escape and on a press anywhere outside it. The press is
 * caught in the CAPTURE phase because the canvas stops its own pointer events.
 */

/** @param {HTMLElement} root The `.menu` element. */
export function attachMenu(root) {
  const button = root.querySelector('.menu-button');
  const list = root.querySelector('.menu-list');
  const items = () => [...list.querySelectorAll('button:not(:disabled), a[href]')];

  button.setAttribute('aria-haspopup', 'true');
  setOpen(false);

  function setOpen(open) {
    list.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  }

  button.addEventListener('click', () => setOpen(list.hidden));
  list.addEventListener('click', (event) => {
    if (event.target.closest('button, a')) setOpen(false);
  });

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!list.hidden && !root.contains(event.target)) setOpen(false);
    },
    true,
  );

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !list.hidden) {
      setOpen(false);
      button.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (list.hidden) setOpen(true);
      const all = items();
      const at = all.indexOf(document.activeElement);
      const next = event.key === 'ArrowDown' ? at + 1 : at < 0 ? all.length - 1 : at - 1;
      all[(next + all.length) % all.length]?.focus();
    } else {
      return;
    }
    // Handled here, so the workspace's own Escape and arrow keys must not run too.
    event.preventDefault();
    event.stopPropagation();
  });
}
