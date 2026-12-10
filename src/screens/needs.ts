// "Needs you": the short list at the top of Command (owner) and Creative (partner).
// One row per thing waiting: count, one line, chevron. Tapping opens the screen or section
// where it gets done. Rows at zero are hidden.
import { h } from '../lib/dom';
import { icon } from '../lib/icons';

export interface NeedItem { n: number; text: string; go: () => void }

export const plural = (n: number, one: string, many = one + 's') => (n === 1 ? one : many);

export function needsYou(items: NeedItem[]): HTMLElement {
  const live = items.filter((i) => i.n > 0);
  return h('section', { class: 'needs', id: 'sec-needs' }, h('h2', {}, 'Needs you'),
    live.length
      ? h('div', { class: 'needs-list' }, ...live.map((i) => h('button', { type: 'button', class: 'need', onclick: i.go as EventListener },
        h('span', { class: 'need-n' }, String(i.n)), h('span', { class: 'need-t' }, i.text), icon('chevron', 'chev'))))
      : h('p', { class: 'clear' }, 'Nothing needs you right now.'));
}
