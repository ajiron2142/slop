// Review pictures (lean-shots branch only, not for main). With SHOTS=1, `npm test` also takes a cropped,
// highlighted picture of each element in shot-selectors.json the first few times it shows up with
// different text, just before each page action. Pictures and an index go to shots/.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const SELECTORS = JSON.parse(readFileSync(new URL('./shot-selectors.json', import.meta.url), 'utf8'));
const MAX_PER = 20;
const OUT = 'shots';
mkdirSync(OUT, { recursive: true });

const found = {}; // selector -> [{ file, text, theme, width, where }]
const seen = {}; // selector -> Set of keys already pictured
const perBucket = {}; // pictures per selector, theme and phone-or-not
let suite = '';
let label = '';
let count = 0;

export function setSuite(name) {
  suite = name;
  label = 'start';
}

export function setLabel(text) {
  label = text;
}

function look(sels) {
  const out = [];
  for (const s of sels) {
    const all = document.querySelectorAll(s);
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      const r = el.getBoundingClientRect();
      if (r.width < 3 || r.height < 3) continue;
      if (r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      out.push({
        s,
        i,
        box: { x: r.left, y: r.top, w: r.width, h: r.height },
        text: (el.textContent || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 200),
        theme: (document.getElementById('chat')?.className.match(/theme-(\S+)/) || [])[1] || '',
        width: innerWidth,
        height: innerHeight,
      });
      break;
    }
  }
  return out;
}

function mark([s, i, on]) {
  const el = document.querySelectorAll(s)[i];
  if (!el) return;
  if (on) {
    el.dataset.shotOutline = el.style.outline;
    el.style.outline = '3px solid #ff2d55';
    el.style.outlineOffset = '-2px';
  } else {
    el.style.outline = el.dataset.shotOutline || '';
    el.style.outlineOffset = '';
    delete el.dataset.shotOutline;
  }
}

async function capture(page) {
  if (page.isClosed()) return;
  const sels = SELECTORS;
  let hits;
  try {
    hits = await page.evaluate(look, sels);
  } catch {
    return;
  }
  for (const h of hits) {
    const key = `${h.text}|${Math.round(h.box.w / 20)}|${Math.round(h.box.h / 20)}|${h.theme}|${h.width}`;
    seen[h.s] ??= new Set();
    if (seen[h.s].has(key)) continue;
    const bucket = `${h.s}|${h.theme}|${h.width < 700}`;
    perBucket[bucket] = (perBucket[bucket] ?? 0) + 1;
    if (perBucket[bucket] > MAX_PER) continue;
    seen[h.s].add(key);
    const pad = 70;
    let x0 = Math.max(0, h.box.x - pad);
    let y0 = Math.max(0, h.box.y - pad);
    let x1 = Math.min(h.width, h.box.x + h.box.w + pad);
    let y1 = Math.min(h.height, h.box.y + h.box.h + pad);
    if (x1 - x0 < 460) {
      x0 = Math.max(0, Math.min(x0, h.width - 460));
      x1 = Math.min(h.width, x0 + 460);
    }
    if (y1 - y0 < 240) {
      y0 = Math.max(0, Math.min(y0, h.height - 240));
      y1 = Math.min(h.height, y0 + 240);
    }
    const file = `s${++count}.jpg`;
    try {
      await page.evaluate(mark, [h.s, h.i, true]);
      await page.screenshot({ path: `${OUT}/${file}`, type: 'jpeg', quality: 72, clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, timeout: 3000 });
      await page.evaluate(mark, [h.s, h.i, false]);
    } catch {
      continue;
    }
    found[h.s] ??= [];
    found[h.s].push({ file, text: h.text, theme: h.theme, width: h.width, where: `${suite}: ${label}` });
  }
}

const PAGE_ACTIONS = new Set(['click', 'dblclick', 'fill', 'press', 'type', 'hover', 'check', 'uncheck', 'selectOption',
  'setInputFiles', 'dragAndDrop', 'goto', 'reload', 'goBack', 'close', 'evaluate', 'waitForFunction', 'waitForSelector',
  'waitForTimeout', 'focus', 'dispatchEvent', 'tap', 'setViewportSize']);
const INPUT_ACTIONS = new Set(['press', 'type', 'down', 'up', 'click', 'move', 'insertText', 'dblclick', 'wheel', 'tap']);

function wrapInput(page, input) {
  return new Proxy(input, {
    get(t, prop) {
      const v = t[prop];
      if (typeof v !== 'function') return v;
      if (!INPUT_ACTIONS.has(prop)) return v.bind(t);
      return async (...args) => {
        await capture(page);
        return v.apply(t, args);
      };
    },
  });
}

function wrapPage(page) {
  return new Proxy(page, {
    get(t, prop) {
      if (prop === 'keyboard' || prop === 'mouse' || prop === 'touchscreen') return wrapInput(t, t[prop]);
      const v = t[prop];
      if (typeof v !== 'function') return v;
      if (!PAGE_ACTIONS.has(prop)) return v.bind(t);
      return async (...args) => {
        await capture(t);
        return v.apply(t, args);
      };
    },
  });
}

function wrapContext(context) {
  return new Proxy(context, {
    get(t, prop) {
      const v = t[prop];
      if (typeof v !== 'function') return v;
      if (prop === 'newPage') return async (...args) => wrapPage(await v.apply(t, args));
      if (prop === 'close') {
        return async (...args) => {
          for (const p of t.pages()) await capture(p);
          return v.apply(t, args);
        };
      }
      return v.bind(t);
    },
  });
}

export function wrap(browser) {
  return new Proxy(browser, {
    get(t, prop) {
      const v = t[prop];
      if (typeof v !== 'function') return v;
      if (prop === 'newContext') return async (...args) => wrapContext(await v.apply(t, args));
      if (prop === 'newPage') return async (...args) => wrapPage(await v.apply(t, args));
      return v.bind(t);
    },
  });
}

export function save() {
  writeFileSync(`${OUT}/index.json`, JSON.stringify(found, null, 1));
  const missing = SELECTORS.filter((s) => !found[s]);
  console.log(`shots: ${count} pictures, ${SELECTORS.length - missing.length} of ${SELECTORS.length} selectors found`);
  console.log(`shots: not found: ${missing.join('  ')}`);
}
