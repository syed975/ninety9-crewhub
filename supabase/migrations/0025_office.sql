-- 0025_office.sql — Office (Zuhayr's read-only brain views) and Booking intake.
--
--   * brain_snapshot: one row (id = 1), written only by .github/workflows/brain-sync.yml (hourly, 8 AM–11 PM, only when something changed)
--     (scripts/brain-sync.mjs, Management API, runs as postgres) or service_role. It holds
--     Zuhayr's tasks, decisions waiting (with dollar amounts), open handoffs and each chat's
--     last log line. OWNER ONLY. Nobody writes it from the app.
--   * office_task_done: Zuhayr ticks off his tasks in Office. The workflow copies these into
--     the brain as .tools/state/crewhub-task-done.json. OWNER ONLY.
--   * office_answers: Zuhayr's one-tap answers to decisions. The workflow copies them into
--     .tools/state/crewhub-answers.json and writes a short Handoffs/ note to Chief of Staff.
--     OWNER ONLY, audited.
--   * booking_intake: read-only mirror of the Notion "Booking Intake" database, filled by the
--     5-minute notion-sync. Owner and partner read. No money and no contact details here.
--   * booking_intake_private: the same rows' budget, Deal Desk notes (can hold prices) and the
--     client's contact details. OWNER ONLY.
--
-- Also adds the Office module (owner, Admin), turns on the Booking intake module (owner +
-- partner) once, and hides the old 'brain' stub (Office replaces it; the row is kept). Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- brain_snapshot

create table if not exists public.brain_snapshot (
  id         int primary key default 1 check (id = 1),
  data       jsonb not null check (jsonb_typeof(data) = 'object'),
  brain_sha  text,
  input_hash text,                                    -- brain commit + day + ticks + answers; same hash = skip the write
  synced_at  timestamptz not null default now()      -- last time the snapshot changed
);
alter table public.brain_snapshot add column if not exists input_hash text;

alter table public.brain_snapshot enable row level security;
revoke all on public.brain_snapshot from anon, authenticated;
grant select on public.brain_snapshot to authenticated;
grant select, insert, update, delete on public.brain_snapshot to service_role;
-- No audit trigger: the sync rewrites it hourly when the brain changed; the brain's git history is its audit trail.

drop policy if exists brain_snapshot_owner_read on public.brain_snapshot;
create policy brain_snapshot_owner_read on public.brain_snapshot
  for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- office_task_done

create table if not exists public.office_task_done (
  task_key   text primary key check (length(task_key) between 1 and 200),
  title      text,                                    -- copy of the task text, for the brain file
  done       boolean not null default true,
  done_at    timestamptz not null default now(),
  done_by    uuid references public.people (id) on delete set null default public.my_person_id(),
  updated_at timestamptz not null default now()
);

drop trigger if exists touch_office_task_done on public.office_task_done;
create trigger touch_office_task_done before update on public.office_task_done
  for each row execute function public.touch_updated_at();

alter table public.office_task_done enable row level security;
revoke all on public.office_task_done from anon, authenticated;
grant select, insert, update, delete on public.office_task_done to authenticated;
grant select, insert, update, delete on public.office_task_done to service_role;

drop policy if exists office_task_done_owner_all on public.office_task_done;
create policy office_task_done_owner_all on public.office_task_done
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

-- ---------------------------------------------------------------- office_answers

create table if not exists public.office_answers (
  decision_key text primary key check (length(decision_key) between 1 and 200),
  decision     text,                                  -- copy of the question, for the handoff note
  answer       text not null check (length(trim(answer)) between 1 and 2000),
  answered_at  timestamptz not null default now(),
  answered_by  uuid references public.people (id) on delete set null default public.my_person_id(),
  updated_at   timestamptz not null default now()
);

drop trigger if exists touch_office_answers on public.office_answers;
create trigger touch_office_answers before update on public.office_answers
  for each row execute function public.touch_updated_at();
drop trigger if exists audit_office_answers on public.office_answers;
create trigger audit_office_answers after insert or update or delete on public.office_answers
  for each row execute function public.audit_row();

alter table public.office_answers enable row level security;
revoke all on public.office_answers from anon, authenticated;
grant select, insert, update, delete on public.office_answers to authenticated;
grant select, insert, update, delete on public.office_answers to service_role;

drop policy if exists office_answers_owner_all on public.office_answers;
create policy office_answers_owner_all on public.office_answers
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

-- ---------------------------------------------------------------- booking_intake (owner + partner)

create table if not exists public.booking_intake (
  notion_id    text primary key,
  client       text,                                  -- "Your name"
  business     text,                                  -- "Business or organization"
  service      text,                                  -- Video / Photo / Photo + Video ...
  day          date,                                  -- event or shoot date (Central)
  start_time   text,
  end_time     text,
  location     text,
  status       text,                                  -- New / Reviewed / Booked / Declined
  deliverables text[] not null default '{}',
  need_by      date,
  what_for     text,
  must_have    text,
  shoot_linked boolean not null default false,        -- Deal Desk linked it to a Shoot
  submitted_at timestamptz,
  notion_url   text,
  edited_at    timestamptz,
  synced_at    timestamptz not null default now()
);
create index if not exists booking_intake_day_idx on public.booking_intake (day);

alter table public.booking_intake enable row level security;
revoke all on public.booking_intake from anon, authenticated;
grant select on public.booking_intake to authenticated;
grant select, insert, update, delete on public.booking_intake to service_role;

drop policy if exists booking_intake_owner_read on public.booking_intake;
create policy booking_intake_owner_read on public.booking_intake
  for select to authenticated using (public.is_owner());
drop policy if exists booking_intake_partner_read on public.booking_intake;
create policy booking_intake_partner_read on public.booking_intake
  for select to authenticated using (public.is_partner());

-- ---------------------------------------------------------------- booking_intake_private (owner only)

create table if not exists public.booking_intake_private (
  notion_id       text primary key references public.booking_intake (notion_id) on delete cascade,
  budget          text,                               -- the form's budget range
  routed          text,                               -- Deal Desk notes (can hold prices)
  email           text,
  phone           text,
  on_site_contact text,
  anything_else   text
);

alter table public.booking_intake_private enable row level security;
revoke all on public.booking_intake_private from anon, authenticated;
grant select on public.booking_intake_private to authenticated;
grant select, insert, update, delete on public.booking_intake_private to service_role;

drop policy if exists booking_intake_private_owner_read on public.booking_intake_private;
create policy booking_intake_private_owner_read on public.booking_intake_private
  for select to authenticated using (public.is_owner());

-- ---------------------------------------------------------------- modules

-- Office: new, owner only, Admin group. on conflict do nothing keeps Zuhayr's toggles.
insert into public.modules (key, label, enabled, roles, sort, config)
values ('office', 'Office', true, '{owner}', 8, '{"group":"Admin","built":"0025"}')
on conflict (key) do nothing;

-- Booking intake: row exists since 0010 (off, owner). Turn it on for owner + partner once;
-- config.built marks that it happened, so a re-run never undoes Zuhayr switching it off.
insert into public.modules (key, label, enabled, roles, sort, config)
values ('booking', 'Booking intake', true, '{owner,partner}', 220, '{"group":"Work","built":"0025"}')
on conflict (key) do nothing;
update public.modules
   set enabled = true, roles = '{owner,partner}', config = config || '{"group":"Work","built":"0025"}'::jsonb
 where key = 'booking' and not (config ? 'built');

-- The old 'brain' stub (0010): Office replaces it. Keep the row, hide it from everyone.
update public.modules set enabled = false, roles = '{}' where key = 'brain';
