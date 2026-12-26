-- 0089_client_report.sql — Sales backlog item 2 (handoff "Sales automations backlog after
-- release", 12/11): early each month, a draft "what we made for you in <month>" for every
-- monthly (retainer) client, for Zuhayr to check and send. Nothing is sent from here.
--
--   * client_reports: one row per client per month. Body lists last month's shoots (with the
--     gallery link when MEGA made one) and the edits / designs delivered. Counts kept beside it.
--   * Only clients stored as kind 'retainer' (from the Notion lead's deal type, or set by Zuhayr
--     with set_client_kind). A client with nothing shot or delivered that month gets no draft.
--   * Kept in CrewHub (Deliveries, owner only), not written into the Notion client page: that is
--     BRAIN 3's call (handoff sent 12/26). Copy / Sent / Skip like the delivery messages (0088).
--   * Owner-only. Partner and crew read nothing.
--   * Cron: 8:10 AM Central on the 1st–10th makes last month's drafts. Made once per client and
--     month (never rewritten), so the later days only catch a late release or a new client kind.
-- Safe to run twice. supabase/tests/rls.sql section 89 must print RLS OK.

create table if not exists public.client_reports (
  client_id   uuid not null references public.clients (id) on delete cascade,
  month       date not null check (extract(day from month) = 1),
  body        text not null check (length(body) between 1 and 8000),
  shoots      int not null default 0 check (shoots >= 0),
  delivered   int not null default 0 check (delivered >= 0),
  state       text not null default 'ready' check (state in ('ready', 'sent', 'skip')),
  done_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (client_id, month)
);
create index if not exists client_reports_ready_idx on public.client_reports (created_at) where state = 'ready';

drop trigger if exists touch_client_reports on public.client_reports;
create trigger touch_client_reports before update on public.client_reports
  for each row execute function public.touch_updated_at();

alter table public.client_reports enable row level security;
revoke all on public.client_reports from public, anon, authenticated;
grant select on public.client_reports to authenticated;
grant select, insert, update, delete on public.client_reports to service_role;
drop policy if exists client_reports_owner_read on public.client_reports;
create policy client_reports_owner_read on public.client_reports for select to authenticated
  using ((select public.is_owner()));

-- ---------------------------------------------------------------- make them

-- p_month: any day in the month to report; null = last month (Central). Returns how many new
-- drafts it made.
create or replace function public.make_client_reports(p_month date default null) returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'America/Chicago')::date;
  m0 date := date_trunc('month', coalesce(p_month, (today - interval '1 month')::date))::date;
  m1 date := (m0 + interval '1 month')::date;
  t0 timestamptz := m0::timestamp at time zone 'America/Chicago';
  t1 timestamptz := m1::timestamp at time zone 'America/Chicago';
  c record;
  shot text[];
  done text[];
  lines text[];
  made int := 0;
begin
  for c in select cl.id from clients cl where cl.kind = 'retainer'
             and not exists (select 1 from client_reports r where r.client_id = cl.id and r.month = m0)
  loop
    -- shoots held that month (not cancelled, day already passed)
    select coalesce(array_agg(format('- %s: %s%s', to_char(s.day, 'Mon FMDD'), s.title,
             coalesce(' (files: ' || st.final_url || ')', '')) order by s.day, s.title), '{}')
      into shot
      from shoots s left join shoot_storage st on st.shoot_id = s.id
     where s.client_id = c.id and s.status <> 'cancelled'
       and s.day >= m0 and s.day < m1 and s.day <= today;

    -- edits / designs delivered that month (client from the ticket, else from its shoot)
    select coalesce(array_agg(format('- %s: %s',
             to_char(t.delivered_at at time zone 'America/Chicago', 'Mon FMDD'), t.title)
             order by t.delivered_at, t.title), '{}')
      into done
      from tickets t left join shoots s on s.id = t.shoot_id
     where coalesce(t.client_id, s.client_id) = c.id
       and t.part in ('edit', 'design') and not t.is_test and t.status <> 'cancelled'
       and t.delivered_at >= t0 and t.delivered_at < t1;

    continue when cardinality(shot) = 0 and cardinality(done) = 0;

    lines := array['Hi,', '', format('Here''s what we made for you in %s:', to_char(m0, 'FMMonth YYYY'))];
    if cardinality(shot) > 0 then
      lines := lines || ''::text || format('Shoots (%s)', cardinality(shot)) || shot;
    end if;
    if cardinality(done) > 0 then
      lines := lines || ''::text || format('Delivered (%s)', cardinality(done)) || done;
    end if;
    lines := lines || ''::text || 'If you want anything different next month, just reply.'::text
      || ''::text || 'Thanks,'::text || 'Zuhayr'::text;

    insert into client_reports (client_id, month, body, shoots, delivered)
    values (c.id, m0, left(array_to_string(lines, E'\n'), 8000), cardinality(shot), cardinality(done))
    on conflict (client_id, month) do nothing;
    made := made + 1;
  end loop;
  return made;
end $$;
revoke execute on function public.make_client_reports(date) from public, anon, authenticated;
grant execute on function public.make_client_reports(date) to service_role;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'crewhub-client-reports') then perform cron.unschedule('crewhub-client-reports'); end if;
  perform cron.schedule('crewhub-client-reports', '10 14 1-10 * *', 'select public.make_client_reports()'); -- 8:10 AM CST
end;
$$;

-- ---------------------------------------------------------------- owner: sent / skip

create or replace function public.mark_client_report(p_client uuid, p_month date, p_state text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'permission denied' using errcode = '42501'; end if;
  if p_state not in ('sent', 'skip', 'ready') then raise exception 'bad state'; end if;
  update client_reports
     set state = p_state, done_at = case when p_state = 'ready' then null else now() end
   where client_id = p_client and month = p_month;
  return found;
end $$;
revoke execute on function public.mark_client_report(uuid, date, text) from public, anon;
grant execute on function public.mark_client_report(uuid, date, text) to authenticated;
