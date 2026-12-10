#!/usr/bin/env bash
# Scaffold a new CrewHub module (a tab):
#   scripts/new-module.sh <key> "<Label>" [roles]
#   e.g. scripts/new-module.sh invoices "Invoices" owner
#
# Makes three things (see README "How to add a module"):
#   1. src/screens/<key>.ts                 the screen (edit it)
#   2. a line in src/modules/index.ts       key -> screen, default roles and order
#   3. supabase/migrations/NNNN_module_<key>.sql   the modules row (starts OFF)
# The module starts switched off: turn it on in Settings once it's ready.
# Roles default to "owner". Use a comma list: owner,partner,crew.
set -euo pipefail
cd "$(dirname "$0")/.."

key=${1:-}; label=${2:-}; roles=${3:-owner}
[[ "$key" =~ ^[a-z][a-z0-9_]*$ ]] || { echo 'key: lowercase letters, digits, _ (e.g. invoices)'; exit 1; }
[ -n "$label" ] || { echo 'usage: scripts/new-module.sh <key> "<Label>" [roles]'; exit 1; }
label_ok='^[A-Za-z0-9 +-]+$'
[[ "$label" =~ $label_ok ]] || { echo 'label: letters, digits, spaces, + and - only'; exit 1; }
[[ "$roles" =~ ^(owner|partner|crew)(,(owner|partner|crew))*$ ]] || { echo 'roles: comma list of owner,partner,crew'; exit 1; }
screen="src/screens/$key.ts"
registry="src/modules/index.ts"
[ -e "$screen" ] && { echo "$screen already exists"; exit 1; }
grep -q "^  $key:" "$registry" && { echo "$key is already in $registry"; exit 1; }

# camelCase function name: invoice_list -> invoiceListScreen
fn=$(echo "$key" | awk -F_ '{for(i=1;i<=NF;i++) printf "%s", (i==1 ? $i : toupper(substr($i,1,1)) substr($i,2))}')Screen
ts_roles=$(echo "$roles" | sed "s/[a-z]*/'&'/g; s/,/, /g")
sql_roles="{$roles}"
last=$(ls supabase/migrations/ | grep -E '^[0-9]{4}_' | sort | tail -1 | cut -c1-4)
next=$(printf '%04d' $((10#$last + 1)))
migration="supabase/migrations/${next}_module_${key}.sql"

# 1. Screen
cat > "$screen" <<TS
// $label. What this tab shows and who it's for: write it here.
// Data rules live in the database (RLS), not in this file: if it reads money or private
// info, add the table's policies in a migration and a check in supabase/tests/rls.sql.
import { h } from '../lib/dom';
import type { Ctx } from '../modules/types';

export async function $fn(ctx: Ctx): Promise<HTMLElement> {
  return h('div', {},
    h('h2', {}, '$label'),
    h('p', { class: 'empty' }, 'Nothing here yet, ' + ctx.me.name.split(' ')[0] + '.'));
}
TS

# 2. Registry: import at the top, entry above the marker line.
sed -i "0,/^import { stubScreen }/s//import { $fn } from '..\/screens\/$key';\n&/" "$registry"
sed -i "s|^  // new modules above this line|  $key: { label: '$label', roles: [$ts_roles], sort: 300, off: true, load: (c) => $fn(c) },\n&|" "$registry"

# 3. Migration: the modules row, off until Zuhayr turns it on.
cat > "$migration" <<SQL
-- ${next}_module_${key}.sql — adds the "$label" tab to the modules registry (off by default).
-- Turn it on in Settings. If this module needs new tables, create them here with RLS on,
-- explicit policies and grants (see 0009_hub.sql), and add checks to supabase/tests/rls.sql.
-- Safe to run twice.
insert into public.modules (key, label, enabled, roles, sort)
values ('$key', '$label', false, '$sql_roles', 300)
on conflict (key) do nothing;
SQL

echo "Made $screen, $migration and a line in $registry."
echo "Next: build the screen, run scripts/test.sh, then scripts/test-rls-local.sh."
