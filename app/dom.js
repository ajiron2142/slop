export const $ = (id) => document.getElementById(id);

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// Calls `fn` when the window gets wider or narrower. A phone's keyboard only changes the height, so a
// popup that closes on this stays open while you type in it.
export function onWidthChange(fn) {
  let width = innerWidth;
  addEventListener('resize', () => {
    if (innerWidth === width) return;
    width = innerWidth;
    fn();
  });
}

// Closes a popup when you click outside it (`inside` is an element or a list, e.g. the popup and
// its button). Returns a function that stops listening.
export function onClickOutside(inside, close) {
  const nodes = [].concat(inside);
  // Named so the function returned below can remove it.
  const down = (e) => {
    if (!nodes.some((n) => n.contains(e.target))) close();
  };
  document.addEventListener('pointerdown', down);
  return () => document.removeEventListener('pointerdown', down);
}
