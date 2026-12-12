// Autopilot → Stage from tags (F43, 0059). Agents put a fixed tag in Leads Notes; Slate sets
// the heat Stage from it (with Status and Deal stage) and writes it to the Notion lead. Off until
// Zuhayr turns it on (once the agents tag). Shows the switch, last run, how many leads are
// tagged and would move now, the tag list, and the last Stage writes with their errors.
import { h } from '../lib/dom';
import { ago } from '../lib/when';
import { toast } from '../lib/undo';
import { fetchStageTags, setStageTags, TAG_LIST, type StageWrite } from '../lib/stagetags';
import type { Ctx } from '../modules/types';

export function stageTagsSection(ctx: Ctx): HTMLElement {
  const sec = h('section', { class: 'section ap-sec', id: 'sec-stagetags' }, h('h3', {}, 'Stage from tags'),
    h('div', { class: 'skel', 'aria-busy': 'true' }, h('div', { class: 'skel-row' })));
  void (async () => {
    const d = await fetchStageTags();
    const head = h('h3', {}, 'Stage from tags');
    if (!d) {
      sec.replaceChildren(head, h('p', { class: 'empty' }, "Stage from tags didn't load."),
        h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.refresh()) as EventListener }, 'Try again'));
      return;
    }
    const sw = h('button', { type: 'button', class: 'ap-switch' + (d.on ? ' on' : ''), role: 'switch', 'aria-checked': String(d.on),
      'aria-label': `Stage from tags: ${d.on ? 'on' : 'off'}` }, h('span', {})) as HTMLButtonElement;
    sw.onclick = async () => {
      sw.disabled = true;
      const e = await setStageTags(!d.on);
      if (e) { sw.disabled = false; toast(e); return; }
      ctx.refresh(`Stage from tags ${d.on ? 'off' : 'on'}.`);
    };
    sec.replaceChildren(head,
      h('div', { class: 'job ap-job' },
        h('div', { class: 'row-line' }, h('b', {}, 'Stage from tags'), sw),
        h('p', { class: 'meta' }, 'Sets the heat Stage on the Notion lead from the tag an agent put in Notes (the last tag wins), with Status and Deal stage. Only up, except to 0 for Lost or 9 to 8 for a missed call. Only if the lead still shows the Stage Slate read. Turn it on once the agents tag.'),
        h('p', { class: 'meta muted' }, `${d.tagged} tagged lead${d.tagged === 1 ? '' : 's'} · ${d.due} would change now`),
        h('p', { class: 'meta muted' }, d.last_run_at ? `Last run ${ago(d.last_run_at)}${d.last_result ? ' · ' + d.last_result : ''}` : 'Not run yet.')),
      h('details', { class: 'fold' }, h('summary', {}, 'The tags'),
        h('ul', { class: 'a2c-list' }, ...TAG_LIST.map(([t, n, what]) => h('li', {}, h('b', {}, t), ` Stage ${n}: ${what}`)))),
      writes(d.writes));
  })();
  return sec;
}

function writes(rows: StageWrite[]): HTMLElement {
  if (!rows.length) return h('p', { class: 'empty' }, 'No Stage writes yet.');
  return h('ul', { class: 'a2c-list' }, ...rows.map((w) => {
    const [label, tone, note] = w.notion_at ? ['Done', 'ok', null] : w.skipped ? ['Not sent', 'wn', w.skipped]
      : w.error ? [w.tries >= 3 ? 'Stopped' : 'Trying again', 'dg', w.error] : ['Waiting', 'in', null];
    return h('li', { class: 'a2c-row' },
      h('div', { class: 'row-line' }, h('span', {}, `${w.business ?? 'A lead'}: Stage ${w.from ?? 'empty'} → ${w.to} (${w.tag})`), h('span', { class: 'chip ' + tone }, label)),
      note ? h('p', { class: tone === 'dg' ? 'meta ap-err' : 'meta muted' }, note) : null,
      h('p', { class: 'meta muted' }, ago(w.created_at)));
  }));
}
