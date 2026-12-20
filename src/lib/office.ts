// Reads and writes for Office (0025): the brain snapshot, Zuhayr's task ticks and decision
// answers. All owner only (RLS). The brain-sync workflow copies ticks and answers back into
// the brain; nothing here talks to the brain or Notion directly.
import { supabase } from './supabase';
import { remember } from './offline';

const fail = (e: { message: string } | null) => (e ? e.message : null);

/** True on the staging (test) database. Ticks and answers there are never copied to the brain. */
export const TEST_APP = String(import.meta.env.VITE_SUPABASE_URL ?? '').includes('jvwzybnmdsnmrefdjaaj');

// The shape scripts/brain-snapshot.mjs writes (validateSnapshot checks it before every write).
export interface OTask { key: string; title: string; source: string; due: string | null; detail: string | null; pri: number; owner: string; link: string | null }
export interface OOption { label: string; hint: string | null }
export interface ODecision { key: string; rank: number; text: string; dollars: number; options: OOption[]; answer_in_chat: boolean }
export interface OHandoff { key: string; file: string; title: string; to: string; from: string; status: string; due: string | null; opened: string | null; overdue: boolean }
export interface OChat { role: string; chat: string | null; note: string | null; last_at: string | null; last_line: string | null; status: string | null }
export interface Snapshot {
  version: number; built_at: string; today: string; dash_as_of: string | null;
  tasks: { zuhayr: OTask[]; claude: OTask[] };
  decisions: ODecision[]; handoffs: OHandoff[]; chats: OChat[];
  links: { as_of: string | null; people: number; signed_in: number; setup_done: number; slack_linked: number; missing_from_crew_json: string[] };
}
export interface SnapRow { data: Snapshot; brain_sha: string | null; synced_at: string }

/** The snapshot row, null when the sync hasn't run yet. Falls back to the saved copy offline; throws if there's none. */
export async function snapshot(): Promise<SnapRow | null> {
  const { data, error } = await supabase.from('brain_snapshot').select('data, brain_sha, synced_at').eq('id', 1).maybeSingle();
  // false = read fine, no row yet. null (failed) falls back to the saved copy, then to undefined.
  const got = await remember<SnapRow | false | undefined>('brain_snapshot', error ? null : ((data as SnapRow | null) ?? false), undefined);
  if (got === undefined) throw new Error(error?.message ?? 'not loaded');
  return got ? { ...got, data: fill(got.data) } : null;
}

// An older or partial snapshot (a list the brain didn't write yet) reads as empty lists, not a crash.
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
function fill(d: Partial<Snapshot> | null | undefined): Snapshot {
  const x = (d ?? {}) as Partial<Snapshot>;
  return {
    ...(x as Snapshot),
    tasks: { zuhayr: list<OTask>(x.tasks?.zuhayr), claude: list<OTask>(x.tasks?.claude) },
    decisions: list<ODecision>(x.decisions), handoffs: list<OHandoff>(x.handoffs), chats: list<OChat>(x.chats),
  };
}

export interface Answer { decision_key: string; answer: string; answered_at: string }

export async function answers(): Promise<Answer[]> {
  const { data, error } = await supabase.from('office_answers').select('decision_key, answer, answered_at');
  return remember('office_answers', error ? null : (data as Answer[]) ?? [], []);
}

/** Saves (or changes) the answer. answered_at moves, so the sync writes a new note for a change. */
export async function saveAnswer(key: string, decision: string, answer: string): Promise<string | null> {
  const a = answer.trim();
  if (!a) return 'Type an answer first.';
  const { error } = await supabase.from('office_answers')
    .upsert({ decision_key: key, decision: decision.slice(0, 500), answer: a.slice(0, 2000), answered_at: new Date().toISOString() }, { onConflict: 'decision_key' });
  return fail(error);
}

export interface Tick { task_key: string; done: boolean }

export async function ticks(): Promise<Tick[]> {
  const { data, error } = await supabase.from('office_task_done').select('task_key, done');
  return remember('office_task_done', error ? null : (data as Tick[]) ?? [], []);
}

export async function setTick(key: string, title: string, done: boolean): Promise<string | null> {
  const { error } = await supabase.from('office_task_done')
    .upsert({ task_key: key, title: title.slice(0, 300), done, done_at: new Date().toISOString() }, { onConflict: 'task_key' });
  return fail(error);
}

/** Decisions still waiting (not answered in CrewHub). For the Command "Needs you" row. 0 on any error. */
export async function waitingDecisions(): Promise<number> {
  try {
    const [s, a] = await Promise.all([snapshot(), answers()]);
    if (!s) return 0;
    const done = new Set(a.map((x) => x.decision_key));
    return s.data.decisions.filter((d) => !done.has(d.key)).length;
  } catch { return 0; }
}
