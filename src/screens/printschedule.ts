// /print/schedule?t=<token> (F59, 0070): Remote → Schedule PDF. A printable list of the next 14 days
// (shoots and Zuhayr's meetings: times, places, crew; no money). The token comes from the press and
// works for 24 hours without signing in, so it opens in Safari, where Print → Save as PDF makes the file.
import '../styles/printschedule.css';
import { h } from '../lib/dom';
import { schedulePrint, type PrintEvent } from '../lib/cockpit';

const CT = 'America/Chicago';
const dayName = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
const short = (d: string) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: CT, hour: 'numeric', minute: '2-digit' });
const stamp = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: CT, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** The event's Central day (all-day events carry a bare date). */
const dayOf = (e: PrintEvent) => (e.all_day ? e.start.slice(0, 10) : new Date(e.start).toLocaleDateString('en-CA', { timeZone: CT }));

function row(e: PrintEvent): HTMLElement {
  // Only the crew and call lines of the description; the app links are no use on paper.
  const info = (e.description ?? '').split('\n').filter((l) => l && !/^(Brief|Slate|Link): /.test(l));
  return h('li', { class: 'ps-ev ' + e.kind },
    h('div', { class: 'ps-time' }, e.all_day ? 'All day' : `${time(e.start)}–${time(e.end)}`),
    h('div', { class: 'ps-main' },
      h('b', {}, e.title),
      e.location ? h('span', {}, e.location) : null,
      ...info.map((l) => h('span', { class: 'ps-info' }, l))));
}

export async function printSchedule(): Promise<HTMLElement> {
  const tok = new URLSearchParams(window.location.search).get('t') ?? '';
  const host = h('main', { class: 'ps', 'aria-busy': 'true' }, h('div', { class: 'skel-row' }), h('div', { class: 'skel-row' }));
  const data = /^[0-9a-f]{48}$/.test(tok) ? await schedulePrint(tok) : null;
  host.setAttribute('aria-busy', 'false');
  if (data === 'error') {
    host.replaceChildren(h('h1', {}, 'Schedule'), h('p', { class: 'empty' }, "The schedule didn't load. Check your signal and reload."),
      h('button', { type: 'button', class: 'btn', onclick: (() => window.location.reload()) as EventListener }, 'Reload'));
    return host;
  }
  if (!data) {
    host.replaceChildren(h('h1', {}, 'Schedule'), h('p', { class: 'empty' }, 'This link expired or is not right. Press Schedule PDF on the Remote again.'));
    return host;
  }
  const days = new Map<string, PrintEvent[]>();
  for (const e of data.events) days.set(dayOf(e), [...(days.get(dayOf(e)) ?? []), e]);
  const print = h('button', { type: 'button', class: 'btn primary big ps-print', onclick: (() => window.print()) as EventListener }, 'Print or save as PDF');
  host.replaceChildren(
    h('header', { class: 'ps-head' },
      h('h1', {}, 'Ninety9 schedule'),
      h('p', {}, `${short(data.from)} – ${short(data.to)} · made ${stamp(data.made_at)} · link works until ${stamp(data.expires_at)}`),
      print),
    data.events.length
      ? h('div', {}, ...[...days.entries()].map(([d, list]) => h('section', { class: 'ps-day' }, h('h2', {}, dayName(d)), h('ul', {}, ...list.map(row)))))
      : h('p', { class: 'empty' }, 'Nothing on the schedule in the next 14 days.'));
  return host;
}
