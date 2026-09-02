# RBAC Matrix — Roles, Capabilities, Hard Gates

**Companion to `DATA-MODEL.md` (user_account, external_grant) and `openapi.yaml` (scopes).** Model: **role → capability set**, evaluated per-tenant; external roles bind through participant-scoped grants, never tenant membership. Capabilities map 1:1 to API scopes (`resource:verb`). RLS enforces tenant + participant scope below the app layer — a bug in the app must not widen access.

## 1. Roles

| Role | Who | Scope |
|---|---|---|
| `platform_op` | PRTCAS operators | Cross-tenant, break-glass audited |
| `tenant_owner` | Provider principal | Whole tenant incl. billing, API keys, policy |
| `ops_admin` | Rostering/claims/payroll staff | Whole tenant, no billing/API keys |
| `hr_admin` | Workforce/compliance staff | Workers, screening, credentials, incidents |
| `coordinator` | Support coordinator (external) | Granted participants only |
| `plan_manager` | Plan manager (external) | Granted participants: claims/invoices read only |
| `worker` | Support worker (app) | Own shifts/timesheets/payslips; assigned participants' need-to-know |
| `subcontractor` | Umbrella subcontractor | Own org's workers + jobs; s13D credential display public |
| `participant` | Participant / nominee | Self only |
| `auditor` | Approved quality auditor | Time-boxed read-only grant, evidence packs |
| `api_client` | Machine | Exactly its token scopes; sandbox twin |

## 2. Matrix (C create · R read · U update · D delete/void · A approve/commit · — none)

| Resource | plat_op | owner | ops_admin | hr_admin | coordinator | plan_mgr | worker | subcontr | participant | auditor |
|---|---|---|---|---|---|---|---|---|---|---|
| Tenant settings / policy engine | R | CRUA | R | R | — | — | — | — | — | R |
| API keys / webhooks / adapters | R | CRUD | R | — | — | — | — | — | — | — |
| Participants | R | CRU | CRU | R | R,U(notes)¹ | R¹ | R(need-to-know)² | — | R(self),U(contact) | R |
| Plans / funding lines | R | CRU | CRU | — | R¹ | R¹ | — | — | R(self) | R |
| Workers / classifications | R | CRU | R | CRU | — | — | R(self) | CRU(own org) | — | R |
| Screening records | R | R | R | CRU³ | — | — | R(self),C(upload) | R(own org)³ | — | R |
| Houses / residencies / RoC | R | CRUA | CRUA⁴ | — | R¹ | — | R(assigned house) | — | R(own residency) | R |
| Shifts / roster | R | CRUA | CRUA⁵ | — | R¹ | — | R(own),U(accept/decline/checkin) | R(own org jobs) | R(own supports) | R |
| Timesheets | R | RA | RA(exceptions) | — | — | — | C(own),R(own) | R(own org) | — | R |
| Pay items / pay runs | R | CRA | CRA | — | — | — | R(own payslips) | R(own org remit) | — | R |
| Claims / batches | R | CRA | CRA | — | R¹ | R¹ | — | — | R(self) | R |
| Remittances / variances | R | CRUA | CRUA | — | — | R¹ | — | — | — | R |
| Appointments / bookings | R | CRUA | CRUA | — | **CRUA¹** | — | R(linked shift) | — | R(self),C(request) | R |
| Incidents | R | RA | R,C | CRUA | C,R¹ | — | C,R(own reports) | C(own org) | C,R(own) | R |
| Restrictive practice records | R | R | R | CRUA | R¹ | — | C(log use) | — | R(own) | R |
| Ops inbox / exceptions | R | RA | **RA** | RA(scope) | — | — | — | — | — | R |
| Policy tolerances (STP rules) | R | UA | R | — | — | — | — | — | — | R |
| ADM register / privacy text | R | CRUA | R | R | — | — | — | — | R(published policy) | R |
| Audit log | R | R | — | — | — | — | — | — | — | R |
| Documents | R | CRUD⁶ | CRU | CRU | C,R¹ | R¹ | C,R(own/assigned) | C,R(own org) | C,R(own) | R |

¹ Granted participants only, via `external_grant`; every read row-filtered. ² Worker sees a participant only while assigned a shift within ±window: care needs, access notes, appointment card — never funding/financials. ³ Screening writes limited to registering verification results — **state itself derives from NDISWSD/registry data, no manual override to `cleared`**. ⁴ RoC activation (A) requires ops_admin + a second approver when it changes shares (four-eyes). ⁵ Shift assignment passes the screening gate regardless of role — see §3. ⁶ Delete = retention-aware void only.

## 3. Hard gates (override every role, incl. platform_op)

1. **Screening gate:** no role can assign/offer a shift to a worker whose screening state ∉ {cleared, in_process_s14}. DB-enforced.
2. **Statutory immutability:** incidents, notifications, RP records, sleepover periods, audit log — append-only for everyone; corrections are new versions.
3. **No self-approval:** the author of a timesheet/claim/pay-run cannot be its sole approver; exception actions record actor ≠ subject where applicable.
4. **Human commit:** AI-suggested actions require an interactive human actor token — `api_client` tokens cannot resolve exceptions or approve pay/claims (Act automated-decision posture).
5. **Payment boundaries:** only owner/ops_admin trigger pay-run lock and claim-batch export; both actions are two-step (stage → commit) with the both-sides money summary rendered at commit.
6. **External invisibility:** coordinators/plan managers never see worker pay, margins, or other participants; workers never see funding balances; the marketing/"never surface AI" rule applies to all tenant-facing roles.
7. **Break-glass:** platform_op cross-tenant reads require reason + are written to the audit log visible to the tenant owner.

## 4. API scope mapping

Scopes are `resource:verb` (`participants:read`, `shifts:write`, `claims:write`, `bookings:write`, `webhooks:manage`, `exceptions:read`…). A token's scopes are the **intersection** of what the granting role could do — an ops_admin cannot mint a token with `apikeys:manage`. Sandbox tokens (`pc_test_…`) can never touch live rows. Platform-MCP tools reuse these scopes verbatim; every MCP-initiated state change carries `via_ai=true` into the audit log and the ADM register.
