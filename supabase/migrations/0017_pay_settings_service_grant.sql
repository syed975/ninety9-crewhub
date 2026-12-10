-- 0017_pay_settings_service_grant.sql — server functions (service_role) can read and write
-- pay_settings, like every other table (0003). RLS for signed-in users is unchanged. Safe to run twice.
grant select, insert, update, delete on public.pay_settings to service_role;
