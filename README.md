# ProtectorCare

> All-in-one care operations platform for Australian NDIS and Aged Care providers. Compliance-first shift management, rostering, invoicing, payroll, family/auditor portals, and an event-bus-driven automation layer.

App: https://app.protectorcare.com.au and https://app.prtcas.com.au (the owner sets which is canonical). The
marketing site, https://prtcas.com.au, is a separate project: never point the app's links at it.

## Stack

- **Frontend**: React 18 + TypeScript + Vite + Tailwind + shadcn/ui, PWA via Workbox
- **Backend**: Supabase (Postgres + Auth + Storage + Edge Functions in Deno)
- **Realtime**: Supabase Realtime for shift updates and presence
- **Offline**: Dexie (IndexedDB) with a custom sync engine (`src/lib/offline/`)
- **Observability**: Sentry on both the SPA (`src/lib/sentry.ts`) and all 49 edge functions (`supabase/functions/_shared/sentry-edge.ts`)
- **Tests**: Vitest with jsdom; ~28 unit/integration tests covering SCHADS/PAYG, RLS, auth flows, and regulatory rules

## Quick start (development)

```sh
npm install                # installs deps + activates the husky pre-push hook
cp .env.example .env       # fill in VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, VITE_SUPABASE_PROJECT_ID
supabase start             # local stack
supabase db reset --local  # build the local database from all migrations
npm run dev                # http://localhost:8080
```

Do not run `supabase db push` against production. Its migration history records most migrations under
other versions than the files here (they were applied through the dashboard and the MCP connector), so the
CLI sees ~390 files as unapplied: it refuses, and its suggested repair-then-push would replay them over
production. Apply a new migration to production as a single migration, then check it there.

## Scripts

| Command            | What it does                                            |
| ------------------ | ------------------------------------------------------- |
| `npm run dev`      | Vite dev server (port 8080)                             |
| `npm run build`    | Production build (`dist/`); needs `VITE_APP_URL` (below) |
| `npm test`         | Run Vitest once (CI mode)                               |
| `npm run lint`     | ESLint                                                  |
| `npm run typecheck`| `tsc --noEmit` against `tsconfig.app.json`              |

`.husky/pre-push` runs lint + typecheck + tests on every push. Bypass with `--no-verify` only in emergencies.

## Production launch checklist

These are infrastructure switches, not code changes — verify each in the Supabase dashboard before the first paying tenant goes live.

### Auth (Authentication → Configuration)

- [ ] Email confirmation: **ON**
- [ ] Leaked-password (HaveIBeenPwned) check: **ON**
- [ ] Minimum password length: 8+

### URL configuration (Authentication → URL Configuration)

- [ ] Site URL: the canonical app domain, `https://app.protectorcare.com.au` or `https://app.prtcas.com.au`
- [ ] Redirect URLs include `https://app.protectorcare.com.au/**` and `https://app.prtcas.com.au/**` (not the marketing site, `https://prtcas.com.au`)

### SMTP (Authentication → SMTP)

- [ ] Custom SMTP configured against a verified sender domain (not Supabase default in prod)
- [ ] Send a test email and confirm it arrives, not in spam

### Storage

- [ ] `avatars` bucket: `public = false` (migration enforces this; confirm)
- [ ] `compliance-docs` bucket: `public = false`

### Database

- [ ] Point-in-time recovery enabled (Pro plan)
- [ ] Run `SELECT * FROM v_system_health;` — every column should be healthy (see RUNBOOK.md §3)

### One app address, in four places

The app's address is held in four settings, and all four must be the same canonical origin (`https://app.protectorcare.com.au` or `https://app.prtcas.com.au`, whichever the owner chooses):
- `VITE_APP_URL` (the browser bundle, on Vercel);
- `APP_URL` (the edge-function secret);
- `public.app_url_setting` (the database);
- `SITE_URL` (the Rust API).

Where `PUBLIC_SITE_ORIGIN` or `ALLOWED_ORIGINS` are set, they must include it. If they differ, the links in one place go to a domain the others do not accept: for example, campaign unsubscribe links whose page is then refused by CORS.

### App address in the database

- [ ] Campaign emails link to the app's `/unsubscribe` page at the address in `public.app_url_setting`. Without it a campaign is refused (when sent or scheduled) with `app_url_not_configured`. Set it once in the SQL editor, to the same origin as `APP_URL`: `insert into public.app_url_setting (app_url) values ('<canonical app origin>') on conflict (singleton) do update set app_url = excluded.app_url, updated_at = now();`

### Edge-function secrets (`supabase secrets set …`)

| Secret                       | Purpose                                                      |
| ---------------------------- | ------------------------------------------------------------ |
| `SENTRY_DSN_EDGE`            | Server-side Sentry. Required for edge-function error capture |
| `DLQ_CRON_SECRET`            | `X-Cron-Secret` for `dlq-processor` from pg_cron             |
| `APP_URL`                    | The app's own origin (`https://app.protectorcare.com.au` or `https://app.prtcas.com.au`). Every link a function builds into the app uses it; without it those functions refuse (`app_url_not_configured`). Never the marketing site |
| `PUBLIC_SITE_ORIGIN`         | CORS allowlist for some functions. Not used for links. Unset: `APP_URL`'s origin where it used to default to the marketing site (compliance downloads and verification, unsubscribe), `*` where it did before |
| `ALLOWED_ORIGINS`            | Comma-separated allowlist for PHI endpoints (family portal); unset, `APP_URL`'s origin |
| `ENVIRONMENT`                | Set to `production` to enable seed/preview guards            |
| `PREVIEW_API_KEY`            | Dedicated key for `preview-transactional-email` (recommended)|
| `INTERNAL_AGENT_SECRET`      | Reserved for future HMAC-signed inter-function calls         |
| `LOG_LEVEL`                  | Default `info`; bump to `debug` during investigations        |

### Environment (Vercel or whatever hosts the SPA)

- [ ] `VITE_APP_URL` = the canonical app domain, `https://app.protectorcare.com.au` or `https://app.prtcas.com.au`, as a bare https origin. Set it on Vercel for both Production and Preview. When it is unset, the build uses `VERCEL_PROJECT_PRODUCTION_URL`, which is the project's shortest production domain, not necessarily the canonical one. A build with neither fails (`scripts/app-url.mjs`). So does one whose address is not a bare https origin, and so does one pointed at the marketing site.
- [ ] `VITE_SENTRY_DSN=…` + `VITE_SENTRY_ENABLE=true`
- [ ] `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID` from the Supabase project page

### Robots / SEO

The repo ships `public/robots.txt` with a blanket `Disallow: /` for beta. Replace with the GA template (commented inline in that file) on launch day.

## Smoke test (fresh-tenant end-to-end)

Run this on a brand-new email before every release. Any failed step blocks the deploy.

1. Sign up → confirm email → land on dashboard
2. Onboarding wizard: enter company name → tenant provisioned via `atomic-onboard`
3. HR → Add worker → send team invite → worker accepts → appears in HR
4. Client Management → New client → enter NDIS number → budget allocated
5. Upload care plan PDF → AI extraction runs → plan appears
6. Rostering → Create shift → assign worker → save
7. Worker Portal → Check in (geofence) → 7-step compliance wizard → check out
8. Finance → Invoice auto-generated and linked to shift (`source_id` set)
9. Payroll → Run payroll for period → SCHADS rates applied → payslip generated
10. Client Management → NDIS Claims → claim appears in `proda_claim_queue`
11. Family portal → verify with NDIS# + DOB → bearer token issued (one-time) → portal payload renders

## Architecture

```
React SPA  ─►  Supabase JS SDK
              │
              ├─► Postgres (multi-tenant, RLS enforced on every table)
              ├─► Auth (email/password + Google OAuth)
              ├─► Storage (avatars, compliance-docs)
              └─► Edge Functions (Deno) — 49 functions, all Sentry-wrapped
                    │
                    └─► Anthropic / Stripe / Twilio / Basiq / NDIA / Beam / AWS SES

Events:
  emitEvent()  ─►  INSERT system_events  ─►  system_events_dispatch_agent
                                              └─► trigger_agent_on_event()
                                                    └─► agent-trigger (edge fn)
                                                          └─► agent-engine
                                                                └─► downstream actions / emitEvent
                                                                      └─► dead_letter_events on failure
                                                                            └─► dlq-processor retries (backoff)
```

## Business rules

Owner-set rules live in [`docs/business-rules.md`](./docs/business-rules.md), each with the places it
is enforced. Read it before changing anything a rule covers. Key rule (BR-1): **care-provider
subcontractors are not NDIS- or aged-care-registered and operate under PRTCAS.** A registered provider
chooses a plan for its own tenancy instead. Plan-management and support-coordination firms have their own
portal and registration and aren't covered.

## Operations

- Runbook: [`RUNBOOK.md`](./RUNBOOK.md) — event-bus reset, DLQ drain, service-role key rotation, incident playbooks
- Restore drill: [`docs/RESTORE-DRILL.md`](./docs/RESTORE-DRILL.md) — quarterly PITR rehearsal
- Production hardening notes: [`LAUNCH_PUNCHLIST.md`](./LAUNCH_PUNCHLIST.md) — historical security/correctness audit + change log

## Contributing

1. Care-specific UI lives in `src/components/client-management/`, `src/components/compliance/`, `src/components/finance/`.
2. Engine logic (SCHADS, PAYG, payroll, funding) lives in `src/lib/`.
3. Edge functions are in `supabase/functions/` — every new one must use `serveWithSentry` and the `_shared/log.ts` helper.
4. Every schema change is a migration in `supabase/migrations/` named `YYYYMMDDhhmmss_*.sql`.
5. SCHADS/PAYG/super math changes must come with tests in `src/test/`.

## License

Private and proprietary. Not redistributable.
