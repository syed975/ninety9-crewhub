#!/usr/bin/env bash
# Typecheck and build. Run before every push. The RLS test (supabase/tests/rls.sql)
# runs in the Supabase SQL editor on staging; see README "Testing".
set -euo pipefail
cd "$(dirname "$0")/.."
npm run typecheck
npm run build
echo "OK: typecheck + build"
