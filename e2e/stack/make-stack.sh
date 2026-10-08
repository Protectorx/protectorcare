#!/usr/bin/env bash
# Create an isolated local Supabase project for the E2E suite (project_id e2eportals, ports 556xx), so it
# never shares a database with your dev stack. LOCAL ONLY — nothing here talks to a hosted project.
#
#   e2e/stack/make-stack.sh [workdir]      (default: e2e/.stack)
#   cd e2e/.stack && supabase start && supabase db reset
#
# Edge-function secrets point the AI at the deterministic stub (e2e/support/ai-stub.mjs on :55690, which
# Playwright starts) and leave SES/Twilio/Stripe/Xero unconfigured, so the "not configured" paths are tested.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WD="${1:-$ROOT/e2e/.stack}"
mkdir -p "$WD/supabase"
rm -rf "$WD/supabase/migrations" "$WD/supabase/functions"
cp -a "$ROOT/supabase/migrations" "$WD/supabase/migrations"
cp -a "$ROOT/supabase/functions" "$WD/supabase/functions"
python3 - "$ROOT/supabase/config.toml" "$WD/supabase/config.toml" <<'PY'
import re, sys
src = open(sys.argv[1]).read()
src = re.sub(r'project_id = "[^"]+"', 'project_id = "e2eportals"', src, count=1)
# public-signup only accepts an http redirect for localhost; refresh tokens rotate per login anyway.
src = src.replace('[auth]\n', '[auth]\n  site_url = "http://localhost:5199"\n  additional_redirect_urls = ["http://localhost:5199/**"]\n  enable_signup = true\n  jwt_expiry = 21600\n', 1)
src += '''
[api]
  port = 55621
[db]
  port = 55622
  shadow_port = 55620
  major_version = 17
[db.pooler]
  enabled = false
[db.seed]
  enabled = false
[studio]
  enabled = false
[inbucket]
  enabled = true
  port = 55624
  smtp_port = 55625
  pop3_port = 55626
[analytics]
  enabled = false
[edge_runtime]
  enabled = true
  policy = "per_worker"
  inspector_port = 55683
[auth.email]
  enable_confirmations = false
  double_confirm_changes = false
[edge_runtime.secrets]
  APP_URL = "http://localhost:5199"
  PUBLIC_SITE_ORIGIN = "http://localhost:5199"
  PUBLIC_APP_URL = "http://localhost:5199"
  ALLOWED_ORIGINS = "http://localhost:5199"
  LLM_PROVIDER = "ollama"
  OLLAMA_API_KEY = "e2e-deterministic-stub"
  OLLAMA_BASE_URL = "http://host.docker.internal:55690"
  OLLAMA_MODEL = "e2e-stub"
  OLLAMA_VISION_MODEL = "e2e-stub-vision"
  ENVIRONMENT = "e2e"
'''
open(sys.argv[2], 'w').write(src)
PY
echo "E2E stack project written to $WD/supabase — next: cd $WD && supabase start"
