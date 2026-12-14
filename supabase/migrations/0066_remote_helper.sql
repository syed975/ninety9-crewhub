-- 0066_remote_helper.sql — cockpit presses wait for the hourly "Slate Remote helper" chat (F54).
-- A Claude Code task started by the API can't start, pause or resume other scheduled tasks, so
-- remote-fire now marks presses picked with no run link and the helper (a scheduled chat with the
-- scheduling tools) does them from .tools/state/remote-queue.json. The step line says so plainly.
-- Safe to run twice: create or replace only.
create or replace function public.remote_fired(cmd uuid, ok boolean, session_url text default null, error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if ok then
    update remote_commands c set status = 'picked', picked_at = now(),
           session_url = case when remote_fired.session_url ~ '^https://' then left(remote_fired.session_url, 300) end,
           steps = c.steps || case when remote_fired.session_url ~ '^https://' then '["Runner started"]'::jsonb
                                   else '["Queued for the Remote helper (runs within the hour)"]'::jsonb end
     where c.id = cmd and c.status = 'queued';
  else
    update remote_commands c set status = 'failed', done_at = now(), error = left(coalesce(remote_fired.error, 'The runner did not start.'), 500)
     where c.id = cmd and c.status = 'queued';
  end if;
end;
$$;
revoke execute on function public.remote_fired(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.remote_fired(uuid, boolean, text, text) to service_role;
