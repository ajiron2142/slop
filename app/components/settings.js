import { $ } from '../dom.js';
import { createPicker } from './picker.js';
import { listThemes, applyTheme, warmFonts } from '../theme.js';
import { defaultNote, defaultNoteFor } from './default-note.js';
import { configDefault } from '../storage.js';

// The settings dialog: connection, system prompt, theme, and local data.
export function createSettings({ getSettings, onSave, onTest, onForgetKey, onDeleteAll, onExport, onImport }) {
  const dialog = $('settings');
  const fields = { baseUrl: $('set-base-url'), apiKey: $('set-api-key'), systemPrompt: $('set-system') };
  const status = $('settings-status');
  $('key-form').addEventListener('submit', (e) => e.preventDefault()); // Enter in the key box submits nothing

  const showStats = $('set-stats');
  showStats.addEventListener('change', () => onSave({ showStats: showStats.checked }, { quiet: true }));

  const setTheme = async (id) => { applyTheme(id); await onSave({ theme: id }, { quiet: true }); themeNote.update(); };
  const themes = createPicker($('theme-picker'), {
    label: 'Theme',
    onOpen: warmFonts,
    onSelect: setTheme,
  });
  // The theme list names the one config.json gives as the default.
  const themeList = () => listThemes().map((t) => (t.id === configDefault('theme') ? { ...t, name: `${t.name} (default)` } : t));

  // A note beside each setting config.json gives a default for; Reset saves the default at once.
  const notes = [
    defaultNoteFor(fields.baseUrl, 'baseUrl', { save: (value) => run(() => onSave({ baseUrl: value })) }),
    defaultNoteFor(fields.systemPrompt, 'systemPrompt', { trim: false, save: (value) => onSave({ systemPrompt: value }, { quiet: true }) }),
  ];
  fields.baseUrl.after(notes[0].node);
  fields.systemPrompt.after(notes[1].node);
  const themeNote = defaultNote('theme', { value: () => getSettings().theme, reset: async (id) => { await setTheme(id); themes.set(themeList(), id); } });
  $('theme-picker').after(themeNote.node);

  const read = () => ({
    baseUrl: fields.baseUrl.value.trim(),
    apiKey: fields.apiKey.value.trim(),
    systemPrompt: fields.systemPrompt.value,
  });

  function setStatus(text, kind = '') {
    status.textContent = text;
    status.className = `settings-status ${kind}`;
  }

  async function run(fn) {
    try { setStatus(...(await fn())); } catch (e) { setStatus(e.message, 'bad'); }
  }

  $('save-settings').addEventListener('click', () => run(() => onSave(read())));
  $('test-conn').addEventListener('click', () => run(() => onTest(read())));
  $('forget-key').addEventListener('click', () => { fields.apiKey.value = ''; run(onForgetKey); });
  $('delete-all').addEventListener('click', () => run(onDeleteAll));
  $('export-btn').addEventListener('click', () => run(onExport));
  $('import-btn').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) run(() => onImport(file));
  });
  $('close-settings').addEventListener('click', () => dialog.close());
  // Clicking the dimmed backdrop (outside the dialog box) closes it.
  dialog.addEventListener('click', (e) => {
    const r = dialog.getBoundingClientRect();
    const outside = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    if (e.target === dialog && outside) dialog.close();
  });

  return {
    open(message = '') {
      const s = getSettings();
      for (const [key, input] of Object.entries(fields)) input.value = s[key];
      themes.set(themeList(), s.theme);
      for (const note of [...notes, themeNote]) note.update();
      showStats.checked = s.showStats;
      setStatus(message);
      if (!dialog.open) dialog.showModal();
    },
  };
}
