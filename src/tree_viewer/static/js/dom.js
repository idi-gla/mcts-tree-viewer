// @ts-check
//
// Small DOM helpers. All text goes through textContent: strings from the server are plain
// text and are never treated as HTML.

/**
 * Look up an element that must exist in index.html, checking its type.
 *
 * @template {Element} T
 * @param {string} id
 * @param {{ new (): T, name: string }} type element class
 * @returns {T}
 */
export function byId(id, type) {
  const el = document.getElementById(id);
  if (!(el instanceof type)) {
    throw new Error(`viewer: #${id} is missing from index.html or isn't a ${type.name}`);
  }
  return el;
}

/**
 * Create an element.
 *
 * @param {string} tag
 * @param {{ className?: string, text?: string, title?: string,
 *           attrs?: Record<string, string>, style?: Record<string, string> }} [props]
 * @param {(Node | string | null | undefined)[]} [children]
 * @returns {HTMLElement}
 */
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text != null) node.textContent = props.text;
  if (props.title) node.title = props.title;
  for (const [k, v] of Object.entries(props.attrs ?? {})) node.setAttribute(k, v);
  for (const [k, v] of Object.entries(props.style ?? {})) node.style.setProperty(k, v);
  for (const child of children) {
    if (child == null) continue;
    node.append(child);
  }
  return node;
}

/**
 * Replace the children of <parent>.
 * @param {Element} parent
 * @param {(Node | string)[]} children
 */
export function setChildren(parent, children) {
  parent.replaceChildren(...children);
}

/**
 * A muted one-line message element.
 * @param {string} text
 */
export function muted(text) {
  return el("div", { className: "text-muted", text });
}
