/**
 * style-scope.js -- "do style edits go to this layer, or to its role in the
 * preset?", shared by every surface that edits a layer's style.
 *
 * It used to be a module variable inside ui/inspector.js, which was fine while
 * the inspector was the only thing that wrote styles. Since 2026-10-08 Blend and
 * Opacity sit at the head of the layer list (ui/layer-head.js) and swatches can
 * be clicked from the Swatches tab (ui/swatches-panel.js). Three surfaces with
 * their own idea of the scope would mean the switch in the inspector says "this
 * layer" while a swatch click quietly restyles every title -- so there is one.
 *
 * Defaults to 'layer' on Emanuele's instruction (CLAUDE.md decision 12).
 */

let scope = 'layer';
const listeners = new Set();

export function styleScope() {
  return scope;
}

export function setStyleScope(next) {
  if (next !== 'layer' && next !== 'preset') return;
  if (scope === next) return;
  scope = next;
  for (const listener of listeners) listener(scope);
}

export function onStyleScopeChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Routes a style patch to the layer overrides or to the preset roles of
 * `layers`, according to the scope. The one place that branch is written.
 */
export function applyStyleTo(store, scene, layers, patch, label = 'change style') {
  if (!scene || layers.length === 0) return;
  if (scope === 'preset') {
    const roles = [...new Set(layers.map((layer) => layer.role))];
    for (const role of roles) store.setRoleStyle(scene.handout.presetId, role, patch);
  } else {
    store.setStyleOverride(scene.handout.id, layers.map((layer) => layer.id), patch, label);
  }
}
