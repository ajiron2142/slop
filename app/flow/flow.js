import { el } from '../dom.js';

// The reply's tree (optional add-on to the activity add-on): beside the opened steps, a small tree of
// where the reply went: you, the model, each place it used (a folder, a GitLab project, pasted text),
// and the reply last. It grows downward as the reply works. Each place shows one ring per call, in
// order: green worked, red failed, filling while it runs, grey for the model's thinking; a red badge
// counts a place's failures. While the reply runs, the line to the place in use moves and everything
// but what's happening now is faded. Point at, click or tap a box, ring or step to pick out its
// partners, or a red badge to pick out that place's failed calls; click it again, or empty space, to
// show everything. It draws only what activity.js already recorded, so it lives and goes with that:
// memory only, nothing sent to the model.
//
// Rules, all fixed: it's shown only when the chat has something connected (otherwise the model has
// no tools, so there's nowhere to go); a call belongs to the place whose tools include its name, or to
// the model when none does; a place appears when it's first used, so places are always in that order
// and one the model never used isn't drawn; the reply box appears once the model starts writing or
// the reply ends, and says how the reply ended, never what a tool did; a call failed when its result
// starts with "Error:"; a place's badge counts failures up to 9, then says 9+, so it's always a
// circle. Below 640px wide the tree goes above the steps.
//
// To remove it: delete app/flow/ and tests/suites/flow.mjs, and every line tagged "flow" (main.js,
// activity/activity.js, index.html, tests/run.mjs).


const RING = '<svg viewBox="0 0 10 10" aria-hidden="true"><circle class="flow-track" cx="5" cy="5" r="4"/><circle class="flow-fill" cx="5" cy="5" r="4"/></svg>';
const SVG = 'http://www.w3.org/2000/svg';
// As in the steps beside it.
const secs = (ms) => {
  if (Math.round(ms) < 1000) {
    return `${Math.round(ms)} ms`;
  } else {
    return `${(ms / 1000).toFixed(1)}s`;
  }
};

// For activity.js: called once per reply with its record; returns { node, draw }.
export function createFlow({ now = () => performance.now() } = {}) {
  return (r) => {
    const node = el('div', 'act-flow');
    const tree = el('div', 'flow-tree');
    const wires = document.createElementNS(SVG, 'svg');
    wires.setAttribute('class', 'flow-wires');
    wires.setAttribute('aria-hidden', 'true');
    const kids = el('div', 'flow-kids');
    // id → its parts
    const boxes = new Map();
    // id of the box a line leads to → the line
    const paths = new Map();
    // step → its ring
    const marks = new Map();
    // What the mouse is over: { step }, { box } or { bad } (a place's failed calls).
    let hover = null;
    // The same, clicked or tapped.
    let pick = null;
    let order = '';

    const makeBox = (id, kind) => {
      const ui = {
        node: el('div', 'flow-box'),
        kind: el('span', 'flow-kind', kind),
        name: el('span', 'flow-name'),
        meta: el('span', 'flow-meta'),
        marks: el('span', 'flow-marks'),
        badge: el('span', 'flow-badge'),
      };
      ui.node.dataset.flowBox = id;
      ui.node.append(ui.badge, ui.kind, ui.name, ui.meta, ui.marks);
      boxes.set(id, ui);
      return ui;
    };
    tree.append(
      wires,
      makeBox('you', 'You').node,
      makeBox('model', 'Model').node,
      kids,
    );
    node.append(tree);

    // Which box a step belongs to.
    const placeOf = (s) => {
      if (s.kind === 'think') {
        return 'model';
      } else {
        return r.places.find((p) => p.tools.includes(s.name))?.id ?? 'model';
      }
    };
    const focusBox = (f) => {
      if (f?.step != null) {
        return placeOf(r.steps[f.step]);
      } else {
        return f?.box ?? f?.bad ?? null;
      }
    };
    // While it runs and nothing is picked, what's happening now stands out.
    const current = () => {
      if (r.ended != null) return null;
      if (r.state === 'tool' || r.state === 'think') return { step: r.steps.length - 1 };
      if (r.state === 'write') {
        return { box: 'reply' };
      } else {
        return { box: 'model' };
      }
    };

    function draw() {
      const shown = r.open && r.places.length > 0;
      r.node.classList.toggle('has-flow', r.places.length > 0);
      node.hidden = !shown;
      if (!shown) return;
      const t = now();
      const ended = r.ended != null;
      const at = r.steps.map(placeOf);

      // ---- the boxes ----
      // The places it has used so far, in the order first used, then the reply once it's writing.
      const ids = r.places
        .filter((p) => at.includes(p.id))
        .sort((a, b) => at.indexOf(a.id) - at.indexOf(b.id))
        .map((p) => p.id);
      if (r.state === 'write' || ended) ids.push('reply');
      for (const id of ids) {
        if (!boxes.has(id)) makeBox(id, r.places.find((p) => p.id === id)?.kind ?? 'Reply');
      }
      if (ids.join() !== order) {
        order = ids.join();
        kids.replaceChildren(...ids.map((id) => boxes.get(id).node));
      }

      const focus = hover ?? pick ?? current();
      const fb = focusBox(focus);
      const stateOf = {};
      for (const [id, ui] of boxes) {
        const mine = r.steps.filter((s, i) => at[i] === id);
        const calls = mine.filter((s) => s.kind === 'tool');
        const failed = calls.filter((s) => s.failed).length;
        const busy = (!ended && mine.some((s) => s.t1 == null))
          || (!ended && (
            (id === 'model' && (r.state === 'wait' || r.state === 'call'))
            || (id === 'reply' && r.state === 'write')
          ));
        const place = r.places.find((p) => p.id === id);
        // Every box drawn has done something: places appear only once used.
        let state;
        if (busy) {
          state = 'on';
        } else {
          state = 'done';
        }
        if (id === 'reply' && ended) {
          if (r.finish === 'stopped') {
            state = 'stopped';
          } else if (r.finish && r.finish !== 'unfinished') {
            state = 'done';
          } else {
            state = 'bad';
          }
        }
        stateOf[id] = state;
        let boxClass = `flow-box ${state}`;
        if (failed) boxClass += ' has-bad';
        if (fb && fb !== id) boxClass += ' flow-dim';
        ui.node.className = boxClass;
        if (id === 'you') {
          ui.name.textContent = 'Your message';
        } else if (id === 'model') {
          ui.name.textContent = r.model;
          const thought = mine.filter((s) => s.kind === 'think').reduce((sum, s) => sum + ((s.t1 ?? t) - s.t0), 0);
          // However short, it did think.
          if (mine.some((s) => s.kind === 'think')) {
            ui.meta.textContent = `thought ${secs(thought)}`;
          } else {
            ui.meta.textContent = '';
          }
        } else if (id === 'reply') {
          ui.name.textContent = { on: 'Writing', done: 'Written', stopped: 'Stopped', bad: 'Didn\'t finish' }[state];
        } else {
          ui.name.textContent = place.name;
          let callWord = 'calls';
          if (calls.length === 1) {
            callWord = 'call';
          }
          ui.meta.textContent = [place.sub, `${calls.length} ${callWord}`].filter(Boolean).join(' · ');
        }
        ui.meta.hidden = !ui.meta.textContent;
        // Always a circle, so never more than two characters.
        if (failed > 9) {
          ui.badge.textContent = '9+';
        } else {
          ui.badge.textContent = failed || '';
        }
        if (failed) {
          let callWord = 'calls';
          if (failed === 1) {
            callWord = 'call';
          }
          ui.badge.title = `${failed} ${callWord} failed: click to pick them out`;
        } else {
          ui.badge.title = '';
        }

        // ---- the rings ----
        // One ring per step, kept between draws so a filling ring keeps filling.
        for (const s of mine) {
          // A note is text, not something the model did.
          if (s.kind === 'note') continue;
          let mk = marks.get(s);
          if (!mk) {
            mk = el('span', 'flow-mk');
            mk.dataset.step = r.steps.indexOf(s);
            marks.set(s, mk);
            ui.marks.append(mk);
          }
          const running = s.t1 == null && !ended;
          if (running) {
            mk.className = 'flow-mk run';
          } else if (s.failed) {
            mk.className = 'flow-mk bad';
          } else if (s.kind === 'think') {
            mk.className = 'flow-mk think';
          } else {
            mk.className = 'flow-mk';
          }
          if (running && !mk.firstChild) mk.innerHTML = RING;
          if (!running && mk.firstChild) mk.replaceChildren();
          if (s.kind === 'think') {
            mk.title = 'Thinking';
          } else {
            mk.title = s.label ?? `Running ${s.name}`;
          }
          mk.classList.toggle('flow-dim', focus?.bad === id && !s.failed);
        }
        ui.marks.hidden = !mine.some((s) => s.kind !== 'note');
      }

      // ---- the steps beside it ----
      // They fade the same way.
      r.steps.forEach((s, i) => {
        const dim = Boolean(focus) && !(
          focus.step === i
          || (focus.box != null && at[i] === focus.box)
          || (focus.bad != null && at[i] === focus.bad && s.failed)
        );
        s.ui?.row.classList.toggle('flow-dim', dim);
        s.ui?.box?.classList.toggle('flow-dim', dim);
      });

      // ---- the lines ----
      // One line down the left, from you to the model, then branching right into each box under it.
      const base = tree.getBoundingClientRect();
      const box = (id) => {
        const b = boxes.get(id).node.getBoundingClientRect();
        return {
          l: b.left - base.left,
          t: b.top - base.top,
          b: b.bottom - base.top,
          m: b.top - base.top + b.height / 2,
        };
      };
      const model = box('model');
      const you = box('you');
      const x = model.l + 14;
      const line = (id, d, state) => {
        let p = paths.get(id);
        if (!p) {
          p = document.createElementNS(SVG, 'path');
          paths.set(id, p);
          wires.append(p);
        }
        p.setAttribute('d', d);
        let lineClass = state;
        if (fb && fb !== id) lineClass = `${state} flow-dim`;
        p.setAttribute('class', lineClass);
      };
      line('model', `M${x},${you.b} L${x},${model.t}`, 'done');
      let placed = [];
      if (order) placed = order.split(',');
      for (const id of placed) {
        const q = box(id);
        let lineState = 'done';
        if (stateOf[id] === 'on') lineState = 'on';
        line(id, `M${x},${model.b} L${x},${q.m - 6} Q${x},${q.m} ${x + 6},${q.m} L${q.l},${q.m}`, lineState);
      }
    }

    // ---- point at, click or tap ----
    // A box picks its place, a ring or a step picks that step, a badge its place's failures.
    // Named: used by both the pointer and the click handler.
    const target = (e) => {
      const badge = e.target.closest('.flow-badge');
      if (badge?.textContent) return { bad: badge.closest('.flow-box').dataset.flowBox };
      const step = e.target.closest('.flow-mk, .act-step');
      if (step) return { step: Number(step.dataset.step) };
      const box = e.target.closest('.flow-box');
      if (box) {
        return { box: box.dataset.flowBox };
      } else {
        return null;
      }
    };
    const same = (a, b) => {
      if (a && b) {
        return a.step === b.step && a.box === b.box && a.bad === b.bad;
      } else {
        return a === b;
      }
    };
    r.node.addEventListener('pointerover', (e) => {
      if (e.pointerType !== 'mouse') return;
      const f = target(e);
      if (!same(f, hover)) {
        hover = f;
        draw();
      }
    });
    r.node.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && hover) {
        hover = null;
        draw();
      }
    });
    r.node.addEventListener('click', (e) => {
      if (e.target.closest('.act-head, .act-box')) return;
      const f = target(e);
      if (!f || same(f, pick)) {
        pick = null;
      } else {
        pick = f;
      }
      draw();
    });

    return { node, draw };
  };
}
