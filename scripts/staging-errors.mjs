// Server errors on STAGING during a window: API requests that got a 5xx (method, path, status,
// no query strings) and Postgres errors other than the app's own refusals (P0001 raises,
// 42501 permission denied, which the tests trigger on purpose). For the staging run's log, so
// a flaky "status of 500" in the browser can be traced to the request and the database error.
//   SUPABASE_ACCESS_TOKEN=... node scripts/staging-errors.mjs --since 2026-12-11T05:00:00Z [--until ...]
// Staging only (same ref lock as seed-staging.mjs). Read-only. Never fails the job.
const STAGING = 'jvwzybnmdsnmrefdjaaj';
const args = process.argv.slice(2);
const arg = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
if (process.env.CREWHUB_ONLY && process.env.CREWHUB_ONLY !== 'staging') { console.error('staging only'); process.exit(0); }
const token = process.env.SUPABASE_ACCESS_TOKEN;
if (!token) { console.log('No SUPABASE_ACCESS_TOKEN: skipped.'); process.exit(0); }
const since = new Date(arg('--since') ?? Date.now() - 3600_000);
const until = new Date(arg('--until') ?? Date.now());

async function logs(sql) {
  const q = new URLSearchParams({ sql, iso_timestamp_start: since.toISOString(), iso_timestamp_end: until.toISOString() });
  const res = await fetch(`https://api.supabase.com/v1/projects/${STAGING}/analytics/endpoints/logs.all?${q}`,
    { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(`HTTP ${res.status} ${JSON.stringify(body.error ?? body).slice(0, 200)}`);
  return body.result ?? [];
}
const at = (t) => new Date(typeof t === 'number' ? t / 1000 : t).toISOString().slice(11, 23);

console.log(`Staging server errors ${since.toISOString()} → ${until.toISOString()}`);
try {
  const rows = await logs(`select timestamp, request.method, request.path, response.status_code
    from edge_logs cross join unnest(metadata) as m cross join unnest(m.request) as request
    cross join unnest(m.response) as response
    where response.status_code >= 500 order by timestamp limit 100`);
  console.log(rows.length ? rows.map((r) => `  ${at(r.timestamp)} ${r.status_code} ${r.method} ${r.path}`).join('\n') : '  API: no 5xx');
} catch (e) { console.log(`  API logs unavailable: ${e.message}`); }
try {
  const rows = await logs(`select timestamp, parsed.error_severity, parsed.sql_state_code, event_message
    from postgres_logs cross join unnest(metadata) as m cross join unnest(m.parsed) as parsed
    where parsed.error_severity in ('ERROR', 'FATAL', 'PANIC')
      and parsed.sql_state_code not in ('P0001', '42501')
    order by timestamp limit 60`);
  console.log(rows.length ? rows.map((r) => `  ${at(r.timestamp)} ${r.error_severity} ${r.sql_state_code} ${String(r.event_message).slice(0, 240)}`).join('\n') : '  Postgres: no errors');
} catch (e) { console.log(`  Postgres logs unavailable: ${e.message}`); }
