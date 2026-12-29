/**
 * keyboard.js -- keyboard shortcuts for the canvas.
 *
 * One table, so the list of shortcuts is readable as data and the help panel is
 * generated from the same source the handler uses -- documentation that cannot
 * drift from the behaviour.
 *
 * Shortcuts never fire while a form field or the text overlay has focus. An
 * editor that deletes the selected layer because you typed "Delete" inside a
 * text box is an editor you stop trusting.
 */

/** Nudge distances in page px. */
const NUDGE = 1;
const NUDGE_BIG = 10;

/**
 * @param {Object} actions Supplied by editor.js; see the table below for names.
 * @returns {{shortcuts: Array, destroy: () => void}}
 */
export function createKeyboard(actions) {
  /**
   * match: [key, {ctrl, shift, alt}] -- `ctrl` also accepts cmd on a Mac.
   * Each entry documents itself; `help` is what the UI shows.
   */
  const shortcuts = [
    { key: 'z', ctrl: true, help: 'Undo', run: () => actions.undo() },
    { key: 'z', ctrl: true, shift: true, help: 'Redo', run: () => actions.redo() },
    { key: 'y', ctrl: true, help: 'Redo', run: () => actions.redo() },
    { key: 'a', ctrl: true, help: 'Select all layers', run: () => actions.selectAll() },
    { key: 'Escape', help: 'Close what is open, then deselect', run: () => actions.dismiss() },
    { key: 'f', help: 'Browse fonts (arrow keys preview live)', run: () => actions.browseFonts() },
    { key: 'e', ctrl: true, help: 'Export PNG', run: () => actions.exportImages() },
    { key: 's', ctrl: true, help: 'Save the project to a file', run: () => actions.saveProjectFile() },
    { key: 'o', ctrl: true, help: 'Open a project file', run: () => actions.openProjectFile() },
    { key: 'Delete', help: 'Delete selected layers', run: () => actions.deleteSelection() },
    { key: 'Backspace', help: 'Delete selected layers', run: () => actions.deleteSelection() },
    { key: 'Enter', help: 'Edit the selected text layer', run: () => actions.editSelection() },
    { key: 'F2', help: 'Edit the selected text layer', run: () => actions.editSelection() },
    { key: 't', help: 'New text layer', run: () => actions.addText() },
    { key: 'h', help: 'Hide / show selected layers', run: () => actions.toggleHidden() },
    { key: 'l', help: 'Lock / unlock selected layers', run: () => actions.toggleLocked() },
    { key: 'g', ctrl: true, help: 'Group the selected layers', run: () => actions.groupSelection() },
    { key: 'g', ctrl: true, shift: true, help: 'Ungroup', run: () => actions.ungroupSelection() },
    { key: 'i', help: 'Isolate the selection’s group / stop isolating', run: () => actions.toggleIsolateGroup() },
    { key: 'b', help: 'Mask brush', run: () => actions.setTool('brush') },
    { key: 'v', help: 'Move tool', run: () => actions.setTool('move') },
    { key: 'x', help: 'Brush: swap hide / reveal', run: () => actions.swapBrush() },
    { key: '[', help: 'Brush smaller', run: () => actions.brushSize(-1) },
    { key: ']', help: 'Brush bigger', run: () => actions.brushSize(1) },
    { key: ']', ctrl: true, help: 'Bring forward', run: () => actions.nudgeOrder(1) },
    { key: '[', ctrl: true, help: 'Send backward', run: () => actions.nudgeOrder(-1) },
    { key: 'd', ctrl: true, help: 'Copy the selected layers', run: () => actions.duplicateSelection() },
    { key: 'p', help: 'Paper and wear', run: () => actions.addPaper() },
    ...[1, 2, 3, 4, 5, 6].map((number) => ({ key: String(number), help: 'The tools', run: () => actions.toolByNumber(number) })),
    { key: 'Home', help: 'Zoom to fit everything', run: () => actions.zoomToFit() },
    { key: 'z', help: 'Zoom to 100%', run: () => actions.zoomTo(1) },
    { key: 'z', shift: true, help: 'Zoom to the selection', run: () => actions.zoomToSelection() },
    { key: 'Tab', help: 'Next handout', run: () => actions.cycleHandout(1) },
    { key: 'Tab', shift: true, help: 'Previous handout', run: () => actions.cycleHandout(-1) },
    { key: 'ArrowLeft', help: 'Nudge left (shift: 10px)', run: (e) => actions.nudge(-step(e), 0) },
    { key: 'ArrowRight', help: 'Nudge right', run: (e) => actions.nudge(step(e), 0) },
    { key: 'ArrowUp', help: 'Nudge up', run: (e) => actions.nudge(0, -step(e)) },
    { key: 'ArrowDown', help: 'Nudge down', run: (e) => actions.nudge(0, step(e)) },
  ];

  function step(event) {
    return event.shiftKey ? NUDGE_BIG : NUDGE;
  }

  /**
   * Panels that run their own keyboard model opt out by sitting inside an
   * element marked `data-owns-keys`. The font panel does: its arrow keys walk
   * the font list, and without this they would also nudge the very layer it is
   * previewing on. The panel stops the events it uses, but a panel is allowed
   * to swallow keys it does *not* use too (Delete, for one), so the opt-out is
   * declared rather than inferred.
   */
  function typingInAField(target) {
    if (!target) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return true;
    return Boolean(target.closest?.('[data-owns-keys]'));
  }

  function onKeyDown(event) {
    if (typingInAField(event.target)) return;
    // Enter on a button presses the button.
    if (event.key === 'Enter' && event.target.closest?.('button, a')) return;
    const ctrl = event.ctrlKey || event.metaKey;

    for (const shortcut of shortcuts) {
      if (shortcut.key.length === 1) {
        if (event.key.toLowerCase() !== shortcut.key) continue;
      } else if (event.key !== shortcut.key) {
        continue;
      }
      if (Boolean(shortcut.ctrl) !== ctrl) continue;
      // Arrow nudges and a few others use shift as a modifier of degree rather
      // than as part of the match, so only entries that name `shift` require it.
      if (shortcut.shift !== undefined && Boolean(shortcut.shift) !== event.shiftKey) continue;
      if (shortcut.shift === undefined && event.shiftKey && shortcutHasShiftVariant(shortcut)) continue;
      event.preventDefault();
      shortcut.run(event);
      return;
    }
  }

  /** Prevents "ctrl+shift+z" also matching the plain "ctrl+z" entry. */
  function shortcutHasShiftVariant(shortcut) {
    return shortcuts.some(
      (other) => other !== shortcut && other.key === shortcut.key && Boolean(other.ctrl) === Boolean(shortcut.ctrl) && other.shift,
    );
  }

  window.addEventListener('keydown', onKeyDown);

  return {
    shortcuts,
    destroy: () => window.removeEventListener('keydown', onKeyDown),
  };
}
