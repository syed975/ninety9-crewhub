// Node-side access to STAGING for test setup and cleanup (never runs in the page).
// SQL goes through the Supabase Management API (SUPABASE_ACCESS_TOKEN); logins through the
// staging auth admin API with the service key, fetched at runtime and never printed.
// Refuses to run against anything but staging.
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export const STAGING = 'jvwzybnmdsnmrefdjaaj';
const BASE = `https://${STAGING}.supabase.co`;

export interface Creds { email: string; password: string; personId: string | null; userId: string }
export type Who = 'owner' | 'partner' | 'crew1' | 'crew2' | 'unlinked';

// Written by scripts/seed-staging.mjs (git-ignored). Read on first use.
let file: { ref: string; accounts: Record<Who, Creds> } | null = null;
export function account(who: Who): Creds {
  file ??= JSON.parse(readFileSync('e2e/.auth/accounts.json', 'utf8')) as { ref: string; accounts: Record<Who, Creds> };
  if (file.ref !== STAGING) throw new Error(`e2e/.auth/accounts.json is for ${file.ref}, not staging`);
  return file.accounts[who];
}

async function mgmt(path: string, init: RequestInit = {}): Promise<unknown> {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!token) throw new Error('SUPABASE_ACCESS_TOKEN is not set');
  const res = await fetch(`https://api.supabase.com/v1${path}`, {
    ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Management API ${path.split('?')[0]}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/** Run SQL on staging. Returns the rows of the last statement. */
export const sql = <T = Record<string, unknown>>(query: string) =>
  mgmt(`/projects/${STAGING}/database/query`, { method: 'POST', body: JSON.stringify({ query }) }) as Promise<T[]>;

/** SQL string literal. */
export const lit = (v: string | null) => (v === null ? 'null' : `'${v.replace(/'/g, "''")}'`);

export const tag = () => randomBytes(4).toString('hex');

let key: string | null = null;
async function serviceKey(): Promise<string> {
  if (key) return key;
  const keys = (await mgmt(`/projects/${STAGING}/api-keys?reveal=true`)) as { name: string; type?: string; api_key: string }[];
  key = keys.find((x) => x.name === 'service_role')?.api_key ?? keys.find((x) => x.type === 'secret')?.api_key ?? null;
  if (!key) throw new Error('No service key for staging');
  return key;
}

async function authAdmin(path: string, init: RequestInit = {}): Promise<{ id: string } | null> {
  const k = await serviceKey();
  const headers: Record<string, string> = { apikey: k, 'Content-Type': 'application/json' };
  if (k.startsWith('eyJ')) headers.Authorization = `Bearer ${k}`;
  const res = await fetch(`${BASE}/auth/v1/admin${path}`, { ...init, headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`Auth admin ${init.method ?? 'GET'}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** A fresh login with no people row (claim flow). Delete it with deleteLogin(). */
export async function newLogin(email: string): Promise<Creds> {
  if (!/@example\.test$/.test(email)) throw new Error('Test logins must be @example.test');
  const password = randomBytes(18).toString('base64url');
  const u = await authAdmin('/users', { method: 'POST', body: JSON.stringify({ email, password, email_confirm: true }) });
  return { email, password, personId: null, userId: u!.id };
}

export const deleteLogin = (userId: string) => authAdmin(`/users/${userId}`, { method: 'DELETE' });

/** Today + n days, Central time (the app's "today" for shoots). */
export function day(n: number): string {
  const t = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  const x = new Date(t + 'T12:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

/** An open shoot job (no shoot row) for a test, marked posted so the Slack sweep skips it. Delete with dropJob(). */
export async function makeJob(title: string, dayOffset: number, start: string, end: string): Promise<void> {
  await sql(`insert into public.tickets (part, kind, title, day, start_time, end_time, place, est_hours, status, client_id,
                                         posted_at, grab_announced_at, reminded_at)
    values ('shoot', 'Video', ${lit(title)}, ${lit(day(dayOffset))}, ${lit(start)}, ${lit(end)}, '880 Main St, Frisco', 2, 'open',
            (select id from public.clients where name = 'Maple Grove Dental' limit 1), now(), now(), now())`);
}
export const dropJob = (title: string) =>
  sql(`delete from public.edits where project = ${lit(title)}; delete from public.tickets where title = ${lit(title)}`);

/** Put the seeded "Volunteer day" shoot (today, 10 AM–1 PM, E2E Crew One) back to its start state. Returns id and title. */
export async function resetTodayShoot(): Promise<{ id: string; title: string }> {
  const me = account('crew1').personId!;
  const [s] = await sql<{ id: string; title: string }>(`
    select s.id, s.title from public.shoots s join public.tickets t on t.shoot_id = s.id
     where t.part = 'shoot' and t.person_id = ${lit(me)} and s.title like '% – Volunteer day' limit 1`);
  if (!s) throw new Error('seeded today shoot is missing: run scripts/seed-staging.mjs');
  await sql(`
    update public.shoots set day = public.central_today(), status = 'scheduled', start_time = '10 AM', end_time = '1 PM' where id = ${lit(s.id)};
    update public.tickets set day = public.central_today(), status = 'grabbed', start_time = '10 AM', end_time = '1 PM'
     where shoot_id = ${lit(s.id)} and part = 'shoot';
    insert into public.rsvps (person_id, shoot_id, answer) values (${lit(me)}, ${lit(s.id)}, 'yes')
      on conflict (person_id, shoot_id) do update set answer = 'yes', checked_in_at = null;`);
  return s;
}

/** Zuhayr's fixed tasks from supabase/fixtures/0034_command_center.sql (loaded by the seed). */
export const FIXTURE_TASKS = {
  brain: { key: 'fixture-task-01', title: 'Fixture task: send the call sheet' },
  todo: { key: 'todo:00000000-0000-4000-8000-00000000f034', title: 'Fixture to-do: charge the batteries' },
} as const;

/** Put both fixture tasks back to not done. Throws if the seed didn't load them. */
export async function resetFixtureTasks(): Promise<void> {
  const [r] = await sql<{ brain: boolean; todo: boolean }>(`
    delete from public.office_task_done where task_key in (${lit(FIXTURE_TASKS.brain.key)}, ${lit(FIXTURE_TASKS.todo.key)});
    select exists (select 1 from public.brain_snapshot s, jsonb_array_elements(public.cc_list(s.data -> 'tasks' -> 'zuhayr')) x
                    where s.id = 1 and x ->> 'key' = ${lit(FIXTURE_TASKS.brain.key)}) as brain,
           exists (select 1 from public.office_todos where 'todo:' || id = ${lit(FIXTURE_TASKS.todo.key)}) as todo`);
  if (!r?.brain || !r?.todo) throw new Error('fixture tasks are missing: run scripts/seed-staging.mjs');
}

/** Start a staging Edge Function by hand (service key, as the README allows), e.g. mega-folders. */
export async function runFunction(name: string): Promise<unknown> {
  const k = await serviceKey();
  const res = await fetch(`${BASE}/functions/v1/${name}`, { method: 'POST', headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' }, body: '{}' });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}
