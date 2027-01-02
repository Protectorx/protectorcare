# Private-repository branch-protection rollout

This is a prepared rollout, not an applied setting. The repository remains private. Apply only after the Wave 1 pull request is merged and every named check has completed successfully on a real pull request.

## Target rules for `main`

- Require a pull request before merging; one approving review.
- Dismiss stale approvals when new commits arrive.
- Require review from Code Owners once the relevant owners are assigned.
- Require conversation resolution.
- Require branches to be up to date before merging.
- Required checks:
  - `Test, lint, typecheck, build`
  - `Plain-Postgres build, SQL suites, API tests`
  - `Dependency audit`
  - `Laya server dependency audit`
  - `Cargo dependency audit`
  - `Deno frozen dependency graph`
  - `Parity pack validation`
  - `Migration manifest and provenance tests`
- Block force pushes and branch deletion.
- Initially include administrators so an emergency operator cannot bypass the gate silently. If emergency access is needed, use a logged break-glass procedure and review it afterwards; do not weaken the permanent rule.
- Keep required linear history optional until the team confirms its merge strategy; it is not a substitute for review.

Path-filtered checks may be absent on a pull request they do not cover. Before requiring them, either use repository ruleset required workflows that always produce a success/skipped status, or add a small always-running aggregator that maps skipped path-specific jobs correctly. Never require a check that GitHub leaves permanently `Expected` on unrelated changes.

## Staged application

1. Confirm the exact check names from two merged or reviewed PRs, including a docs-only PR and a backend PR.
2. Turn on pull-request review, conversation resolution, force-push and deletion blocks first.
3. Add required checks in one change; record who applied it and when.
4. Test with a deliberate red PR and confirm merge is blocked.
5. Test a docs-only PR and confirm no path-filtered check hangs.
6. Enable the same rules through a private Terraform/ruleset definition if the organisation already manages GitHub that way. Do not create a second divergent source of truth.

## Inspection command

This read-only command checks the resulting rule without exposing repository contents:

```bash
gh api repos/Protectorx/protectorcare/branches/main/protection
```

No command in this document changes visibility, deploys code, or approves a production cutover.
