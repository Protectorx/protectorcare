# 08 — Access Control Policy

**Controls:** A.5.15–5.18, A.8.2–8.5. **Owner:** [CONFIRM] · **Approved:** [CONFIRM date] · **Review:** annual + on role change.

## 1. Principle

Least privilege and default-deny. Access to participant and tenant data is restricted to the minimum
necessary and enforced at the database layer, not just the UI.

## 2. Enforcement (A.5.15 / A.8.3)

- **Row-Level Security on all 324 public tables** (0 disabled) confines every read/write to the caller's
  tenant. Cross-tenant access is prevented by design and covered by an automated test suite
  (`src/test/cross-tenant-rls.test.ts`).
- **Role model:** 8 application roles (platform_admin, company_admin, manager, employee, partner,
  provider, client, auditor). The **auditor** role is read-only, approved by PRTCAS (platform_admin) on
  request, and time-boxed (48h from first sign-in).
- **SECURITY DEFINER RPCs** that touch data enforce their own authorization (auth.uid() + role, or a
  self-authorizing token/session); the anon-executable set is triaged and allow-listed
  (`docs/security/security-definer-triage.md`).

## 3. Identity & authentication (A.5.16 / A.5.17 / A.8.5)

- Identities are managed in Supabase Auth (email/password, PKCE). Worker-mobile and family portals use
  scoped session/magic-link tokens, not shared credentials.
- **Password policy:** [CONFIRM] pin the policy in `supabase/config.toml` `[auth]` (min length,
  requirements) rather than dashboard-only; enable **leaked-password (HaveIBeenPwned) protection**.
- **MFA:** [CONFIRM] enforce MFA on admin/platform accounts (currently 0 enrolled — risk R7).
- **Lockout:** server-side lockout exists for worker-PIN and public PII endpoints; the primary login
  relies on Supabase Auth rate limiting [CONFIRM].

## 4. Provisioning, de-provisioning & review (A.5.16 / A.5.18)

- **Provisioning:** accounts and roles are created via controlled flows (invite-only for workers; PRTCAS
  approval for auditors and business entities). Test accounts use reserved `.test` emails with a
  non-committed password (`20260726180000`).
- **De-provisioning:** [CONFIRM] documented process to disable accounts and revoke roles on
  offboarding / engagement end (disengagement flows exist for subcontractors/participants).
- **Periodic access review:** the ISMS owner reviews roles/grants **[CONFIRM cadence — e.g. quarterly]**,
  including platform_admin membership and anon/authenticated grant hygiene (Supabase advisors).

## 5. Privileged access (A.8.2)

`platform_admin` is the highest app privilege; the `service_role` key is server-only (never in the
client bundle — audit item 12 PASS). Privileged actions are audit-logged (append-only). [CONFIRM] keep
platform_admin membership minimal and reviewed (§4).

## 6. Source-code access (A.8.4)

Source is in a **private** GitHub repository. [CONFIRM] enable branch protection (require the CI check
before merge — already a documented TODO), add CODEOWNERS, and review collaborator access periodically.
