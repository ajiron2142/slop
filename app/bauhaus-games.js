// A small game in each new chat (optional add-on), for the Bauhaus 3D theme only. While that theme
// is on, an empty chat shows a short message from slop with one of five little games in it: stamp a
// poster, copy the shapes, tap the shapes before they sink, stack the blocks, or find the odd one
// out. It's picked at random for each new chat. The message goes away as soon as the chat has a
// message, and with any other theme nothing here shows or runs.
//
// Rules, all fixed: nothing is sent anywhere or kept (scores live only on screen); it only adds to
// the empty chat's placeholder, so the rest of the app doesn't know it's there; a game stops (its
// timers and animation frames end) whenever its message leaves the screen.
//
// To remove it: delete this file, app/bauhaus-extras.js, styles/themes/bauhaus-3d.css and
// tests/suites/bauhaus3d.mjs, and the lines marked "bauhaus-3d" in index.html (three) and tests/run.mjs.

const THEME = 'theme-bauhaus3d';
const EMPTY_TEXT = 'Start a conversation.'; // what messages.js shows in an empty chat
const rnd = (n) => Math.floor(Math.random() * n);

const MARKUP = `
<div class="g-game g-poster" data-g="poster" hidden><div class="g-hint">tap to make a poster</div><button type="button" class="g-clear">Clear</button></div>
<div class="g-game g-copy" data-g="copy" hidden><div class="g-row"><span class="g-msg">Copy the shapes</span><span class="g-score">0</span></div><div class="g-pads"><button type="button" class="c" aria-label="Circle"></button><button type="button" class="s" aria-label="Square"></button><button type="button" class="t" aria-label="Triangle"></button><button type="button" class="d" aria-label="Quarter circle" hidden></button><button type="button" class="h" aria-label="Arch" hidden></button></div><button type="button" class="g-go">Start</button></div>
<div class="g-game g-whack" data-g="whack" hidden><div class="g-row"><span class="g-msg">Tap the shapes before they sink</span><span class="g-score">0</span></div><div class="g-holes">${'<div class="g-hole"><b></b></div>'.repeat(6)}</div><button type="button" class="g-go">Start</button></div>
<div class="g-game g-stack" data-g="stack" hidden><div class="g-row"><span class="g-msg">Tap to drop each block</span><span class="g-score">0</span></div><div class="g-tower"><div class="g-tw"><b class="g-moving"></b></div></div><button type="button" class="g-go">Start</button></div>
<div class="g-game g-odd" data-g="odd" hidden><div class="g-row"><span class="g-msg">Find the odd one out</span><span class="g-score">0</span></div><div class="g-grid"></div><button type="button" class="g-go">Start</button></div>`;

// Restarts a CSS animation by taking its class off and putting it back.
const replay = (node, cls) => { node.classList.remove(cls); void node.offsetWidth; node.classList.add(cls); };

// Each game gets its root and returns { stop, preview }: stop ends it and puts it back as it was;
// preview shows a still of it before Start.
const GAMES = {
  poster(st) {
    const K = ['var(--red)', 'var(--blu)', 'var(--yel)', 'var(--ink)'];
    const S = ['c', 's', 't'];
    st.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.g-clear')) return;
      const r = st.getBoundingClientRect();
      const b = document.createElement('b');
      b.className = `g-stamp ${S[rnd(3)]}`;
      b.style.left = `${e.clientX - r.left}px`;
      b.style.top = `${e.clientY - r.top}px`;
      b.style.setProperty('--s', `${28 + rnd(48)}px`);
      b.style.setProperty('--r', `${rnd(90) - 45}deg`);
      b.style.setProperty('--k', K[rnd(4)]);
      st.append(b);
      replay(st, 'thud');
    });
    const clear = () => st.querySelectorAll('.g-stamp').forEach((o) => { o.classList.add('out'); setTimeout(() => o.remove(), 300); });
    st.querySelector('.g-clear').addEventListener('click', clear);
    return { stop: () => st.querySelectorAll('.g-stamp').forEach((o) => o.remove()), preview() {} };
  },

  copy(st) {
    const box = st.querySelector('.g-pads');
    const pads = [...box.querySelectorAll('button')];
    const msg = st.querySelector('.g-msg');
    const sc = st.querySelector('.g-score');
    const go = st.querySelector('.g-go');
    let seq = [];
    let at = 0;
    let listen = false;
    let timers = [];
    let shapes = 3;
    const later = (ms, f) => timers.push(setTimeout(f, ms));
    const flash = (k, ms = 320) => { pads[k].classList.add('lit'); later(ms, () => pads[k].classList.remove('lit')); };
    const setPads = (n) => { shapes = n; pads.forEach((p, i) => { p.hidden = i >= n; }); box.className = `g-pads n${n}`; };
    const show = () => {
      listen = false;
      st.classList.add('busy');
      msg.textContent = 'Watch…';
      const step = Math.max(250, 540 - seq.length * 22);
      seq.forEach((k, i) => later(500 + i * step, () => flash(k, step * 0.6)));
      later(500 + seq.length * step, () => { listen = true; at = 0; msg.textContent = 'Your turn'; });
    };
    const stop = () => {
      timers.forEach(clearTimeout);
      timers = [];
      listen = false;
      setPads(3);
      pads.forEach((p) => p.classList.remove('lit', 'new'));
      st.classList.remove('busy', 'oops');
      msg.textContent = 'Copy the shapes';
      go.textContent = 'Start';
    };
    go.addEventListener('click', () => { stop(); seq = [rnd(3)]; sc.textContent = '0'; show(); });
    pads.forEach((p, k) => p.addEventListener('click', () => {
      flash(k, 180);
      if (!listen) return;
      if (k !== seq[at]) {
        listen = false;
        replay(st, 'oops');
        msg.textContent = seq.length > 1 ? `Oops! You got ${seq.length - 1}` : 'Oops! Try again';
        st.classList.remove('busy');
        go.textContent = 'Again';
        return;
      }
      if (++at < seq.length) return;
      listen = false;
      sc.textContent = String(seq.length);
      // A new shape joins at 3 and at 7 in a row.
      const grow = seq.length === 3 ? 4 : seq.length === 7 ? 5 : 0;
      if (grow) { setPads(grow); replay(pads[grow - 1], 'new'); msg.textContent = 'New shape!'; seq.push(grow - 1); }
      else { msg.textContent = 'Nice'; seq.push(rnd(shapes)); }
      later(grow ? 1100 : 700, show);
    }));
    return { stop, preview() {} };
  },

  whack(st) {
    const bs = [...st.querySelectorAll('.g-hole b')];
    const msg = st.querySelector('.g-msg');
    const sc = st.querySelector('.g-score');
    const go = st.querySelector('.g-go');
    let score = 0;
    let end = 0;
    let on = false;
    let timers = [];
    const later = (ms, f) => timers.push(setTimeout(f, ms));
    const finish = () => {
      on = false;
      timers.forEach(clearTimeout);
      timers = [];
      bs.forEach((b) => b.classList.remove('up'));
      msg.textContent = `Time! You got ${score}`;
      st.classList.remove('busy');
      go.textContent = 'Again';
    };
    const pop = () => {
      if (!on) return;
      const left = end - Date.now();
      if (left <= 0) return finish();
      msg.textContent = `${Math.ceil(left / 1000)}s left`;
      const free = bs.filter((b) => !b.classList.contains('up') && !b.classList.contains('hit'));
      const b = free[rnd(free.length)];
      if (b) {
        // After 5, a black shape sometimes comes up: tapping it costs 2.
        b.className = score >= 5 && Math.random() < 0.25 ? 'x' : ['c', 's', 't'][rnd(3)];
        void b.offsetWidth;
        b.classList.add('up');
        later(Math.max(360, 1050 - score * 30), () => b.classList.remove('up'));
      }
      later(Math.max(200, 700 - score * 22), pop);
    };
    bs.forEach((b) => b.addEventListener('pointerdown', () => {
      if (!on || !b.classList.contains('up')) return;
      b.classList.remove('up');
      b.classList.add('hit');
      if (b.classList.contains('x')) { score = Math.max(0, score - 2); replay(st, 'oops'); msg.textContent = 'Not the black one! −2'; }
      else score++;
      sc.textContent = String(score);
      later(160, () => b.classList.remove('hit'));
    }));
    const stop = () => {
      on = false;
      timers.forEach(clearTimeout);
      timers = [];
      bs.forEach((b) => { b.className = ''; });
      st.classList.remove('busy', 'oops');
      msg.textContent = 'Tap the shapes before they sink';
      go.textContent = 'Start';
    };
    go.addEventListener('click', () => { stop(); score = 0; sc.textContent = '0'; on = true; end = Date.now() + 20000; st.classList.add('busy'); pop(); });
    const preview = () => bs.forEach((b, i) => { b.className = i === 0 ? 'c up' : i === 4 ? 's up' : i === 2 ? 't up' : ''; });
    return { stop, preview };
  },

  stack(st) {
    const area = st.querySelector('.g-tower');
    const tw = st.querySelector('.g-tw');
    const mv = st.querySelector('.g-moving');
    const msg = st.querySelector('.g-msg');
    const sc = st.querySelector('.g-score');
    const go = st.querySelector('.g-go');
    const H = 18;
    const COL = ['var(--red)', 'var(--blu)', 'var(--yel)'];
    let on = false;
    let raf = 0;
    let x = 0;
    let dir = 1;
    let w = 0;
    let prev = null;
    let n = 0;
    let speed = 0;
    let W = 260;
    let last = 0;
    const put = (b, left, width, level, colour) => { b.style.left = `${left}px`; b.style.width = `${width}px`; b.style.bottom = `${level * H}px`; b.style.background = colour; };
    const block = (colour, cls = '') => { const b = document.createElement('b'); if (cls) b.className = cls; tw.insertBefore(b, mv); return b; };
    const lift = () => { tw.style.transform = `translateY(${Math.max(0, (n + 2) * H - (area.clientHeight || 150))}px)`; };
    const loop = (now) => {
      if (!on) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      x += dir * speed * dt;
      if (x < 0) { x = 0; dir = 1; }
      if (x > W - w) { x = W - w; dir = -1; }
      put(mv, x, w, n, COL[n % 3]);
      raf = requestAnimationFrame(loop);
    };
    const end = () => { on = false; cancelAnimationFrame(raf); mv.classList.add('g-cut'); msg.textContent = `Toppled! ${n - 1} high`; st.classList.remove('busy'); go.textContent = 'Again'; };
    area.addEventListener('pointerdown', () => {
      if (!on) return;
      let l = Math.max(x, prev.l);
      let r = Math.min(x + w, prev.l + prev.w);
      if (r - l <= 0) return end();
      const perfect = Math.abs(x - prev.l) < 4;
      if (perfect) { l = prev.l; r = prev.l + prev.w; }
      const b = block();
      put(b, l, r - l, n, COL[n % 3]);
      if (perfect) { b.classList.add('g-perfect'); msg.textContent = 'Perfect!'; }
      else {
        msg.textContent = '';
        const cutLeft = x < l ? x : r;
        const cutWidth = w - (r - l);
        if (cutWidth > 0) { const c = block('', 'g-cut'); put(c, cutLeft, cutWidth, n, COL[n % 3]); setTimeout(() => c.remove(), 650); }
      }
      prev = { l, w: r - l };
      w = r - l;
      n++;
      sc.textContent = String(n - 1);
      speed += 11;
      x = dir > 0 ? 0 : W - w;
      lift();
    });
    const stop = () => {
      on = false;
      cancelAnimationFrame(raf);
      tw.querySelectorAll('b:not(.g-moving)').forEach((b) => b.remove());
      tw.style.transform = '';
      mv.classList.remove('g-cut');
      st.classList.remove('busy');
      msg.textContent = 'Tap to drop each block';
      go.textContent = 'Start';
    };
    go.addEventListener('click', () => {
      stop();
      W = area.clientWidth || 260;
      const bw = Math.min(130, W * 0.5);
      prev = { l: (W - bw) / 2, w: bw };
      put(block(), prev.l, bw, 0, 'var(--ink)');
      n = 1; w = bw; x = 0; dir = 1; speed = 95;
      sc.textContent = '0';
      on = true;
      msg.textContent = '';
      st.classList.add('busy');
      last = performance.now();
      raf = requestAnimationFrame(loop);
    });
    const preview = () => {
      stop();
      [['var(--ink)', 30, 40], ['var(--red)', 32, 36], ['var(--blu)', 34, 30], ['var(--yel)', 36, 26]].forEach(([c, l, width], i) => {
        const b = block();
        b.style.left = `${l}%`; b.style.width = `${width}%`; b.style.bottom = `${i * H}px`; b.style.background = c;
      });
    };
    return { stop, preview };
  },

  odd(st) {
    const grid = st.querySelector('.g-grid');
    const msg = st.querySelector('.g-msg');
    const sc = st.querySelector('.g-score');
    const go = st.querySelector('.g-go');
    const SH = ['c', 's', 't'];
    const CO = ['var(--red)', 'var(--blu)', 'var(--yel)'];
    let on = false;
    let lvl = 0;
    let end = 0;
    let iv = 0;
    const cell = (shape, colour) => { const b = document.createElement('button'); b.type = 'button'; b.className = `g-cell ${shape}`; b.style.setProperty('--k', colour); return b; };
    // Each level makes the odd one harder to spot: another shape, then colour, a turn, a size, a shade.
    const round = () => {
      const size = lvl < 3 ? 3 : lvl < 6 ? 4 : lvl < 12 ? 5 : lvl < 16 ? 6 : 7;
      const hard = Math.max(0, lvl - 12);
      const mode = lvl < 3 ? 'shape' : lvl < 6 ? 'colour' : lvl < 9 ? 'turn' : lvl < 12 ? 'size' : ['turn', 'size', 'shade'][rnd(3)];
      const shape = mode === 'turn' ? SH[1 + rnd(2)] : SH[rnd(3)];
      const col = CO[rnd(3)];
      const odd = rnd(size * size);
      grid.style.gridTemplateColumns = `repeat(${size}, 1fr)`;
      grid.replaceChildren();
      for (let i = 0; i < size * size; i++) {
        const b = cell(shape, col);
        if (i === odd) {
          b.dataset.odd = '1';
          if (mode === 'shape') b.className = `g-cell ${SH[(SH.indexOf(shape) + 1 + rnd(2)) % 3]}`;
          else if (mode === 'colour') b.style.setProperty('--k', CO[(CO.indexOf(col) + 1 + rnd(2)) % 3]);
          else if (mode === 'turn') b.style.rotate = `${lvl < 12 ? Math.max(8, 32 - (lvl - 6) * 6) : Math.max(4, 10 - hard)}deg`;
          else if (mode === 'size') b.style.scale = lvl < 12 ? (0.7 + (lvl - 9) * 0.05).toFixed(2) : Math.min(0.93, 0.84 + hard * 0.01).toFixed(2);
          else b.style.setProperty('--k', `color-mix(in srgb, ${col} ${Math.min(92, 72 + hard * 2)}%, #f7f2e7)`);
        }
        grid.append(b);
      }
    };
    const finish = () => { on = false; clearInterval(iv); grid.replaceChildren(); msg.textContent = `Time! You found ${lvl}`; st.classList.remove('busy'); go.textContent = 'Again'; };
    grid.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('.g-cell');
      if (!on || !b) return;
      if (b.dataset.odd) { sc.textContent = String(++lvl); round(); }
      else { replay(st, 'oops'); end -= 2000; }
    });
    const stop = () => { on = false; clearInterval(iv); grid.replaceChildren(); st.classList.remove('busy', 'oops'); msg.textContent = 'Find the odd one out'; go.textContent = 'Start'; };
    go.addEventListener('click', () => {
      stop();
      lvl = 0;
      sc.textContent = '0';
      on = true;
      end = Date.now() + 30000;
      st.classList.add('busy');
      round();
      iv = setInterval(() => { const left = end - Date.now(); if (left <= 0) return finish(); msg.textContent = `${Math.ceil(left / 1000)}s left`; }, 200);
    });
    const preview = () => {
      grid.style.gridTemplateColumns = 'repeat(3, 1fr)';
      grid.replaceChildren(...['c', 'c', 'c', 'c', 's', 'c', 'c', 'c', 'c'].map((shape) => { const b = cell(shape, 'var(--red)'); b.tabIndex = -1; return b; }));
    };
    return { stop, preview };
  },
};

// The message from slop that holds the game: built once and moved into each new empty-chat placeholder.
export function startBauhausGames({ chat, pane, newChatButton, chatList }) {
  const hello = document.createElement('div');
  hello.className = 'b3-hello';
  hello.innerHTML = `<span class="who">slop</span><div class="b3-line">New chat. Here's a little game while you think.</div><div class="b3-game">${MARKUP}</div>`;
  const games = [...hello.querySelectorAll('.g-game')].map((root) => ({ root, ...GAMES[root.dataset.g](root) }));
  let current = null;
  let fresh = true; // the next empty chat gets a new game

  const roll = () => {
    current?.stop();
    const others = games.filter((g) => g !== current);
    current = others[rnd(others.length)];
    games.forEach((g) => { g.root.hidden = g !== current; });
    current.stop();
    current.preview();
  };
  const leave = () => {
    current?.stop();
    const empty = hello.parentElement;
    if (empty) { hello.remove(); empty.textContent = EMPTY_TEXT; }
  };
  const place = () => {
    if (!chat.classList.contains(THEME)) return leave();
    const empty = [...pane.children].find((n) => n.classList.contains('empty'));
    if (!empty) { if (hello.isConnected) leave(); else current?.stop(); fresh = true; return; }
    if (hello.parentElement === empty) return;
    if (fresh || !current) { roll(); fresh = false; }
    empty.replaceChildren(hello);
  };

  // A new chat, or another chat picked from the list, gets a new game the next time it's empty.
  newChatButton?.addEventListener('click', () => { fresh = true; }, true);
  chatList?.addEventListener('click', (e) => { if (e.target.closest('.chat-open')) fresh = true; }, true);
  new MutationObserver(place).observe(pane, { childList: true });
  new MutationObserver(place).observe(chat, { attributes: true, attributeFilter: ['class'] });
  place();
  return { roll };
}

startBauhausGames({
  chat: document.getElementById('chat'),
  pane: document.getElementById('messages'),
  newChatButton: document.getElementById('new-chat'),
  chatList: document.getElementById('chat-list'),
});
