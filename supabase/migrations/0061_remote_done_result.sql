-- 0061_remote_done_result.sql — Remote buttons saved an empty result.
-- In 0052's remote_done(), a bare "result" inside the UPDATE means the table column (still empty
-- while the run is going), not the parameter, so every run was stored with ''. Qualify it.
-- Same for "ok" and "run" to be safe. Safe to run twice: create or replace only.
create or replace function public.remote_done(run uuid, ok boolean, result text, detail jsonb default null)
returns void
language sql security definer set search_path = public as $$
  update remote_runs
     set status = case when remote_done.ok then 'ok' else 'error' end,
         result = left(coalesce(remote_done.result, ''), 500),
         detail = coalesce(remote_done.detail, remote_runs.detail), done_at = now()
   where id = remote_done.run and status = 'running';
$$;
revoke execute on function public.remote_done(uuid, boolean, text, jsonb) from public, anon, authenticated;
grant execute on function public.remote_done(uuid, boolean, text, jsonb) to service_role;
