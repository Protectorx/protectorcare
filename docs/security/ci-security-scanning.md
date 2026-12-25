# CI security scanning

Automated security checks in the pipeline. Maps to **ISO 27001 Annex A.8.8** (technical vulnerability
management) and **A.8.29** (security testing in development). Added 2026-07-29.

## What runs, and where

| Check | Workflow | Gates on | SoA control |
|---|---|---|---|
| **Dependency audit** | `.github/workflows/dependency-audit.yml` | npm `audit` job: HIGH/CRITICAL advisories in **production** deps (`audit-ci --config audit-ci.jsonc`, `skip-dev`). `laya-audit` job: **any** known vulnerability in laya-server's pinned Python deps (`pip-audit`) | A.8.8 |
| **Dependabot** | `.github/dependabot.yml` | Weekly update PRs for npm (`/` and `/clamav`) + GitHub Actions | A.8.8 |
| **Semgrep (SAST)** | `.github/workflows/semgrep.yml` | ERROR-severity findings across `p/typescript`, `p/react`, `p/owasp-top-ten`, `p/secrets` | A.8.8, A.8.29 |
| **Security catalogue gate** | `.github/workflows/db-regression.yml` (`supabase/tests/security_catalogue_gate_regression.sql`) | Whole-schema checks on the database built from the pull request's own migrations: anon-executable SECURITY DEFINER functions, RLS on every table, the auditor write-block, `true` write policies. The cross-tenant SQL suites run in the same job | A.8.29 |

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
- **The security catalogue gate** runs in DB regression, on pull requests and pushes to `main` that change
  `supabase/**` (edge function code aside): the migrations, the SQL suites or the build.
- Draft pull requests run none of them; marking one ready for review does. A newer push to a pull request
  cancels its run in progress.
- GitHub's path filters look at only the first 300 changed files. For a pull request that changes more,
  `large-pr.yml` starts the path-filtered workflows in full on its branch, and again on `main` when it
  merges. CI, DB regression, Backend (Rust), Dependency audit and Docs staleness can also be run by hand
  from the Actions tab.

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

## Tuning

- **A high with no non-breaking fix:** assess it. If it's genuinely not reachable or the fix is a tracked
  major upgrade, add the advisory ID to `audit-ci.jsonc`'s `allowlist` with a one-line rationale **and** a
  risk-register entry. Never just drop the gate or downgrade the threshold to hide it.
- **Semgrep noise:** add a `.semgrepignore` or per-rule `# nosemgrep:` comments with a justification. Prefer
  narrowing rules over dropping `--error`.
- **Build-tool advisory in the prod gate:** it means the tool is miscategorised — move it to
  `devDependencies` (build tools never ship to the browser), don't allowlist it.

## Security-test project (retired 2026-12-25)

From 2026-08-04 the `RLS & authorization integration` workflow ran the live isolation suites against a
separate Supabase project, a schema-only copy of production. That project never saw a pull request's
migrations, so it only ever tested what had already been applied to it. The workflow was disabled on
2026-12-19, the owner deleted the project on 2026-12-25, and the workflow file was then removed.

What took over, and what has no runner yet:

- **The whole-schema checks** (anon-executable SECURITY DEFINER functions, RLS on every table, the auditor
  write-block, `true` write policies) run as `supabase/tests/security_catalogue_gate_regression.sql` (#145)
  in DB regression, on the database built from the pull request's own migrations. That suite holds the
  allowlists; `security-definer-guard.test.ts` reads them from it, so there is one copy of each.
- **Tenant isolation inside the database** is covered by the SQL suites in the same job, among them
  `cross_tenant_matrix_regression.sql`, `cross_tenant_function_guards_regression.sql`,
  `cross_tenant_write_ties_regression.sql`, `storage_path_ties_regression.sql` and
  `storage_audit_ties_regression.sql`.
- **The live Auth and Storage isolation suites** have no runner. These are the vitest files that sign real
  users in or upload real files through a Supabase project: the users of `src/test/setup-service-role.ts`
  and the files that read the same `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` variables
  (`cross-tenant-rls`, `security-definer-guard`, `worker-scoped-rls`, `files-bucket-isolation`,
  `employee-docs-isolation` and others). Without those variables they skip, so a green `test` job says
  nothing about them. They stay until the Rust backend's isolation tests take that role. Never point
  them at production: they create and delete tenants.

## Enforcement gap: the checks report, they do not block

Every check on this page is **advisory only**: none can prevent a merge or push. Branch protection and
rulesets are unavailable on this repository's plan (private repo on a personal GitHub Free account).
Verified 2026-08-04 with an org-admin token:

```
PATCH /repos/Protectorx/protectorcare/branches/main/protection/required_status_checks
POST  /repos/Protectorx/protectorcare/rulesets
  → 403 "Upgrade to GitHub Pro or make this repository public to enable this feature."
```

The 403 is the plan, not a token scope — the same token administers secrets and merges PRs.

**To actually gate merges, one of:**

1. **GitHub Pro** (~US$4/month on the personal account) — unlocks protected branches and rulesets for
   private repos. Then set `Build-from-migrations + SQL regressions` (and `Test, lint, typecheck, build`)
   as required checks on `main`. This is the recommended path: it is the only option that gates merges
   without disclosing the codebase.
2. **Transfer to a GitHub organisation on a paid plan** — same capability, useful if more than one
   person will ever contribute.
3. ~~Make the repository public~~ — **do not.** This is a health-adjacent platform handling NDIS and
   aged-care participant data under the Privacy Act 1988. Publishing the source would expose the
   full security architecture, RLS topology, and edge-function logic, and git history contains a
   since-rotated shared test password. The disclosure is effectively irreversible (forks, caches,
   scrapers). Never trade confidentiality for a merge gate.

**Until then**, the standing rule is procedural: **read DB regression's result before merging.** It is
the check that proves the schema-wide gates and cross-tenant isolation inside the database still hold on
the pull request's own migrations. A red run means one of those guarantees has broken. No job checks the
live Auth and Storage paths until the Rust backend's isolation tests run (see above).
