// A fake Supabase for the smoke test (F69): every REST / RPC / auth / storage call is answered
// in the browser by Playwright, Realtime gets a socket that says ok and stays quiet. No keys,
// no staging, no network. Host-agnostic, so it works on any build (the smoke build points at
// https://fake.supabase.co; the staging build would be intercepted the same way).
import type { BrowserContext } from '@playwright/test';

export type Role = 'owner' | 'partner' | 'crew';

/** partnerMoney: settings.partner_money on (Zuhayr lets Huzaifa see pay). Off by default.
 *  claim: signed in but not linked to anyone yet (0012). current_person returns nobody and
 *  my_claim returns this; claim_name / cancel_my_claim change it like the real functions. */
export interface FakeOpts { partnerMoney?: boolean; claim?: FakeClaim }
export interface FakeClaim { status: 'none' | 'pending' | 'rejected' | 'cancelled' | 'off'; name: string | null; tries_left: number }

// Names a new login can pick (unclaimed_names(): id + name, nothing else). TAKEN is claimed by
// someone else between the list loading and the tap, so claim_name raises NAME_TAKEN.
export const UNCLAIMED = [
  { id: '00000000-0000-0000-0000-0000000000a4', name: 'Bea Cruz' },
  { id: '00000000-0000-0000-0000-0000000000a5', name: 'Omar Haddad' },
];
export const TAKEN = UNCLAIMED[1].id;

const day = (n: number) => { const x = new Date(); x.setDate(x.getDate() + n); return x.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }); };
const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

export const PEOPLE: Record<Role, { id: string; name: string; email: string; role: Role; active: boolean }> = {
  owner: { id: '00000000-0000-0000-0000-0000000000a1', name: 'Zuhayr', email: 'owner@example.com', role: 'owner', active: true },
  partner: { id: '00000000-0000-0000-0000-0000000000a2', name: 'Huzaifa', email: 'partner@example.com', role: 'partner', active: true },
  crew: { id: '00000000-0000-0000-0000-0000000000a3', name: 'Adam Reyes', email: 'crew@example.com', role: 'crew', active: true },
};

const S1 = '00000000-0000-0000-0000-0000000000b1';
const S2 = '00000000-0000-0000-0000-0000000000b2';
const T1 = '00000000-0000-0000-0000-0000000000c1';
const T2 = '00000000-0000-0000-0000-0000000000c2';
const G1 = '00000000-0000-0000-0000-0000000000d1';
const E1 = '00000000-0000-0000-0000-0000000000e1';
const E2 = '00000000-0000-0000-0000-0000000000e2';
const H1 = '00000000-0000-0000-0000-0000000000f1'; // hours: pending (can be removed)
const H2 = '00000000-0000-0000-0000-0000000000f2'; // hours: approved (can't)

function tables(role: Role, opts: FakeOpts): Record<string, unknown[]> {
  const me = PEOPLE[role];
  const people = Object.values(PEOPLE).map((p, i) => ({ ...p, phone: null, setup_done: true, last_seen_at: ago(5 + i * 60), auth_user_id: 'u-' + p.id, slack_id: null, brain_key: null, notion_aliases: [], color: '#4FC3F7', skills: ['Video'], level: null, role_note: null, created_at: ago(9000) }));
  return {
    people,
    profiles: [{ person_id: me.id, roles: ['Video', 'Photo'], legal_name: me.name, phone: null, contact_email: null, ec_name: null, ec_phone: null, shirt: null, slack_handle: null, rules_ok: true, step: 9, home_layout: null, look: null }],
    tickets: [
      { id: T1, group_id: G1, shoot_id: S1, client_id: null, part: 'shoot', kind: 'Video', title: 'Fundraiser dinner', note: null, day: day(0), due: null, start_time: '6 PM', end_time: '9 PM', place: 'Frisco', est_hours: 3, status: 'grabbed', person_id: PEOPLE.crew.id, is_test: false, created_at: ago(3000), clients: { name: 'ICF' } },
      { id: T2, group_id: G1, shoot_id: S1, client_id: null, part: 'edit', kind: 'Video editing', title: 'Fundraiser dinner edit', note: null, day: null, due: day(5), start_time: null, end_time: null, place: null, est_hours: 6, status: 'open', person_id: null, is_test: false, created_at: ago(3000), clients: { name: 'ICF' } },
    ],
    shoots: [
      { id: S1, day: day(0), start_time: '6 PM', end_time: '9 PM', title: 'Fundraiser dinner', kind: 'Video', place: 'Frisco', status: 'scheduled', est_hours: 3, client_id: null, call_time: null, notes: null, crew_ids: [], clients: { name: 'ICF' } },
      { id: S2, day: day(3), start_time: '1 PM', end_time: null, title: 'Dental headshots', kind: 'Photo', place: 'McKinney', status: 'scheduled', est_hours: 2, client_id: null, call_time: null, notes: null, crew_ids: [], clients: { name: 'Smile Dental' } },
    ],
    edits: [{ id: E1, person_id: PEOPLE.crew.id, project: 'Fundraiser recap', client_name: 'ICF', due: day(2), status: 'In progress', priority: 1, revisions: 0, note: null, ticket_id: T2, created_at: ago(2000), updated_at: ago(60), people: { name: 'Adam Reyes' } }],
    needs: [], hours: [], board: [], hub_blocks: [], name_claims: [], notifications: [], resources: [], rsvps: [], shot_list: [], shot_checks: [],
    gear: [], gear_checkouts: [], availability: [], audit_log: [], deliverables: [], sync_state: [], sync_log: [], clients: [{ id: 'c1', name: 'ICF', private: false, kind: null }],
    settings: [{ show_test_tickets: false, partner_money: !!opts.partnerMoney, slack_invite_url: null }],
    modules: [], pay_rates: [], pay_periods: [], pay_lines: [], quotes: [], quote_bookings: [], price_book: [], booking_intake: [], crew_tasks: [],
    remote_commands: [], leads_mirror: [], job_templates: [], team_look: [], push_subscriptions: [],
    // Owner-only lists (0088 / 0089). Served to every role here on purpose: the fake has no RLS,
    // so deliveries.spec.ts proves the app itself never asks for them or shows them to others.
    delivery_messages: [{ shoot_id: S1, body: 'Hi ICF, your fundraiser video is ready: [gallery link]', has_gallery: false, created_at: ago(30), state: 'ready', shoots: { title: 'Fundraiser dinner' }, clients: { name: 'ICF' } }],
    client_reports: [{ client_id: 'c1', month: '2026-11-01', body: 'What we made for you in November: 1 shoot, 1 delivered.', shoots: 1, delivered: 1, state: 'ready', clients: { name: 'ICF' } }],
  };
}

function rpcs(role: Role): Record<string, unknown> {
  const me = PEOPLE[role];
  const home = {
    v: 1, at: new Date().toISOString(), today: day(0), role, first: me.name.split(' ')[0], editor: false, pay: role !== 'partner', color: '#4FC3F7', layout: null,
    inbox: { unread: 0, latest: [] }, next: null, clock: null, offers: [], day: [], edits: { n: 0, late: 0, list: [] }, week: null,
    requests: { open: 0, list: [] }, posts: { unseen: 0, list: [] }, jobs: { n: 0, groups: 0, list: [] }, onboarding: null,
    review: [], deliv: [], tasks: [], uploads: [], folders: {}, frame: null, flow: null, asks: [], briefs: null,
  };
  // F72 (0086): Zuhayr's focus list + the "Decided by agents" feed. Partner: the feed only. Crew: null.
  const decided = [
    { agent: 'Deal Desk', at: ago(40), by: 'brain', text: 'Afridi and Ludlow marked Lost 1/4 unless they write.' },
    { agent: 'Marketplace Closer', at: ago(200), by: 'brain', text: 'Quoted Nidhi R. for a 2-hour Lohri party in Frisco and asked if it starts at 7 PM.' },
    { agent: 'Email Manager', at: ago(400), by: 'expired', text: 'Expired after 7 days: Send the dental audit batch?' },
  ];
  const focus = { updated: '2026-12-22 8:00 PM (BRAIN)', updated_at: ago(90), items: [
    { n: 1, title: 'Justin Pickering: Calendly call Tue 12/29, 4:00-4:20 PM ($1,200/mo)', detail: 'Prep Desk sends you the brief 12/28. On the call, ask for a start date.' },
    { n: 2, title: 'Sign-ins (one-time, about 20 min)', detail: 'Instagram in the Claude app browser, plus the cloud sign-in card.' },
    { n: 3, title: 'Dallas ISD bid (due 1/7)', detail: 'Register in iSupplier this week, then sign. Business Admin has the draft.' },
    { n: 4, title: 'Create the "Outreach Inbox Sender" scheduled task', detail: '(prompt in Systems/Prompts) and restart the iMessage Texter.' },
  ] };
  return {
    home_focus: role === 'owner' ? { focus, decided, synced_at: ago(30) } : role === 'partner' ? { focus: null, decided, synced_at: ago(30) } : null,
    current_person: [me],
    home_dashboard: home,
    nav_badges: role === 'owner' ? { inbox: 0, focus: 4 } : { inbox: 0 },
    // Edit board (0028): what edit_board() returns. E1 is Adam's, waiting for review; E2 is Adam's,
    // not started. The real function filters by role (RLS); the fake gives everyone the same rows,
    // so edits.spec.ts checks the app's own button rules.
    edit_board: [
      { id: E1, person_id: PEOPLE.crew.id, editor: 'Adam', title: 'Fundraiser recap', client: 'ICF', due: day(2), status: 'In review', revisions: 0, changes_requested: false, review_link: 'https://f.io/abc123', delivery_link: null, note: null, last_note: null, est_hours: 6, ticket_id: T2, updated_at: ago(60) },
      { id: E2, person_id: PEOPLE.crew.id, editor: 'Adam', title: 'Headshot selects', client: 'Smile Dental', due: day(4), status: 'Not started', revisions: 0, changes_requested: false, review_link: null, delivery_link: null, note: null, last_note: null, est_hours: 2, ticket_id: null, updated_at: ago(90) },
    ],
    // Own timesheet and pay (0005, 0022): my_week / my_pay_summary / my_pay_statements only ever
    // return the caller's rows. Both entries are today, so they land in this week whatever the day.
    my_week: [
      { id: H1, date: day(0), hours: 3, note: 'Set up and shoot', ticket_id: T1, status: 'pending', rate: 25, est_pay: 75 },
      { id: H2, date: day(0), hours: 2, note: 'Travel', ticket_id: null, status: 'approved', rate: 25, est_pay: 50 },
    ],
    my_pay_summary: { hours_total: 5, rate: 25, est_pay: 125, paid: 0 },
    my_pay_statements: [],
    team_list: Object.values(PEOPLE).map((p) => ({ id: p.id, name: p.name, role: p.role, skills: ['Video'], color: null })),
  };
}

const SESSION = (id: string) => JSON.stringify({
  access_token: 'fake', token_type: 'bearer', expires_in: 3600, expires_at: 4102444800, refresh_token: 'fake',
  user: { id: 'u-' + id, email: 'me@example.com', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01' },
});

/** Sign this browser context in as role, against the fake. Call before the first page opens. */
export async function fakeSupabase(ctx: BrowserContext, role: Role, opts: FakeOpts = {}): Promise<void> {
  const me = PEOPLE[role];
  // Any project's saved sign-in key (sb-<ref>-auth-token) reads as this person's session, and the
  // one-time install guide counts as seen.
  await ctx.addInitScript(([session]) => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (k: string) {
      const v = get.call(this, k);
      return v === null && /^sb-.+-auth-token$/.test(k) ? session : v;
    };
    try { localStorage.setItem('crewhub-install-seen', '1'); } catch { /* ignore */ }
  }, [SESSION(me.id)]);
  const T = tables(role, opts), R = rpcs(role);
  const claim = opts.claim ? { ...opts.claim } : null;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range' };
  await ctx.route(/\/(rest|auth|storage|functions)\/v1\//, (route) => {
    const req = route.request(), u = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
    const json = (body: unknown, extra: Record<string, string> = {}) => route.fulfill({ headers: { ...cors, 'content-type': 'application/json', ...extra }, body: JSON.stringify(body) });
    if (u.pathname.startsWith('/auth/')) return json({ id: 'u-' + me.id, email: me.email, aud: 'authenticated', role: 'authenticated' });
    if (u.pathname.startsWith('/storage/') || u.pathname.startsWith('/functions/')) return json({});
    if (u.pathname.startsWith('/rest/v1/rpc/')) {
      const fn = u.pathname.split('/').pop()!;
      if (claim) {
        // Not linked yet: nobody comes back as "me", and the claim functions keep state.
        if (fn === 'current_person') return json([]);
        if (fn === 'my_claim') return json([claim]);
        if (fn === 'unclaimed_names') return json(UNCLAIMED);
        if (fn === 'claim_name') {
          const pick = UNCLAIMED.find((p) => p.id === (req.postDataJSON() as { person?: string })?.person);
          if (!pick || pick.id === TAKEN) return route.fulfill({ status: 400, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ code: 'P0001', message: 'NAME_TAKEN', details: null, hint: null }) });
          Object.assign(claim, { status: 'pending', name: pick.name, tries_left: claim.tries_left - 1 });
          return json(null);
        }
        if (fn === 'cancel_my_claim') { Object.assign(claim, { status: 'cancelled' }); return json(null); }
      }
      return json(fn in R ? R[fn] : null);
    }
    const rows = T[u.pathname.split('/').pop()!] ?? [];
    if (req.method() === 'HEAD') return route.fulfill({ status: 200, headers: { ...cors, 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` } });
    if (req.method() !== 'GET') return json([]);
    if ((req.headers()['accept'] || '').includes('pgrst.object')) return json(rows[0] ?? null);
    return json(rows, { 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` });
  });
  // Realtime: accept the socket, answer joins and heartbeats with ok, send nothing else.
  await ctx.routeWebSocket(/\/realtime\/v1\//, (ws) => {
    ws.onMessage((m) => {
      try {
        // Phoenix sends either [join_ref, ref, topic, event, payload] (v2) or an object (v1).
        const raw = JSON.parse(String(m)) as unknown;
        const [jref, ref, topic, event] = Array.isArray(raw) ? raw as string[] : (({ join_ref, ref, topic, event }: Record<string, string>) => [join_ref, ref, topic, event])(raw as Record<string, string>);
        if (!['phx_join', 'heartbeat', 'access_token'].includes(event)) return;
        const payload = { status: 'ok', response: { postgres_changes: [] } };
        ws.send(JSON.stringify(Array.isArray(raw) ? [jref, ref, topic, 'phx_reply', payload] : { join_ref: jref, ref, topic, event: 'phx_reply', payload }));
      } catch { /* not JSON: ignore */ }
    });
  });
}
