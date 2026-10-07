# Subcontractor Onboarding & Delegated Worker Management — Spec (DRAFT for review)

> Status: **proposal, no code yet.** Author: care-sentinel, 2026-07-21. Supersedes the earlier
> "PRTCAS approves each worker" assumption per operator correction.

## 0. The corrected model (operator, 2026-07-21)

- **"Subcontractor"** = any business operating under the PRTCAS umbrella: **Provider** (delivers
  supports), **Plan Manager (PM)**, **Support Coordinator (SC)**.
- **BR-1 (owner, 2026-10-02):** a **care-provider** subcontractor is **not** NDIS- or
  aged-care-registered and operates under PRTCAS. A registered provider can't be one; it chooses a plan
  for its own tenancy. PM and SC firms have their own portal and registration and aren't covered. See
  [`business-rules.md`](./business-rules.md). This changes the "NDIS registration" row below for providers.
- **PRTCAS approves the BUSINESS once**, after it completes a compliance **doc pack** — PRTCAS does
  **not** approve each worker.
- After approval, the subcontractor **manages its own workers/employees in-portal**. Adding a worker
  issues a **portal access invite** to that worker — **no PRTCAS approval** (delegated; cuts PRTCAS
  admin load). The subcontractor vouches for and is accountable for its workers.

## 1. Onboarding lifecycle (business entity)

```
signup ─▶ invited ─▶ onboarding ─▶ submitted ─▶ active
                     (set password,  (pack complete →   (PRTCAS approved)
                      fill doc pack)   PRTCAS request)
                                          │
                                          ├─▶ changes_requested (back to entity + notes)
                                          └─▶ rejected
active ─▶ suspended (compliance lapse / expiry / manual)
```

- **signup**: self-registration (PM/SC via `register-business-entity`; provider via
  `submit-a-provider`) OR PRTCAS invite. Creates the entity in `invited`.
- **invited → onboarding**: the entity's primary contact receives a **set-password + onboarding
  link**; on setting a password they land on the doc-pack form.
- **onboarding → submitted**: fires automatically when every **required** doc for the entity type is
  present and valid (not expired). This creates the **PRTCAS approval request**.
- **submitted → active**: PRTCAS reviews the pack and approves.

## 2. Compliance doc pack (required to reach `submitted`)

| Item | Fields | Provider | PM | SC |
|---|---|:--:|:--:|:--:|
| Business details | legal name, trading name, ABN, registered address, contact | ✅ | ✅ | ✅ |
| NDIS registration | Provider: **not collected (BR-1)**. A number entered at signup routes them to choose a plan instead. PM/SC: registration ID + status | — | ○ | ○ |
| Public liability insurance | insurer, policy #, expiry, **upload** | ✅ | ✅ | ✅ |
| Professional indemnity insurance | insurer, policy #, expiry, **upload** | ○ | ✅ | ✅ |
| Police check | issue date, **upload** (principal + key personnel) | ✅ | ✅ | ✅ |
| NDIS Worker Screening Check | clearance #, expiry, **upload** | ✅ | ✅ | ✅ |
| Bank account | account name, BSB, account # (for remittance) | ✅ | ✅ | ✅ |
| Statutory declaration | **upload** (signed) | ✅ | ✅ | ✅ |
| Subcontractor agreement | signed (e-sign via usign, or **upload**) | ✅ | ✅ | ✅ |
| Conflict-of-interest declaration | feeds the fairness engine (`conflict_disclosures`) | ○ | ✅ | ✅ |

✅ required · ○ optional/if-applicable. Expiring items (insurance, worker check) are re-checked on a
schedule; expiry can drop an `active` entity to `suspended` and re-open a request.

## 3. Schema

**Decision D1 — unify the subcontractor registry?** Two options:

- **Option A (recommended): `business_entities` becomes the single subcontractor registry.** Add
  `entity_type = 'provider'` alongside `plan_management` / `support_coordination`. Providers get a
  `business_entities` row; link to `ndis.providers` (for allocations/remittance) via a nullable
  `provider_id`. → **one** onboarding pipeline, **one** PRTCAS approval surface, **one** member/worker
  model. Cleanest.
- **Option B: keep `ndis.providers` and `business_entities` separate**, add a polymorphic
  `subcontractor_documents (owner_type, owner_id)` + shared onboarding status on each. More plumbing,
  two approval code paths.

**New/extended tables (assuming Option A):**

- `business_entities` (+cols): `onboarding_status` (invited|onboarding|submitted|active|
  changes_requested|rejected|suspended), `password_set_at`, `submitted_at`, `reviewed_by`,
  `reviewed_at`, `review_notes`, `provider_id` (→ ndis.providers, nullable), bank fields, address.
- `business_entity_documents`: `id, entity_id, doc_type, file_path (storage), reference_no,
  issued_at, expires_at, status (pending|verified|rejected), uploaded_at, verified_by, notes`.
  RLS: entity members read/write their own (pre-submit); PRTCAS staff read/verify; immutable-ish
  after verify.
- `subcontractor_requirements` (config): per `entity_type`, the list of required `doc_type`s → drives
  the completeness gate + the form. Operator-editable.

**Completeness gate:** a `SECURITY DEFINER` fn `recompute_entity_onboarding(_entity_id)` — if all
required doc_types for the type are present and unexpired, set `onboarding_status='submitted'` +
stamp `submitted_at`. Called after each doc upload.

## 4. PRTCAS Approvals inbox (changes)

- Today it aggregates: PM/SC entities pending/invited, worker `employees` submitted, care_plans
  pending_review.
- **New:** surface `business_entities WHERE onboarding_status='submitted'` with a **doc-review panel**
  — view each uploaded doc, reference #, expiry; **verify/reject per doc**; **Approve** (→ active) or
  **Request changes** (→ changes_requested + notes back to the entity).
- **Remove** worker onboardings from PRTCAS's queue for subcontractor workers — those are delegated
  (see §5). (PRTCAS-direct staff onboarding via `employees` can stay if PRTCAS still hires directly.)

## 5. Delegated worker management (post-approval, in-portal)

- **Provider portal** → "Team": add a **support worker** → creates an `employees` row with
  `provider_id` set + issues a **worker portal/mobile invite**. No PRTCAS approval.
- **PM / SC portal** → "Team": add a **PM worker / SC worker** → `business_entity_members` row with
  role `pm_worker` / `sc_worker` + portal invite. No PRTCAS approval.
- Worker gets a scoped portal per role (support worker → worker app; PM/SC worker → the entity portal,
  scoped to the entity's engaged participants via the existing firewall RPCs).
- (Future) optionally track each worker's own screening/police-check expiry for the subcontractor's
  own compliance dashboard.

## 6. Reuse of existing building blocks

- Set-password + invite: `invite-entity-member` / `portal-invite` patterns (Supabase invite link).
- E-sign for the subcontractor agreement: existing `usign-*` functions.
- Doc storage: Supabase Storage bucket (private, signed-URL access) — mirror `compliance_documents`.
- Firewall for PM/SC worker portal: existing `get_entity_participants` / detail / budget RPCs.
- SC conflict-of-interest declaration → existing `conflict_disclosures` + fairness engine.

## 7. Suggested build phases (each gated for approval)

- **A. Schema** — D1 decision, `business_entity_documents`, `subcontractor_requirements`, onboarding
  states, completeness gate fn. (migration)
- **B. Onboarding form** — set-password → doc-pack upload UI (entity side) + completeness feedback.
- **C. PRTCAS doc-review** — approvals inbox panel: view/verify docs, approve / request changes.
- **D. Delegated workers** — "Team" management in provider + PM/SC portals with scoped invites.

## Decisions — resolved (operator, 2026-07-21)

1. **D1 · LOCKED → Option A.** Unify providers into `business_entities` (add `entity_type='provider'`)
   — one onboarding pipeline + one PRTCAS approval surface. Providers link to `ndis.providers` for
   allocations/remittance.
2. **Required docs · confirmed.** The §2 table stands as the required/optional set.
3. **Direct PRTCAS staff · assumed KEPT** (confirm): PRTCAS still onboards its **own direct** staff via
   the existing worker flow; subcontractor workers are delegated. Flag if this should change.
4. **Expiry · LOCKED → auto-suspend, with an escalation ladder.** When a compliance item (insurance,
   NDIS worker check, police check) approaches expiry, notify the subcontractor at **3 months, 1
   month, 1 week, and 1 day** before. If there is **no response or corrective action by expiry**, the
   subcontractor is automatically **suspended** (blocked from new allocations/claims) until the item
   is renewed. Implemented as a scheduled job over `business_entity_documents.expires_at`.
5. **Signing · LOCKED (split).** The **subcontractor agreement is e-signed via the existing `usign`
   flow**. The **statutory declaration is an uploaded signed PDF** — it requires **third-party
   witnessing**, so it cannot be self-e-signed; the upload must evidence the witness.
