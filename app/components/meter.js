import { el } from '../dom.js';
import { fmt } from '../stats.js';

// The usage meter in the chat header: "13% · $0.04", or "$0.04+" when some calls were stopped or
// failed before their token report, so the cost is at least that. A tap swaps it in place to the exact
// figures, with only what the provider and LiteLLM report: "1,234 / 200,000 tokens", and your key's
// budget when LiteLLM reports one. Another tap swaps it back. The exact numbers count up as they come in.

// How long the numbers take to count up, in ms; meter.css eases the width over the same time.
const COUNT_MS = 450;

// Past 100% (a window LiteLLM gives too small for what the chat already holds) the label says so
// without a runaway number; the exact figures still show the tokens.
const pct = (sum) => {
  if (sum.percent === 0 && sum.context > 0) {
    return '<1%';
  }
  if (sum.percent > 100) {
    return '>100%';
  }
  return `${sum.percent}%`;
};

// The exact figures: the tokens against the window, the calls not counted, and the key's budget.
function exactText(sum, key) {
  let tokens = `${fmt.int(sum.context)} tokens`;
  if (sum.limit != null) {
    tokens = `${fmt.int(sum.context)} / ${fmt.int(sum.limit)} tokens`;
  }
  const parts = [tokens];
  // Calls stopped or failed before their token report: billed, but not in the figures.
  if (sum.missed === 1) {
    parts.push('1 call not counted');
  } else if (sum.missed) {
    parts.push(`${sum.missed} calls not counted`);
  }
  if (key) {
    parts.push(`${fmt.usd2(key.spend)} of ${fmt.usd2(key.max_budget)} key budget`);
  }
  return parts.join(' · ');
}

// The text with each number in it at `share` (0 to 1) of its value, with its decimals and commas kept.
const countTo = (text, share) => text.replace(/\d[\d,]*(\.\d+)?/g, (n) => {
  const decimals = n.split('.')[1]?.length ?? 0;
  const value = Number(n.replaceAll(',', '')) * share;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: n.includes(','),
  });
});

export function createMeter(button) {
  const ring = el('span', 'meter-ring');
  const label = el('span', 'meter-label');
  button.append(ring, label);

  // Which side shows, the text of each, and the running count's frame.
  let exact = false;
  let short = '';
  let full = '';
  let frame = 0;

  // Named: a tap shows the other side, counting up to the exact one; render shows the same side at once.
  const show = (count) => {
    cancelAnimationFrame(frame);
    button.setAttribute('aria-pressed', String(exact));
    let text = short;
    if (exact) {
      text = full;
    }
    if (!count || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      label.style.width = '';
      label.textContent = text;
      return;
    }

    // ---- width ----
    // Held at the new text's width while the numbers count, so the model beside it doesn't jitter, and
    // eased there from the old width.
    const from = label.offsetWidth;
    label.style.width = '';
    label.textContent = text;
    const to = label.offsetWidth;
    label.style.width = `${from}px`;
    // Reading the width lays out the old one first, so the change to the new one eases.
    void label.offsetWidth;
    label.style.width = `${to}px`;

    // ---- count up ----
    // The last step always writes the real text, so a cut-short count still ends on the right numbers.
    const start = performance.now();
    const step = (now) => {
      const share = (now - start) / COUNT_MS;
      if (share >= 1) {
        label.textContent = text;
        label.style.width = '';
        return;
      }
      label.textContent = countTo(text, share);
      frame = requestAnimationFrame(step);
    };
    label.textContent = countTo(text, 0);
    frame = requestAnimationFrame(step);
  };
  button.addEventListener('click', () => {
    exact = !exact;
    show(exact);
  });

  return {
    render(sum, { key = null } = {}) {
      button.hidden = !sum;
      if (!sum) return;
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
      short = [
        size,
        sum.cost != null && fmt.usdShort(sum.cost) + plus,
      ].filter(Boolean).join(' · ');
      full = exactText(sum, key);
      show(false);
    },
  };
}
