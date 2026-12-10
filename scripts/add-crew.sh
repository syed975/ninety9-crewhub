#!/usr/bin/env bash
# Prints the SQL to invite one crew member. Paste the output into the Supabase SQL editor.
# Usage: scripts/add-crew.sh "Full Name" email@example.com [crew|partner] [Skill1,Skill2]
# After this runs, they can sign in with Google or an email link using that exact email.
set -euo pipefail
name="${1:?name required}"; email="${2:?email required}"; role="${3:-crew}"; skills="${4:-}"
case "$role" in crew|partner) ;; *) echo "role must be crew or partner" >&2; exit 1;; esac
q() { printf "%s" "$1" | sed "s/'/''/g"; }
email_lc="$(printf "%s" "$email" | tr '[:upper:]' '[:lower:]')"
cat <<SQL
insert into public.people (name, email, role, skills)
values ('$(q "$name")', '$(q "$email_lc")', '$role', '{$(q "$skills")}')
on conflict do nothing;
SQL
