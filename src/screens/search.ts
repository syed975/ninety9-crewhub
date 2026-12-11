// Global search. The magnifier in the top bar (or Cmd/Ctrl+K on a laptop) opens a full-screen
// sheet on a phone and a centered box on a laptop. Results come from search_all() (0027),
// grouped, and each one opens its screen: a shoot page, a team page, or ?tab=&section=.
// Laptop keys: Up/Down move, Enter opens, Esc closes (the <dialog> handles Esc).
import { h } from '../lib/dom';
import { icon } from '../lib/icons';
import { clearSearches, GROUPS, rememberSearch, recentSearches, searchAll, type Hit } from '../lib/search';
import { openShoot } from '../lib/shootlink';
import type { Ctx } from '../modules/types';
import '../styles/search.css';

// The shell's current opener, for the keyboard shortcut. One listener for the whole app.
let opener: (() => void) | null = null;
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k' && opener) {
    e.preventDefault();
    if (!document.querySelector('dialog.search[open]')) opener();
  }
});

/** The top bar button. Also makes Cmd/Ctrl+K open search for this signed-in person. */
export function searchButton(ctx: Ctx): HTMLElement {
  opener = () => openSearch(ctx);
  return h('button', {
    type: 'button', class: 'search-btn', 'aria-label': 'Search', 'aria-keyshortcuts': 'Control+K Meta+K',
    onclick: (() => openSearch(ctx)) as EventListener,
  }, icon('search'));
}

function openSearch(ctx: Ctx): void {
  const me = ctx.me;
  const input = h('input', {
    type: 'search', class: 'search-input', placeholder: 'Search shoots, people, jobs',
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search',
    role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'search-list', 'aria-autocomplete': 'list',
    'aria-label': 'Search',
  }) as HTMLInputElement;
  const list = h('div', { class: 'search-list', id: 'search-list', role: 'listbox', 'aria-label': 'Results' });
  const status = h('p', { class: 'search-sr', role: 'status', 'aria-live': 'polite' });
  const dlg = h('dialog', { class: 'search', 'aria-label': 'Search' },
    h('div', { class: 'search-head' },
      h('div', { class: 'search-field' }, icon('search'), input),
      h('button', { type: 'button', class: 'search-close', onclick: (() => dlg.close()) as EventListener }, 'Close')),
    list, status) as HTMLDialogElement;
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  // Options on screen right now, in order, for the arrow keys.
  let options: { el: HTMLElement; open: () => void }[] = [];
  let active = -1;
  const setActive = (i: number) => {
    options[active]?.el.setAttribute('aria-selected', 'false');
    active = options.length ? (i + options.length) % options.length : -1;
    const o = options[active];
    if (!o) { input.removeAttribute('aria-activedescendant'); return; }
    o.el.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', o.el.id);
    o.el.scrollIntoView({ block: 'nearest' });
  };
  const option = (id: string, children: (Node | string | null)[], open: () => void): HTMLElement => {
    const el = h('div', { class: 'search-item', id, role: 'option', 'aria-selected': 'false' }, ...children);
    el.addEventListener('click', open);
    el.addEventListener('mousemove', () => { const i = options.findIndex((o) => o.el === el); if (i !== active) setActive(i); });
    options.push({ el, open });
    return el;
  };

  // Go to a result. Shoots open their page, people their team page, the rest a tab/section.
  const go = (hit: Hit) => {
    rememberSearch(me.id, input.value);
    dlg.close();
    if (hit.shoot_id) openShoot(ctx, hit.shoot_id);
    else if (hit.person_id) ctx.openPerson(hit.person_id);
    else ctx.go(hit.tab, hit.section ?? undefined);
  };

  // ---------------------------------------------------------------- drawing
  const drawRecent = () => {
    options = []; active = -1;
    const recent = recentSearches(me.id);
    if (!recent.length) {
      list.replaceChildren(h('p', { class: 'search-note' }, 'Type at least 2 letters.'));
      return;
    }
    list.replaceChildren(h('div', { class: 'search-group' },
      h('div', { class: 'search-group-head' }, h('h2', {}, 'Recent'),
        h('button', { type: 'button', class: 'search-clear', onclick: (() => { clearSearches(me.id); drawRecent(); input.focus(); }) as EventListener }, 'Clear')),
      ...recent.map((q, i) => option(`search-r${i}`, [h('span', { class: 'search-ico' }, icon('search')), h('span', { class: 'search-text' }, h('b', {}, q))],
        () => { input.value = q; void run(); input.focus(); }))));
  };

  const drawLoading = () => {
    options = []; active = -1;
    list.replaceChildren(h('div', { class: 'skel', 'aria-busy': 'true', 'aria-label': 'Searching' },
      ...[1, 2, 3].map(() => h('div', { class: 'skel-row' }))));
  };

  const drawError = () => {
    options = []; active = -1;
    list.replaceChildren(h('div', { class: 'search-note' },
      h('p', {}, navigator.onLine ? 'Search didn\'t load.' : 'Search needs a signal.'),
      h('button', { type: 'button', class: 'btn small', onclick: (() => { void run(); }) as EventListener }, 'Try again')));
    status.textContent = 'Search didn\'t load';
  };

  const drawHits = (q: string, hits: Hit[]) => {
    options = []; active = -1;
    if (!hits.length) {
      list.replaceChildren(h('p', { class: 'search-note' }, `Nothing found for "${q}".`));
      status.textContent = 'No results';
      return;
    }
    const groups = GROUPS.map((g) => ({ ...g, hits: hits.filter((x) => x.grp === g.grp) })).filter((g) => g.hits.length);
    list.replaceChildren(...groups.map((g) => h('div', { class: 'search-group', role: 'group', 'aria-label': g.label },
      h('h2', {}, g.label),
      ...g.hits.map((hit, i) => option(`search-${g.grp}-${i}`, [
        h('span', { class: 'search-ico' }, icon(g.icon)),
        h('span', { class: 'search-text' }, h('b', {}, hit.title), hit.sub ? h('span', { class: 'search-sub' }, hit.sub) : null),
        icon('chevron', 'ico search-go'),
      ], () => go(hit))))));
    setActive(0);
    status.textContent = `${hits.length} result${hits.length === 1 ? '' : 's'}`;
  };

  // ---------------------------------------------------------------- searching
  let seq = 0;
  let timer: number | undefined;
  async function run(): Promise<void> {
    clearTimeout(timer);
    const q = input.value.trim();
    const n = ++seq;
    if (q.length < 2) { drawRecent(); return; }
    drawLoading();
    const { hits, error } = await searchAll(q);
    if (n !== seq) return; // a newer search started
    if (error) drawError(); else drawHits(q, hits);
  }
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => { void run(); }, 220);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(active - 1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (options[active]) options[active].open();
      else void run();
    }
  });

  drawRecent();
  document.body.append(dlg);
  dlg.showModal();
  input.focus();
}
