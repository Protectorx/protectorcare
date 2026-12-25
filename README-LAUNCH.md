# ProtectorCare — Launch readiness

This repo is your **clean working baseline** for the ProtectorCare beta launch.
TypeScript clean · 196 tests passing · 0 lint errors · build OK.

## Quick start

```bash
npm install                    # ~1 min
cp .env.example .env           # then fill in real values (npm run build also needs VITE_APP_URL, the app's own address)
npm test                       # expect 196 passing, 0 failing
npm run build
npm run dev                    # http://localhost:8080
```

## What's in here

| File | What it does |
|---|---|
| `OPERATIONAL_READINESS.md` | The launch checklist (Tier 0 → Tier 5). Hand this to Claude Code. |
| `CHANGES.md` | What was fixed vs. the original codebase. |
| `.env.example` | Every env var the app and edge functions need, with comments. |
| `.github/workflows/ci.yml` | CI: lint, typecheck, tests, build on pull requests and main (draft PRs once marked ready; see the file for the paths that skip it). |
| `vercel.json` | Deploy config with HSTS, CSP-ready headers, asset caching. |
| `public/robots.txt` | Set to **disallow all** during beta. Swap to GA version when launching publicly. |
| `docs/proda-setup.md` | PRODA B2B deploy steps + operational runbook. |
| `docs/legacy/` | Prior audit docs from earlier sessions (cross-reference before redoing work). |
| `src/integrations/supabase/db.ts` | Centralized `any`-cast escape hatch. Paydown path documented inline. |

## Starting Claude Code

```bash
git init                       # if not already
git add -A
git commit -m "baseline: v5 clean launch package"
claude                         # opens interactive session
```

Then in Claude Code, paste:

> Read `OPERATIONAL_READINESS.md` and all files in `docs/legacy/`.
> Cross-reference: for each item in OPERATIONAL_READINESS.md, check whether
> the legacy docs already addressed it. Produce a single unified status
> table: item, status (done / in-progress / not-started / unclear),
> evidence. Don't start any work yet — just give me the consolidated
> picture so I can pick what to do first.

## The 5 things that block launch hardest (do these first)

1. **Rotate any secret that touched the old committed `.env`** — keys remain valid even after deletion. See `OPERATIONAL_READINESS.md` § 0.2.
2. **Wire CI on `main`** — the workflow is already at `.github/workflows/ci.yml`; just enable branch protection in GitHub settings. § 0.3.
3. **Enable PITR backups** in Supabase — one bad migration without PITR = unrecoverable NDIS data loss. § 0.4.
4. **Verify Supabase region is `ap-southeast-2`** (Sydney). NDIS sensitive data MUST stay in Australia. § 2.2.
5. **Set up Sentry DSNs** and smoke-test that errors flow through. § 1.2.

## Items deferred to product owner / lawyer

- Privacy Policy + APP compliance (Tier 2.1)
- NDIS Practice Standards data-residency verification (Tier 2.2)
- Australian Consumer Law + GST setup (Tier 2.4)
- Cyber liability + Professional indemnity insurance (Tier 5)

## Known stubs that block specific revenue paths

- **`submit-ccs-claims/index.ts`** — childcare claim submission is a placeholder. Real CCSS B2G integration is a multi-week build (Services Australia developer registration, SessionReport XML, error mapping).
- **`docs/proda-setup.md`** — PRODA implementation is real and well-tested, but the NDIS Bulk Payment Request payload mapping inside `submit-proda-claims` is a stub.
