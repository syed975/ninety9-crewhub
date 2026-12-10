-- 0002_seed_owner.sql — the first two people. Run after 0001_core.sql.
-- Everyone else is added from the owner screen (or scripts/add-crew.sh).
insert into public.people (name, email, role, skills)
values
  ('Zuhayr Anees', 'syed@ninety9studios.com', 'owner', '{}'),
  ('Huzaifa', 'syedhuzaifa.nabeel@gmail.com', 'partner', '{Video,Photo,Editing,Graphic design}')
on conflict do nothing;

-- If either already signed in before this seed ran, link their auth accounts now.
update public.people p
   set auth_user_id = u.id
  from auth.users u
 where p.auth_user_id is null
   and lower(u.email) = lower(p.email);
