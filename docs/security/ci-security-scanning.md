# CI security scanning

Automated security checks in the pipeline. Maps to **ISO 27001 Annex A.8.8** (technical vulnerability
management) and **A.8.29** (security testing in development). Added 2026-07-29.

## What runs, and where

| Check | Workflow | Gates on | SoA control |
|---|---|---|---|
| **Dependency audit** | `.github/workflows/dependency-audit.yml` | npm `audit` job: HIGH/CRITICAL advisories in **production** deps (`audit-ci --config audit-ci.jsonc`, `skip-dev`). `laya-audit` job: **any** known vulnerability in laya-server's pinned Python deps (`pip-audit`) | A.8.8 |
| **Dependabot** | `.github/dependabot.yml` | Weekly update PRs for npm (`/` and `/clamav`) + GitHub Actions | A.8.8 |
| **Semgrep (SAST)** | `.github/workflows/semgrep.yml` | ERROR-severity findings across `p/typescript`, `p/react`, `p/owasp-top-ten`, `p/secrets` | A.8.8, A.8.29 |
| **RLS / authz integration** | `.github/workflows/security-tests.yml` | The cross-tenant isolation + SECURITY DEFINER guard suite | A.8.29 |

### Why `audit-ci` (not bare `npm audit`)
`audit-ci.jsonc` lets a specific, *assessed* advisory be allowlisted with a written rationale — so the gate
still fails on every **new** high/critical, while a known-and-deferred one doesn't wedge CI permanently red.
The allowlist file **is** the risk-acceptance record (cross-referenced from the risk register). Build-only
tooling (`vite`, `esbuild`, `workbox-build`, `@rollup/plugin-terser`, …) lives in `devDependencies`, so
`skip-dev` keeps it out of the *production* gate — those still get Dependabot PRs, they just don't block on
a runtime gate they never reach.

Currently allowlisted (1): `GHSA-337j-9hxr-rhxg` — react-router `deserializeErrors` SSR-hydration injection.
Not reachable (client-only SPA, no SSR); real fix is the react-router v6→v7 upgrade, tracked in the risk
register. Remove the entry after that upgrade.

When they run (changed 2026-12-19 to save GitHub Actions minutes; the repo is private on a free plan):

- **Semgrep** runs on every pull request and push to `main` (`p/secrets` looks at every file), and weekly
  for new rules.
- **Dependency audit** runs when a dependency file changes (`package.json`, `package-lock.json`,
  `audit-ci.jsonc`, laya-server's `requirements.txt`, `laya-pin.txt` or `Dockerfile`), and every Monday on
  `main` for newly published advisories. A red Monday run files an issue (`red-alarm.yml`); Dependabot
  alerts cover the days between.
- **RLS / authz integration** tests the test project as it stands, which no pull request's migrations
  reach. So it runs when its own files or packages change (`src/test/**`, `package*.json`,
  `vitest.config.ts`), every Monday on `main`, and by hand from the Actions tab. Run it by hand after
  applying migrations to the test project.
- Draft pull requests run none of them; marking one ready for review does. A newer push to a pull request
  cancels its run in progress.
- GitHub's path filters look at only the first 300 changed files. For a pull request that changes more,
  `large-pr.yml` starts the path-filtered workflows in full on its branch, and again on `main` when it
  merges. CI, DB regression, Backend (Rust),
  Security tests, Dependency audit and Docs staleness can also be run by hand from the Actions tab.

## Why Semgrep, not CodeQL

CodeQL code scanning needs **GitHub Advanced Security**, which is a paid add-on on **private** repos.
This repo is private, so an active CodeQL workflow would error on every run. Semgrep's OSS engine is free,
runs on private repos, and gates the build directly (no SARIF upload / GHAS required).

**Upgrade path:** if the repo moves to an org with GHAS (or is made public), add the standard CodeQL
workflow (`github/codeql-action`, language `javascript-typescript`, `queries: security-extended`) alongside
Semgrep. Until then, Semgrep is the SAST control of record.

## One-time setup you must do

### 1. Turn on Dependabot alerts (the vulnerability feed)
`.github/dependabot.yml` drives *update* PRs, but the alert feed is a repo setting:
**Settings → Code security → enable "Dependabot alerts" and "Dependabot security updates"** (free on private
repos). Without this, only scheduled version bumps run, not vuln-driven fixes.

### 2. Wire the RLS / authz integration gate
The isolation suite (`cross-tenant-rls`, `security-definer-guard`, `worker-scoped-rls`,
`files-bucket-isolation`, `employee-docs-isolation`, `security`) needs a live Postgres to prove anything.
In the normal `test` job it `describe.skip`s when creds are absent — i.e. it currently passes **without
testing isolation**. The `security-tests.yml` job fixes that: it **fails closed** until you configure it.

> ⚠ **Use a dedicated TEST Supabase project, never production.** The suite creates and deletes scratch
> tenants. Pointing it at prod would seed and delete data in prod.

Steps:
1. Create (or reuse) a **non-prod** Supabase project for tests.
2. Add three repo secrets (**Settings → Secrets and variables → Actions**):
   - `SECURITY_TEST_SUPABASE_URL`
   - `SECURITY_TEST_SERVICE_ROLE_KEY`
   - `SECURITY_TEST_ANON_KEY`
3. Make sure that project has the current schema/migrations applied.
4. Once the job is green, mark **"RLS & authorization integration"** a **required status check** in branch
   protection (Settings → Branches).

Until step 2 is done, this workflow shows **red on purpose** — that red is the honest signal that the
isolation gate isn't active yet. If you need to silence it temporarily, disable the workflow in the Actions
tab; don't delete it.

## Tuning

- **A high with no non-breaking fix:** assess it. If it's genuinely not reachable or the fix is a tracked
  major upgrade, add the advisory ID to `audit-ci.jsonc`'s `allowlist` with a one-line rationale **and** a
  risk-register entry. Never just drop the gate or downgrade the threshold to hide it.
- **Semgrep noise:** add a `.semgrepignore` or per-rule `# nosemgrep:` comments with a justification. Prefer
  narrowing rules over dropping `--error`.
- **Build-tool advisory in the prod gate:** it means the tool is miscategorised — move it to
  `devDependencies` (build tools never ship to the browser), don't allowlist it.

## Security-test project (wired 2026-08-04)

The `RLS & authorization integration` job is now wired. It runs against a **dedicated test project**,
never production:

- Project: `protectorcare-ci-test` — ref `qiktlavddcsrqhprpuku`, region `ap-southeast-2`, free tier ($0/mo).
- Repo secrets: `SECURITY_TEST_SUPABASE_URL`, `SECURITY_TEST_SERVICE_ROLE_KEY`, `SECURITY_TEST_ANON_KEY`.

**Why fidelity matters.** The gates in `security-definer-guard.test.ts` enumerate the *whole* schema
(anon-executable definer functions, RLS-enabled tables, permissive-true write policies, auditor
write-block coverage). Against a partial replica they pass trivially and produce false confidence —
worse than no gate. So the test project must stay a faithful copy of prod. Verified at wiring time:

| | prod | test |
|---|---|---|
| public tables | 334 | 334 |
| RLS-enabled | 334 | 334 |
| policies | 1551 | 1551 |
| functions | 313 | 313 |
| SECURITY DEFINER | 261 | 261 |
| ndis tables / extensions / storage buckets | 5 / 8 / 7 | 5 / 8 / 7 |

Re-check that parity table after any significant schema change; if test drifts below prod, the
gates are under-measuring.

**On every pull request (19 Dec 2026).** The same whole-schema checks also run in the DB regression job as
`supabase/tests/security_catalogue_gate_regression.sql`, on the database built from the pull request's own
migrations, so they no longer depend on this project being current (it never saw a PR's migrations, and is paused).
That suite holds the allowlists (anon-executable definer functions, auditor-writable tables, `true` write
policies); `security-definer-guard.test.ts` reads them from it, so there is one copy of each.

**How it was built.** Replaying the 365 local migrations gets ~94% of the way; the rest is the
documented ledger drift (DDL applied out-of-band, so some migrations reference objects that a
clean replay creates later or not at all). Objects that exist only in prod and had to be copied
from its catalog: `provider_remittances`, `employees.provider_id`, `client_shifts.provider_authorized_at`
/ `_by` / `subcontractor_liability`, several `sc_recommendations` AI columns, `rls_auto_enable()`
(+ its `ddl_command_end` event trigger, which is what keeps prod at 334/334 RLS), and
`authorize_shift()`. `pgcrypto` also has to be moved to `public` to match prod, or unqualified
`digest()` calls fail.

**Deliberately NOT replicated:** prod-specific seed data — the NDIS knowledge-article batches, the
8 `@prtcas.test` accounts, and the test-password rotation. The suites seed and tear down their own
scratch tenants, so none of it is needed, and copying real rows into a second project would be
gratuitous PII duplication.

**Maintenance:** the suites create and delete tenants, so never point these secrets at production.
If the test project is ever rebuilt, re-verify the parity table above before trusting a green run.

### Enforcement gap: the check reports, it does not block

`RLS & authorization integration` is green and meaningful, but it is **advisory only** — it cannot
prevent a merge or push. Branch protection and rulesets are unavailable on this repository's plan
(private repo on a personal GitHub Free account). Verified 2026-08-04 with an org-admin token:

```
PATCH /repos/Protectorx/protectorcare/branches/main/protection/required_status_checks
POST  /repos/Protectorx/protectorcare/rulesets
  → 403 "Upgrade to GitHub Pro or make this repository public to enable this feature."
```

The 403 is the plan, not a token scope — the same token administers secrets and merges PRs.

**To actually gate merges, one of:**

1. **GitHub Pro** (~US$4/month on the personal account) — unlocks protected branches and rulesets for
   private repos. Then set `RLS & authorization integration` (and `Test, lint, typecheck, build`) as
   required checks on `main`. This is the recommended path: it is the only option that gates merges
   without disclosing the codebase.
2. **Transfer to a GitHub organisation on a paid plan** — same capability, useful if more than one
   person will ever contribute.
3. ~~Make the repository public~~ — **do not.** This is a health-adjacent platform handling NDIS and
   aged-care participant data under the Privacy Act 1988. Publishing the source would expose the
   full security architecture, RLS topology, and edge-function logic, and git history contains a
   since-rotated shared test password. The disclosure is effectively irreversible (forks, caches,
   scrapers). Never trade confidentiality for a merge gate.

**Until then**, the standing rule is procedural: **read this job's result before merging.** It is the
only check that proves cross-tenant isolation, worker scoping, bucket isolation, and the four
schema-wide gates still hold. A red run means one of those guarantees has broken.
