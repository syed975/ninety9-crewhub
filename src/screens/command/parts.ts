// Small building blocks shared by the Command sections: foldable sections and parts, empty /
// waiting / skeleton states, plain SVG bars and the 270° ring. Colors only from Slate tokens,
// plus crew colors from the data set as a CSS variable through the CSSOM (CSP-safe).
import { h } from '../../lib/dom';
import type { Ctx } from '../../modules/types';

export type Kid = Node | string | null | undefined;

// ---------------------------------------------------------------- formatters and folds

export const usd = (n: number) => '$' + Math.round(n || 0).toLocaleString('en-US');
/** $1.2K above a thousand, else $940. */
export const k$ = (n: number) => (n >= 1000 ? '$' + (n / 1000).toFixed(1).replace(/\.0$/, '') + 'K' : usd(n));
/** A color from the data, or null when it isn't a plain hex or name (it goes into a CSS variable). */
export const safeColor = (c: string | null | undefined) => (c && /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i.test(c.trim()) ? c.trim() : null);

/** Folded sections and parts, remembered on this phone. Defaults match the old page: crew
 *  calendars, pipeline and Money & team start folded. */
const SKEY = 'slate-cc-shut';
const DEF_SHUT = new Set(['lanes', 'pipeline', 'money']);
function shutMap(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(SKEY) || '{}') as Record<string, boolean>; } catch { return {}; }
}
export function isShut(id: string): boolean {
  const m = shutMap();
  return id in m ? !!m[id] : DEF_SHUT.has(id);
}
function setShut(id: string, shut: boolean): void {
  const m = shutMap();
  m[id] = shut;
  try { localStorage.setItem(SKEY, JSON.stringify(m)); } catch { /* private mode */ }
}

/** The shared state the sections draw from. */
export interface Env {
  ctx: Ctx;
  /** Redraw every section from the current data (after a filter tap, an undo...). */
  redraw: () => void;
  /** Ask the server again, then redraw. */
  reload: () => Promise<void>;
  today: string;
  /** False while there's no copy yet (first open, nothing saved): sections show skeletons. */
  ready: boolean;
}

/** One Command section: a header that folds it (remembered on this phone) and its body. */
export function section(id: string, title: string, count: string | null, ...body: Kid[]): HTMLElement {
  const sec = h('section', { class: 'cc-sec' + (isShut(id) ? ' shut' : ''), id: 'cc-' + id, 'data-sec': id });
  const btn = h('button', { type: 'button', class: 'cc-head', 'aria-expanded': String(!isShut(id)), 'aria-controls': 'cc-b-' + id },
    h('h2', {}, title), count ? h('span', { class: 'cc-n' }, count) : null, h('span', { class: 'cc-fold' }, isShut(id) ? 'Show' : 'Hide'));
  btn.addEventListener('click', () => toggle(sec, btn, id));
  sec.append(btn, h('div', { class: 'cc-body', id: 'cc-b-' + id }, ...body));
  return sec;
}

/** A part inside a section (Deals, Leads, Pipeline...), foldable on its own. */
export function part(id: string, title: string, ...body: Kid[]): HTMLElement {
  const p = h('div', { class: 'cc-part' + (isShut(id) ? ' shut' : ''), id: 'cc-' + id, 'data-part': id });
  const btn = h('button', { type: 'button', class: 'cc-phead', 'aria-expanded': String(!isShut(id)) },
    h('h3', {}, title), h('span', { class: 'cc-fold' }, isShut(id) ? 'Show' : 'Hide'));
  btn.addEventListener('click', () => toggle(p, btn, id));
  p.append(btn, h('div', { class: 'cc-pbody' }, ...body));
  return p;
}

function toggle(el: HTMLElement, btn: HTMLElement, id: string): void {
  const shut = !el.classList.contains('shut');
  el.classList.toggle('shut', shut);
  btn.setAttribute('aria-expanded', String(!shut));
  const f = btn.querySelector('.cc-fold');
  if (f) f.textContent = shut ? 'Show' : 'Hide';
  setShut(id, shut);
}

/** Open a folded section or part (a chip tap lands on it). */
export function open(el: HTMLElement): void {
  if (!el.classList.contains('shut')) return;
  (el.querySelector(':scope > .cc-head, :scope > .cc-phead') as HTMLElement | null)?.click();
}

/** A card inside a section. */
export const card = (title: string | null, ...kids: Kid[]) => h('div', { class: 'cc-card' }, title ? h('p', { class: 'cc-l' }, title) : null, ...kids);

/** The key isn't in the payload yet (sync hasn't filled it, or F15 isn't deployed). */
export const waiting = () => h('p', { class: 'empty cc-wait' }, 'Waiting for sync');
/** Nothing to show. */
export const none = (text: string) => h('p', { class: 'empty' }, text);
/** Skeleton while the first copy loads (stripe shimmer, no spinner). */
export const skel = (n = 3) => h('div', { class: 'cc-skel', 'aria-busy': 'true' }, ...Array.from({ length: n }, () => h('div', { class: 'skel-row' })));

/** Draw a list with its three states: no data yet, empty, rows. */
export function list<T>(env: Env, rows: T[] | undefined, emptyText: string, draw: (rows: T[]) => Kid): Kid {
  if (!env.ready) return skel();
  if (!rows) return waiting();
  if (!rows.length) return none(emptyText);
  return draw(rows);
}

/** Set a crew color on an element as --c (CSSOM, so the CSP allows it). */
export function tint<E extends HTMLElement>(el: E, color: string | null | undefined): E {
  const c = safeColor(color);
  if (c) el.style.setProperty('--c', c);
  return el;
}

/** A row of toggle chips (filters). pressed = the active value. */
export function chips(items: { v: string; label: string; n?: number | string; color?: string | null }[], pressed: string, pick: (v: string) => void, label: string): HTMLElement {
  return h('div', { class: 'cc-chips', role: 'group', 'aria-label': label }, ...items.map((x) => tint(h('button', {
    type: 'button', class: 'hx-chip' + (x.color ? ' dotted' : ''), 'aria-pressed': String(x.v === pressed),
    onclick: (() => pick(x.v)) as EventListener,
  }, x.color ? h('i', { class: 'cc-dot', 'aria-hidden': 'true' }) : null, x.label, x.n !== undefined ? h('small', {}, String(x.n)) : null), x.color)));
}

// ---------------------------------------------------------------- SVG

const NS = 'http://www.w3.org/2000/svg';
export function svg(tag: string, attrs: Record<string, string | number>, ...kids: SVGElement[]): SVGElement {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
}

/** Horizontal bars: one row per item, up to two series (booked + quoted). Labels are HTML so
 *  they wrap and stay readable; the bar is a small SVG scaled to the widest value. */
export function bars<T>(rows: T[], label: (r: T) => string, series: { v: (r: T) => number; cls: string; name: string }[], fmt: (n: number) => string, aria: string): HTMLElement {
  const max = Math.max(1, ...rows.map((r) => Math.max(...series.map((s) => s.v(r) || 0))));
  return h('ul', { class: 'cc-bars', 'aria-label': aria }, ...rows.map((r) => h('li', {},
    h('span', { class: 'cc-bl' }, label(r)),
    h('span', { class: 'cc-bv' }, ...series.map((s) => {
      const v = s.v(r) || 0;
      const g = svg('svg', { viewBox: '0 0 100 10', preserveAspectRatio: 'none', class: 'cc-bar', 'aria-hidden': 'true' },
        svg('rect', { x: 0, y: 0, width: 100, height: 10, class: 'track' }),
        svg('rect', { x: 0, y: 0, width: Math.max(v ? 1.5 : 0, (v / max) * 100), height: 10, class: s.cls }));
      return h('span', { class: 'cc-bs' }, g as unknown as Node, h('small', {}, v ? `${fmt(v)}${series.length > 1 ? ' ' + s.name : ''}` : ''));
    })))));
}

/** The Slate 270° gauge ring (classes f0..f10 from slate.css), with a value and a line under it. */
export function gauge(value: string, title: string, frac: number, sub: Kid, aria: string): HTMLElement {
  const f = Math.max(0, Math.min(10, Math.round((Number.isFinite(frac) ? frac : 0) * 10)));
  return h('div', { class: 'stat gauge cc-gauge', role: 'img', 'aria-label': aria },
    h('span', { class: `ring f${f}`, 'aria-hidden': 'true' }), h('b', {}, value),
    h('span', {}, h('strong', { class: 'cc-gt' }, title), h('span', { class: 'cc-gs' }, sub)));
}

/** How full a "n of goal" ring is (retainers). */
export const goalFrac = (n: number, goal: number) => (goal > 0 ? Math.min(1, n / goal) : 0);

/** The payload as the sections see it: any key may be missing until the first answer. */
export type CC = Partial<import('../../lib/command-types').CommandCenter>;
