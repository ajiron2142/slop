import { el } from '../dom.js';

// The chat list: open, rename (double-click), delete, search, collapse to a rail, and the slide-over
// menu on narrow screens.
export function createSidebar({ app, list, search, menuButton, collapseButton, scrim, onOpen, onRename, onDelete, onSearch, onCollapse }) {
  let timer = 0;
  let shown = null; // what the list last showed (active chat, search, ids and titles), to skip identical re-renders
  let editing = null; // while a name is being edited, a newer list waits here until it's done
  // Same width as the CSS: below it the sidebar slides over the chat instead of collapsing to a rail.
  const narrow = window.matchMedia('(max-width: 760px)');

  list.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    const id = btn?.closest('li')?.dataset.id;
    if (!id) return;
    if (btn.dataset.action === 'open') { close(); onOpen(id); }
    else onDelete(id);
  });
  // Double-click a title to rename it: Enter or clicking away saves, Esc cancels. An empty name isn't saved.
  list.addEventListener('dblclick', (e) => {
    const open = e.target.closest('.chat-open');
    const id = open?.closest('li')?.dataset.id;
    if (!id) return;
    const input = el('input', 'chat-rename');
    Object.assign(input, { value: open.title, spellcheck: false, autocomplete: 'off', placeholder: 'A name is needed' });
    input.setAttribute('aria-label', 'Chat name');
    editing = { waiting: null };
    const finish = (save) => {
      if (!editing) return;
      const title = input.value.trim();
      if (save && !title) return input.focus(); // refused: keep editing until there's a name or Esc
      const { waiting } = editing;
      editing = null;
      input.replaceWith(open);
      if (waiting) api.render(...waiting);
      if (save && title !== open.title) onRename(id, title);
    };
    input.addEventListener('keydown', (k) => {
      if (k.key === 'Enter') { k.preventDefault(); finish(true); }
      if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); finish(false); }
    });
    input.addEventListener('blur', () => finish(Boolean(input.value.trim())));
    open.replaceWith(input);
    input.focus();
    input.select();
  });
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => onSearch(search.value.trim()), 150);
  });
  menuButton.addEventListener('click', () => app.classList.toggle('sidebar-open'));
  scrim.addEventListener('click', close);
  // The same button collapses the sidebar on a wide window and closes the slide-over on a narrow one.
  collapseButton.addEventListener('click', () => {
    if (narrow.matches) return close();
    holdChat(!app.classList.contains('collapsed'));
    setCollapsed(!app.classList.contains('collapsed'));
    onCollapse(app.classList.contains('collapsed'));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && app.classList.contains('sidebar-open')) { close(); menuButton.focus(); }
  });

  function setCollapsed(collapsed) {
    app.classList.toggle('collapsed', collapsed);
    collapseButton.setAttribute('aria-expanded', String(!collapsed));
    collapseButton.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
  }

  function close() { app.classList.remove('sidebar-open'); }

  // While the sidebar slides, the chat already has the width it will end with, so its text and code
  // don't rewrap on every frame; it lets go when the slide ends. No slide (reduced motion), no hold.
  const chat = app.querySelector('.chat');
  const letGo = (e) => { if (e.target === app && !app.getAnimations().length) chat.style.width = ''; }; // not while a newer slide runs
  app.addEventListener('transitionend', letGo);
  app.addEventListener('transitioncancel', letGo);
  function holdChat(collapsing) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const to = parseFloat(getComputedStyle(app).getPropertyValue(collapsing ? '--sidebar-closed' : '--sidebar-open'));
    const panel = app.querySelector('#panel').getBoundingClientRect().width; // the side panel's column, 0 when it's shut
    chat.style.width = `${app.getBoundingClientRect().width - to - panel}px`;
  }

  const api = {
    close,
    renaming: () => Boolean(editing),
    setCollapsed,
    query: () => search.value.trim(),
    render(chats, activeId) {
      if (editing) { editing.waiting = [chats, activeId]; return; }
      // The list comes back as a new array after every reply, so it's compared by what it shows.
      const key = `${activeId}\n${search.value.trim()}\n${chats.map((m) => `${m.id}\t${m.title}`).join('\n')}`;
      if (shown === key) return;
      shown = key;
      if (!chats.length) {
        list.replaceChildren(el('li', 'chat-empty', search.value.trim() ? 'No matches' : 'No chats yet'));
        return;
      }
      list.replaceChildren(...chats.map((meta) => {
        const li = el('li', meta.id === activeId ? 'active' : '');
        li.dataset.id = meta.id;
        const open = el('button', 'chat-open', meta.title || 'Untitled');
        open.dataset.action = 'open';
        open.title = meta.title;
        const del = el('button', 'chat-delete', '×');
        del.dataset.action = 'delete';
        del.setAttribute('aria-label', `Delete "${meta.title}"`);
        li.append(open, del);
        return li;
      }));
    },
  };
  return api;
}
