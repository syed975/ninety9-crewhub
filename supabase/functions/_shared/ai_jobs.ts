// F38 (0056): the Autopilot jobs that replace the rest of the rule-based AI duties. Run by the
// 5-minute notion-sync through runAutopilot() (autopilot.ts), each behind its own switch.
//
//   pay_status         S1  pay_status_queue() + write the Lead's Pay status
//   stalled_writes     S2  write Zuhayr's Nurture 14 days / Lost to the Lead
//   intake_match       S3  intake_match_run() + set the matched intake Reviewed in Notion
//   ticket_escalation  S7  ticket_escalate(): owner reminder + push for open tickets
// (followup_list S4 and team_last_log S5 are read by Sales desk and brain-sync; no work here.)
//
// Notion writes run on the live project only (staging shares the token). Every write first
// reads the page and goes ahead only if it still shows the value Slate expects. Never a client.
import { admin } from './db.ts';
import { DS, getDataSource, getPage, updatePage } from './notion.ts';
import type { Schema } from './sales_desk.ts';
import { intakeProps, leadWriteProps, pageShows, INTAKE_STATUS, type IntakeMatch, type LeadWrite } from './ai_jobs_text.ts';

const ran = (job: string, result: string) => admin().rpc('autopilot_ran', { job, result });

/** S1: queue Pay status moves (any project), then write them (live only). */
export async function payStatus(live: boolean): Promise<string> {
  const { data, error } = await admin().rpc('pay_status_queue');
  if (error) throw error;
  const r = `${data ?? 0} queued, ${live ? await leadWrites(['pay_status']) : 'staging: not written'}`;
  await ran('pay_status', r);
  return r;
}

/** S2: Zuhayr's Nurture / Lost taps (live only). */
export async function stalledWrites(live: boolean): Promise<string> {
  if (!live) return 'staging: skipped';
  const r = await leadWrites(['nurture', 'lost']);
  await ran('stalled_writes', r);
  return r;
}

/** The queued Lead writes of these kinds → Notion. */
async function leadWrites(kinds: string[]): Promise<string> {
  const db = admin();
  const { data, error } = await db.rpc('lead_writes_to_write', { kinds });
  if (error) throw error;
  const rows = (data ?? []) as LeadWrite[];
  if (!rows.length) return '0 written';
  const schema = (await getDataSource(DS.leads)).properties as Schema;
  let ok = 0, skipped = 0;
  for (const w of rows) {
    try {
      const page = await getPage(w.lead_id);
      if (!pageShows(page, w.expect_field, w.expect_value)) {
        await db.rpc('lead_write_done', { id: w.id, skipped: 'Changed in Notion' });
        skipped++;
        continue;
      }
      const { props, stage } = leadWriteProps(w, schema);
      if (!Object.keys(props).length) throw new Error(`Leads has no ${w.kind === 'pay_status' ? 'Pay status' : 'Deal stage / Next follow-up'} property to set`);
      await updatePage(w.lead_id, props);
      await db.rpc('lead_write_done', { id: w.id, new_stage: stage });
      ok++;
    } catch (e) {
      await db.rpc('lead_write_done', { id: w.id, error: (e as Error).message });
    }
  }
  return `${ok} of ${rows.length} written${skipped ? `, ${skipped} changed in Notion` : ''}`;
}

/** S3: match New intakes (any project), then set the matched ones Reviewed (live only). */
export async function intakeMatch(live: boolean): Promise<string> {
  const db = admin();
  const { data: n, error } = await db.rpc('intake_match_run');
  if (error) throw error;
  if (!live) return `${n ?? 0} checked, staging: not written`;
  const { data, error: e2 } = await db.rpc('intake_matches_to_write');
  if (e2) throw e2;
  const rows = (data ?? []) as IntakeMatch[];
  let ok = 0;
  if (rows.length) {
    const schema = (await getDataSource(DS.bookingIntake)).properties as Schema;
    for (const m of rows) {
      try {
        const page = await getPage(m.intake_id);
        if (!pageShows(page, INTAKE_STATUS, 'New')) {
          await db.rpc('intake_match_written', { intake: m.intake_id, skipped: 'No longer New in Notion' });
          continue;
        }
        await updatePage(m.intake_id, intakeProps(m, schema, page, DS.leads));
        await db.rpc('intake_match_written', { intake: m.intake_id });
        ok++;
      } catch (e) {
        await db.rpc('intake_match_written', { intake: m.intake_id, error: (e as Error).message });
      }
    }
  }
  const r = `${n ?? 0} checked, ${ok} of ${rows.length} set Reviewed`;
  await ran('intake_match', r);
  return r;
}

/** S7: open tickets nobody took → owner reminder (8 AM–9 PM, in SQL). */
export async function ticketEscalation(): Promise<string> {
  const { data, error } = await admin().rpc('ticket_escalate');
  if (error) throw error;
  return `${data ?? 0} new`;
}
