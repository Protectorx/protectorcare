# Business rules

Rules set by the owner of ProtectorCare / PRTCAS. Each rule is enforced in the database where it can
be, so a UI change or a direct API call can't get around it. Before you change anything a rule covers,
read the rule and its enforcement points. Changing a rule needs the owner's sign-off.

---

## BR-1 — Care-provider subcontractors are non-registered and operate under PRTCAS

**Owner's words (2026-10-02):** "subcontractors can only signup and operate under prtcas as non
registered NDIS or Agedcare provider, no acception".

**Owner's refinements (same day, verbatim):**

1. "Any organisation's admin could add subcontractors under their own organisation. The added
   subcontractor cannot provide care services. And when added the subcontractor receives onboarding but
   get allocated to prtcas and only then they can provide care services"
2. "Subcontractor doesn't need to provide one if they provide one then they don't become a subcontractor
   they move to chose plans after filling up their details"
3. "A subcontractor could later declare itself registered and start claiming on its own. Then they must
   choose a plan and be moved from under prtcas with notice 30 days."
4. "Nothing stopped a registered provider from becoming a subcontractor. Hard stop check registration
   numbers against NDIS and agedcare"
5. In-house coordination: subcontractors can offer it to their clients "after 5 clients been onboarding
   by them".

**Scope (answered by the owner):**

- **Care-provider subcontractors only**, i.e. `business_entities.entity_type = 'provider'`.
- **Plan-management firms are not covered.** Owner: "Plan manager has their dedicated portal and UI they
  get their own". They keep their own registration, the PRTCAS invite still asks plan managers for it,
  and their NDIA bulk claims carry the firm's own registration number.
- **Support-coordination firms are not covered.** Owner: "Support coordinator is the same". They have
  their own portal and their own registration, and nothing in BR-1 touches them.
- **In-house coordination is separate from external SC firms.** It means a tenant's own employees
  designated as coordinators (`coordinator_designations`, `coordinator_assignments`, the `/coordination`
  screen) and is a client's choice ("we do have options to in house coordination if client chose").
  Ordinary tenants are unaffected. For a PRTCAS subcontractor's workspace it unlocks at 5 onboarded
  clients (see below).

**What it means**

- A care-provider subcontractor is **not** registered with the NDIS Quality and Safeguards Commission
  and is **not** an approved aged care provider. It operates under PRTCAS, the platform tenant
  (`tenants.is_platform`) and the registered provider of record.
- **Adding a subcontractor.** Any organisation's admin or manager can add one. The record is always held
  by PRTCAS, and the organisation that added it is kept as `referred_by_tenant_id`. The subcontractor
  receives onboarding. It **cannot provide care** (no PRTCAS allocation and no staged claims) until its
  onboarding is complete and PRTCAS has approved it (status `active`). The referring organisation is
  told the outcome.
- **Signing up.** A registration number is not asked for. If an applicant enters one, they are not
  created as a subcontractor: their details are kept and they go to choose a plan and sign up for their
  own tenancy.
- **Register hard stop.** On sign-up, when a record is created, when its ABN or name changes, and again
  at approval, the business is checked against the NDIS and aged care provider registers
  (`provider_register`), matching on registration number, ABN or normalised legal name. If the register
  lists it as registered, it can't be a subcontractor. A program whose register holds no rows can't be
  checked: it is reported as "not loaded", never treated as a match.
- **Becoming registered later.** A subcontractor can't declare a registration on its own tenancy or
  claim directly. Instead:
  1. It declares the registration ("Leave PRTCAS").
  2. The registration is verified, automatically on an in-force register match or by PRTCAS staff.
  3. It chooses a plan, which starts a **30-day notice**. PRTCAS, the subcontractor, the referring
     organisation and the participants it serves (portal logins) are notified.
  4. During the notice it keeps operating under PRTCAS and still can't claim on its own.
  5. When the notice ends, its workspace becomes its own registered tenancy on the chosen plan. The
     subcontractor record is closed (`exited`, one-way) and its PRTCAS allocations end.

  It can withdraw, or PRTCAS can stop it, at any step before the end. Every step is written to
  `audit_logs`.
- **Registered providers can't be subcontractors.** A tenant that is registered, or any existing
  tenancy, can't be made a subcontractor workspace. A login from a registered provider's tenancy can't
  own or run a subcontractor.
- **In-house coordination for a subcontractor's clients** unlocks once **5 clients the subcontractor
  onboarded** are active under PRTCAS.
  - "Onboarded by them" means an Onboard-client request (`sub_client_onboarding_requests`) that PRTCAS
    has **activated** (funding verified, PRTCAS client created), counted once per client, while that
    client is still `active`.
  - Below 5 there are no new coordinator designations and no new or reopened coordination assignments
    in the subcontractor's workspace.
  - **If the count later drops below 5**, existing assignments keep running and nothing new can be added
    until it is back at 5. Owner confirmed ("1 yes").
  - "Onboarded" counts only clients the subcontractor onboarded itself. Owner confirmed ("4 subcontractor").
- **A PRTCAS-managed space, no own tenant.** Owner: "keep prtcas managed space no own tenant".
  - An approved care-provider subcontractor works in a space inside the PRTCAS tenant.
  - Approval (`record_onboarding_review`) sets `space_activated_at` and links the NDIS provider. No tenant
    is created, and the owner stays tenant-less (not a PRTCAS company_admin).
  - `provision_subcontractor_workspace` refuses to mint a tenant for a care-provider subcontractor.
  - A tenant is created only at the end of the 30-day exit, on the plan the subcontractor chose. Its
    owners/admins move there as company_admin and its active workers are copied there. The PRTCAS-held
    worker rows are deactivated and keep their history.
- **On exit, clients stay with PRTCAS.** They aren't offered a move to the leaving provider; PRTCAS
  arranges their supports. Owner: "3 no".
  - PRTCAS allocations to the provider end.
  - Upcoming shifts the space was delivering are released (unassigned) for PRTCAS to re-roster.
  - No client rows are copied to the new tenant.
- Legacy subcontractors that already had their own workspace tenant (`own_tenant_id`, from before the space
  model) keep it. It stays set once, never moved or shared, and pinned to "unregistered under PRTCAS" until
  they leave through the 30-day transition.

**Who signs a subcontractor delivery (owner decision, 2026-10-29).** Asked who may give the PRTCAS sign-off, the
owner chose "Any PRTCAS operator" (before this, platform_admin only).

- Every subcontractor delivery is signed by **two different people**: a coordinator leg (a manager, company_admin
  or platform_admin of the tenant) and a PRTCAS leg (any PRTCAS operator, `is_prtcas_operator`: a platform_admin,
  or a company_admin of the PRTCAS platform tenant). A PRTCAS manager can't give the PRTCAS leg.
- Its money is created **once**. A space visit is signed through its shift (`authorize_shift`, also from the claims
  list) and billed only by `bill_completed_shift`; its claim becomes authorized with that remittance. A legacy
  own-tenant (mirror) visit is signed on its claim, both people agreeing the same amount and the same NDIS support
  item (a PAPL item current at the visit date), and billed only by `review_subcontractor_claim`, all or nothing.
- The two people sign **what is billed**: the claims list shows a space visit's amount exactly as billing computes
  it, and a price-guide change of its item on a staged visit (draft or submitted) clears both sign-offs (as a price
  or time change does). A visit taken off its invoice (line removed, invoice deleted) is billed again only after two
  fresh sign-offs: its claim goes back to pending review (and restoring the deleted invoice doesn't bill it again
  either: see *Restoring a deleted invoice* below). On a mirror visit a different amount clears the other
  sign-off, and a changed support item clears both; the next sign-off, given by someone shown the new item who states
  the amount, starts over on it in the same step. A claim whose engagement can't be billed (no or two active plans
  covering the date, unconfirmed classification, no claim route, no item on the NDIA route) can't be signed at all.
- **A sign-off covers the amount it was given for, never more (2026-10-29, review round 3; no check-out allowance,
  2026-11-04, round 4; one cover per signer, 2026-11-05, round 7).** Each sign-off records what **its own** signer was
  shown - the amount, its unit and the support item - and the other sign-off never overwrites it. Two sign-offs stand
  together only on the same amount, unit and item (see *A second sign-off* below), so once both people have signed,
  each was shown exactly what the visit bills. On any shift that
  holds a leg and is not on an invoice - a staged space visit, a space visit signed on its shift card before delivery
  (before its claim exists), a subcontractor's shift with no claim, an in-house shift - **any** change that would make
  it bill **more** than that, or by another unit or on another support item, clears both sign-offs, whoever makes it
  (the worker's own check-out included): an attendance row added, raised, closed with more hours, moved onto it or
  removed (the roster then applies), an overrun approved, or a price-guide unit change of its item. Two fresh
  sign-offs on the new amount are needed. "On an invoice" means a live invoice line for the visit; a per-shift
  invoice row naming it does not count, and the app can no longer create one (visits are invoiced weekly).
  - **Billing checks it again, whoever bills (2026-11-04, round 5).** At the money point - the hourly sweeper,
    Invoicing's "bill selected", the worker's clock-out, the second sign-off, the claims list - a shift that holds a
    sign-off is billed only up to what **every** sign-off it holds covered, on that sign-off's unit and item: one that
    would bill more than any of them, by another unit or on another support item, has both sign-offs cleared there
    and nothing billed (an authorised subcontractor's visit then waits for two
    fresh sign-offs, as below). A visit on an invoice keeps its sign-offs while it stays there (its money follows the
    invoice), but when it is taken off (line removed, invoice deleted) the same check runs, for every visit that holds
    a sign-off, with or without a claim: hours raised, an overrun approved, or the support item changed while it was
    invoiced clear them, so it is not billed again on the old sign-offs. A visit that billed at or under what was
    signed keeps them and bills again.
  - **What a sign-off survives: only what can't raise the amount.** A check-in (an open row has no hours yet), a
    check-out at or before the rostered end (hours at or under the roster), one the roster guard holds at the roster
    (more than 30 minutes over, until a manager approves the overrun), a shorter visit, an hour taken off, or a change
    that bills the same (check-in or check-out times, a note). These bill less than or exactly what both people were
    shown, so the sign-offs stand and the visit bills the lower amount.
  - **A late check-out clears them.** A check-out up to 30 minutes over the roster is accepted as recorded by the
    attendance rules, so it bills more than the rostered amount both people signed: the sign-offs are cleared and the
    visit waits for two fresh sign-offs at the amount it really bills. Approving an overrun clears them the same way.
  - **A second check-in on the same visit does not clear them by itself** (it adds no hours); its check-out does when
    the visit as a whole then bills more than was signed, however small each part is.
  - **A visit whose sign-offs were cleared is awaiting re-authorisation, not an unauthorised delivery.** Billing a
    subcontractor's such shift (one with no claim; a staged space visit waits for its claim review as before) reports
    it as not billed, *awaiting re-authorisation*, and records no subcontractor liability, "subcontractor not
    authorized" alert or contractor fault; two fresh sign-offs (Subcontractor Claims → Shift authorisations) bill it.
    This applies to a shift that had both sign-offs when they were cleared, until it is authorised again or rejected;
    a delivery that was never authorised (no sign-off, or one leg only) is still an unauthorised delivery. Which
    shifts are waiting is kept server-side only (an audit-log row is not the marker: any login can write one). An
    in-house shift's billing never needed the sign-offs, so it still bills. This covers every clearing of an
    authorised shift: by the rules in this section (an attendance, overrun or price-guide change, the visit leaving
    its invoice, billing above the sign-offs) and, since round 5, by an edit of the shift itself (its price, times,
    support item or participant).
  - **A change of subcontractor ends the wait.** Moving the visit to another subcontractor (another subcontractor's
    worker, delivering entity or space) clears the sign-offs as before, and that subcontractor's delivery was never
    authorised: billed without two fresh sign-offs, it is an unauthorised delivery of the new subcontractor
    (liability, alert, contractor fault), whether the move clears the sign-offs or comes after they were cleared.
    A delivered visit moved to an in-house worker stays the subcontractor's (as billing already treats it), so its
    wait stands.
- An **auditor** login (the auditor role or an auditor assignment) never gives either sign-off. An audit-log row is
  not an auditor marker (any login can write one); the durable marker comes with the two-person identity work.
- **The signer is shown what they sign, and the server checks it (2026-11-04, round 5).** The Shift authorisations
  list (Subcontractor Claims → Shift authorisations) shows each visit's rostered times, the hours it bills (worked
  hours, else the roster) and the amount, exactly as billing works them out. The app sends back the amount it showed
  with every sign-off and rejection (`authorize_shift`'s `_seen_total`; 0 for a visit with no price yet): without it
  the sign-off is refused (*amount required*), and if the visit now bills a different amount, to the cent, nothing
  is recorded (*amount changed*) and the list is read again. So what a sign-off covers is the amount its signer saw.
  Server code (service_role, server jobs) is not asked for it; the claims list's review of a space claim sends the
  amount its row shows (the visit's amount when the review runs).
  - **The support item too (2026-11-04, round 6).** Each row also shows the NDIS support item the visit bills on (its
    number, as billing writes it on the invoice line, and its name), and the app sends back the item it showed
    (`_seen_item`; an empty text for a visit with no item). Without it the sign-off is refused (*item required*); if
    the visit now bills on another item nothing is recorded (*item changed*) and the list is read again, even when the
    amount is the same. What the sign-off covers is exactly the amount and item its signer sent,
    and billing on another item later clears the sign-offs wherever the amount is checked (a visit leaving its
    invoice, the money point), as another unit does.
  - **One rule for what an item number is (2026-11-05, round 7).** Wherever an item is shown, signed, compared, recorded
    or written on the invoice line, leading and trailing blanks are ignored - spaces, tabs, line breaks, non-breaking
    spaces, a byte-order mark and the other characters a browser's trim removes - and an item of only blanks is "no
    item". The app and the database apply exactly the same rule (one shared list of cases pins both), so an item
    pasted with a stray tab or non-breaking space is shown, signed and billed as the item it names. Inside the number
    nothing changes, and letter case counts: `ab` and `AB` are different items. The item's name is trimmed the same way
    (a blank name is shown as none).
  - **No gap between the check and the sign-off.** The visit is locked while a sign-off is checked and recorded, so
    an attendance change made at that moment waits for it and then clears the sign-off (it bills more than was
    signed), and one made just before is refused as *amount changed*.
  - **A second sign-off (2026-11-05, round 7).** When the other person has already signed, what they were shown is
    compared with what this person was shown. If it differs at all - a higher **or lower** amount, another unit or
    another support item - the first sign-off is cleared and this one counts as a first sign-off; the other person
    signs again on what the visit bills now. This holds whether or not the visit is on an invoice (an in-house visit
    is billed without sign-offs, so it can be on one already). Two sign-offs therefore always cover the same thing.
- **Restoring a deleted invoice (Data Recycle) never bills an unsigned visit (2026-11-05, round 7).** Before a deleted
  invoice is restored, every visit it would put back on the invoice is checked against the rule billing uses, at that
  line's amount, unit and support item:
  - a subcontractor's visit (or one with a subcontractor claim, or one delivered by a subcontractor and later moved to
    an in-house worker) needs both current sign-offs, covering that line, and a claim that was submitted and not
    rejected;
  - a visit to a legacy subcontractor's copy of a participant (mirror) is never billed on a weekly invoice;
  - an in-house visit is billed without sign-offs; a sign-off it holds that doesn't cover the line is cleared, as
    billing clears it.
  If any visit fails, the restore is refused and **nothing changes**: "Re-sign these visits first, then bill them
  again: <participant> on <date> <times>; …". Once both people have signed such a visit again, that bills it on a new
  invoice line by itself, and the old invoice can then not be restored at all (its week has a new draft, or the visit
  is billed on another invoice). An invoice whose visits are all still covered restores as before.
- Known limit: on the claims list, a space claim's sign-off is recorded for the amount and item current when it is
  given (the list shows no item for a space claim); a change made between opening the list and clicking is not
  detected before the first sign-off (changes after it clear it). The Shift authorisations list (amount and support
  item) and a mirror claim's support item no longer have this gap.
- Enforced in `20261029120000_subcontractor_claim_two_legs.sql`; pinned by
  `supabase/tests/subcontractor_claim_two_legs_regression.sql`.

**Where it is enforced**

| Layer | Enforcement |
|---|---|
| `business_entities` (providers) | CHECK `business_entities_provider_never_registered`. Trigger `business_entities_prtcas_only`: holder coerced to PRTCAS with the adder kept as referrer; no move off PRTCAS; no registration; register hard stop (create, ABN or name change, approval); exit is one-way; workspace set once, never PRTCAS's tenant, an existing tenancy or a registered tenant. Unique workspace per subcontractor. The referrer is notified of approval or rejection. |
| `tenant_registrations` | `tenant_registrations_subcontractor_unregistered` pins an operating subcontractor's workspace to `unregistered` under PRTCAS, so `set_tenant_registration` and auto-verification can't let it claim directly. |
| `ndis.providers`, `business_entity_members` | A subcontractor's provider record can't be marked registered. A registered provider's login can't be owner or admin of a subcontractor. |
| Care delivery | `provider_allocations_onboarded` and `subcontractor_claims_onboarded` refuse allocations and staged claims until the subcontractor is approved under PRTCAS and hasn't left. |
| Onboarding | `recompute_entity_onboarding` no longer needs a provider registration. `update_my_onboarding` refuses one for providers (PM/SC unchanged). |
| Adding | `refer_provider_subcontractor` RPC and the `refer-subcontractor` edge function (sends the onboarding invite). UI: "Add a subcontractor" on Admin → Registration. |
| Signing up | `register-business-entity`: a provider with a registration number, a register match, or a registered login gets `route: "registered_provider"` with their details. Nothing is created and there is no 422. `/join` saves the details and opens `/pricing?registered=1`, and `/signup` is prefilled. |
| Leaving PRTCAS | `subcontractor_transitions` with `subcontractor_declare_registration`, `verify_subcontractor_transition`, `subcontractor_choose_plan`, `cancel_subcontractor_transition`, and a daily `complete_due_subcontractor_transitions` cron. UI: "Registration — leave PRTCAS" (subcontractor) and "Subcontractors leaving PRTCAS" (PRTCAS staff) on Admin → Registration. |
| Space (no own tenant) | `20261002020700_subcontractor_prtcas_space.sql`. Partition keys `employees.subcontractor_entity_id` and `client_shifts.subcontractor_entity_id`. Trigger `subcontractor_space_rows` requires: PRTCAS tenant only, an approved subcontractor that hasn't left, the client allocated to it, its own worker, and no moving rows between spaces. Members stay tenant-less: a `client_shifts` read policy keyed on the partition, plus definer RPCs `get_my_space`, `get_my_space_clients` (narrow columns, never the full PRTCAS client row), `get_my_space_workers` and `get_my_space_shifts`. UI: "Your PRTCAS space" on `/provider-portal`, with the coordination unlock and the leave-PRTCAS flow. |
| In-house coordination | Trigger `subcontractor_coordination_unlock` on `coordinator_assignments` and `coordinator_designations` (subcontractor workspaces only). `subcontractor_coordination_status` shows "n of 5" on My clients. |
| Tests | `supabase/tests/subcontractor_rule_regression.sql` (in `db-regression.yml`) and `src/test/subcontractor-eligibility.test.ts`. |

**Space rework — status** (owner decision 2, built in six verified steps)

| Area | How a space works | Migration |
|---|---|---|
| Data model, access, approval, exit | Approval opens a space with no tenant. Workers, shifts and threads are partitioned by `subcontractor_entity_id` in the PRTCAS tenant. Exit creates the tenant, moves owners and copies workers; clients stay with PRTCAS. | `…0700` |
| `/provider-portal/*` workspace | Subcontractor-scoped read functions (`get_my_sub_clients`, `get_my_sub_shifts`, `get_my_sub_workers`, `get_my_sub_care_notes`, `get_my_sub_worker_logins`, scopes, visits) serve both kinds. `SubcontractorShell` has a space frame. | `…0800` |
| Workers and the phone app | Invitations create PRTCAS-held, partitioned employees with tenant-less logins (`provider` role). The space owner issues worker-app invites. The app's own-work features work; PRTCAS-wide and PRTCAS-payroll features refuse space workers. Screening goes to PRTCAS to record. | `…0900` |
| Shifts | `sub_book_shift` / `sub_change_shift` work only for the space's allocated clients and its own workers. A space worker can't work PRTCAS shifts or be paid through PRTCAS payroll. | `…1000` |
| Claims, invoices, remittance, accounting | Completed space visits stage claims and draft invoices to PRTCAS as before. Accounting connections, OAuth states and account mappings can be owned by the space entity, and the accounting edge functions resolve that owner. | `…1100` |
| Messages and family access | Space conversations are partitioned in the PRTCAS tenant, covering the client phone portal and the worker app ("my managers" reaches the subcontractor, not PRTCAS). Family access covers the space's clients. | `…1200` |
| In-house coordination | A space's own workers can coordinate its own clients once unlocked. `/provider-portal/coordination` lets the owner assign and end coordinators. A space coordinator sees their caseload on `/provider-portal`. A space worker can't be given a PRTCAS client. | `…1300` |
| Care plans by space coordinators | Owner answered "Yes": a space coordinator amends care plans, goals and funded supports for that space's own clients, with the same powers as tenant coordinators. `space_coord_*` functions are gated to the coordinator's own active assignment on a client allocated to their space; auditors are refused. The existing review gate still applies (a coordinator never sets review status, and items under a pending plan stay pending). No deletes; every write is audit-logged. Below 5 onboarded clients, existing assignments keep this access. Editor: "Care plan" on the caseload in `/provider-portal`. | `…1400` |

Legacy subcontractors that already have their own workspace tenant keep working as before through the same functions.

Still not covered for a space (legacy own-tenant subcontractors have these through their tenant):
- **Paying space workers.** There is no payroll, timesheets or payslips module for a space; the subcontractor pays its workers outside the platform. Space workers are excluded from PRTCAS payroll.
- **No team chat or knowledge base of the space's own.** Space workers are refused PRTCAS's.
- **No AI / MCP connection for a space.** "API / MCP connections" is tenant-based.

**What is real and what isn't yet**

- **Register data:** the hard-stop code is real for both programs, but `provider_register` is empty
  until an operator loads it. Both `provider_register_sources` rows (the NDIS Commission register and the
  ACQSC/GEN aged-care register) ship inactive with no URL. To set one up: Admin → Registration → register
  sources (`set_provider_register_source`), or `scripts/load-provider-register.mjs`. Until then every
  check reports `register_loaded: false` and lets the applicant through for PRTCAS to review.
- **Plan choice on exit:** the chosen plan is written to the new tenancy (`tenants.plan`). The Stripe
  subscription for it still goes through the normal billing flow; the transition doesn't take payment.

Migration: `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql`.
