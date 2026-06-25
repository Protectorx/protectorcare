# v5 — Launch-ready package

**Base:** Jun 4 `unified-business-hub-main` zip · **All prior v4 fixes** + Tier 0/1 operational scaffolding.

## Verified green
- ✅ TypeScript clean
- ✅ 196 tests passing, 0 failing
- ✅ 0 lint errors (1342 tracked `any` warnings, non-blocking)
- ✅ Build succeeds (entry ~81 kB gzip, down from 338 kB)
- ✅ 927 npm packages (down from 1,253 — web3 deleted)

## What v5 adds on top of v4

### Operational scaffolding (new in v5)
- **`.env.example`** — every var the app + edge functions need, with comments and category split (client-exposed vs. edge-function secrets).
- **`.github/workflows/ci.yml`** — full CI: lint, typecheck, test, build. Enable branch protection in GitHub settings → require this check before merge.
- **`vercel.json`** hardened with HSTS, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, and immutable cache for `/assets/`.
- **`public/robots.txt`** set to `Disallow: /` for beta. Includes inline instructions for the GA-time replacement. Original backed up as `public/robots.txt.original`.
- **`docs/proda-setup.md`** — full PRODA B2B deploy steps + operational runbook (extracted from the April-27 PRODA-fixes zip).
- **`README-LAUNCH.md`** — quick-start, file map, and the exact Claude Code starter prompt.

### All v4 fixes (carried forward)
- VoIP UI/handler/state/phantom module removed (was fake, no real backend)
- `src/lib/web3/wallet-provider.ts` deleted (orphaned, was dragging 328 packages)
- 283 Supabase `any` casts centralized into `src/integrations/supabase/db.ts` with documented paydown path
- `vite.config.ts` `manualChunks` splitting heavy vendors
- `eslint.config.js` rebuilt with Deno overrides and warning-level `any`
- `src/integrations/supabase/client.ts` env-tolerance in test mode (fixed 5 pre-existing test failures from the Jun 4 base)
- `MessagingCenter` `useAuth()` hooks violation (runtime crash) removed
- 3 stale tests fixed (schads "thursday", client-mgmt "services", workflows "voip")
- `command.tsx` / `textarea.tsx` empty interfaces → type aliases
- `url-sanitizer` regex cleaned

### All Jun-4-base fixes (kept)
- Free tier `maxModules` 4 across tests + code + atomic-onboard
- Professional tier `-1` (unlimited)
- `submit-ccs-claims` parse error fixed
- Committed `.env*` files removed; `.gitignore` updated
- DB migration `20260604120000_max_modules_default_4.sql` aligning column default

## Quick start

```bash
npm install
cp .env.example .env           # then fill in real values
npm test                       # expect 196 passing
npm run build
```

## Next: launch readiness

Open `OPERATIONAL_READINESS.md` and `README-LAUNCH.md`. The 5 hardest blockers are:

1. **Rotate any secret that was in the committed `.env`** — it's still in git history
2. **Enable CI branch protection** in GitHub settings (workflow is ready)
3. **Enable PITR backups** in Supabase
4. **Verify Supabase region is `ap-southeast-2` (Sydney)** for NDIS data residency
5. **Set Sentry DSNs** + smoke-test error flow

Use Claude Code to work through the rest of `OPERATIONAL_READINESS.md` Tier by Tier.

## Known stubs (revenue-blocking until built)

- `submit-ccs-claims/index.ts` — childcare CCSS B2G is a placeholder; multi-week build
- `submit-proda-claims/index.ts` — PRODA auth/token layer is real, but the NDIS Bulk Payment Request body mapping is still TODO
