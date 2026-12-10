-- 0008_sync_cron.sql — M4 live sync: bookkeeping columns, server-only helpers, and the
-- schedule that runs the Notion sync every 5 minutes plus a daily health post to #ops.
--
-- How the schedule authenticates (no keys in this repo):
--   * This migration creates a random secret in Supabase Vault ("crewhub_cron_secret").
--   * pg_cron calls the Edge Functions with header x-cron-secret = that value.
--   * The functions check it with check_cron_secret(), which only the service role can run.
--   * The functions' base URL lives in app_config('functions_url'); scripts/apply-migrations.mjs
--     writes it per project (staging / prod) after every migration run. Until it's set, the
--     cron jobs do nothing.
-- Safe to run twice.

-- ---------------------------------------------------------------- extensions
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- ---------------------------------------------------------------- app_config (owner-only)
-- Small key/value settings for the server side: functions_url, the Notion webhook
-- verification token (Zuhayr pastes it back in Notion once), and similar.
create table if not exists public.app_config (
  key        text primary key,
  value      text,
  updated_at timestamptz not null default now()
);
alter table public.app_config enable row level security;
revoke all on public.app_config from anon;
drop policy if exists app_config_owner_read on public.app_config;
create policy app_config_owner_read on public.app_config for select to authenticated using (public.is_owner());
grant select on public.app_config to authenticated;
grant all on public.app_config to service_role;

-- ---------------------------------------------------------------- Slack / Notion bookkeeping
-- Tickets: where the #tickets post lives, when it was posted, when the grab was announced,
-- and when the "due tomorrow" DM went out. Each is written once so nothing double-posts.
alter table public.tickets add column if not exists slack_channel text;
alter table public.tickets add column if not exists slack_ts text;
alter table public.tickets add column if not exists posted_at timestamptz;
alter table public.tickets add column if not exists grab_announced_at timestamptz;
alter table public.tickets add column if not exists reminded_at timestamptz;

-- Shoots: last summary written back to Notion (skip writes when nothing changed) and
-- when the "Booked" line went to #shoots.
alter table public.shoots add column if not exists crewhub_note text;
alter table public.shoots add column if not exists slack_posted_at timestamptz;
alter table public.shoots add column if not exists notion_edited_at timestamptz;

-- ---------------------------------------------------------------- cron secret in Vault
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'crewhub_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'crewhub_cron_secret',
                                'Header x-cron-secret for pg_cron → CrewHub Edge Functions');
  end if;
end;
$$;

-- True when the given value matches the Vault secret. Service role only.
create or replace function public.check_cron_secret(given text) returns boolean
language sql stable security definer set search_path = public, vault as $$
  select coalesce(given, '') <> ''
     and exists (select 1 from vault.decrypted_secrets where name = 'crewhub_cron_secret' and decrypted_secret = given);
$$;
revoke execute on function public.check_cron_secret(text) from public, anon, authenticated;
grant execute on function public.check_cron_secret(text) to service_role;

-- ---------------------------------------------------------------- grab on someone's behalf
-- Same rules as grab_ticket() (0005), but for the Slack button: the server already knows
-- which person tapped it. Service role only; crew keep using grab_ticket().
create or replace function public.grab_ticket_as(person uuid, ticket uuid, with_edit boolean default false)
returns int
language plpgsql security definer set search_path = public as $$
declare
  t tickets%rowtype;
  sib tickets%rowtype;
  n int := 0;
begin
  if not exists (select 1 from people where id = person and active) then
    raise exception 'NOT_INVITED' using errcode = 'P0001';
  end if;
  select * into t from tickets where id = ticket for update;
  if not found or t.status <> 'open' or t.is_test then
    raise exception 'TICKET_TAKEN' using errcode = 'P0001';
  end if;
  update tickets set status = 'grabbed', person_id = person, grabbed_at = now() where id = t.id;
  n := 1;
  if t.part in ('edit', 'design') then
    insert into edits (ticket_id, person_id, project, client_name, due, note)
    values (t.id, person, t.title, (select name from clients where id = t.client_id), coalesce(t.due, t.day), t.note);
  end if;
  if with_edit and t.part = 'shoot' then
    for sib in
      select * from tickets
       where group_id = t.group_id and id <> t.id and part in ('edit', 'design') and status = 'open'
       for update
    loop
      update tickets set status = 'grabbed', person_id = person, grabbed_at = now() where id = sib.id;
      insert into edits (ticket_id, person_id, project, client_name, due, note)
      values (sib.id, person, sib.title, (select name from clients where id = sib.client_id), coalesce(sib.due, sib.day), sib.note);
      n := n + 1;
    end loop;
  end if;
  return n;
end;
$$;
revoke execute on function public.grab_ticket_as(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.grab_ticket_as(uuid, uuid, boolean) to service_role;

-- ---------------------------------------------------------------- schedule
-- Posts to a CrewHub function with the cron secret. Does nothing until functions_url is set.
create or replace function public.call_crewhub_function(fn text, query text default '')
returns void
language plpgsql security definer set search_path = public, vault, extensions as $$
declare
  base text := (select value from app_config where key = 'functions_url');
  secret text := (select decrypted_secret from vault.decrypted_secrets where name = 'crewhub_cron_secret');
begin
  if base is null or secret is null then return; end if;
  perform net.http_post(
    url := base || '/' || fn || query,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', secret),
    timeout_milliseconds := 55000
  );
end;
$$;
revoke execute on function public.call_crewhub_function(text, text) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-notion-sync') then
    perform cron.unschedule('crewhub-notion-sync');
  end if;
  if exists (select 1 from cron.job where jobname = 'crewhub-health-post') then
    perform cron.unschedule('crewhub-health-post');
  end if;
  -- Every 5 minutes: Notion → app, inbox, write-back, Slack posts and reminders.
  perform cron.schedule('crewhub-notion-sync', '*/5 * * * *', 'select public.call_crewhub_function(''notion-sync'')');
  -- Daily health post to #ops at 14:23 UTC (8:23 AM Central in winter, 9:23 AM in summer).
  perform cron.schedule('crewhub-health-post', '23 14 * * *', 'select public.call_crewhub_function(''health'', ''?post=ops'')');
end;
$$;
