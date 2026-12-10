-- supabase/tests/local/stubs.sql — the bits of Supabase that our migrations expect, faked
-- just enough to run them in a plain local Postgres (scripts/test-rls-local.sh).
-- NOT for staging or production: there Supabase provides the real auth, vault, cron and net.

-- Roles the API uses. RLS policies are written "to authenticated".
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

-- Supabase keeps extensions (pgcrypto etc.) in their own schema, on the search path.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;

-- auth: users table + auth.uid() / auth.jwt() read from request.jwt.claims, like PostgREST.
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key, email text, phone text, aud text, role text,
  created_at timestamptz not null default now()
);
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid;
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.jwt(), auth.uid() to anon, authenticated, service_role;

-- vault: secrets in plain text (local only).
create schema if not exists vault;
create table if not exists vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text, description text);
create or replace function vault.create_secret(secret text, name text default null, description text default null) returns uuid
language sql as $$ insert into vault.secrets (secret, name, description) values (secret, name, description) returning id; $$;
create or replace view vault.decrypted_secrets as select id, name, secret as decrypted_secret, description from vault.secrets;

-- pg_cron and pg_net: tables/functions with the same names, doing nothing.
create schema if not exists cron;
create table if not exists cron.job (jobid serial primary key, jobname text unique, schedule text, command text);
create or replace function cron.schedule(job_name text, schedule text, command text) returns bigint
language sql as $$ insert into cron.job (jobname, schedule, command) values (job_name, schedule, command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid; $$;
create or replace function cron.unschedule(job_name text) returns boolean
language sql as $$ delete from cron.job where jobname = job_name returning true; $$;
create schema if not exists net;
create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}',
  headers jsonb default '{}', timeout_milliseconds int default 1000) returns bigint language sql as $$ select 1::bigint; $$;

-- Realtime publication (so the "add table to supabase_realtime" blocks run).
do $$ begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then create publication supabase_realtime; end if;
end $$;
