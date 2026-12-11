// Crew tasks (0036): work that isn't a shoot ("pick up gear", "cut a reel") for ONE person,
// with a due date. RLS decides what comes back: crew get their own, Huzaifa the crew's,
// Zuhayr everyone's. Crew never write the table; Done / undo goes through set_task_done().
import { supabase } from './supabase';
import { remember } from './offline';
import { plusDays, todayCentral } from './when';

export interface Task {
  id: string; title: string; note: string | null; person_id: string; due: string | null;
  status: 'open' | 'done' | 'cancelled'; done_at: string | null; created_by: string | null; created_at: string;
  /** 0036: Zuhayr asked for a MEGA folder in _Tasks. */
  needs_folder?: boolean;
  who?: { name: string } | null;
}

const COLS = 'id, title, note, person_id, due, status, done_at, created_by, created_at, needs_folder, who:people!crew_tasks_person_id_fkey(name)';

/** Open tasks, plus ones done in the last 7 days (so Done shows, and Undo has something to undo). */
export async function listTasks(): Promise<Task[] | null> {
  const since = plusDays(todayCentral(), -7);
  const { data, error } = await supabase.from('crew_tasks').select(COLS)
    .neq('status', 'cancelled').or(`status.eq.open,done_at.gte.${since}`)
    .order('due', { ascending: true, nullsFirst: false }).limit(200);
  return remember('crew_tasks', error ? null : (data as unknown as Task[]) ?? [], null);
}

/** Zuhayr or Huzaifa gives a task to one person. */
export async function addTask(t: { title: string; person_id: string; due: string | null; note: string | null; needs_folder?: boolean }, by: string): Promise<string | null> {
  const { error } = await supabase.from('crew_tasks').insert({ ...t, created_by: by });
  return error ? 'That didn\'t save. Try again.' : null;
}

/** Done (or back to open, for Undo). */
export async function setTaskDone(id: string, done: boolean): Promise<string | null> {
  const { error } = await supabase.rpc('set_task_done', { task: id, done });
  if (!error) return null;
  if (/NOT_YOURS/.test(error.message)) return 'This task isn\'t yours.';
  if (/TASK_CANCELLED/.test(error.message)) return 'Zuhayr took this task off.';
  return 'That didn\'t go through. Try again.';
}

/** Zuhayr or Huzaifa takes a task off (kept, marked cancelled). */
export async function cancelTask(id: string): Promise<string | null> {
  const { error } = await supabase.from('crew_tasks').update({ status: 'cancelled' }).eq('id', id);
  return error ? 'That didn\'t go through. Try again.' : null;
}

export const isLate = (t: Task, today = todayCentral()) => t.status === 'open' && !!t.due && t.due < today;
