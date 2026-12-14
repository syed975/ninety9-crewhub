// Autopilot (0046), the pure parts: when each timed job is due, the brief and digest text, the
// Notion properties for "Got it" and for a recurring shoot. No network, so it's unit tested
// (autopilot_text_test.ts).
import { centralIso, plusHours, propValue, type Schema } from './sales_desk.ts';
import { SHOOT_PROPS, TZ } from './mapping.ts';

/** Central date and minutes since midnight for an instant. */
export function central(now: Date): { day: string; min: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

/** Each timed job's window (Central). Brief 7:30–noon, digest 8:15–11 PM, recurring from 6 AM. */
export const WINDOWS = { brief: [7 * 60 + 30, 12 * 60], digest: [20 * 60 + 15, 23 * 60], recurring: [6 * 60, 23 * 60] } as const;
export const inWindow = (min: number, w: readonly [number, number]) => min >= w[0] && min < w[1];

// ---------------------------------------------------------------- brief

export type Brief = {
  day: string; today: { title: string; time: string | null; crew: string | null }[]; no_crew_week: number;
  unconfirmed: number; unconfirmed_names: string; open_tickets: number; deposits_due: number; deposits_due_value: number;
  money_late: number; edits_due: number; follow_ups: number; reminders: number; sync_problems: string[];
  /** Pipeline (0057): deals past their expected time, and the 3 worst. */
  stuck?: number; stuck_top?: { reason: string; client: string }[];
};

/** "Stuck in pipeline: 4 (Raw not uploaded: Acme; ...)". Client names only in Zuhayr's own copy. */
export function stuckLine(n: number | undefined, top: { reason: string; client: string }[] | undefined, names: boolean): string | null {
  if (!n) return null;
  const why = (top ?? []).slice(0, 3).map((x) => (names ? `${x.reason}: ${x.client}` : x.reason));
  return `Stuck in pipeline: ${n}${why.length ? ` (${why.join(names ? '; ' : ', ')})` : ''}`;
}

const usd = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const s = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/**
 * The brief as lines. money false = counts only (Slack DM), true = with $ (in-app, Zuhayr's own).
 * Lines that would say zero are left out, so a quiet day is short.
 */
export function briefLines(b: Brief, money: boolean): string[] {
  const out: string[] = [];
  if (b.today.length) {
    out.push(`Today: ${s(b.today.length, 'shoot')}`);
    for (const x of b.today) out.push(`- ${[x.time, x.title, x.crew ?? 'needs crew'].filter(Boolean).join(' · ')}`);
  } else out.push('No shoots today.');
  if (b.no_crew_week) out.push(`No crew yet: ${s(b.no_crew_week, 'shoot')} this week`);
  if (b.unconfirmed) out.push(`Call time not confirmed: ${b.unconfirmed}${b.unconfirmed_names ? ` (${b.unconfirmed_names})` : ''}`);
  if (b.open_tickets) out.push(`Open tickets with no one: ${b.open_tickets}`);
  if (b.deposits_due) out.push(`Deposits due: ${b.deposits_due}${money && b.deposits_due_value ? ` (${usd(b.deposits_due_value)})` : ''}`);
  if (b.money_late) out.push(`Payments late: ${b.money_late}`);
  if (b.edits_due) out.push(`Edits due in 2 days: ${b.edits_due}`);
  if (b.follow_ups) out.push(`Warm leads due a follow-up: ${b.follow_ups}`);
  if (b.reminders) out.push(`Deal reminders open: ${b.reminders}`);
  const stuck = stuckLine(b.stuck, b.stuck_top, money);
  if (stuck) out.push(stuck);
  if (b.sync_problems.length) out.push(`Sync problems: ${b.sync_problems.join(', ')}`);
  return out;
}

/** Push/Inbox title and body (body is cut to 300 in notify()). */
export function briefNote(b: Brief): { title: string; body: string } {
  const lines = briefLines(b, true);
  const title = b.today.length ? `Today: ${s(b.today.length, 'shoot')}` : 'Today: no shoots';
  return { title, body: lines.slice(1).join('\n') || 'Nothing needs you.' };
}

// ---------------------------------------------------------------- digest

export type Digest = {
  day: string; shoots_today: number; shoots_tomorrow: number; tomorrow_no_crew: number; open_tickets: number;
  edits_due: number; booked_today: number; lost_today: number; money_open: number; reminders: number; sync_problems: string[];
};

/** The #ops digest. Counts only: no client names, no amounts. */
export function digestText(d: Digest): string {
  return [
    `Slate evening digest (${d.day})`,
    `Shoots today: ${d.shoots_today} · tomorrow: ${d.shoots_tomorrow}${d.tomorrow_no_crew ? ` (${d.tomorrow_no_crew} need crew)` : ''}`,
    `Open tickets: ${d.open_tickets} · edits due in 2 days: ${d.edits_due}`,
    `Deals today: ${d.booked_today} booked, ${d.lost_today} lost · payments open: ${d.money_open} · reminders open: ${d.reminders}`,
    d.sync_problems.length ? `Sync problems: ${d.sync_problems.join(', ')}` : 'Sync: ok',
    'Details in Slate → Autopilot.',
  ].join('\n');
}

// ---------------------------------------------------------------- Got it → Notion

export type PaidMark = { lead_id: string; pay_status: string | null; amount: number | null; deal_stage: string | null; collected: number | null };

const EARLY = ['Warm', 'Quoted', 'Yes', 'Approved', 'Signed'];

/** What the Lead becomes once the money Zuhayr confirmed has landed. */
export function paidUpdate(m: PaidMark): { status: string; stage: string | null; collected: number } {
  const ps = m.pay_status ?? '';
  const status = ps.startsWith('Deposit') ? 'Deposit paid' : ps.startsWith('Monthly') ? 'Monthly paid' : 'Paid in full';
  const stage = ps.startsWith('Deposit') && EARLY.includes(m.deal_stage ?? '') ? 'Deposit' : null;
  return { status, stage, collected: Number(m.collected ?? 0) + Number(m.amount ?? 0) };
}

/** Notion Leads properties for that update. Properties the schema lacks are left out. */
export function paidProps(m: PaidMark, schema: Schema, today: string): Record<string, unknown> {
  const u = paidUpdate(m);
  const props: Record<string, unknown> = {};
  const set = (name: string, v: unknown) => { if (v) props[name] = v; };
  set('Pay status', propValue(schema['Pay status']?.type, u.status));
  if (u.stage) set('Deal stage', propValue(schema['Deal stage']?.type, u.stage));
  set('Collected', propValue(schema['Collected']?.type, u.collected));
  if (schema['Paid on']?.type === 'date') props['Paid on'] = { date: { start: today } };
  return props;
}

// ---------------------------------------------------------------- recurring shoots

export type PlanRow = { rule_id: string; day: string; title: string; start_time: string | null; hours: number; kind: string | null; place: string | null; crew: string[]; existing: boolean };

/** Notion Shoots properties for one recurring date. Crew empty → no Crew value → open tickets. */
export function recurringProps(r: PlanRow, schema: Schema): Record<string, unknown> {
  const P = SHOOT_PROPS;
  const props: Record<string, unknown> = {};
  const titleName = Object.entries(schema).find(([, p]) => p.type === 'title')?.[0] ?? P.title;
  props[titleName] = { title: [{ type: 'text', text: { content: r.title.slice(0, 200) } }] };
  if (r.start_time) {
    const start = centralIso(r.day, r.start_time);
    props[P.date] = { date: { start, end: plusHours(start, Number(r.hours)) } };
  } else props[P.date] = { date: { start: r.day } };
  const set = (name: string, v: string | number | string[]) => { const x = propValue(schema[name]?.type, v); if (x) props[name] = x; };
  set(P.stage, 'Scheduled');
  set(P.hours, Number(r.hours));
  if (r.place) set(P.location, r.place);
  if (r.kind) set(P.type, r.kind);
  if (r.crew.length) set(P.crew, r.crew);
  set(P.notes, 'Made by Slate from a recurring shoot rule.');
  return props;
}
