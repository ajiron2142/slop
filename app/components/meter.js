import { el, onClickOutside } from '../dom.js';
import { fmt } from '../stats.js';

// The usage meter in the chat header: "13% · $0.04", or "$0.04+" when some calls were stopped or
// failed before their token report, so the cost is at least that. Clicking it opens a summary right
// below it, with only figures the provider and LiteLLM report: the context window, this chat's cost,
// and your key's budget (when LiteLLM reports one).

// Past 100% (a window LiteLLM gives too small for what the chat already holds) the label says so
// without a runaway number; the summary still shows the exact tokens.
const pct = (sum) => {
  if (sum.percent === 0 && sum.context > 0) {
    return '<1%';
  }
  if (sum.percent > 100) {
    return '>100%';
  }
  return `${sum.percent}%`;
};
const date = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// A titled line with the figures on the right: "Context window   1.2k / 32.8k  4%".
function line(title, detail, figure) {
  const head = el('div', 'meter-line');
  const right = el('span', 'meter-detail', detail);
  if (figure) right.append(el('b', '', figure));
  head.append(el('span', '', title), right);
  return head;
}

function bar(percent, state = '') {
  const node = el('div', `meter-bar ${state}`);
  node.style.setProperty('--p', `${Math.min(100, percent)}%`);
  return node;
}

function context(sum) {
  if (sum.limit == null) return [line('Context window', `${fmt.int(sum.context)} tokens`)];
  let state = '';
  if (sum.tooLong) {
    state = 'bad';
  }
  const nodes = [
    line('Context window', `${fmt.short(sum.context)} / ${fmt.short(sum.limit)} `, pct(sum)),
    bar(sum.percent, state),
  ];
  if (sum.tooLong) {
    nodes.push(el(
      'div',
      'meter-cap bad',
      `Too long for ${sum.tooLongFor}: start a new chat or pick a model with a bigger window.`,
    ));
  }
  return nodes;
}

// Only when LiteLLM reports a budget for your key.
function budget(key) {
  if (!key) return [];
  let percent = 100;
  if (key.max_budget > 0) {
    percent = Math.round((key.spend / key.max_budget) * 100);
  }
  let resets = '';
  if (key.budget_reset_at) {
    resets = `resets ${date(key.budget_reset_at)} `;
  }
  let state = '';
  if (percent >= 90) {
    state = 'bad';
  } else if (percent >= 75) {
    state = 'warn';
  }
  return [
    line('Key budget', resets, `${percent}%`),
    bar(percent, state),
    el('div', 'meter-cap', `${fmt.usd2(key.spend)} of ${fmt.usd2(key.max_budget)} spent`),
  ];
}

// This chat's cost, the sum of each reply's at its own model's price.
function chatCost(sum) {
  let figure = '—';
  if (sum.cost != null) {
    figure = fmt.usd(sum.cost);
    if (sum.missed) {
      figure += '+';
    }
  }
  const nodes = [line('Chat cost', '', figure)];
  // Calls stopped or failed before their token report: billed, but not in the figures.
  if (sum.missed) {
    let calls = 'calls';
    if (sum.missed === 1) {
      calls = 'call';
    }
    nodes.push(el(
      'div',
      'meter-cap',
      `${sum.missed} ${calls} not counted: stopped or failed before the token report came, so the cost is at least this.`,
    ));
  }
  return nodes;
}

export function createMeter({ row, button, pop }) {
  const ring = el('span', 'meter-ring');
  const label = el('span', 'meter-label');
  button.append(ring, label);

  let stopOutside = null;
  // Named: the button, Escape, a click outside and render all open or close it.
  const toggle = (open) => {
    pop.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    stopOutside?.();
    if (open) {
      stopOutside = onClickOutside(row, () => toggle(false));
    } else {
      stopOutside = null;
    }
  };
  button.addEventListener('click', () => toggle(pop.hidden));
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) {
      toggle(false);
      button.focus();
    }
  });

  return {
    render(sum, { key = null } = {}) {
      row.hidden = !sum;
      if (!sum) {
        toggle(false);
        return;
      }
      button.classList.toggle('too-long', sum.tooLong);
      ring.style.setProperty('--p', `${Math.min(100, sum.percent ?? 0)}%`);
      ring.hidden = sum.percent == null;
      let size;
      if (sum.percent != null) {
        size = pct(sum);
      } else {
        size = `${fmt.short(sum.context)} tokens`;
      }
      let plus = '';
      if (sum.missed) {
        plus = '+';
      }
      label.textContent = [
        size,
        sum.cost != null && fmt.usdShort(sum.cost) + plus,
      ].filter(Boolean).join(' · ');
      pop.replaceChildren(...context(sum), ...chatCost(sum), ...budget(key));
    },
  };
}
