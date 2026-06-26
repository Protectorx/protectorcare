# AI Automation Plan — ProtectorCare

Target: **90% AI-automated** across client onboarding, employee onboarding, rostering, invoicing, and the connecting steps. Autonomy model: AI drafts to a **pending_review** queue; admin approves; agent_memory learns from approvals so the autonomy ratchets up over time.

## What's already built

Mapping from the audit (full report in cowork outputs):

| Surface | Built | Stubbed / Missing |
|---|---|---|
| Care plan PDF/DOCX → structured JSON | `CarePlanUpload.tsx` (lines 96-147) sends raw text to Lovable AI, parses goals/budget/support_categories | Output is shown on screen; nothing is written to the DB tables |
| Client created → onboarding tasks | `src/lib/automations/client-onboard.ts` seeds compliance checklist on `client_created` event | No funding bucket seeded; no care plan rows seeded; no rostering pre-fill |
| Agent architecture (sales/buyer/compliance/support/billing) | Full event-driven runtime, scope-validated, approval-gated, billing-capped, 11 supporting tables | Agents observe events but rarely write the data the user is asking for here |
| Rostering | Drag-and-drop UI, template expansion, hard-block on regulatory failures | No "auto-generate from approved care plan supports" path |
| Shift → invoice | `ShiftInvoiceGenerator.tsx` UI button + `ShiftInvoiceGenerator` mutation | Not auto-triggered on shift completion; no `invoice_pending_admin_approval` state |
| Employee onboarding | `OnboardingReviewDrawer.tsx` reviewer UI; manual form for the candidate | No resume OCR, no qualification AI parse, no auto-fill |

## The pattern we'll re-use

Every flow looks the same:

1. **Input event** (file uploaded / form submitted / shift completed) writes a row to `system_events`.
2. The event bus picks it up; `agent-trigger` routes it to the right agent.
3. The agent reads relevant context + memory, calls the AI, and emits **AgentDecision**s.
4. Decisions of priority `medium` (default) go straight into the relevant table with **status='pending_review'**. Critical / requires_approval go into `agent_approvals` first.
5. Admin opens the **Review queue** UI for that table, clicks Approve or Reject.
6. Approve → flip status to live + emit downstream event. Reject → flip to dismissed + write a `learning` entry to `agent_memory` so the next extraction is better.
7. Over weeks, `agent_scores` and `agent_approvals` rows accumulate. A weekly job inspects approval rate per agent + action_type, and **auto-promotes** consistently-approved agent decisions to no longer need the admin click (this is the "learns to need less admin" piece).

## Flow 1 — Client onboarding with care plan extraction (FIRST)

User uploads care plan PDF → AI extracts → DB seeds `care_plans` + `care_plan_goals` + `care_plan_supports` + `funding_buckets` rows as `status='pending_review'` → admin reviews → on approve, emits `care_plan_created` which fires the existing `buyer` agent → buyer agent suggests services for the client.

**Implementation steps** (this PR):

1. Migration adds `review_status` enum + column to the four target tables.
2. Extend `CarePlanUpload.tsx` so the existing extraction call ALSO writes rows.
3. Add a small `ClientReviewQueue.tsx` component listing pending-review rows for the current tenant.
4. Wire the approve action → calls a new SECURITY DEFINER RPC `approve_pending_care_plan(_id)` that flips status + emits `care_plan_created`.
5. agent_memory write on reject (so next extraction is better).

## Flow 2 — Roster auto-allocation from approved care plan

After Flow 1 approves a care plan, the `buyer` agent already fires on `care_plan_created`. Today it just observes; extend it to:

- Parse `care_plan_supports` for hours/week per support type
- Look up qualified workers (`worker_qualifications`)
- Generate a 4-week roster template row + concrete shifts in `pending_review` status
- Admin opens RosteringTab.tsx, sees a "Suggested by AI" header, clicks Confirm.

## Flow 3 — Shift → invoice with admin approval gate

`shift_completed` event already exists. The `billing` agent currently observes it. Extend so:

- Agent looks up the shift's NDIS line items + applicable funding bucket.
- Inserts invoice + invoice_line_items rows with `status='pending_admin_approval'`.
- Admin opens a new "Invoices awaiting approval" view, can edit line items, then Approve → status flips to `draft` (so the existing submit-PRODA flow can pick it up unchanged).

## Flow 4 — Employee onboarding (resume + quals AI parse)

- Candidate uploads resume + qual certificates via a public link (worker_mobile invite).
- Edge function `extract-employee-details` runs OCR + AI on the resume to pre-fill name / email / phone / education / experience.
- Each qualification cert → `extract-qualification` runs OCR, AI extracts issuer / type / expiry, writes row in `pending_review`.
- The existing `OnboardingReviewDrawer.tsx` admin queue picks them up — the form is now pre-filled instead of empty.

## Flow 5 — Childcare / Early Learning

Same shape as Flow 1: the uploaded document is a CCS plan / enrolment doc instead of an NDIS care plan. CarePlanUpload's `segment` prop already accepts the type — we'll add `"childcare"` + a slightly different extraction prompt that targets CCS-specific fields.

## The "learns over time" piece

After every admin approve/reject in any of the four flows:

```sql
INSERT INTO agent_memory (
  tenant_id, agent_id, memory_type, content, confidence
) VALUES (
  $tenant, $agent,
  'outcome',
  jsonb_build_object(
    'flow', $flow_name,
    'decision_id', $decision_id,
    'admin_action', $approved_or_rejected,
    'admin_notes', $optional_notes,
    'context_hash', $hash_of_extraction_input
  ),
  CASE WHEN $approved THEN 0.9 ELSE 0.1 END
);
```

The agent_engine.ts already pulls top-confidence memories into every prompt (lines 199-211 of agent-engine/index.ts). So the next extraction for a similar context naturally weights the model toward what got approved last time.

Once a flow has accumulated > 50 approvals at > 95% approve rate, a cron job can flip the per-agent `default_priority` from `medium` (requires review) to `low` (auto-applies). That's the autonomy ratchet.

## Risks / things to be careful about

- **Care plan extraction is non-deterministic.** Two uploads of the same plan can produce slightly different extracted goals. The review queue must show the source PDF alongside the extracted rows so an admin can spot drift.
- **Roster auto-allocation can violate compliance.** The existing `useCanRosterEducator` regulatory check must run BEFORE writing the pending-review shift, not just at admin-confirm time, otherwise the admin queue fills with shifts that can never be approved.
- **Invoice auto-generation must respect funding-bucket caps.** Funding bucket exhausted → invoice waits or splits. This is the engine logic that's hardest to get right.
- **Childcare CCS is separately regulated.** ACECQA, NQF, CCS payment rules. The extraction prompt and the post-approval workflow must call into the existing `regulatory-router` paths, not bypass them.
- **AI cost.** Every extraction is a Lovable AI call. With per-tenant rate limits already in place, this is bounded, but we should track `agent_usage_logs.cost` per tenant to spot runaway tenants.

## What this PR ships

This PR is the foundation for Flow 1 only:

1. Migration `20260628001500_pending_review_state.sql` — adds `review_status text DEFAULT 'pending_review'` to `care_plans`, `care_plan_goals`, `care_plan_supports`, `funding_buckets`.
2. RPC `approve_pending_care_plan(_id uuid)` — flips review_status to 'active', emits `care_plan_created` event.
3. RPC `reject_pending_care_plan(_id uuid, _notes text)` — flips to 'dismissed', writes agent_memory outcome row.
4. CarePlanUpload.tsx — after a successful extraction, insert the rows in pending_review status instead of just rendering them.
5. ClientReviewQueue.tsx — a 100-line component admins open to see pending extractions and click Approve / Reject.

Flows 2–5 each get their own follow-up PR using the same pattern.
