# New gaps found by the documentation packages

One index of every `NEW-*` gap that the documentation packages (WP3–WP15) recorded in their folder
READMEs, under each README's **New gaps found** heading. This file only links them: the full entry, with
its evidence, stays in the README, which is the record pages cite. The register of known gaps is
[_gaps.md](_gaps.md); moving any of these into it is the owner's call (decision D9).

513 gaps in 15 folders. Flags, as the READMEs mark them:

- **Security** (19): needs a fix in the code, not only a docs note.
- **Verify** (14): traced in the code but not settled by it; needs a live check (the READMEs say *Verify*, *Not verified*, "traced" or "to confirm against real data").
- **Plausible** (3): depends on something the repository can't settle, such as the database time zone or network timing.
- **Decide** (2): needs an owner decision.

Each link opens the README section the entry sits under (the entries themselves have no anchors). The
summary is the entry's own first sentence, shortened with … where it runs long. An id that appears in no
row here is not a recorded gap: `src/test/platform-docs.test.ts` checks that this index and the READMEs
list the same ids.

## applicant

13 gaps · from [applicant/README.md](applicant/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-applicant-11](applicant/README.md#register-your-business) | Verify | Invitation links may not open the password page. |
| [NEW-applicant-12](applicant/README.md#register-your-business) |  | The Join page shows "Registration submitted — ProtectorCare will review and approve your account." even when the invitation email failed: the function returns `contact_invited`, and the page ignores it. |
| [NEW-applicant-13](applicant/README.md#register-your-business) |  | Raw error codes appear as the Join page's error message: `could_not_register`, `platform_not_configured` and `internal_error`, because the page shows the response's `error` when there is no `detail`. |
| [NEW-applicant-14](applicant/README.md#register-your-business) |  | Linking an existing login is case-sensitive on the typed contact email. |
| [NEW-applicant-21](applicant/README.md#your-onboarding-pack) |  | The reasons the e-sign agreement can't be started are never shown. |
| [NEW-applicant-22](applicant/README.md#your-onboarding-pack) |  | Most of the signing page's error messages can't appear. usign-public answers an invalid, expired, signed or declined link, a wrong turn, a wrong access code and a lockout with non-2xx statuses, so signers always see "Could not load this … |
| [NEW-applicant-23](applicant/README.md#your-onboarding-pack) |  | After **Decline**, the signing page says "The sender has been notified.", but usign-public's decline only sets statuses and writes an audit event: nobody is notified. |
| [NEW-applicant-24](applicant/README.md#your-onboarding-pack) |  | If sealing fails, the unsigned source PDF is filed as the verified **Subcontractor agreement**: the filing trigger uses the sealed path or, failing that, the source path, and marks the row verified as soon as the envelope completes. |
| [NEW-applicant-25](applicant/README.md#your-onboarding-pack) |  | Replacing an e-signed agreement breaks the reviewer's view link. |
| [NEW-applicant-26](applicant/README.md#your-onboarding-pack) | Verify | The e-sign tab may be blocked as a pop-up: `window.open` runs after an awaited call that generates the PDF, by which time the click may no longer count as a user action. |
| [NEW-applicant-27](applicant/README.md#your-onboarding-pack) |  | The submission check ignores a document's review status and a missing expiry date. |
| [NEW-applicant-28](applicant/README.md#your-onboarding-pack) |  | **E-sign** can never work. start-agreement-esign saves the agreement PDF at `agreements/{entity}-{timestamp}.pdf` in the `files` bucket and stores that as the envelope's `source_document_path`, but usign-public/session only accepts a … |
| [NEW-applicant-29](applicant/README.md#your-onboarding-pack) |  | A document that expires while the application is submitted doesn't move it back to **In progress**, and it stays in Protector & Care's approval inbox with the expired document. |

## firms

20 gaps · from [firms/README.md](firms/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-firms-11](firms/README.md#your-firm-workspace) |  | Firms with their own organisation workspace never see the plan-management counts (**Invoice intake**, **Validation**, **Risk review**) in the main sidebar. |
| [NEW-firms-12](firms/README.md#your-firm-workspace) |  | A member a plan-management or support-coordination firm invites holds both the partner and the employee role. |
| [NEW-firms-13](firms/README.md#your-firm-workspace) |  | **Talk to a person** from a member the firm invited is raised as a worker helpdesk request to the firm's own admins and managers, not to ProtectorCare. |
| [NEW-firms-14](firms/README.md#your-firm-workspace) |  | The `firm-change-password` guide must link a firm page (a plan_manager or support_coordinator guide may only link `/entity`), so its **Take me there** opens **Organisation**, which has nothing about passwords. |
| [NEW-firms-15](firms/README.md#your-firm-workspace) | Security | A login that already belongs to another organisation isn't moved into the firm's workspace, and is given roles in the organisation it already belongs to. |
| [NEW-firms-16](firms/README.md#your-firm-workspace) |  | A login with no organisation workspace that has MFA turned on can't reach `/entity`. |
| [NEW-firms-21](firms/README.md#your-organisation-and-team) |  | Team invite failures show only "Edge Function returned a non-2xx status code". |
| [NEW-firms-22](firms/README.md#your-organisation-and-team) |  | Expired firm invitations never leave **Awaiting acceptance**, and inviting the same email again reuses the expired invitation, so the admin is told the invitation was sent although it can't be accepted. |
| [NEW-firms-23](firms/README.md#your-organisation-and-team) |  | The warning "They can accept it from the banner when they next sign in." is untrue for anyone without an organisation workspace. |
| [NEW-firms-24](firms/README.md#your-organisation-and-team) | Security, Verify | Deactivating a member only switches off their firm membership. |
| [NEW-firms-25](firms/README.md#your-organisation-and-team) | Security | invite-entity-worker accepts a free-text `role` of up to 40 characters from the caller, and the provisioning function stores it as the membership role. |
| [NEW-firms-26](firms/README.md#your-organisation-and-team) |  | Inviting a new email to a firm whose workspace was never set up creates the login and sends the set-password email before provisioning refuses with "workspace not ready". |
| [NEW-firms-27](firms/README.md#your-organisation-and-team) |  | Minor. |
| [NEW-firms-31](firms/README.md#family-access-requests) |  | Approving a family member's own request doesn't let them in. |
| [NEW-firms-32](firms/README.md#family-access-requests) |  | Nothing tells a firm or provider that a family request has arrived: no notification and no count on **Home** or on the Provider Portal. |
| [NEW-firms-33](firms/README.md#family-access-requests) |  | The decline button is an icon-only cross with no text, title or accessible name, and it declines on one click with no confirmation. |
| [NEW-firms-34](firms/README.md#family-access-requests) |  | When a firm or provider approves a participant's own nomination from this card, the participant isn't told. |
| [NEW-firms-35](firms/README.md#family-access-requests) |  | Owners and managers of a subcontractor that runs its own workspace have nowhere to see family access requests: the Provider Portal sends them to the workspace's client list, and no workspace page shows the card. |
| [NEW-firms-36](firms/README.md#family-access-requests) |  | A family member who was declined and asks again is stuck without knowing it. |
| [NEW-firms-37](firms/README.md#family-access-requests) |  | The decision doesn't check that the request is still waiting. |

## participant-family

29 gaps · from [participant-family/README.md](participant-family/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-participant-family-11](participant-family/README.md#getting-into-the-participant-and-family-portals) | Security | Request Access can switch off a family contact who is already approved. |
| [NEW-participant-family-12](participant-family/README.md#getting-into-the-participant-and-family-portals) |  | A self-service family request never gives a token or a login by itself. |
| [NEW-participant-family-13](participant-family/README.md#getting-into-the-participant-and-family-portals) |  | The provider's own staff have no screen to approve a self-service family request, and nobody is told that one is waiting. |
| [NEW-participant-family-14](participant-family/README.md#getting-into-the-participant-and-family-portals) |  | Family logins expire with the access token. |
| [NEW-participant-family-15](participant-family/README.md#getting-into-the-participant-and-family-portals) |  | A signed-in family login with no valid contact record sees a token error on `/family`: "Invalid or expired token", the raw "Edge Function returned a non-2xx status code", and a **Try a different token** button that signs them out. |
| [NEW-participant-family-16](participant-family/README.md#getting-into-the-participant-and-family-portals) |  | Staff messages promise an email that portal-invite may not send. |
| [NEW-participant-family-17](participant-family/README.md#getting-into-the-participant-and-family-portals) |  | Sign out in the care app lands on the computer sign-in page (`/login`) instead of the phone one (`/m/login`). |
| [NEW-participant-family-18](participant-family/README.md#getting-into-the-participant-and-family-portals) | Verify | family-verify's allowed browser origins default to `https://prtcas.com.au` only. |
| [NEW-participant-family-21](participant-family/README.md#sharing-with-your-family) |  | The family Settings screen describes care updates that aren't shown yet. |
| [NEW-participant-family-22](participant-family/README.md#sharing-with-your-family) |  | The first sign-in sharing screen is a dead end for anything else. |
| [NEW-participant-family-23](participant-family/README.md#sharing-with-your-family) |  | A participant whose screen is out of date can try to change the access of a contact whose sharing was already stopped, for example from another device (the portal context is cached for 60 seconds). |
| [NEW-participant-family-24](participant-family/README.md#sharing-with-your-family) |  | Wording. |
| [NEW-participant-family-31](participant-family/README.md#visits-and-requests) |  | Approving an extra-visit request on the provider's office Portal Requests screen (`/requests`) only changes its status. |
| [NEW-participant-family-32](participant-family/README.md#visits-and-requests) |  | The Updates screen's empty state promises "decisions on your requests and other news appear here", but decisions on change requests (Update details, More hours each week), and extra-visit requests decided on the office Portal Requests … |
| [NEW-participant-family-41](participant-family/README.md#money-plan-agreement-and-documents) |  | Approving or querying an invoice in the care app can't be reached for invoices from the current billing chain. |
| [NEW-participant-family-42](participant-family/README.md#money-plan-agreement-and-documents) |  | Some care app failures show raw codes. |
| [NEW-participant-family-43](participant-family/README.md#money-plan-agreement-and-documents) |  | Plan & goals and the Agreement screen don't agree on which agreement to show. |
| [NEW-participant-family-44](participant-family/README.md#money-plan-agreement-and-documents) |  | The Statements list offers only the last three months with completed services, within the past 12 months, while emailing accepts any month in the last 24 months, so older statements can be reached only by editing the … |
| [NEW-participant-family-51](participant-family/README.md#messages-feedback-and-help) |  | A care app message over 4,000 characters shows the raw code `message_too_long`. |
| [NEW-participant-family-52](participant-family/README.md#messages-feedback-and-help) |  | The people on a participant's or family contact's coordinator conversation are fixed when the first message is sent. |
| [NEW-participant-family-53](participant-family/README.md#messages-feedback-and-help) |  | The complaint confirmation card always points to the NDIS Quality and Safeguards Commission on 1800 035 544, whatever the participant's funding, so aged-care participants see it too. |
| [NEW-participant-family-54](participant-family/README.md#messages-feedback-and-help) |  | The care app's help request form says "To report an incident or make a complaint, contact your provider directly.", but the app has its own feedback and complaints screen (`/m/p/speak`) that files straight with the provider. |
| [NEW-participant-family-55](participant-family/README.md#messages-feedback-and-help) |  | A confidential complaint notifies the provider's managers ("Complaint received in the care app — review it in Submissions."), but managers can't open it: only company admins and platform admins can read a confidential submission. |
| [NEW-participant-family-61](participant-family/README.md#the-family-portal-and-client-portal-on-a-computer) |  | Family Portal feedback, referral and Support Chat failures all show the raw "Edge Function returned a non-2xx status code". |
| [NEW-participant-family-62](participant-family/README.md#the-family-portal-and-client-portal-on-a-computer) |  | The Client Portal's floating **Messages** button opens Secure Messages, but it never works for participant logins: it always shows "No conversations yet", and creating a conversation says "Select at least one participant". |
| [NEW-participant-family-63](participant-family/README.md#the-family-portal-and-client-portal-on-a-computer) |  | Client Portal reimbursement claims and plan-review requests are filed with PRTCAS whoever the participant's provider is, but the Claims & reviews tab says "Your provider reviews each one." and an attachment status says "your provider will … |
| [NEW-participant-family-64](participant-family/README.md#the-family-portal-and-client-portal-on-a-computer) |  | An **Issue** rating from the Family Portal alerts nobody: the server only adds a line to the provider's activity log, while the staff-side form for the same rating sends a notification. |
| [NEW-participant-family-65](participant-family/README.md#the-family-portal-and-client-portal-on-a-computer) |  | When the provider's staff end a Live Chat session, the Family Portal's chat window keeps the old session. |
| [NEW-participant-family-66](participant-family/README.md#the-family-portal-and-client-portal-on-a-computer) |  | After a reimbursement claim or plan review is sent from the Client Portal, the only link on the confirmation screen is **Back to home**, which opens the public site's home page. |

## plan-manager

30 gaps · from [plan-manager/README.md](plan-manager/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-plan-manager-11](plan-manager/README.md#onboarding-plan-managed-clients) |  | Withdrawing a request the provider has already decided (the list was loaded before the decision) shows "Only your firm’s owners and admins can do this.", which suggests a permissions problem. |
| [NEW-plan-manager-12](plan-manager/README.md#onboarding-plan-managed-clients) |  | The NDIS number read from the plan is shown as "NDIS number on the plan: {n} (the provider records it when they confirm)." It isn't sent with the request (no column or RPC parameter), and confirming doesn't capture it or write it to the … |
| [NEW-plan-manager-13](plan-manager/README.md#onboarding-plan-managed-clients) |  | A Word (.docx) plan can be read with **Read details from the plan** but can't be sent: the form only accepts a PDF or an image. |
| [NEW-plan-manager-14](plan-manager/README.md#onboarding-plan-managed-clients) |  | The "Plan budgets not loaded" note sent to the plan manager ends "— check the budgets on the client record", but a firm that only does plan management has no Plan & budgets section, so it can't make that check. |
| [NEW-plan-manager-15](plan-manager/README.md#onboarding-plan-managed-clients) |  | "Every budget needs an amount above zero." is also shown for an amount above $5,000,000, which the message doesn't mention. |
| [NEW-plan-manager-21](plan-manager/README.md#invoice-intake) |  | Invoices entered through Invoice intake are never linked to a provider record, so the affiliated-provider disclosure on the Claims board and the affiliated-provider risk signal never apply to them, even when the provider is affiliated with … |
| [NEW-plan-manager-22](plan-manager/README.md#invoice-intake) |  | The line under the **Invoice intake** heading says details are "read and matched automatically". |
| [NEW-plan-manager-23](plan-manager/README.md#invoice-intake) |  | An emailed invoice document can be opened or read only once its malware scan is `clean`. |
| [NEW-plan-manager-24](plan-manager/README.md#invoice-intake) |  | If an upload fails after the intake card is created, an empty card (no document) is left in Invoice intake and has to be rejected by hand. |
| [NEW-plan-manager-25](plan-manager/README.md#invoice-intake) |  | A failed read, or a missing reader, is never saved to the intake card. |
| [NEW-plan-manager-26](plan-manager/README.md#invoice-intake) |  | Invoices rejected at intake stay on the Claims board under **Exceptions** ("Rejected at intake") for good: unlike invoices rejected on the board, they never drop off after 30 days. |
| [NEW-plan-manager-31](plan-manager/README.md#claims-board-validation-and-risk-review) |  | **Query** and **Send back — bill via PRTCAS** on the Claims board send nothing to the provider, although the card's tag reads "Queried with provider" and the Query box says the invoice waits "until the provider answers". |
| [NEW-plan-manager-32](plan-manager/README.md#claims-board-validation-and-risk-review) |  | The affiliated-provider approval box says the reason "is logged as a conflict-of-interest disclosure", but the server stores it only as the decision's reason. |
| [NEW-plan-manager-33](plan-manager/README.md#claims-board-validation-and-risk-review) |  | The plan-management counts beside **Invoice intake**, **Validation** and **Risk review** appear only in the standalone firm workspace rail. |
| [NEW-plan-manager-34](plan-manager/README.md#claims-board-validation-and-risk-review) |  | A refusal for role reasons on Risk review (hold or clear) and on resolving an unmatched remittance line shows "Only your firm’s owners and admins can claim.", which is claim wording on actions that aren't claims, because pmDesignError … |
| [NEW-plan-manager-35](plan-manager/README.md#claims-board-validation-and-risk-review) |  | The "Plan funds ✓ — {amount} left across budgets" tag adds up every current budget of the participant, so it can show ✓ when the support category the invoice draws on is short. |
| [NEW-plan-manager-41](plan-manager/README.md#claiming-from-the-ndia) |  | **Import NDIA results** records any row with no reject code and no status as paid in full. |
| [NEW-plan-manager-42](plan-manager/README.md#claiming-from-the-ndia) |  | Some NDIA rejections can never be resolved in ProtectorCare. |
| [NEW-plan-manager-43](plan-manager/README.md#claiming-from-the-ndia) |  | Voiding a duplicate-claim rejection, or closing every rejected line, puts the invoice back in **Ready for Claim** with "Approved — draft claim" and **Draft claim**, which invites a second claim for a support the NDIA has said is a … |
| [NEW-plan-manager-51](plan-manager/README.md#remittance-and-provider-payments) |  | Some server refusals appear as raw codes. |
| [NEW-plan-manager-52](plan-manager/README.md#remittance-and-provider-payments) |  | The empty **Ready to pay** list says "Invoices appear here once you have approved them in the review queue." Approval happens on the Claims board, and no section is called the review queue. |
| [NEW-plan-manager-53](plan-manager/README.md#remittance-and-provider-payments) |  | **Cancel** on a payment run takes effect on one click, with no confirmation, while **Mark paid** has a confirmation box. |
| [NEW-plan-manager-54](plan-manager/README.md#remittance-and-provider-payments) |  | The **Remittance advice** download is offered on every run, cancelled ones included, so an advice can be downloaded for a run that was never paid. |
| [NEW-plan-manager-55](plan-manager/README.md#remittance-and-provider-payments) |  | **Ready to pay** doesn't leave out invoices a PRTCAS subcontractor sent directly (for example one approved before the redirect rule), so such an invoice is listed and fails only when the run is created, with the raw … |
| [NEW-plan-manager-56](plan-manager/README.md#remittance-and-provider-payments) |  | A short NDIA payment has no follow-up in the app, a payment run still pays the provider the full invoice total, and the **Short** tag disappears once the provider is paid. |
| [NEW-plan-manager-57](plan-manager/README.md#remittance-and-provider-payments) |  | Once a **Charge to** category is chosen for a ticked invoice (or chosen for you), it can't be set back to not charged: the list has no empty option, and unticking doesn't clear the choice. |
| [NEW-plan-manager-61](plan-manager/README.md#participant-statements) |  | Emailing a statement for this quarter or **Full plan to date** is refused with "The statement period can’t end in the future." every morning in Australia, until 10 am AEST (11 am AEDT, earlier in Adelaide and Perth). |
| [NEW-plan-manager-62](plan-manager/README.md#participant-statements) |  | A statement email can go out under the identity of the organisation that holds the participant's record (Protector & Care, the tenant every self-registered firm is attached to). |
| [NEW-plan-manager-63](plan-manager/README.md#participant-statements) |  | The **Sent to** status can never show a bounce, a spam complaint or delivery, so a statement that bounced still reads "Sent". |
| [NEW-plan-manager-64](plan-manager/README.md#participant-statements) |  | A statement send refused because your membership is no longer active shows "Only your firm’s owners and admins can do this.", which is wrong for statements: any active member may send one. |

## provider

35 gaps · from [provider/README.md](provider/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-provider-11](provider/README.md#your-provider-portal-and-across-the-portal) |  | A PRTCAS space has no notification bell. |
| [NEW-provider-12](provider/README.md#your-provider-portal-and-across-the-portal) |  | A legacy workspace's sidebar decides who is a subcontractor from business membership, not from the role the workspace pages check. |
| [NEW-provider-13](provider/README.md#your-provider-portal-and-across-the-portal) |  | Refusals of a care-log report upload or open never reach the user. |
| [NEW-provider-14](provider/README.md#your-provider-portal-and-across-the-portal) | Decide | Field workers see their business's money on the Provider Portal: every delivery claim with its remittance amount, and all of the provider's remittances (**Billed**, **Platform fee**, **Your share**). |
| [NEW-provider-15](provider/README.md#your-provider-portal-and-across-the-portal) |  | The **Your PRTCAS space** card fails silently. |
| [NEW-provider-21](provider/README.md#clients-bookings-and-the-job-board) |  | **Repeats** (**Weekly**, **Fortnightly**, **Monthly**) books one visit and only marks it as repeating. |
| [NEW-provider-22](provider/README.md#clients-bookings-and-the-job-board) |  | The booking confirmation says the worker was "notified in the worker app", but nothing notifies the worker: no trigger on `client_shifts` and nothing in `sub_book_shift` sends a notification. |
| [NEW-provider-23](provider/README.md#clients-bookings-and-the-job-board) |  | A PRTCAS space can't move a visit or change its worker from the screen, although `sub_change_shift` supports both. |
| [NEW-provider-24](provider/README.md#clients-bookings-and-the-job-board) |  | Bookings in a legacy workspace skip the server checks for approved scope, past dates and client and worker ownership: the browser inserts into `client_shifts` directly. |
| [NEW-provider-25](provider/README.md#clients-bookings-and-the-job-board) |  | The **Job board** empty state says "Approved listings in your area appear here", but offers go to every eligible subcontractor whatever its area. |
| [NEW-provider-26](provider/README.md#clients-bookings-and-the-job-board) |  | A company admin or manager of a legacy workspace who is not a member of the business can open **My clients** and **Job board**, but **Send to PRTCAS** stays greyed out and **Job board** is always empty, with no explanation on screen. |
| [NEW-provider-27](provider/README.md#clients-bookings-and-the-job-board) |  | The **My clients** description says it shows only the clients the business brought onboard, but in a space the list shows every client actively allocated to the business, job-board clients included. |
| [NEW-provider-31](provider/README.md#workers-and-portal-access) |  | Adding a worker whose email already has a login shows "Invite sent" whenever the invitation email is merely queued, even when email delivery isn't set up, so the email may never leave. |
| [NEW-provider-32](provider/README.md#workers-and-portal-access) |  | Refusal reasons from `invite-entity-worker` ("Only the business owner can add workers", "Your business must be approved before adding workers", "valid email required") and from `worker-mobile-issue-invite` never reach the screen. |
| [NEW-provider-33](provider/README.md#workers-and-portal-access) |  | **Send screening to PRTCAS** shows raw server codes (`not_authorised`, `read_only`, `check_number_and_expiry_required`), the same pattern as GAP-069 on booking. |
| [NEW-provider-34](provider/README.md#workers-and-portal-access) |  | After **Send invite** succeeds, **My workers** doesn't refresh, so a new worker appears only after a reload. |
| [NEW-provider-35](provider/README.md#workers-and-portal-access) |  | Adding an existing-login email again reuses any invitation still marked pending, even after its 14-day expiry has passed. |
| [NEW-provider-36](provider/README.md#workers-and-portal-access) |  | On **My portals** a family member's request that is still waiting for approval shows as **Suspended**, because waiting requests are stored switched off and the status checks that first. |
| [NEW-provider-41](provider/README.md#compliance-documents) |  | PRTCAS has no screen to verify a renewal from an approved subcontractor. |
| [NEW-provider-42](provider/README.md#compliance-documents) |  | No screen fully reinstates an automatically suspended care-provider subcontractor. |
| [NEW-provider-43](provider/README.md#compliance-documents) | Security | Any active member of a business, field workers included, can mark its own compliance documents verified (and set `verified_at`) through the API: the member policy allows every write with no column restriction, and no trigger guards the … |
| [NEW-provider-44](provider/README.md#compliance-documents) |  | A renewal doesn't reset the record of the last reminder sent. |
| [NEW-provider-45](provider/README.md#compliance-documents) |  | Replacing an e-signed subcontractor agreement by upload writes the file to the `subcontractor-docs` store but leaves the record pointing at the `files` store, so PRTCAS's **View** opens the wrong store. |
| [NEW-provider-46](provider/README.md#compliance-documents) |  | The expiry reminder names the business by its legal name and the document by its raw code (for example `public_liability_insurance`), not its label. |
| [NEW-provider-47](provider/README.md#compliance-documents) |  | `get_my_onboarding` takes any kind of business and prefers one still onboarding, so a provider owner who is also a member of a plan-management or support-coordination firm that is still onboarding sees that firm's documents on … |
| [NEW-provider-51](provider/README.md#invoices-remittance-and-accounting) |  | When the accounting sign-in is cancelled or fails before ProtectorCare can match it, `accounting-callback` sends the browser to `/finance?tab=invoices`, not back to `/provider-portal/accounting`. |
| [NEW-provider-52](provider/README.md#invoices-remittance-and-accounting) |  | The account boxes' hint says "Nothing is posted until both are set." That is misleading: invoices to PRTCAS post with no accounts set, and a payment with nothing retained needs only the bank account. |
| [NEW-provider-61](provider/README.md#messages) |  | In a conversation longer than 200 messages, the conversation window never shows the newest messages: it loads the oldest 200, while the list row still shows the latest message. |
| [NEW-provider-62](provider/README.md#messages) |  | Only the first message to a client notifies the client. |
| [NEW-provider-63](provider/README.md#messages) |  | A client whose portal access is suspended still appears in **New message** → **To**, and the message fails only on **Send**. |
| [NEW-provider-71](provider/README.md#coordination-and-leaving-prtcas) |  | After the 30-day exit, the owner's business membership stays active and `get_my_entities` has no exited filter, so the new organisation's sidebar probably keeps the subcontractor-only links and the PRTCAS heading after the business has … |
| [NEW-provider-72](provider/README.md#coordination-and-leaving-prtcas) |  | The **Coordination** page's locked text says new coordinators can be added "once you're back at 5", even to a business that has never reached 5. |
| [NEW-provider-73](provider/README.md#coordination-and-leaving-prtcas) |  | **End** on a coordination has no confirmation and stays enabled below 5, although an ended assignment can't then be replaced until the count is back at 5. |
| [NEW-provider-74](provider/README.md#coordination-and-leaving-prtcas) |  | Assignments whose end date has passed stay in the owner's **Coordination** table (filtered only on not ended), although they are no longer current and the coordinator's caseload no longer shows them. |
| [NEW-provider-75](provider/README.md#coordination-and-leaving-prtcas) |  | A space coordinator's **Add support** fails when **Amount** is left empty, and so does **Save** on a support's row after the amount is cleared. |

## prtcas-operator

45 gaps · from [prtcas-operator/README.md](prtcas-operator/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-prtcas-operator-11](prtcas-operator/README.md#prtcas-access-views-and-staff) |  | The "New PRTCAS support operator" and "PRTCAS access granted" bell notifications open Access & roles (`/admin/access`). |
| [NEW-prtcas-operator-12](prtcas-operator/README.md#prtcas-access-views-and-staff) |  | The reverse of GAP-079. |
| [NEW-prtcas-operator-13](prtcas-operator/README.md#prtcas-access-views-and-staff) |  | An extension of GAP-001. |
| [NEW-prtcas-operator-14](prtcas-operator/README.md#prtcas-access-views-and-staff) |  | The setup wizard treats any atomic-onboard refusal whose text contains "already" or "exists" as "Looks like your workspace is already set up. Reloading…" and reloads the page. |
| [NEW-prtcas-operator-15](prtcas-operator/README.md#prtcas-access-views-and-staff) |  | A mistyped PRTCAS ABN that still passes the checksum, or a blank ABN, silently creates a new, separate organisation without asking first, and the wizard records the registration answer on it. |
| [NEW-prtcas-operator-21](prtcas-operator/README.md#support-inbox) |  | An open Resolved question shows two buttons labelled **Close**. |
| [NEW-prtcas-operator-22](prtcas-operator/README.md#support-inbox) |  | A failed status change or reply only shows a toast. |
| [NEW-prtcas-operator-23](prtcas-operator/README.md#support-inbox) |  | The server codes `auditor_read_only` and `invalid_status` have no friendly text, so they would show raw. |
| [NEW-prtcas-operator-31](prtcas-operator/README.md#sales-enquiries) |  | When no tenant is flagged is_platform, the list fails with the raw code `no_platform_tenant` under "Couldn't load sales enquiries". |
| [NEW-prtcas-operator-32](prtcas-operator/README.md#sales-enquiries) |  | **Add note only** shows the toast "Marked {status} — recorded in the audit log." with the status the enquiry already has, so it reads as though the status changed when only a note was added. |
| [NEW-prtcas-operator-41](prtcas-operator/README.md#tenant-billing-and-plans) |  | The Ctrl/Cmd+K palette hides its **Navigation** (module) list once two or more characters are typed, although its placeholder says "Search anything… modules, customers, invoices". |
| [NEW-prtcas-operator-42](prtcas-operator/README.md#tenant-billing-and-plans) |  | **Check Stripe (dry run)** under-reports. |
| [NEW-prtcas-operator-43](prtcas-operator/README.md#tenant-billing-and-plans) |  | The resync success toast says "audit-logged" even when writing the audit log entry failed: the function only writes a console warning and still reports success. |
| [NEW-prtcas-operator-44](prtcas-operator/README.md#tenant-billing-and-plans) |  | Admin → Plan: the "Plan set to {name}" toast is followed at once by a page reload, so the operator barely sees any confirmation. |
| [NEW-prtcas-operator-45](prtcas-operator/README.md#tenant-billing-and-plans) |  | Admin → Plan: the "Current plan:" badge shows the raw plan code (for example `professional`) while the plan cards show the plan's name. |
| [NEW-prtcas-operator-51](prtcas-operator/README.md#audit-access-and-exports) |  | The Tier 1 card on Access & roles ("{n} seats active.") counts every login that holds the auditor role on the whole platform, including auditors whose access was confirmed or revoked, so it overstates active seats. |
| [NEW-prtcas-operator-52](prtcas-operator/README.md#audit-access-and-exports) |  | The evidence pack row "Open incidents at period end" counts incidents created by the period's last day that are still open now. |
| [NEW-prtcas-operator-53](prtcas-operator/README.md#audit-access-and-exports) |  | Audit export notifications (awaiting second approval, approved, declined) go only to operators whose login has a tenant, so a tenant-less platform admin is never told. |
| [NEW-prtcas-operator-54](prtcas-operator/README.md#audit-access-and-exports) |  | The "Audit export approved" notification always links to Audit Reports, even when the approved export is an audit log, which can be run only on Audit log. |
| [NEW-prtcas-operator-55](prtcas-operator/README.md#audit-access-and-exports) |  | An audit log export of a period with no entries is still counted against the approval and written to the tenant's audit log as an export, although the page then says "No audit entries in that period." and downloads nothing. |
| [NEW-prtcas-operator-61](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | PRTCAS Approvals shows "Resubmitted" for an application at changes_requested from the moment PRTCAS asks for changes, before the applicant has changed anything, and the sidebar badge counts it as waiting on PRTCAS. |
| [NEW-prtcas-operator-62](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | PRTCAS Approvals labels every business-entity application, including plan-management and support-coordination firms, as "Subcontractor onboarding — {name}". |
| [NEW-prtcas-operator-63](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | NDIS Providers → Unregistered providers never shows the "PRTCAS subcontractor" tag: it checks for the status `approved`, but approval writes `active`, so the tag reads "active". |
| [NEW-prtcas-operator-64](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | **Link login** on NDIS Providers shows the raw code `no_user_with_that_email` instead of the intended "No user with that email". |
| [NEW-prtcas-operator-65](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | A possible BR-1 hole, for the owner to judge. |
| [NEW-prtcas-operator-66](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | In the subcontractor review dialog, **Approve** doesn't require the documents to be marked verified (no check in the page or on the server), and the tick and cross marks on each document ignore a refused write, so it fails silently. |
| [NEW-prtcas-operator-67](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | **Approve** on a worker onboarding row in PRTCAS Approvals approves and activates the worker at once, skipping the readiness check and "Approve anyway" confirmation that the Onboarding Approvals drawer shows. |
| [NEW-prtcas-operator-68](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | Raw server text shows verbatim on these screens and isn't covered by GAP-089: "not authorised" and "no registered declaration to verify" (verify registration), "a note is required when requesting changes or rejecting" (subcontractor … |
| [NEW-prtcas-operator-69](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | The "Provider registration awaiting verification" notification links to `/admin`, which opens the Users & Roles tab, not the Registration tab or NDIS Providers. |
| [NEW-prtcas-operator-610](prtcas-operator/README.md#registrations-subcontractors-and-approvals) |  | NDIS Providers → **Registered providers** almost never offers verify or **Decline** for a declaration waiting for verification. |
| [NEW-prtcas-operator-71](prtcas-operator/README.md#platform-health-and-email-domains) |  | The Integrations Status banner tells every organisation "We'll notify you as each goes fully live", but saving a row sends no notification: prtcas_set_integration_status only updates the row and writes an audit log entry, and nothing on … |
| [NEW-prtcas-operator-72](prtcas-operator/README.md#platform-health-and-email-domains) |  | The Monitoring module's description promises "System health, agent metrics, event bus status, and performance monitoring", but the page shows no agent metrics or performance figures. |
| [NEW-prtcas-operator-73](prtcas-operator/README.md#platform-health-and-email-domains) |  | emailDomainError gives the wrong sentence in two cases on the platform-admin page: every `note_required` becomes "Record what was reviewed before resuming.", including the release refusal ("record how the new owner was confirmed"), and … |
| [NEW-prtcas-operator-74](prtcas-operator/README.md#platform-health-and-email-domains) |  | **Remove** on another organisation's domain is refused with "No organisation" (403) when the platform admin's own login has no tenant, and with a 503 "Amazon SES is not configured…" while the SES keys are unset, so Remove may not work in … |
| [NEW-prtcas-operator-81](prtcas-operator/README.md#regulatory-notices-ai-register-and-roi) |  | The AI training register on AI & automations is a record kept by hand, and nothing reads it. |
| [NEW-prtcas-operator-82](prtcas-operator/README.md#regulatory-notices-ai-register-and-roi) |  | Two ROI & telemetry figures count more than their labels say. |
| [NEW-prtcas-operator-83](prtcas-operator/README.md#regulatory-notices-ai-register-and-roi) |  | The Regulatory Notices list orders by status alphabetically (acknowledged, then in progress, then open) and takes at most 100 rows, so once there are more than 100 notices the Open and In progress ones are the ones cut off, while the … |
| [NEW-prtcas-operator-84](prtcas-operator/README.md#regulatory-notices-ai-register-and-roi) |  | On AI & automations, **Cancel** only closes the dialog. |
| [NEW-prtcas-operator-85](prtcas-operator/README.md#regulatory-notices-ai-register-and-roi) |  | The register's confidence figure counts auto-approved output as approved, so output nobody reviewed raises an automation's measured confidence. |
| [NEW-prtcas-operator-91](prtcas-operator/README.md#public-knowledge-hub) |  | The enrich dialog shows every server refusal or failure as the generic "Edge Function returned a non-2xx status code": not the PRTCAS workspace, no admin role, the AI service busy, out of credits or failed, an unusable AI answer, and a … |
| [NEW-prtcas-operator-92](prtcas-operator/README.md#public-knowledge-hub) |  | A draft's text can't be read before it is published. |
| [NEW-prtcas-operator-93](prtcas-operator/README.md#public-knowledge-hub) |  | **Publish** on the table doesn't ping IndexNow, although the page's code comment and the design say publishing does. |
| [NEW-prtcas-operator-94](prtcas-operator/README.md#public-knowledge-hub) |  | The enrichment service's admin check reads the caller's company_admin or platform_admin role with `.maybeSingle()` and ignores its error, so a login holding both roles gets `admin_role_required` (shown as the generic non-2xx message). |
| [NEW-prtcas-operator-95](prtcas-operator/README.md#public-knowledge-hub) |  | Publishing, unpublishing or editing a public hub article is a direct update of `knowledge_articles` from the browser. |
| [NEW-prtcas-operator-96](prtcas-operator/README.md#public-knowledge-hub) |  | There is no editor for a hub article, and updating one is unpredictable. |

## shared

28 gaps · from [shared/README.md](shared/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-shared-11](shared/README.md#getting-around) |  | The search box hides **App Store** from company admins outside PRTCAS, although `/app-store` admits them and the sidebar footer menu offers it. |
| [NEW-shared-12](shared/README.md#getting-around) |  | For employee-only logins the search box leaves out Team Chat and Knowledge Base, although their sidebar shows both and both routes admit employees. |
| [NEW-shared-13](shared/README.md#getting-around) |  | The Control Wizard's **Delete Organisation** shortcut only opens Settings, not its danger tab. |
| [NEW-shared-14](shared/README.md#getting-around) |  | GAP-016 is incomplete for company admins. |
| [NEW-shared-15](shared/README.md#getting-around) |  | Managers have no way in to **Restricted payments** or **Reportable incidents** other than typing the address: no sidebar link, no search result, no notification and no in-app link. |
| [NEW-shared-16](shared/README.md#getting-around) |  | Record search runs for every role, but every record result routes to a page that admits only managers, company admins and platform admins. |
| [NEW-shared-21](shared/README.md#sign-in-and-two-factor-authentication) |  | The sign-in code page (`/mfa`) checks your code against only one authenticator, the first confirmed one the sign-in service lists. |
| [NEW-shared-22](shared/README.md#sign-in-and-two-factor-authentication) |  | The password rules on screen are weaker than the sign-in service's own rules. |
| [NEW-shared-23](shared/README.md#sign-in-and-two-factor-authentication) | Security | The browser's login rate limit never blocks anyone. |
| [NEW-shared-24](shared/README.md#sign-in-and-two-factor-authentication) |  | An administrator locked out at `/mfa` (every authenticator lost) has no way inside the app to reach ProtectorCare support: `/mfa` has no help panel, and the public contact page is the participant enquiry form. |
| [NEW-shared-31](shared/README.md#profile-notifications-and-appearance) |  | The Notifications tab switches (in-app and email, for Invoice Overdue, Task Assigned, Approval Request, Deal Won, Leave Request, Low Stock Alert and New Message) are saved, but nothing that sends notifications or emails reads them, so … *(The hand-written guide `notification-preferences` was corrected in the integration package; the code gap is still open.)* |
| [NEW-shared-32](shared/README.md#profile-notifications-and-appearance) |  | The Language box in Appearance → Language & Region translates nothing, because no screen calls the translation function. |
| [NEW-shared-41](shared/README.md#messages-and-notifications) |  | The Communications log records no received emails and no delivery outcomes. |
| [NEW-shared-42](shared/README.md#messages-and-notifications) |  | Secure messages sent from the back office (Messages panel) or from the worker phone app create no notification, and the Messages button has no unread badge. |
| [NEW-shared-43](shared/README.md#messages-and-notifications) |  | A participant or family message notification links to `/m/c` (the coordinator home on the phone), not to the conversation. |
| [NEW-shared-44](shared/README.md#messages-and-notifications) | Security | The row-level security on secure messages and message threads covers the whole organisation, not the conversation's participants. |
| [NEW-shared-45](shared/README.md#messages-and-notifications) |  | Long secure-message conversations are cut off. |
| [NEW-shared-46](shared/README.md#messages-and-notifications) |  | The Worker Portal has no bell, so employee-only logins see their notifications (for example "Please read" requests and Team Chat direct messages) only after opening a back-office page. |
| [NEW-shared-51](shared/README.md#knowledge-base) |  | Changing the title or text of a published article that does not ask for confirmation still shows "Saved as version {n} — readers will be asked to confirm again.", but nobody is asked or notified. |
| [NEW-shared-52](shared/README.md#knowledge-base) |  | An empty article can't be published, but a published article can be saved with no text. |
| [NEW-shared-53](shared/README.md#knowledge-base) |  | External auditors with a live assignment see Knowledge Base in the sidebar and pass the route gate, because read-only mode skips role and module gates, but the server refuses them, so the link is a dead end showing "The Knowledge Base is … |
| [NEW-shared-54](shared/README.md#knowledge-base) |  | Publishing an article again (after Unpublish or Archive) sends "Please read: {title}" to everyone in its audience, including people who already confirmed that version. |
| [NEW-shared-61](shared/README.md#help-assistant) |  | Written answers built from captured screenshots are inert. |
| [NEW-shared-62](shared/README.md#help-assistant) |  | When an organisation's own desk (its Helpdesk, or its admins and managers) replies to a help-assistant question, the notification "Reply to your request {ref}" links to `/worker?tab=tickets`, not to the help-assistant conversation … |
| [NEW-shared-71](shared/README.md#team-invitations) | Security, Decide | Accepting a team invitation, which grants roles and team membership, works on a password-only session. |
| [NEW-shared-72](shared/README.md#team-invitations) |  | The banner's **Accept** reloads the public home page (`/`) instead of the app, leaving the new team member outside their workspace. |
| [NEW-shared-73](shared/README.md#team-invitations) |  | Declining an invitation that is no longer pending (for example, already accepted in another tab) silently does nothing, but the screen still says "Invitation declined." Decline never removes access already accepted. |
| [NEW-shared-74](shared/README.md#team-invitations) |  | An expired invitation stays pending. |

## staff-admin/compliance

24 gaps · from [staff-admin/compliance/README.md](staff-admin/compliance/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-staff-admin-compliance-11](staff-admin/compliance/README.md#incidents-and-reportable-incidents) |  | `/regulatory-notifications/:id` ignores the id. |
| [NEW-staff-admin-compliance-12](staff-admin/compliance/README.md#incidents-and-reportable-incidents) |  | For a 24-hour NDIS type the builder says "24 hours + 5-day report" and "Notify within 24 hours; full report within 5 business days.", but only the 24-hour notice gets a deadline. |
| [NEW-staff-admin-compliance-13](staff-admin/compliance/README.md#incidents-and-reportable-incidents) |  | A regulator notice can't be withdrawn in the app. |
| [NEW-staff-admin-compliance-14](staff-admin/compliance/README.md#incidents-and-reportable-incidents) |  | The "Reportable incident needs triage — NOT yet routed" notification links to `/regulatory-notifications`, but an untriaged incident has no notice row, so it isn't listed there. |
| [NEW-staff-admin-compliance-15](staff-admin/compliance/README.md#incidents-and-reportable-incidents) |  | For an incident reported on the Incidents tab, the due date follows the incident type (its category priority), but the notice's P1/P2 badge, its notify-within text, the manager alert's "within …" wording and the reminder lead time follow … |
| [NEW-staff-admin-compliance-16](staff-admin/compliance/README.md#incidents-and-reportable-incidents) |  | The builder summary's **Immediate actions** row shows the first 60 characters of the description. |
| [NEW-staff-admin-compliance-17](staff-admin/compliance/README.md#incidents-and-reportable-incidents) | Verify | The "Regulatory report due soon" and "Regulatory report OVERDUE" notifications format the due time with `to_char` on a timestamptz without the organisation's time zone, so they probably show database time (UTC), not local time. |
| [NEW-staff-admin-compliance-18](staff-admin/compliance/README.md#incidents-and-reportable-incidents) |  | Under **Recorded reportable incidents**, an overdue notice shows **Overdue** only until the hourly job runs. |
| [NEW-staff-admin-compliance-19](staff-admin/compliance/README.md#incidents-and-reportable-incidents) |  | **Regulatory Notifications** has no navigation entry for anyone: no sidebar link, and no Ctrl/Cmd+K entry because it isn't a module. |
| [NEW-staff-admin-compliance-21](staff-admin/compliance/README.md#external-auditors-and-audit-reports) |  | The auditor's own screens say Protector & Care confirms the result, issues new logins and assigns auditors. |
| [NEW-staff-admin-compliance-22](staff-admin/compliance/README.md#external-auditors-and-audit-reports) |  | Admins are never notified when an auditor submits their overall pass or fail. |
| [NEW-staff-admin-compliance-23](staff-admin/compliance/README.md#external-auditors-and-audit-reports) |  | **Revoke** ends an auditor's access in one click, with no "are you sure" step and no undo. |
| [NEW-staff-admin-compliance-24](staff-admin/compliance/README.md#external-auditors-and-audit-reports) |  | A lost auditor password can't be shown again or reset from the admin UI. |
| [NEW-staff-admin-compliance-25](staff-admin/compliance/README.md#external-auditors-and-audit-reports) |  | The tooltip on the greyed-out **Create auditor login** button points to "Apps & modules", but modules are switched on in the App Store; Apps & modules only shows the plan and links to the App Store. |
| [NEW-staff-admin-compliance-30](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | Two minor display issues. |
| [NEW-staff-admin-compliance-31](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | In the Ops Inbox, **Nudge the booker**, **Offer a fill shift for the freed window**, **Open a security incident** (on the statutory audit-chain card), **Write the group off** and **Write off** only close the card. |
| [NEW-staff-admin-compliance-32](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | A failed load is shown as an all-clear. |
| [NEW-staff-admin-compliance-33](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | The restrictive-practice **Form**, **Blank use record** and per-record use-record buttons open an empty tab. |
| [NEW-staff-admin-compliance-34](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | Dashboard incident and compliance figures mislead. |
| [NEW-staff-admin-compliance-35](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | "Today" is the UTC date. |
| [NEW-staff-admin-compliance-36](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | On the Manager Command Dashboard the worker and client filters don't narrow the list (they filter an embedded resource without `!inner`, so rows stay with the Worker or Client shown as "—"); every list and count is capped at 50 … |
| [NEW-staff-admin-compliance-37](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | Reporting an incident on the Incidents tab never runs the incident escalation chain, so no escalation is opened (incidents never reach **Recent Escalations** or the Manager Command Dashboard), and the manager notification and next-day … |
| [NEW-staff-admin-compliance-38](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | Some success messages don't check the database write. |
| [NEW-staff-admin-compliance-39](staff-admin/compliance/README.md#dashboards-ops-inbox-and-clinical-registers) |  | An SLA breach notifies only the person who submitted the notes, with a link to `/client-management`; it never creates an escalation or tells managers (the page states this plainly). |

## staff-admin/finance

50 gaps · from [staff-admin/finance/README.md](staff-admin/finance/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-staff-admin-finance-11](staff-admin/finance/README.md#invoicing-and-payments) |  | The Finance **Invoices** tab loads only the 50 most recently created invoices, and the **Payments** tab only the 50 most recent payments. |
| [NEW-staff-admin-finance-12](staff-admin/finance/README.md#invoicing-and-payments) |  | The header **Record Payment** form accepts any amount of $0.01 or more with no balance check, so an invoice can be overpaid. |
| [NEW-staff-admin-finance-13](staff-admin/finance/README.md#invoicing-and-payments) |  | **For approval** on an invoice starts an approval request, but approving it never changes the invoice, which stays a draft. |
| [NEW-staff-admin-finance-14](staff-admin/finance/README.md#invoicing-and-payments) |  | **Send** reports "Invoice sent via email & sms" even when the email or SMS function fails, because `supabase.functions.invoke` returns `{ error }` instead of throwing and the code doesn't check it. |
| [NEW-staff-admin-finance-15](staff-admin/finance/README.md#invoicing-and-payments) |  | A weekly invoice's payer contact is the plan manager or, failing that, the support coordinator named on the care plan. |
| [NEW-staff-admin-finance-16](staff-admin/finance/README.md#invoicing-and-payments) |  | Invoice adjustments (credit note, debit note, discount, write-off) are stand-alone records. |
| [NEW-staff-admin-finance-17](staff-admin/finance/README.md#invoicing-and-payments) |  | **Accounting sync** shows **Two-way sync active** when a provider is connected, but nothing syncs on a schedule: it runs only when someone clicks **Push + pull now**. |
| [NEW-staff-admin-finance-18](staff-admin/finance/README.md#invoicing-and-payments) |  | Shift profitability counts every shift dated in the range, whatever its status (scheduled and cancelled included, up to 2,000), while Costing & invoicing counts only completed or approved shifts. |
| [NEW-staff-admin-finance-19](staff-admin/finance/README.md#invoicing-and-payments) |  | Company admins and platform admins have no link to Costing & invoicing (`/ops/costing`) or Shift profitability (`/finance/profitability`). |
| [NEW-staff-admin-finance-110](staff-admin/finance/README.md#invoicing-and-payments) |  | UI wording drift: the **Collecting shifts** badge tooltip on the **Invoices** tab and the **Correct lines** dialog say "Shift invoices", but the tab is labelled **From Shifts**. |
| [NEW-staff-admin-finance-21](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | The bulk claim CSV takes RegistrationNumber and ABN from `compliance_business_profiles` filtered by `tenant_id`, but that table has no `tenant_id` column in the repository, its select policy is limited to the user's own email, and the … |
| [NEW-staff-admin-finance-22](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | The bulk claim price check (loadCurrentPriceGuide) filters `.lte("effective_from", today)`, which leaves out rows with no `effective_from`. |
| [NEW-staff-admin-finance-23](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | **Sync from NDIA** never syncs. *(The hand-written guide `add-prices` was corrected in the integration package; the code gap is still open.)* |
| [NEW-staff-admin-finance-24](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | Exporting a bulk claim sets only `claim_reference` and `payment_status = 'pending'`. |
| [NEW-staff-admin-finance-25](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | The service booking columns **Used** and **Utilisation** (`ndis_service_bookings.used_amount` / `used_hours`) are never written by anything, so they always show 0. |
| [NEW-staff-admin-finance-26](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | The **HCP Price Upload** tab is shown to managers (the route admits manager), but extract-hcp-prices and approve/reject_pending_hcp_prices accept only company_admin or platform_admin. |
| [NEW-staff-admin-finance-27](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | Price guide import failures show only "Edge Function returned a non-2xx status code". |
| [NEW-staff-admin-finance-28](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | The HCP approval queue doesn't control pricing. |
| [NEW-staff-admin-finance-29](staff-admin/finance/README.md#ndis-pricing-and-claims) | Security | fetch-ndis-price-guide doesn't check the caller's role and upserts with the service role, so any signed-in member of an organisation (an employee or viewer, for example) can call it directly and overwrite the price guide, bypassing the … |
| [NEW-staff-admin-finance-210](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | The **Claim gates** dialog on the **Claims** tab opens for managers, but the `cgc_write` policy lets only company_admin and platform_admin save, so a manager's **Save** shows a raw row-level security error. |
| [NEW-staff-admin-finance-211](staff-admin/finance/README.md#ndis-pricing-and-claims) |  | **Import Outcome** splits each line with `line.split(",")`, so a quoted reject reason containing a comma shifts the columns, and a results row with no status and no reject code counts as paid. |
| [NEW-staff-admin-finance-31](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | Support at Home claims can't start. |
| [NEW-staff-admin-finance-32](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | Support at Home quarter dates are a day early in Australian browsers. |
| [NEW-staff-admin-finance-33](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | Support at Home carryover is not idempotent. |
| [NEW-staff-admin-finance-34](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | The Support at Home price guide and contribution rates show add, edit and retire to managers and platform admins, but row-level security lets only company_admin write. |
| [NEW-staff-admin-finance-35](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | A Support at Home claim's participant contribution ignores the participant's means-test class: it takes the first active contribution rate for the service category and applies it to every participant. |
| [NEW-staff-admin-finance-36](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | Service-type matching makes official Support at Home service codes unusable. |
| [NEW-staff-admin-finance-37](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | **SaH Claims** has no edit or cancel action. |
| [NEW-staff-admin-finance-38](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | Provisioning a quarter that is already provisioned returns `already_provisioned`, but the page still shows "Quarter provisioned (from …)", and a different classification is silently ignored. |
| [NEW-staff-admin-finance-39](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | QFR revenue counts aged-care claims in every status except cancelled, so drafts and claims never submitted count as revenue. |
| [NEW-staff-admin-finance-310](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | QFR (GPMS) and DEX lodgement are not wired. |
| [NEW-staff-admin-finance-311](staff-admin/finance/README.md#support-at-home-claims-and-budgets) |  | The Support at Home outcome import splits each line at every comma, so a quoted value containing a comma shifts the columns. |
| [NEW-staff-admin-finance-41](staff-admin/finance/README.md#ndis-funding-periods) |  | The **Needs attention** card on `/funding-periods` never lists a period. |
| [NEW-staff-admin-finance-42](staff-admin/finance/README.md#ndis-funding-periods) |  | A plan's funding periods can't be edited, removed or generated again in the app. generate_funding_periods returns `periods_already_exist` once a plan has any periods, and no screen writes `funding_periods` otherwise, so released amounts … |
| [NEW-staff-admin-finance-43](staff-admin/finance/README.md#ndis-funding-periods) |  | **Defined periods** loads at most 200 `funding_periods` rows, latest start first, and the list of plans without periods is worked out from those same 200 rows. |
| [NEW-staff-admin-finance-44](staff-admin/finance/README.md#ndis-funding-periods) |  | **Detect cadence** (and the card copy about monthly cadence where the plan carries SIL, SDA or plan-management money) only matches funding bucket names and codes containing sil, sda, supported independent, specialist disability … |
| [NEW-staff-admin-finance-51](staff-admin/finance/README.md#subcontractor-shifts-and-payments) |  | Restricting a payee doesn't stop subcontractor remittances to that business being requested or marked paid in **Billing Ops**: only plan-manager payment batch lines are blocked. |
| [NEW-staff-admin-finance-52](staff-admin/finance/README.md#subcontractor-shifts-and-payments) |  | Coordination **Approve & bill** is several writes from the browser, not one atomic step. |
| [NEW-staff-admin-finance-53](staff-admin/finance/README.md#subcontractor-shifts-and-payments) |  | The coordination invoice carries no participant or recipient: `invoices` has no client column, and approveCoordinationBilling sets neither `contact_id` nor `reference`; only `source_type`/`source_id` point back to the entry. |
| [NEW-staff-admin-finance-54](staff-admin/finance/README.md#subcontractor-shifts-and-payments) |  | Unpriced coordination entries (**No rate**) are stuck. |
| [NEW-staff-admin-finance-55](staff-admin/finance/README.md#subcontractor-shifts-and-payments) |  | **Billing Ops** remittance rows show the subcontractor only as **Provider** and the first 8 characters of its provider id, never its name. |
| [NEW-staff-admin-finance-56](staff-admin/finance/README.md#subcontractor-shifts-and-payments) |  | The funder-payment gate (`require_funder_payment_before_remittance`) is off by default, no screen turns it on, and nothing in `src` calls `record_funder_payment`, so remittances can be marked paid before the funder has paid. |
| [NEW-staff-admin-finance-57](staff-admin/finance/README.md#subcontractor-shifts-and-payments) | Security | **Release holds** makes held money payable with no MFA and no second approver, and a platform admin's release isn't limited to its own organisation, unlike the paying functions, which are own-organisation only. |
| [NEW-staff-admin-finance-61](staff-admin/finance/README.md#reporting) |  | The **Report Builder** reads at most 100 rows, in no set order, and works out **Group By** totals from those rows only. |
| [NEW-staff-admin-finance-62](staff-admin/finance/README.md#reporting) |  | **Aggregate** **Count** groups nothing unless a **Column** was picked earlier under **Sum** or **Average**: the column picker is hidden for Count, but the grouping needs a column. |
| [NEW-staff-admin-finance-63](staff-admin/finance/README.md#reporting) | Security | A report saved with no columns picked emails every column of the table on its schedule, because the function selects `*` with the service role instead of the builder's listed columns. |
| [NEW-staff-admin-finance-64](staff-admin/finance/README.md#reporting) |  | The **Helpdesk Tickets** data source lists a `ticket_number` column (**Ticket #**) that `public.tickets` doesn't have: no migration creates it and it isn't in the generated types. |
| [NEW-staff-admin-finance-65](staff-admin/finance/README.md#reporting) |  | **PDF** export in the Report Builder never produces a printable report. printPdf opens the window with `noopener,noreferrer`, and then `window.open` returns null, so the function returns before it writes the report. |
| [NEW-staff-admin-finance-66](staff-admin/finance/README.md#reporting) |  | Scheduled report delivery can't be seen in the app: last run, next run and email outcome are never shown (`last_run_at` and `next_run_at` aren't read by the UI). |
| [NEW-staff-admin-finance-67](staff-admin/finance/README.md#reporting) |  | Chart **Export** on the Reporting page shows "Exported" even when the chart is empty and no file downloads. |

## staff-admin/operations

54 gaps · from [staff-admin/operations/README.md](staff-admin/operations/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-staff-admin-operations-11](staff-admin/operations/README.md#getting-around-client-management) |  | Choosing a second participant in the Coordinating bar while the first is still chosen usually loses the second participant's time on the record. |
| [NEW-staff-admin-operations-12](staff-admin/operations/README.md#getting-around-client-management) |  | Coordination time is lost when the browser tab is closed or reloaded, and a running call is never billed if the user leaves Client Management without clicking End call. |
| [NEW-staff-admin-operations-13](staff-admin/operations/README.md#getting-around-client-management) |  | Approve & bill on Billing Ops says the time is billed even when the participant's Coordination budget debit or the NDIS claim draft fails. |
| [NEW-staff-admin-operations-14](staff-admin/operations/README.md#getting-around-client-management) |  | Start call shows a running End call timer even when the `coordinator_sessions` insert failed. |
| [NEW-staff-admin-operations-15](staff-admin/operations/README.md#getting-around-client-management) |  | Clicking a tab in the Client Management page menu doesn't update `?tab=` in the address, so copying the address or refreshing returns to the tab the link named, not the one on screen. |
| [NEW-staff-admin-operations-21](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) |  | Assigning a worker who was removed from a client fails with a raw database error. |
| [NEW-staff-admin-operations-22](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) |  | The Clients tab loads only the 50 most recently created clients, and search filters those 50 in the browser. |
| [NEW-staff-admin-operations-23](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) |  | The New Client form can keep a stale segment. |
| [NEW-staff-admin-operations-24](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) |  | The delete confirmation says the client "is removed from every roster, claim picker and portal" and that "restoring them needs an administrator". |
| [NEW-staff-admin-operations-25](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) |  | Marking a client Inactive doesn't affect their client portal login, yet the Portals page lists them as Suspended and offers no Suspend or Remove button, because those are offered only for status Active. |
| [NEW-staff-admin-operations-26](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) | Security | Only the browser stops managers deleting clients. |
| [NEW-staff-admin-operations-27](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) |  | The portal invite toast always says "the client will get an email to set a password". |
| [NEW-staff-admin-operations-28](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) |  | The Checklists tab has gaps. |
| [NEW-staff-admin-operations-29](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) |  | The Consent tab says "To correct a mistake, record a new consent that supersedes it", but the form always sends `_supersedes: null`, so no record can be linked as superseding another. |
| [NEW-staff-admin-operations-20](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) | Security | Recording and withdrawing a consent ignore the role list the table's insert policy sets. |
| [NEW-staff-admin-operations-201](staff-admin/operations/README.md#clients-contacts-consent-and-checklists) |  | Four screens keep different client lists under the same React Query key, `["clients", tenantId]`, and the app treats a cached list as fresh for 30 seconds. |
| [NEW-staff-admin-operations-31](staff-admin/operations/README.md#care-plans-and-intake) |  | Company admins and platform admins have no in-app link to the Provider Operations pages: `/ops/pipeline`, `/ops/care-plan`, `/ops/agreements`, `/ops/reviews`, `/ops/roster`, `/ops/compliance`, `/ops/costing` and `/ops/capacity`. |
| [NEW-staff-admin-operations-32](staff-admin/operations/README.md#care-plans-and-intake) |  | The upload dialog says "One weekly recurring shift is generated per line", but it inserts a single shift per support line, dated the plan's start date at 09:00. |
| [NEW-staff-admin-operations-33](staff-admin/operations/README.md#care-plans-and-intake) |  | Reading a document creates a new client record straight away when no client matches, before the plan is saved. |
| [NEW-staff-admin-operations-34](staff-admin/operations/README.md#care-plans-and-intake) |  | A discarded plan stays on the Care Plans tab with its status (usually active), no badge saying it was discarded and no billing badge. |
| [NEW-staff-admin-operations-35](staff-admin/operations/README.md#care-plans-and-intake) |  | Plans created with New Care Plan never get a service agreement. |
| [NEW-staff-admin-operations-36](staff-admin/operations/README.md#care-plans-and-intake) |  | The Funding view on a care plan (Funds Management) is a stand-alone manual tracker. |
| [NEW-staff-admin-operations-37](staff-admin/operations/README.md#care-plans-and-intake) |  | A Private care plan created with a budget gets the aged-care funding bucket split (Care Services 60%, Package Management 15%, Care Coordination 15%, Consumables 10%). |
| [NEW-staff-admin-operations-38](staff-admin/operations/README.md#care-plans-and-intake) |  | The Managed by fact on Care plan intake shows the client record's `plan_management_type`, while billing readiness uses the plan's `management_type`. |
| [NEW-staff-admin-operations-39](staff-admin/operations/README.md#care-plans-and-intake) |  | Discard on Care plan intake reports success on a plan someone else has already approved or discarded. |
| [NEW-staff-admin-operations-41](staff-admin/operations/README.md#the-schedule) |  | A roster template's Recurrence (Weekly or Fortnightly) is saved and shown but never used. |
| [NEW-staff-admin-operations-42](staff-admin/operations/README.md#the-schedule) |  | Add Template Shift labels the client "Optional", but `client_shifts.client_id` is NOT NULL and Generate saves the week in one insert, so one template shift without a client makes the whole week fail. |
| [NEW-staff-admin-operations-43](staff-admin/operations/README.md#the-schedule) |  | The Approve extra hours toast says billing stays at the rostered hours, but billing reads the attendance `worked_hours`, which the approval sets to the recorded hours. |
| [NEW-staff-admin-operations-44](staff-admin/operations/README.md#the-schedule) |  | The template-generation toast tells users "Bulk edit → tick them → Set billing item", but the button reads "Set support item" (NDIS) or "Set service type" (aged care). |
| [NEW-staff-admin-operations-45](staff-admin/operations/README.md#the-schedule) |  | Shift-offer refusals reach the toast as raw lowercase server text, for example "this shift is not open for offers" and "only tenant staff may broadcast shift offers". |
| [NEW-staff-admin-operations-51](staff-admin/operations/README.md#completing-shifts) |  | A completed shift with no price can't be priced anywhere in the app, so it is never billed: `bill_completed_shift` keeps refusing it with `no_unit_price` on every hourly retry. |
| [NEW-staff-admin-operations-52](staff-admin/operations/README.md#completing-shifts) | Plausible | When a check-in has no shift link (Attendance tab check-ins, or manual entries outside the 2-hour window), the wizard looks it up by date with day bounds written without a time zone. |
| [NEW-staff-admin-operations-53](staff-admin/operations/README.md#completing-shifts) |  | The notification managers get when a worker adds a manual timesheet entry links to `/timesheet-approvals`, which isn't a route; the page is `/admin/timesheet-approvals`. |
| [NEW-staff-admin-operations-54](staff-admin/operations/README.md#completing-shifts) | Plausible | Online completion queues the compliance record, checklist answers, notes and service entries before the shift's status update. |
| [NEW-staff-admin-operations-55](staff-admin/operations/README.md#completing-shifts) |  | After completion the wizard sets `is_locked`, so Bulk edit then gives the misleading reason "Locked by a finalised pay run — it can't be moved." Evidence: `src/components/compliance/ShiftCompletionWizard.tsx` … |
| [NEW-staff-admin-operations-56](staff-admin/operations/README.md#completing-shifts) |  | When the client has family portal users, the wizard's "Shift Completed" notification goes to the person who completed the shift (`user.id`), not to the family. |
| [NEW-staff-admin-operations-57](staff-admin/operations/README.md#completing-shifts) |  | The SLA check measures the delay from the shift's `completed_at` as it was read before completion (empty, so "now"), so the delay is about zero and the wizard never records an SLA breach. |
| [NEW-staff-admin-operations-58](staff-admin/operations/README.md#completing-shifts) | Plausible | If the billing call errors, `escalateFailure` sets `compliance_status = 'error'`. |
| [NEW-staff-admin-operations-61](staff-admin/operations/README.md#client-and-organisation-documents) |  | On Client Management → Documents, choosing All Clients in the client filter doesn't show every client's documents. |
| [NEW-staff-admin-operations-62](staff-admin/operations/README.md#client-and-organisation-documents) |  | Request Document on the client Documents tab only inserts a placeholder row (file name "Pending Upload", status `requested`, no file). |
| [NEW-staff-admin-operations-63](staff-admin/operations/README.md#client-and-organisation-documents) |  | The organisation Documents page (`/documents`) lists a folder's files by name, type and date only. |
| [NEW-staff-admin-operations-64](staff-admin/operations/README.md#client-and-organisation-documents) |  | The client Documents tab can't delete a document or change its client or type. |
| [NEW-staff-admin-operations-71](staff-admin/operations/README.md#helpdesk-and-worker-support) |  | With the Helpdesk switched on, the Worker support page's note implies only older requests are listed ("Requests from before are still listed here."). |
| [NEW-staff-admin-operations-72](staff-admin/operations/README.md#helpdesk-and-worker-support) |  | Staff see error wording written for the person asking. |
| [NEW-staff-admin-operations-73](staff-admin/operations/README.md#helpdesk-and-worker-support) |  | The Worker support warning "This worker can no longer sign in to see replies — contact them directly." gives the wrong cause. |
| [NEW-staff-admin-operations-74](staff-admin/operations/README.md#helpdesk-and-worker-support) |  | An internal note on an Open Helpdesk request moves it to In progress and assigns it to the note's author. |
| [NEW-staff-admin-operations-81](staff-admin/operations/README.md#sil-homes-and-the-roster-of-care) |  | Several SIL Homes buttons show a success message without checking that the database saved the change: Create (house) shows "House created", Add (resident) "Resident added", Move out "Move-out recorded" and Add block "Block added". |
| [NEW-staff-admin-operations-82](staff-admin/operations/README.md#sil-homes-and-the-roster-of-care) |  | SIL Reconcile & claim can't produce claims. |
| [NEW-staff-admin-operations-83](staff-admin/operations/README.md#sil-homes-and-the-roster-of-care) |  | The move-out confirmation misleads twice. |
| [NEW-staff-admin-operations-84](staff-admin/operations/README.md#sil-homes-and-the-roster-of-care) |  | A Roster of Care block's Workers count and Ratio label are saved and shown, but reconciliation never reads them. |
| [NEW-staff-admin-operations-85](staff-admin/operations/README.md#sil-homes-and-the-roster-of-care) |  | Reconciliation reads only the active Roster of Care version and ignores superseded ones. |
| [NEW-staff-admin-operations-91](staff-admin/operations/README.md#maintenance-requests-and-equipment) |  | Saves on `/maintenance` fail silently. |
| [NEW-staff-admin-operations-92](staff-admin/operations/README.md#maintenance-requests-and-equipment) |  | The Maintenance forms aren't reset after a successful save, so New Request and Add Equipment reopen with the previous entry's text and choices. |
| [NEW-staff-admin-operations-93](staff-admin/operations/README.md#maintenance-requests-and-equipment) |  | The `maintenance_to_inventory` automation, described as "Update parts inventory when maintenance is completed", does nothing beyond a toast: completing a request calls `triggerWorkflow`, which is intentionally a no-op. |

## staff-admin/people

33 gaps · from [staff-admin/people/README.md](staff-admin/people/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-staff-admin-people-11](staff-admin/people/README.md#employees) | Security | Removing (soft-deleting) an employee on `/hr` doesn't end their phone-app access. |
| [NEW-staff-admin-people-12](staff-admin/people/README.md#employees) |  | The Employees list loads only the first 50 employees in name order, with no paging. |
| [NEW-staff-admin-people-13](staff-admin/people/README.md#employees) |  | When copying the set-up link fails, the message says to select the link from the console, but the link is never written there. |
| [NEW-staff-admin-people-14](staff-admin/people/README.md#employees) |  | The employee profile's Overview **Save changes** runs none of the checks the Add/Edit Employee box runs (name length, email, Australian phone number), and shows database errors raw. |
| [NEW-staff-admin-people-15](staff-admin/people/README.md#employees) |  | The phone-app invite button has specific messages for an invite already waiting, a login without the manager role and a missing email, but none can appear. |
| [NEW-staff-admin-people-21](staff-admin/people/README.md#qualifications-and-screening) |  | Renewing a qualification with the pencil icon drops its certificate unless the file is chosen again. |
| [NEW-staff-admin-people-22](staff-admin/people/README.md#qualifications-and-screening) |  | The Compliance register never shows a qualification as "Blocked from roster", even when an expired First Aid, Police Check or NDIS Worker Screening is what stops rostering. |
| [NEW-staff-admin-people-23](staff-admin/people/README.md#qualifications-and-screening) |  | Worker Docs marks a worker "Shift-blocked" when a required compliance document is missing, but the roster's screening gate doesn't block on a missing document, so the badge says more than the roster enforces. |
| [NEW-staff-admin-people-24](staff-admin/people/README.md#qualifications-and-screening) |  | The screening gate's reason always says the worker's NDIS screening clearance is barred, suspended, excluded or expired, even in an aged-care organisation where the record is a police certificate. |
| [NEW-staff-admin-people-25](staff-admin/people/README.md#qualifications-and-screening) |  | Compliance-document reminder emails match only documents whose expiry date is exactly 90, 60, 30 or 0 days away. |
| [NEW-staff-admin-people-26](staff-admin/people/README.md#qualifications-and-screening) |  | The daily qualification expiry reminder and the Compliance register's **Chase renewal** and **Remind** notify a worker only through a web login linked to their employee record. |
| [NEW-staff-admin-people-31](staff-admin/people/README.md#worker-onboarding-and-profile-changes) |  | The "Profile change request" notification sent to company admins and platform admins links to the Worker Portal (`/worker`), not to Profile Change Approvals, because every profile change notification gets the same hard-coded link. |
| [NEW-staff-admin-people-32](staff-admin/people/README.md#worker-onboarding-and-profile-changes) |  | Staff can record a paper TFN declaration only from the Onboarding Approvals review panel, which lists only workers whose onboarding is submitted, approved or sent back. |
| [NEW-staff-admin-people-33](staff-admin/people/README.md#worker-onboarding-and-profile-changes) |  | Payroll taxes a worker with no TFN declaration on file at resident rates with the tax-free threshold, while the worker's TFN form says that without a TFN the law requires tax at the top rate. |
| [NEW-staff-admin-people-41](staff-admin/people/README.md#timesheets-leave-and-attendance) |  | The "Timesheet correction" notification managers get when a worker adds a manual hours entry links to `/timesheet-approvals`, which is not a route, so it opens the not-found page. |
| [NEW-staff-admin-people-42](staff-admin/people/README.md#timesheets-leave-and-attendance) | Security | `review_timesheet` doesn't stop someone deciding their own weekly timesheet, so a manager or admin who also works shifts can approve their own week. |
| [NEW-staff-admin-people-43](staff-admin/people/README.md#timesheets-leave-and-attendance) |  | A TS-01 tolerance of 0 minutes can't be saved: 0, like an empty box, saves as 15. |
| [NEW-staff-admin-people-44](staff-admin/people/README.md#timesheets-leave-and-attendance) |  | **Post to Accounting** on the Expenses page only sets the claim's status to posted. |
| [NEW-staff-admin-people-45](staff-admin/people/README.md#timesheets-leave-and-attendance) | Security | `/time-off` and `/attendances` have no role gate, and the leave policy allows an approved status whenever the login has no employee record. |
| [NEW-staff-admin-people-46](staff-admin/people/README.md#timesheets-leave-and-attendance) |  | Family and domestic violence leave shows as the raw type `fdv` on the Employees → Leave Requests and Time Off lists for every manager, while the audit log masks it as confidential. |
| [NEW-staff-admin-people-47](staff-admin/people/README.md#timesheets-leave-and-attendance) | Verify | The weekly timesheet's hours total and the lock on approval use `week_start::timestamptz` (midnight UTC), not the organisation's time zone, so check-ins early on Monday morning (before 10:00 or 11:00 Australian eastern time) probably fall … |
| [NEW-staff-admin-people-48](staff-admin/people/README.md#timesheets-leave-and-attendance) |  | There is no field to record or correct a worker's start date. |
| [NEW-staff-admin-people-51](staff-admin/people/README.md#payroll) |  | On the SCHADS Rates tab, **Load Default Rates** loads the provisional placeholder scale, but its message says "SCHADS Award rates loaded (FY2025-26)". |
| [NEW-staff-admin-people-52](staff-admin/people/README.md#payroll) |  | The Payslips tab lists only manual payslips. |
| [NEW-staff-admin-people-53](staff-admin/people/README.md#payroll) |  | The Super and Bank Payments tabs never move money or close the loop. |
| [NEW-staff-admin-people-54](staff-admin/people/README.md#payroll) |  | `cutover_tenant_to_award` counts every employee marked active without a confirmed classification, including removed workers and PRTCAS subcontractor-space workers, but the Award Cutover tab's count leaves both out. |
| [NEW-staff-admin-people-55](staff-admin/people/README.md#payroll) |  | There is no pay frequency setting. |
| [NEW-staff-admin-people-61](staff-admin/people/README.md#portals-and-access-requests) |  | Portals can't suspend or remove phone-app access for a worker who has no web login linked to their employee record, which includes every worker who uses the phone app with a PIN only. |
| [NEW-staff-admin-people-62](staff-admin/people/README.md#portals-and-access-requests) |  | "Portal invite sent to {name}" also appears when the client's email already belongs to a login. |
| [NEW-staff-admin-people-63](staff-admin/people/README.md#portals-and-access-requests) |  | A manager's **Link & approve** on a worker access request for a login without the employee role is only half applied: the employee record is linked, the role grant is refused (company admins and platform admins only), and the request stays … |
| [NEW-staff-admin-people-64](staff-admin/people/README.md#portals-and-access-requests) |  | New client and family requests notify only the participant's assigned coordinators, with links to `/requests` or `/portals`, which a coordinator with the employee role can't open. |
| [NEW-staff-admin-people-65](staff-admin/people/README.md#portals-and-access-requests) |  | Pending counts disagree. |
| [NEW-staff-admin-people-66](staff-admin/people/README.md#portals-and-access-requests) |  | Suspend and Remove on the Worker portal tab act on the phone app only. |

## staff-admin/setup

45 gaps · from [staff-admin/setup/README.md](staff-admin/setup/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-staff-admin-setup-11](staff-admin/setup/README.md#sign-up-and-create-your-workspace) |  | The care-segment limit for a free workspace disagrees across the code. |
| [NEW-staff-admin-setup-12](staff-admin/setup/README.md#sign-up-and-create-your-workspace) |  | The paid plan chosen on the pricing page is lost, with no message, when the wizard is finished in another tab or browser, for example the tab the confirmation link opens. |
| [NEW-staff-admin-setup-13](staff-admin/setup/README.md#sign-up-and-create-your-workspace) |  | There is no way to resend the sign-up confirmation email. |
| [NEW-staff-admin-setup-14](staff-admin/setup/README.md#sign-up-and-create-your-workspace) |  | Some sign-up and wizard failures show raw or generic text. |
| [NEW-staff-admin-setup-21](staff-admin/setup/README.md#trial-plans-and-billing) |  | **Manage billing & cancel** (opening the billing portal) and **Sync workers now** show supabase-js's generic "Edge Function returned a non-2xx status code" on every failure (`admin_only`, `no_stripe_customer`, Stripe errors), because they … |
| [NEW-staff-admin-setup-22](staff-admin/setup/README.md#trial-plans-and-billing) |  | After an admin cancels in the Stripe portal and the period ends, the lock screen gives the wrong reason. |
| [NEW-staff-admin-setup-23](staff-admin/setup/README.md#trial-plans-and-billing) |  | Apps & modules says twice that every plan includes reporting ("Every plan also includes the platform: dashboard, settings, reporting, branding and Apps & modules." on each plan card, and "Every plan includes the Platform — dashboard … |
| [NEW-staff-admin-setup-31](staff-admin/setup/README.md#modules-and-care-segments) |  | The plan text in App Store doesn't match what each plan includes. |
| [NEW-staff-admin-setup-32](staff-admin/setup/README.md#modules-and-care-segments) |  | App Store enables **Install** and **Uninstall** for platform admins, but the `tenant_modules` row-level security accepts writes only from company admins. |
| [NEW-staff-admin-setup-41](staff-admin/setup/README.md#organisation-settings) |  | **Date Format** and the **Module Defaults** card (**Default Deal Stage**, **Default Project Status**, **Default Task Priority**) on Settings → Customize are saved, but nothing reads them, so changing them has no effect. |
| [NEW-staff-admin-setup-42](staff-admin/setup/README.md#organisation-settings) |  | A platform admin without the company admin role sees the Company tab and gets "Company details updated" on Save, but nothing is saved: row-level security lets only company admins update the organisation, and an update that changes no rows … *(The hand-written guide `update-company-details` was corrected in the integration package; the code gap is still open.)* |
| [NEW-staff-admin-setup-43](staff-admin/setup/README.md#organisation-settings) |  | The **Currency**, **Date Format** and **Module Defaults** lists on Settings → Customize read the saved value only once. |
| [NEW-staff-admin-setup-51](staff-admin/setup/README.md#users-and-roles) |  | The confirmation box for removing your own company admin or platform admin role warns "You will lose access to this Admin page immediately." That isn't so: roles are read again only when the account reloads (page load, sign-in, or a … |
| [NEW-staff-admin-setup-52](staff-admin/setup/README.md#users-and-roles) |  | The Ctrl/Cmd+K **Navigation** list shows every installed module, Admin included, to every role, with no role or switched-on check. |
| [NEW-staff-admin-setup-53](staff-admin/setup/README.md#users-and-roles) |  | The audit trail can't answer "who changed this". |
| [NEW-staff-admin-setup-54](staff-admin/setup/README.md#users-and-roles) |  | Audit log paging quirks. |
| [NEW-staff-admin-setup-61](staff-admin/setup/README.md#security-policy-and-single-sign-on) |  | Google Workspace single sign-on may not start, and it doesn't limit sign-in to the domain. |
| [NEW-staff-admin-setup-62](staff-admin/setup/README.md#security-policy-and-single-sign-on) |  | Two organisations can register the same single sign-on email domain, and the sign-in lookup then picks one of them arbitrarily. |
| [NEW-staff-admin-setup-63](staff-admin/setup/README.md#security-policy-and-single-sign-on) |  | The bin on a saved single sign-on configuration deletes it at once, with no confirmation, and a saved configuration can't be edited (the only change is the on/off switch). |
| [NEW-staff-admin-setup-71](staff-admin/setup/README.md#integrations-ai-connection-email-domain-and-api) |  | The AI connection's **Update connection** form never loads the current settings. |
| [NEW-staff-admin-setup-72](staff-admin/setup/README.md#integrations-ai-connection-email-domain-and-api) |  | The AI connection page (when there is no connection) and the Apps & modules add-on card promise a monthly fair-use allowance for AI-assisted onboarding, after which onboarding runs the manual flow. |
| [NEW-staff-admin-setup-73](staff-admin/setup/README.md#integrations-ai-connection-email-domain-and-api) |  | The message after revoking an API client says existing tokens "die within the hour", but revoking takes effect at once. |
| [NEW-staff-admin-setup-74](staff-admin/setup/README.md#integrations-ai-connection-email-domain-and-api) | Security | `redeliver_webhook` accepts any manager, company admin or platform admin of the organisation, not only the admins who can open API & Integrations, and it re-enables any disabled endpoint, including one an admin disabled on purpose (for … |
| [NEW-staff-admin-setup-75](staff-admin/setup/README.md#integrations-ai-connection-email-domain-and-api) |  | The webhook event name `incident.reported` is misleading. |
| [NEW-staff-admin-setup-81](staff-admin/setup/README.md#branding-and-installing-the-app) |  | Opening a deep link while signed out never returns you to it. |
| [NEW-staff-admin-setup-82](staff-admin/setup/README.md#branding-and-installing-the-app) |  | Changing the name on White-label doesn't reach invoices printed with Finance's **PDF** button. |
| [NEW-staff-admin-setup-83](staff-admin/setup/README.md#branding-and-installing-the-app) |  | A logo uploaded in Finance → Invoice Settings is saved as a file reference, not an `https` link. |
| [NEW-staff-admin-setup-84](staff-admin/setup/README.md#branding-and-installing-the-app) |  | The White-label upload box says "Drop provider logo", but dragging a file onto it doesn't upload it: the file input is hidden inside a label with no drop handler, so the drop falls to the browser's default. |
| [NEW-staff-admin-setup-85](staff-admin/setup/README.md#branding-and-installing-the-app) |  | The PRTCAS organisation shows "Verified with ProtectorCare" on White-label and on payslips, because those count the platform organisation as verified. |
| [NEW-staff-admin-setup-91](staff-admin/setup/README.md#data-export-import-and-deletion) |  | Data Exchange: the Export Assistant in the panel at the top of the page shows "Export of {dataset} as {format} initiated." but produces no file. |
| [NEW-staff-admin-setup-92](staff-admin/setup/README.md#data-export-import-and-deletion) |  | Data Migration: **Update existing records** says "Fields not in the CSV stay as they are.", but an update also applies the new-record defaults. |
| [NEW-staff-admin-setup-93](staff-admin/setup/README.md#data-export-import-and-deletion) |  | Data Migration → Invoices: rows that name a client pass the preview, but the importer writes a `client_id` the invoices table doesn't have, so each such row fails at save and the database's message goes into the error report. |
| [NEW-staff-admin-setup-94](staff-admin/setup/README.md#data-export-import-and-deletion) |  | The deletion banner's **Restore Account** shows "Organisation restored successfully. Reload to see changes." to a platform admin who isn't a company admin, but nothing changes: row-level security leaves the organisation row out, and an … |
| [NEW-staff-admin-setup-95](staff-admin/setup/README.md#data-export-import-and-deletion) | Verify | Data Migration → Invoices requires **due_date** as DD/MM/YYYY but saves the text unconverted into a date column. |
| [NEW-staff-admin-setup-96](staff-admin/setup/README.md#data-export-import-and-deletion) |  | The recycle bin's **Purge** shows "Record permanently deleted" without checking that a row was removed, so a delete the database refused would still report success. |
| [NEW-staff-admin-setup-101](staff-admin/setup/README.md#registration-and-subcontractors) |  | Saving a verified registration again with nothing changed (**Update** → **Save**) quietly makes it unverified, and direct claiming stops, unless the number matches the official register. |
| [NEW-staff-admin-setup-102](staff-admin/setup/README.md#registration-and-subcontractors) |  | The "{PROGRAM} registration verified" and "{PROGRAM} registration needs review" notifications link to `/settings`, which shows nothing about registration. |
| [NEW-staff-admin-setup-103](staff-admin/setup/README.md#registration-and-subcontractors) |  | A failed PRODA device activation always shows supabase-js's generic "Edge Function returned a non-2xx status code": the panel throws the client's message, and every failure from `proda-activate-device` is a non-2xx answer, so the PRODA … |
| [NEW-staff-admin-setup-104](staff-admin/setup/README.md#registration-and-subcontractors) |  | A subcontractor added from PRTCAS's own organisation (for example by a platform admin) records no referring organisation, and neither the "New subcontractor referral" nor the outcome notification is sent, yet the message still says "you'll … |
| [NEW-staff-admin-setup-111](staff-admin/setup/README.md#locations-and-group-reporting) |  | No screen assigns a client, a staff member or a shift to a site. |
| [NEW-staff-admin-setup-112](staff-admin/setup/README.md#locations-and-group-reporting) |  | The site form says "State sets the public-holiday jurisdiction for this site.", but nothing reads a site's state. |
| [NEW-staff-admin-setup-113](staff-admin/setup/README.md#locations-and-group-reporting) |  | The group report labels its figures 'Active clients (count)', 'Shifts in period (count)', 'Rostered hours in period' and 'Invoiced total in period', but the page always asks for all time, Clients counts inactive and prospect clients … |
| [NEW-staff-admin-setup-114](staff-admin/setup/README.md#locations-and-group-reporting) |  | Inviting an organisation to a group sends no email or notification, yet the message says "Invitation sent — they must accept before any figures are shared". |
| [NEW-staff-admin-setup-115](staff-admin/setup/README.md#locations-and-group-reporting) |  | The group owner can't see which invitations are still unanswered or were declined. |
| [NEW-staff-admin-setup-116](staff-admin/setup/README.md#locations-and-group-reporting) |  | A manager who gets the main sidebar instead of Provider Operations (for example an entity member) sees a Franchise & Group tile that sends them back to their home page, because `/group-reporting` admits only company admins and platform … |

## staff-employee

7 gaps · from [staff-employee/README.md](staff-employee/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-staff-employee-11](staff-employee/README.md#what-employees-and-viewers-can-open) | Security | Viewers, and any other non-staff login with no linked staff record, can approve or reject any pending leave request on Time Off, and can check out (and, under the database rules, delete) any open attendance on Attendances. |
| [NEW-staff-employee-12](staff-employee/README.md#what-employees-and-viewers-can-open) |  | Time Off shows the approve and reject buttons to employees, and there is no way to withdraw a request. |
| [NEW-staff-employee-13](staff-employee/README.md#what-employees-and-viewers-can-open) |  | The Time Off and Attendances employee lists show "No employees yet — add one in HR first" or "No options yet" to a viewer or an unlinked employee. |
| [NEW-staff-employee-21](staff-employee/README.md#in-house-coordination) |  | Employee coordinators have no sidebar link to Job board approvals, and the Coordination page doesn't link to it either. |
| [NEW-staff-employee-22](staff-employee/README.md#in-house-coordination) |  | The source label "Raised by PRTCAS" is shown for every listing raised by a manager or company admin of the participant's organisation who isn't the coordinator, even when that organisation isn't PRTCAS. |
| [NEW-staff-employee-23](staff-employee/README.md#in-house-coordination) | Verify | Approving a listing makes offers only to active provider firms held in the listing's own organisation, and only at the moment of approval. |
| [NEW-staff-employee-24](staff-employee/README.md#in-house-coordination) |  | The "Participant added to your caseload" notification for a future-dated assignment links to `/coordination?client=…`. |

## support-coordinator

26 gaps · from [support-coordinator/README.md](support-coordinator/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-support-coordinator-11](support-coordinator/README.md#home) |  | Home, Approvals and the Onboarding board don't show a failed read where the reader looks. |
| [NEW-support-coordinator-21](support-coordinator/README.md#requests-for-service-and-onboarding) |  | Accepting a logged request (NDIA RFS, My Aged Care or self/family), onboarding a client yourself, or importing referrals never creates a participant record or a support-coordination engagement, and nothing links that board card to a client … |
| [NEW-support-coordinator-22](support-coordinator/README.md#requests-for-service-and-onboarding) |  | The RFS inbox's description, "Requests for service from the NDIA (PACE payloads) and My Aged Care referrals.", suggests PACE payloads arrive by themselves. |
| [NEW-support-coordinator-23](support-coordinator/README.md#requests-for-service-and-onboarding) |  | A CSV import that hits a server refusal partway (for example a date such as 2026-13-01 that passes the YYYY-MM-DD check but isn't a real date, or a name over 120 characters) stops at that row. |
| [NEW-support-coordinator-31](support-coordinator/README.md#participants-and-plan-budgets) |  | Every refusal of an external-report upload or open shows the generic "Edge Function returned a non-2xx status code", never the server's reason (not engaged, too large, storage failure). |
| [NEW-support-coordinator-32](support-coordinator/README.md#participants-and-plan-budgets) |  | An external report can't be deleted or replaced once uploaded: the function only uploads, lists and signs. |
| [NEW-support-coordinator-33](support-coordinator/README.md#participants-and-plan-budgets) |  | The plan statement's budget category comes only from a plan manager's payment runs. |
| [NEW-support-coordinator-34](support-coordinator/README.md#participants-and-plan-budgets) |  | The per-participant budget view and the Whole caseload table resolve the plan and its funding categories differently, so the totals and the plan elapsed can disagree for a participant with more than one plan or with stale active categories. |
| [NEW-support-coordinator-41](support-coordinator/README.md#providers-recommendations-and-referrals) |  | Saved recommendation options lose their names. |
| [NEW-support-coordinator-42](support-coordinator/README.md#providers-recommendations-and-referrals) |  | A new recommendation doesn't appear under **Recommendations sent** after "Recommendation saved". |
| [NEW-support-coordinator-43](support-coordinator/README.md#providers-recommendations-and-referrals) |  | **Referral sent ✓** never resets. |
| [NEW-support-coordinator-44](support-coordinator/README.md#providers-recommendations-and-referrals) |  | When **Check reasoning with AI** fails, the reason is lost. |
| [NEW-support-coordinator-45](support-coordinator/README.md#providers-recommendations-and-referrals) |  | The "isn't on the platform yet" toast can be wrong. |
| [NEW-support-coordinator-46](support-coordinator/README.md#providers-recommendations-and-referrals) |  | Providers have no referral inbox. |
| [NEW-support-coordinator-47](support-coordinator/README.md#providers-recommendations-and-referrals) |  | Raw server text reaches coordinators. |
| [NEW-support-coordinator-51](support-coordinator/README.md#case-notes-goals-and-reports) |  | A billable case note for an aged-care participant is still recorded as an NDIS 07_002_0106_8_3 coordination draft with the segment `ndis`. |
| [NEW-support-coordinator-52](support-coordinator/README.md#case-notes-goals-and-reports) |  | The goal editor's **Save** always sends the status shown in the list, and the list falls back to Progressing for any status outside the six. |
| [NEW-support-coordinator-53](support-coordinator/README.md#case-notes-goals-and-reports) |  | A case note can't be edited or deleted from the workspace, and the draft billing entry a billable note creates can't be withdrawn. |
| [NEW-support-coordinator-54](support-coordinator/README.md#case-notes-goals-and-reports) |  | When incidents were recorded, the report builder's Risks & incidents text ends "see the incident register for detail and outcomes", but support-coordination firms have no incident register in the workspace. |
| [NEW-support-coordinator-55](support-coordinator/README.md#case-notes-goals-and-reports) |  | Failed reads look like empty data in Case notes ("No case notes for this participant yet."), Goals ("No plan goals are recorded for this participant yet.") and the report builder, which still compiles, with a success toast, from whatever … |
| [NEW-support-coordinator-56](support-coordinator/README.md#case-notes-goals-and-reports) |  | The shared error wording names the wrong thing. |
| [NEW-support-coordinator-57](support-coordinator/README.md#case-notes-goals-and-reports) |  | **Progress %** can't be cleared once saved, because `set_sc_goal_progress` keeps the old value when none is sent. |
| [NEW-support-coordinator-61](support-coordinator/README.md#agreements-approvals-and-the-job-board) |  | The release-for-payment wording is misleading. |
| [NEW-support-coordinator-62](support-coordinator/README.md#agreements-approvals-and-the-job-board) |  | Job board listings can't be withdrawn or offered again. |
| [NEW-support-coordinator-63](support-coordinator/README.md#agreements-approvals-and-the-job-board) | Security | `_is_participant_coordinator` doesn't check that the firm is active or is a support-coordination firm. |
| [NEW-support-coordinator-64](support-coordinator/README.md#agreements-approvals-and-the-job-board) |  | The service-request approval toast always says "the provider is notified to match a suitable worker", even when `sc_decide_portal_request` notified nobody. |

## worker

74 gaps · from [worker/README.md](worker/README.md#new-gaps-found)

| Gap | Flag | Summary (the entry's first sentence) |
|---|---|---|
| [NEW-worker-1](worker/README.md#new-gaps-found) |  | On the phone lock screen, a wrong PIN shows "Email or password isn't right." The wrong-PIN message ("Wrong PIN — {n} attempts left.") appears only when no PIN is found for the email, and then always says 0. |
| [NEW-worker-2](worker/README.md#new-gaps-found) |  | The per-network PIN rate-limit message can never show. |
| [NEW-worker-3](worker/README.md#new-gaps-found) | Verify | The fingerprint app lock may be skipped after the app reloads, because activity while the app is locked counts as recent use (traced). |
| [NEW-worker-4](worker/README.md#new-gaps-found) |  | Signing out of the phone app doesn't clear the offline queue. |
| [NEW-worker-5](worker/README.md#new-gaps-found) |  | Phone sign-out doesn't end the session on the server; it stays valid until it expires (30 days). |
| [NEW-worker-6](worker/README.md#new-gaps-found) |  | During set-up, **Send a new code** within a minute of the last code shows "New code sent" but no text is sent. |
| [NEW-worker-7](worker/README.md#new-gaps-found) |  | During set-up, a mobile typed at step 1 when texts are unavailable is checked only at step 2, where the error shows with no Mobile field and no Back button. |
| [NEW-worker-8](worker/README.md#new-gaps-found) |  | Changing the app PIN shows no confirmation, and an ended session shows the raw code `invalid_session`. |
| [NEW-worker-9](worker/README.md#new-gaps-found) |  | The web sign-in rate limit never blocks, so "Too many login attempts. Please wait a minute and try again." never shows. |
| [NEW-worker-10](worker/README.md#new-gaps-found) |  | On `/worker`, the "Request Access" state lives only in the page: after a refresh the button shows again, so a worker can send duplicate requests. |
| [NEW-worker-11](worker/README.md#new-gaps-found) |  | The Settings → Team Invite message tells the admin to send the signup link so the person joins the organisation, but `/signup` creates a new organisation. |
| [NEW-worker-12](worker/README.md#new-gaps-found) | Verify | Possible first sign-in race: the automatic link to the worker record isn't awaited, so `/worker` may show "No employee record matches your email address." until the page is refreshed (traced). |
| [NEW-worker-13](worker/README.md#new-gaps-found) |  | Phone messages tell PIN-only workers to ask their manager to set up a staff login, but a manager can't create one in the app (see GAP-001). |
| [NEW-worker-14](worker/README.md#new-gaps-found) |  | A phone set-up from an invite sends onboarding to the managers as soon as the PIN is created, before the worker can add a tax declaration or emergency contact, and it can't be sent again while it waits. |
| [NEW-worker-15](worker/README.md#new-gaps-found) |  | Notifications sent to a worker have nowhere to show: `/worker` has no notification bell (it isn't wrapped in the app layout) and the phone app has no notifications screen. |
| [NEW-worker-16](worker/README.md#new-gaps-found) |  | The tax declaration form says the top rate (47%) applies without a TFN whatever the residency, but payroll uses 45% for foreign residents and working holiday makers. |
| [NEW-worker-17](worker/README.md#new-gaps-found) |  | The web Profile tab's "Incomplete Profile" box lists Superannuation as missing, while the readiness checklist treats the super fund as optional. |
| [NEW-worker-18](worker/README.md#new-gaps-found) |  | The web **Request Change** dialog for bank or super blanks any box left empty when the change is applied: account number, member number and USI start empty, so changing only the BSB or fund name wipes them. |
| [NEW-worker-19](worker/README.md#new-gaps-found) |  | The web bank and super change request has no format checks (BSB, account number, USI), unlike the phone. |
| [NEW-worker-20](worker/README.md#new-gaps-found) |  | Web **Edit Contact Details** saves with no checks (mobile format, email format, email unique in the organisation). |
| [NEW-worker-21](worker/README.md#new-gaps-found) |  | The phone details and emergency contact forms show the raw text "Invalid or expired session" when the sign-in has ended. |
| [NEW-worker-22](worker/README.md#new-gaps-found) |  | A phone qualification renewal that can't be read automatically notifies no manager, keeps the earlier verified tick on the new file and leaves the expiry date unchanged, although the screen says the coordinator is notified automatically. |
| [NEW-worker-23](worker/README.md#new-gaps-found) |  | Files stored on the web Documents tab appear on no staff screen, although the card says "Only you and your administrators can see them". |
| [NEW-worker-24](worker/README.md#new-gaps-found) |  | PIN-only workers get no 90-day expiry reminder, although the Qualifications screen says reminders come at 90, 30 and 7 days. |
| [NEW-worker-25](worker/README.md#new-gaps-found) |  | The other-document expiry email tells the worker to upload a renewed copy in the worker portal, but the web Documents tab doesn't update those records. |
| [NEW-worker-26](worker/README.md#new-gaps-found) |  | Deleting a stored document on the web Documents tab happens at once, with no confirmation or undo. |
| [NEW-worker-27](worker/README.md#new-gaps-found) |  | The web Worker Portal works out "today" from the UTC date. |
| [NEW-worker-28](worker/README.md#new-gaps-found) |  | The web shifts list loads the 50 earliest shifts with no date floor, so a worker with more than 50 past shifts sees empty Today and Upcoming tabs. |
| [NEW-worker-29](worker/README.md#new-gaps-found) | Verify | A web check-in shows "Checked in ✓" as soon as it is saved in the browser. |
| [NEW-worker-30](worker/README.md#new-gaps-found) |  | Web check-in skips the screening gate that the phone check-in and rostering apply (barred, suspended or expired screening). |
| [NEW-worker-31](worker/README.md#new-gaps-found) |  | The web header's "Check In to {client}" button always opens the first of today's shifts, whatever its status, even a completed one. |
| [NEW-worker-32](worker/README.md#new-gaps-found) |  | Phone cancellation wording: Today labels every cancelled shift "cancelled by client" whoever cancelled it; Today and Roster fix the notice window at 48 hours although the organisation's window can be changed; a cancellation with no … |
| [NEW-worker-33](worker/README.md#new-gaps-found) |  | Offline, the phone check-in shows a raw network error, because unknown messages are passed through. |
| [NEW-worker-34](worker/README.md#new-gaps-found) |  | A worker can't complete an office-approved shift on the web: the final status change is refused with "workers cannot approve, authorise or lock their own shift", after the notes and records were already queued, so each retry adds … |
| [NEW-worker-35](worker/README.md#new-gaps-found) |  | The phone's "What just happened" screen always says the shift was sent for billing, even when billing failed. |
| [NEW-worker-36](worker/README.md#new-gaps-found) |  | The phone done screen shows the raw clock hours. |
| [NEW-worker-37](worker/README.md#new-gaps-found) |  | The web completion wizard loses everything typed when it is closed, and the worker must close it to reach Check Out. |
| [NEW-worker-38](worker/README.md#new-gaps-found) |  | On the phone, a distance that isn't a number is dropped with no message, so no travel claim is made. |
| [NEW-worker-39](worker/README.md#new-gaps-found) |  | The web overdue countdown for completing a shift treats an overnight shift as ending the same day, so it shows overdue before the shift has finished. |
| [NEW-worker-40](worker/README.md#new-gaps-found) |  | The phone swap form labels the note "Note for your colleague and manager", but the colleague never sees it. |
| [NEW-worker-41](worker/README.md#new-gaps-found) |  | A return shift that can no longer be swapped shows the message for the worker's own shift, so "That return shift can't be swapped any more." never shows. |
| [NEW-worker-42](worker/README.md#new-gaps-found) |  | The web Offers tab lists pending offers whose expiry time has passed; accepting one then fails. |
| [NEW-worker-43](worker/README.md#new-gaps-found) |  | The web Offers and Expenses tabs have no error state: a failed load shows "No shift offers right now." or "No expense claims yet." |
| [NEW-worker-44](worker/README.md#new-gaps-found) |  | The managers' "Timesheet correction" notification links to `/timesheet-approvals`, which isn't a page; the real page is `/admin/timesheet-approvals`. |
| [NEW-worker-45](worker/README.md#new-gaps-found) |  | The web weekly timesheet, its submit and its approval lock start the week at midnight UTC (the database's default time zone; no migration sets another), so the first 10–11 hours of an Australian Monday count toward the previous week. |
| [NEW-worker-46](worker/README.md#new-gaps-found) |  | Weekly timesheet review has no self-review guard, unlike manual entries, so a manager with a linked worker record can approve their own week. |
| [NEW-worker-47](worker/README.md#new-gaps-found) |  | The phone manual-entry overlap check ignores check-in records, so an entry that repeats checked-in time is accepted and approving it doubles the hours. |
| [NEW-worker-48](worker/README.md#new-gaps-found) |  | Phone **Work** → **Timesheets** shows only the current week: an entry for an earlier week disappears after saving, and a rejected week's reason never shows on the phone. |
| [NEW-worker-49](worker/README.md#new-gaps-found) |  | A leave request sent from the web Worker Portal notifies no manager and isn't checked against leave already requested. |
| [NEW-worker-50](worker/README.md#new-gaps-found) |  | A web expense claim starts an approval only if the organisation has set up an approval flow for expenses; otherwise nobody is notified. |
| [NEW-worker-51](worker/README.md#new-gaps-found) | Verify | On `/worker`, a help guide's Take me there link to another tab (`/worker?tab=…`) doesn't switch the tab, because the portal reads `?tab=` only when the page first loads (traced). |
| [NEW-worker-52](worker/README.md#new-gaps-found) |  | Workers of a PRTCAS subcontractor space are told a refused screen couldn't load instead of that it isn't open to them: Team chat and Knowledge show "Couldn't load … Check your connection and try again.", and Leave, Expenses and Pay slips … |
| [NEW-worker-53](worker/README.md#new-gaps-found) |  | The phone Knowledge tab reuses the Team chat messages: a worker with no staff login is told "Team chat needs a staff login…", and a login the Knowledge Base refuses is told "Your login isn't on the team for chat — ask your manager." |
| [NEW-worker-54](worker/README.md#new-gaps-found) |  | The web Payslips download icon shows "Edge Function returned a non-2xx status code" for every refusal (pay run not finalised, access denied, server error) instead of the reason, because it doesn't use the shared edge-function error helper. |
| [NEW-worker-55](worker/README.md#new-gaps-found) | Verify | A PDF receipt on the web Expenses tab is sent to the receipt scan as an image, so it isn't read. |
| [NEW-worker-56](worker/README.md#new-gaps-found) |  | A web expense claim's approval tier (coordinator up to $250, finance above) is only a label: nothing routes on it except the payroll export, and the staff Expenses page uses different amounts ($50 auto-approve, $500 for finance). |
| [NEW-worker-57](worker/README.md#new-gaps-found) |  | When a leave request is approved or declined, the worker gets no notification at all, on either surface. |
| [NEW-worker-58](worker/README.md#new-gaps-found) |  | Leave has no self-review guard: a manager or admin with a linked worker record can approve their own leave. |
| [NEW-worker-59](worker/README.md#new-gaps-found) |  | Staff leave decisions on `/time-off` are direct table updates, and the server doesn't limit them to pending requests, so a decided request can be changed again. |
| [NEW-worker-60](worker/README.md#new-gaps-found) |  | A worker can't withdraw or change a leave request, on the phone or the web. |
| [NEW-worker-61](worker/README.md#new-gaps-found) | Verify | Past-dated leave: the phone's "annual leave starts today or later" limit exists only in the calendar (picking a past day under another type, then switching to Annual, sends it), the server has no past-date check, and the web leave and … |
| [NEW-worker-62](worker/README.md#new-gaps-found) |  | The web Messages conversation list doesn't refresh by itself: a new conversation someone else starts shows only after a reload or after coming back to the window. |
| [NEW-worker-63](worker/README.md#new-gaps-found) |  | The web New Conversation dialog lists everyone in the organisation, including the worker themself. |
| [NEW-worker-64](worker/README.md#new-gaps-found) |  | The web Help tab's "Report a concern or give feedback" links open the public website forms, which file incidents, feedback, complaints and whistleblower reports with the PRTCAS platform organisation, not the worker's employer. |
| [NEW-worker-65](worker/README.md#new-gaps-found) |  | Phone Work forms (manual entry, unavailability, leave, expense) and offer answers open only once the screen's list has loaded. |
| [NEW-worker-66](worker/README.md#new-gaps-found) |  | The web Referrals tab always shows, even when the Staff Referrals module is off. |
| [NEW-worker-67](worker/README.md#new-gaps-found) |  | The web offline notice on tabs that need a connection says "your shifts and clock-ons keep working in the meantime", but a web check-in fails offline (same family as GAP-043). |
| [NEW-worker-68](worker/README.md#new-gaps-found) |  | Workers of a PRTCAS subcontractor space can't finish the readiness card: "Bank account for pay" is required but bank changes are refused for them, so the card never goes, even after approval. |
| [NEW-worker-69](worker/README.md#new-gaps-found) |  | For a subcontractor space worker, the shift-swap colleague list shows every free worker in the PRTCAS organisation, including PRTCAS staff and other subcontractors' workers. |
| [NEW-worker-70](worker/README.md#new-gaps-found) |  | No screen sends a worker-app invite link (PIN set-up) to a space worker. |
| [NEW-worker-71](worker/README.md#new-gaps-found) |  | After a space worker sets a password from the subcontractor's invite, Sign in with new password opens the office sign-in, which sends a provider-role login to the provider portal, not the worker app. |
| [NEW-worker-72](worker/README.md#new-gaps-found) |  | On a phone (at most 767 px wide, touch screen), a login whose only role is employee is sent away from Team Chat (`/discuss`) and the Knowledge Base (`/knowledge-base`): to `/worker`, or to `/m/today` when the phone also has a worker app … |
| [NEW-worker-73](worker/README.md#new-gaps-found) |  | Managers can decide a shift swap only on the Roster builder (`/ops/roster`), which needs the paid Rostering (`planning`) module. |
| [NEW-worker-74](worker/README.md#new-gaps-found) |  | The web completion wizard looks up the check-in and check-out only while online, so a completion can be queued offline only when the wizard was opened online after the check-out reached the server. |
