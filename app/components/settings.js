import { $ } from '../dom.js';
import { createPicker } from './picker.js';
import { listThemes, applyTheme } from '../theme.js';
import { defaultNote, defaultNoteFor } from './default-note.js';
import { configDefault } from '../config.js';

// The settings dialog, in four groups: Connection, Chat, Connectors and Your data.
export function createSettings({
  getSettings,
  hasSignIn = () => false,
  onSave,
  onDeleteAll,
  onExport,
  onImport,
}) {
  const dialog = $('settings');
  const fields = {
    baseUrl: $('set-base-url'),
    apiKey: $('set-api-key'),
    systemPrompt: $('set-system'),
  };
  const status = $('settings-status');
  const fold = $('own-server');

  // The URL and key fold away when sign-in is set up, since then they're optional. The fold is open
  // whenever either is in use, so nothing in use is hidden. Without sign-in they're the way in, so
  // they show plainly, with no fold title.
  function showOwnServer() {
    const s = getSettings();
    fold.classList.toggle('plain', !hasSignIn());
    if (!hasSignIn()) {
      fold.open = true;
    } else if (s.apiKey) {
      fold.open = true;
    } else if (!s.baseUrl) {
      fold.open = true; // signing in needs a URL too
    } else {
      fold.open = s.baseUrl !== configDefault('baseUrl');
    }
  }

  function setStatus(text, kind = '') {
    status.textContent = text;
    status.className = `settings-status ${kind}`;
  }

  async function run(fn) {
    try {
      setStatus(...(await fn()));
    } catch (e) {
      setStatus(e.message, 'bad');
    }
  }

  // Enter in the key box submits nothing.
  $('key-form').addEventListener('submit', (e) => e.preventDefault());

  const showStats = $('set-stats');
  showStats.addEventListener('change', () => onSave({ showStats: showStats.checked }, { quiet: true }));

  // ---- theme ----

  // Named: the picker and the theme's Reset both use it.
  const setTheme = async (id) => {
    applyTheme(id);
    await onSave({ theme: id }, { quiet: true });
    themeNote.update();
  };
  const themes = createPicker($('theme-picker'), {
    label: 'Theme',
    onSelect: setTheme,
  });

  // ---- default notes ----

  // A note beside each setting config.json gives a default for; Reset saves the default at once.
  const notes = [
    defaultNoteFor(fields.baseUrl, 'baseUrl', { save: (value) => run(() => onSave({ baseUrl: value })) }),
    defaultNoteFor(fields.systemPrompt, 'systemPrompt', {
      trim: false,
      save: (value) => onSave({ systemPrompt: value }, { quiet: true }),
    }),
  ];
  fields.baseUrl.after(notes[0].node);
  fields.systemPrompt.after(notes[1].node);
  const themeNote = defaultNote('theme', {
    value: () => getSettings().theme,
    reset: async (id) => {
      await setTheme(id);
      themes.set(listThemes(), id);
    },
  });
  $('theme-picker').after(themeNote.node);

  const read = () => ({
    baseUrl: fields.baseUrl.value.trim(),
    apiKey: fields.apiKey.value.trim(),
    systemPrompt: fields.systemPrompt.value,
  });

  // ---- saving ----

  // Each box saves itself when it's left (or on Enter), like the theme and the stats switch, so there's
  // no Save to forget. The base URL and the key load the models again, and the status says how that went.
  // Named: each box and closing the dialog use it.
  const save = (key) => {
    const value = read()[key];
    if (value === getSettings()[key]) return;
    if (key === 'systemPrompt') {
      onSave({ systemPrompt: value }, { quiet: true });
    } else {
      run(() => onSave({ [key]: value }));
    }
  };
  for (const [key, input] of Object.entries(fields)) input.addEventListener('change', () => save(key));
  // Closing with Escape can skip leaving the box, so nothing typed is lost that way either.
  dialog.addEventListener('close', () => {
    for (const key of Object.keys(fields)) save(key);
  });

  // ---- buttons ----

  $('delete-all').addEventListener('click', () => run(onDeleteAll));
  $('export-btn').addEventListener('click', () => run(onExport));
  $('import-btn').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) run(() => onImport(file));
  });
  $('close-settings').addEventListener('click', () => dialog.close());
  // Pressing the dimmed backdrop (outside the dialog box) closes it. The press, not the click: selecting text
  // in a box and letting go outside counts as a click out here too.
  dialog.addEventListener('mousedown', (e) => {
    const r = dialog.getBoundingClientRect();
    const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    if (e.target === dialog && outside) dialog.close();
  });

  return {
    open(message = '') {
      const s = getSettings();
      for (const [key, input] of Object.entries(fields)) input.value = s[key];
      themes.set(listThemes(), s.theme);
      for (const note of [...notes, themeNote]) note.update();
      showStats.checked = s.showStats;
      showOwnServer();
      setStatus(message);
      if (!dialog.open) dialog.showModal();
    },
  };
}
