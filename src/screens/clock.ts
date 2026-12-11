// Clock in / out (0022). The start time is stored in the database (time_clock), so the timer
// keeps running when the app is closed. Clock out adds a pending hours entry rounded to the
// nearest 15 minutes; Zuhayr approves it like any other entry.
import { h } from '../lib/dom';
import type { Ticket } from '../lib/data';
import { clockCancel, clockIn, clockOut, roundedHours, type Clock } from '../lib/pay';
import '../styles/pay.css';

type Refresh = (msg?: string) => void;

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

// "1:02:33", updated every second until the element leaves the page.
function timer(startedAt: string): HTMLElement {
  const el = h('span', { class: 'clock-time', role: 'timer', 'aria-live': 'off' });
  const start = new Date(startedAt).getTime();
  const draw = () => {
    const s = Math.max(0, Math.floor((Date.now() - start) / 1000));
    el.textContent = `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  draw();
  // The screen is on the page within a second of being drawn; after that, gone = stop.
  const id = window.setInterval(() => { if (!el.isConnected) window.clearInterval(id); else draw(); }, 1000);
  return el;
}

const loggedMsg = (hrs: number) => (hrs > 0 ? `Clocked out. ${hrs}h logged for approval.` : 'Clocked out. Under 8 minutes, nothing logged.');

async function doOut(btn: HTMLButtonElement, note: string, refresh: Refresh): Promise<void> {
  btn.disabled = true;
  const [err, hrs] = await clockOut(note);
  refresh(err ?? loggedMsg(hrs));
}

/** The big clock card at the top of Hours. clock undefined = couldn't load. */
export function clockCard(clock: Clock | null | undefined, mine: Ticket[], todayStr: string, refresh: Refresh): HTMLElement {
  if (clock === undefined) {
    return h('section', { class: 'clock section' }, h('p', { class: 'empty' }, "Couldn't load your clock. Pull down to try again."));
  }
  if (clock) {
    const job = mine.find((t) => t.id === clock.ticket_id);
    const note = h('input', { type: 'text', maxlength: '200', placeholder: 'What you did (optional)', 'aria-label': 'Note', value: clock.note ?? '' }) as HTMLInputElement;
    const out = h('button', { type: 'button', class: 'btn primary big' }, 'Clock out') as HTMLButtonElement;
    out.onclick = () => void doOut(out, note.value.trim(), refresh);
    const est = h('span', { class: 'meta muted' }, `About ${roundedHours(Date.now() - new Date(clock.started_at).getTime())}h so far`);
    return h('section', { class: 'clock on section', id: 'sec-clock' },
      h('div', { class: 'clock-head' }, h('span', { class: 'clock-dot', 'aria-hidden': 'true' }), h('span', {}, 'Clocked in')),
      timer(clock.started_at),
      h('div', { class: 'meta muted' }, `Since ${time(clock.started_at)}` + (job ? ` · ${job.title}` : '')),
      est,
      h('div', { class: 'stack mt10' }, note, out,
        h('button', { type: 'button', class: 'btn small ghost', onclick: (async () => {
          if (!confirm('Discard this clock? No hours will be logged.')) return;
          refresh((await clockCancel()) ?? 'Clock discarded.');
        }) as EventListener }, 'Discard')),
      h('p', { class: 'meta muted mt8' }, 'Logged to the nearest 15 minutes as pending. Zuhayr approves it.'));
  }
  // Not clocked in: pick a job you hold (today's first) or none.
  const held = mine.filter((t) => t.status !== 'done').sort((a, b) => Number(b.day === todayStr) - Number(a.day === todayStr));
  const job = h('select', { 'aria-label': 'Job' }, h('option', { value: '' }, 'No job'),
    ...held.map((t) => { const o = h('option', { value: t.id }, t.title + (t.day === todayStr ? ' (today)' : '')) as HTMLOptionElement; o.selected = t.day === todayStr && t.part === 'shoot'; return o; })) as HTMLSelectElement;
  const go = h('button', { type: 'button', class: 'btn primary big' }, 'Clock in') as HTMLButtonElement;
  go.onclick = async () => { go.disabled = true; refresh((await clockIn(job.value || null)) ?? 'Clocked in.'); };
  return h('section', { class: 'clock section', id: 'sec-clock' }, held.length ? job : null, go);
}

/** On a shoot card you hold, on its day: Clock in, or the running timer with Clock out. */
export function clockLine(t: Ticket, clock: Clock | null | undefined, refresh: Refresh): HTMLElement | null {
  if (clock === undefined) return null;
  if (clock && clock.ticket_id === t.id) {
    const out = h('button', { type: 'button', class: 'btn primary' }, 'Clock out') as HTMLButtonElement;
    out.onclick = () => void doOut(out, '', refresh);
    return h('div', { class: 'clock-line mt10' }, h('span', { class: 'clock-dot', 'aria-hidden': 'true' }), timer(clock.started_at), out);
  }
  if (clock) return h('p', { class: 'meta muted mt10' }, 'Your clock is running on another job. See Hours.');
  const go = h('button', { type: 'button', class: 'btn primary big mt10' }, 'Clock in') as HTMLButtonElement;
  go.onclick = async () => { go.disabled = true; refresh((await clockIn(t.id)) ?? 'Clocked in.'); };
  return go;
}
