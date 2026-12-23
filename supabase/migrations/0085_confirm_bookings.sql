-- 0085_confirm_bookings.sql — a CONFIRMED booking books itself (Zuhayr 12/20, brain handoff
-- "Confirm bookings without a tap"). REQUEST ones stay grey. Replaces 0067's auto_book_run():
--   * Deal Desk wins and drops book too (before: only texts and other agents), shoots only;
--   * the lead comes from the envelope's notion_id first, then the client's full name. A lead Slate
--     knows is enough; the client doesn't also have to be on file by name;
--   * price and deposit come from the envelope first, then the lead;
--   * never two: a Shoot on that day for the same lead, or with the client's full name in its title,
--     settles the proposal as booked. The same deal on another coming day waits (it may be a move);
--   * auto-book is turned back on once (0068 turned it off). The switch in Remote still works.
-- Scanner rows from Thumbtack, Gmail, WhatsApp, Instagram and Slack still wait, as in 0068.
-- The sales-desk function also looks in Notion before it makes a Shoot. Undo stays 24 hours.
-- No new tables or policies. Safe to run twice.

create or replace function public.auto_book_run()
returns int
language plpgsql security definer set search_path = public as $$
declare
  today date := public.central_today();
  p record;
  t text;
  why text;
  fid uuid;
  owner_id uuid := public.ap_owner();
  n int := 0;
  ld record;   -- the matching Notion lead, if any
  same uuid;   -- the Shoot that already is this booking
  other date;  -- this deal's Shoot on another coming day
  nkey text;
  nid text;    -- that lead's id; null (never '') without one, so two bookings with no lead don't match
  hrs numeric;
  v_price numeric;
begin
  if not coalesce((select s.auto_book from settings s where s.id = 1), true) then return 0; end if;
  for p in
    select * from booking_proposals bp
     where bp.status = 'open' and bp.confidence = 'CONFIRMED' and bp.auto_booked_at is null and bp.auto_undone_at is null
       and bp.source in ('Messages', 'Agent', 'Deal Desk', 'Drop') and bp.kind_of = 'shoot'
     order by bp.day nulls last, bp.created_at
     limit 50
     for update skip locked
  loop
    t := public.ab_time(p.start_time);
    nkey := public.ab_name_key(p.client);
    select l.notion_id, l.job_value into ld from leads_mirror l
     where public.bp_nid(l.notion_id) = public.bp_nid(p.lead_notion_id) or public.ab_name_key(l.business) = nkey
     order by (public.bp_nid(l.notion_id) = public.bp_nid(p.lead_notion_id)) desc nulls last,
              (l.job_value is not null) desc, l.deal_date desc nulls last limit 1;
    nid := nullif(public.bp_nid(ld.notion_id), '');

    select s.id into same from shoots s left join shoot_leads sl on sl.shoot_id = s.id
     where s.day = p.day and s.status <> 'cancelled'
       and (public.bp_nid(sl.lead_notion_id) = nid
            or (length(nkey) >= 4 and position(nkey in public.ab_name_key(s.title)) > 0))
     order by s.created_at limit 1;
    if same is not null then
      update booking_proposals set status = 'booked', shoot_id = same, decided_at = now(), auto_skip = null where id = p.id;
      continue;
    end if;
    select min(s.day) into other from shoots s join shoot_leads sl on sl.shoot_id = s.id
     where s.day >= today and s.day <> p.day and s.status in ('scheduled', 'tentative')
       and public.bp_nid(sl.lead_notion_id) = nid;

    why := case
      when p.day is null then 'No date'
      when p.day < today then 'Date has passed'
      when p.day > today + 400 then 'Date too far out'
      when p.day = today and (t is null or public.shoot_start_at(p.day, t) <= now()) then 'Today, time gone or not set'
      when ld.notion_id is null and not public.ab_known_client(p.client) then 'Client not in Slate yet'
      when other is not null then 'This deal is already on ' || to_char(other, 'Dy Mon FMDD')
      -- Same first name that day: maybe the same person, so it waits.
      when exists (select 1 from shoots s where s.day = p.day and s.status <> 'cancelled'
                     and lower(s.title) like '%' || public.bp_key(p.client) || '%') then 'Already on the schedule that day'
      when exists (select 1 from sales_finalizations f where f.day >= today and f.status <> 'error' and f.cancel_at is null
                     and ((f.day = p.day and public.bp_key(f.business) = public.bp_key(p.client))
                          or public.bp_nid(f.lead_notion_id) = nid)) then 'Already being added'
    end;
    if why is not null then
      update booking_proposals set auto_skip = why where id = p.id and auto_skip is distinct from why;
      continue;
    end if;
    v_price := coalesce(p.price, ld.job_value, 0);
    select s.est_hours into hrs from shoots s
     where s.est_hours > 0 and s.status <> 'cancelled' and lower(s.title) like '%' || public.bp_key(p.client) || '%'
     order by s.day desc limit 1;
    hrs := coalesce(hrs, case
      when p.kind ilike '%headshot%' then 1
      when p.kind ~* '(event|wedding|live|nikah|walima|conference|gala)' then 4
      else 2 end);
    insert into sales_finalizations (lead_notion_id, business, service, day, start_time, hours, place, crew, price, deposit, note, auto, created_by)
    values (ld.notion_id, p.client, nullif(left(trim(coalesce(p.kind, '')), 60), ''), p.day, t, least(hrs, 24), p.place, '{}',
            v_price, least(coalesce(p.deposit, round(v_price * 0.5, 2)), v_price),
            left(concat_ws(' · ', 'Auto-booked from ' || p.source || coalesce(' (' || p.who || ')', ''),
                           case when t is null then 'Time TBD' end,
                           case when v_price = 0 then 'Price not set: no quote on the lead' end,
                           -- The client's words, without any $ (crew can read a Shoot's notes in Notion).
                           case when p.quote is not null then '"' || left(public.agent_nomoney(p.quote), 200) || '"' end), 1000),
            true, null)
    returning id into fid;
    update booking_proposals set status = 'added', finalization_id = fid, auto_booked_at = now(), decided_at = now(), auto_skip = null
     where id = p.id;
    if owner_id is not null then
      perform public.notify(owner_id, 'deal', 'Added to schedule',
        concat_ws(' · ', 'From ' || p.source || ': ' || p.client, to_char(p.day, 'Dy Mon FMDD') || coalesce(' ' || p.start_time, ' time TBD'),
                  case when v_price = 0 then 'Set the price' else public.ap_usd(v_price) end,
                  'Undo on Home for 24 hours'), '?tab=home', 'autobook:' || p.id);
    end if;
    n := n + 1;
  end loop;
  if n > 0 then perform public.sales_desk_kick(); end if;
  return n;
end;
$$;
revoke execute on function public.auto_book_run() from public, anon, authenticated;
grant execute on function public.auto_book_run() to service_role;

do $$
begin
  -- Zuhayr 12/22 ("release go ... with auto-book off"): auto-book stays OFF. Confirmed tickets
  -- still wait on Schedule for his Confirm; turning it on later is the Autopilot switch.
  perform 1;
end $$;
