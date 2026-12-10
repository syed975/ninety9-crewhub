-- 0014_claim_alerts.sql — tell Zuhayr when someone claims a name, and tell the claimant
-- when it's decided.
--
--   * name_claims.alerted_at: when Zuhayr was told about a new pending claim (Slack DM +
--     Web Push). Set by the claim-alerts step (_shared/claim_alerts.ts), service role only.
--   * name_claims.decided_alerted_at: when the claimant was told about the decision
--     (Web Push on approval, if they have a subscription). Same writer.
--   * Claims that already exist when this runs are marked as told, except pending ones:
--     those are exactly the ones Zuhayr hasn't seen yet, so he gets them on the next run.
--   * Instant alerts: a new claim or a decision calls the claim-alerts function through
--     pg_net (same call_crewhub_function() as the 5-minute schedule, 0008). If that call
--     can't be made, nothing breaks: the 5-minute sync sends the alert instead.
--
-- No new tables. RLS and grants on name_claims are unchanged (0012): owner reads all,
-- the claimant reads only their own, nobody writes directly. Safe to run twice.

-- ---------------------------------------------------------------- columns

do $$
begin
  -- Backfill only when the column is first added, so a second run doesn't mark new
  -- claims as already told.
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'name_claims' and column_name = 'alerted_at') then
    alter table public.name_claims add column alerted_at timestamptz;
    update public.name_claims set alerted_at = created_at where status <> 'pending';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'name_claims' and column_name = 'decided_alerted_at') then
    alter table public.name_claims add column decided_alerted_at timestamptz;
    update public.name_claims set decided_alerted_at = coalesce(decided_at, created_at) where status <> 'pending';
  end if;
end $$;

-- The 5-minute sweep looks for claims nobody has been told about.
create index if not exists name_claims_to_alert on public.name_claims (created_at)
  where alerted_at is null or decided_alerted_at is null;

-- ---------------------------------------------------------------- instant alert

-- After a claim is made or decided, ask the claim-alerts function to send the alert now.
-- pg_net queues the request and sends it after this transaction commits (nothing is sent
-- if it rolls back). Any error here is swallowed: a claim must never fail because of an alert.
create or replace function public.name_claims_alert_now() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform public.call_crewhub_function('claim-alerts');
  exception when others then
    null; -- the 5-minute sync picks it up
  end;
  return null;
end;
$$;
revoke execute on function public.name_claims_alert_now() from public, anon, authenticated;

drop trigger if exists name_claims_alert_now on public.name_claims;
create trigger name_claims_alert_now after insert or update of status on public.name_claims
  for each row execute function public.name_claims_alert_now();
