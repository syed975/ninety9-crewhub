#!/usr/bin/env bash
# Owner Home speed check (F31). Throwaway local Postgres: every migration, the prod-like day
# (supabase/tests/local/prod_like.sql), then a heavy year of data (heavy.sql). Times each
# Home / Office call as the owner (best of 5) and fails if any takes over LIMIT_MS (default 1000).
#
#   scripts/perf-home.sh                 # uses PG_BIN (default /usr/lib/postgresql/16/bin)
#   LIMIT_MS=300 scripts/perf-home.sh    # stricter
#   SCALE=5 scripts/perf-home.sh         # heavy data loaded 5 times (~10,000 tickets, 250,000 sync_log rows)
#
# Local only, no keys. Staging is slower than a laptop; keep local numbers well under the limit.
set -euo pipefail
cd "$(dirname "$0")/.."
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
PORT=${PORT:-5497}
LIMIT_MS=${LIMIT_MS:-1000}
SCALE=${SCALE:-1}
DIR=$(mktemp -d)
RUN_AS=()
if [ "$(id -u)" = 0 ]; then id postgres >/dev/null 2>&1 || useradd -m postgres; chown postgres "$DIR"; RUN_AS=(su postgres -c); fi
run() { if [ ${#RUN_AS[@]} -gt 0 ]; then "${RUN_AS[@]}" "$*"; else bash -c "$*"; fi; }

run "$PG_BIN/initdb -D $DIR/data -A trust -U postgres" >/dev/null
run "$PG_BIN/pg_ctl -D $DIR/data -o '-p $PORT -k $DIR' -l $DIR/log -w start" >/dev/null
trap 'run "$PG_BIN/pg_ctl -D $DIR/data -m immediate stop" >/dev/null 2>&1 || true; rm -rf "$DIR"' EXIT
PSQL=(psql -h "$DIR" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

"${PSQL[@]}" -c 'alter database postgres set search_path = "$user", public, extensions' >/dev/null
"${PSQL[@]}" -f supabase/tests/local/stubs.sql >/dev/null 2>&1
for f in supabase/migrations/*.sql; do
  sed -E '/^create extension if not exists pg_(net|cron)/d' "$f" | "${PSQL[@]}" >/dev/null 2>"$DIR/err" \
    || { echo "FAIL: $f"; cat "$DIR/err"; exit 1; }
done
"${PSQL[@]}" -f supabase/tests/local/prod_like.sql >/dev/null
for _ in $(seq 1 "$SCALE"); do "${PSQL[@]}" -f supabase/tests/local/heavy.sql >/dev/null; done
"${PSQL[@]}" -f supabase/tests/local/heavy_pipeline.sql >/dev/null  # shoot ↔ lead links, stage history (F39)
echo "migrations + prod-like + heavy data x$SCALE loaded ($("${PSQL[@]}" -At -c 'select count(*) from public.tickets') tickets)"

out=$("${PSQL[@]}" -f supabase/tests/local/perf_home.sql 2>&1) || { echo "$out"; exit 1; }
lines=$(echo "$out" | sed -n 's/^.*NOTICE:  perf //p')
[ -n "$lines" ] || { echo "$out"; echo 'FAIL: no timings'; exit 1; }
echo "call                 role     ms"
echo "$lines"
slow=$(echo "$lines" | awk -v lim="$LIMIT_MS" '$3 !~ /^[0-9.]+$/ || $3 + 0 > lim + 0')  # F69: "err:..." fails too
if [ -n "$slow" ]; then echo "FAIL: over ${LIMIT_MS} ms:"; echo "$slow"; exit 1; fi
echo "PERF OK (all under ${LIMIT_MS} ms)"
