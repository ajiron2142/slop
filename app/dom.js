// The two DOM helpers every part of the page uses.

export const $ = (id) => document.getElementById(id);

// An element with an optional class and text: el('button', 'btn primary', 'Save').
export function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
