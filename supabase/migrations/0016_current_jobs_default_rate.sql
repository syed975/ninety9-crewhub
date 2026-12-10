-- 0016_current_jobs_default_rate.sql — hide past/undated open jobs, and a default rate for new crew.
--
--   * is_current(tickets): the date part of the Slack posting rule (postable(), which
--     shouldPost() calls first, in _shared/mapping.ts) in SQL,
--     so the app, Command and dashboard-feed count the same jobs Slack posts. A job is
--     judged by its OPEN parts (same group_id):
--       - it has an open shoot part → current only if that shoot day is today or later (Central);
--       - edit/design parts only     → current if every open part has no due date or due >= today.
--     Tickets that aren't open always count as current (someone holds them).
--     PostgREST exposes it as a computed column: select('*, is_current').
--     SECURITY INVOKER: it reads tickets under the caller's own RLS, so it can't reveal anything
--     the caller couldn't already read. RLS on tickets is unchanged.
--   * team_board() (Hub "Who has what"): no more past rows. Shoot parts from today on; edit and
--     design parts with no due date or due today or later. Same columns, same privacy rules.
--   * pay_settings: one row, default_rate for new crew. MONEY: owner reads and writes; partner
--     reads only with settings.partner_money on; crew and signed-out never. Audited.
--     Empty (NULL) until Zuhayr sets it; nothing happens while it's empty.
--   * decide_claim(): approving a CREW claim adds a pay_rates row at the default rate, from
--     today, only if the default is set and the person has no rate yet.
--
-- Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- current jobs

create or replace function public.is_current(t public.tickets) returns boolean
language sql stable security invoker set search_path = public as $$
  select case
    when t.status <> 'open' then true
    when exists (select 1 from tickets s where s.group_id = t.group_id and s.status = 'open' and s.part = 'shoot')
      -- every open shoot part must have a day, today or later (an undated shoot is not current)
      then not exists (select 1 from tickets s
                        where s.group_id = t.group_id and s.status = 'open' and s.part = 'shoot'
                          and (s.day is null or s.day < public.central_today()))
    else not exists (select 1 from tickets e
                      where e.group_id = t.group_id and e.status = 'open'
                        and e.due is not null and e.due < public.central_today())
  end;
$$;

revoke execute on function public.is_current(public.tickets) from public, anon;
grant execute on function public.is_current(public.tickets) to authenticated, service_role;

-- Team board (0009) without past rows. Same signature and privacy rules as 0009.
create or replace function public.team_board()
returns table (ticket_id uuid, group_id uuid, title text, client text, part text, kind text,
               day date, due date, status text, person text)
language sql stable security definer set search_path = public as $$
  select t.id, t.group_id,
         case when c.private then coalesce(nullif(t.kind, ''), 'Private job') else t.title end,
         case when c.private then null else c.name end,
         t.part, t.kind, t.day, t.due, t.status,
         split_part(p.name, ' ', 1)
    from tickets t
    left join clients c on c.id = t.client_id
    left join people p on p.id = t.person_id
   where public.my_person_id() is not null
     and t.status in ('grabbed', 'in_progress')
     and not t.is_test
     and not public.shoot_on_hold(t.shoot_id)
     and case when t.part = 'shoot' then t.day >= public.central_today()
              else t.due is null or t.due >= public.central_today() end
   order by coalesce(t.day, t.due);
$$;

-- ---------------------------------------------------------------- default rate (money)

create table if not exists public.pay_settings (
  id           int primary key default 1 check (id = 1),
  default_rate numeric(8, 2) check (default_rate is null or default_rate >= 0),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
-- The one row, empty. Never overwrites a rate Zuhayr already set.
insert into public.pay_settings (id) values (1) on conflict (id) do nothing;

drop trigger if exists touch_pay_settings on public.pay_settings;
create trigger touch_pay_settings before update on public.pay_settings
  for each row execute function public.touch_updated_at();
drop trigger if exists audit_pay_settings on public.pay_settings;
create trigger audit_pay_settings after insert or update or delete on public.pay_settings
  for each row execute function public.audit_row();

alter table public.pay_settings enable row level security;
revoke all on public.pay_settings from anon, authenticated;
grant select, update on public.pay_settings to authenticated;

-- Same rules as pay_rates (0001): owner everything, partner reads with partner_money, crew nothing.
drop policy if exists pay_settings_owner_read on public.pay_settings;
create policy pay_settings_owner_read on public.pay_settings
  for select to authenticated using (public.is_owner());
drop policy if exists pay_settings_owner_update on public.pay_settings;
create policy pay_settings_owner_update on public.pay_settings
  for update to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists pay_settings_partner_read on public.pay_settings;
create policy pay_settings_partner_read on public.pay_settings
  for select to authenticated using (public.partner_sees_money());

-- ---------------------------------------------------------------- decide_claim + default rate

-- Same as 0013, plus: an approved CREW claim gets a pay_rates row at the default rate.
create or replace function public.decide_claim(claim uuid, approve boolean)
returns void
language plpgsql security definer set search_path = public as $$
declare
  c name_claims%rowtype;
  boss uuid := public.my_person_id();
  who_role text;
  dflt numeric;
begin
  if not public.is_owner() then raise exception 'NOT_ALLOWED' using errcode = '42501'; end if;
  select * into c from name_claims where id = claim for update;
  if not found or c.status <> 'pending' then raise exception 'CLAIM_GONE' using errcode = 'P0001'; end if;

  if not approve then
    update name_claims set status = 'rejected', decided_at = now(), decided_by = boss where id = c.id;
    return;
  end if;

  select p.role into who_role from people p
   where p.id = c.person_id and p.active and p.role in ('crew', 'partner') and p.auth_user_id is null for update;
  if not found then raise exception 'NAME_TAKEN' using errcode = 'P0001'; end if;
  if exists (select 1 from people where auth_user_id = c.auth_user_id) then
    raise exception 'ALREADY_LINKED' using errcode = 'P0001';
  end if;

  update people p
     set auth_user_id = c.auth_user_id,
         email = case
                   when nullif(trim(p.email), '') is null and c.email like '%@%'
                    and not exists (select 1 from people o where o.id <> p.id and lower(o.email) = lower(c.email))
                   then lower(c.email) else p.email end
   where p.id = c.person_id;
  update name_claims set status = 'approved', decided_at = now(), decided_by = boss where id = c.id;
  -- Anyone else waiting on the same name is turned down.
  update name_claims set status = 'rejected', decided_at = now(), decided_by = boss
   where person_id = c.person_id and status = 'pending';

  -- Default rate for new crew (0016): only when Zuhayr has set one and they have no rate yet.
  select default_rate into dflt from pay_settings where id = 1;
  if who_role = 'crew' and dflt is not null
     and not exists (select 1 from pay_rates where person_id = c.person_id) then
    insert into pay_rates (person_id, hourly_rate, from_date) values (c.person_id, dflt, public.central_today());
  end if;
end;
$$;

revoke execute on function public.decide_claim(uuid, boolean) from public, anon;
grant execute on function public.decide_claim(uuid, boolean) to authenticated;
