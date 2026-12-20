// Autopilot (owner, 0046): what Slate now runs on its own instead of an AI chat. One switch per
// job, the deal reminders the clock made, this morning's brief, the numbers from Notion Leads,
// the retainer list (Command's money mix uses it once it has a client) and recurring shoot
// rules. Nothing here messages a client.
import '../styles/autopilot.css';
import { h } from '../lib/dom';
import { ago } from '../lib/when';
import { toast } from '../lib/undo';
import { field } from './ui';
import {
  autopilotMore, autopilotPage, briefLines, clock12, deleteRetainer, deleteRule, JOBS, REMINDER_KIND, reminderDone, saveRetainer, saveRule, setJob, usd, WEEKDAYS,
  type ApJob, type ApMore, type ApNumbers, type ApReminder, type ApRetainer, type ApRule, type Autopilot,
} from '../lib/autopilot';
import { reminderActions, writesSection } from './autopilotf38';
import { stageTagsSection } from './stagetags';
import { crewRemindersSection } from './crewreminders';
import type { Ctx } from '../modules/types';

export async function autopilotScreen(ctx: Ctx): Promise<HTMLElement> {
  if (ctx.me.role !== 'owner') return h('p', { class: 'empty' }, 'Autopilot is for Zuhayr.');
  const root = h('div', { class: 'autopilot' }, h('h2', {}, 'Autopilot'),
    h('p', { class: 'meta muted' }, 'Jobs Slate runs on its own, every 5 minutes. None of them message a client.'));
  const [d, more] = await Promise.all([autopilotPage(), autopilotMore()]);
  if (!d) {
    root.append(h('p', { class: 'empty' }, "Autopilot didn't load."),
      h('button', { type: 'button', class: 'btn small', onclick: (() => ctx.refresh()) as EventListener }, 'Try again'));
    return root;
  }
  root.append(jobs(d, ctx), stageTagsSection(ctx), crewRemindersSection(ctx), reminders(d.reminders, ctx, more), writesSection(more), brief(d), numbers(d.numbers), retainers(d.retainers, ctx), rules(d.recurring, ctx));
  return root;
}

const section = (id: string, title: string, ...kids: (Node | null)[]) => h('section', { class: 'section ap-sec', id: 'sec-' + id }, h('h3', {}, title), ...kids);

async function run(btn: HTMLButtonElement, fn: () => Promise<string | null>, ok: string, ctx: Ctx): Promise<void> {
  btn.disabled = true;
  const err = await fn();
  if (err) { btn.disabled = false; toast(err); return; }
  ctx.refresh(ok);
}

// ---------------------------------------------------------------- jobs

function jobs(d: Autopilot, ctx: Ctx): HTMLElement {
  return section('jobs', 'Jobs', h('div', { class: 'list' }, ...d.jobs.map((j) => jobRow(j, d, ctx))));
}

function jobRow(j: ApJob, d: Autopilot, ctx: Ctx): HTMLElement {
  const info = JOBS[j.key];
  const sw = h('button', { type: 'button', class: 'ap-switch' + (j.enabled ? ' on' : ''), role: 'switch', 'aria-checked': String(j.enabled),
    'aria-label': `${info.name}: ${j.enabled ? 'on' : 'off'}` }, h('span', {})) as HTMLButtonElement;
  sw.onclick = () => void run(sw, () => setJob(j.key, !j.enabled), `${info.name} ${j.enabled ? 'off' : 'on'}.`, ctx);
  const failed = j.key === 'paid_to_notion' ? d.paid.filter((p) => p.notion_error && !p.notion_at) : [];
  return h('div', { class: 'job ap-job' },
    h('div', { class: 'row-line' }, h('b', {}, info.name), sw),
    h('p', { class: 'meta' }, info.what),
    h('p', { class: 'meta muted' }, j.last_run_at ? `Last run ${ago(j.last_run_at)}${j.last_result ? ' · ' + j.last_result : ''}` : 'Not run yet.'),
    ...failed.map((p) => h('p', { class: 'meta ap-err' }, `${p.deal ?? 'A deal'}: ${p.notion_error}${p.tries >= 3 ? ' (stopped after 3 tries; Deal Desk still gets it from the brain)' : ''}`)));
}

// ---------------------------------------------------------------- reminders

function reminders(list: ApReminder[], ctx: Ctx, more: ApMore | null): HTMLElement {
  if (!list.length) return section('reminders', 'Deal reminders',
    h('p', { class: 'empty' }, 'Nothing due. The deal clock checks every 5 minutes, 8 AM to 9 PM.'));
  return section('reminders', `Deal reminders (${list.length})`,
    h('p', { class: 'meta muted' }, 'For you only. The client message still goes through the sales chat.'),
    h('div', { class: 'list' }, ...list.map((r) => {
      const done = h('button', { type: 'button', class: 'btn small' }, 'Done') as HTMLButtonElement;
      done.onclick = () => void run(done, () => reminderDone(r.id), 'Done.', ctx);
      const row = h('div', { class: 'job ap-rem', id: 'rem-' + r.id, 'data-deal': r.deal },
        h('div', { class: 'row-line' }, h('span', { class: 'chip ' + (/late|stalled|ticket/.test(r.kind) ? 'dg' : 'in') }, REMINDER_KIND[r.kind] ?? r.kind),
          h('span', { class: 'meta muted' }, ago(r.created_at))),
        h('p', { class: 'ap-title' }, r.title));
      // F38: Nurture 14 days / Lost on stalled deals, Open shoot + Assign on open tickets.
      const extra = reminderActions(more?.refs.find((x) => x.id === r.id), more, ctx, row);
      row.append(...(extra ? [extra] : []), h('div', { class: 'actions mt8' }, done,
        r.url && /^https:\/\//.test(r.url) ? h('a', { class: 'btn small ghost', href: r.url, target: '_blank', rel: 'noopener' }, 'Open in Notion') : null));
      return row;
    })));
}

// ---------------------------------------------------------------- brief

function brief(d: Autopilot): HTMLElement {
  const b = d.brief;
  if (!b) return section('brief', "Today's brief", h('p', { class: 'empty' }, "The brief didn't load."));
  const lines = briefLines(b);
  return section('brief', "Today's brief",
    b.today.length
      ? h('ul', { class: 'ap-today' }, ...b.today.map((x) => h('li', {}, h('b', {}, x.time ?? 'Time TBD'), ' ', x.title, ' · ',
          x.crew ? x.crew : h('span', { class: 'ap-warn' }, 'needs crew'))))
      : h('p', { class: 'meta' }, 'No shoots today.'),
    lines.length ? h('ul', { class: 'ap-lines' }, ...lines.map((l) => h('li', {}, l))) : h('p', { class: 'meta muted' }, 'Nothing else needs you.'),
    h('p', { class: 'meta muted' }, 'Sent at 7:30 AM when Morning brief is on.'));
}

// ---------------------------------------------------------------- numbers

function numbers(n: ApNumbers | null): HTMLElement {
  if (!n) return section('numbers', 'Numbers', h('p', { class: 'empty' }, "Numbers didn't load."));
  const stat = (v: string, label: string) => h('div', { class: 'stat' }, h('b', {}, v), h('span', {}, label));
  const live = n.stages.filter((s) => s.deals > 0);
  return section('numbers', 'Numbers',
    h('div', { class: 'stats ap-stats' }, stat(usd(n.quoted_week), 'quoted this week'), stat(usd(n.booked_week), 'booked this week'), stat(usd(n.collected_week), 'collected this week')),
    n.since ? null : h('p', { class: 'meta muted' }, 'Quoted and booked count from when this went live (stage changes are logged from then on).'),
    h('h4', {}, 'Deals by stage'),
    live.length ? h('div', { class: 'ap-table' }, ...live.map((s) => h('div', { class: 'ap-tr' }, h('span', {}, s.stage), h('span', {}, String(s.deals)), h('span', {}, usd(s.value)))))
      : h('p', { class: 'empty' }, 'No live deals in Notion Leads.'),
    h('h4', {}, 'Close rate by source'),
    n.sources.length ? h('div', { class: 'ap-table' }, ...n.sources.slice(0, 10).map((s) => h('div', { class: 'ap-tr' },
      h('span', {}, s.source), h('span', {}, `${s.won} won · ${s.lost} lost`), h('span', {}, s.rate == null ? '' : `${s.rate}%`))))
      : h('p', { class: 'empty' }, 'No won or lost deals yet.'));
}

// ---------------------------------------------------------------- retainers

function retainers(list: ApRetainer[], ctx: Ctx): HTMLElement {
  const total = list.filter((r) => r.active).reduce((a, r) => a + Number(r.monthly), 0);
  return section('retainers', 'Retainers',
    h('p', { class: 'meta muted' }, list.length ? `${usd(total)}/mo active. Command's revenue mix uses this list.`
      : "Command's revenue mix uses the brain's list until you add a client here."),
    list.length ? h('div', { class: 'list' }, ...list.map((r) => h('details', { class: 'job fold ap-ret' },
      h('summary', {}, h('div', { class: 'ap-sum' }, h('b', {}, r.client), h('span', { class: 'meta' }, `${usd(r.monthly)}/mo${r.monthly_next != null && r.monthly_next !== r.monthly ? ` → ${usd(r.monthly_next)}` : ''}${r.active ? '' : ' · paused'}`))),
      retainerForm(r, ctx)))) : h('p', { class: 'empty' }, 'No retainers yet.'),
    h('details', { class: 'fold mt8' }, h('summary', {}, 'Add a retainer'), retainerForm(null, ctx)));
}

function retainerForm(r: ApRetainer | null, ctx: Ctx): HTMLElement {
  const inp = (attrs: Record<string, string>, v: string | number | null | undefined) => { const i = h('input', attrs) as HTMLInputElement; i.value = v == null ? '' : String(v); return i; };
  const client = field('Client', inp({ maxlength: '120', autocomplete: 'off' }, r?.client));
  const monthly = field('Monthly now ($)', inp({ type: 'number', min: '0', step: '1', inputmode: 'numeric' }, r?.monthly));
  const next = field('Monthly next (optional)', inp({ type: 'number', min: '0', step: '1', inputmode: 'numeric' }, r?.monthly_next), 'From next month, if it changes.');
  const since = field('Since', inp({ type: 'date' }, r?.since));
  const note = field('Note', inp({ maxlength: '300' }, r?.note));
  const active = h('input', { type: 'checkbox' }) as HTMLInputElement;
  active.checked = r?.active ?? true;
  const save = h('button', { type: 'button', class: 'btn small' }, r ? 'Save' : 'Add') as HTMLButtonElement;
  save.onclick = () => void run(save, () => saveRetainer({
    id: r?.id ?? null, client: client.input.value, monthly: Number(monthly.input.value), monthly_next: next.input.value === '' ? null : Number(next.input.value),
    since: since.input.value || null, note: note.input.value || null, active: active.checked,
  }), r ? 'Saved.' : 'Added.', ctx);
  const del = r ? h('button', { type: 'button', class: 'btn small ghost' }, 'Delete') as HTMLButtonElement : null;
  if (del && r) del.onclick = () => { if (confirm(`Delete ${r.client} from the list?`)) void run(del, () => deleteRetainer(r.id), 'Deleted.', ctx); };
  return h('div', { class: 'stack mt8 ap-form' }, client.el, h('div', { class: 'ap-two' }, monthly.el, next.el), since.el, note.el,
    h('label', { class: 'ap-check' }, active, ' Active'), h('div', { class: 'actions' }, save, del));
}

// ---------------------------------------------------------------- recurring shoots

function rules(list: ApRule[], ctx: Ctx): HTMLElement {
  return section('recurring', 'Recurring shoots',
    h('p', { class: 'meta muted' }, 'Each rule makes Notion Shoots for the next 6 weeks, checked every 5 minutes. A date that already has a shoot with the same title is left alone. Crew empty = open tickets.'),
    list.length ? h('div', { class: 'list' }, ...list.map((r) => h('details', { class: 'job fold ap-rule' },
      h('summary', {}, h('div', { class: 'ap-sum' }, h('b', {}, r.title),
        h('span', { class: 'meta' }, [r.weekdays.map((n) => WEEKDAYS[n - 1]).join(', '), clock12(r.start_time), `${r.hours} hrs`, r.crew.join(' + ') || 'open', r.active ? null : 'paused'].filter(Boolean).join(' · ')),
        h('span', { class: 'meta muted' }, r.made ? `${r.made} made, through ${r.last_day}` : 'None made yet'))),
      ruleForm(r, ctx)))) : h('p', { class: 'empty' }, 'No recurring shoots yet.'),
    h('details', { class: 'fold mt8' }, h('summary', {}, 'Add a recurring shoot'), ruleForm(null, ctx)));
}

function ruleForm(r: ApRule | null, ctx: Ctx): HTMLElement {
  const inp = (attrs: Record<string, string>, v: string | number | null | undefined) => { const i = h('input', attrs) as HTMLInputElement; i.value = v == null ? '' : String(v); return i; };
  const title = field('Title in Notion', inp({ maxlength: '120', autocomplete: 'off', placeholder: 'Client · weekly reels' }, r?.title));
  const days = WEEKDAYS.map((label, i) => {
    const c = h('input', { type: 'checkbox', value: String(i + 1) }) as HTMLInputElement;
    c.checked = r ? r.weekdays.includes(i + 1) : false;
    return { c, el: h('label', { class: 'ap-day' }, c, h('span', {}, label)) };
  });
  const start = field('Start', inp({ type: 'time', step: '900' }, r?.start_time));
  const hours = field('Hours', inp({ type: 'number', min: '0.5', max: '16', step: '0.5', inputmode: 'decimal' }, r?.hours ?? 2));
  const kind = field('Type', inp({ maxlength: '60', placeholder: 'Video' }, r?.kind));
  const place = field('Place', inp({ maxlength: '300' }, r?.place));
  const crew = field('Crew (Notion names)', inp({ maxlength: '200', placeholder: 'Empty = open tickets' }, r?.crew.join(', ')));
  const from = field('From', inp({ type: 'date' }, r?.from_day));
  const until = field('Until (optional)', inp({ type: 'date' }, r?.until_day));
  const active = h('input', { type: 'checkbox' }) as HTMLInputElement;
  active.checked = r?.active ?? true;
  const save = h('button', { type: 'button', class: 'btn small' }, r ? 'Save' : 'Add') as HTMLButtonElement;
  save.onclick = () => void run(save, () => saveRule({
    id: r?.id ?? null, title: title.input.value, weekdays: days.filter((x) => x.c.checked).map((x) => Number(x.c.value)),
    start_time: start.input.value || null, hours: Number(hours.input.value), kind: kind.input.value || null, place: place.input.value || null,
    crew: crew.input.value.split(',').map((s) => s.trim()).filter(Boolean), from_day: from.input.value || null, until_day: until.input.value || null, active: active.checked,
  }), r ? 'Saved. New dates show up in Notion within 5 minutes.' : 'Added. Shoots show up in Notion within 5 minutes.', ctx);
  const del = r ? h('button', { type: 'button', class: 'btn small ghost' }, 'Delete rule') as HTMLButtonElement : null;
  if (del && r) del.onclick = () => { if (confirm(`Delete the rule "${r.title}"? Shoots already in Notion stay.`)) void run(del, () => deleteRule(r.id), 'Rule deleted.', ctx); };
  return h('div', { class: 'stack mt8 ap-form' }, title.el,
    h('fieldset', { class: 'ap-days' }, h('legend', {}, 'Days'), ...days.map((x) => x.el)),
    h('div', { class: 'ap-two' }, start.el, hours.el), h('div', { class: 'ap-two' }, kind.el, place.el), crew.el,
    h('div', { class: 'ap-two' }, from.el, until.el), h('label', { class: 'ap-check' }, active, ' On'), h('div', { class: 'actions' }, save, del));
}
