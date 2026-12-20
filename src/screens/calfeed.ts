// Settings → Calendar feed (F57, 0068): Zuhayr's private read-only calendar link, as a backup to the
// Google Calendar sync. Subscribe once on the phone; New link makes the old one stop working.
import { h } from '../lib/dom';
import { feedToken, feedUrls, rotateFeed } from '../lib/calfeed';
import { ask } from '../lib/ask';
import { toast } from '../lib/undo';
import '../styles/calfeed.css';

export function calendarFeedSection(): HTMLElement {
  const body = h('div', { class: 'cf-body' }, h('div', { class: 'skel-row' }));
  const sec = h('div', { class: 'section', id: 'sec-calfeed' }, h('h3', {}, 'Calendar feed'),
    h('p', { class: 'muted' }, 'Your confirmed shoots and meetings for the next 60 days, read only, no prices. Your Google Calendar also gets them every hour. This link is a backup: subscribe to it in Apple or Google Calendar. Anyone with the link can see your schedule.'),
    body);

  const draw = (token: string | null, error: string | null) => {
    if (!token) {
      body.replaceChildren(h('p', { class: 'empty' }, error ?? 'No link yet.'),
        h('button', { type: 'button', class: 'btn small', onclick: (() => void load()) as EventListener }, 'Try again'));
      return;
    }
    const { https, webcal } = feedUrls(token);
    const field = h('input', { type: 'text', readonly: true, value: https, class: 'cf-url', 'aria-label': 'Calendar feed link' }) as HTMLInputElement;
    const copy = h('button', { type: 'button', class: 'btn small primary', onclick: (async () => {
      try { await navigator.clipboard.writeText(https); toast('Link copied.'); } catch { field.select(); toast('Select the link and copy it.'); }
    }) as EventListener }, 'Copy link');
    const sub = h('a', { class: 'btn small', href: webcal }, 'Subscribe on this phone');
    const rot = h('button', { type: 'button', class: 'btn small ghost', onclick: (async () => {
      if (!(await ask('Make a new link?', 'New link', 'The old link stops working right away. Calendars subscribed to it stop updating.'))) return;
      const r = await rotateFeed();
      if (r.token) toast('New link made. Subscribe again with it.');
      draw(r.token, r.error);
    }) as EventListener }, 'New link');
    body.replaceChildren(field, h('div', { class: 'actions mt8' }, copy, sub, rot));
  };
  const load = async () => {
    body.replaceChildren(h('div', { class: 'skel-row' }));
    const r = await feedToken();
    draw(r.token, r.error);
  };
  void load();
  return sec;
}
