-- 0080 (F68): organize the nav. UI only: no tables, no policies, no money, nothing the server does.
--   - New "Sales" hub: Pipeline, Research, Sales desk and Clients move out of Office (which
--     had 11 pages). Office keeps Remote, Office, Autopilot, Job templates, Log, Settings.
--   - The posts page is called "Posts" (it was "Hub", next to "Crew hub").
-- A row changes only while it still has the value an earlier migration gave it, so anything
-- Zuhayr changed by hand in Settings stays. Safe to run twice.

update public.modules
   set config = config || jsonb_build_object('group', 'Sales')
 where key in ('pipeline', 'research', 'salesdesk', 'clients')
   and config ->> 'group' = 'Office';

update public.modules
   set label = 'Posts'
 where key = 'hub' and label = 'Hub';
