/**
 * dom.js -- the three DOM helpers the panels actually need.
 *
 * Not a framework and not trying to be one (CLAUDE.md decision 6). The panels
 * rebuild small lists from the store on change; `el` is here so that reads like
 * a description of the markup instead of forty lines of createElement.
 */

/**
 * @param {string} tag
 * @param {Object} props `class`, `text`, `html`, `dataset`, `style` and `on`
 *   (a map of event name -> handler) are special; everything else is set as a
 *   property when the element has one and as an attribute otherwise.
 * @param {...(Node|string|null|undefined|false)} children
 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  // Or the browser hangs a list of its own under it, with what was typed there before.
  if (tag === 'input') node.autocomplete = 'off';
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'value') continue; // applied after the children; see below
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style') Object.assign(node.style, value);
    else if (key === 'on') for (const [event, fn] of Object.entries(value)) node.addEventListener(event, fn);
    else setPropertyOrAttribute(node, key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child);
  }
  // `value` is set LAST because a <select> can only take a value that one of its
  // options already offers. Setting it first silently does nothing and the
  // select falls back to its first option -- which showed every text layer as
  // "align: left" regardless of what the preset actually said.
  if (props.value !== undefined && props.value !== null) node.value = props.value;
  return node;
}

/**
 * Sets a value as a property where that works, and as an attribute otherwise.
 *
 * The fallback is not theoretical. `input.list` is a read-only property that
 * reflects the `list` ATTRIBUTE, so `node.list = 'font-family-list'` throws in
 * strict mode -- which is how the font picker's type-ahead was silently dead
 * until the self-test reported the uncaught error. Several other DOM reflections
 * behave the same way, so the rule is: try the property, fall back to the
 * attribute.
 */
function setPropertyOrAttribute(node, key, value) {
  if (key in node) {
    try {
      node[key] = value;
      return;
    } catch {
      /* read-only property; fall through to the attribute */
    }
  }
  node.setAttribute(key, value);
}

export function clear(node) {
  while (node.firstChild) node.firstChild.remove();
}

/** Replaces a container's contents in one go. */
export function render(container, ...children) {
  clear(container);
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    container.append(child);
  }
}
