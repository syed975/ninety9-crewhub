// What the STAGING database is busy with (for the staging run's log when a step fails): every
// session that isn't idle, oldest first: state, wait, how long, and the first 100 characters
// of its query. Read-only. Staging only. Never fails the job.
//   SUPABASE_ACCESS_TOKEN=... node scripts/staging-activity.mjs
const STAGING = 'jvwzybnmdsnmrefdjaaj';
const token = process.env.SUPABASE_ACCESS_TOKEN;
if (!token) { console.log('No SUPABASE_ACCESS_TOKEN: skipped.'); process.exit(0); }
const query = `select pid, usename, application_name as app, state, wait_event_type || ':' || wait_event as wait,
    round(extract(epoch from now() - coalesce(xact_start, query_start)))::int as secs,
    left(regexp_replace(query, '\\s+', ' ', 'g'), 100) as q
  from pg_stat_activity
 where pid <> pg_backend_pid() and state is not null and state <> 'idle' and backend_type = 'client backend'
 order by secs desc limit 25`;
try {
  const res = await fetch(`https://api.supabase.com/v1/projects/${STAGING}/database/query`, {
    method: 'POST', signal: AbortSignal.timeout(60_000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
  });
  const text = await res.text();
  if (!res.ok) { console.log(`Staging activity: HTTP ${res.status} ${text.slice(0, 120)}`); process.exit(0); }
  const rows = JSON.parse(text);
  console.log(`Staging sessions not idle: ${rows.length}`);
  for (const r of rows) console.log(`  ${String(r.secs).padStart(6)}s ${r.state} ${r.wait ?? '-'} ${r.usename}/${r.app || '-'} pid ${r.pid}: ${r.q}`);
} catch (e) { console.log(`Staging activity: ${e.message}`); }
