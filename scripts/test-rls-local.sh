#!/usr/bin/env bash
# Run every migration TWICE (proves "safe to run twice") on a throwaway local Postgres,
# then supabase/tests/rls.sql, and check it prints "RLS OK". No keys, no Supabase project.
#
#   scripts/test-rls-local.sh                # uses PG_BIN (default /usr/lib/postgresql/16/bin)
#   scripts/test-rls-local.sh --prod-like    # also loads supabase/tests/local/prod_like.sql first
#                                            # (a busy live day), so no check leans on "only test rows"
#
# Supabase-only pieces (auth, vault, pg_cron, pg_net) are faked by supabase/tests/local/stubs.sql.
# This is a check of the SQL and the RLS rules; staging is still the real test before prod.
set -euo pipefail
cd "$(dirname "$0")/.."
PG_BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
PORT=${PORT:-5499}
DIR=$(mktemp -d)
RUN_AS=()
if [ "$(id -u)" = 0 ]; then id postgres >/dev/null 2>&1 || useradd -m postgres; chown postgres "$DIR"; RUN_AS=(su postgres -c); fi
run() { if [ ${#RUN_AS[@]} -gt 0 ]; then "${RUN_AS[@]}" "$*"; else bash -c "$*"; fi; }

run "$PG_BIN/initdb -D $DIR/data -A trust -U postgres" >/dev/null
run "$PG_BIN/pg_ctl -D $DIR/data -o '-p $PORT -k $DIR' -l $DIR/log -w start" >/dev/null
trap 'run "$PG_BIN/pg_ctl -D $DIR/data -m immediate stop" >/dev/null 2>&1 || true; rm -rf "$DIR"' EXIT
PSQL=(psql -h "$DIR" -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

"${PSQL[@]}" -c 'alter database postgres set search_path = "$user", public, extensions' >/dev/null
"${PSQL[@]}" -f supabase/tests/local/stubs.sql >/dev/null
for pass in 1 2; do
  for f in supabase/migrations/*.sql; do
    # pg_cron / pg_net aren't installed locally; stubs.sql provides the same names.
    sed -E '/^create extension if not exists pg_(net|cron)/d' "$f" | "${PSQL[@]}" >/dev/null 2>"$DIR/err" \
      || { echo "FAIL: $f (pass $pass)"; cat "$DIR/err"; exit 1; }
  done
  echo "migrations applied (pass $pass)"
done
if [ "${1:-}" = "--prod-like" ]; then
  "${PSQL[@]}" -f supabase/tests/local/prod_like.sql >/dev/null
  echo "prod-like data loaded"
fi
out=$("${PSQL[@]}" -t -A -f supabase/tests/rls.sql 2>&1) || { echo "$out"; exit 1; }
echo "$out" | grep -q '^RLS OK$' || { echo "$out"; echo 'FAIL: no RLS OK'; exit 1; }
echo "RLS OK (local)"
