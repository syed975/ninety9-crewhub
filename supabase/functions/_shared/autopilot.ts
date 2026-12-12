// Autopilot (0046): the rule-based jobs that used to need an AI chat, run by the 5-minute
// notion-sync. Each job has Zuhayr's on/off switch in autopilot_jobs (Slate → Autopilot).
//
//   deal clock        SQL deal_clock(): reminders to Zuhayr only (Inbox + push). Never a client.
//   Got it → Notion   deal_paid_marks → the Lead's Pay status, Collected, Paid on (+ Deal stage
//                     Deposit for a deposit before Booked). The brain still gets paygot.json.
//   recurring shoots  rules → Notion Shoots pages for the next 6 weeks, once a day, never twice
//                     for the same rule + date (recurring_made).
//   7:30 AM brief     owner_brief data → Inbox + push; Slack DM to Zuhayr with counts only.
//   8:15 PM digest    ops_digest data → #ops, counts only.
//   F38 (0056)        pay status, stalled Nurture/Lost, intake matcher, open tickets: ai_jobs.ts.
//
// Notion and Slack writes happen on the live project only: staging shares the Notion token and
// the Slack workspace, so it would make real pages and posts. Staging still runs the in-app jobs.
import { admin } from './db.ts';
import { DS, getDataSource, createPage, updatePage } from './notion.ts';
import { notify } from './notify.ts';
import { CHANNELS, dm, post } from './slack.ts';
import { projectRef } from './mega_dispatch.ts';
import { intakeMatch, payStatus, stalledWrites, ticketEscalation } from './ai_jobs.ts';
import { stageFromTags } from './stage_tags.ts';
import type { Schema } from './sales_desk.ts';
import { briefLines, briefNote, central, digestText, inWindow, paidProps, paidUpdate, recurringProps, WINDOWS,
  type Brief, type Digest, type PaidMark, type PlanRow } from './autopilot_text.ts';

export const PROD_REF = 'oghbznqrrsslqutkgsaz';
const isLive = () => projectRef(Deno.env.get('SUPABASE_URL') ?? '') === PROD_REF;

async function jobsOn(): Promise<Record<string, boolean>> {
  const { data, error } = await admin().from('autopilot_jobs').select('key, enabled');
  if (error) throw error; // 0046 not applied yet: the step reports it and the sync goes on
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.enabled]));
}

const ran = (job: string, result: string) => admin().rpc('autopilot_ran', { job, result });

async function claim(key: string): Promise<boolean> {
  const { data, error } = await admin().rpc('autopilot_claim', { k: key });
  if (error) throw error;
  return data === true;
}
const unclaim = (key: string) => admin().rpc('autopilot_unclaim', { k: key });

async function owner(): Promise<{ id: string; slack_id: string | null } | null> {
  const { data } = await admin().from('people').select('id, slack_id').eq('role', 'owner').eq('active', true).order('created_at').limit(1).maybeSingle();
  return data ?? null;
}

/** Every job, in order. Returns one short line per job for the sync result. */
export async function runAutopilot(now = new Date()): Promise<string> {
  const on = await jobsOn();
  const out: string[] = [];
  const each = async (key: string, fn: () => Promise<string>) => {
    if (!on[key]) return;
    try { out.push(`${key}: ${await fn()}`); }
    catch (e) { const m = `error: ${(e as Error).message}`; out.push(`${key}: ${m}`); await ran(key, m); }
  };
  await each('deal_clock', () => dealClock());
  await each('paid_to_notion', () => paidToNotion());
  await each('recurring_shoots', () => recurringShoots(now));
  await each('owner_brief', () => ownerBrief(now));
  await each('ops_digest', () => opsDigest(now));
  // F38 (0056): pay status, stalled Nurture/Lost, Booking Intake matcher, ticket escalation.
  await each('pay_status', () => payStatus(isLive()));
  await each('stalled_writes', () => stalledWrites(isLive()));
  await each('intake_match', () => intakeMatch(isLive()));
  await each('ticket_escalation', () => ticketEscalation());
  // F43 (0059): Stage from tags. Its switch is in autopilot_switches (stageFromTags reads it).
  try { const r = await stageFromTags(isLive()); if (r !== null) out.push(`stage_from_tags: ${r}`); }
  catch (e) { const m = `error: ${(e as Error).message}`; out.push(`stage_from_tags: ${m}`); await admin().rpc('ap2_ran', { k: 'stage_from_tags', result: m }); }
  return out.join('; ') || 'all off';
}

async function dealClock(): Promise<string> {
  const { data, error } = await admin().rpc('deal_clock');
  if (error) throw error;
  return `${data ?? 0} new`;
}

async function paidToNotion(): Promise<string> {
  if (!isLive()) return 'staging: skipped';
  const db = admin();
  const { data, error } = await db.rpc('paid_marks_to_write');
  if (error) throw error;
  const marks = (data ?? []) as PaidMark[];
  if (!marks.length) return '0';
  const schema = (await getDataSource(DS.leads)).properties as Schema;
  const today = central(new Date()).day;
  let ok = 0;
  for (const m of marks) {
    const u = paidUpdate(m);
    try {
      await updatePage(m.lead_id, paidProps(m, schema, today));
      await db.rpc('paid_mark_written', { lead: m.lead_id, new_status: u.status, new_stage: u.stage, new_collected: u.collected });
      ok++;
    } catch (e) {
      await db.rpc('paid_mark_written', { lead: m.lead_id, error: (e as Error).message });
    }
  }
  const r = `${ok} of ${marks.length} written`;
  await ran('paid_to_notion', r);
  return r;
}

async function recurringShoots(now: Date, force = false): Promise<string> {
  if (!isLive()) return 'staging: skipped';
  const c = central(now);
  if (!force && !inWindow(c.min, WINDOWS.recurring)) return 'waiting';
  const db = admin();
  const { data, error } = await db.rpc('recurring_plan', { from_day: c.day, days: 42 });
  if (error) throw error;
  const rows = (data ?? []) as PlanRow[];
  // Once a day when there is nothing new; a rule added or changed shows up as new rows at once.
  if (!rows.length) return 'nothing to make';
  let schema: Schema | null = null;
  let made = 0, existing = 0;
  for (const r of rows.slice(0, 30)) { // Notion: 30 pages a run at most; the rest next run
    if (r.existing) {
      await db.rpc('recurring_mark', { rule: r.rule_id, day: r.day, notion_id: null, how: 'existing' });
      existing++;
      continue;
    }
    schema ??= (await getDataSource(DS.shoots)).properties as Schema;
    const page = await createPage(DS.shoots, recurringProps(r, schema));
    await db.rpc('recurring_mark', { rule: r.rule_id, day: r.day, notion_id: page.id, how: 'made' });
    made++;
  }
  const res = `${made} made, ${existing} already there`;
  await ran('recurring_shoots', res);
  return res;
}

async function ownerBrief(now: Date): Promise<string> {
  const c = central(now);
  if (!inWindow(c.min, WINDOWS.brief)) return 'waiting';
  const key = `brief:${c.day}`;
  if (!(await claim(key))) return 'sent';
  try {
    const { data, error } = await admin().rpc('ap_brief');
    if (error) throw error;
    const b = data as Brief;
    const me = await owner();
    if (!me) throw new Error('no owner');
    const n = briefNote(b);
    await notify(me.id, 'brief', n.title, n.body, '?tab=autopilot', key);
    // Slack DM: counts only, live project only, when Zuhayr has Slack linked.
    let slack = '';
    if (isLive() && me.slack_id && Deno.env.get('SLACK_BOT_TOKEN')) {
      const r = await dm(me.slack_id, ['Slate morning brief', ...briefLines(b, false)].join('\n'));
      slack = r?.ok ? ', Slack DM' : `, Slack: ${r?.error ?? 'failed'}`;
    }
    const res = `sent${slack}`;
    await ran('owner_brief', res);
    return res;
  } catch (e) {
    await unclaim(key);
    throw e;
  }
}

// ---------------------------------------------------------------- remote control (0052)

/** "Run Autopilot now": deal clock, Got it → Notion, recurring shoots and the F38 jobs. Jobs
 *  Zuhayr switched off stay off. */
export async function autopilotNow(now = new Date()): Promise<string> {
  const on = await jobsOn();
  const out: string[] = [];
  const each = async (key: string, label: string, fn: () => Promise<string>) => {
    if (!on[key]) { out.push(`${label}: off`); return; }
    try { out.push(`${label}: ${await fn()}`); }
    catch (e) { out.push(`${label}: error ${(e as Error).message}`); }
  };
  await each('deal_clock', 'Deal clock', () => dealClock());
  await each('paid_to_notion', 'Got it → Notion', () => paidToNotion());
  await each('recurring_shoots', 'Recurring shoots', () => recurringShoots(now, true));
  await each('pay_status', 'Pay status', () => payStatus(isLive()));
  await each('stalled_writes', 'Nurture / Lost', () => stalledWrites(isLive()));
  await each('intake_match', 'Intake matcher', () => intakeMatch(isLive()));
  await each('ticket_escalation', 'Open tickets', () => ticketEscalation());
  try { out.push(`Stage from tags: ${(await stageFromTags(isLive())) ?? 'off'}`); }
  catch (e) { out.push(`Stage from tags: error ${(e as Error).message}`); }
  return out.join(' · ');
}

/** "Send my brief now": the 7:30 AM brief, built now, to Zuhayr only. Doesn't use up the
 *  daily one. */
export async function briefNow(now = new Date()): Promise<string> {
  const { data, error } = await admin().rpc('ap_brief');
  if (error) throw error;
  const b = data as Brief;
  const me = await owner();
  if (!me) throw new Error('no owner');
  const n = briefNote(b);
  await notify(me.id, 'brief', n.title, n.body, '?tab=autopilot', `brief:now:${now.toISOString().slice(0, 16)}`);
  let slack = '';
  if (isLive() && me.slack_id && Deno.env.get('SLACK_BOT_TOKEN')) {
    const r = await dm(me.slack_id, ['Slate brief', ...briefLines(b, false)].join('\n'));
    slack = r?.ok ? ' and Slack' : ` (Slack: ${r?.error ?? 'failed'})`;
  }
  return `Sent to your Inbox${slack}.`;
}

async function opsDigest(now: Date): Promise<string> {
  if (!isLive()) return 'staging: skipped';
  const c = central(now);
  if (!inWindow(c.min, WINDOWS.digest)) return 'waiting';
  const key = `digest:${c.day}`;
  if (!(await claim(key))) return 'sent';
  try {
    const { data, error } = await admin().rpc('ap_digest');
    if (error) throw error;
    const r = await post(CHANNELS.ops, digestText(data as Digest));
    if (!r?.ok) throw new Error(`Slack: ${r?.error ?? 'failed'}`);
    await ran('ops_digest', 'posted');
    return 'posted';
  } catch (e) {
    await unclaim(key);
    throw e;
  }
}
