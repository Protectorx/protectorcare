# Participants and families

These pages are for participants and their family contacts: the care app in a phone or computer browser
(`/m/p` for participants, `/m/f` for family contacts) and the two computer portals (the Client Portal at
`/client` and the Family Portal at `/family`). They cover getting a login, the participant's choice of what
each family contact can see, visits and requests, money, the plan, the service agreement and documents,
messages, feedback and complaints, and the extra screens of the computer portals.

Help persona: none. Participant and family logins have no help assistant: the server refuses them by
design (GAP-086). These pages carry no `help-guide` blocks (owner decision D5), and `npm run docs:guides`
writes no file for this folder. The set is internal (owner decision D6). A provider's staff can use it to
point a participant or family member to the right screen.

Segments outside NDIS and aged care are not covered.

On these pages, *your coordinator* means the coordinator the participant's provider assigns to them,
not a separate support-coordination business. Requests, approvals and messages in the care app go to
the provider's assigned coordinators, or to its managers and company admins when none is assigned. A
support coordinator from another business doesn't receive them (GAP-074).

## Pages

| Page | What it covers |
|---|---|
| [Getting into the participant and family portals](getting-access.md) | Setting the password from your provider's invite, signing in on a computer and on a phone, fixing a login the portal doesn't recognise, opening the Family Portal with an access token, and the Request Access form (GAP-083). |
| [Sharing with your family](sharing-with-family.md) | The participant's first sign-in choice (Full access or Care updates only), changing or stopping sharing, nominating a family member or carer, and what a family contact can see under each choice. |
| [Visits and requests](visits-and-requests.md) | Today's visit and the next three weeks, requesting an extra visit, cancelling a visit (notice and charge), asking for a change to details or weekly hours, following requests, the Updates inbox and care notes. |
| [Money, plan, agreement and documents](money-plan-agreement-and-documents.md) | Budget or Statements by funding type, approving or querying a self-managed invoice, monthly statements (view, PDF, CSV, email), plan and goals, signing the service agreement, shared documents and asking for a copy. |
| [Messages, feedback and help](messages-feedback-and-help.md) | Messaging the coordinator or care team, sending a compliment, feedback, a complaint or an incident report (with or without your name, or confidential), and asking the care team for help through the provider's Helpdesk (GAP-085). |
| [The Family Portal and Client Portal on a computer](desktop-portals.md) | The Family Portal's visits, care information, visit feedback, referrals, requests and Support Chat (GAP-084), and the Client Portal's upcoming support, provider choice, stopping work with a provider, and reimbursement claims and plan reviews. |

## For a domain reviewer (owner decision D8)

Statutory or legal content on these pages is quoted from the code, not checked against a primary source.
A domain reviewer should confirm:

- The complaint confirmation card's "NDIS Quality and Safeguards Commission on 1800 035 544", shown to
  every participant whatever their funding (see NEW-participant-family-53), and the "call 000" lines
  (`src/pages/mobile/portal/SpeakUp.tsx`). Messages, feedback and help.
- The rule that a support coordinator offers at least 3 different providers
  (`recommendation_needs_at_least_3_options`). The Family Portal and Client Portal on a computer.
- The most serious incident kinds that get no automatic family alert (`_incident_family_alert_held` in
  `supabase/migrations/20260930020100_participant_family_review.sql`). Visits and requests.
- Left out on purpose: the Agreement screen's "Signing in the app is the same as signing on paper", and
  the NDIS short-notice cancellation claim rules. The cancellation window on the page is the provider's own
  CANC-01 setting (48 hours by default), not a statutory figure.

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by page:
the first digit is the page (1 getting-access, 2 sharing-with-family, 3 visits-and-requests,
4 money-plan-agreement-and-documents, 5 messages-feedback-and-help, 6 desktop-portals) and the second counts
within that page. Everything here was traced in the repository's code at commit 444becf, not run against a
live database. Entries marked *Security* need a fix, not only a docs note. Entries marked *Not verified*
were traced in code but need a live check. Entries marked *Not cited* are recorded here only.

### Getting into the participant and family portals

- NEW-participant-family-11: *Security.* Request Access can switch off a family contact who is already
  approved. When their contact record has no end date (approved app nominations, approved self-service
  requests, any record without `expires_at`), verifying again sets it back to waiting and inactive, which
  cuts off a login that worked. Anyone who knows the participant's name, date of birth and NDIS number or
  My Aged Care ID, and the contact's email address, can do this. Evidence:
  `supabase/functions/family-verify/index.ts` (the `approved` check needs
  `existing.expires_at && new Date(existing.expires_at) > new Date()`; otherwise the existing row is
  updated with `approval_status: "pending"` and `is_active: false`);
  `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql`
  staff_decide_family_nomination and `supabase/migrations/20260722130000_family_request_approval.sql`
  approve_family_request never set `expires_at`.
- NEW-participant-family-12: A self-service family request never gives a token or a login by itself.
  Approval sets the record approved and active but sets no end date, so verifying again goes back to
  waiting (NEW-participant-family-11). The server's own message ("your access will be enabled once they
  do") is misleading: staff must send an access email or a login invite. Evidence:
  `supabase/migrations/20261029130000_two_person_identity.sql` approve_family_request, the latest
  definition (its UPDATE sets no `expires_at`); `supabase/functions/family-verify/index.ts` (the pending insert has no access token, so the
  hashing trigger sets no `expires_at`; the comment `Re-verifying after approval issues the token` is wrong).
- NEW-participant-family-13: The provider's own staff have no screen to approve a self-service family
  request, and nobody is told that one is waiting. Client Management → Family Portal shows Approve and
  Decline only for nominations. Portals lists the request as Suspended, and Reactivate there doesn't
  approve it. The approval panel exists only in the firm workspace (`/entity`) and the provider portal
  (`/provider-portal`), and its list excludes the provider's own staff. Evidence:
  `src/components/client-management/FamilyPortalTab.tsx` `u.nominated_by && u.approval_status === "pending"`;
  `src/lib/portal-users.ts` familyRows; `src/pages/EntityPortal.tsx` and `src/pages/ProviderPortal.tsx`
  (FamilyRequestsPanel); `supabase/migrations/20260722130000_family_request_approval.sql`
  get_entity_family_requests; `supabase/functions/family-verify/index.ts` (the pending branch sends no
  notification).
- NEW-participant-family-14: Family logins expire with the access token. A family contact created by staff
  gets an end date 90 days away from the hashing trigger, and the care app and the Family Portal then
  refuse the login after that date: the phone shows "Nothing to show for this login" and `/family` shows
  "Invalid or expired token". Access comes back only when staff send a new access email. Evidence:
  `supabase/migrations/20260925150000_portal_access_hardening.sql` tg_family_portal_hash_token
  (`now() + interval '90 days'`); `supabase/migrations/20261019120100_mportal_designated_coordinator.sql`
  `(fu.expires_at is null or fu.expires_at > now())`; `supabase/functions/family-portal-data/index.ts`
  (`expires_at.is.null`).
- NEW-participant-family-15: A signed-in family login with no valid contact record sees a token error on
  `/family`: "Invalid or expired token", the raw "Edge Function returned a non-2xx status code", and a
  **Try a different token** button that signs them out. This misleads someone who signed in with a
  password. Evidence: `src/pages/FamilyPortal.tsx` (the `if (error)` branch renders for signed-in logins
  too); `supabase/functions/family-portal-data/index.ts` returns 400 "Missing authentication" or 401
  "Invalid or expired token" when no record is linked.
- NEW-participant-family-16: *Not cited.* Staff messages promise an email that portal-invite may not send.
  When the record is already linked to a login, or the email address already has a login, no invite email
  goes out, yet staff see "Portal invite sent — the client will get an email to set a password" or "Login
  invite sent — they'll get an email to set a password". Evidence:
  `supabase/functions/portal-invite/index.ts` `let invitedId: string | null = rec.user_id ?? null;` (the
  invite is skipped) and the existing-user fallback; the success messages in
  `src/components/client-management/ClientsTab.tsx` and
  `src/components/client-management/FamilyPortalTab.tsx`.
- NEW-participant-family-17: Sign out in the care app lands on the computer sign-in page (`/login`)
  instead of the phone one (`/m/login`). Signing in there opens the computer portal (`/client` or
  `/family`), not the care app. Evidence:
  `src/components/mobile/PortalLayout.tsx` (Sign out calls the shared signOut, then `navigate("/m/login")`);
  `src/contexts/AuthContext.tsx` `window.location.assign("/login")` runs first.
- NEW-participant-family-18: *Not verified. Not cited.* family-verify's allowed browser origins default to
  `https://prtcas.com.au` only. If the app is served from another origin that isn't listed in
  `ALLOWED_ORIGINS`, the Request Access form fails in the browser with "Failed to send a request to the
  Edge Function". The deployed setting wasn't checked. Evidence:
  `supabase/functions/family-verify/index.ts` `Deno.env.get("ALLOWED_ORIGINS") ?? "https://prtcas.com.au"`.

### Sharing with your family

- NEW-participant-family-21: The family Settings screen describes care updates that aren't shown yet.
  Before the participant has chosen, it reads "{name} has shared care updates with you: visits, care notes
  and wellbeing.", but care notes, wellbeing and the plan stay hidden until the choice is made, and the
  Notes tab says "Care notes are shared once {name} has chosen what to share with you." Evidence:
  `src/pages/mobile/portal/Settings.tsx` (the wording depends only on `ctx.scope`);
  `supabase/migrations/20260928150000_mobile_portals.sql` (`access_scope` defaults to `'care'`, and
  `_mportal_notes_shared` needs `access_scope_set_at`); `src/pages/mobile/portal/ClientNotes.tsx`.
- NEW-participant-family-22: The first sign-in sharing screen is a dead end for anything else. The routes
  let Settings, feedback and complaints, and Updates through, but `/m/consent` hides the header (role tag
  and Updates bell) and the tab bar, and the screen itself has no link to feedback and complaints, Settings
  or Sign out. A participant can reach them only by typing the address. Evidence:
  `src/components/mobile/PortalLayout.tsx` `const fullScreen = path === "/m/consent";` and
  `["/m/consent", "/m/me", "/m/p/speak", "/m/inbox"]`; `src/pages/mobile/portal/Consent.tsx` (only the two
  choice buttons).
- NEW-participant-family-23: A participant whose screen is out of date can try to change the access of a
  contact whose sharing was already stopped, for example from another device (the portal context is
  cached for 60 seconds). They then see the raw database message written for staff, which ends "To share
  again, add them as a new contact so the participant can choose again." The app has no wording for it.
  A contact that staff only switched off (the Active switch) doesn't trigger it: the choice is saved and
  the contact drops off the list. Evidence:
  `supabase/migrations/20260930020100_participant_family_review.sql` tg_family_revoked_is_final
  (`hint = 'contact_revoked'`); `src/lib/mobile-portal.ts` portalError (falls back to the raw message);
  `src/hooks/use-mobile-portal.ts` usePortalContext `staleTime: 60_000`.
- NEW-participant-family-24: Wording. After a nomination the message says "Sent — your provider will
  check and approve them", which suggests approval is certain. The provider can decline, and the
  participant then sees "Not approved" and an update with the reason. Evidence:
  `src/pages/mobile/portal/Settings.tsx`;
  `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql`
  staff_decide_family_nomination (the decline path).

### Visits and requests

- NEW-participant-family-31: Approving an extra-visit request on the provider's office Portal Requests
  screen (`/requests`) only changes its status. It creates no visit, offers no worker and sends the
  participant no update. The participant's Home card then shows "Approved by {coordinator} — finding a
  suitable worker…" until staff use the job board or the roster by hand. When no coordinator is assigned,
  the request goes to managers and company admins with a link to Portals, so this is the only path they
  have. Reject on that screen records no note and posts no update either. Evidence:
  `src/pages/Requests.tsx` actionMutation
  (`.update({ status, reviewed_by: user?.id ?? null, reviewed_at: new Date().toISOString() })`); only
  mportal_coord_decide_request in `supabase/migrations/20260928150000_mobile_portals.sql` inserts the visit
  and calls `_mportal_offer_next`.
- NEW-participant-family-32: The Updates screen's empty state promises "decisions on your requests and
  other news appear here", but decisions on change requests (Update details, More hours each week), and
  extra-visit requests decided on the office Portal Requests screen, never create an update. The "Reply:"
  line under those requests is never filled by the office screen either, because its Approve, Reject and
  actioned buttons set no note. Document and statement requests are different: staff close them with a
  note, which posts an update. Evidence: `src/pages/mobile/portal/Inbox.tsx` (empty state);
  `public.portal_requests` has no trigger except `trg_person_refs_guard`
  (`supabase/migrations/20261029150000_cross_tenant_write_ties.sql`); `src/pages/Requests.tsx`
  actionMutation; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql`
  staff_close_portal_request (`document_copy` and `statement_resend` only);
  `src/components/family-portal/PortalRequestPanel.tsx` `Reply: {r.decision_note}`.

### Money, plan, agreement and documents

- NEW-participant-family-41: Approving or querying an invoice in the care app can't be reached for
  invoices from the current billing chain. Weekly invoices are issued already approved. The participant's
  list shows only sent, overdue, paid and queried invoices, so an issued invoice stays hidden until staff
  mark it sent, and it is then listed as "Approved" although the participant never approved it. The
  server refuses any invoice that already has an approval, so **Approve** and **Query** never appear on
  these invoices. Evidence: `supabase/migrations/20260929040000_weekly_participant_invoices.sql`
  `approved_at = now(), approved_by = _actor,`; `supabase/migrations/20260928150000_mobile_portals.sql`
  mportal_budget `inv.status::text in ('sent', 'overdue', 'paid', 'disputed')` and mportal_invoice_action
  `or i.approved_at is not null then raise exception 'invoice_not_awaiting_approval'`;
  `src/pages/Finance.tsx` STATUS_FLOW `approved: "sent"`; `src/pages/mobile/portal/ClientBudget.tsx`
  (the tag falls back to "Approved").
- NEW-participant-family-42: Some care app failures show raw codes. When the statement email can't be
  queued, mportal-statement-resend answers 502 with `email_not_queued`, the app throws on any non-2xx
  answer, and the friendly "The statement couldn’t be emailed. Your request is with the care team, who will
  send it another way." never appears. `request_failed` (statement email), `access_check_failed` (opening
  a document), and `invoice_not_found` and `invalid_action` (invoice approval) also reach the screen raw,
  because the app has no wording for them. Evidence:
  `supabase/functions/mportal-statement-resend/index.ts` `error: "email_not_queued"`;
  `src/hooks/use-mobile-portal.ts` portalFn; `src/lib/portal-docs.ts` statementResendMessage;
  `src/lib/mobile-portal.ts` portalError (no entries for these codes).
- NEW-participant-family-43: Plan & goals and the Agreement screen don't agree on which agreement to show.
  When a signed agreement exists and a newer version (a variation) is waiting for a signature, Plan & goals
  shows the signed version with **Read the agreement** instead of **Read and sign the agreement**, while the
  Agreement screen shows the version that is waiting. Plan & goals never prompts the participant to sign
  the variation. Evidence: `supabase/migrations/20260930020000_participant_family_gaps.sql` mportal_plan
  `order by (a.status = 'signed') desc`; `supabase/migrations/20261002030100_agreement_prices_legal_nominee.sql`
  mportal_agreement `order by (a.status = 'sent') desc`; `src/pages/mobile/portal/Plan.tsx` (the button
  shows only when the agreement's status is sent).
- NEW-participant-family-44: *Not cited.* The Statements list offers only the last three months with
  completed services, within the past 12 months, while emailing accepts any month in the last 24 months, so
  older statements can be reached only by editing the `/m/p/statement/YYYY-MM` address. **Query** has no
  note box, although the server accepts a note, so the coordinator gets no reason with a query. Evidence:
  `supabase/migrations/20260928150000_mobile_portals.sql` `-- Statement months: the last three months with
  delivered services.`; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql`
  `interval '24 months'`; `src/pages/mobile/portal/ClientBudget.tsx` (the action sends no `_note`).

### Messages, feedback and help

- NEW-participant-family-51: A care app message over 4,000 characters shows the raw code
  `message_too_long`. The app has wording only for `body_too_long`, and the message box has no length
  limit. The same applies to replies in a provider's conversation. Evidence:
  `supabase/migrations/20260928150000_mobile_portals.sql` `raise exception 'message_too_long'`;
  `src/lib/mobile-portal.ts` portalError (only `body_too_long`); `src/pages/mobile/portal/ui.tsx` (the
  input has no maxLength); `supabase/migrations/20261002021200_subcontractor_space_messages.sql`.
- NEW-participant-family-52: The people on a participant's or family contact's coordinator conversation
  are fixed when the first message is sent. A coordinator assigned later is never added, so they don't see
  the conversation or get notified, and a coordinator who has left stays on it. The conversation header
  still names the coordinators assigned now. Evidence:
  `supabase/migrations/20260928150000_mobile_portals.sql` mportal_send_message (adds the conversation's
  people only when it creates the conversation; mportal_coord_threads lists only conversations the
  coordinator is on); nothing on coordinator_assignments touches thread_participants;
  `supabase/migrations/20261002020200_sub_client_threads.sql` `_mportal_coordinator_names`.
- NEW-participant-family-53: The complaint confirmation card always points to the NDIS Quality and
  Safeguards Commission on 1800 035 544, whatever the participant's funding, so aged-care participants see
  it too. For a domain reviewer (D8). Evidence: `src/pages/mobile/portal/SpeakUp.tsx` (no funding check,
  although the portal context carries the funding).
- NEW-participant-family-54: The care app's help request form says "To report an incident or make a
  complaint, contact your provider directly.", but the app has its own feedback and complaints screen
  (`/m/p/speak`) that files straight with the provider. Evidence: `src/pages/mobile/portal/Help.tsx`;
  `src/pages/mobile/portal/SpeakUp.tsx`.
- NEW-participant-family-55: *Not cited.* A confidential complaint notifies the provider's managers
  ("Complaint received in the care app — review it in Submissions."), but managers can't open it: only
  company admins and platform admins can read a confidential submission. Evidence:
  `supabase/migrations/20260930020100_participant_family_review.sql` `_mportal_notify_managers` (managers
  and company admins); `supabase/migrations/20260718190000_ndis_form_engine_tables.sql` the
  feedback_submissions read policy.

### The Family Portal and Client Portal on a computer

- NEW-participant-family-61: Family Portal feedback, referral and Support Chat failures all show the raw
  "Edge Function returned a non-2xx status code". The real reasons (a name shorter than 2 characters,
  access ended, chat ended, a message over 2,000 characters, a failed save) never reach the family member,
  because these screens don't read the server's answer. The same class as GAP-082. Evidence:
  `src/pages/FamilyPortal.tsx` (submitReferral and submitFeedback read `(data as any)?.error`, which is
  null on any non-2xx answer); `src/components/family-portal/FamilyChatWidget.tsx` `if (error) throw error;`;
  `supabase/functions/family-portal-feedback/index.ts` and `supabase/functions/family-portal-chat/index.ts`
  (400, 401, 404, 409 and 500 answers).
- NEW-participant-family-62: The Client Portal's floating **Messages** button opens Secure Messages, but it
  never works for participant logins: it always shows "No conversations yet", and creating a conversation
  says "Select at least one participant". Portal logins belong to no organisation, and the messaging
  screens need one. Evidence: `src/components/MessagingLauncher.tsx`; `src/components/MessagingCenter.tsx`
  (`enabled: !!tenant && open`); `src/hooks/use-secure-messaging.ts`
  `if (!tenantId || !user?.id) return [];`; `supabase/functions/portal-invite/index.ts`
  `Do NOT set profiles.tenant_id for portal users.`
- NEW-participant-family-63: Client Portal reimbursement claims and plan-review requests are filed with
  PRTCAS whoever the participant's provider is, but the Claims & reviews tab says "Your provider reviews
  each one." and an attachment status says "your provider will follow up". A plan review sent while signed
  out is matched by NDIS number only against PRTCAS's own participants. Evidence:
  `supabase/functions/submit-form/index.ts` `every other form goes to the canonical PRTCAS platform tenant.`;
  `src/pages/ClientPortal.tsx` `Your provider reviews each one.`
- NEW-participant-family-64: An **Issue** rating from the Family Portal alerts nobody: the server only adds
  a line to the provider's activity log, while the staff-side form for the same rating sends a
  notification. **Past Feedback** also doesn't refresh after a rating is sent. Evidence:
  `supabase/functions/family-portal-feedback/index.ts` (an `activities` insert only);
  `src/components/client-management/FamilyPortalTab.tsx` (inserts a notification for an issue rating);
  `src/pages/FamilyPortal.tsx` submitFeedback `onSuccess` (a message only).
- NEW-participant-family-65: When the provider's staff end a Live Chat session, the Family Portal's chat
  window keeps the old session. Sending then fails with the generic non-2xx message, and nothing tells the
  family member the chat has ended until they reload the page. Evidence:
  `src/components/family-portal/FamilyChatWidget.tsx` (the session id is never cleared and the poll ignores
  the status); `supabase/functions/family-portal-chat/index.ts` `This chat has ended` (409).
- NEW-participant-family-66: After a reimbursement claim or plan review is sent from the Client Portal, the
  only link on the confirmation screen is **Back to home**, which opens the public site's home page. Nothing
  leads back to the Client Portal (similar to GAP-073). Evidence:
  `src/pages/public/ReimbursementPage.tsx` and `src/pages/public/PlanReviewRequestPage.tsx`
  (`<Link to="/">Back to home</Link>`).
