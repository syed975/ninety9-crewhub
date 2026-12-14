-- 0058_autobook_fill.sql — auto-book fills the deal from what Slate knows (Zuhayr 12/12: "just make it work").
-- 0054 sent every auto-booked shoot to Notion at $0 and a 2-hour placeholder. Now:
--   * lead: the Notion lead whose business is the same full name (0055 key) is linked;
--   * price: that lead's quote (job_value); deposit 50% of it (Prices.md). No quote → $0 and
--     "Set the price" in the alert and the note;
--   * length: this client's last shoot length, else 1 h headshots, 4 h events, 2 h otherwise.
-- Everything else in auto_book_run() is unchanged. Safe to run twice: create or replace only.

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
  ld record;   -- the matching Notion lead (full-name match), if any
  hrs numeric;
  price numeric;
begin
  if not coalesce((select s.auto_book from settings s where s.id = 1), true) then return 0; end if;
  for p in
    select * from booking_proposals bp
     where bp.status = 'open' and bp.confidence = 'CONFIRMED' and bp.auto_booked_at is null and bp.auto_undone_at is null
     order by bp.day nulls last, bp.created_at
     limit 50
     for update skip locked
  loop
    t := public.ab_time(p.start_time);
    why := case
      when p.day is null then 'No date'
      when p.day < today then 'Date has passed'
      when p.day > today + 400 then 'Date too far out'
      when p.day = today and (t is null or public.shoot_start_at(p.day, t) <= now()) then 'Today, time gone or not set'
      when not public.ab_known_client(p.client) then 'Client not in Slate yet'
      when exists (select 1 from shoots s where s.day = p.day and s.status <> 'cancelled'
                     and lower(s.title) like '%' || public.bp_key(p.client) || '%') then 'Already on the schedule that day'
      when exists (select 1 from sales_finalizations f where f.day = p.day and f.status <> 'error' and f.cancel_at is null
                     and public.bp_key(f.business) = public.bp_key(p.client)) then 'Already being added'
    end;
    if why is not null then
      update booking_proposals set auto_skip = why where id = p.id and auto_skip is distinct from why;
      continue;
    end if;
    -- F40: fill the deal from what Slate already knows instead of $0 / 2 h placeholders.
    select l.notion_id, l.job_value into ld from leads_mirror l
     where public.ab_name_key(l.business) = public.ab_name_key(p.client)
     order by (l.job_value is not null) desc, l.deal_date desc nulls last limit 1;
    price := coalesce(ld.job_value, 0);
    -- Length: this client's last shoot length, else a default by kind of shoot.
    select s.est_hours into hrs from shoots s
     where s.est_hours > 0 and s.status <> 'cancelled' and lower(s.title) like '%' || public.bp_key(p.client) || '%'
     order by s.day desc limit 1;
    hrs := coalesce(hrs, case
      when p.kind ilike '%headshot%' then 1
      when p.kind ~* '(event|wedding|live|nikah|walima|conference|gala)' then 4
      else 2 end);
    insert into sales_finalizations (lead_notion_id, business, service, day, start_time, hours, place, crew, price, deposit, note, auto, created_by)
    values (ld.notion_id, p.client, nullif(left(trim(coalesce(p.kind, '')), 60), ''), p.day, t, least(hrs, 24), p.place, '{}',
            price, round(price * 0.5, 2),  -- Prices.md: 50% deposit holds the date
            left(concat_ws(' · ', 'Auto-booked from ' || p.source || coalesce(' (' || p.who || ')', ''),
                           case when t is null then 'Time TBD' end,
                           case when ld.job_value is null then 'Price not set: no quote on the lead' end,
                           case when p.quote is not null then '"' || left(p.quote, 200) || '"' end), 1000),
            true, null)
    returning id into fid;
    update booking_proposals set status = 'added', finalization_id = fid, auto_booked_at = now(), decided_at = now(), auto_skip = null
     where id = p.id;
    if owner_id is not null then
      perform public.notify(owner_id, 'deal', 'Added to schedule',
        concat_ws(' · ', 'From ' || p.source || ': ' || p.client, to_char(p.day, 'Dy Mon FMDD') || coalesce(' ' || p.start_time, ' time TBD'),
                  case when ld.job_value is null then 'Set the price' else '$' || ld.job_value::text end,
                  'Undo on Home for 24 hours'), '?tab=home', 'autobook:' || p.id);
    end if;
    n := n + 1;
  end loop;
  if n > 0 then perform public.sales_desk_kick(); end if;
  return n;
end;
$$;
