// Resources: how we shoot, gear, editing, delivery, policies, templates and links. Everyone reads;
// Zuhayr and Huzaifa add and edit (RLS, 0023). Search box + category chips + one page per
// resource. The Hub's Links / How a shoot runs / Ground rules are resources that point at
// their hub_blocks row (hub_key), so editing either place changes the same text.
// Opening Ground rules ticks "Read the ground rules" on the person's onboarding checklist.
import { h } from '../lib/dom';
import { hubBlocks, saveHubBlock, type HubBlock } from '../lib/hub';
import { plain, renderMarkdown } from '../lib/markdown';
import { CATEGORIES, deleteResource, resources, saveResource, tickMine, type Category, type Resource } from '../lib/team';
import type { Ctx } from '../modules/types';
import { shortDate } from './fmt';
import '../styles/team.css';

// Screen state kept across redraws (a save redraws the tab; the open page stays open).
let openId: string | null = null;
let openHubKey: string | null = null;
let editing = false;
let query = '';
let cat: Category | 'All' = 'All';

/** Open a resource by its id next time the Resources tab draws (Search uses this). */
export function openResource(id: string): void {
  openId = id; openHubKey = null; editing = false;
}

/** Open a resource by its Hub key (e.g. 'rules') next time the Resources tab draws. */
export function openResourceByHubKey(key: string): void {
  openHubKey = key; openId = null; editing = false;
}

// The Hub block text in Markdown: links "Label | url | note" -> list of links; flow -> 1. 2. 3.
function hubMarkdown(b: HubBlock): string {
  const lines = b.body.split('\n').map((l) => l.trim()).filter(Boolean);
  if (b.key === 'links') return lines.map((l) => {
    const [label, url, note] = l.split('|').map((x) => x.trim());
    const item = url && /^https:\/\//i.test(url) ? `[${label.replace(/[[\]]/g, '')}](${url})` : label;
    return `- ${item}${note ? ': ' + note : ''}`;
  }).join('\n');
  if (b.key === 'flow') return lines.map((l, i) => `${i + 1}. ${l}`).join('\n');
  return lines.map((l) => `- ${l}`).join('\n');
}

export async function resourcesScreen(ctx: Ctx): Promise<HTMLElement> {
  const { me, refresh } = ctx;
  const lead = me.role !== 'crew';
  const [rows, blocks] = await Promise.all([resources(), hubBlocks()]);
  if (rows === null) return h('div', {}, h('h2', {}, 'Resources'), h('p', { class: 'empty' }, 'Resources didn\'t load. Pull down to try again.'));

  const block = (r: Resource) => (r.hub_key ? blocks.find((b) => b.key === r.hub_key) : undefined);
  const bodyOf = (r: Resource) => { const b = block(r); return b ? hubMarkdown(b) : r.body; };

  if (openHubKey) { openId = rows.find((r) => r.hub_key === openHubKey)?.id ?? null; openHubKey = null; }
  const open = openId === 'new' ? null : rows.find((r) => r.id === openId);
  if (openId === 'new' && lead) return editor(null);
  if (open) {
    // Ground rules opened: tick it on this person's checklist (no-op if already ticked).
    if (open.hub_key === 'rules' && me.role !== 'owner') void tickMine('rules_read');
    return editing && lead ? editor(open) : page(open);
  }
  openId = null;

  // ------------------------------------------------------------ list
  const list = h('div', { class: 'list' });
  const search = h('input', { type: 'search', placeholder: 'Search resources', 'aria-label': 'Search resources', value: query }) as HTMLInputElement;
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Category' });
  const drawChips = () => chips.replaceChildren(...(['All', ...CATEGORIES] as const).map((c) => h('button', {
    type: 'button', class: 'chip' + (cat === c ? ' on' : ''), 'aria-pressed': cat === c ? 'true' : 'false',
    onclick: (() => { cat = c; drawChips(); drawList(); }) as EventListener,
  }, c)));
  const drawList = () => {
    const q = query.trim().toLowerCase();
    const shown = rows.filter((r) => (cat === 'All' || r.category === cat)
      && (!q || (r.title + ' ' + plain(bodyOf(r)) + ' ' + r.category).toLowerCase().includes(q)));
    list.replaceChildren(...(shown.length ? shown.map((r) => h('button', {
      type: 'button', class: 'row res-row', onclick: (() => { openId = r.id; editing = false; refresh(); }) as EventListener,
    }, h('div', { class: 'grow' },
      r.pinned ? h('span', { class: 'pin' }, 'Pinned') : null, h('b', {}, r.title),
      h('div', { class: 'meta' }, r.category)), h('span', { class: 'chev-t', 'aria-hidden': 'true' }, '›')))
      : [h('p', { class: 'empty' }, rows.length ? 'Nothing matches.' : 'No resources yet.')]));
  };
  search.addEventListener('input', () => { query = search.value; drawList(); });
  drawChips(); drawList();

  return h('div', {},
    h('h2', {}, 'Resources'),
    h('div', { class: 'stack' }, search, chips),
    h('div', { class: 'section mt10' }, list),
    lead ? h('button', { type: 'button', class: 'btn mt10', onclick: (() => { openId = 'new'; editing = true; refresh(); }) as EventListener }, 'Add a resource') : null);

  // ------------------------------------------------------------ one resource
  function page(r: Resource): HTMLElement {
    const body = bodyOf(r);
    return h('div', { class: 'res-page' },
      h('div', { class: 'row-line' },
        h('button', { type: 'button', class: 'btn small', onclick: (() => { openId = null; refresh(); }) as EventListener }, 'Back'),
        lead ? h('button', { type: 'button', class: 'btn small', onclick: (() => { editing = true; refresh(); }) as EventListener }, 'Edit') : null),
      h('h2', { class: 'res-title' }, r.title),
      h('p', { class: 'meta muted' }, `${r.category} · Updated ${shortDate(r.updated_at)}`),
      body.trim() ? renderMarkdown(body) : h('p', { class: 'empty' }, 'Nothing written yet.'),
      r.url ? h('a', { class: 'btn mt10', href: r.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open link') : null);
  }

  // ------------------------------------------------------------ add / edit (owner + partner)
  function editor(r: Resource | null): HTMLElement {
    const hb = r ? block(r) : undefined;
    const title = h('input', { 'aria-label': 'Title', placeholder: 'Title', value: r?.title ?? '' }) as HTMLInputElement;
    const category = h('select', { 'aria-label': 'Category' },
      ...CATEGORIES.map((c) => h('option', { value: c, selected: (r?.category ?? (cat === 'All' ? 'How we shoot' : cat)) === c }, c))) as HTMLSelectElement;
    const url = h('input', { type: 'url', 'aria-label': 'Link', placeholder: 'Link (optional), https://...', value: r?.url ?? '' }) as HTMLInputElement;
    const pinned = h('input', { type: 'checkbox', checked: !!r?.pinned }) as HTMLInputElement;
    const sort = h('input', { type: 'number', class: 'num', 'aria-label': 'Order', value: String(r?.sort ?? 100) }) as HTMLInputElement;
    const body = h('textarea', { class: 'tall', 'aria-label': 'Text' }) as HTMLTextAreaElement;
    body.value = hb ? hb.body : r?.body ?? '';
    const msg = h('p', { class: 'msg', role: 'status' });

    const save = async () => {
      let err = await saveResource({ id: r?.id, title: title.value, category: category.value as Category, url: hb ? null : url.value, pinned: pinned.checked, sort: Number(sort.value) || 100, body: hb ? '' : body.value }, me.id);
      if (!err && hb) err = await saveHubBlock(hb.key, body.value.trim(), me.id);
      if (err) { msg.textContent = err; msg.classList.add('err'); return; }
      editing = false;
      if (!r) openId = null;
      refresh('Saved.');
    };
    const remove = async () => {
      if (!r || !confirm(`Delete "${r.title}"?`)) return;
      const err = await deleteResource(r.id);
      if (err) { msg.textContent = err; msg.classList.add('err'); return; }
      openId = null; editing = false; refresh('Deleted.');
    };

    return h('div', { class: 'res-page' },
      h('div', { class: 'row-line' },
        h('button', { type: 'button', class: 'btn small', onclick: (() => { editing = false; if (!r) openId = null; refresh(); }) as EventListener }, 'Cancel')),
      h('h2', { class: 'res-title' }, r ? 'Edit resource' : 'New resource'),
      h('div', { class: 'stack' },
        h('label', {}, 'Title'), title,
        h('label', {}, 'Category'), category,
        hb ? null : h('label', {}, 'Link'), hb ? null : url,
        h('label', {}, 'Text'),
        h('p', { class: 'meta muted' }, hb
          ? (hb.key === 'links' ? 'This is the Hub\'s Links block. One link per line: Label | https://... | short note' : 'This is the Hub\'s block. One item per line.')
          : 'Use # for a heading, - for a list, 1. for steps, **bold**, [text](https://...) for a link.'),
        body,
        h('label', { class: 'cbx' }, pinned, 'Pin to the top'),
        h('div', { class: 'cbx' }, h('span', {}, 'Order'), sort),
        h('button', { type: 'button', class: 'btn primary', onclick: save as EventListener }, 'Save'),
        r && !hb ? h('button', { type: 'button', class: 'btn', onclick: remove as EventListener }, 'Delete') : null,
        msg));
  }
}
