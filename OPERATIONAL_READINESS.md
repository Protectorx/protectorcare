# ProtectorCare — Operational Readiness Checklist

A Claude Code-executable plan to take this codebase from "clean baseline" to
"live, paying customers, audit-ready." Items are ordered by what blocks launch
hardest. Each item is shaped: **why it matters · do this · verify it.**

---

## Tier 0 — STOPSHIP (do not launch without these)

### 0.1 Create `.env.example` and document required secrets
**Why:** A new dev or your hosting provider has no way to know what env vars
this app needs. Right now you have a committed `.env` with real values (bad)
and no `.env.example` (also bad).

**Do this** — create `.env.example` at repo root containing every key actually
referenced by the code, with placeholder values and one-line comments:

```bash
# === CLIENT (browser, VITE_-prefixed, public) ===
VITE_SUPABASE_URL=https://YOUR_PROJECT.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=eyJhbG...                # anon/publishable key — safe in browser
VITE_SUPABASE_PROJECT_ID=YOUR_PROJECT
# The app's own address: https://app.protectorcare.com.au or https://app.prtcas.com.au (the owner sets which is
# canonical), never the marketing site. Blank for local development; a build fails without it.
VITE_APP_URL=
VITE_APP_VERSION=0.1.0
VITE_CALENDLY_URL=https://calendly.com/your-handle/discovery
VITE_PAYMENTS_CLIENT_TOKEN=test_xxx                    # Paddle client-side token
VITE_SENTRY_DSN=https://xxx@xxx.ingest.sentry.io/xxx   # leave blank to disable
VITE_SENTRY_ENABLE=false                               # set true in prod only
```

**And on the Supabase side** — these are Edge Function secrets (set via
`supabase secrets set NAME=value` or the dashboard, NEVER in `.env`):

```
SUPABASE_URL                       # auto-injected by Supabase
SUPABASE_ANON_KEY                  # auto-injected
SUPABASE_SERVICE_ROLE_KEY          # auto-injected — server-only, NEVER ship to client
PADDLE_LIVE_API_KEY                # billing
PADDLE_SANDBOX_API_KEY             # billing (test)
PAYMENTS_LIVE_WEBHOOK_SECRET       # webhook signature verification (live)
PAYMENTS_SANDBOX_WEBHOOK_SECRET    # webhook signature verification (test)
BASIQ_API_KEY                      # bank-feed for automated payroll/billing reconciliation
TWILIO_ACCOUNT_SID                 # SMS (direct Twilio)
TWILIO_AUTH_TOKEN                  # SMS (direct Twilio)
TWILIO_FROM                        # SMS default sender number
BEAM_API_KEY                       # ? — check what this is and remove if unused
DUFFEL_API_KEY                     # ? — flights (likely unused for care SaaS, remove if dead)
ANTHROPIC_API_KEY                  # AI (assistant, agents, extraction, translation)
SES_AWS_ACCESS_KEY_ID              # transactional email (AWS SES, ap-southeast-2)
SES_AWS_SECRET_ACCESS_KEY          # transactional email (AWS SES)
SES_AWS_REGION                     # optional; defaults to ap-southeast-2
PUBLIC_SITE_ORIGIN                 # used for CORS allowlists
SENTRY_DSN_EDGE                    # server-side error monitoring
```

**Verify:** `grep -rhoE 'VITE_[A-Z_]+' src | sort -u` matches the example; for
edge functions, `grep -rhoE 'Deno\.env\.get\(["\x27][^"\x27]+["\x27]\)' supabase/functions | sort -u`.

**Cross-check:** Audit which of `BEAM_API_KEY`, `DUFFEL_API_KEY` are actually
referenced. If they're scaffolding, delete the calling code (precedent: web3 +
VoIP removal).

---

### 0.2 Rotate any secret that touched the committed `.env`
**Why:** The git history has the `.env` file with real credentials. Anyone who
ever cloned the repo (including any CI runner, Lovable workers, contractors)
still has those keys. Removing the file does NOT remove it from history.

**Do this:**
1. List every secret in the committed `.env` (Supabase URL/keys, any third-
   party tokens).
2. In Supabase dashboard → Settings → API → **rotate the anon and
   service_role keys**.
3. In Paddle dashboard → rotate API keys and webhook secrets.
4. Rotate Basiq, Twilio, Beam, Duffel, Lovable keys.
5. Optionally, scrub from git history with `git filter-repo` (only if you
   haven't shared the repo publicly; rotation alone is enough for private).
6. Verify the new keys are set in your hosting (Vercel/Netlify) and in
   `supabase secrets`.

**Verify:** `git log --all --full-history -- .env` shows the file; after
rotation, the leaked values are dead. Run a smoke test through Paddle test
mode to confirm webhooks still verify with the new secret.

---

### 0.3 Real CI pipeline (GitHub Actions)
**Why:** No `.github/workflows/` exists. Right now nothing prevents broken code
from being merged. For a multi-tenant care platform that handles payroll, this
is non-negotiable.

**Do this** — create `.github/workflows/ci.yml`:

```yaml
name: CI
on:
  pull_request: { branches: [main] }
  push: { branches: [main] }
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: npm }
      - run: npm ci
      - run: npm run lint
      - run: npx tsc --noEmit
      - run: npm test
      - run: npm run build
        env:
          VITE_SUPABASE_URL: https://dummy.supabase.co
          VITE_SUPABASE_PUBLISHABLE_KEY: dummy
          VITE_SUPABASE_PROJECT_ID: dummy
          VITE_APP_URL: https://app.example.com   # a production build fails without the app's address
```

Then in GitHub repo settings → **Branch protection** on `main`: require these
checks to pass before merge.

**Verify:** Open a deliberately-broken PR (delete a semicolon in a `.ts`),
confirm the PR is blocked from merging.

---

### 0.4 Backups + point-in-time recovery (PITR)
**Why:** A bad migration or accidental delete will destroy NDIS participant
records — legally and ethically catastrophic. Supabase Pro includes daily
backups (7-day retention); PITR requires Pro+ at a small monthly cost. For
NDIS data, you want PITR.

**Do this:**
1. Supabase dashboard → Database → Backups → confirm daily backups are on.
2. Enable Point-in-Time Recovery (small additional cost — worth it).
3. Document the restore procedure in `docs/runbooks/disaster-recovery.md`:
   "If we lose data: …". Include who has access, RTO/RPO targets, contact
   numbers for Supabase support.
4. Schedule a quarterly "fire drill" — restore to a sandbox project, verify
   data integrity, write up.

**Verify:** Backups visible in dashboard; perform one test restore to a
throwaway project before launch.

---

### 0.5 Storage of sensitive documents — check buckets & policies
**Why:** Care plans, NDIS docs, qualifications, payslips likely live in
Supabase Storage. A wrong bucket policy = anyone with the URL downloads
participant medical records.

**Do this** — in Supabase dashboard → Storage:
1. List every bucket. For each, confirm `Public` is **OFF** unless it's truly
   public assets (logos, marketing images).
2. For each private bucket, audit the RLS policies on `storage.objects` —
   make sure `tenant_id` is enforced and `auth.uid()` is checked.
3. For care plans / payslips specifically, generate URLs via signed URLs
   (short TTL), never public URLs.
4. Set bucket file-size limits and MIME-type allow-lists.

**Verify:** Try to download a known private object from an unauthenticated
browser (incognito). Should 403.

---

## Tier 1 — Pre-launch hardening (do these in week 1 of beta)

### 1.1 Tighten `robots.txt` for beta
**Why:** Current `robots.txt` says `Allow: /` for all bots — Google will index
your login page, dashboard URLs, and any leaked previews. Beta should be
non-indexed.

**Do this** — replace `public/robots.txt` with:

```
User-agent: *
Disallow: /

# Once GA, swap to:
# User-agent: *
# Allow: /$
# Allow: /pricing
# Allow: /features
# Disallow: /dashboard
# Disallow: /admin
# Disallow: /auditor
# Disallow: /api/
# Sitemap: https://prtcas.com.au/sitemap.xml
```

**Verify:** `curl https://app.protectorcare.com.au/robots.txt` (and the same on
`app.prtcas.com.au`) returns the disallow-all version during beta.

---

### 1.2 Sentry: confirm DSN set and verify alerts fire
**Why:** Code references `VITE_SENTRY_DSN` and `SENTRY_DSN_EDGE` but if
they're blank in prod, you have no error visibility — first you'll hear about
bugs is from angry customers.

**Do this:**
1. Create a Sentry project (or use existing) — get the DSN for client React.
2. Create a second project for edge functions, get its DSN.
3. Set `VITE_SENTRY_DSN`, `VITE_SENTRY_ENABLE=true` in production env.
4. Set `SENTRY_DSN_EDGE` via `supabase secrets set`.
5. Configure release tracking — set `VITE_APP_VERSION` to the git SHA at build
   time so errors are linked to deploys.
6. Set up alert rules: page on-call for new error issues, email for spikes.
7. **Test it** — deploy a throwaway `throw new Error("sentry-smoketest")` in
   a non-critical path, confirm it appears in Sentry, then remove it.

**Verify:** Sentry dashboard shows the smoketest event with correct release
tag.

---

### 1.3 Rate limiting on public Edge Functions
**Why:** Functions with `verify_jwt = false` (per `supabase/config.toml`) are
reachable by anyone on the internet. Without rate limits, they're trivially
abused — credential stuffing on auth endpoints, cost amplification (each
invocation costs you), denial-of-service.

**Do this:**
1. List functions with `verify_jwt = false` from `supabase/config.toml`.
2. For each, confirm there is a rate-limit check at the top of the handler.
   The shared helper is likely `check_public_rate_limit` (verify it exists in
   `_shared/`). If not, build one backed by a Postgres table keyed on IP +
   function name + minute bucket.
3. Reasonable defaults: 10 req/min/IP for auth-adjacent (signup, password
   reset, family-verify); 60/min for read-only public.
4. Return `429 Too Many Requests` with `Retry-After` header.

**Verify:** `for i in {1..50}; do curl -s -o /dev/null -w "%{http_code}\n"
https://YOUR_PROJECT.supabase.co/functions/v1/family-verify; done` — should
start returning 429 after ~10.

---

### 1.4 Webhook idempotency
**Why:** Paddle (and any future webhook source) will retry on 5xx. If a
duplicate `transaction_completed` event arrives, you must not double-grant
entitlements or double-charge.

**Do this:**
1. Audit `supabase/functions/payments-webhook/index.ts` — confirm it stores
   `paddle_transaction_id` with a unique constraint and uses `onConflict`
   ignore (it does, per the codebase scan).
2. Add the same pattern to any other webhook (Basiq, Twilio, Lovable email
   suppression handler).
3. Log every webhook receipt with the provider's event ID to a
   `webhook_events` table for debugging and audit replay.

**Verify:** Send the same Paddle test webhook twice; only one entitlement
row exists.

---

### 1.5 Audit-log retention policy
**Why:** NDIS and aged-care audits demand a defensible audit trail —
typically 7 years for participant records. If `audit_logs` is being purged or
has no retention guarantee, you'll fail an audit.

**Do this:**
1. Check what writes to `audit_logs` (grep the codebase).
2. Confirm there's no cron/job pruning old rows. If there is, push retention
   to 7 years for NDIS-related tables, 7 years for childcare, 7 years for
   payroll.
3. Move cold rows to a partitioned archive table monthly (size discipline).
4. Document the retention policy in `docs/compliance/audit-retention.md`.

**Verify:** SQL: `select min(created_at), max(created_at), count(*) from
audit_logs;` — confirm the range stretches back to your earliest deploy.

---

### 1.6 Generate fresh Supabase types (kills the `dbUntyped` debt)
**Why:** The `db.ts` escape-hatch I built centralizes 218 casts, but they're
debt. Regenerating types eliminates ~80% of them.

**Do this** — in Claude Code:

```bash
npx supabase gen types typescript --project-id YOUR_PROJECT_ID \
  > src/integrations/supabase/types.ts
npx tsc --noEmit                 # see what now type-checks
```

Then iteratively replace `dbUntyped.from("x")` → `supabase.from("x")` for any
table that now type-checks. Same for `dbRpc("name", ...)` → `supabase.rpc(...)`.

**Verify:** Once all are migrated, delete `src/integrations/supabase/db.ts`
and confirm typecheck still passes.

---

## Tier 2 — Compliance & legal (Australia-specific, mandatory before paying customers)

### 2.1 Australian Privacy Act + APP compliance
**Why:** Care providers handle "sensitive information" (health data) under
the Privacy Act 1988. You need a Privacy Policy that meets the Australian
Privacy Principles (APPs), and a documented process for breach notification
(NDB scheme — Notifiable Data Breaches).

**Do this:**
1. Draft a Privacy Policy covering all 13 APPs; have a lawyer review.
2. Add a privacy page (`/privacy`) linked from footer + signup.
3. Add a cookies banner if you track non-essential analytics.
4. Document a Data Breach Response Plan — who decides if it's notifiable,
   72-hour clock to OAIC, customer notification template.

**Verify:** Privacy Policy URL reachable; legal sign-off on file.

---

### 2.2 NDIS Quality and Safeguards Commission requirements
**Why:** As a SaaS *to* NDIS providers, you're a "key personnel" risk only if
you're a registered NDIS provider yourself. But your **customers** are bound
by NDIS Practice Standards — your platform must support their compliance, not
break it.

**Do this:**
1. Confirm participant data residency: data MUST stay in Australia. Verify
   Supabase project region is `ap-southeast-2` (Sydney) — *not* US/EU.
2. Document the data flow: where participant records, incident reports,
   medication logs live, who can access, encryption at rest + in transit.
3. Support the customer's audit: provide a way for them to export all
   participant data on request (data portability).
4. If you process care plans or incident reports, make sure the audit log
   captures who viewed what and when.

**Verify:** Supabase dashboard → Project settings → Region = `Sydney`.

---

### 2.3 Childcare (CCS) — provider entry point readiness
**Why:** `supabase/functions/submit-ccs-claims/` is currently a stub (we
patched the parse error; the actual CCS B2G integration is a TODO). You can't
claim CCS for customers until it's wired.

**Do this** (if childcare is in your launch scope):
1. Register as a CCS software developer with Services Australia.
2. Obtain PRODA credentials, implement device activation (already has
   `proda-activate-device` function).
3. Implement the SessionReport submission per CCSS Provider Entry Point
   schema — the TODO in `submit-ccs-claims/index.ts` outlines the steps.
4. Build the error-mapping back to queue rows.
5. Test in CCSS test environment before going live.

**Verify:** End-to-end test: enqueue → submit → receive accept/reject →
mark queue row appropriately.

---

### 2.4 Australian Consumer Law + GST
**Why:** $149/month plans need GST handled, refund policy stated, and ACL
consumer guarantees acknowledged.

**Do this:**
1. Register for GST with the ATO (mandatory above $75k/yr revenue).
2. Configure Paddle to charge GST on AU customers — Paddle is a Merchant of
   Record so they handle this, but verify it's set up for AU.
3. Publish Terms of Service with refund policy, consumer guarantees, governing
   law (e.g., NSW).
4. Add ABN to invoices/footer.

**Verify:** A test purchase shows GST line item; invoice has ABN.

---

## Tier 3 — Production deployment hardening

### 3.1 Custom domain + HTTPS + HSTS
**Why:** the app domains, `app.protectorcare.com.au` and `app.prtcas.com.au`,
need SSL with HSTS so browsers refuse plain HTTP forever.

**Do this** (Vercel-specific given your `vercel.json`):
1. Add custom domain in Vercel project settings.
2. Confirm SSL cert issued automatically.
3. Set HSTS header in `vercel.json`:

```json
{
  "rewrites": [{ "source": "/(.*)", "destination": "/index.html" }],
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Strict-Transport-Security", "value": "max-age=63072000; includeSubDomains; preload" },
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "X-Frame-Options", "value": "DENY" },
        { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" },
        { "key": "Permissions-Policy", "value": "geolocation=(), microphone=(), camera=()" }
      ]
    }
  ]
}
```

**Verify:** `curl -I https://app.protectorcare.com.au` (and `app.prtcas.com.au`) shows HSTS header;
[securityheaders.com](https://securityheaders.com) gives at least A.

---

### 3.2 Content Security Policy (CSP)
**Why:** Defense-in-depth against XSS. Currently no CSP header means a single
injection (e.g., in a shift note) can exfiltrate session tokens.

**Do this:**
1. Generate a starting CSP based on actual resource origins (Supabase URL,
   Sentry, Paddle, fonts.googleapis.com if used).
2. Deploy in **report-only** mode first to catch false positives.
3. Tighten over a week, then enforce.

Example starter:
```
Content-Security-Policy-Report-Only: default-src 'self';
  script-src 'self' 'wasm-unsafe-eval' https://cdn.paddle.com;
  style-src 'self' 'unsafe-inline' https://fonts.googleapis.com;
  font-src 'self' https://fonts.gstatic.com;
  img-src 'self' data: blob: https://*.supabase.co;
  connect-src 'self' https://*.supabase.co https://*.sentry.io https://*.paddle.com;
  frame-src https://js.paddle.com;
  report-uri /api/csp-report;
```

**Verify:** Browser console shows CSP reports during normal usage; address
each before flipping to enforce mode.

---

### 3.3 Observability triple — logs, metrics, traces
**Why:** When a customer says "shifts aren't saving for me right now,"
Sentry catches errors but not slow queries, RLS denials, or capacity issues.

**Do this:**
1. **Logs:** Supabase already collects Edge Function logs. Confirm log
   retention (Pro plan ~7d). For longer audit, stream to a log warehouse
   (Logtail, Better Stack, or Cloudflare R2).
2. **Metrics:** dashboard in Supabase for DB size, connection count, slow
   queries (`pg_stat_statements`). Watch for connection exhaustion.
3. **Traces:** Sentry performance monitoring — enable transaction tracing on
   the React app + edge functions.
4. **Uptime:** External monitor (e.g. UptimeRobot, free tier) hitting
   `/functions/v1/health` every minute, paging if 3 consecutive failures.

**Verify:** Trigger a deliberate 500 in a non-critical function, confirm
Sentry alert + uptime alert fire end-to-end.

---

### 3.4 Database performance baseline
**Why:** With 50 edge functions and ~133 migrations, query performance will
bite at scale. Get a baseline before customers do.

**Do this** (Claude Code SQL session):
1. Enable `pg_stat_statements` extension.
2. After a week of beta traffic, query the top 20 slowest queries.
3. For each: add index, rewrite, or move to a materialized view.
4. Set up `pg_cron` to refresh materialized views nightly.
5. Connection pooling: confirm Supabase pooler is used (transaction mode for
   edge functions, session mode for the app).

**Verify:** `select * from pg_stat_statements order by mean_exec_time desc
limit 20;` — no query > 200ms p95 on hot paths.

---

### 3.5 Migration testing in staging
**Why:** 133 migrations in production with no staging environment = "the
next migration could brick production."

**Do this:**
1. Create a second Supabase project: `protectorcare-staging`.
2. Restore latest production backup to staging (or use a sanitized export).
3. New migrations always: apply to staging first → smoke test → then prod.
4. Add a `npm run db:migrate:staging` script that wraps the CLI.

**Verify:** Apply your next migration to staging-first and document the
runbook.

---

## Tier 4 — Customer-facing operational basics

### 4.1 Status page
**Why:** When you're down, customers want a single URL — not 30 support
tickets. A status page reduces inbound 80% during incidents.

**Do this:** Set up a free status page on Better Stack, Instatus, or
StatusPage. Wire it to your uptime monitor so it auto-updates.

---

### 4.2 Onboarding & customer support
**Why:** Beta users will get stuck. Without a support channel, they churn
silently.

**Do this:**
1. Add `support@prtcas.com.au` (route to Gmail/Inbox).
2. Wire a feedback widget in the app (the existing `Help` or `Feedback`
   component, if any — otherwise add a simple "Report an issue" link).
3. SLA: define internal targets (e.g., first response < 4 business hours
   during beta).
4. Build a simple `/help` page with the top 10 FAQs and contact info.

---

### 4.3 Tenant onboarding — atomic, idempotent, observable
**Why:** `atomic-onboard` exists and now grants the right modules (after the
VoIP fix). For real customers, you need: org creation, admin user invite,
seed data (or empty), and a clear "you're set up" signal.

**Do this:**
1. Audit `atomic-onboard/index.ts` end-to-end with a fresh test tenant.
2. Confirm rollback: if step 5 fails, steps 1-4 are reverted (currently?).
3. Add an `onboarding_status` field on tenants so the UI can show progress.
4. Send a welcome email via the existing email infra.

---

### 4.4 Demo data / sandbox tenant
**Why:** Prospects + new customers want to "click around" before committing
real participant data. The codebase already has a `seed-demo-data` function
— wire it to a "Try with sample data" button.

---

## Tier 5 — Nice to have before scaling beyond ~50 customers

- **Feature flags** (already see `tenant_capabilities` in the schema — use it).
- **A/B testing** for the pricing page.
- **Per-tenant usage metering** for the $149/$299/Enterprise tiers (modules
  used, AI calls made, storage consumed). Surface in admin dashboard.
- **SOC 2 Type I** — not required day one, but customers will ask within 6-12
  months. Start the trust-center documentation now.
- **Penetration test** by a third party (Cobalt, HackerOne, or a local AU
  firm) before you hit enterprise sales conversations.
- **Insurance** — Cyber liability + Professional indemnity. Talk to a broker
  who knows SaaS-to-NDIS.

---

## How to run this with Claude Code

```bash
cd unified-business-hub-main
claude  # start Claude Code

# Inside Claude Code, paste:
# "Open OPERATIONAL_READINESS.md. Work through Tier 0 item by item.
#  For each: do the work, run the verify step, mark the checklist
#  done in the file, then stop and ask before moving to the next."
```

Claude Code can do everything in Tier 0, 1, 3 directly (file edits, running
commands, opening PRs). Tier 2 (compliance) needs you in the loop —
Claude Code can draft documents but a lawyer must sign off.

**Suggested order if launching fast:** 0.1, 0.2, 0.5 → 1.1, 1.2, 1.3, 1.4 →
3.1, 3.3, 4.2 → then Tier 2 (compliance) in parallel with a lawyer. Tier 0.3
(CI) and 0.4 (backups) can go in week 1 but must be done before scale.
