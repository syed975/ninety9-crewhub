// Home (0030): one call, home_dashboard(), returns everything the Home cards show for the
// signed-in person, shaped by their role on the server (crew get only their own data and
// public team data). The last answer is kept on this phone, so Home paints at once and
// works offline; a fresh one replaces it.
//
// Layout (card order + hidden cards) is kept on this phone and in profiles.home_layout
// (set_home_layout(), own row only). The newer of the two wins.
import { supabase } from './supabase';
import { peek, remember } from './offline';
import { listTasks, type Task } from './tasks';
import { crewFlow, type CrewFlow } from './crewflow';
import { onboardingAsks, type Ask } from './onboardasks';
import { homeBriefs, type HomeBriefs } from './brief';
import { openProposals, type Proposal } from './remote';
import { feedNeeds, type FeedNeed } from './feed';

export interface Layout { order: string[]; hidden: string[]; at?: string }

type D = string; // YYYY-MM-DD
export interface HNext {
  shoot_id: string; ticket_id: string; title: string; day: D; start_time: string | null; end_time: string | null;
  call_time: string | null; place: string | null; starts_at: string | null; is_today: boolean;
  checked_in_at: string | null; crew: string[];
}
export interface HOffer { offer_id: string; shoot_id: string | null; title: string; part: string; kind: string | null; day: D | null; start_time: string | null; place: string | null; offered_by: string | null }
export interface HDay { type: 'shoot' | 'edit'; id: string; title: string; time?: string | null; place?: string | null; status?: string }
export interface HJob { ticket_id: string; group_id: string; clash: string | null; shoot_id: string | null; part: string; kind: string | null; title: string; day: D | null; due: D | null; start_time: string | null; place: string | null; est_hours: number }
export interface HEdit { id: string; title: string; due: D | null; status: string; revisions: number; changes?: boolean; note?: string | null }
export interface HWeek { start: D; hours: number; pending: number; approved: number; est_pay: number | null }
export interface HRequest { id: string; kind: string; body: string; status: string; reply: string | null; at: string }
export interface HPost { id: string; body: string; pinned: boolean; at: string; by: string; mine: boolean; got_it: boolean; seen: boolean }
export interface HNote { id: string; title: string; link: string | null; read: boolean; at: string }
export interface HDeliv { type: 'edit' | 'deliverable'; id: string; title: string; what?: string | null; due: D | null; step: string }
export interface HShoot { id: string; day: D; start_time: string | null; title: string; place: string | null; client: string | null; status: string; crew: string[] }
export interface HDecision { key: string; text: string; dollars: number | null; options: { label: string; hint: string | null }[] }

export interface HomeData {
  v: number; at: string; today: D; role: 'owner' | 'partner' | 'crew'; first: string; editor: boolean; pay: boolean;
  /** The person's own color (#hex) or null. */
  color: string | null;
  layout: Layout | null;
  inbox: { unread: number; latest: HNote[] };
  // crew + partner
  next?: HNext | null; clock?: { started_at: string; ticket_id: string | null } | null; offers?: HOffer[]; day?: HDay[];
  edits?: { n: number; late: number; list: HEdit[] }; week?: HWeek | null;
  requests?: { open: number; list: HRequest[] }; posts?: { unseen: number; list: HPost[] };
  // crew
  jobs?: { n: number; groups: number; list: HJob[] }; onboarding?: { done: number; total: number; next: string } | null;
  // editors
  review?: HEdit[]; deliv?: HDeliv[];
  // partner
  creative?: { due: number; late: number; review: number; revisions: number; requests: number; list: (HEdit & { who: string })[] };
  load?: { id: string; name: string; color: string | null; booked: number; quoted: number }[];
  sched?: { shoot_id: string; day: D; start_time: string | null; title: string; status: string; open: number; crew: string[] }[];
  // owner + partner
  intake?: { n: number; list: { id: string; who: string | null; service: string | null; day: D | null }[] };
  // owner
  needs?: Record<'claims' | 'requests' | 'hours' | 'hours_h' | 'payroll' | 'unstaffed' | 'late_edits' | 'past' | 'decisions', number>;
  days?: HShoot[];
  nums?: { owed: number; approved_h: number; pending_h: number; open: number; live: number; edits_due: number; edits_all: number };
  decisions?: HDecision[];
  crewnow?: { checked_in: { name: string; shoot: string; at: string }[]; clocked_in: { name: string; since: string }[]; on_today: number };
  sync?: { state: { source: string; last: string | null; error: string | null }[]; errors_24h: number };
  /** Home frame extras from home_frame() (0033); null when that call failed or isn't there yet. */
  frame?: HFrame | null;
  /** MEGA folder links for the person's own shoots around today (0035): { shoot id: url }. */
  folders?: Record<string, string>;
  /** Crew tasks (0036) this person can see: their own, or the team's for Zuhayr / Huzaifa.
   *  Open ones plus done in the last 7 days. Missing on an old saved copy. */
  tasks?: Task[];
  /** My ticket parts marked Done uploading (0036), newest first: moves the smart button on. */
  uploads?: string[];
  /** Crew flow (0044): parts to say Got it to, shoots to upload, the day-of details. Missing
   *  on an old saved copy or when that call failed. */
  flow?: CrewFlow | null;
  /** Zuhayr: every onboarding step that needs him (onboarding_asks(), 0049; MEGA rows from 0043).
   *  null when it failed. Empty for everyone else. */
  asks?: Ask[] | null;
  /** Job briefs (0048): Zuhayr's "Brief missing", crew's day-of brief and updated briefs. */
  briefs?: HomeBriefs | null;
  /** Zuhayr: booking proposals, "Add to schedule?" (0052). null when that call failed; missing for everyone else. */
  proposals?: Proposal[] | null;
  /** Zuhayr: agent tasks, new agents, auto-booked shoots, a failed Leads sync (feed_needs(), 0054). */
  feed?: FeedNeed[] | null;
  /** Zuhayr: pipeline deals past their expected time (pipeline_stuck() in home_dashboard, 0063). */
  stuck?: { count: number; top: { reason: string; client: string; key: string }[] } | null;
}

/** home_frame() (0033). booked $ comes for the owner only; crew never get queue or delivery. */
export interface HFrame {
  v: number;
  strip: { day: D; n: number }[];
  booked?: number;
  mine?: { shoot_id: string; shots: number; hours: number; answer: string | null; uploaded: boolean; logged: boolean };
  avail?: boolean;
  queue?: { start: number; editing: number; review: number; delivered: number };
  delivery?: { id: string; title: string; due: D | null; status: string; who: string; review_link: string | null; version: number } | null;
}

const key = (personId: string) => `home:${personId}`;

// In memory: the last answer and when it came, so a redraw right after an action doesn't
// ask the server again.
let mem: { pid: string; data: HomeData; got: number } | null = null;

/** The saved copy (memory first, then this phone). No network. */
export async function savedHome(personId: string): Promise<HomeData | null> {
  if (mem?.pid === personId) return mem.data;
  return peek<HomeData>(key(personId));
}

/** True when the copy in memory is under `ms` old (skip the fetch). */
export const homeIsFresh = (personId: string, ms = 5000) => !!mem && mem.pid === personId && Date.now() - mem.got < ms;
/** Pull to refresh: the next Home draw asks the server even if the copy is a second old. */
export function expireHome(): void { if (mem) mem.got = 0; }

/** Ask the server. Returns null when offline or the cards failed; the saved copy stays. A failed
 *  side call only leaves that part empty.
 *  F49: each role asks only for what its Home shows. Zuhayr: home_dashboard() carries his extras
 *  (briefs, feed, asks, proposals, stuck, tasks; 0063) plus home_frame(): two calls. On a server
 *  before 0063 his extras are asked for after the main call, one line (net.ts caps calls at 4).
 *  Partner: no MEGA folder links (crew-only smart button), no owner extras. Crew: no owner extras. */
export async function fetchHome(personId: string, role?: HomeData['role']): Promise<HomeData | null> {
  const r = role ?? (mem?.pid === personId ? mem.data.role : (await peek<HomeData>(key(personId)))?.role);
  const crew = r === 'crew' || r === undefined; // first open, role unknown: ask like crew (safe for anyone)
  const none = Promise.resolve(undefined);
  const [main, fr, fo, tk, up, fl, br] = await Promise.all([
    supabase.rpc('home_dashboard'), supabase.rpc('home_frame'),
    crew ? supabase.rpc('my_footage_folders') : none,
    r === 'owner' ? none : listTasks(),
    r === 'owner' ? none : supabase.from('tickets').select('id').eq('person_id', personId).not('uploaded_at', 'is', null).order('uploaded_at', { ascending: false }).limit(20),
    r === 'owner' ? none : crewFlow(),
    r === 'owner' ? none : homeBriefs()]);
  const { data, error } = main;
  if (error || !data) return null;
  const got = data as HomeData;
  let own: Pick<HomeData, 'asks' | 'briefs' | 'proposals' | 'feed' | 'tasks'> = {};
  if (got.role === 'owner') {
    if ('feed' in got) own = { asks: got.asks, briefs: got.briefs, proposals: got.proposals, feed: got.feed, tasks: got.tasks ?? [] }; // 0063: in the payload
    else { // older server
      const [mg, b2, bp, fd, t2] = await Promise.all([onboardingAsks(), homeBriefs(), openProposals(), feedNeeds(), listTasks()]);
      own = { asks: mg, briefs: b2, proposals: bp, feed: fd, tasks: t2 ?? [] };
    }
  }
  const d: HomeData = { ...got, frame: fr.error ? null : (fr.data as HFrame | null), folders: fo && !fo.error ? ((fo.data as Record<string, string>) ?? {}) : {},
    tasks: tk ?? [], uploads: up && !up.error ? (up.data ?? []).map((x) => x.id as string) : [], flow: fl ?? null, briefs: br ?? null, ...own };
  if (got.role !== 'owner') { d.asks = []; d.proposals = undefined; d.feed = undefined; }
  mem = { pid: personId, data: d, got: Date.now() };
  await remember(key(personId), d, null);
  return d;
}

// ---------------------------------------------------------------- layout

const LKEY = (personId: string) => `crewhub-home-layout:${personId}`;

function localLayout(personId: string): Layout | null {
  try { return JSON.parse(localStorage.getItem(LKEY(personId)) || 'null') as Layout | null; } catch { return null; }
}

/** The person's layout: this phone's or the profile's, whichever was saved last. */
export function layoutFor(personId: string, server: Layout | null): Layout | null {
  const local = localLayout(personId);
  if (!local) return server;
  if (!server) return local;
  return (local.at ?? '') >= (server.at ?? '') ? local : server;
}

/** Save on this phone at once, then on the profile (follows them to other devices). */
export async function saveLayout(personId: string, l: Layout | null): Promise<string | null> {
  const at = new Date().toISOString();
  try {
    if (l) localStorage.setItem(LKEY(personId), JSON.stringify({ ...l, at }));
    else localStorage.removeItem(LKEY(personId));
  } catch { /* private mode */ }
  if (mem?.pid === personId) mem.data.layout = l ? { ...l, at } : null;
  const { error } = await supabase.rpc('set_home_layout', { layout: l ? { order: l.order, hidden: l.hidden } : null });
  return error ? 'Saved on this phone. It didn’t reach your profile, it will next time you save.' : null;
}

/** Nav badges from the Home payload, so the shell doesn't ask for them again (see shell.ts). */
export function homeBadges(d: HomeData): Record<string, number> {
  const b: Record<string, number> = { inbox: d.inbox.unread };
  if (d.role === 'owner' && d.needs) b.crewhub = d.needs.claims + d.needs.requests;
  return b;
}
