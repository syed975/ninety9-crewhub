-- 0003_grants.sql — table privileges for signed-in users.
--
-- Our Supabase projects do NOT auto-grant API access to new tables (chosen at setup),
-- so every table needs an explicit grant. Grants only open the door; row-level
-- security (0001_core.sql) still decides which rows each person can see or change.
-- Signed-out users (anon) get nothing. Safe to run twice.

grant usage on schema public to authenticated, service_role;

grant select, insert, update, delete on public.people    to authenticated;
grant select, insert, update, delete on public.invites   to authenticated;
grant select, insert, update, delete on public.pay_rates to authenticated;
grant select, update                 on public.settings  to authenticated;
grant select                         on public.audit_log to authenticated;

-- Server jobs (Edge Functions with the service role) bypass RLS by design.
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
