import { el, onClickOutside, onWidthChange } from '../dom.js';
import { isBigPaste, createPaste } from '../paste/paste.js'; // paste

const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_TEXT = 512 * 1024;
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|toml|ini|xml|html|css|js|mjs|ts|jsx|tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|ps1|sql|log|env|conf)$/i;

const DOC_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/></svg>'; // paste
const GITLAB_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21l-9-7 3-10 3 7h6l3-7 3 10z"/></svg>'; // gitlab
const M365_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h12v8H3zM3 5l6 4.5L15 5M13 15h8v5h-3l-2 2v-2h-3z"/></svg>'; // m365
const FOLDER_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const PEEK_ICON = '<svg class="icon peek" viewBox="0 0 24 24" aria-hidden="true"><g class="peek-eyes"><ellipse cx="9.8" cy="7" rx="1.5" ry="1.85"/><ellipse cx="14.2" cy="7" rx="1.5" ry="1.85"/></g><path d="M5 9h14v11H5z"/><path class="peek-lid" d="M4 6h16v3H4z"/><path d="M10 13h4"/></svg>'; // sandbox
const MCP_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path stroke-width="1.47" d="M3.7 11.13L11.99 2.84C13.13 1.7 14.99 1.7 16.13 2.84V2.84C17.27 3.98 17.27 5.84 16.13 6.98L9.87 13.24M9.96 13.16L16.13 6.98C17.27 5.84 19.13 5.84 20.27 6.98L20.32 7.03C21.46 8.17 21.46 10.03 20.32 11.17L12.82 18.67C12.44 19.05 12.44 19.67 12.82 20.05L14.36 21.59M14.06 4.91L7.93 11.04C6.78 12.19 6.78 14.04 7.93 15.19V15.19C9.07 16.33 10.93 16.33 12.07 15.19L18.2 9.06"/></svg>'; // mcp
const BRANCH_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10"/><path d="M18 9c0 5-6 4-11.2 8.2"/></svg>'; // git

const readAs = (file, how) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  if (how === 'url') {
    r.readAsDataURL(file);
  } else {
    r.readAsText(file);
  }
});

// The message box: Enter to send, Shift+Enter for a new line, Send/Stop button,
// and attachments from the button, paste or drag-and-drop (all the same path).
// While a reply is being written the button is Stop, until there's something in the box to send:
// then it's Send again, and what you send goes into the reply (main.js decides when).
// The + button opens a menu (Attach files, Connect folder, …) when it has more than files to offer.
export function createComposer({
  form,
  input,
  send,
  attach,
  fileInput,
  tray,
  dropZone,
  overlay,
  menu,
  onConnectFolder,
  onDisconnectFolder,
  onConnectGitlab, // gitlab
  onDisconnectGitlab, // gitlab
  onPickGitlabBranch, // gitlab
  onToggleSandbox, // sandbox
  onToggleM365, // m365
  onToggleMcp, // mcp
  onSend,
  onStop,
  notify,
}) {
  let files = [];
  let folderName = null;
  let folderGit = null; // git: { branch, ahead, behind }
  let gitlabProject = null; // gitlab: { path, ref }
  let sandbox = null; // sandbox: null (off), 'on' or 'running'
  let m365 = false; // m365: on for this chat
  let mcpServers = []; // mcp: [{ key, name, title }] on for this chat
  let busy = false;

  // The box is as tall as its text (up to 200px), plus its own border, whatever the theme sets.
  function autosize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight + input.offsetHeight - input.clientHeight, 200)}px`;
  }
  // A font that loads late changes the line height.
  input.ownerDocument.fonts?.ready.then(autosize);

  function hasDraft() {
    return Boolean(input.value.trim() || files.length);
  }
  // The button says what Enter does now: Stop only while a reply is being written and the box is empty.
  function drawSend() {
    const stop = busy && !hasDraft();
    send.classList.toggle('stop', stop);
    let label;
    if (stop) {
      label = 'Stop';
    } else if (busy) {
      label = 'Send, into the reply being written';
    } else {
      label = 'Send';
    }
    send.setAttribute('aria-label', label);
  }

  // ---- tray ----
  function removeButton(label, onClick) {
    const remove = el('button', 'tray-remove', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', label);
    remove.addEventListener('click', onClick);
    return remove;
  }

  // git: "slop · main ⇡2⇣1": the branch, and commits to push and to pull (as of the last fetch).
  function gitParts(chip) {
    const { branch, ahead, behind } = folderGit;
    chip.classList.add('git');
    chip.append(el('span', 'git-sep', '·'), el('span', 'git-branch', branch));
    let sync = '';
    if (ahead) sync += `⇡${ahead}`;
    if (behind) sync += `⇣${behind}`;
    if (sync) chip.append(el('span', 'git-sync', sync));
    const counts = [
      ahead && `${ahead} to push`,
      behind && `${behind} to pull`,
    ].filter(Boolean).join(', ');
    let detail = '';
    if (counts) detail = `: ${counts} (as of your last fetch)`;
    chip.title += `\nGit branch ${branch}${detail}`;
  }

  function folderChip() {
    const chip = el('span', 'tray-chip folder');
    chip.title = 'Connected folder (read-only)';
    let icon = FOLDER_ICON;
    if (folderGit) icon = BRANCH_ICON; // git
    chip.innerHTML = icon;
    chip.append(el('span', 'tray-name', folderName));
    if (folderGit) gitParts(chip); // git
    chip.append(removeButton(`Disconnect folder ${folderName}`, onDisconnectFolder));
    return chip;
  }

  // gitlab: "team/app · main", the GitLab project connected to this chat.
  function gitlabChip() {
    const chip = el('span', 'tray-chip gitlab');
    chip.title = `GitLab project ${gitlabProject.path} on ${gitlabProject.ref} (read-only)`;
    chip.innerHTML = GITLAB_ICON;
    const branch = el('button', 'gitlab-branch');
    branch.type = 'button';
    branch.append(el('span', 'git-branch', gitlabProject.ref), el('span', 'gitlab-caret', '▾'));
    branch.setAttribute('aria-label', `Branch ${gitlabProject.ref}, pick another`);
    branch.addEventListener('click', () => onPickGitlabBranch?.(chip));
    chip.append(
      el('span', 'tray-name', gitlabProject.path),
      el('span', 'git-sep', '·'),
      branch,
      removeButton(`Disconnect GitLab project ${gitlabProject.path}`, onDisconnectGitlab),
    );
    return chip;
  }

  // m365: "Microsoft 365", on for this chat: the model can search and read the user's mail, Teams and files.
  function m365Chip() {
    const chip = el('span', 'tray-chip m365');
    chip.title = 'Microsoft 365 (read-only): the model can search and read your mail, Teams messages and files';
    chip.innerHTML = M365_ICON;
    chip.append(
      el('span', 'tray-name', 'Microsoft 365'),
      removeButton('Turn off Microsoft 365 for this chat', () => {
        onToggleM365();
        input.focus();
      }),
    );
    return chip;
  }

  // sandbox: "Sandbox", on for this chat. Its box peeks out while code runs.
  function sandboxChip() {
    let className = 'tray-chip sandbox';
    if (sandbox === 'running') className += ' running';
    const chip = el('span', className);
    if (sandbox === 'running') {
      chip.title = 'Sandbox: running code';
    } else {
      chip.title = 'Sandbox: the model can run JavaScript here, with no network, page or storage';
    }
    chip.innerHTML = PEEK_ICON;
    chip.append(
      el('span', 'tray-name', 'Sandbox'),
      removeButton('Turn off the sandbox', () => {
        onToggleSandbox();
        input.focus();
      }),
    );
    return chip;
  }

  // mcp: an MCP server on for this chat; × turns it off.
  function mcpChip(server) {
    const chip = el('span', 'tray-chip mcp');
    chip.title = server.title;
    chip.innerHTML = server.icon ?? MCP_ICON; // openapi: an API has its own
    chip.append(
      el('span', 'tray-name', server.name),
      removeButton(`Turn off ${server.name}`, () => {
        onToggleMcp(server.key);
        input.focus();
      }),
    );
    return chip;
  }

  // paste: a big paste shows as a chip; the model searches and reads it as needed.
  function pasteChip(f, i) {
    const chip = el('span', 'tray-chip paste');
    chip.title = `Pasted text, ${f.lines.toLocaleString('en-US')} lines. Kept in this tab only; the model searches and reads it as needed.`;
    chip.innerHTML = DOC_ICON;
    chip.append(
      el('span', 'tray-name', f.name),
      removeButton(`Remove pasted text (${f.name})`, () => {
        files.splice(i, 1);
        renderTray();
        input.focus();
      }),
    );
    return chip;
  }

  function renderTray() {
    // Attachments count as something to send.
    drawSend();
    tray.hidden = (
      !files.length
      && !folderName
      && !gitlabProject // gitlab
      && !sandbox // sandbox
      && !m365 // m365
      && !mcpServers.length // mcp
    );
    const chips = [];
    if (folderName) chips.push(folderChip());
    if (gitlabProject) chips.push(gitlabChip()); // gitlab
    if (m365) chips.push(m365Chip()); // m365
    if (sandbox) chips.push(sandboxChip()); // sandbox
    chips.push(...mcpServers.map(mcpChip)); // mcp
    chips.push(...files.map((f, i) => {
      if (f.kind === 'paste') return pasteChip(f, i); // paste
      const chip = el('span', 'tray-chip');
      if (f.kind === 'image') {
        const img = el('img');
        img.src = f.dataUrl;
        img.alt = '';
        chip.append(img);
      }
      chip.append(
        el('span', 'tray-name', f.name),
        removeButton(`Remove ${f.name}`, () => {
          files.splice(i, 1);
          renderTray();
          input.focus();
        }),
      );
      return chip;
    }));
    tray.replaceChildren(...chips);
  }

  // ---- attach ----
  async function add(list) {
    for (const file of list) {
      try {
        if (file.type.startsWith('image/')) {
          if (file.size > MAX_IMAGE) {
            notify(`${file.name} is larger than 10 MB.`);
            continue;
          }
          files.push({ kind: 'image', name: file.name || 'pasted-image.png', dataUrl: await readAs(file, 'url') });
        } else if (file.type.startsWith('text/') || TEXT_EXT.test(file.name)) {
          if (file.size > MAX_TEXT) {
            notify(`${file.name} is larger than 512 KB.`);
            continue;
          }
          files.push({ kind: 'text', name: file.name, text: await readAs(file, 'text') });
        } else {
          notify(`${file.name} can't be attached: only images and text files are supported.`);
        }
      } catch {
        notify(`Couldn't read ${file.name}.`);
      }
    }
    renderTray();
  }

  // ---- send ----
  // Named: the form's submit and Enter in the box both send.
  function submit() {
    if (busy && !hasDraft()) return onStop();
    const text = input.value.trim();
    if (!text && !files.length) return;
    if (onSend({ text, files }) === false) return;
    input.value = '';
    files = [];
    renderTray();
    autosize();
    drawSend();
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  input.addEventListener('input', () => {
    autosize();
    drawSend();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    submit();
  });
  input.addEventListener('paste', (e) => {
    const pasted = [...(e.clipboardData?.files ?? [])];
    if (!pasted.length) {
      // paste
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!isBigPaste(text)) return;
      e.preventDefault();
      try {
        files.push(createPaste(text));
      } catch (err) {
        notify(err.message);
      }
      renderTray();
      return;
    }
    if (!e.clipboardData.types.includes('text/plain')) e.preventDefault();
    add(pasted);
  });

  // ---- menu ----
  // The menu opens when it has more than "Attach files" to offer (folders, GitLab); otherwise the button picks files.
  if (!onConnectFolder) {
    for (const item of menu.querySelectorAll('[data-action^="folder"]')) item.hidden = true;
  }
  const hasMenu = () => [...menu.querySelectorAll('button[data-action]')]
    .some((b) => b.dataset.action !== 'files' && !b.hidden);
  let stopOutside = null;
  // Named: a click outside, Escape, a width change and the menu's own items all close it.
  function closeMenu() {
    menu.hidden = true;
    attach.setAttribute('aria-expanded', 'false');
    stopOutside?.();
    stopOutside = null;
  }
  attach.addEventListener('click', () => {
    if (!hasMenu()) return fileInput.click();
    if (menu.hidden) {
      const r = attach.getBoundingClientRect();
      menu.style.left = `${r.left}px`;
      menu.style.bottom = `${attach.ownerDocument.defaultView.innerHeight - r.top + 6}px`;
      menu.hidden = false;
      attach.setAttribute('aria-expanded', 'true');
      menu.querySelector('button').focus();
      stopOutside = onClickOutside([menu, attach], closeMenu);
    } else {
      closeMenu();
    }
  });
  fileInput.addEventListener('change', () => {
    add([...fileInput.files]);
    fileInput.value = '';
  });

  // The button's label says what it does now: open the menu, or just pick files.
  const labelAttach = () => {
    if (hasMenu()) {
      attach.setAttribute('aria-haspopup', 'menu');
      attach.setAttribute('aria-expanded', String(!menu.hidden));
      attach.setAttribute('aria-label', 'Attach files and more');
    } else {
      attach.removeAttribute('aria-haspopup');
      attach.removeAttribute('aria-expanded');
      attach.setAttribute('aria-label', 'Attach images or text files');
    }
  };
  labelAttach();
  menu.addEventListener('click', (e) => {
    const item = e.target.closest('button[data-action]');
    if (!item) return;
    if (item.dataset.action === 'sandbox') return onToggleSandbox?.(); // sandbox: a switch, so the menu stays open and shows it change
    if (item.dataset.action === 'm365') return onToggleM365?.(); // m365: a switch too
    if (item.dataset.action === 'mcp') return onToggleMcp?.(item.dataset.server); // mcp: a switch too
    closeMenu();
    if (item.dataset.action === 'files') fileInput.click();
    else if (item.dataset.action === 'gitlab') onConnectGitlab?.(); // gitlab
    else onConnectFolder();
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeMenu();
      attach.focus();
    }
  });
  onWidthChange(closeMenu);

  // ---- drag and drop ----
  const hasFiles = (e) => e.dataTransfer?.types?.includes('Files');
  let depth = 0;
  dropZone.addEventListener('dragenter', (e) => {
    if (hasFiles(e)) {
      depth++;
      overlay.hidden = false;
    }
  });
  dropZone.addEventListener('dragleave', (e) => {
    if (hasFiles(e) && --depth <= 0) {
      depth = 0;
      overlay.hidden = true;
    }
  });
  dropZone.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  dropZone.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    add([...e.dataTransfer.files]);
    input.focus();
  });

  return {
    setBusy(value) {
      busy = value;
      form.classList.toggle('busy', busy);
      drawSend();
    },
    focus: () => input.focus(),
    text: () => input.value,
    setText(text) {
      input.value = text;
      autosize();
      drawSend();
    },
    // After a theme change.
    fit: autosize,
    setGitlab(project) { // gitlab
      gitlabProject = project || null; // gitlab
      renderTray(); // gitlab
      labelAttach(); // gitlab
    }, // gitlab
    setM365(on) { // m365
      m365 = Boolean(on);
      menu.querySelector('[data-action="m365"]')?.setAttribute('aria-checked', String(m365));
      renderTray();
      labelAttach();
    },
    setSandbox(value) { // sandbox
      if (value === sandbox) return;
      sandbox = value || null;
      menu.querySelector('[data-action="sandbox"]')?.setAttribute('aria-checked', String(Boolean(sandbox)));
      renderTray();
    },
    setMcp(list) { // mcp
      mcpServers = list;
      for (const item of menu.querySelectorAll('[data-action="mcp"]')) {
        item.setAttribute('aria-checked', String(list.some((s) => s.key === item.dataset.server)));
      }
      renderTray();
      labelAttach();
    },
    setFolder(name, git = null) {
      folderName = name || null;
      folderGit = null; // git
      if (name) folderGit = git; // git
      renderTray();
    },
  };
}
