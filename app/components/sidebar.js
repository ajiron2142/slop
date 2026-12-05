import { el } from '../dom.js';

// The chat list: open, delete, search, collapse to a rail, and the slide-over
// menu on narrow screens.
export function createSidebar({
  app,
  list,
  search,
  menuButton,
  collapseButton,
  scrim,
  onOpen,
  onDelete,
  onSearch,
  onCollapse,
}) {
  let timer = 0;
  // What the list last showed (active chat, search, ids and titles), to skip identical re-renders.
  let shown = null;
  // Same width as the CSS: below it the sidebar slides over the chat instead of collapsing to a rail.
  const narrow = window.matchMedia('(max-width: 760px)');

  function setCollapsed(collapsed) {
    app.classList.toggle('collapsed', collapsed);
    collapseButton.setAttribute('aria-expanded', String(!collapsed));
    let label = 'Collapse sidebar';
    if (collapsed) {
      label = 'Expand sidebar';
    }
    collapseButton.setAttribute('aria-label', label);
  }

  // Named: the scrim, Esc, the collapse button, opening a chat and the caller all close it.
  function close() { app.classList.remove('sidebar-open'); }

  // ---- open and delete ----

  list.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    const id = btn?.closest('li')?.dataset.id;
    if (!id) return;
    if (btn.dataset.action === 'open') {
      close();
      onOpen(id);
    } else {
      onDelete(id);
    }
  });
  // ---- search, menu and collapse ----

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
    if (e.key === 'Escape' && app.classList.contains('sidebar-open')) {
      close();
      menuButton.focus();
    }
  });

  // ---- holding the chat's width while the sidebar slides ----

  // While the sidebar slides, the chat already has the width it will end with, so its text and code
  // don't rewrap on every frame; it lets go when the slide ends. No slide (reduced motion), no hold.
  const chat = app.querySelector('.chat');
  // Named: attached for both transitionend and transitioncancel.
  const letGo = (e) => {
    // Not while a newer slide runs.
    if (e.target === app && !app.getAnimations().length) chat.style.width = '';
  };
  app.addEventListener('transitionend', letGo);
  app.addEventListener('transitioncancel', letGo);
  function holdChat(collapsing) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let property = '--sidebar-open';
    if (collapsing) {
      property = '--sidebar-closed';
    }
    const to = parseFloat(getComputedStyle(app).getPropertyValue(property));
    chat.style.width = `${app.getBoundingClientRect().width - to}px`;
  }

  // ---- the list ----

  const api = {
    close,
    setCollapsed,
    query: () => search.value.trim(),
    render(chats, activeId) {
      // The list comes back as a new array after every reply, so it's compared by what it shows.
      const key = `${activeId}\n${search.value.trim()}\n${chats.map((m) => `${m.id}\t${m.title}`).join('\n')}`;
      if (shown === key) return;
      shown = key;
      if (!chats.length) {
        let empty = 'No chats yet';
        if (search.value.trim()) {
          empty = 'No matches';
        }
        list.replaceChildren(el('li', 'chat-empty', empty));
        return;
      }
      list.replaceChildren(...chats.map((meta) => {
        let className = '';
        if (meta.id === activeId) {
          className = 'active';
        }
        const li = el('li', className);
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
