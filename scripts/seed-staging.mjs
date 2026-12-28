#!/usr/bin/env node
// Fills STAGING with fake test data and the E2E test accounts. Never runs on anything else.
//
//   SUPABASE_ACCESS_TOKEN=... node scripts/seed-staging.mjs            (staging)
//   node scripts/seed-staging.mjs --project oghbznqrrsslqutkgsaz        (refused: not staging)
//   node scripts/seed-staging.mjs --print-sql > /tmp/seed.sql            (offline, for scripts/test-rls-local.sh-style checks)
//
// What it writes (all fake: no real client or crew names, every email is @example.test):
//   * 6 clients (one private, Thumbtack-style), 6 crew people at $25/h, 25 shoots from 10 days
//     ago to 30 days out, with shoot + edit tickets in every state, edits in every step,
//     availability, hours (pending / approved / paid), requests, board posts, gear, deliverables,
//     a today shoot E2E Crew One holds, two Resources pages and one Booking intake request.
//   * E2E logins: owner, partner, two crew (linked to people rows by email) and one unlinked
//     login. Each run gives them new random passwords, written to e2e/.auth/accounts.json
//     (git-ignored) for Playwright. Passwords are never printed.
//
// Safe to run again: every row has a fixed id (md5 of a key), so a re-run updates the same rows
// and moves their dates to stay relative to today. Rows left behind by a crashed E2E run
// ("E2E job ...", "E2E request ...", "E2E hours ...", "E2E Claim ...") are removed.
//
// Keeps Slack quiet: seeded tickets are marked as already posted, announced and reminded,
// and seeded shoots have no Notion id, so the 5-minute sync never posts or DMs about them.

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const STAGING = 'jvwzybnmdsnmrefdjaaj';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'e2e/.auth/accounts.json');
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;

const args = process.argv.slice(2);
const pi = args.indexOf('--project');
const ref = pi >= 0 ? (args[pi + 1] === 'staging' ? STAGING : args[pi + 1]) : STAGING;
if (ref !== STAGING) { console.error(`Refusing: ${ref} is not staging (${STAGING}). This script only seeds staging.`); process.exit(1); }
const PRINT = args.includes('--print-sql'); // offline: print the data SQL (for a local Postgres check), touch nothing
if (!TOKEN && !PRINT) { console.error('SUPABASE_ACCESS_TOKEN is not set.'); process.exit(1); }
const BASE = `https://${STAGING}.supabase.co`;

// ---------------------------------------------------------------- helpers

async function mgmt(path, init = {}) {
  const res = await fetch(`https://api.supabase.com/v1${path}`, {
    ...init, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Management API ${path.split('?')[0]}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null; // never logged: api-keys bodies hold keys
}
const sql = (query) => mgmt(`/projects/${STAGING}/database/query`, { method: 'POST', body: JSON.stringify({ query }) });

async function serviceKey() {
  const keys = await mgmt(`/projects/${STAGING}/api-keys?reveal=true`);
  const k = keys.find((x) => x.name === 'service_role')?.api_key ?? keys.find((x) => x.type === 'secret')?.api_key;
  if (!k) throw new Error('No service_role or secret key returned for staging.');
  if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${k}`);
  return k;
}

// Auth admin API (staging only). Legacy JWT keys also go in Authorization; new sb_secret_ keys don't.
async function authAdmin(key, path, init = {}) {
  const headers = { apikey: key, 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  const res = await fetch(`${BASE}/auth/v1/admin${path}`, { ...init, headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`Auth admin ${init.method ?? 'GET'} ${path.split('?')[0]}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

// Fixed uuid for a key, so re-runs hit the same rows.
const id = (key) => {
  const x = createHash('md5').update('crewhub-e2e:' + key).digest('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
};

// SQL literal.
const lit = (v) => {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `array[${v.map(lit).join(',')}]::text[]`;
  if (v instanceof Raw) return v.s;
  return `'${String(v).replace(/'/g, "''")}'`;
};
class Raw { constructor(s) { this.s = s; } }
const raw = (s) => new Raw(s);

// insert ... on conflict (key) do update: one statement per table.
function upsert(table, rows, conflict = 'id') {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const keys = conflict.split(',').map((s) => s.trim());
  const set = cols.filter((c) => !keys.includes(c)).map((c) => `${c} = excluded.${c}`).join(', ');
  return `insert into public.${table} (${cols.join(', ')}) values\n` +
    rows.map((r) => `(${cols.map((c) => lit(r[c])).join(', ')})`).join(',\n') +
    `\non conflict (${conflict}) do ${set ? 'update set ' + set : 'nothing'};\n`;
}

// Dates relative to today in Central time (the app's "today").
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
const d = (n) => { const x = new Date(today + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const password = () => randomBytes(18).toString('base64url');

// ---------------------------------------------------------------- the fake world

const CLIENTS = [
  ['client:1', 'Maple Grove Dental', false, 'Team headshots'],
  ['client:2', 'Cedar Ridge Realty', false, 'Listing walkthrough'],
  ['client:3', 'Lakeside Community Center', false, 'Fall fundraiser'],
  ['client:4', 'Brightpath Fitness', false, 'Class promo reel'],
  ['client:5', 'Northline Coffee Co.', false, 'Menu photos'],
  ['client:6', 'Rivera family', true, 'Family portraits (Thumbtack)'], // private, marketplace-style
].map(([key, name, priv, job]) => ({ key, id: id(key), name, private: priv, job }));

// Fake crew (no logins) and the E2E logins. Every email is @example.test.
const CREW = [
  ['crew:jordan', 'Jordan Ellis', ['Video', 'Photo'], '#4fa3ff'],
  ['crew:priya', 'Priya Raman', ['Editing', 'Graphic design'], '#ff8a5c'],
  ['crew:marcus', 'Marcus Hale', ['Video'], '#2ecc9a'],
  ['crew:lena', 'Lena Ortiz', ['Photo'], '#f2c94c'],
  ['crew:sam', 'Sam Whitaker', ['Video', 'Editing'], '#c77dff'],
  ['crew:noor', 'Noor Haddad', ['Photo', 'Video'], '#ff5c8a'],
].map(([key, name, skills, color]) => ({ key, id: id(key), name, skills, color, role: 'crew', email: `${key.split(':')[1]}.fake@example.test` }));

const E2E = {
  owner: { key: 'e2e:owner', name: 'E2E Owner', role: 'owner', skills: [], color: '#9a9aa0', email: 'e2e-owner@example.test' },
  partner: { key: 'e2e:partner', name: 'E2E Partner', role: 'partner', skills: ['Video', 'Editing'], color: '#3da9ff', email: 'e2e-partner@example.test' },
  crew1: { key: 'e2e:crew1', name: 'E2E Crew One', role: 'crew', skills: ['Video', 'Photo'], color: '#2ee6a6', email: 'e2e-crew1@example.test' },
  crew2: { key: 'e2e:crew2', name: 'E2E Crew Two', role: 'crew', skills: ['Photo', 'Editing'], color: '#ffd23f', email: 'e2e-crew2@example.test' },
};
for (const a of Object.values(E2E)) a.id = id(a.key);
const UNLINKED_EMAIL = 'e2e-unlinked@example.test';

const shooters = [CREW[0], CREW[2], CREW[3], CREW[5], E2E.crew1, E2E.crew2];
const editors = [CREW[1], CREW[4], E2E.crew2];
const STEPS = ['Not started', 'In progress', 'In review', 'Delivered'];
const PLACES = ['4521 Elm St, Plano', '880 Main St, Frisco', '1200 Lake Dr, Richardson', '77 Oak Ave, McKinney'];

function build() {
  const people = [...CREW, ...Object.values(E2E)].map((p) => ({
    id: p.id, name: p.name, email: p.email, role: p.role, skills: p.skills, color: p.color, active: true, setup_done: true,
  }));
  const rates = [...CREW, E2E.crew1, E2E.crew2].map((p) => ({ id: id('rate:' + p.key), person_id: p.id, hourly_rate: 25, from_date: d(-90) }));
  const profiles = [E2E.partner, E2E.crew1, E2E.crew2].map((p) => ({
    person_id: p.id, legal_name: p.name, phone: '214-555-0100', contact_email: p.email, ec_name: 'Test Contact', ec_phone: '214-555-0199',
    roles: p.skills, shirt: 'M', rules_ok: true, step: 3,
  }));

  const shoots = [], tickets = [], edits = [], hours = [], pay = [];
  let futureGrabs = 0, doneShoots = 0, noCrewDone = false;
  for (let i = 0; i < 25; i++) {
    const off = -10 + Math.round((i * 40) / 24); // -10 .. +30; i = 6 is today
    const isToday = off === 0; // E2E Crew One holds it: shoot page check-in test (e2e/shoots.spec.ts)
    const c = isToday ? CLIENTS[2] : CLIENTS[i % CLIENTS.length];
    const title = isToday ? `${c.name} – Volunteer day` : `${c.name} – ${c.job}`;
    const kind = ['Video', 'Photo', 'Photo + video'][i % 3];
    const pastOpen = i === 5; // a past job nobody took: shows on Command "past or undated"
    const status = i === 3 ? 'cancelled' : off < 0 ? (pastOpen ? 'scheduled' : 'done') : [20, 23].includes(i) ? 'tentative' : 'scheduled';
    const sid = id('shoot:' + i), group = id('group:' + i);
    const shooter = shooters[i % shooters.length];
    shoots.push({
      id: sid, client_id: c.id, title, kind, day: d(off), start_time: '10 AM', end_time: '1 PM', place: PLACES[i % PLACES.length],
      notes_for_crew: 'Arrive 30 minutes early. Parking in the back lot.', status, est_hours: 3,
      crew_ids: raw("'{}'::uuid[]"), notion_crew: null, slack_posted_at: raw('now()'),
    });

    // Shoot part.
    let sStatus = 'open', sPerson = null;
    if (status === 'cancelled') sStatus = 'cancelled';
    else if (status === 'done') { sStatus = 'done'; sPerson = shooter.id; }
    else if (isToday) { sStatus = 'grabbed'; sPerson = E2E.crew1.id; }
    else if (status === 'scheduled' && !pastOpen && off >= 0) {
      if (!noCrewDone && off >= 1 && off <= 3) noCrewDone = true; // left open: "shoot in the next 3 days with no crew"
      else if (i % 3 !== 0) {
        // Make sure both E2E crew hold a future shoot, then rotate.
        sPerson = futureGrabs === 0 ? E2E.crew1.id : futureGrabs === 1 ? E2E.crew2.id : shooter.id;
        sStatus = futureGrabs === 2 ? 'in_progress' : 'grabbed';
        futureGrabs++;
      }
    }
    // Edit part: past shoots are being edited (every step); future ones wait.
    const editor = editors[i % editors.length];
    const step = isToday ? 'Not started' : STEPS[(status === 'done' ? doneShoots++ : i) % STEPS.length]; // done shoots cover every step
    let eStatus = 'open', ePerson = null;
    if (status === 'cancelled') eStatus = 'cancelled';
    else if (status === 'done') { ePerson = editor.id; eStatus = step === 'Delivered' ? 'done' : step === 'Not started' ? 'grabbed' : 'in_progress'; }
    // Today's edit is taken too: no open job dated today, so rls.sql's Home clash check (0030,
    // top 4 jobs by date) sees only its own rows even with this seed on staging.
    else if (isToday) { ePerson = editor.id; eStatus = 'grabbed'; }
    const base = { group_id: group, shoot_id: sid, client_id: c.id, kind, start_time: null, end_time: null, place: null, note: null,
      is_test: false, posted_at: raw('now()'), grab_announced_at: raw('now()'), reminded_at: raw('now()') };
    tickets.push({ ...base, id: id('ticket:shoot:' + i), part: 'shoot', title, day: d(off), due: null, start_time: '10 AM', end_time: '1 PM',
      place: PLACES[i % PLACES.length], est_hours: 3, status: sStatus, person_id: sPerson, grabbed_at: sPerson ? raw('now()') : null });
    tickets.push({ ...base, id: id('ticket:edit:' + i), part: 'edit', title: `${title} – edit`, day: null, due: d(off + 5),
      est_hours: 4, status: eStatus, person_id: ePerson, grabbed_at: ePerson ? raw('now()') : null, note: 'Two cuts: 60s and 15s.' });
    if (ePerson) {
      edits.push({ id: id('edit:' + i), ticket_id: id('ticket:edit:' + i), person_id: ePerson, project: title, client_name: c.private ? null : c.name,
        due: d(off + 5), note: 'Two cuts: 60s and 15s.', status: step, priority: 1 + (i % 3), revisions: i % 2, mega_link: null });
    }
    // Hours for finished shoots: pending, approved, paid in turn.
    if (status === 'done') {
      const hid = id('hours:' + i);
      hours.push({ id: hid, person_id: shooter.id, ticket_id: id('ticket:shoot:' + i), shoot_id: sid, date: d(off), hours: 3, note: `Shoot: ${c.job}` });
      const st = ['pending', 'approved', 'paid'][i % 3];
      pay.push({ hours_id: hid, status: st, rate_at_time: st === 'pending' ? null : 25, paid_at: st === 'paid' ? raw('now()') : null });
    }
  }

  const avail = [];
  for (const p of [...CREW, E2E.crew1, E2E.crew2]) {
    for (let n = 0; n < 7; n++) {
      const slots = {};
      for (let hr = 8; hr <= 22; hr++) slots[hr] = (hr + n + p.name.length) % 4 === 0 ? 'busy' : 'free';
      avail.push({ person_id: p.id, day: d(n), slots: raw(`${lit(JSON.stringify(slots))}::jsonb`), mode: 'shoot' });
    }
  }

  const needs = [
    ['need:1', CREW[0], 'Gear', 'Need the second lav mic for Saturday.', 'open', null],
    ['need:2', CREW[3], 'Time off', 'Out of town next Friday.', 'open', null],
    ['need:3', CREW[2], 'Shoot details', 'Where do we park at the Cedar Ridge listing?', 'open', null],
    ['need:4', CREW[5], 'Pay or hours', 'Did my hours from last week go through?', 'done', 'Yes, approved Monday.'],
  ].map(([k, p, kind, body, status, reply]) => ({ id: id(k), person_id: p.id, kind, body, status, reply,
    replied_by: reply ? E2E.owner.id : null, replied_at: reply ? raw('now()') : null }));

  const board = [
    ['board:1', 'Call time for weekend shoots is 30 minutes before start.', true],
    ['board:2', 'New lav mics are in the gear bin. Sign them out on the Shoots tab.', false],
    ['board:3', 'Upload footage to MEGA the same night, named Client_Shoot_Date.', false],
  ].map(([k, body, pinned]) => ({ id: id(k), author_id: E2E.owner.id, body, pinned }));

  const gear = [
    ['gear:1', 'Sony FX3 body', CREW[0]], ['gear:2', 'Rode Wireless GO II kit', CREW[2]], ['gear:3', 'Aputure 300d light', null],
    ['gear:4', 'DJI RS3 gimbal', E2E.crew1], ['gear:5', '24-70mm lens', null],
  ].map(([k, name, p]) => ({ id: id(k), name, holder_id: p ? p.id : null, note: null }));

  const deliverables = [
    ['deliv:1', CLIENTS[0], 'Team headshots', 'photo', CREW[3], 'Editing', 2],
    ['deliv:2', CLIENTS[2], 'Fundraiser recap video', 'video', CREW[1], 'In review', 4],
    ['deliv:3', CLIENTS[3], 'Class promo reel', 'edit', CREW[4], 'Not started', 9],
    ['deliv:4', CLIENTS[4], 'Menu graphics', 'graphics', CREW[1], 'Revisions', -1],
  ].map(([k, c, project, type, p, step, due]) => ({ id: id(k), client: c.name, project, deliverable: project, type, holder_id: p.id,
    step, due: d(due), notes: null, created_by: E2E.owner.id }));

  // Shot list + RSVP on today's shoot, which E2E Crew One holds.
  const mine = tickets.find((t) => t.part === 'shoot' && t.person_id === E2E.crew1.id);
  const shotList = mine ? ['Wide of the room', 'Two-shot of the hosts', 'Detail shots of the signage'].map((item, n) =>
    ({ id: id('shot:' + n), shoot_id: mine.shoot_id, item, sort: n })) : [];
  const rsvps = mine ? [{ person_id: E2E.crew1.id, shoot_id: mine.shoot_id, answer: 'yes' }] : [];

  // Resources (0023): two plain pages next to the three Hub ones the migration adds.
  const resources = [
    ['res:1', 'Audio checklist', 'Gear', '- Fresh batteries in both lavs\n- Record a 10 second room tone\n- Check levels before the first take', 20],
    ['res:2', 'Delivery naming', 'Delivery', 'Name files Client_Shoot_Date. Upload to MEGA the same night and paste the link under Deliveries.', 30],
  ].map(([k, title, category, body, sort]) => ({ id: id(k), title, category, body, sort, pinned: false, url: null, updated_by: E2E.owner.id }));

  // Booking intake (0025): one request. Budget and contact details live in the owner-only
  // table; the partner test checks they never show.
  const intake = [{ notion_id: 'e2e-booking-1', client: 'Pat Lee', business: 'Cedar Ridge Realty', service: 'Photo + Video',
    day: d(12), start_time: '6 PM', end_time: '9 PM', location: 'Plano, TX', status: 'New', deliverables: ['Recap video', 'Photos'],
    need_by: d(19), what_for: 'Open house evening for a new listing.', must_have: 'Drone exterior', submitted_at: raw('now()') }];
  const intakePrivate = [{ notion_id: 'e2e-booking-1', budget: '$2,000–$3,000', routed: 'Quote around $2,400',
    email: 'pat.lee@example.test', phone: '214-555-0142', on_site_contact: 'Sam at the front desk', anything_else: 'Parking in the back.' }];

  // One confirmed quote booking this week (owner's booked $ on Home, 0033). Owner-only table.
  const bookings = [{ id: id('booking:1'), title: 'Cedar Ridge Realty – Open house', kind: 'Photo + video', day: d(3),
    start_time: '6 PM', hours: 3, place: 'Plano, TX', client: 'Cedar Ridge Realty', price: 1850, status: 'confirmed',
    decided_at: raw('now()'), created_by: E2E.owner.id, decided_by: E2E.owner.id }];

  return { people, rates, profiles, shoots, tickets, edits, hours, pay, avail, needs, board, gear, deliverables, shotList, rsvps, resources, intake, intakePrivate, bookings };
}

// ---------------------------------------------------------------- run

// The data SQL, in the order main() runs it (people and logins in between).
const dataSql = (w) => [
  upsert('clients', CLIENTS.map((c) => ({ id: c.id, name: c.name, private: c.private }))) +
    upsert('people', w.people) + upsert('pay_rates', w.rates) + upsert('profiles', w.profiles, 'person_id'),
  // Notification triggers (0021) are paused for this one transaction: seeding must not send
  // "New post" to the whole real team, or "It's yours" / "approved" to anyone.
  // Payroll mode (0022 in_payroll()): seeded hours stay writable even if a pay period took them.
  'begin;\n' + "select set_config('crewhub.payroll', 'on', true);\n" + notifyTriggers('disable') +
  upsert('shoots', w.shoots) + upsert('tickets', w.tickets) + upsert('edits', w.edits) +
    upsert('hours', w.hours) + upsert('hours_pay', w.pay, 'hours_id') + upsert('availability', w.avail, 'person_id, day') +
    upsert('needs', w.needs) + upsert('board', w.board) + upsert('gear', w.gear) + upsert('deliverables', w.deliverables) +
    upsert('shot_list', w.shotList) + upsert('rsvps', w.rsvps, 'person_id, shoot_id') +
    upsert('resources', w.resources) +
    upsert('booking_intake', w.intake, 'notion_id') + upsert('booking_intake_private', w.intakePrivate, 'notion_id') +
    upsert('quote_bookings', w.bookings) +
    // Seeded crew have "Got it" on their call times (0031), so the 8 PM "not confirmed" alert
    // never fires for fake shoots.
    `insert into public.shoot_confirms (shoot_id, person_id, call_time_seen)
     select s.id, t.person_id, public.call_key(s.day, s.call_time, s.start_time)
       from public.shoots s join public.tickets t on t.shoot_id = s.id and t.part = 'shoot' and t.person_id is not null
      where s.id in (${w.shoots.map((x) => lit(x.id)).join(', ')})
     on conflict (shoot_id, person_id) do update set call_time_seen = excluded.call_time_seen;\n` +
    // Tests expect: partner sees no money, crew see no test tickets.
    'update public.settings set partner_money = false, show_test_tickets = false where id = 1;\n' +
    notifyTriggers('enable') + 'commit;\n',
];

// ALTER TABLE ... DISABLE/ENABLE TRIGGER for every trigger on a public table whose function
// calls notify() (0021 notify_*, 0020 ticket_offers_notify, 0023 notify_onboarding, and any
// later one). Inside the transaction above, so a failure rolls the pause back too.
const notifyTriggers = (how) => `do $$ declare t record; begin
  for t in select c.relname, g.tgname from pg_trigger g join pg_class c on c.oid = g.tgrelid
            join pg_namespace n on n.oid = c.relnamespace join pg_proc f on f.oid = g.tgfoid
           where n.nspname = 'public' and not g.tgisinternal and f.prosrc ~ 'notify\\s*\\(' loop
    execute format('alter table public.%I ${how} trigger %I', t.relname, t.tgname);
  end loop; end $$;\n`;

async function main() {
  const w = build();
  const [peopleSql, workSql] = dataSql(w);
  if (PRINT) { process.stdout.write(peopleSql + workSql); return; }
  const key = await serviceKey();

  // 1. Leftovers from crashed E2E runs (tests clean up after themselves; this catches the rest).
  await sql(`
    begin;
    select set_config('crewhub.payroll', 'on', true); -- hours a test period locked can still go
    delete from public.pay_periods where note like 'E2E period %';
    delete from public.time_clock where person_id in (${[E2E.crew1, E2E.crew2].map((a) => lit(a.id)).join(', ')});
    delete from public.hours where note like 'E2E hours %' or (note like 'Clock %' and person_id in (${[E2E.crew1, E2E.crew2].map((a) => lit(a.id)).join(', ')}));
    delete from public.needs where body like 'E2E request %';
    delete from public.edits where project like 'E2E edit %';
    delete from public.tickets where title like 'E2E job %' or title like 'E2E edit %';
    delete from public.gear where name like 'E2E gear %';
    delete from public.office_task_done where task_key in (select 'todo:' || id from public.office_todos where title like 'E2E todo %');
    delete from public.office_todos where title like 'E2E todo %';
    delete from public.office_answers where decision_key like 'e2e-dec-%';
    delete from public.shoots where title like 'E2E job %';
    delete from public.people where name like 'E2E Claim %' and role = 'crew';
    commit;`);
  const { users } = await authAdmin(key, '/users?page=1&per_page=1000');
  for (const u of users.filter((x) => /^e2e-claim-.*@example\.test$/.test(x.email ?? ''))) {
    await authAdmin(key, `/users/${u.id}`, { method: 'DELETE' });
  }

  // 2. People first, so new logins link to them by email (0001 link_new_auth_user).
  await sql(peopleSql);

  // 3. Logins: create or reset password, then make sure each is linked to its people row.
  const accounts = {};
  const logins = [...Object.entries(E2E).map(([k, a]) => [k, a.email, a.id]), ['unlinked', UNLINKED_EMAIL, null]];
  for (const [k, email, personId] of logins) {
    const pw = password();
    if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${pw}`);
    let u = users.find((x) => (x.email ?? '').toLowerCase() === email);
    if (u) await authAdmin(key, `/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ password: pw, email_confirm: true }) });
    else u = await authAdmin(key, '/users', { method: 'POST', body: JSON.stringify({ email, password: pw, email_confirm: true }) });
    accounts[k] = { email, password: pw, personId, userId: u.id };
  }
  const link = Object.values(accounts).filter((a) => a.personId)
    .map((a) => `update public.people set auth_user_id = ${lit(a.userId)} where id = ${lit(a.personId)} and auth_user_id is distinct from ${lit(a.userId)};`).join('\n');
  // The unlinked login starts clean every run: no people row, no claims.
  await sql(`${link}
    update public.people set auth_user_id = null where auth_user_id = ${lit(accounts.unlinked.userId)};
    delete from public.name_claims where auth_user_id = ${lit(accounts.unlinked.userId)};`);

  // 4. Work: shoots, tickets, edits, hours, and the rest.
  await sql(workSql);
  // Each run's tests leave Inbox rows (offers, edits, replies): start every run with an empty
  // Inbox for the E2E logins, or it grows by a few hundred rows a week.
  await sql(`delete from public.notifications where person_id in (${Object.values(E2E).map((a) => lit(a.id)).join(', ')})`);
  // Command (0034): made-up leads so Sales has something on staging, and two fixed tasks for
  // Zuhayr (a brain snapshot task and a personal to-do, reset to not done). The file refuses to run
  // where leads_mirror holds real rows.
  await sql(await readFile(join(ROOT, 'supabase/fixtures/0034_command_center.sql'), 'utf8'));
  // Staging has no Notion token, so the Leads sync never runs there: mark it synced so Command
  // shows the fixture leads instead of "Leads not connected yet".
  await sql(`insert into public.sync_state (source, last_synced) values ('notion_leads', now())
             on conflict (source) do update set last_synced = now(), last_error = null`);

  // 5. Check the links took.
  const rows = await sql(`select email, auth_user_id is not null as linked from public.people where email in (${Object.values(E2E).map((a) => lit(a.email)).join(', ')}) order by email`);
  const unlinked = rows.filter((r) => !r.linked);
  if (rows.length !== 4 || unlinked.length) throw new Error(`E2E logins not linked: ${JSON.stringify(rows)}`);

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify({ ref: STAGING, url: BASE, accounts }, null, 2), { mode: 0o600 });
  console.log(`Seeded staging: ${w.shoots.length} shoots, ${w.tickets.length} tickets, ${w.edits.length} edits, ${w.hours.length} hours, ` +
    `${w.people.length} people, ${Object.keys(accounts).length} E2E logins (passwords in e2e/.auth/accounts.json, not printed).`);
}

main().catch((e) => { console.error(`FAILED: ${e.message}`); process.exit(1); });
