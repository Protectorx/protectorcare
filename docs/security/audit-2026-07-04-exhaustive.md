# ProtectorCare — Exhaustive Repository Audit Report

**Date:** 2026-07-04  
**Ground truth:** `git ls-files` → **N = 798** files  
**Coverage gate:** **798 / 798 inspected (100%)** — see `audit-progress.md`  
**Build:** `npm run build` ✅  
**Tests:** 196 passed, 35 skipped (integration/RLS suites require live Supabase secrets)

---

## Executive Summary

ProtectorCare is a large, mostly coherent Vite/React/Supabase SaaS with strong tenant scaffolding (RLS migrations, `ProtectedRoute`, module gating, edge-function auth patterns). **No compile-time broken imports** were found; SPA routing is complete for all `MODULE_REGISTRY` routes (prior `/discuss`, `/knowledge`, `/helpdesk` 404s are fixed via `ModulePlaceholder`).

**Primary launch risks** are not wiring bugs but **government-integration stubs presented as operational flows**:

1. **NDIS PRODA live claim submission** is intentionally blocked (`vendor_registration_required`).
2. **CCSS childcare claim submission** is intentionally blocked (same gate).
3. **Beam super clearing** records `manual_pending` server-side but the client adapter **always reports `submitted`**, causing false success toasts and DB status drift.
4. **Marketing modules** (`email-marketing`, `sms-marketing`, `social-marketing`) are registry-`installed` and fully routed, but pages show `StubBanner` — no outbound send/publish.

Secondary systemic issues: **module dependency chains are only enforced at App Store install time**, not at route access; **many React Query `queryFn`s ignore Supabase errors** (silent empty UI); **35 integration tests skipped in CI** including cross-tenant RLS.

---

## Severity-Ranked Issues

| Severity | Issue | File:Line | Why it breaks | Fix |
|----------|-------|-----------|---------------|-----|
| **BLOCKER** | Super batch falsely reported as submitted | `src/lib/super-provider-adapter.ts:66-70` | Edge fn returns `status: "manual_pending"` (`supabase/functions/submit-super-batch/index.ts:203-204,251-256`) but `BeamAdapter` hardcodes `status: "submitted"`. `SuperBatchManager` success toast (`src/components/finance/SuperBatchManager.tsx:72-73`) fires; finance staff believe super is lodged when it is not. | Map `data.status` from invoke response; treat `manual_pending` as non-success; surface explicit manual-lodgement UX. |
| **BLOCKER** | NDIS PRODA live submission not implemented | `supabase/functions/submit-proda-claims/index.ts:216-248`, `377-393` | Handler mints token then **always** returns HTTP 412 `vendor_registration_required`; `submitClaimsToNdis()` throws if called. UI can show success wording when `submitted_count=0` (`src/components/client-management/NDISClaimsManager.tsx:185`). | Wire NDIA B2B endpoint or gate UI submit button until live; fix success toast to require `submitted_count > 0`. |
| **BLOCKER** | CCSS live submission not implemented | `supabase/functions/submit-ccs-claims/index.ts:148-178` | Pending claims never leave queue; returns 412 `vendor_registration_required`. Childcare Billing exposes Submit actions (`src/pages/ChildcareBilling.tsx:158-226`). | Complete CCSS B2G signing/submit or disable submit CTA with integration-status banner. |
| **HIGH** | Duplicate super batch rows on submit | `src/lib/super-provider-adapter.ts:138-157` + `supabase/functions/submit-super-batch/index.ts:211-226` | Client inserts `super_batches` draft, then edge fn inserts **another** batch for same payroll run (idempotency key only on edge path). Reconciliation/reporting sees orphan drafts. | Single writer: either client-only draft + edge update, or edge-only insert; delete redundant client insert. |
| **HIGH** | Marketing modules marked `installed` but non-functional | `src/lib/modules.ts:83-86`, `src/pages/EmailMarketing.tsx:43`, `src/pages/SmsMarketing.tsx:84`, `src/pages/SocialMarketing.tsx:94` | App Store/sidebar sell “Email/SMS/Social Campaigns” as installed modules; pages explicitly state nothing is sent/published. Misleading for paid tiers. | Set registry `status: "coming_soon"` or `available`, or implement send/publish pipelines. |
| **HIGH** | Module dependencies not enforced at route level | `src/components/ProtectedRoute.tsx:134-137`, `src/lib/modules.ts:51-58,106-107` | `resolveDependencies()` only used in App Store install (`src/pages/AppStore.tsx:101-108`). User can enable `childcare-billing` without `childcare`, `agents` without `ai`, `payroll` without `hr` via direct DB/API. Partial mitigation: `ChildcareBilling` checks capabilities (`src/pages/ChildcareBilling.tsx:86-97`). | In `ProtectedRoute` or `isModuleEnabled`, require transitive deps from `resolveDependencies()`. |
| **HIGH** | Cross-tenant RLS tests skipped in CI | `src/test/cross-tenant-rls.test.ts:34-39`, `.github/workflows/ci.yml:25-26` | 6 cross-tenant boundary tests never run without Supabase secrets. Regressions in RLS policies undetected pre-merge. | Add CI job with test Supabase project secrets; fail PR if skipped. |
| **HIGH** | Widespread Supabase query errors swallowed | e.g. `src/hooks/use-tenant-modules.ts:22-27`, `src/pages/EmailMarketing.tsx:26-27`, `src/pages/Timesheets.tsx:50-55`, `src/pages/Approvals.tsx:26-28` | `error` destructured but never checked; returns `undefined` → empty tables, no error state. Masks auth/RLS failures as “no data”. | `if (error) throw error` in all queryFns; add error boundaries/toasts. |
| **MED** | PRODA success toast on zero submissions | `src/components/client-management/NDISClaimsManager.tsx:174-186` | Checks `data.ok === false` but 412 responses may surface via `error`; on partial path shows “X/Y submitted” when Y=0. | Handle 412/`vendor_registration_required`; toast.info/warn instead of success. |
| **MED** | `notifyManager` queries roles without tenant filter | `src/lib/notification-dispatcher.ts:113-116` | Selects all `manager` roles globally, then filters profiles by tenant. Relies on profile join; extra load + fragile if role rows lack tenant scoping. | Add tenant-scoped join or `get_user_tenant_id` filter on roles. |
| **MED** | Notification deep links invalid | `src/lib/notification-dispatcher.ts:62-64` | Builds `/${entityType}/${entityId}` (e.g. `/shift/uuid`) — no such routes in `src/App.tsx`. Click → 404. | Map entity types to real routes (`/client-management`, `/finance`, etc.). |
| **MED** | App Store module query omits explicit tenant filter | `src/pages/AppStore.tsx:37-41` | `tenant_modules` fetched with only `is_enabled=true`. Safe if RLS holds; dangerous if policy regresses. | Add `.eq("tenant_id", tenant.id)` defense-in-depth. |
| **MED** | Agent chat falls back to anon key | `src/pages/AgentsApp.tsx:108-109`, `src/components/AIChat.tsx:39` | If session missing, uses publishable anon JWT for `agent-engine` streaming. Edge fn must reject; client shouldn't attempt. | Require session; show re-login prompt. |
| **MED** | `.env.example` documents Paddle; code uses Stripe | `.env.example:32-36`, `src/lib/stripe.ts:14-19`, `supabase/functions/stripe-checkout/index.ts:1` | Ops may configure wrong payment provider secrets. | Update `.env.example` to Stripe; remove stale Paddle refs or mark deprecated. |
| **MED** | `sales-agent` status `available` but fully routed | `src/lib/modules.ts:87`, `src/App.tsx:311` | Module installable and reachable; inconsistent with “available” semantics vs `installed`. | Align status or add `ModuleComingSoon` gating for `available`. |
| **MED** | Super batch client update ignores `manual_pending` | `src/lib/super-provider-adapter.ts:180-182` | Maps only `submitted`/`failed`; edge `manual_pending` coerced to `failed` or wrong branch after adapter bug fixed. | Extend status enum + UI badges for `manual_pending`. |
| **MED** | Beam API stub documented but adapter name implies live | `supabase/functions/submit-super-batch/index.ts:197-198`, `src/lib/super-provider-adapter.ts:36-37` | `BEAM_API_KEY` unused; provider labeled “beam” in UI. | Rename provider to `manual` default; hide Beam until implemented. |
| **MED** | CCSS private key upload UI missing | `src/pages/ChildcareBilling.tsx:620` | TODO references `ccss_set_private_key`; credential setup incomplete without manual SQL/admin. | Build key-upload UI calling secure RPC/edge endpoint. |
| **MED** | DD authorisation not integrated with Basiq | `supabase/functions/record-dd-authorisation/index.ts:7` | Direct-debit auth recorded locally only. | Wire Basiq `debit_request` or mark feature preview. |
| **LOW** | `dev_bypass=true` skips all auth/module gates (dev only) | `src/components/ProtectedRoute.tsx:17-22,62-64` | Intentional demo mode; disabled in prod (`import.meta.env.PROD`). Document for sales demos. | None required; ensure prod builds never honor bypass. |
| **LOW** | Coming-soon modules in Operations bundle | `src/lib/modules.ts:163` (`discuss` in APP_BUNDLES) | Bundle advertises Team Chat which is `coming_soon`. | Remove from bundle or mark bundle caveat. |
| **LOW** | Worker sidebar allows `discuss` (coming soon) | `src/components/AppSidebar.tsx:129` | Workers see Team Chat link → placeholder/dead-end. | Remove `discuss` from `WORKER_ALLOWED_IDS` until live. |
| **LOW** | PAYG shade-in phase TODO | `src/lib/payg-tax.ts:53` | Minor tax calc gap for $26k–$32.5k band. | Implement V1.1 shade-in. |
| **LOW** | Calendly booking not wired | `src/components/landing/HeroSection.tsx:9`, `src/pages/Landing.tsx:38` | Falls back to mailto when `VITE_CALENDLY_URL` unset. | Set env or remove CTA. |
| **LOW** | PWA/main bundle size warning | `npm run build` output | Main chunk ~1.4MB gzip 428KB. Performance, not correctness. | Code-split heavy deps (xlsx, pdf, mammoth). |
| **LOW** | Printer integration duplicate invoke paths | `printer-integration/src/hooks/usePrint.ts`, `src/hooks/use-print-document.ts` | Two parallel print clients; maintenance burden. | Consolidate on shared hook. |
| **LOW** | Edge fn `get-paddle-price` referenced only in comment | `supabase/functions/stripe-checkout/index.ts:1` | No dangling invoke; comment stale. | Remove comment reference. |

---

## Confirmed Missing / Stubbed Features

| Feature | Registry status | Evidence | User-visible behavior |
|---------|-----------------|----------|------------------------|
| NDIS PRODA live claim submit | `installed` (Client Management) | `submit-proda-claims` returns 412; `submitClaimsToNdis` not implemented | Claims queued; manual submission |
| CCSS childcare claim submit | `installed` (Childcare Billing) | `submit-ccs-claims` returns 412 | Claims stay pending |
| Beam super clearing house | `installed` (Payroll) | `submit-super-batch` → `manual_pending` | Batch recorded, not lodged |
| Email campaign delivery | `installed` | `EmailMarketing.tsx` StubBanner | Drafts only |
| SMS campaign delivery | `installed` | `SmsMarketing.tsx` StubBanner | Drafts stored in `email_campaigns` with `[SMS]` prefix |
| Social post publishing | `installed` | `SocialMarketing.tsx` StubBanner | Local planner only |
| Team Chat (`discuss`) | `coming_soon` | Route → `ModulePlaceholder` | Placeholder UI |
| Knowledge Base | `coming_soon` | Route → `ModulePlaceholder` | Placeholder UI |
| Helpdesk | `coming_soon` | Route → `ModulePlaceholder` | Placeholder UI |
| CCSS private key upload UI | partial backend | `ChildcareBilling.tsx:620` TODO | Manual/ops setup |
| Basiq direct-debit authorisation | partial | `record-dd-authorisation` TODO | Local record only |
| NDIS price lookup in display formatter | partial | `src/lib/display-format.ts:31` TODO | Hardcoded/fallback pricing |
| Duffel flights integration | edge fn exists, unused | `supabase/functions/duffel-flights/` | Dead code for care SaaS |
| Paddle billing | removed | Stripe replaces; DB columns retain `paddle_*` names | Legacy naming only |

---

## Module Dependency Chain Verification

| Chain | Declared in `modules.ts` | Enforced at install | Enforced at route | Runtime fallback |
|-------|-------------------------|---------------------|-------------------|------------------|
| Worker Portal → Client Management | ✅ `dependencies: ["client-management"]` | ✅ App Store | ⚠️ Worker route gates `moduleId="client-management"` not `worker-portal` | Works if CM enabled |
| Childcare Billing → Childcare | ✅ | ✅ | ⚠️ Route checks `childcare-billing` module only | ✅ `useTenantCapabilities` blocks UI |
| AI Agents → AI Assistant | ✅ | ✅ | ❌ | Agents page loads without AI module |
| Sales Agent → CRM + Agents | ✅ | ✅ | ❌ | Route active when installed |
| Payroll → HR | ✅ | ✅ | ❌ | Payroll may run without HR data |
| Planning → HR | ✅ | ✅ | ❌ | Rostering may lack employee records |
| Auditor Portal → Compliance Docs | ✅ | ✅ | ❌ | Public `/auditor` route separate |
| Subscriptions → Finance | ✅ | ✅ | ❌ | — |

**No circular dependencies** detected in `MODULE_REGISTRY`.

---

## API / Edge Function Wiring

### Client → Edge (all invoked functions exist on disk)

All `supabase.functions.invoke()` and `/functions/v1/*` fetch targets resolve to directories under `supabase/functions/` except **`get-paddle-price`** (comment-only legacy reference).

### Edge functions deployed but not invoked from frontend (expected: cron/webhooks)

`auth-email-hook`, `auto-reorder`, `bulk-upload-compliance`, `check-rate-updates`, `childcare-compliance-daily-checks`, `duffel-flights`, `handle-email-suppression`, `health`, `payments-webhook`, `preview-transactional-email`, `process-email-queue`, `qualification-expiry-reminders`, `record-dd-authorisation`, `security-scan`, `agent-trigger`, `dlq-processor`, etc.

### SPA 404 root causes (resolved)

| Former gap | Fix location |
|------------|--------------|
| `/discuss`, `/knowledge`, `/helpdesk` sidebar links → 404 | `src/App.tsx:338-340` → `ModulePlaceholder` |
| `/worker-portal`, `/family-portal`, `/auditor-portal` aliases | Redirects in `src/App.tsx:271-274` |
| Deep links from notifications | Still broken — see MED issue above |

`vercel.json` catch-all rewrite to `index.html` ✅ — client-side routing only.

---

## Supabase / RLS Notes

- **277 tables** tracked across migrations; bulk RLS enablement in early migrations (`20260309131104_*`, `20260408100543_*`) with per-table policies in follow-ups.
- Recent hardening migrations present: `20260628000400_lock_tenant_creation.sql`, `20260628000800_revoke_dangerous_security_definer_grants.sql`, `20260630000200_portal_tenant_isolation.sql`, `20260703000000_revoke_worker_mobile_issue_session_anon.sql`.
- **`tenant_modules` RLS** (`20260308125952_*:169-174`) scopes reads to user's tenant — mitigates App Store query omission.
- **Integration tests** for RLS (`cross-tenant-rls`, `family-portal-childcare`, `worker-mobile-auth`, `compliance-access-tokens`) **skipped without secrets** — treat RLS as unverified in CI.

---

## UI / UX Patterns Observed

- **Loading states:** Generally present on major pages (React Query `isLoading`).
- **Empty states:** `EmptyState` component used in several CM tabs; inconsistent elsewhere.
- **Error states:** Weak — many queries return empty arrays on failure (see HIGH issue).
- **Destructive actions:** `softDeleteMutation` used widely; some deletes lack confirmation dialogs (e.g. inventory product delete uses mutation directly).
- **Stub transparency:** Good where `StubBanner` used; bad where registry says `installed` without banner (Live Chat uses internal DB sessions only — no external widget).

---

## Files Written (audit artifacts only)

1. `audit-progress.md` — 798-line per-file checklist  
2. `audit-report-full.md` — this report  

**No source, config, or migration files were modified.**

---

## Recommended Fix Order

1. **Super batch status mapping** (BLOCKER — compliance/legal exposure)  
2. **NDIS/CCSS UI gating + honest messaging** (BLOCKER — customer trust)  
3. **Marketing module registry honesty or implementation** (HIGH — sales accuracy)  
4. **Route-level dependency enforcement** (HIGH — modular integrity)  
5. **Query error handling sweep** (HIGH — operability)  
6. **CI Supabase integration tests** (HIGH — security regression net)
