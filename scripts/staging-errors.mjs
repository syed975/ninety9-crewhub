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
  const res = await fetch(`https://api.supabase.com/v1/projects/${STAGING}/analytics/endpoints/logs?${q}`,
    { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) throw new Error(`HTTP ${res.status} ${JSON.stringify(body.error ?? body).slice(0, 200)}`);
  return body.result ?? [];
}
const at = (t) => new Date(typeof t === 'number' ? t / 1000 : t).toISOString().slice(11, 23);

console.log(`Staging server errors ${since.toISOString()} → ${until.toISOString()}`);
// The logs endpoint's sandbox allows plain selects only, so filter here.
const pathOf = (u) => { try { return new URL(u).pathname; } catch { return String(u).split('?')[0]; } };
try {
  const rows = await logs(`select timestamp, event_message from edge_logs order by timestamp limit 5000`);
  const bad = rows.map((r) => ({ t: r.timestamp, m: String(r.event_message).split(' | ') }))
    .filter((r) => /^5\d\d$/.test(r.m[1] ?? ''));
  console.log(bad.length ? bad.slice(0, 100).map((r) => `  ${at(r.t)} ${r.m[1]} ${r.m[0]} ${pathOf(r.m[r.m.length - 1])}`).join('\n') : `  API: no 5xx in ${rows.length} requests`);
} catch (e) { console.log(`  API logs unavailable: ${e.message}`); }
try {
  const rows = await logs(`select timestamp, event_message from postgres_logs order by timestamp limit 5000`);
  // Leave out the app's own refusals (raise 'SOME_CODE') and permission errors the tests cause.
  const bad = rows.filter((r) => /^(ERROR|FATAL|PANIC):/.test(r.event_message)
    && !/^ERROR:\s+[A-Z_]{4,}$|permission denied|violates row-level security/.test(r.event_message));
  console.log(bad.length ? bad.slice(0, 60).map((r) => `  ${at(r.timestamp)} ${String(r.event_message).slice(0, 240)}`).join('\n') : `  Postgres: no errors in ${rows.length} lines`);
} catch (e) { console.log(`  Postgres logs unavailable: ${e.message}`); }
