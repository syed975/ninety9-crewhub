// deno test: Notion Leads page → leads_mirror row (0034), and which leads the mirror keeps.
import { deepStrictEqual as assertEquals, ok as assert } from 'node:assert/strict';
import { createdAt, keepLead, KEEP_FILTER, leadRow, LEAD_PROPS, researchLead, researchRow } from './leads_map.ts';
import type { NotionPage } from './notion.ts';

const text = (t: string) => ({ type: 'rich_text', rich_text: [{ plain_text: t }] });
const sel = (name: string | null) => ({ type: 'select', select: name ? { name } : null });
const num = (n: number | null) => ({ type: 'number', number: n });
const date = (start: string | null) => ({ type: 'date', date: start ? { start } : null });

// Fixture only: made-up business, no real lead data.
const page = {
  id: 'lead-1', url: 'https://www.notion.so/lead1', last_edited_time: '2026-12-10T00:00:00.000Z', created_time: '2026-12-01T00:00:00.000Z',
  properties: {
    Business: { type: 'title', title: [{ plain_text: 'Fixture Dental (Plano)' }] },
    Stage: num(10), Status: sel('Proposal sent'), Warm: { type: 'checkbox', checkbox: true },
    'Job value': num(900), Source: sel('Thumbtack'), 'Deal type': sel('One-off'), 'Next follow-up': date('2026-12-12'),
    'Deal stage': sel('Deposit'), 'Owner chat': sel('Marketplace Closer'),
    'Deal date': date('2026-12-20T18:00:00.000-06:00'), Crew: text('Juvsionz'),
    'Next move': text('Send the \\$450 deposit link'), 'Move due': date('2026-12-11'),
    'Pay status': sel('Deposit due'), Deposit: num(450), 'Pay due': date('2026-12-13'),
    Collected: num(null), 'Paid on': date(null),
    Notes: text('1) 2100 Legacy Dr, Plano\n2) 6-9 PM [replied]'), Industry: text('Dental'), 'Lead cost': num(12),
    'Lead Contact': text('Fixture Person'),
    // Never read: contact details.
    Email: { type: 'email', email: 'fixture@example.test' }, Phone: { type: 'phone_number', phone_number: '555-0100' },
  },
} as unknown as NotionPage;

Deno.test('leads: page → row, only the fields Command uses, plus Notes (0051)', () => {
  const r = leadRow(page);
  assertEquals(r, {
    notion_id: 'lead-1', business: 'Fixture Dental (Plano)', stage: 10, status: 'Proposal sent', warm: true,
    job_value: 900, source: 'Thumbtack', deal_type: 'One-off', next_follow_up: '2026-12-12', url: 'https://www.notion.so/lead1',
    deal_stage: 'Deposit', owner_chat: 'Marketplace Closer', deal_date: '2026-12-20', crew: 'Juvsionz',
    next_move: 'Send the $450 deposit link', move_due: '2026-12-11', pay_status: 'Deposit due', deposit: 450,
    pay_due: '2026-12-13', collected: null, paid_on: null, notes: '1) 2100 Legacy Dr, Plano\n2) 6-9 PM [replied]', edited_at: '2026-12-10T00:00:00.000Z',
    industry: 'Dental', lead_cost: 12, note_tags: '[REPLIED]', notion_created_at: '2026-12-01T00:00:00.000Z',
    lead_contact: 'Fixture Person',
  });
  assert(!JSON.stringify(r).includes('example.test'), 'contact details never copied');
  assert(!JSON.stringify(r).includes('555-0100'), 'phone never copied');
});

Deno.test('leads: empty page still maps', () => {
  const r = leadRow({ id: 'x', last_edited_time: 't', properties: {} } as unknown as NotionPage);
  assertEquals([r.business, r.stage, r.warm, r.deal_stage, r.url], ['Lead', null, false, null, 'https://www.notion.so/x']);
});

Deno.test('leads: which rows the mirror keeps', () => {
  const base = leadRow({ id: 'x', last_edited_time: 't', properties: {} } as unknown as NotionPage);
  assertEquals(keepLead({ ...base, stage: 2 }), false);                        // identified, not contacted
  assertEquals(keepLead({ ...base, stage: 4 }), true);                         // contacted
  assertEquals(keepLead({ ...base, stage: 5, status: 'Lost' }), false);
  assertEquals(keepLead({ ...base, stage: 0, warm: true }), true);             // warm pipeline
  assertEquals(keepLead({ ...base, stage: 1, deal_stage: 'Booked' }), true);   // live deal
  assertEquals(keepLead({ ...base, stage: 2, status: 'Contacted' }), true);    // 0059: contacted by Status
  assertEquals(keepLead({ ...base, stage: 3, note_tags: '[REPLIED]' }), true);  // 0059: tagged
  assertEquals(keepLead({ ...base, stage: 3, note_tags: '[REPLIED] [LOST]' }), false);
  assertEquals(keepLead({ ...base, stage: 3, status: 'Lost', note_tags: '[REPLIED]' }), false);
  // The Notion filter names the same properties.
  const props = [...new Set(KEEP_FILTER.or.map((f) => f.property))];
  assertEquals(props, [LEAD_PROPS.dealStage, LEAD_PROPS.warm, LEAD_PROPS.stage, LEAD_PROPS.status, LEAD_PROPS.notes]);
});

Deno.test('F61: research leads (New, never messaged) go to lead_research, not the mirror', () => {
  const base = { ...leadRow(page), deal_stage: null, warm: false, job_value: null, note_tags: null };
  const research = { ...base, status: 'New', stage: 2 };
  assert(researchLead(research) && !keepLead(research));
  assert(!researchLead({ ...base, status: 'New', stage: 4 }), 'stage 4 = messaged: mirror');
  assert(!researchLead({ ...base, status: 'Contacted', stage: 1 }));
  assert(!researchLead({ ...base, status: 'Lost', stage: 0 }));
  assert(!researchLead({ ...base, status: 'New', stage: 1, note_tags: '[NO REPLY]' }));
  assert(researchLead({ ...base, status: null, stage: null }));
  const row = researchRow(research);
  assert(!('notes' in row) && !JSON.stringify(row).includes('example.test'));
});

Deno.test('F64: created time from the page, else a created_time property, else null', () => {
  assertEquals(createdAt(page), '2026-12-01T00:00:00.000Z');
  const noTop = { id: 'y', last_edited_time: 't', properties: { Created: { type: 'created_time', created_time: '2026-11-02T10:00:00.000Z' } } } as unknown as NotionPage;
  assertEquals(createdAt(noTop), '2026-11-02T10:00:00.000Z');
  assertEquals(leadRow(noTop).notion_created_at, '2026-11-02T10:00:00.000Z');
  assertEquals(createdAt({ id: 'z', last_edited_time: 't', properties: {} } as unknown as NotionPage), null);
});
