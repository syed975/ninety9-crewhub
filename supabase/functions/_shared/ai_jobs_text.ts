// F38 (0056), the pure parts: the Notion properties for a Lead write (S1 Pay status, S2
// Nurture / Lost) and for a matched Booking Intake (S3), and the "does the page still show
// what we expect" check. No network, so it's unit tested (ai_jobs_text_test.ts).
import { plain, type NotionPage, type NotionProp } from './notion.ts';
import { propValue, type Schema } from './sales_desk.ts';

export type LeadWrite = {
  id: string; lead_id: string; deal: string | null; kind: 'pay_status' | 'nurture' | 'lost';
  expect_field: 'Pay status' | 'Deal stage'; expect_value: string | null;
  set_pay_status: string | null; set_deal_stage: string | null; set_follow_up: string | null;
};

export const NURTURE = 'Nurture';
export const FOLLOW_UP = 'Next follow-up';

/** The option names of a select / status / multi_select property. */
export function optionsOf(schema: Schema, name: string): string[] {
  const p = schema[name] as { type?: string; [k: string]: unknown } | undefined;
  const inner = p?.type ? (p[p.type] as { options?: { name: string }[] } | undefined) : undefined;
  return (inner?.options ?? []).map((o) => o.name);
}

/** True when the page still shows the value Slate expects (empty = no value). */
export function pageShows(page: NotionPage, field: string, expect: string | null): boolean {
  return plain(page.properties[field]) === (expect ?? '');
}

/**
 * The Lead properties for one write, and the Deal stage it sets (null = stage untouched).
 * Nurture sets Deal stage only when Notion already has a Nurture option (never adds one).
 */
export function leadWriteProps(w: LeadWrite, schema: Schema): { props: Record<string, unknown>; stage: string | null } {
  const props: Record<string, unknown> = {};
  let stage: string | null = null;
  const set = (name: string, v: string) => { const x = propValue(schema[name]?.type, v); if (x) props[name] = x; return !!x; };
  if (w.kind === 'pay_status' && w.set_pay_status) set('Pay status', w.set_pay_status);
  if (w.kind === 'lost' && set('Deal stage', 'Lost')) stage = 'Lost';
  if (w.kind === 'nurture') {
    if (optionsOf(schema, 'Deal stage').includes(NURTURE) && set('Deal stage', NURTURE)) stage = NURTURE;
    if (w.set_follow_up && schema[FOLLOW_UP]?.type === 'date') props[FOLLOW_UP] = { date: { start: w.set_follow_up } };
  }
  return { props, stage };
}

// ---------------------------------------------------------------- Booking Intake (S3)

export type IntakeMatch = { intake_id: string; lead_id: string; how: 'email' | 'phone' | 'name'; name: string; lead_business: string | null; lead_url: string | null };
export const INTAKE_STATUS = 'Status';
export const INTAKE_ROUTED = 'Routed';

const text = (s: string) => [{ type: 'text', text: { content: s.slice(0, 1900) } }];

/**
 * Intake → Reviewed, one line added to Routed (old text kept as it is), and the Lead added to a
 * relation property that points at Leads, if the database has one. leadsDs = the Leads data source.
 */
export function intakeProps(m: IntakeMatch, schema: Schema, page: NotionPage, leadsDs: string): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  const st = propValue(schema[INTAKE_STATUS]?.type, 'Reviewed');
  if (st) props[INTAKE_STATUS] = st;
  if (schema[INTAKE_ROUTED]?.type === 'rich_text') {
    const routed = page.properties[INTAKE_ROUTED] as NotionProp | undefined;
    const old = (routed?.type === 'rich_text' ? routed.rich_text : []) as Record<string, unknown>[];
    if (old.length < 100) {
      const kept = old.map(({ plain_text: _p, href: _h, ...rest }) => rest);
      const line = `Slate: matched to Lead ${m.lead_business ?? m.lead_id} by ${m.how}.${m.lead_url ? ' ' + m.lead_url : ''}`;
      props[INTAKE_ROUTED] = { rich_text: [...kept, ...text((old.length ? '\n' : '') + line)] };
    }
  }
  const norm = (id: string) => id.replace(/-/g, '');
  const rel = Object.entries(schema).find(([, p]) => p.type === 'relation'
    && norm(String((p.relation as { data_source_id?: string } | undefined)?.data_source_id ?? '')) === norm(leadsDs));
  if (rel) {
    const cur = page.properties[rel[0]];
    const ids = (cur?.type === 'relation' ? (cur.relation as { id: string }[]) : []).map((r) => r.id);
    if (!ids.map(norm).includes(norm(m.lead_id))) props[rel[0]] = { relation: [...ids, m.lead_id].map((id) => ({ id })) };
  }
  return props;
}
