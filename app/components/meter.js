import { el } from '../dom.js';
import { fmt } from '../stats.js';

// The usage meter in the chat header: "13% · $0.04", or "$0.04+" when some calls were stopped or
// failed before their token report, so the cost is at least that. A tap swaps it in place to the exact
// figures, with only what the provider and LiteLLM report: "1,234 / 200,000 tokens". Another tap swaps
// it back. Both swaps are instant.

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

// The exact figures: the tokens against the window, and the calls not counted.
function exactText(sum) {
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
  return parts.join(' · ');
}

export function createMeter(button) {
  const ring = el('span', 'meter-ring');
  const label = el('span', 'meter-label');
  button.append(ring, label);

  // Which side shows, and the text of each.
  let exact = false;
  let short = '';
  let full = '';

  // Named: a tap and render both show the side that's on.
  const show = () => {
    button.setAttribute('aria-pressed', String(exact));
    if (exact) {
      label.textContent = full;
    } else {
      label.textContent = short;
    }
  };
  button.addEventListener('click', () => {
    exact = !exact;
    show();
  });

  return {
    render(sum) {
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
      full = exactText(sum);
      show();
    },
  };
}
