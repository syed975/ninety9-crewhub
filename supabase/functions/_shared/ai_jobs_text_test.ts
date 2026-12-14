// F38 (0056): Lead writes, intake Reviewed props, and the contact keys (same as SQL).
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { intakeProps, leadWriteProps, optionsOf, pageShows, type IntakeMatch, type LeadWrite } from './ai_jobs_text.ts';
import { contactOf, emailNorm, phoneNorm, sha256Hex } from './lead_keys.ts';
import type { NotionPage } from './notion.ts';
import type { Schema } from './sales_desk.ts';

const LEADS = '22bd352b-a6fb-4bec-a15f-ec28bb700cf1';
const schema = (stageOptions: string[]): Schema => ({
  Business: { type: 'title' },
  'Pay status': { type: 'select', select: { options: [{ name: 'Deposit paid' }, { name: 'Balance due' }] } },
  'Deal stage': { type: 'select', select: { options: stageOptions.map((name) => ({ name })) } },
  'Next follow-up': { type: 'date' },
});
const w = (o: Partial<LeadWrite>): LeadWrite => ({
  id: 'w1', lead_id: 'lead-1', deal: 'Fixture Co', kind: 'pay_status', expect_field: 'Pay status', expect_value: 'Deposit paid',
  set_pay_status: 'Balance due', set_deal_stage: null, set_follow_up: null, ...o,
});
const page = (props: NotionPage['properties']): NotionPage => ({ id: 'p1', last_edited_time: '2026-12-12T00:00:00Z', properties: props });

Deno.test('S1: Pay status only', () => {
  const r = leadWriteProps(w({}), schema(['Quoted']));
  assertEquals(r, { props: { 'Pay status': { select: { name: 'Balance due' } } }, stage: null });
});

Deno.test('S2: Nurture sets the stage only when Notion has the option; follow-up always', () => {
  const nur = w({ kind: 'nurture', expect_field: 'Deal stage', expect_value: 'Quoted', set_pay_status: null, set_follow_up: '2026-12-26' });
  const without = leadWriteProps(nur, schema(['Quoted', 'Lost']));
  assertEquals(without.stage, null);
  assert(!('Deal stage' in without.props));
  assertEquals(without.props['Next follow-up'], { date: { start: '2026-12-26' } });
  const withOpt = leadWriteProps(nur, schema(['Quoted', 'Nurture', 'Lost']));
  assertEquals(withOpt.stage, 'Nurture');
  assertEquals(withOpt.props['Deal stage'], { select: { name: 'Nurture' } });
  const lost = leadWriteProps(w({ kind: 'lost', expect_field: 'Deal stage', expect_value: 'Quoted', set_pay_status: null, set_deal_stage: 'Lost' }), schema(['Lost']));
  assertEquals(lost, { props: { 'Deal stage': { select: { name: 'Lost' } } }, stage: 'Lost' });
  assertEquals(optionsOf(schema(['A', 'B']), 'Deal stage'), ['A', 'B']);
});

Deno.test('the page must still show the expected value', () => {
  const p = page({ 'Pay status': { type: 'select', select: { name: 'Deposit paid' } }, 'Deal stage': { type: 'select', select: null } });
  assert(pageShows(p, 'Pay status', 'Deposit paid'));
  assert(!pageShows(p, 'Pay status', 'Deposit due'));
  assert(pageShows(p, 'Deal stage', null));
});

Deno.test('S3: intake → Reviewed, Routed appended, lead linked once', () => {
  const m: IntakeMatch = { intake_id: 'i1', lead_id: 'lead-1', how: 'email', name: 'Fixture Co', lead_business: 'Fixture Co', lead_url: 'https://www.notion.so/lead1' };
  const sch: Schema = { Status: { type: 'status' }, Routed: { type: 'rich_text' }, Lead: { type: 'relation', relation: { data_source_id: LEADS } },
    Shoot: { type: 'relation', relation: { data_source_id: 'other' } } };
  const p = page({ Routed: { type: 'rich_text', rich_text: [{ type: 'text', text: { content: 'old' }, plain_text: 'old' }] },
    Lead: { type: 'relation', relation: [] } });
  const props = intakeProps(m, sch, p, LEADS) as Record<string, { rich_text?: { text: { content: string } }[] }>;
  assertEquals(props.Status, { status: { name: 'Reviewed' } });
  const rt = props.Routed.rich_text!;
  assertEquals(rt[0], { type: 'text', text: { content: 'old' } });
  assert(rt[1].text.content.startsWith('\nSlate: matched to Lead Fixture Co by email.'));
  assertEquals(props.Lead, { relation: [{ id: 'lead-1' }] });
  assert(!('Shoot' in props));
  const linked = page({ Lead: { type: 'relation', relation: [{ id: 'lead-1' }] } });
  assert(!('Lead' in intakeProps(m, sch, linked, LEADS)));
});

Deno.test('contact keys: same normal form and hash as ab_email_key / ab_phone_key in SQL', async () => {
  assertEquals(emailNorm(' Owner@RLS56.test '), 'owner@rls56.test');
  assertEquals(emailNorm('not an email'), null);
  assertEquals(phoneNorm('+1 (214) 555-0156'), '2145550156');
  assertEquals(phoneNorm('555-0156'), null);
  // The same vectors are checked against SQL in supabase/tests/rls.sql section 56.
  assertEquals(await sha256Hex('owner@rls56.test'), 'b80f16f5466ff808f2038fd254fc1a5432a49e26f10f04a5b592e14189d7c74c');
  assertEquals(await sha256Hex('2145550156'), 'c52ef61da8ecf7fb319741cb4fd815ee605996c196d3c0f847dff9128b82f8dd');
  const c = contactOf(page({ 'Owner email': { type: 'email', email: 'A@B.co' }, Phone: { type: 'phone_number', phone_number: '972.555.0100' } }));
  assertEquals(c, { email: 'a@b.co', phone: '9725550100' });
});
