-- 0060_scanner_said.sql — read CONFIRMED / REQUEST from the booking scanner's "said" line.
-- The Messages/WhatsApp scanner writes rows like {"said": "CONFIRMED: see you Sat at 5 ..."}
-- with no confidence field, so 0054's bp_confidence() saw nothing and auto-book never fired.
-- Now: confidence, status or kind first (unchanged), else the word "said" starts with.
-- Safe to run twice: create or replace only.
create or replace function public.bp_confidence(x jsonb) returns text
language sql immutable set search_path = public as $$
  select case
    when w in ('CONFIRMED', 'CONFIRM', 'BOOKED') then 'CONFIRMED'
    when w in ('REQUEST', 'REQUESTED', 'ASK') then 'REQUEST'
  end
  from (select upper(trim(coalesce(
                 nullif(trim(coalesce(x ->> 'confidence', x ->> 'status', x ->> 'kind', '')), ''),
                 substring(coalesce(x ->> 'said', '') from '^\s*([A-Za-z]+)\s*:'),
                 ''))) as w) s;
$$;
revoke execute on function public.bp_confidence(jsonb) from public, anon, authenticated;
grant execute on function public.bp_confidence(jsonb) to service_role;
