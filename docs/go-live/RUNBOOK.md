# Go-Live Runbook — first paying customer

**Purpose:** every step between today's state and "a stranger can sign up, pay, and onboard."
Ordered for a single working session. Each step is tagged:

- **[OZZIE]** — needs your accounts, credentials, or a product decision. Nobody else can do it.
- **[CLAUDE]** — done in-session by Claude once the step before it lands.
- **[JOINT]** — you provide/decide, Claude wires and verifies in the same breath.

Steps within a phase are sequential. Phases 2–6 can interleave, but Phase 1 gates everything.

**Current state (verified 11 Sep 2026):** app fully built and Modernist-themed; NO live
deployment (`app.prtcas.com.au` = Vercel DEPLOYMENT_NOT_FOUND; apex serves the legacy
marketing site); email never configured (2 lifetime sends); Stripe in TEST mode with the
Business plan missing price IDs; registration verification inert (register-source URLs
empty); zero e-sign keys; DR drill never performed.

---

## Phase 0 — Decisions (before touching anything)

These are product calls the build was forbidden from making silently (handoff §7).
Say each answer out loud in the session; Claude records them.

- **0.1 [OZZIE] Domain:** app goes live at `app.prtcas.com.au` (recommended — zero risk to
  the legacy site) — the apex cutover stays a separate future decision. Confirm or override.
- **0.2 Pricing model — DECIDED 2026-09-23: PER-WORKER (pricing v4).** Starter A$7 /
  Growth A$12 / Business A$18 per worker per month (annual = 10× → A$70 / A$120 / A$180 per
  worker per year), minimum 5 billable workers, unlimited active clients, Enterprise contact
  sales. A billable worker = an active, non-deleted, non-demo employee record. Shipped in
  migration `20260923100000_pricing_v4_per_worker.sql`; the old flat-tier Stripe price ids
  were cleared, so checkout is `plan_not_purchasable` until 5.3 creates per-worker prices.
- **0.3 [OZZIE] Casual-cell rounding:** published-cell vs computed-multiplier SCHADS casual
  rates. Payroll signoff — a paying customer inherits this on day one.
- **0.4 Trial policy — DECIDED 2026-09-23: 30-day free trial, no card to start.** Every
  self-serve tenant gets `tenants.trial_ends_at = created + 30 days`. During the trial the admin
  switches Starter/Growth/Business freely (`trial-set-plan`, no Stripe). Hourly `expire_trials()`
  drops lapsed, unpaid tenants to the free entitlement set and the app shows a hard paywall
  (TrialGate) until a Stripe subscription lands; the paywall only opens Settings → Subscription.
  Checkout passes the remaining trial as `subscription_data.trial_end`, so a card added early is
  not charged early. Platform tenant and Enterprise are exempt. Existing tenants were backfilled
  with a fresh 30 days from 23 Sep 2026 — nobody is walled before Phase 5 (Stripe) is done.

## Phase 1 — Deployment (gates everything else)

- **1.1 [OZZIE]** In the Claude session, type: `! npx vercel login` and complete the browser
  auth. Use the Vercel account that owns the project `app.prtcas.com.au` points at.
- **1.2 [CLAUDE]** `vercel projects ls` → identify the project bound to app.prtcas.com.au;
  `vercel link` this repo to it (or create fresh and re-point the domain — whichever the
  account state dictates).
- **1.3 [CLAUDE]** Push build env vars to Vercel (values already in local `.env`, plus the
  domain decision):
  | Var | Value |
  |---|---|
  | `VITE_SUPABASE_URL` | (from .env) |
  | `VITE_SUPABASE_PUBLISHABLE_KEY` | (from .env) |
  | `VITE_SUPABASE_PROJECT_ID` | (from .env) |
  | `VITE_SENTRY_DSN` / `VITE_SENTRY_ENABLE` | (from .env) |
  | `VITE_STRIPE_PUBLISHABLE_KEY` | **live** pk (Phase 5 — set to test pk until then) |
  | `VITE_APP_URL` | `https://app.prtcas.com.au` |
- **1.4 [CLAUDE]** `vercel --prod` → deploy; confirm DEPLOYMENT_NOT_FOUND is gone and
  `/login` renders at the domain.
- **1.5 [CLAUDE]** `vercel git connect` → every push to `main` auto-deploys from now on.
- **1.6 [CLAUDE]** Set the app-origin secrets in **Supabase function secrets** so every
  generated link (worker invites, e-sign, portal invites, password resets) points at the
  live domain: `APP_URL`, `PUBLIC_SITE_ORIGIN`, `ALLOWED_ORIGINS` = `https://app.prtcas.com.au`.
  Since CFG2 every link a function builds reads `APP_URL` alone, with no fallback: without it
  those functions refuse (`app_url_not_configured`).
- **1.6b [OZZIE]** Set the same origin in the database, in the SQL editor (CFG2; campaign
  unsubscribe links are built from it, and sends refuse without it):
  `insert into public.app_url_setting (app_url) values ('https://app.prtcas.com.au') on conflict (singleton) do update set app_url = excluded.app_url, updated_at = now();`
  The same origin goes in `VITE_APP_URL` (1.4), `APP_URL` (1.6) and the Rust API's `SITE_URL`:
  if they differ, links from one go to a domain the others' CORS refuses.
  Until it is set, campaign sends refuse with `app_url_not_configured` (HTTP 409). Staff see only that the app's
  address isn't set up. The statement (with a placeholder for the origin) is in the Postgres logs as a LOG entry
  next to the ERROR, and in the function's comment: `select obj_description('public.app_url()'::regprocedure);`.
- **1.7 [CLAUDE]** Browser smoke on the LIVE domain: marketing page, /login, sign-in,
  dashboard, console clean.

## Phase 2 — Email (SES)

Sender domain in code: `notify.prtcas.com.au`.

State verified 23 Sep 2026: everything downstream of the credentials is already live — the
`drain_email_queue` cron runs every 2 minutes and succeeds, the vault holds `service_role_key`
and `supabase_url`, queues and DLQ are empty. `process-email-queue` no-ops until 2.5 lands, so
**2.1–2.5 are the only missing pieces for employee invite emails.** Until then, "Invite to
mobile" and the CSV bulk invite still create the invite and hand the admin a copyable setup
link, and say so instead of claiming the email was sent.

- **2.1 [OZZIE]** AWS: create (or reuse) an account; SES in `ap-southeast-2`; verify the
  domain identity `notify.prtcas.com.au` → SES gives 3 DKIM CNAMEs (+ MX/TXT for the
  custom MAIL FROM if offered).
- **2.2 [OZZIE]** Add those DNS records where prtcas.com.au DNS is hosted. (If Claude can
  be given DNS access, this becomes [JOINT].)
- **2.3 [OZZIE]** SES: request production access (out of sandbox) — the form takes minutes,
  approval usually < 24 h. Sandbox is fine for the dress rehearsal if recipients are verified.
- **2.4 [OZZIE]** Create an IAM user with `ses:SendEmail`/`SendRawEmail` only → access key pair.
- **2.5 [CLAUDE]** Set function secrets: `SES_AWS_ACCESS_KEY_ID`, `SES_AWS_SECRET_ACCESS_KEY`,
  `SES_AWS_REGION=ap-southeast-2` (optional `SES_CONFIGURATION_SET`).
- **2.6 [CLAUDE]** End-to-end proof: queue a test email → cron drains → delivered; check
  `email_send_log`; verify suppression handling untouched.

## Phase 3 — Registration verification (the money-route gate)

- **3.1 [OZZIE]** Confirm the authoritative source URL(s) for the NDIS provider register
  (the NDIS Commission's published register download). Claude will present the current
  candidates and dry-run their format first — your call is which is authoritative.
- **3.2 [CLAUDE]** `set_provider_register_source` with the URL(s) → run
  `refresh-provider-register` → confirm rows land → run
  `auto_validate_provider_registrations` → verify a known-registered ABN validates.
- **3.3 [JOINT]** Enter PRTCAS's own registration; watch it verify; confirm the claims
  gate now passes for a verified tenant (it correctly refused unverified ones in QA).

## Phase 4 — E-sign key

- **4.1 [OZZIE]** Authorize the signing-key creation (legal-identity artifact — one line:
  "provision it"). Optionally decide the signing display name.
- **4.2 [CLAUDE]** Run `usign/provision-key`; verify `usign_signing_authority` has the key;
  send + sign + seal + verify a throwaway document end-to-end.

## Phase 5 — Stripe live

- **5.1 [OZZIE]** Stripe dashboard: activate the live account (business details, bank payout).
- **5.2 [OZZIE]** Provide the **live** secret key + create the webhook endpoint:
  `https://vdvjthiuabourrnhmgjr.supabase.co/functions/v1/payments-webhook`
  (events: checkout/session completed, subscription created/updated/deleted, invoice
  paid/payment_failed, **invoice.upcoming** — the per-worker seat recount runs on it) →
  provide the signing secret. If you prefer, hand Claude a
  restricted key and the products get created by script.
- **5.3 [CLAUDE]** Create live Products/Prices for the three self-serve plans as
  **per-unit licensed prices** (unit = one worker): Starter A$7.00 / A$70.00, Growth A$12.00 /
  A$120.00, Business A$18.00 / A$180.00 (monthly / annual, AUD). Checkout sends
  `quantity = max(5, billable workers)`; the webhook resets quantity on `invoice.upcoming`.
  Enterprise is contact-sales (no price). Write the ids back to
  `subscription_plans.stripe_price_monthly_id/annual_id`. Do the same in TEST mode first so
  the dress rehearsal can run before go-live.
- **5.4 [CLAUDE]** Set secrets: `STRIPE_SECRET_KEY` (live), `STRIPE_WEBHOOK_SECRET`;
  flip `VITE_STRIPE_PUBLISHABLE_KEY` in Vercel to the live pk; redeploy.
- **5.5 [JOINT]** $1-style live test: real checkout on the cheapest plan with a real card →
  webhook fires → subscription row + module entitlement land → **refund in dashboard**.

## Phase 6 — Trust hygiene (before charging strangers)

- **6.1 [OZZIE]** Supabase Dashboard → Auth → enable **leaked-password protection** (one toggle).
- **6.2 [JOINT] DR drill** (never done; we do not take money against an unproven backup):
  restore the latest backup/PITR to a THROWAWAY Supabase project → Claude verifies row
  counts + a spot-check tenant → record the drill in `dr_drills` (un-mutes NFR gate 5) →
  delete the throwaway project.
- **6.3 [OZZIE] AV provider decision:** recommended self-hosted ClamAV (free, in-region,
  no PII sub-processor — bundled wrapper in `/clamav`); alternatives Cloudmersive/Scanii
  (keys, no-retention setting). Provide the choice + credentials.
- **6.4 [CLAUDE]** Set `AV_PROVIDER` (+ `AV_CLAMAV_URL`/`AV_CLAMAV_TOKEN` or vendor keys);
  rescan the 8 parked uploads; verify verdicts land.
- **6.5 [CLAUDE]** Confirm CI green, red-alarm quiet, dependabot at zero on the go-live commit.

## Phase 7 — Dress rehearsal, then open the door

- **7.1 [JOINT]** Run `docs/go-live/DRESS-REHEARSAL.md` top to bottom on the LIVE domain.
  Every step has an expected outcome; any red = stop, fix, re-run from the failed step.
- **7.2 [OZZIE]** Go/no-go call. On GO: share the signup link with the first real customer.

---

## Cutover — `billing` and `accounting` edge-function groups

**Why:** production is at Supabase's 100-edge-function cap (100 slugs on 15 Oct). Nine functions
now ship as routes of two, called at `/functions/v1/<group>/<route>` (`supabase/functions/billing`,
`supabase/functions/accounting`, `_shared/router.ts`):
`billing` = `portal`, `change-plan`, `sync-seats`, `resync`, `invoices`, `grace-sms` (formerly
stripe-portal, stripe-change-plan, billing-sync-seats, billing-resync, billing-invoices,
billing-grace-sms); `accounting` = `connect`, `sync`, `disconnect` (formerly accounting-connect,
accounting-sync, accounting-disconnect). stripe-checkout, accounting-callback (its URL is
registered with Xero/QBO/MYOB) and payments-webhook are unchanged.

**Why the order matters:** the new frontend calls only the new paths and the old bundle only the
old ones, with no fallback either way, and every push to `main` auto-deploys the frontend (1.5).
So both groups must be live before the merge, and the old functions must outlive the old bundle:
open tabs and the installed PWA keep running it until they reload. The two new slots have to be
freed first. billing-invoices is not among the 15 Oct production slugs, so it frees nothing.

- **C.1 [CLAUDE]** Delete `billing-resync` (99/100). Only platform admins call it
  (/admin/tenant-billing); until C.6 their Resync button 404s, so if a resync is needed in that
  window, call `billing/resync` directly.
- **C.2 [CLAUDE]** `supabase functions deploy billing` (100/100; verify_jwt = true from
  config.toml). Smoke without side effects: OPTIONS on each of the six routes returns the CORS
  headers; POST `billing/nope` with a signed-in user's JWT returns 404 `unknown_route` listing the
  six routes; POST `billing/invoices` as a tenant admin returns the invoice list.
- **C.3 [CLAUDE]** Apply `supabase/migrations/20261017090000_billing_grace_sms_route.sql`:
  `run_billing_grace_notices()` now posts to `/functions/v1/billing/grace-sms`. On the next hourly
  run, confirm `billing/grace-sms` is invoked in the function logs.
- **C.4 [CLAUDE]** Delete `billing-grace-sms` (99/100). Nothing calls it after C.3.
- **C.5 [CLAUDE]** `supabase functions deploy accounting` (100/100). Smoke: OPTIONS on
  `connect`, `sync`, `disconnect`; POST `accounting/nope` returns 404 listing the three routes.
- **C.6 [JOINT]** Only now merge the branch to `main` (Vercel deploys the new bundle). Smoke on
  the live domain: Subscription settings → "Manage billing & cancel" opens the Stripe portal; the
  invoices card loads; Connect in the accounting dialog returns the provider's authorize URL.
- **C.7 [CLAUDE]** Once the function logs show no invocations of the old slugs for 24 h, delete
  stripe-portal, stripe-change-plan, billing-sync-seats, accounting-connect, accounting-sync and
  accounting-disconnect (94/100).
- **C.8 [CLAUDE]** Sentry now reports these as `billing/<route>` and `accounting/<route>` (tag
  `route`); repoint any alert or saved search filtered on the old function names.

**Rollback:** until C.7, revert the merge. The old bundle's functions are still deployed (except
billing-resync, see C.1). `billing` stays deployed either way, so C.3 needs no rollback.

---

## Cutover — `usign` and `usign-public` edge-function groups

**Why:** same cap as above. The seven U-Sign functions now ship as routes of two
(`supabase/functions/usign`, `supabase/functions/usign-public`, `_shared/router.ts`):
`usign` = `provision-key`, `send`, `seal`, `verify` (formerly usign-provision-key, usign-send,
usign-seal, usign-verify; verify_jwt = true, which `seal` relies on for the internal call);
`usign-public` = `session`, `sign`, `decline` (formerly usign-session, usign-sign, usign-decline;
verify_jwt = false, the signer authenticates by link token + access code in-function).
start-agreement-esign is unchanged. No migration: no database function calls a U-Sign URL. Signing
links point at the frontend `/sign/:token` page, so envelopes already sent keep working.

**Why the order matters:** as above, the new bundle calls only the new paths and the old bundle only
the old ones. In addition, the old usign-sign calls the old usign-seal and the new
`usign-public/sign` calls `usign/seal`, so each pair has to stay deployed together. There is room:
94/100 after C.7.

- **U.1 [CLAUDE]** `supabase functions deploy usign` (95/100), then `supabase functions deploy
  usign-public` (96/100), both reading verify_jwt from config.toml. Smoke without side effects:
  OPTIONS on each of the seven routes returns the CORS headers; POST `usign/nope` with a signed-in
  user's JWT returns 404 `unknown_route` listing the four routes; POST `usign-public/nope` returns
  404 listing the three routes; POST `usign-public/session` with `{"token":"x"}` returns 404
  `invalid_token`.
- **U.2 [JOINT]** Only now merge the branch to `main` (Vercel deploys the new bundle). Smoke on the
  live domain: send a throwaway envelope from /esign, sign it from the emailed link, confirm it
  seals (`usign/seal` invoked in the function logs, sealed + certified audit events) and that Verify
  reports it valid. Before 4.2 there is no signing key: `usign/seal` then answers 503
  `signing_authority_not_provisioned` and the envelope records `seal_failed`, which still shows the
  internal call reaches the new route.
- **U.3 [CLAUDE]** Once the function logs show no invocations of the old slugs for 24 h, delete all
  seven together: usign-provision-key, usign-send, usign-seal, usign-verify, usign-session,
  usign-sign and usign-decline (89/100). Not usign-seal before usign-sign: a signer still on the old
  bundle completes through the old usign-sign, which seals through the old usign-seal.
- **U.4 [CLAUDE]** Sentry now reports these as `usign/<route>` and `usign-public/<route>` (tag
  `route`); repoint any alert or saved search filtered on the old function names.

**Rollback:** until U.3, revert the merge. The old functions are still deployed, and `usign` /
`usign-public` can stay deployed alongside them.

---

## Quick reference — full secret/env inventory

**Vercel (build-time):** `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`,
`VITE_SUPABASE_PROJECT_ID`, `VITE_SENTRY_DSN`, `VITE_SENTRY_ENABLE`,
`VITE_STRIPE_PUBLISHABLE_KEY`, `VITE_APP_URL`.

**Supabase function secrets:** `APP_URL`, `PUBLIC_SITE_ORIGIN`, `ALLOWED_ORIGINS`,
`SES_AWS_ACCESS_KEY_ID`, `SES_AWS_SECRET_ACCESS_KEY`, `SES_AWS_REGION`,
`SES_CONFIGURATION_SET` (opt), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`AV_PROVIDER` + provider vars, `SENTRY_DSN_EDGE` (opt).

**Explicitly out of scope for this day** (tracked separately, not blockers to charging):
PRODA certification, NDIA aggregator, ATO STP SSP, HotDoc/Cliniko partner keys, the apex
domain cutover, and the §7 Senate-amendments review.
