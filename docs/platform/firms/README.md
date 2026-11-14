# Firms: approved plan-management and support-coordination firms

These pages are for everyone who works in a plan-management or support-coordination firm that Protector &
Care has approved: owners, admins and the members they invite. They cover how the firm workspace at
`/entity` is laid out (and where its sections go once the firm has its own organisation workspace), the
counts beside each section, changing your password, the help assistant, your firm's business record and
team, and family access requests.

Help personas: plan_manager and support_coordinator. The guides on these pages are generated into
`src/lib/help/generated/firms.ts` by `npm run docs:guides -- firms`. One guide on
[Family access requests](family-access-requests.md), `provider-family-request`, is for the provider persona:
it comes from the same task (EO-12) and the same card, so it lives here rather than in `provider/`.

Before approval, a firm uses the pages in [`applicant/`](../applicant/README.md). The work of each firm type
(invoices and claims for plan managers, participants and plans for support coordinators) is in
`plan-manager/` and `support-coordinator/`.

## Pages

| Page | What it covers |
|---|---|
| [Your firm workspace](your-workspace.md) | The rail (or the **Section** picker on a phone), which sections each member sees, the counts beside them, `?s=` links, firms with their own organisation workspace, changing your password from the sign-in page, and asking the help assistant or a person. |
| [Your organisation and team](organisation-and-team.md) | Updating your business contact details, what only Protector & Care can change, inviting a worker, revoking an invitation, and deactivating or reactivating a member. |
| [Family access requests](family-access-requests.md) | Approving or declining a family member's request for read-only access, on Home in the firm workspace and on the Provider Portal. |

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../_gaps.md). Pages may cite them
by id. They go to the owner for the register (decision D9). Ids are numbered by page: 1x your-workspace,
2x organisation-and-team, 3x family-access-requests. Entries marked *Security* need a fix, not only a docs
note. Entries marked *Not verified* were traced in code but need a live check.

### Your firm workspace

- NEW-firms-11: Firms with their own organisation workspace never see the plan-management counts
  (**Invoice intake**, **Validation**, **Risk review**) in the main sidebar. The sidebar only asks for the
  coordination counts, so the plan-management counts appear only in the standalone `/entity` rail, which
  owners and admins of an approved firm no longer use. Evidence: `src/components/AppSidebar.tsx`
  `const partnerBadges = useEntitySectionBadges(isPartnerWorkspace && partnerCaps.hasSC);`;
  `src/pages/EntityPortal.tsx` (`pmBadges` is passed only to `EntityWorkspaceLayout`).
- NEW-firms-12: A member a plan-management or support-coordination firm invites holds both the partner and
  the employee role. Opening `/dashboard` sends them to the support-worker portal, and below the firm
  sections their sidebar is the restricted worker sidebar. Evidence: `src/App.tsx` `DashboardHome`
  (employee-only logins go to their worker home); `src/components/AppSidebar.tsx` `isWorkerOnly`;
  `supabase/migrations/20261002020900_subcontractor_space_workers.sql`
  `INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'employee')`.
- NEW-firms-13: **Talk to a person** from a member the firm invited is raised as a worker helpdesk request to
  the firm's own admins and managers, not to ProtectorCare. Owners get these as notifications, or in the
  Helpdesk if the firm has it switched on. This may not be intended; the panel names the audience
  correctly. Evidence: `supabase/migrations/20261028190000_help_handover.sql` `return 'organisation';`;
  `supabase/migrations/20260930050000_helpdesk.sql` `kind := 'worker'; tenant := e.tenant_id;`;
  `supabase/migrations/20261002020900_subcontractor_space_workers.sql` (the employees row for PM/SC members).
- NEW-firms-14: The `firm-change-password` guide must link a firm page (a plan_manager or
  support_coordinator guide may only link `/entity`), so its **Take me there** opens **Organisation**, which
  has nothing about passwords. Evidence: `src/test/help-guides.test.ts` `personaRouteProblems`;
  `src/components/entities/EntityOrganisationPanel.tsx` (no password control).
- NEW-firms-15: *Security.* A login that already belongs to another organisation isn't moved into the
  firm's workspace, and is given roles in the organisation it already belongs to. On approval,
  `provision_subcontractor_workspace` moves an owner or admin into the new workspace only when their profile
  has no organisation, but grants `company_admin` unconditionally. `user_roles` has no tenant column, so an
  owner who registered on the Join page with an email that already had a login (register-business-entity
  links that login as owner) becomes a company admin of the organisation they already belong to, lands on
  that organisation's dashboard, and leaves the firm's new workspace with no admin. A member who accepts a
  Team invitation from an existing login is treated the same way: `_provision_entity_worker` adds the
  `employee` (and `partner`) role and moves the profile only `WHERE ... tenant_id IS NULL`. The pages say
  only that such a login isn't moved and should contact Protector & Care; the unconditional grants need a
  security fix (they raise privileges in the other organisation). Evidence:
  `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql`
  `update public.profiles set tenant_id = v_new_tenant, updated_at = now() where id = m.user_id and tenant_id is null;`
  followed by `insert into public.user_roles (user_id, role) values (m.user_id, 'company_admin')`;
  `supabase/functions/register-business-entity/index.ts` (the existing-login branch upserts the owner
  membership); `supabase/migrations/20261002020900_subcontractor_space_workers.sql`
  `INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'employee')` and
  `UPDATE public.profiles SET tenant_id=v_ws, updated_at=now() WHERE id=_user_id AND tenant_id IS NULL;`;
  `src/integrations/supabase/types.ts` (`user_roles` has only `id`, `role` and `user_id`).
- NEW-firms-16: A login with no organisation workspace that has MFA turned on can't reach `/entity`.
  `PortalMfaGate` sends a pending MFA step to `/mfa`, but `/mfa` sits inside `ProtectedRoute`, which sends a
  tenant-less partner back to `/entity` (it exempts `/mfa` only from its own MFA redirect), so the two
  redirect to each other and the code entry never shows. Overlaps GAP-067 (such logins can't open Settings to
  set up or switch off MFA). Evidence: `src/App.tsx`
  `if (mfaRequired) return <Navigate to="/mfa" state={{ from: location }} replace />;` and
  `<Route path="/mfa" element={<ProtectedRoute>`; `src/components/ProtectedRoute.tsx`
  `if (mfaRequired && location.pathname !== "/mfa") {` and `if (roles.includes("partner") && !tenant) {`.

### Your organisation and team

- NEW-firms-21: Team invite failures show only "Edge Function returned a non-2xx status code". TeamPanel
  doesn't use the shared edge-function error helper, so every server reason is hidden: not an owner or
  admin, firm not approved, workspace not ready, no account found, invalid email. GAP-082 covers only
  create-auditor and ndis-admin, and the helper itself records QA seeing this on the PM/SC member invite.
  Evidence: `src/components/entities/TeamPanel.tsx`
  `throw new Error((data as { error?: string })?.error || error?.message`;
  `supabase/functions/invite-entity-worker/index.ts` (every refusal is a 400/403/404/500);
  `src/lib/edge-function-error.ts` `supabase-js turns every non-2xx into a FunctionsHttpError`.
- NEW-firms-22: Expired firm invitations never leave **Awaiting acceptance**, and inviting the same email
  again reuses the expired invitation, so the admin is told the invitation was sent although it can't be
  accepted. Accepting an expired invitation marks it expired and then raises an error, which rolls the
  mark back; nothing else expires invitations, and the invite function reuses any pending invitation for
  the same firm and email without checking its date. Re-inviting also sends no new email once the first one
  went out (the same idempotency key is reused, and send-transactional-email answers `already_sent`), while
  the screen still says "Invitation sent". Workaround on the page: revoke, then invite again.
  Evidence: `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql`
  `UPDATE public.entity_worker_invitations SET status='expired' WHERE id=_invitation_id;` followed by
  `RAISE EXCEPTION 'invitation_expired';`; `supabase/functions/invite-entity-worker/index.ts`
  `.eq("entity_id", entityId).eq("email", email).eq("status", "pending").maybeSingle();`.
- NEW-firms-23: The warning "They can accept it from the banner when they next sign in." is untrue for
  anyone without an organisation workspace. The invitation banner is mounted only in the full app's page
  frame, so people who use only the standalone firm workspace, `/worker`, `/m` or a provider portal without
  a workspace never see it, and the admin can't see or copy the accept link. Evidence:
  `src/components/AppLayout.tsx` `<WorkerInvitationsBanner />`; `src/components/entities/TeamPanel.tsx`
  `They can accept it from the banner when they next sign in.`;
  `supabase/functions/invite-entity-worker/index.ts` `a tenant-less invitee (who never sees the in-app banner)`.
- NEW-firms-24: *Security. Not verified against a live database.* Deactivating a member only switches off
  their firm membership. The person keeps the employee and partner roles, keeps their profile's link to the
  firm's own workspace and keeps an active employees row there. Client records are readable across the
  workspace with no role filter, so a deactivated member can probably still read the workspace's mirrored
  client records from the back office. The page states only the verified part (Deactivate leaves the
  employee record and login in place; contact Protector & Care). Evidence:
  `supabase/migrations/20260721060000_subcontractor_onboarding_phase_d.sql`
  `UPDATE public.business_entity_members SET active = _active WHERE id = _ref_id;`;
  `supabase/migrations/20261002020900_subcontractor_space_workers.sql`
  `UPDATE public.profiles SET tenant_id=v_ws, updated_at=now() WHERE id=_user_id AND tenant_id IS NULL;`;
  `supabase/migrations/20260314233704_d018eecb-efb7-45ab-af2d-b17517581101.sql` (`clients_select`).
- NEW-firms-25: *Security.* invite-entity-worker accepts a free-text `role` of up to 40 characters from the
  caller, and the provisioning function stores it as the membership role. An owner or admin who calls the
  function directly can make another `admin`, or even an `owner`. The Team page never sends a role.
  Evidence: `supabase/functions/invite-entity-worker/index.ts`
  `const workerRole = body?.role ? String(body.role).trim().slice(0, 40) : null;`;
  `supabase/migrations/20261002020900_subcontractor_space_workers.sql`
  `v_role := COALESCE(NULLIF(_worker_role,''),`.
- NEW-firms-26: Inviting a new email to a firm whose workspace was never set up creates the login and sends
  the set-password email before provisioning refuses with "workspace not ready". The result is a login
  that isn't on the team, and the admin sees only the generic non-2xx message. Evidence:
  `supabase/functions/invite-entity-worker/index.ts` (the new-account branch creates the user, then calls
  `_provision_entity_worker`).
- NEW-firms-27: Minor. **Revoke** on an invitation that was already accepted or declined changes nothing,
  but the message still says "Invitation revoked". An admin also has **Deactivate** on their own row, the
  server allows it, and there is no confirmation. Evidence:
  `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql`
  `WHERE e.id=_invitation_id AND e.status='pending'`; `src/components/entities/TeamPanel.tsx`
  `Invitation revoked`; `supabase/migrations/20260721060000_subcontractor_onboarding_phase_d.sql`
  `target.role NOT IN ('owner')`.

### Family access requests

- NEW-firms-31: Approving a family member's own request doesn't let them in. The approval marks the contact
  approved and active but sets no expiry and sends nothing. The family portal counts a contact as approved
  only when its expiry is set and still ahead, so when the family member asks again on the family portal,
  their approved contact is set back to waiting, switched off and shown in the list again. No access code
  is ever issued for a new request; only a family member with a login whose email matches can get in.
  Evidence: `supabase/functions/family-verify/index.ts` `existing.expires_at &&` (the approved check) and
  `approval_status: "pending",` (the waiting branch);
  `supabase/migrations/20261029130000_two_person_identity.sql`
  `SET approval_status='approved', is_active=true, approved_by=v_uid, approved_at=now(), revoked_at=NULL, updated_at=now()`
  (no expiry, no notification).
- NEW-firms-32: Nothing tells a firm or provider that a family request has arrived: no notification and no
  count on **Home** or on the Provider Portal. Evidence: `supabase/functions/family-verify/index.ts`
  (the waiting branch writes no notification); `src/hooks/use-entity-badges.ts` (no `overview` count);
  `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` (a participant's
  nomination notifies only the provider's staff).
- NEW-firms-33: The decline button is an icon-only cross with no text, title or accessible name, and it
  declines on one click with no confirmation. A decline is final: a declined contact can't be switched
  back on. Evidence: `src/components/entities/FamilyRequestsPanel.tsx`
  `onClick={() => decide.mutate({ id: r.id, approve: false })}`;
  `supabase/migrations/20260930020100_participant_family_review.sql` (`tg_family_revoked_is_final`).
- NEW-firms-34: When a firm or provider approves a participant's own nomination from this card, the
  participant isn't told. The staff route does tell them. Evidence:
  `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql`
  (`staff_decide_family_nomination` notifies the participant);
  `supabase/migrations/20261029130000_two_person_identity.sql` (`approve_family_request` writes only an
  audit entry).
- NEW-firms-35: Owners and managers of a subcontractor that runs its own workspace have nowhere to see
  family access requests: the Provider Portal sends them to the workspace's client list, and no workspace
  page shows the card. Evidence: `src/pages/ProviderPortal.tsx`
  `return <Navigate to="/provider-portal/clients" replace />;`; the card is rendered only in
  `src/pages/EntityPortal.tsx` and `src/pages/ProviderPortal.tsx`.
- NEW-firms-36: A family member who was declined and asks again is stuck without knowing it. The family
  portal's update that clears the decline fails on the decline-is-final trigger, the error isn't checked,
  and the function still answers that the request was submitted, so the request reaches nobody. This
  overlaps GAP-083 on the family side. Evidence: `supabase/functions/family-verify/index.ts`
  (`revoked_at: null,` in an update whose error isn't checked);
  `supabase/migrations/20260930020100_participant_family_review.sql` (`tg_family_revoked_is_final`).
- NEW-firms-37: The decision doesn't check that the request is still waiting. From a list loaded earlier, a
  firm can decline a contact the provider has since approved, which closes it for good. Evidence:
  `supabase/migrations/20261029130000_two_person_identity.sql` (`approve_family_request` has no
  `approval_status='pending'` condition).
