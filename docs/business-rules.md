# Business rules

Rules set by the owner of ProtectorCare / PRTCAS. Each rule is enforced in the database where it can
be, so a UI change or a direct API call can't get around it. Before you change anything a rule covers,
read the rule and its enforcement points. Changing a rule needs the owner's sign-off.

---

## BR-1 — Subcontractors are non-registered providers under PRTCAS only

**Owner's words (2026-10-02):** "subcontractors can only signup and operate under prtcas as non
registered NDIS or Agedcare provider, no acception" (no exceptions).

**What it means**

- A **subcontractor** is any business on the PRTCAS umbrella: a provider, plan manager or support
  coordinator (every `business_entities` row).
- A subcontractor is **never** registered with the NDIS Quality and Safeguards Commission and is
  **never** an approved aged care provider. PRTCAS is the registered provider of record. It holds the
  registration and claims, including plan-management NDIA claims, which carry PRTCAS's NDIS
  registration number.
- A subcontractor signs up and operates **only under PRTCAS**, the platform tenant
  (`tenants.is_platform`). No other tenant can onboard, hold or take over a subcontractor.
- A subcontractor **can't become independent**. It can't declare a registration, claim directly or
  have its workspace moved to or attached to another tenant.
- A **registered provider can't be a subcontractor**. It signs up for its own tenancy (`/signup`) and
  works under its own registration. An existing tenancy, registered or not, can't be converted into a
  subcontractor.

**Where it is enforced**

| Layer | Enforcement |
|---|---|
| Database: `business_entities` | `business_entities_never_registered` CHECK (`ndis_registration_id IS NULL`). The `business_entities_prtcas_only` trigger refuses any holder except the PRTCAS platform tenant, any registration, a registered linked NDIS provider, and a workspace (`own_tenant_id`) that is PRTCAS's own tenant, an existing tenancy, a registered tenant, or a moved or detached one. A unique index stops two subcontractors sharing a workspace. |
| Database: `tenant_registrations` | The `tenant_registrations_subcontractor_unregistered` trigger pins a subcontractor workspace to `unregistered` under PRTCAS for NDIS and aged care, so `set_tenant_registration` and auto-verification can never let it claim directly. Both rows are written as soon as a workspace is attached. |
| Database: `ndis.providers` | `ndis_providers_subcontractor_unregistered` refuses marking a subcontractor's provider record as registered. |
| Database: `business_entity_members` | `business_entity_members_not_registered` refuses making a login from a registered provider's tenancy the owner or admin of a subcontractor. |
| Database: onboarding and claiming | `recompute_entity_onboarding` no longer asks for a registration. `update_my_onboarding` refuses one. `pm_export_ndia_claims` and `pm_reexport_ndia_batch` use PRTCAS's NDIS registration number. |
| Edge function: `register-business-entity` | Requires `registration_status: "unregistered"`. Refuses `registered`, or any registration number, with HTTP 422 `registered_provider_not_eligible` before anything is written. |
| UI | `/join` explains the rule and asks for the registration declaration. A registered applicant is pointed to `/signup`. The onboarding form, the PRTCAS invite dialog, the review dialog and the organisation panel have no registration field and state the rule. The text lives in `src/lib/subcontractor-eligibility.ts`. |
| Tests | `supabase/tests/subcontractor_rule_regression.sql` (in `db-regression.yml`) and `src/test/subcontractor-eligibility.test.ts`. |

Migration: `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql`.
