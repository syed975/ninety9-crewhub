-- 0027_search.sql — global search (magnifier in the top bar, Cmd/Ctrl+K on a laptop).
--
--   * search_all(q, lim): one call, results grouped: shoots, people, jobs, edits, resources,
--     inbox, and for leads quotes, booking intake and office. At most `lim` (default 8, max 20)
--     per group.
--   * SECURITY INVOKER: every table is read with the caller's own permissions, so RLS decides
--     which rows can come back. On top of that:
--       - crew match and see shoot/job/edit titles by the public rule (public_title(), 0020):
--         a private client's name is never matched or returned to them, and no place for a
--         private client's shoot they aren't on;
--       - people come from team_cards() (0023): public card fields only, no contact details, no pay;
--       - no money column is ever read: no rates, no hours_pay, no quote or draft prices,
--         no decision dollar amounts, nothing from booking_intake_private;
--       - quotes only for the owner and a partner with partner_money (RLS on quotes, 0024);
--         booking intake only for owner and partner; office only for the owner.
--       - no signed-in person (anon, service_role): nothing.
--   * pg_trgm: turned on if the database has it. Then a term of 4+ letters also matches a close
--     spelling (word_similarity); without it, plain ilike. Safe to run twice.
--
-- No new tables. Staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- pg_trgm (if available)

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_trgm')
     and exists (select 1 from pg_available_extensions where name = 'pg_trgm') then
    begin
      execute 'create schema if not exists extensions';
      execute 'create extension if not exists pg_trgm with schema extensions';
    exception when others then
      raise notice 'pg_trgm not turned on (%); search uses ilike only', sqlerrm;
    end;
  end if;
end;
$$;

-- ---------------------------------------------------------------- matching helpers

-- True when every term is in hay (case-insensitive). With pg_trgm, a term of 4+ letters
-- also counts when a close spelling is in hay. Terms are plain text; % and _ are escaped here.
do $$
declare
  trgm_schema text := (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
                        where e.extname = 'pg_trgm');
  fuzzy text := '';
begin
  if trgm_schema is not null then
    fuzzy := format(' or (length(t) >= 4 and %I.word_similarity(t, hay) >= 0.6)', trgm_schema);
  end if;
  execute format($f$
    create or replace function public.search_hit(hay text, terms text[]) returns boolean
    language sql stable set search_path = public as $b$
      select hay is not null and cardinality(terms) > 0 and coalesce(bool_and(
               hay ilike '%%' || replace(replace(replace(t, '\', '\\'), '%%', '\%%'), '_', '\_') || '%%' %s), false)
        from unnest(terms) t;
    $b$;$f$, fuzzy);
end;
$$;

-- Sort order inside a group: 0 starts with the whole query, 1 has it as a word start, 2 has it, 3 other.
create or replace function public.search_rank(hay text, q text) returns int
language sql immutable set search_path = public as $$
  select case
    when hay is null then 3
    when lower(hay) like lower(q) || '%' then 0
    when position(' ' || lower(q) in ' ' || lower(hay)) > 0 then 1
    when position(lower(q) in lower(hay)) > 0 then 2
    else 3 end;
$$;

-- ---------------------------------------------------------------- search_all

create or replace function public.search_all(q text, lim int default 8)
returns table (grp text, ref text, title text, sub text, tab text, section text, shoot_id uuid, person_id uuid, rank int)
language plpgsql stable security invoker set search_path = public as $$
#variable_conflict use_column
declare
  me    uuid := public.my_person_id();
  lead  boolean := public.is_lead();
  owner boolean := public.is_owner();
  qq    text := left(regexp_replace(trim(coalesce(q, '')), '\s+', ' ', 'g'), 80);
  terms text[];
  n     int := least(greatest(coalesce(lim, 8), 1), 20);
  day_fmt constant text := 'Dy, Mon FMDD';
begin
  -- Not signed in as a linked person, or too short to mean anything: nothing.
  if me is null or length(qq) < 2 then return; end if;
  terms := (select array_agg(w) from (select w from unnest(string_to_array(lower(qq), ' ')) w where w <> '' limit 5) x);

  -- Shoots. RLS: crew read shoots they're on or that have an open job (never tentative).
  -- Crew see and match the public title only; place only when allowed (same rule as shoot_page).
  return query
  select 'shoots', x.id::text, x.vt, concat_ws(' · ', to_char(x.day, day_fmt), x.start_time, x.vp, x.vc),
         'shoots', null::text, x.id, null::uuid, public.search_rank(x.vt, qq)
    from (select s.id, s.day, s.start_time,
                 case when lead then s.title else public.public_title(s.title, public.shoot_is_private(s.id), s.kind) end as vt,
                 case when lead or public.holds_shoot(s.id) or not public.shoot_is_private(s.id) then s.place end as vp,
                 case when lead then c.name end as vc,
                 s.kind
            from shoots s left join clients c on c.id = s.client_id
           where s.status <> 'cancelled') x
   where public.search_hit(concat_ws(' ', x.vt, x.vp, x.vc, x.kind), terms)
   order by 9, abs(coalesce(x.day, public.central_today()) - public.central_today()), x.day
   limit n;

  -- People: public team card fields for everyone (team_cards, 0023). Never contact details or pay.
  return query
  select 'people', tc.id::text, tc.name,
         nullif(concat_ws(' · ', case tc.role when 'owner' then 'Owner' when 'partner' then 'Partner' end,
                          nullif(array_to_string(tc.skills[1:4], ', '), ''), tc.level), ''),
         'team', null::text, null::uuid, tc.id, public.search_rank(tc.name, qq)
    from public.team_cards() tc
   where public.search_hit(concat_ws(' ', tc.name, array_to_string(tc.skills, ' '), tc.level, tc.role_note), terms)
   order by 9, tc.name
   limit n;

  -- Jobs open to grab (current ones, like Hub). One row per job (shoot part first).
  -- Crew: public title, no client name, private place hidden.
  return query
  select 'jobs', y.id::text, y.vt,
         concat_ws(' · ', y.parts, coalesce(to_char(y.d, day_fmt), 'No date yet'), y.vc),
         case when y.shoot_id is null then 'hub' else 'shoots' end,
         case when y.shoot_id is null then 'jobs' end,
         y.shoot_id, null::uuid, public.search_rank(y.vt, qq)
    from (select distinct on (t.group_id) t.id, t.shoot_id, coalesce(t.day, t.due) as d,
                 case when lead then t.title
                      else public.public_title(t.title,
                             coalesce(c.private, false) or (t.shoot_id is not null and public.shoot_is_private(t.shoot_id)),
                             t.kind) end as vt,
                 case when lead then c.name end as vc,
                 (select string_agg(distinct initcap(t2.part), ' + ') from tickets t2
                   where t2.group_id = t.group_id and t2.status = 'open') as parts,
                 t.kind
            from tickets t left join clients c on c.id = t.client_id
           where t.status = 'open' and public.is_current(t)
           order by t.group_id, case t.part when 'shoot' then 0 when 'edit' then 1 else 2 end) y
   where public.search_hit(concat_ws(' ', y.vt, y.vc, y.kind, y.parts), terms)
   order by 9, y.d nulls last
   limit n;

  -- Edits. RLS: crew their own, partner everyone but Zuhayr, owner all.
  -- Crew: public title and no private client name.
  return query
  select 'edits', z.id::text, z.vt, concat_ws(' · ', z.status, 'due ' || to_char(z.due, day_fmt), z.vc, z.who),
         case when z.person_id = me then 'edits' else 'creative' end,
         case when z.person_id = me then null else 'queue' end,
         null::uuid, null::uuid, public.search_rank(z.vt, qq)
    from (select e.id, e.status, e.due, e.person_id,
                 case when lead then e.project
                      else public.public_title(e.project, exists (select 1 from clients c where c.private and c.name = e.client_name), null::text) end as vt,
                 case when lead or not exists (select 1 from clients c where c.private and c.name = e.client_name)
                      then e.client_name end as vc,
                 case when lead and e.person_id <> me then (select split_part(p.name, ' ', 1) from people p where p.id = e.person_id) end as who
            from edits e) z
   where public.search_hit(concat_ws(' ', z.vt, z.vc, z.who), terms)
   order by 9, (z.status = 'Delivered'), z.due nulls last
   limit n;

  -- Resources: everyone signed in reads them (0023).
  return query
  select 'resources', r.id::text, r.title, r.category, 'resources', null::text, null::uuid, null::uuid,
         public.search_rank(r.title, qq)
    from resources r
   where public.search_hit(concat_ws(' ', r.title, r.category, r.body), terms)
   order by 9, r.pinned desc, r.sort, r.title
   limit n;

  -- Inbox: your own notifications only (RLS). Taps open what the notification links to.
  return query
  select 'inbox', nt.id::text, nt.title, concat_ws(' · ', to_char(nt.created_at at time zone 'America/Chicago', day_fmt), left(nt.body, 80)),
         coalesce(substring(nt.link from 'tab=([a-z][a-z0-9_]*)'), 'inbox'),
         substring(nt.link from 'section=([a-z0-9_-]+)'),
         null::uuid, null::uuid, public.search_rank(nt.title, qq)
    from notifications nt
   where nt.person_id = me and public.search_hit(concat_ws(' ', nt.title, nt.body), terms)
   order by 9, nt.created_at desc
   limit n;

  if not lead then return; end if;

  -- Quotes and shoot drafts. RLS: owner, and partner only with partner_money. No prices.
  return query
  select 'quotes', qt.ref, qt.vt, qt.sub, 'quote', qt.sec, null::uuid, null::uuid, public.search_rank(qt.vt, qq)
    from (select qo.id::text as ref, coalesce(nullif(qo.lead, ''), 'Quote') as vt,
                 concat_ws(' · ', 'Quote', to_char(qo.created_at at time zone 'America/Chicago', day_fmt), qo.picked) as sub,
                 'saved' as sec, concat_ws(' ', qo.lead, qo.picked, qo.message) as hay, qo.created_at as at
            from quotes qo
          union all
          select b.id::text, b.title,
                 concat_ws(' · ', 'Shoot draft', initcap(b.status), to_char(b.day, day_fmt), b.client),
                 'drafts', concat_ws(' ', b.title, b.client, b.kind, b.place), b.created_at
            from quote_bookings b) qt
   where public.search_hit(qt.hay, terms)
   order by 9, qt.at desc
   limit n;

  -- Booking intake. RLS: owner and partner. booking_intake_private (budgets, contacts) is never read.
  return query
  select 'booking', bi.notion_id, coalesce(nullif(bi.business, ''), nullif(bi.client, ''), 'Booking request'),
         concat_ws(' · ', bi.service, to_char(bi.day, day_fmt), bi.status),
         'booking', null::text, null::uuid, null::uuid,
         public.search_rank(coalesce(bi.business, bi.client), qq)
    from booking_intake bi
   where public.search_hit(concat_ws(' ', bi.client, bi.business, bi.service, bi.location, bi.what_for, bi.status), terms)
   order by 9, bi.submitted_at desc nulls last
   limit n;

  if not owner then return; end if;

  -- Office: decisions waiting, open handoffs and Zuhayr's tasks from the brain snapshot.
  -- RLS: owner only. Decision dollar amounts are not returned.
  return query
  select 'office', o.ref, o.vt, o.sub, 'office', o.sec, null::uuid, null::uuid, public.search_rank(o.vt, qq)
    from (select 'decision:' || (d->>'key') as ref, d->>'text' as vt, 'Decision waiting' as sub, 'decisions' as sec, 1 as ord
            from brain_snapshot bs, jsonb_array_elements(case when jsonb_typeof(bs.data->'decisions') = 'array' then bs.data->'decisions' else '[]' end) d
          union all
          select 'handoff:' || (hd->>'key'), hd->>'title',
                 concat_ws(' · ', 'Handoff', 'to ' || (hd->>'to'), hd->>'status'), 'handoffs', 2
            from brain_snapshot bs, jsonb_array_elements(case when jsonb_typeof(bs.data->'handoffs') = 'array' then bs.data->'handoffs' else '[]' end) hd
          union all
          select 'task:' || (tk->>'key'), tk->>'title', concat_ws(' · ', 'Task', 'due ' || (tk->>'due')), 'today', 3
            from brain_snapshot bs, jsonb_array_elements(case when jsonb_typeof(bs.data->'tasks'->'zuhayr') = 'array' then bs.data->'tasks'->'zuhayr' else '[]' end) tk) o
   where o.vt is not null and public.search_hit(o.vt, terms)
   order by 9, o.ord
   limit n;
end;
$$;

revoke execute on function public.search_hit(text, text[]), public.search_rank(text, text), public.search_all(text, int) from public, anon;
grant execute on function public.search_hit(text, text[]), public.search_rank(text, text), public.search_all(text, int) to authenticated, service_role;
