// F67 (0079): Autopilot → Crew reminders. The four switches (crew call time, raw upload nudge, edit
// due nudge, Sunday scorecard) and a preview of the crew pushes due in the next 36 hours: when,
// who, and the exact title and text they'll get. Sent ones stay (dimmed) for 6 hours. Loads on its
// own so the rest of Autopilot doesn't wait for it. Owner only (the server checks too).
import '../styles/crewreminders.css';
import { h } from '../lib/dom';
import { ago } from '../lib/when';
import { toast } from '../lib/undo';
import { setSwitch } from '../lib/stagetags';
import { CR_INFO, crewReminders, type CrPanel, type CrPush, type CrSwitch } from '../lib/crewreminders';
import type { Ctx } from '../modules/types';

const TZ = 'America/Chicago';
const dayKey = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TZ });

/** "Today 11 PM", "Tmrw 6:30 AM", "Sat 10 AM" (Central). */
export function whenLabel(iso: string, now = new Date()): [string, string] {
  const d = new Date(iso);
  const t = d.toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).replace(':00', '');
  const k = dayKey(d);
  const day = k === dayKey(now) ? 'Today' : k === dayKey(new Date(now.getTime() + 86400000)) ? 'Tmrw'
    : d.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' });
  return [day, t];
}

export function crewRemindersSection(ctx: Ctx): HTMLElement {
  const host = h('section', { class: 'section ap-sec', id: 'sec-crewreminders' }, h('h3', {}, 'Crew reminders'),
    h('div', { class: 'skel cr-skel' }), h('div', { class: 'skel cr-skel' }));
  const draw = (p: CrPanel | null) => {
    host.replaceChildren(h('h3', {}, 'Crew reminders'));
    if (!p) {
      host.append(h('p', { class: 'empty' }, "Crew reminders didn't load."),
        h('button', { type: 'button', class: 'btn small', onclick: (() => { void crewReminders().then(draw); }) as EventListener }, 'Try again'));
      return;
    }
    host.append(h('p', { class: 'meta muted' }, 'Push and Slack DM to the crew. Nothing between midnight and 6 AM.'),
      h('div', { class: 'list' }, ...p.switches.map((s) => switchRow(s, ctx))),
      h('h4', {}, 'Next 36 hours'),
      p.next.length ? h('ul', { class: 'cr-list', 'aria-label': 'Crew pushes coming up' }, ...p.next.map(pushRow))
        : h('p', { class: 'empty' }, 'No crew pushes due. They show here once someone holds a shoot ticket or an edit with a due date.'));
  };
  void crewReminders().then(draw);
  return host;
}

function switchRow(s: CrSwitch, ctx: Ctx): HTMLElement {
  const info = CR_INFO[s.key];
  const sw = h('button', { type: 'button', class: 'ap-switch' + (s.enabled ? ' on' : ''), role: 'switch', 'aria-checked': String(s.enabled),
    'aria-label': `${info.name}: ${s.enabled ? 'on' : 'off'}` }, h('span', {})) as HTMLButtonElement;
  sw.onclick = async () => {
    sw.disabled = true;
    const err = await setSwitch(s.key, !s.enabled);
    if (err) { sw.disabled = false; toast(err); return; }
    ctx.refresh(`${info.name} ${s.enabled ? 'off' : 'on'}.`);
  };
  return h('div', { class: 'job ap-job', id: 'cr-sw-' + s.key },
    h('div', { class: 'row-line' }, h('b', {}, info.name), sw),
    h('p', { class: 'meta' }, info.what),
    h('p', { class: 'meta muted' }, s.last_run_at ? `Checked ${ago(s.last_run_at)}${s.last_result ? ' · ' + s.last_result : ''}` : 'Not run yet.'));
}

function pushRow(p: CrPush): HTMLElement {
  const [day, t] = whenLabel(p.at);
  const state = p.off ? h('span', { class: 'chip' }, 'Off') : p.sent ? h('span', { class: 'chip ok' }, 'Sent') : null;
  return h('li', { class: 'cr-push' + (p.sent || p.off ? ' done' : '') },
    h('span', { class: 'cr-when' }, day, h('br', {}), t),
    h('span', { class: 'cr-main' },
      h('span', { class: 'cr-who' }, h('b', {}, p.who ?? 'Crew'), h('span', { class: 'chip in' }, CR_INFO[p.kind].tag), state),
      h('span', { class: 'cr-title' }, p.title),
      // The maps URL is long; the push has it, the preview just says so.
      h('span', { class: 'cr-body' }, p.body.replace(/https:\/\/www\.google\.com\/maps\/\S+/, 'Maps link'))));
}
