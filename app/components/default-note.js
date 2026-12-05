import { el } from '../dom.js';
import { configDefault } from '../storage.js';

// The small note beside a setting that config.json gives a default for (see config.js): "Default"
// while it has that value, or "Reset to default" once it's been changed, which puts the default back.
// Settings with no default from config.json get no note. `value` reads what the setting is now,
// `reset(value)` sets and saves it.
export function defaultNote(key, { value, reset }) {
  const node = el('span', 'default-note');
  // Named: it runs now, after a Reset, and whenever the caller asks.
  const update = () => {
    const def = configDefault(key);
    node.hidden = def === undefined;
    if (node.hidden) return;
    const changed = value() !== def;
    node.classList.toggle('changed', changed);
    if (def) {
      node.title = `Default: ${def}`;
    } else {
      node.title = 'Default: empty';
    }
    if (!changed) {
      node.replaceChildren('Default');
      return;
    }
    const button = el('button', 'default-reset', 'Reset to default');
    button.type = 'button';
    button.addEventListener('click', async () => {
      await reset(def);
      update();
    });
    node.replaceChildren(button);
  };
  update();
  return { node, update };
}

// The note for a text box: it follows what's typed, and Reset puts the default in the box and saves
// it the way the box saves itself (as if typed, then left), unless `save` is given.
export function defaultNoteFor(input, key, { trim = true, save } = {}) {
  const note = defaultNote(key, {
    value: () => {
      if (trim) {
        return input.value.trim();
      }
      return input.value;
    },
    reset: async (def) => {
      input.value = def;
      if (save) {
        await save(def);
      } else {
        for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
      }
    },
  });
  input.addEventListener('input', note.update);
  return note;
}
