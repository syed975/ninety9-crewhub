-- 0088_delivery_message.sql — Sales backlog item 1 (handoff "Sales automations backlog after
-- release", 12/11): when a shoot moves to Delivered, write a ready delivery message for the
-- Closer / Email Manager to send. Nothing is sent from here.
--
--   * delivery_messages: one row per shoot, made once when shoots.status goes to 'done'
--     (Notion Stage Delivered / Done). Body = gallery link (shoot_storage.final_url when MEGA made
--     it), the Google review link, a one-sentence testimonial ask and, for business clients only,
--     the monthly plan that fits, read from the price_book mirror (brain Pricing/price-book.json).
--     Kept in CrewHub, not a new Notion field: a Shoots field is a Notion structure change and
--     needs Zuhayr's OK first.
--   * Owner-only (the body can carry a plan price). Partner and crew read nothing.
--   * mark_delivery_message(shoot, 'sent' | 'skip'): owner only, hides it from Deliveries.
-- Never overwrites a message once made. Old Delivered shoots get none (only a change to 'done').
-- Safe to run twice. supabase/tests/rls.sql section 88 must print RLS OK.

create table if not exists public.delivery_messages (
  shoot_id    uuid primary key references public.shoots (id) on delete cascade,
  client_id   uuid references public.clients (id) on delete set null,
  body        text not null check (length(body) between 1 and 4000),
  plan_key    text check (plan_key is null or length(plan_key) <= 60),
  has_gallery boolean not null default false,
  state       text not null default 'ready' check (state in ('ready', 'sent', 'skip')),
  done_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists delivery_messages_ready_idx on public.delivery_messages (created_at) where state = 'ready';

drop trigger if exists touch_delivery_messages on public.delivery_messages;
create trigger touch_delivery_messages before update on public.delivery_messages
  for each row execute function public.touch_updated_at();

alter table public.delivery_messages enable row level security;
revoke all on public.delivery_messages from public, anon, authenticated;
grant select on public.delivery_messages to authenticated;
grant select, insert, update, delete on public.delivery_messages to service_role;
drop policy if exists delivery_messages_owner_read on public.delivery_messages;
create policy delivery_messages_owner_read on public.delivery_messages for select to authenticated
  using ((select public.is_owner()));

-- ---------------------------------------------------------------- which plan

-- Business clients only: no pitch for a client already on a plan (kind 'retainer') or a
-- marketplace client (Thumbtack etc., mostly people, not businesses). Law and restaurant clients
-- get their own plan (Sales system v2 "Lead with a monthly plan"); everyone else Starter.
create or replace function public.delivery_plan_key(p_client uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when c.id is null or c.kind in ('retainer', 'marketplace') then null
    when c.name ~* '(law|attorney|legal|esq)' then 'lawyer_monthly'
    when c.name ~* '(restaurant|cafe|café|grill|kitchen|pizza|taco|bbq|bistro|eatery)' then 'restaurant_monthly'
    else 'plan_starter'
  end
  from (select 1) one left join clients c on c.id = p_client;
$$;
revoke execute on function public.delivery_plan_key(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- make one

create or replace function public.make_delivery_message(p_shoot uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s record;
  gallery text;
  plan_key text;
  plan jsonb;
  lines text[];
begin
  select sh.id, sh.title, sh.client_id into s from shoots sh where sh.id = p_shoot;
  if s.id is null or exists (select 1 from delivery_messages m where m.shoot_id = p_shoot) then return false; end if;

  select st.final_url into gallery from shoot_storage st where st.shoot_id = p_shoot;
  plan_key := public.delivery_plan_key(s.client_id);
  if plan_key is not null then
    select pb.book -> 'packages' -> plan_key into plan from price_book pb where pb.id = 1;
    if plan is null or plan ->> 'price' is null then plan_key := null; end if;
  end if;

  lines := array['Hi,', ''];
  lines := lines || case when gallery is not null
    then format('Your %s files are ready: %s', s.title, gallery)
    else format('Your %s files are ready: [gallery link]', s.title) end;
  lines := lines || ''::text
    || 'If you have a minute, a Google review helps us a lot: https://g.page/r/CeYRF6Weyu9UEBI/review'::text
    || 'And if you can reply with one sentence about working with us, we''d love to share it.'::text;
  if plan_key is not null then
    lines := lines || ''::text || format('If you want content like this every month, our %s is $%s/mo: %s.',
      plan ->> 'label', plan ->> 'price', plan ->> 'includes');
  end if;
  lines := lines || ''::text || 'Thanks,'::text || 'Zuhayr'::text;

  insert into delivery_messages (shoot_id, client_id, body, plan_key, has_gallery)
  values (p_shoot, s.client_id, array_to_string(lines, E'\n'), plan_key, gallery is not null)
  on conflict (shoot_id) do nothing;
  return true;
end $$;
revoke execute on function public.make_delivery_message(uuid) from public, anon, authenticated;
grant execute on function public.make_delivery_message(uuid) to service_role;

-- ---------------------------------------------------------------- on Delivered

-- After the sync (or Zuhayr) sets a shoot to done. Never blocks the shoot update: a failure is
-- only a warning in the logs.
create or replace function public.shoot_delivered_message() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'done' and old.status is distinct from 'done' then
    begin
      perform public.make_delivery_message(new.id);
    exception when others then
      raise warning 'delivery message for shoot % failed: %', new.id, sqlerrm;
    end;
  end if;
  return null;
end $$;
revoke execute on function public.shoot_delivered_message() from public, anon, authenticated;

drop trigger if exists shoot_delivered_message on public.shoots;
create trigger shoot_delivered_message after update of status on public.shoots
  for each row execute function public.shoot_delivered_message();

-- ---------------------------------------------------------------- owner: sent / skip

create or replace function public.mark_delivery_message(p_shoot uuid, p_state text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_owner() then raise exception 'permission denied' using errcode = '42501'; end if;
  if p_state not in ('sent', 'skip', 'ready') then raise exception 'bad state'; end if;
  update delivery_messages
     set state = p_state, done_at = case when p_state = 'ready' then null else now() end
   where shoot_id = p_shoot;
  return found;
end $$;
revoke execute on function public.mark_delivery_message(uuid, text) from public, anon;
grant execute on function public.mark_delivery_message(uuid, text) to authenticated;
