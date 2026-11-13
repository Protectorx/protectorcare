# Shared: every back-office login

These pages are for every signed-in staff login, whatever its role: company admins, managers, employees,
viewers and platform admins. They cover getting around the back office, signing in and two-factor
authentication, your own settings, messages and notifications, the Knowledge Base, the help assistant and
team invitations.

Help personas: staff_admin and staff_employee. The guides on these pages are generated into
`src/lib/help/generated/shared.ts` by `npm run docs:guides -- shared`.

## Pages

| Page | What it covers |
|---|---|
| [Getting around ProtectorCare](getting-around.md) | The top bar, the sidebar for each role, the menu at the bottom of the sidebar, search, finding a page that isn't in your sidebar, the Admin page, banners, why a page won't open, and the back office on a phone. |
| [Sign-in, passwords and two-factor authentication](sign-in-and-mfa.md) | Signing in (with a password or single sign-on), resetting a forgotten password, the code at sign-in, turning two-factor authentication on and off, a backup authenticator, changing your password, and getting back in after losing every authenticator. |
| [Your profile, notifications and appearance](profile-notifications-appearance.md) | Your name and profile picture, which AI the help assistant uses, notification preferences, light and dark mode, and the language setting. |
| [Messages and notifications](messages-and-notifications.md) | Secure messages, the bell, Team Chat channels and direct messages, and the Communications log. |
| [Knowledge Base](knowledge-base.md) | Reading and confirming articles, and (for managers and admins) writing, changing, publishing, archiving and checking who has confirmed. |
| [The help assistant](help-assistant.md) | Asking how to do something, saying whether a guide helped, talking to a person, and reading replies. |
| [Accept a team invitation](accept-a-team-invitation.md) | Answering a firm's team invitation from the email link or from the banner. |

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../_gaps.md). Pages cite them by
id. They go to the owner for the register (decision D9). Ids are numbered by page: 1x getting-around,
2x sign-in-and-mfa, 3x profile-notifications-appearance, 4x messages-and-notifications, 5x knowledge-base,
6x help-assistant, 7x accept-a-team-invitation. Entries marked *Security* need a fix, not only a docs note.

### Getting around

- NEW-shared-11: The search box hides **App Store** from company admins outside PRTCAS, although `/app-store`
  admits them and the sidebar footer menu offers it. The Control Wizard's App Store shortcut is also limited
  to the PRTCAS organisation. Evidence: `src/lib/search/module-search.ts` `if (m.id === "app-store" && !(isAdmin && ctx.isPlatformTenant)) return false;`;
  `src/components/admin/GlobalControlWizard.tsx` `{ label: "App Store", route: "/app-store", description: "Install & manage modules", platformOnly: true }`;
  `src/App.tsx` AppStoreRoute `if (!tenant.is_platform && !hasRole("company_admin") && !hasRole("platform_admin"))`.
- NEW-shared-12: For employee-only logins the search box leaves out Team Chat and Knowledge Base, although
  their sidebar shows both and both routes admit employees. Evidence: `src/lib/search/module-search.ts`
  `const WORKER_ALLOWED_IDS = new Set(["worker-portal", "settings"]);`; `src/components/AppSidebar.tsx`
  `const WORKER_ALLOWED_IDS = new Set(["worker-portal", "settings", "discuss", "knowledge"]);`.
- NEW-shared-13: The Control Wizard's **Delete Organisation** shortcut only opens Settings, not its danger
  tab. GAP-012 lists only Create Organisation and Users & Permissions. Evidence:
  `src/components/admin/GlobalControlWizard.tsx` `{ label: "Delete Organisation", route: "/settings", description: "Admin-only, strict verification", adminOnly: true }`
  (the deletion banner links `/settings?tab=danger`).
- NEW-shared-14: GAP-016 is incomplete for company admins. They have no sidebar link to any of the eight
  Provider Operations pages (Intake pipeline, Care plan intake, Service agreements, Roster builder,
  Compliance register, Costing & invoicing, Capacity, Plan reviews), not only Compliance register, although
  every `/ops/*` route admits them. Neither search lists them, because they aren't modules. Evidence:
  `src/components/AppSidebar.tsx`
  `const isProviderOps = !devBypass && !isReadOnly && !isWorkerOnly && roles.includes("manager") && !isAdmin`
  (only that sidebar body renders `PROVIDER_CARE_OPS`, `src/lib/provider-workspace.ts`); `SIDEBAR_GROUPS` and
  `FIXED_LINKS` hold no `/ops/*` route; `src/App.tsx` `/ops/*` routes use `roles={MANAGER_ROLES}`.
- NEW-shared-15: Managers have no way in to **Restricted payments** or **Reportable incidents** other than
  typing the address: no sidebar link, no search result, no notification and no in-app link. **Billing Ops**
  is linked only from **Pay in Billing Ops (2 approvers)** on Subcontractor Claims, shown when a payment
  needs two approvers. At 444becf no help guide (hand-written or generated) has a route to
  `/admin/billing-ops`, `/admin/restricted-payments`, `/admin/reportable-incidents`, `/ops-inbox`,
  `/job-board-approvals`, `/admin/submissions` or `/coordination`, and design §3.6 plans none for the last
  four, so "Take me there" is not a way in. The getting-around page gives the addresses. Evidence:
  `src/App.tsx` (routes at `/admin/restricted-payments`, `/admin/reportable-incidents`, `/admin/billing-ops`
  admit managers); no `supabase/migrations` or `supabase/functions` file links any of the three;
  `src/pages/SubcontractorClaims.tsx` `<Link to="/admin/billing-ops">Pay in Billing Ops (2 approvers)</Link>`.
- NEW-shared-16: Record search runs for every role, but every record result routes to a page that admits only
  managers, company admins and platform admins. An employee or viewer who chooses a client, staff, care plan
  or invoice result is returned to their home page with no message. Evidence:
  `supabase/migrations/20260923120000_global_search.sql` (routes `/client-management`, `/hr/employees/<id>`,
  `/finance`); `src/components/GlobalSearch.tsx` and `src/components/CommandPalette.tsx` call `searchRecords`
  for any tenant user; `src/App.tsx` `/client-management`, `/hr/employees/:id` and `/finance` use
  `roles={MANAGER_ROLES}`.

### Sign-in and two-factor authentication

- NEW-shared-21: The sign-in code page (`/mfa`) checks your code against only one authenticator, the first
  confirmed one the sign-in service lists. Settings → Security offers **Add a backup authenticator**, and its
  "If you lose your phone" box tells people to add a second device, but a code from that backup device is
  refused at sign-in with "That code didn't match. Check your authenticator app and try again." Only the
  Settings dialogs try every authenticator. Evidence: `src/pages/Mfa.tsx`
  `const verified = totp.find((x) => x.status === "verified");`; `src/components/security/MfaSettingsCard.tsx`
  `for (const f of verified) {`.
- NEW-shared-22: The password rules on screen are weaker than the sign-in service's own rules. Reset password
  and Settings → Change Password check for 8 or more characters (with an upper-case letter and a number on
  the reset page), while the auth config pinned in the repository asks for at least 10 characters with
  lower-case, upper-case and digits. A password that passes the screen can still be refused with the
  service's own message. Whether production matches `config.toml` is not confirmed. Evidence:
  `src/lib/password-schema.ts` `.min(8, "Password must be at least 8 characters")`; `src/pages/Settings.tsx`
  `if (newPassword.length < 8)`; `supabase/config.toml` `minimum_password_length = 10` and
  `password_requirements = "lower_upper_letters_digits"`.
- NEW-shared-23 (*Security*): The browser's login rate limit never blocks anyone. When the rate-limit
  function refuses, it answers HTTP 429, the client treats that as an infrastructure error and fails open, so
  "Too many login attempts. Please wait a minute and try again." can never appear. Not cited on a page.
  Evidence: `supabase/functions/rate-limit/index.ts` `status: limited ? 429 : 200`; `src/lib/rate-limit.ts`
  `if (error) return true;`.
- NEW-shared-24: An administrator locked out at `/mfa` (every authenticator lost) has no way inside the app to
  reach ProtectorCare support: `/mfa` has no help panel, and the public contact page is the participant
  enquiry form. The page follows D1 ("contact ProtectorCare support") without naming a channel; the owner
  needs to name one. Evidence: `src/App.tsx` `/mfa` is wrapped in `ProtectedRoute` and `LP` only (no
  `AppLayout`); `src/components/security/MfaSettingsCard.tsx` "ask your organisation's administrator to
  contact ProtectorCare support".

### Profile, notifications and appearance

- NEW-shared-31: The Notifications tab switches (in-app and email, for Invoice Overdue, Task Assigned,
  Approval Request, Deal Won, Leave Request, Low Stock Alert and New Message) are saved, but nothing that
  sends notifications or emails reads them, so turning one off stops nothing. The only preference anything
  reads is a shift-swap text-message opt-out, which no screen can set. The list also shows CRM and stock
  events to every care organisation. Evidence: `src/components/NotificationPreferences.tsx` writes
  `notification_preferences` (`CHANNELS = ["in_app", "email"]`), and no edge function or other `src/` file
  reads it; the only SQL reader is `supabase/migrations/20261002040400_shift_swap_colleague_accept.sql`
  `select 1 from public.notification_preferences p where p.user_id = e.user_id`. The hand-written guide
  `notification-preferences` (`src/lib/help/guides.ts`, summary "Switch individual notifications on or
  off.", keywords include "stop emails") still promises the switches work and is the in-app answer for
  "stop emails". It needs correcting, for example by generating it from the profile page's task; the pages
  that link it say it overstates the switches.
- NEW-shared-32: The Language box in Appearance → Language & Region translates nothing, because no screen
  calls the translation function. Picking Arabic sets right-to-left only at the moment you choose it: after a
  reload the page is left-to-right again while the box still shows Arabic. Evidence: `src/lib/i18n.tsx`
  (`useI18n` is used only by `src/pages/Settings.tsx`; `setLocale` sets `document.documentElement.dir`, and
  the initial state only reads `localStorage.getItem("nexus_locale")`).

### Messages and notifications

- NEW-shared-41: The Communications log records no received emails and no delivery outcomes. The Inbox tab
  and the Received filter are always empty, and new outbound emails never move past queued or not sent, so
  the Sent count and the Sent filter stay empty too. Evidence: `src/lib/communication-service.ts`
  `logInboundCommunication` has no callers (pinned by `src/test/laya-review-fixes.test.ts`), and no edge
  function writes `public.communications`.
- NEW-shared-42: Secure messages sent from the back office (Messages panel) or from the worker phone app
  create no notification, and the Messages button has no unread badge. Colleagues see such messages only if
  they open Messages. Evidence: `src/hooks/use-secure-messaging.ts` `sendMessage` only inserts
  `secure_messages`; `worker_mobile_send_message` in
  `supabase/migrations/20261002021200_subcontractor_space_messages.sql` has no `_notify_user` call;
  `src/components/MessagingLauncher.tsx` has no badge.
- NEW-shared-43: A participant or family message notification links to `/m/c` (the coordinator home on the
  phone), not to the conversation. A manager or company admin on a computer who clicks it lands on the phone
  coordinator screen. Evidence: `supabase/migrations/20260928150000_mobile_portals.sql` `mportal_send_message`
  `case when v.vrole = 'coordinator' then null else '/m/c' end`.
- NEW-shared-44 (*Security*): The row-level security on secure messages and message threads covers the whole
  organisation, not the conversation's participants. The screen shows only conversations you belong to, but
  the database lets any staff login in the organisation, viewers included, read every conversation. The
  message body encoding is not encryption. Evidence:
  `supabase/migrations/20260408100543_cb7381ee-f9a4-49de-b347-2eb844b4ef64.sql`
  `CREATE POLICY "Tenant isolation for secure_messages"` and `"Tenant isolation for message_threads"`; no later
  migration narrows reads (`20261029150000_cross_tenant_write_ties.sql` adds only insert and update ties).
- NEW-shared-45: Long secure-message conversations are cut off. The panel loads the oldest 200 messages, so
  once a conversation passes 200 messages, newer ones never appear in the back office. Evidence:
  `src/hooks/use-secure-messaging.ts` `.order("created_at", { ascending: true })` then `.limit(200);`.
- NEW-shared-46: The Worker Portal has no bell, so employee-only logins see their notifications (for example
  "Please read" requests and Team Chat direct messages) only after opening a back-office page. The only
  back-office pages it links are Team Chat and the Knowledge Base on its Help tab (each only while its module
  is on) and Coordination for coordinators; Settings has no link. Evidence: `NotificationCenter` is mounted
  only in `src/components/AppLayout.tsx`; `/worker` is not wrapped in `AppLayout` in `src/App.tsx`;
  `src/components/worker/WorkerTeamLinks.tsx` (`isModuleEnabled("discuss")`, `isModuleEnabled("knowledge")`);
  `src/pages/WorkerPortal.tsx` header links only `/dashboard` (admin preview) and `/coordination`.

### Knowledge Base

- NEW-shared-51: Changing the title or text of a published article that does not ask for confirmation still
  shows "Saved as version {n} — readers will be asked to confirm again.", but nobody is asked or notified.
  Evidence: `src/pages/KnowledgeBase.tsx` (the message depends only on `r.new_version`);
  `supabase/migrations/20260930050200_knowledge_base.sql`
  `v_bump := a.status = 'published' and (a.title <> btrim(_title) or a.body <> coalesce(_body, ''));` while
  notifying needs `if v_bump and n.requires_ack then`.
- NEW-shared-52: An empty article can't be published, but a published article can be saved with no text.
  Readers then see a live article that says "This article is empty." Evidence:
  `supabase/migrations/20260930050200_knowledge_base.sql` `kb_set_status` raises `empty_article` only when
  publishing; `kb_save` has no empty-text check for published articles.
- NEW-shared-53: External auditors with a live assignment see Knowledge Base in the sidebar and pass the route
  gate, because read-only mode skips role and module gates, but the server refuses them, so the link is a
  dead end showing "The Knowledge Base is for your organisation's staff and workers." (`src/lib/knowledge-base.ts`). Evidence:
  `src/components/AppSidebar.tsx` `(isReadOnly || isModuleEnabled(m.id))`; `src/components/ProtectedRoute.tsx`
  `if (isReadOnly) {`; `_kb_is_reader` excludes `ur.role = 'auditor'`.
- NEW-shared-54: Publishing an article again (after Unpublish or Archive) sends "Please read: {title}" to
  everyone in its audience, including people who already confirmed that version. Their confirmation still
  counts, so the notification asks for nothing. Evidence:
  `supabase/migrations/20260930050200_knowledge_base.sql`
  `if _status = 'published' and a.status <> 'published' and n.requires_ack then` (the version is unchanged).

### Help assistant

- NEW-shared-61: Written answers built from captured screenshots are inert. The screen library is empty, so
  the panel never offers a written answer and every `help_answer` call returns `screens_not_captured`. GAP-090
  to GAP-092 cover only the capture script. The help-assistant page describes keyword search and the AI guide
  picker only. Evidence: `src/lib/help/screens.json` (`"screens": []`);
  `supabase/functions/ai-assistant/help.ts` (`screens_not_captured`: "empty until the screens are captured");
  `src/lib/help/capabilities.ts` (`writtenAnswers` needs captured screens).
- NEW-shared-62: When an organisation's own desk (its Helpdesk, or its admins and managers) replies to a
  help-assistant question, the notification "Reply to your request {ref}" links to `/worker?tab=tickets`, not
  to the help-assistant conversation (ProtectorCare replies link to `/dashboard?help=…`) when the requester's
  login is linked to a staff record. `/worker` admits neither managers nor viewers, so they get a link to a
  page they can't open. The reply still shows under Your questions. Evidence: `supabase/migrations/20260930050000_helpdesk.sql` `_helpdesk_requester_link`
  (`when 'worker' then '/worker?tab=tickets'`); `supabase/migrations/20261028190000_help_handover.sql`
  `_help_conversation_link`; `src/App.tsx` `/worker` roles `employee`, `company_admin`, `platform_admin`.

### Team invitations

- NEW-shared-71 (*Security*, owner to decide): Accepting a team invitation, which grants roles and team
  membership, works on a password-only session. `/accept-invite/:id` is outside the MFA redirect, and the
  accept function does not check the session's assurance level. The page cites it in the email task's Not
  available section. Evidence: `src/App.tsx`
  `<Route path="/accept-invite/:id" element={<LP><AcceptInvite /></LP>} />`;
  `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` `accept_entity_worker_invitation`
  (no `aal` check); `src/components/ProtectedRoute.tsx` `if (mfaRequired && location.pathname !== "/mfa")`.
- NEW-shared-72: The banner's **Accept** reloads the public home page (`/`) instead of the app, leaving the new
  team member outside their workspace. The same bug was fixed in the email-link page, which goes through
  `/login`. Evidence: `src/components/entities/WorkerInvitationsBanner.tsx`
  `setTimeout(() => window.location.assign("/"), 900);`; `src/pages/AcceptInvite.tsx`
  `setTimeout(() => window.location.assign("/login"), 900);`.
- NEW-shared-73: Declining an invitation that is no longer pending (for example, already accepted in another
  tab) silently does nothing, but the screen still says "Invitation declined." Decline never removes access
  already accepted. Evidence: `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql`
  `decline_entity_worker_invitation` updates only `status='pending'` rows and raises nothing when none match.
- NEW-shared-74: An expired invitation stays pending. Accept marks it expired and then raises an error, which
  rolls the change back. A re-invite from the firm then reuses the same row (same id and email key, so no new
  email goes out), and the invitee can't accept it until the firm revokes it first. The page tells readers to
  ask the firm to revoke and re-invite. Evidence:
  `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` `accept_entity_worker_invitation`;
  `supabase/functions/invite-entity-worker/index.ts` `.eq("status", "pending").maybeSingle()` and
  `entity-worker-invite-${invId}`.
