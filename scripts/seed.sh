#!/usr/bin/env bash
# Prints the SQL to set up a fresh Supabase project (staging or production), in order.
# Usage: scripts/seed.sh | pbcopy   then paste into the Supabase SQL editor.
set -euo pipefail
cd "$(dirname "$0")/.."
for f in supabase/migrations/*.sql; do echo "-- ===== $f"; cat "$f"; echo; done
