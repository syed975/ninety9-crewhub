#!/usr/bin/env bash
# Writes _redirects and _headers into dist/ (same rules as netlify.toml) and zips dist/
# for a manual Netlify deploy. Only needed until the GitHub repo is linked to Netlify;
# Git-linked builds read netlify.toml directly.
# Usage: VITE_SUPABASE_URL=... VITE_SUPABASE_ANON_KEY=... scripts/manual-deploy-prep.sh
set -euo pipefail
cd "$(dirname "$0")/.."
npm run -s build
cat > dist/_redirects <<'R'
/*  /index.html  200
R
cat > dist/_headers <<'H'
/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://*.supabase.co wss://*.supabase.co; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/index.html
  Cache-Control: no-cache
H
rm -f /tmp/crewhub-dist.zip
(cd dist && zip -qr /tmp/crewhub-dist.zip .)
echo "zip: /tmp/crewhub-dist.zip ($(wc -c < /tmp/crewhub-dist.zip) bytes)"
