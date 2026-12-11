// Small shared pieces for the F14 polish pass: empty states, segment chips and form fields.
// CSS: src/styles/polish.css.
import { h } from '../lib/dom';

/** An empty list: what's going on, plus the one thing to do next. */
export function emptyState(text: string, action?: [string, () => void]): HTMLElement {
  return h('div', { class: 'empty-state' }, h('p', { class: 'empty' }, text),
    action ? h('button', { type: 'button', class: 'btn', onclick: action[1] as EventListener }, action[0]) : null);
}

/**
 * Segment chips that scroll sideways (Jobs, Schedule). A fade on the edge that has more
 * chips, and the selected chip scrolled into view. Uses scrollLeft, not scrollIntoView, so
 * the page itself never moves (Back keeps its place).
 */
export function segScroller(tabs: HTMLElement): HTMLElement {
  const wrap = h('div', { class: 'seg-wrap' }, tabs);
  const edges = () => {
    const more = tabs.scrollWidth - tabs.clientWidth;
    wrap.classList.toggle('more-left', tabs.scrollLeft > 4);
    wrap.classList.toggle('more-right', more - tabs.scrollLeft > 4);
  };
  tabs.addEventListener('scroll', edges, { passive: true });
  requestAnimationFrame(() => {
    const on = tabs.querySelector<HTMLElement>('[aria-selected="true"]');
    if (on) {
      const left = on.offsetLeft - tabs.offsetLeft;
      // Keep the chip and a bit of the next one in view.
      if (left + on.offsetWidth > tabs.scrollLeft + tabs.clientWidth - 24 || left < tabs.scrollLeft) {
        tabs.scrollLeft = Math.max(0, left - (tabs.clientWidth - on.offsetWidth) / 2);
      }
    }
    edges();
  });
  return wrap;
}

/** A form field: label above, the input, plain error text under it. */
export interface Field { el: HTMLElement; input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement; error: (msg: string | null) => void }

let n = 0;
export function field(label: string, input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, hint?: string): Field {
  const id = input.id || `f${++n}`;
  input.id = id;
  input.removeAttribute('aria-label'); // the visible label names it
  const err = h('p', { class: 'field-err', id: id + '-err', role: 'alert', hidden: true });
  const el = h('div', { class: 'field' }, h('label', { for: id }, label), hint ? h('p', { class: 'field-hint' }, hint) : null, input, err);
  return {
    el, input,
    error: (msg) => {
      err.hidden = !msg; err.textContent = msg ?? '';
      if (msg) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', id + '-err'); }
      else { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); }
    },
  };
}
