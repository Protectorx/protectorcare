# ProtectorCare coordination handoff (cloud session → owner's PC), 2026-11-12

Start here. A new Claude session on the owner's PC has none of the earlier conversation. Everything it needs is in this folder (`handoff-coordination/` on branch `handoff/coordination`). This branch is never merged into main.

## 1. Where things stand

- **main = `d49e8f1`.** The merge queue is empty. Every task branch is merged or parked and pushed.
- **Live in production** (Supabase project `vdvjthiuabourrnhmgjr`, Vercel deployed):

| PR | What | DB migration(s) | Edge functions |
|---|---|---|---|
| #90 | hotfix: restrictive auditor policies | 20261029110000 | – |
| #91 (#4) | subcontractor claims: two different signers, billed once | 20261029120000 | – |
| #92 (#5) | two-person identity (no second identities) | 20261029130000 | – |
| #89 (#6) | SQL suites can't swallow failures via NULL | – | – |
| #93 (#7) | help assistant: honest answers, injection-safe hints, one PII scrubber, safe hand-over | 20261029140000 | 14 redeployed |
| #94 (#12) | cross-tenant write ties (references, storage paths, external ids, audit) | 20261029150000…155000 | 14 redeployed |
| #96 | hex escapes in two edge regexes (deploy-safe) | – | included in #94's deploy |
| #95 | docs phase 1: framework, guide schema, guide fixes, capture safety | – | – |

- **How each migration was applied:** the owner pasted it in the SQL editor. It was then verified: fingerprints of function bodies, triggers and policies matched a reference built from main, a smoke test ran and rolled back, and the version was recorded in `supabase_migrations.schema_migrations`.
- **Edge functions** are byte-identical to main at `222ff8e` for the 14 deployed in each round. `verify_jwt` is **false** for `compliance-doc-download` and `usign-public`, which are public, and true elsewhere.
- **Facts about production:**
  - It has 55 tenants and 1 profile.
  - **No PRTCAS operator login exists**, so "Talk to a person" answers `no_operators` and nobody can open the support inbox's insights tab.
  - Two edge functions on main were **never deployed**: `bulk-upload-compliance` and `worker-mobile-qualification-signed-url`. Deploying them is an owner decision.

## 2. Open work (recommended order)

| # | Task | State / context |
|---|---|---|
| 22 | **Platform documentation + persona guides, phase 2** | Phase 1 merged (#95). Plan: `docs-programme/DESIGN.md` (§6 work packages WP1b, WP3–WP15, WPZ; about 97 pages and 211 guides). Input maps: `docs-programme/area-maps.json` and `help-system-analysis.md`. Owner decisions O1 and D1–D9 (§7.1) are open; defaults from §7.2 apply. Screenshots need demo logins (O1), which is easiest on the PC. |
| 23 | #12 follow-ups | (a) 53 of `audit_server_only_actions()`' 246 names are pinned by no test (`external_ids_audit_ties_regression` A8/A10). Pin them all. (b) `client_write_tie_gaps()` still carries owner exemptions for #4, #5 and #7 that now match nothing. The `audit_section_reviews` one could hide a regression. Remove them. Security change: one verify with mutation testing. |
| 13 | CI checks no edge code | Add `deno check` for `supabase/functions`. Also deploy edge functions **from CI or the CLI, not through agents**: an agent re-typing a file broke `ai-assistant` for 7 minutes, and the redeploys cost about 1.6–1.9M tokens each. **First pin `verify_jwt = false` in `supabase/config.toml` for `compliance-doc-download` and `usign-public`.** Otherwise a CLI deploy flips them to true and breaks public signing and downloads. |
| 10 | `ndis_claims`: stop direct staff writes | Analysis done; Option C chosen. See `task10-ndis-claims/wf10.json` plus the probe SQL. `client_write_tie_gaps()` lists its 12 rows under this task. No branch yet. |
| 11 | Re-pricing after authorisation | Narrowed: `correct_weekly_invoice_line` and overrun approval. Comes after #4. |
| 14 | Onboarding rollback blocked by FKs | `ndis_price_guide` / `schads_pay_rates` foreign keys. |
| 18 | Definer-RPC tenancy sweep | 423 SECURITY DEFINER RPCs with uuid arguments bypass the RLS ties. |
| 19 | `files` bucket role breadth | Partners write and auditors read the whole tenant namespace. |
| 20 | Basiq not wired | No server path creates `basiq_connections`; #12 removed the client route. |
| 21 | Matrix update probes | Still masked by the SELECT policy on the new row (R7-UPD-SHAPE). |

**Parked by the owner:** everything childcare (ECEC, CCS, NQF). Don't raise it until the owner asks.

## 3. Owner decisions pending

1. A PRTCAS operator login in production.
2. Docs decisions O1 and D1–D9 (`DESIGN.md` §7.1):
   - O1: demo logins and a capture base URL;
   - D1: what to tell admins about adding office staff (default: "contact ProtectorCare support");
   - D3: guides for applicants;
   - D5: family-portal guides;
   - D6: publish as a help centre or keep internal;
   - D7: which gaps to fix before the docs ship;
   - D8: a domain reviewer for NDIS, SIRS and SCHADS content;
   - D9: approve `_forbidden.json` and the gap wording.
3. Whether to deploy the two never-deployed edge functions.
4. Owner items carried over:
   - demo logins for `help:capture`;
   - Laya network/Fly;
   - the password literal in migration 20260726180000;
   - SES/SNS secrets;
   - `drop schema zz_release_staging`;
   - Vercel MCP re-auth.

## 4. Standing rules (owner decisions, keep them)

- **The coordinator decides; agents execute.** Work goes to workflows or agents. The coordinator verifies, opens PRs and runs the merge queue.
- **Merge queue, one PR at a time** ("Merge, then apply + verify"):
  1. Green CI.
  2. Merge pinned to the head SHA: `gh api -X PUT repos/Protectorx/protectorcare/pulls/<n>/merge -f merge_method=merge -f sha=<head>`.
  3. Apply in production.
  4. Verify.
  5. Record the version.
  6. Run a smoke test.
  7. Check Vercel.
  8. Next PR.
- **Data and honesty:**
  - No fake data. Errors are never shown as empty states.
  - Everything is wired end to end.
  - Report deviations truthfully, and never report success when something failed.
- **Confirm first:** before outward-facing or irreversible actions, and before every production deploy.
- **Never read secrets in production:** password hashes, `*_enc` columns, vault, keys.
- **Never obfuscate SQL** to get past the Supabase MCP DROP/DELETE confirmation gate. Hand the real SQL to the owner instead.
- **Product rules:**
  - The demo worker stays.
  - BR-1: subcontractors operate only under PRTCAS.
  - PRTCAS sign-off may be given by any PRTCAS operator.
  - MFA is the tenant's choice.
  - Turnstile stays optional.
- **Commits and PRs:** no model identifiers in commits or PRs. Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. PR bodies end with "🤖 Generated with [Claude Code](https://claude.com/claude-code)".
- **Privacy:** the owner's personal details stay private, and are never sent to external services.
- **Cost rules** (owner decision, 2026-11-12):
  - **R-ROUNDS:** money and security changes get build plus one independent verify with mutation testing, at most 2 fix rounds, then escalate. Everything else gets one build and one verify.
  - **R-MODELS:** mechanical stages (deploys, polling, inventories, regenerating files, byte compares) run on Sonnet (Haiku for polling) at low effort. Design, fixing and adversarial verify keep the default model.
  - **R-CI:** no full local CI replica as a routine check. Run the suites and vitest files that touch the change, plus typecheck and lint. GitHub CI is the full gate. A targeted dry run against main's state stays required before any production paste.
- **Soft pause** when the owner warns about usage limits:
  1. Stop workflows.
  2. Commit WIP and push every branch.
  3. Add RESUME NOTEs to interrupted prompts.
  4. Write a checklist on the board.

## 5. How production changes are applied and verified

1. **Paste file:** the migration from its first SQL line, with the comment header removed. Split it if it's over about 350 KB. Before sending it, dry-run it in one rolled-back transaction on a local database at production's state. The owner pastes it in the Supabase SQL editor, one part per fresh tab.
2. **Preflight first:** for changes that could conflict with existing data, run read-only SELECTs (counts only). A multi-statement editor run shows only the last result, so send pure SELECTs.
3. **Verify byte-identity:**
   - Use `tools/fnfp.sql` (functions plus triggers; it excludes `storage.buckets`, whose internal triggers differ by storage version) and `tools/polfp.sql` (policies).
   - Compare production before and after with references built on the local database (pre and post).
   - Prove that production equals the local pre-state **before** the apply, so the post check means something.
4. **Record the version:** `insert into supabase_migrations.schema_migrations (version, name, statements) values ('<v>','<name>', array['-- applied <date> by the owner through the SQL editor (… file md5 …); verified …']) on conflict do nothing`.
5. **Smoke test:** a `do $$ … raise exception 'SMOKE…: %', r; end $$` block (always rolls back). It uses `set_config('role','authenticated',true)` and `request.jwt.claims`, with throwaway fixtures created inside the block. Use VALUES plus `GET DIAGNOSTICS row_count` for inserts, because INSERT…SELECT under RLS can silently insert 0 rows. Afterwards, confirm 0 fixture rows remain. Examples: `tools/smoke7.sql`, `tools/smoke12.sql`.
6. **Edge functions:**
   - CI doesn't deploy them.
   - Run a drift check first: compare production's deployed source with main.
   - Freeze sources and a manifest (example: `edge-deploy/last_manifest_222ff8e.json`).
   - Deploy once per function, keeping each function's `verify_jwt`.
   - Byte-compare by parsing the saved `get_edge_function` result with `edge-deploy/xv.py`, never by re-typing.
   - Check `query_logs` for boot errors.
   - **Hazard:** the agent tool transport decodes `\uFFFF`-style escapes, in deploy content *and* in commit messages and PR bodies. Keep edge sources free of single-backslash `\u` escapes (use `\x`), and build such text from character codes.
   - On the PC, prefer `supabase functions deploy <name> --project-ref vdvjthiuabourrnhmgjr` (add `--no-verify-jwt` for the two public functions). It reads files from disk, so this whole class of problem disappears.

## 6. Setting up the PC: the existing folder

The owner works in their existing folder: `%USERPROFILE%\Desktop\files\unified-business-hub-fixed-v5`. Keep using it. Don't clone a second copy.

1. **Tools:** Git for Windows (includes Git Bash), Node 20+ (CI uses 20.20.x), Docker Desktop (give it at least 8 GB RAM; each local Supabase stack takes about 1–2 GB), the Supabase CLI and `gh` (`gh auth login`).
2. **Line endings first.** The repo is all LF and has no `.gitattributes`. Git for Windows' default `core.autocrlf=true` writes CRLF to disk, and production's old `ai-assistant` bundle was CRLF because it was deployed from such a checkout. In the folder, run:
   ```
   git config core.autocrlf false
   git config core.eol lf
   ```
3. **Bring the folder up to date without losing anything.**
   - **If it is a git repository** (`git status` works and `git remote -v` shows `Protectorx/protectorcare`):
     - First look at `git status`. If there are local changes, keep them on a branch: `git switch -c local/pc-snapshot`, then `git add -A`, then `git commit -m "PC snapshot before sync"`.
     - Then run `git fetch origin`, `git switch main` and `git pull --ff-only`.
     - Then re-normalise the working tree to LF: `git rm --cached -r . -q`, then `git reset --hard`. Do this only when `git status` is clean.
   - **If it is not a git repository** (a copied or extracted folder):
     - Don't overwrite it. Rename it to `unified-business-hub-fixed-v5.bak`.
     - Clone into the original name: `git -c core.autocrlf=false clone https://github.com/Protectorx/protectorcare.git unified-business-hub-fixed-v5`.
     - Then compare the `.bak` folder against main and carry over anything that only exists locally, through a branch and PR.
   - Then run `npm ci`. Copy `.env.example` to `.env` and fill in values yourself. Never commit `.env`, and never paste keys into chat.
4. **Scripts:** the bash and Python tools in `tools/` run in **Git Bash**. Their paths point at the old cloud container, so edit them (`wip_push.sh`, `ci_poll.sh`). Python needs to be 3.11+.
5. **Local database** (Docker Desktop running): `supabase start`, then `supabase db reset`, which builds every migration (about 630). Run a suite the way CI does: see `.github/workflows/db-regression.yml` (the awk wrapper, then `psql -v ON_ERROR_STOP=1 -f <suite>`). `psql` comes with the PostgreSQL client tools, or use `docker exec` into the `supabase_db_*` container.
6. **Edge deploys from the folder** replace agent uploads: `supabase login`, then `supabase functions deploy <name> --project-ref vdvjthiuabourrnhmgjr`. Add `--no-verify-jwt` **only** for `compliance-doc-download` and `usign-public`. Deploy only after the line-ending step, and only with the owner's OK for each production deploy.
7. **Claude:** open the folder in the Claude Desktop app (Code tab), or run `claude` in it. Connect the Supabase and Vercel MCP servers, and make sure `gh` works.
8. **First message to the new session:** "Read `handoff-coordination/HANDOFF.md` on branch `handoff/coordination` (run `git fetch origin handoff/coordination`, then `git show origin/handoff/coordination:handoff-coordination/HANDOFF.md`). You are the coordinator; continue from section 2." Then tell it which task to start.

## 7. Contents of this folder

- `HANDOFF.md`: this file.
- `COORDINATION.md`: the cloud session's coordination board, the full history newest first. Paths in it point at the cloud container's scratchpad and no longer exist.
- `docs-programme/`: `DESIGN.md` (the plan for phase 2), `area-maps.json` (the persona maps, grounded in code), `help-system-analysis.md`.
- `tools/`:
  - `ci_poll.sh <pr> <sha>`: waits for all checks and prints a verdict.
  - `wip_push.sh`: WIP commit plus push. Its paths are the container's; edit them.
  - `rewrite.py`: the null-safe SQL suite rewriter and checker (`--check` / `--apply`). It backs `src/test/sql-suite-null-safety.test.ts`.
  - `fnfp.sql`, `polfp.sql`: fingerprints. Their function-name list is #12's; regenerate it per migration.
  - `smoke7.sql`, `smoke12.sql`, `fnmd5_ref_example.sql`.
- `edge-deploy/`: `xv.py` (parses a saved `get_edge_function` JSON into files) and the last deploy manifest.
- `task10-ndis-claims/`: #10's analysis (`wf10.json`), its probe SQL and the fix-option prototypes.
