-- 0040_delivery_flow.sql — Delivery flow polish (F22, 12/11). No new tables.
--
--   * mega_last_run_at(): when the MEGA worker last ran. Any signed-in member, so crew see
--     "Folder is being made, check back in a few minutes. MEGA last ran 12m ago" instead of a
--     dead link. Only the time: mega_runs itself (messages, memory) stays owner-only.
--   * mark_delivered(ticket, pick): the editor may pick the deliverable when the job title
--     doesn't say it (Photos / Short form / Long form / Graphics). Then that exact subfolder is
--     the link. Delivering again after "Needs changes" works now (0037 did nothing once
--     delivered_at was set): the edit goes back to In review as the next version and Zuhayr is
--     told "Delivered v2". The message opens Deliveries.
--   * edit_review(): "Needs changes" also clears tickets.delivered_at, so the Delivered button
--     is back on the editor's To edit. Approve with no link uses the link the editor delivered
--     (review_link) first, then the job's Delivery folder. Nothing client-facing is sent.
--
-- Access is not widened: crew still deliver only their own tickets; owner, or partner on
-- crew tickets. Safe to run twice. Run on staging first; supabase/tests/rls.sql must print RLS OK.

-- ---------------------------------------------------------------- last MEGA run (time only)

create or replace function public.mega_last_run_at()
returns timestamptz
language sql stable security definer set search_path = public as $$
  select case when public.my_person_id() is not null then (select max(r.started_at) from mega_runs r) end;
$$;
revoke execute on function public.mega_last_run_at() from public, anon;
grant execute on function public.mega_last_run_at() to authenticated, service_role;

-- ---------------------------------------------------------------- Delivered (with a pick, and again after changes)

-- The one-argument version (0037) is replaced; one function, so calls are never ambiguous.
drop function if exists public.mark_delivered(uuid);

create or replace function public.mark_delivered(ticket uuid, pick text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  t tickets%rowtype;
  slot text;
  l text;
  e edits%rowtype;
  o record;
  again boolean;
  v int := 1;
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into t from tickets where id = ticket for update;
  if not found or not (t.person_id = me or public.is_owner() or public.partner_sees_person(t.person_id)) then
    raise exception 'NOT_YOURS' using errcode = 'P0001';
  end if;
  if t.part = 'shoot' then raise exception 'NOT_EDIT' using errcode = 'P0001'; end if;
  if pick is not null and pick not in ('photos', 'short', 'long', 'graphics') then raise exception 'BAD_PICK' using errcode = 'P0001'; end if;
  -- The editor's pick wins; else the slot from the job's title and kind (0037).
  slot := coalesce(pick, public.delivery_slot(t.part, t.kind, t.title));
  select coalesce(case slot when 'photos' then s.photos_url when 'short' then s.short_url
                            when 'long' then s.long_url when 'graphics' then s.graphics_url end,
                  s.delivery_url, s.edits_url, s.folder_url)
    into l
    from (select st.status, st.photos_url, st.short_url, st.long_url, st.graphics_url, st.delivery_url, st.edits_url, st.folder_url
            from shoot_storage st where t.shoot_id is not null and st.shoot_id = t.shoot_id
          union all
          select js.status, js.photos_url, js.short_url, js.long_url, js.graphics_url, js.delivery_url, js.edits_url, js.folder_url
            from job_storage js where t.shoot_id is null and js.ticket_id = t.id) s
   where s.status = 'made'
   limit 1;
  if l is null then raise exception 'NO_FOLDER' using errcode = 'P0001'; end if;

  -- Delivering again: Zuhayr asked for changes, so an edit on this ticket is open again.
  again := exists (select 1 from edits x where x.ticket_id = t.id and x.status in ('Not started', 'In progress'));
  if t.delivered_at is not null and not again then return l; end if;

  update tickets set delivered_at = now() where id = t.id;
  update tickets set status = 'in_progress' where id = t.id and status = 'grabbed';
  -- Fill the edit: the Delivery link is the review link (same steps as edit_send_for_review,
  -- without its notification: one message below instead of two).
  for e in select * from edits where ticket_id = t.id and status in ('Not started', 'In progress') loop
    perform set_config('crewhub.edit_rpc', 'on', true);
    update edits set status = 'In review', review_link = l, changes_requested = false where id = e.id;
    perform set_config('crewhub.edit_rpc', '', true);
    insert into edit_reviews (edit_id, by_id, decision, link) values (e.id, me, 'sent', l);
    v := greatest(v, (select count(*)::int from edit_reviews r where r.edit_id = e.id and r.decision = 'sent'));
  end loop;
  for o in
    select p.id from people p
     where p.active and p.id <> me
       and (p.role = 'owner' or (p.role = 'partner' and t.person_id is not null
                                 and exists (select 1 from people x where x.id = t.person_id and x.role <> 'owner')))
  loop
    perform public.notify(o.id, 'delivered',
      'Delivered' || case when v > 1 then ' v' || v else '' end || ': ' || regexp_replace(t.title, '\s[–-]\s*edit$', '', 'i'),
      coalesce(public.first_name(t.person_id), 'Someone') || ': ' || l, '?tab=deliv', 'delivered:' || t.id || ':' || v);
  end loop;
  return l;
end;
$$;
revoke execute on function public.mark_delivered(uuid, text) from public, anon;
grant execute on function public.mark_delivered(uuid, text) to authenticated;

-- ---------------------------------------------------------------- review: changes reopen Delivered

-- Same as 0035, plus: approve with no link uses the delivered link (review_link) first, then
-- the job's Delivery folder; changes clear tickets.delivered_at (Delivered shows again).
create or replace function public.edit_review(edit uuid, decision text, note text default null, link text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := public.my_person_id();
  e edits%rowtype;
  n text := nullif(trim(coalesce(note, '')), '');
  l text := nullif(trim(coalesce(link, '')), '');
begin
  if me is null then raise exception 'NOT_INVITED' using errcode = 'P0001'; end if;
  select * into e from edits where id = edit for update;
  if not found or not (public.is_owner() or public.partner_sees_person(e.person_id)) then
    raise exception 'NOT_LEAD' using errcode = 'P0001';
  end if;
  if e.status <> 'In review' then raise exception 'BAD_STEP' using errcode = 'P0001'; end if;
  if decision = 'approved' then
    if l is null and public.review_link_ok(e.review_link) then l := e.review_link; end if;
    if l is null then
      l := (select coalesce(st.delivery_url, st.final_url) from tickets t join shoot_storage st on st.shoot_id = t.shoot_id
             where t.id = e.ticket_id and st.status = 'made');
    end if;
    if l is null then
      l := (select js.delivery_url from job_storage js where js.ticket_id = e.ticket_id and js.status = 'made');
    end if;
    if l is null or not public.review_link_ok(l) then raise exception 'BAD_LINK' using errcode = 'P0001'; end if;
    update edits set status = 'Delivered', mega_link = l, changes_requested = false where id = edit;
    update tickets set status = 'done' where id = e.ticket_id and status in ('grabbed', 'in_progress');
    insert into edit_reviews (edit_id, by_id, decision, note, link) values (edit, me, 'approved', left(n, 1000), l);
    if e.person_id <> me then
      perform public.notify(e.person_id, 'edit', e.project, 'Approved by ' || public.first_name(me) || '. Delivered.',
        '?tab=edits', 'edit:' || e.id);
    end if;
  elsif decision = 'changes' then
    if n is null then raise exception 'NOTE_NEEDED' using errcode = 'P0001'; end if;
    update edits set status = 'In progress', revisions = revisions + 1, changes_requested = true where id = edit;
    update tickets set delivered_at = null where id = e.ticket_id;
    insert into edit_reviews (edit_id, by_id, decision, note) values (edit, me, 'changes', left(n, 1000));
    if e.person_id <> me then
      perform public.notify(e.person_id, 'edit', 'Changes requested: ' || e.project,
        public.first_name(me) || ': ' || left(n, 240), '?tab=jobs', 'edit:' || e.id);
    end if;
  else
    raise exception 'BAD_DECISION' using errcode = 'P0001';
  end if;
end;
$$;
revoke execute on function public.edit_review(uuid, text, text, text) from public, anon;
grant execute on function public.edit_review(uuid, text, text, text) to authenticated, service_role;
