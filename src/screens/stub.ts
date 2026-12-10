// Placeholder for a module that's switched on but not built yet (sales, quotes, booking
// intake, brain views). Shows the module's note from the modules table.
import { h } from '../lib/dom';
import type { Ctx } from '../modules/types';

export function stubScreen(ctx: Ctx): HTMLElement {
  const label = ctx.row?.label ?? 'This page';
  const note = typeof ctx.row?.config?.note === 'string' ? ctx.row.config.note : null;
  return h('div', {},
    h('h2', {}, label),
    note ? h('p', { class: 'muted' }, note) : null,
    h('p', { class: 'empty' }, 'Not built yet.'));
}
