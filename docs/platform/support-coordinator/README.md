# Support coordinator

These pages are for members of approved support-coordination firms working in the firm workspace
(`/entity`): triaging the day from Home, taking people on through the RFS inbox and the Onboarding
board, reading participants' profiles, documents, plan statements and budgets, recommending and
referring providers, writing case notes, keeping goals up to date, compiling reports, seeing your
coordination billing, chasing agreements and consents, releasing delivered shifts, and deciding service
requests and job board listings.

Help persona: support_coordinator. The guides on these pages are generated into
`src/lib/help/generated/support-coordinator.ts` by `npm run docs:guides -- support-coordinator`. Every
guide's `entitySection` is a support-coordination section of `src/lib/entity-sections.ts`.

Members whose firm has its own workspace (owners and admins, once the firm is approved) reach these
sections from the main sidebar, under **Coordination** and **Finance**. Other members use the standalone
workspace and its left rail. Each page's Where table has a row for each case.

## Pages

| Page | What it covers |
|---|---|
| [Home](home.md) | The three tiles, New requests, Needs attention, family access requests, your firms, and what the rail badges count. |
| [Requests for service and onboarding](requests-and-onboarding.md) | Accepting or declining a request for service, logging a PACE RFS or My Aged Care referral, onboarding a client yourself, importing referrals and exporting your caseload, and the Onboarding board. |
| [Participants and plan budgets](participants-and-budgets.md) | The participant profile and documents, uploading external reports, the plan statement, plan budgets and burn rate, whole-caseload utilisation, and why a participant or a detail isn't shown. |
| [Providers, recommendations and referrals](providers-recommendations-and-referrals.md) | Recommending at least 3 providers with reasoning (and the AI check), recording the participant's choice, and sending a consented referral. |
| [Case notes, goals and reports](case-notes-goals-and-reports.md) | Case notes with billable time, goal progress, the report builder, and My billing. |
| [Agreements, approvals and the job board](agreements-approvals-and-job-board.md) | Chasing agreements and requesting consents, releasing a delivered shift for payment, deciding client and family service requests, and deciding or raising job board listings. |

## Guides not generated

- `sc-record-choice` (Record the participant's provider choice) is documented as a task on
  [Providers, recommendations and referrals](providers-recommendations-and-referrals.md#record-the-participants-provider-choice)
  but has no help guide. Every button under **Participant chose** reads "Provider" instead of the
  provider's name (NEW-support-coordinator-41), and a recorded choice can't be changed, so "click the
  option they chose" can't be followed safely. Add the guide once the buttons show the providers' names.
  This leaves out a guide that the design's guide list (DESIGN §3.6) planned, so the owner needs to
  confirm the omission.

## For a domain reviewer (D8)

These statements are quoted from the code, not from the legislation, the NDIS Pricing Arrangements or
Support at Home guidance, and need a domain reviewer's check:

- Billable support-coordination time is recorded against NDIS item 07_002_0106_8_3 ("Coordination of
  Supports", shown as "L2 Coordination of Supports"), priced at that item's national price limit on the
  day the note is saved, and recorded as NDIS for every participant, aged-care participants included
  (NEW-support-coordinator-51) ([Case notes, goals and reports](case-notes-goals-and-reports.md)).
- The report types 8-week progress, Mid-term review and Reassessment, and their periods (the last 56
  days, or the plan start to today) ([Case notes, goals and reports](case-notes-goals-and-reports.md)).
- The budget advice shown on screen: "Underspending — unused funding can reduce the next plan; review
  supports", "supports in this category stop unless the plan is reviewed", and the reassessment warning
  from 60 days before the plan ends. Nothing in the code enforces either claim ([Home](home.md),
  [Participants and plan budgets](participants-and-budgets.md)).
- The aged-care **Package** row still reads "HCP Level {level}" (GAP-028)
  ([Participants and plan budgets](participants-and-budgets.md)).
- The fair-choice rules: at least 3 distinct providers, at least 40 characters of reasoning, the
  affiliation disclosure, and the note "Recommendations marked NOT disclosed are a reportable
  conflict-of-interest gap." ([Providers, recommendations and referrals](providers-recommendations-and-referrals.md)).
- Consents: what counts as consent to share with providers (not a referrer's attestation, not a consent
  limited to family or a plan manager), "Expiring" from 30 days before expiry, and "Review annually" for
  a consent with no expiry date ([Agreements, approvals and the job board](agreements-approvals-and-job-board.md),
  [Requests for service and onboarding](requests-and-onboarding.md)).
- How a released shift is billed by funding type: plan-managed to the plan manager, NDIA-managed through
  the provider's NDIA bulk claim, self-managed by invoice to the client or family, aged care through the
  provider's package billing ([Agreements, approvals and the job board](agreements-approvals-and-job-board.md)).

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by
page: 1x home, 2x requests-and-onboarding, 3x participants-and-budgets,
4x providers-recommendations-and-referrals, 5x case-notes-goals-and-reports,
6x agreements-approvals-and-job-board. Where two writers found the same gap, it is listed once. Entries
marked *Security* need a fix, not only a docs note.

### Home

- NEW-support-coordinator-11: Home, Approvals and the Onboarding board don't show a failed read where
  the reader looks. If `get_sc_requests`, `get_sc_portal_requests`, `get_job_board_approvals` or
  `get_sc_shift_reviews` fails, the Home tiles show 0 and New requests shows "No new requests from
  clients, family or referrers right now.", the Approvals section shows "No delivered shifts waiting for
  your review.", "No service requests waiting for you." or "No listings waiting for your approval.", and
  the Onboarding board shows "Nothing is onboarding. Accept a request in the RFS inbox, or onboard a
  client from Participants.". If `get_entity_caseload_utilisation` fails on the first load, the Needs
  attention card disappears, as it does for a firm with no engaged participant; "Couldn't load the work
  queue" shows only when a later refetch fails. The only sign of any of these failures is the app-wide
  toast "Couldn't load some data on this page", because none of these queries is marked
  `meta.errorInline` and none has an error branch of its own. Following the board's empty-state advice
  after a failed read can create duplicate cards. Evidence:
  `src/components/entities/sc/ScApprovalsSections.tsx`
  `const loading = rfs.isLoading || portal.isLoading || jobs.isLoading;` and
  `const pendingShifts = (shifts.data ?? []).filter((s) => !s.reviewed_at);` (no error branch; compare
  `FamilyRequestsPanel`, which uses `QueryError`); `src/components/entities/sc/ScWorkspaceSections.tsx`
  `const { data = [], isLoading } = useScRequests();` (the board; compare `ScRfsSection`, which shows
  "Couldn’t load requests"); `src/components/entities/EntityWorkQueue.tsx`
  `if (!isLoading && rows.length === 0) return null;` (runs before the error branch, with `rows`
  defaulting to `[]`); `src/App.tsx` and `src/lib/query-errors.ts` (the toast). Cited on Home, on
  Agreements, approvals and the job board, and on Requests for service and onboarding.

### Requests for service and onboarding

- NEW-support-coordinator-21: Accepting a logged request (NDIA RFS, My Aged Care or self/family),
  onboarding a client yourself, or importing referrals never creates a participant record or a
  support-coordination engagement, and nothing links that board card to a client later. The card can
  reach Active while the person never appears under Participants, Plan & budgets, Goals or Case notes,
  and the board shows no consent, agreement or booking evidence for it. The labels "Accept — start
  onboarding" and "Onboarding started — the client is on your Onboarding board" suggest more than
  happens. Evidence: `supabase/migrations/20260928100000_sc_design.sql`
  `if r.source = 'tenant_referral' and r.participant_id is not null then` (the only engagement path in
  `decide_sc_request`); `sc_onboard_client` and `log_sc_request` insert only into `sc_service_requests`;
  no migration updates `sc_service_requests.participant_id`; `src/lib/sc-workspace.ts`
  `if (!r.participant_id) return null;`. Cited on Requests for service and onboarding and on
  Participants and plan budgets.
- NEW-support-coordinator-22: The RFS inbox's description, "Requests for service from the NDIA (PACE
  payloads) and My Aged Care referrals.", suggests PACE payloads arrive by themselves. There is no PACE
  or My Aged Care connection: every one is logged by hand. The RFS inbox's own text also says logging
  puts the request "on the onboarding board", which happens only after it is accepted. Evidence:
  `src/lib/entity-sections.ts` (the `rfs` description); `supabase/migrations/20260926110000_sc_workspace.sql`
  `there is no PACE / MAC API; the firm records what it was sent`;
  `src/components/entities/sc/ScWorkspaceSections.tsx` `log each one so it sits in this inbox and on the onboarding board`.
  Cited on Requests for service and onboarding.
- NEW-support-coordinator-23: A CSV import that hits a server refusal partway (for example a date such
  as 2026-13-01 that passes the YYYY-MM-DD check but isn't a real date, or a name over 120 characters)
  stops at that row. Earlier rows are already in the inbox, later ones are dropped, and the toast shows
  the raw database message. Evidence: `src/hooks/use-sc-workspace.ts`
  `for (const r of rows) { await rpc<string>("log_sc_request", logRequestArgs(r)); done++; }`;
  `src/lib/sc-workspace.ts` (`importRows` only checks the date pattern). Cited on Requests for service
  and onboarding.

### Participants and plan budgets

- NEW-support-coordinator-31: Every refusal of an external-report upload or open shows the generic
  "Edge Function returned a non-2xx status code", never the server's reason (not engaged, too large,
  storage failure). The same class of problem as GAP-082, which names only create-auditor and
  ndis-admin. Evidence: `src/components/entities/ParticipantReports.tsx`
  `if (error) throw new Error(error.message || "Request failed");`;
  `supabase/functions/participant-reports/index.ts` returns 403, 400 and 500 with reasons. Cited on
  Participants and plan budgets.
- NEW-support-coordinator-32: An external report can't be deleted or replaced once uploaded: the
  function only uploads, lists and signs. Evidence: `supabase/functions/participant-reports/index.ts`
  `Actions: upload (file base64)`. Cited on Participants and plan budgets.
- NEW-support-coordinator-33: The plan statement's budget category comes only from a plan manager's
  payment runs. For NDIA-managed and self-managed participants every transaction shows "Not charged",
  and the warning that the category totals won't add up appears on every statement. Evidence:
  `supabase/migrations/20261029130000_two_person_identity.sql`
  `left join public.pm_payment_batch_items bi on bi.invoice_id = i.id and not bi.cancelled`. Cited on
  Participants and plan budgets.
- NEW-support-coordinator-34: The per-participant budget view and the Whole caseload table resolve the
  plan and its funding categories differently, so the totals and the plan elapsed can disagree for a
  participant with more than one plan or with stale active categories. Evidence:
  `supabase/migrations/20260806105000_entity_participant_budget_expose_id.sql` (every active category)
  and `supabase/migrations/20260720040000_fairness_entity_wiring.sql` (latest plan start, any status),
  against `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  `AND (p.id IS NULL OR fb.care_plan_id IS NULL OR fb.care_plan_id = p.id)`. Cited on Participants and
  plan budgets.

### Providers, recommendations and referrals

- NEW-support-coordinator-41: Saved recommendation options lose their names. The recommendation window
  stores each option's name as `provider_name`, but **Recommendations sent** (the **Participant chose**
  buttons) and the participant's "Choose your provider" panel read `o.name`, so every option shows as
  "Provider". The coordinator can't tell which button is which provider before an irreversible choice,
  and the participant can't tell the options apart. Evidence:
  `src/components/entities/ScRecommendationDialog.tsx` `provider_name: p.entity_name`;
  `src/components/entities/ScRecommendationHistory.tsx` and `src/components/ProviderChoicePanel.tsx`
  `{o.name || "Provider"}`; `create_sc_recommendation` in
  `supabase/migrations/20261029130000_two_person_identity.sql` stores `_options` unchanged. Cited on
  Providers, recommendations and referrals; the reason `sc-record-choice` has no guide.
- NEW-support-coordinator-42: A new recommendation doesn't appear under **Recommendations sent** after
  "Recommendation saved". The window doesn't refresh `my_sc_recommendations`, and lists don't refetch on
  focus, so the list stays stale until the page reloads, which invites duplicate recommendations.
  Evidence: `src/components/entities/ScRecommendationDialog.tsx` (the success handler only toasts, resets
  and closes); `src/App.tsx` `refetchOnWindowFocus: false`. Cited on Providers, recommendations and
  referrals.
- NEW-support-coordinator-43: **Referral sent ✓** never resets. `get_sc_provider_directory` collects
  every referral your firm ever made to that provider, with no 24-hour window, and the button is
  disabled while the participant is in that list. A follow-up referral can't be sent from the screen,
  although `send_sc_provider_referral` would accept one after 24 hours. Evidence:
  `supabase/migrations/20260928100000_sc_design.sql` (the `array_agg` over `sc_provider_referrals` has no
  `created_at` filter); `src/components/entities/sc/ScSections.tsx`
  `const sent = !!forId && p.referred_participants.includes(forId);`. Cited on Providers,
  recommendations and referrals.
- NEW-support-coordinator-44: When **Check reasoning with AI** fails, the reason is lost. On a non-2xx
  response the function's body (`rate_limited`, `ai_gateway_failed`) is never read, and the toast shows
  the library's generic error. Evidence: `src/components/entities/ScRecommendationDialog.tsx` (reads
  `(data as {error}).error`, which is null on a non-2xx); `supabase/functions/score-sc-reasoning/index.ts`
  `json(429, { error: "rate_limited" })`. Not cited.
- NEW-support-coordinator-45: The "isn't on the platform yet" toast can be wrong. When
  `send_sc_provider_referral` notifies nobody, the toast says the provider isn't on the platform, even
  when the provider has an active firm with no active owner or admin to notify. Evidence:
  `src/hooks/use-sc-workspace.ts` (`useSendProviderReferral` decides on `r.notified > 0`);
  `supabase/migrations/20260928100000_sc_design.sql` (`_notify_entity_members(..., true)`, owners and
  admins only). Cited on Providers, recommendations and referrals.
- NEW-support-coordinator-46: Providers have no referral inbox. A referral reaches them only as an
  in-app notification with no link, cut at 1,000 characters, sent to the firm's owners and admins.
  Nothing in `src` reads `sc_provider_referrals`. Evidence:
  `supabase/migrations/20260928100000_sc_design.sql` `left(v_msg, 1000), 'info', null, true);`. Not
  cited (a provider-side gap).
- NEW-support-coordinator-47: Raw server text reaches coordinators. Errors from
  `create_sc_recommendation` and `record_participant_provider_choice` are shown as the raw database
  message (for example "not authorised for this participant", "a choice is already recorded for this
  recommendation" and `affiliation_disclosure_required_before_save`). Evidence:
  `src/components/entities/ScRecommendationDialog.tsx` and `src/components/entities/ScRecommendationHistory.tsx`
  (`toast.error(e.message)`). Not cited; the page lists the messages as they appear.

### Case notes, goals and reports

- NEW-support-coordinator-51: A billable case note for an aged-care participant is still recorded as an
  NDIS 07_002_0106_8_3 coordination draft with the segment `ndis`. The item and segment are hard-coded
  whatever the participant's funding. Evidence: `supabase/migrations/20260928100000_sc_design.sql`
  `v_item constant text := '07_002_0106_8_3'` and `values (v_tenant, _participant_id, v_uid, 'ndis', v_item,`.
  Cited on Case notes, goals and reports.
- NEW-support-coordinator-52: The goal editor's **Save** always sends the status shown in the list, and
  the list falls back to Progressing for any status outside the six. The tags show `active` as On track,
  `completed` as Achieved and `stalled` as At risk, so adding only a percentage or a note to such a goal
  quietly changes it to Progressing. Evidence: `src/components/entities/sc/ScWorkspaceSections.tsx`
  `GOAL_STATUSES.some((s) => s.value === goal.status) ? goal.status : "in_progress"`;
  `src/lib/sc-workspace.ts` `case "on_track": case "active": return { label: "On track", tone: "neutral" };`.
  Cited on Case notes, goals and reports.
- NEW-support-coordinator-53: A case note can't be edited or deleted from the workspace, and the draft
  billing entry a billable note creates can't be withdrawn. A note marked Billable by mistake stays a
  draft until the provider deals with it. Evidence: `src/components/entities/sc/ScSections.tsx`
  (`ScNotesSection` only adds); the only SC case-note functions in `supabase/migrations` are
  `add_sc_case_note`, `get_sc_case_notes` and `get_sc_case_note_month`. Cited on Case notes, goals and
  reports.
- NEW-support-coordinator-54: When incidents were recorded, the report builder's Risks & incidents text
  ends "see the incident register for detail and outcomes", but support-coordination firms have no
  incident register in the workspace. Evidence: `src/lib/sc-workspace.ts`
  `recorded in this period — see the incident register for detail and outcomes.`. Cited on Case notes,
  goals and reports.
- NEW-support-coordinator-55: Failed reads look like empty data in Case notes ("No case notes for this
  participant yet."), Goals ("No plan goals are recorded for this participant yet.") and the report
  builder, which still compiles, with a success toast, from whatever loaded. The only sign is the
  app-wide toast "Couldn't load some data on this page" (none of `useScCaseNotes`,
  `useParticipantGoals` or `useParticipantDelivery` is marked `meta.errorInline`). Evidence:
  `src/components/entities/sc/ScSections.tsx` `(notes.data ?? []).length === 0`;
  `src/components/entities/sc/ScWorkspaceSections.tsx` (`build()` uses `goals.data ?? []` and
  `delivery.data ?? null`). Cited on Case notes, goals and reports.
- NEW-support-coordinator-56: The shared error wording names the wrong thing. `not_authorised` shows
  "You don’t have access to this request." for case notes, goal progress, chasing an agreement, releasing
  a shift and sending a referral, and `already_decided` says "Someone in your team has already decided
  this request." even when the provider sent the request to the job board or a coordinator at the
  provider decided it. Evidence: `src/lib/sc-workspace.ts` (`ERRORS.not_authorised`,
  `ERRORS.already_decided`); `supabase/migrations/20260926130000_job_board_flow.sql`
  `update public.portal_requests set status = 'actioned'`. Not cited; each page explains what the
  message really means.
- NEW-support-coordinator-57: **Progress %** can't be cleared once saved, because
  `set_sc_goal_progress` keeps the old value when none is sent. The **Coordination time billed** total in
  My billing also counts draft (unbilled) entries. Evidence:
  `supabase/migrations/20260928100000_sc_design.sql` `progress_pct = coalesce(_progress_pct, g.progress_pct)`;
  `src/components/entities/CoordinationBillingPanel.tsx` (the minutes total sums every row). Not cited;
  the page states both as rules.

### Agreements, approvals and the job board

- NEW-support-coordinator-61: The release-for-payment wording is misleading. The toast says the shift is
  "routed to the provider’s NDIA claim" (or to the plan manager, the client or family, or package
  billing), and the Approved tab says "Queued for the provider’s NDIA claim batch (bulk claim)." or
  "Released to the plan manager for payment". In fact `sc_release_shift` only records the review and
  sends notifications. No billing step reads `sc_shift_reviews` or waits for it, apart from the plan
  manager's informational tag. Evidence: `supabase/migrations/20260928100000_sc_design.sql`
  (`sc_release_shift`); `src/lib/sc-workspace.ts` (`routeLine`, the release toast);
  `supabase/migrations/20260930010000_pm_gaps.sql` `Informational: payment is`. Cited on Agreements,
  approvals and the job board.
- NEW-support-coordinator-62: Job board listings can't be withdrawn or offered again. No function sets a
  listing to withdrawn. An approved listing offered to 0 subcontractors, or whose offers passed their
  respond-by date (3 days, Sydney date), keeps reading "Approved {date} — live on job board" for 90 days,
  and nobody can accept it. Evidence: `supabase/migrations/20261002020800_subcontractor_space_workspace.sql`
  `_respond_days integer DEFAULT 3`; `supabase/migrations/20260925100000_job_board.sql`
  `IF l.respond_by < (now() AT TIME ZONE 'Australia/Sydney')::date THEN RAISE EXCEPTION 'offer_expired'; END IF;`
  (no update of a listing to withdrawn anywhere in `supabase/migrations`). Cited on Agreements,
  approvals and the job board.
- NEW-support-coordinator-63: *Security.* `_is_participant_coordinator` doesn't check that the firm is
  active or is a support-coordination firm. A member of a suspended firm whose engagement is still
  active (suspension doesn't end engagements) can still call `decide_job_listing` and
  `raise_job_listing`; the screen hides the sections only because a suspended firm sees the onboarding
  pack. `_sc_entity_for`, used by the other SC functions, does check the firm's status. Evidence:
  `supabase/migrations/20260925100000_job_board.sql` (`_is_participant_coordinator` joins
  `participant_engagements` and `business_entity_members` only);
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql`
  `UPDATE public.business_entities be SET onboarding_status='suspended', status='suspended', updated_at=now()`
  (engagements untouched). Not cited.
- NEW-support-coordinator-64: The service-request approval toast always says "the provider is notified
  to match a suitable worker", even when `sc_decide_portal_request` notified nobody. The screen ignores
  the returned count. Evidence: `src/hooks/use-sc-workspace.ts` (`useDecidePortalRequest` ignores
  `r.notified`); `supabase/migrations/20260928100000_sc_design.sql` returns `'notified', v_n`. Cited on
  Agreements, approvals and the job board.
