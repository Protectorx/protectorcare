---
title: Accept a team invitation
personas: [staff_admin, staff_employee, worker, plan_manager, support_coordinator, provider]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: []
routes: [/accept-invite/:id]
sources:
  - src/pages/AcceptInvite.tsx
  - src/components/entities/WorkerInvitationsBanner.tsx
  - src/components/AppLayout.tsx
  - src/pages/Login.tsx
  - src/components/public/PublicLayout.tsx
  - src/App.tsx
  - src/components/ProtectedRoute.tsx
  - supabase/functions/_shared/transactional-email-templates/entity-worker-invitation.tsx
  - supabase/functions/invite-entity-worker/index.ts
  - supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [EO-09]
gaps: [GAP-001, NEW-shared-71, NEW-shared-72, NEW-shared-73, NEW-shared-74]
status: current
last_verified: 444becf
---

# Accept a team invitation

A plan-management firm, a support-coordination firm or a care-provider subcontractor can invite you to
join its team. When the email address it uses already has a ProtectorCare login, the firm's invitation
waits for that login to answer: nothing on your login changes until you accept. You can answer from the
link in the invitation email, or from the banner at the top of any page that has the left sidebar. An
invitation lasts 14 days. If the email address had no ProtectorCare login yet, there is nothing to accept:
the firm's invite creates your login and adds you to its team straight away.

> Not available: this page is only for invitations from a firm. Your own organisation can't invite a new
> office colleague by email, because Settings → Team doesn't send anything. An admin who needs a new office
> login for someone should contact ProtectorCare support. (GAP-001)

## Accept or decline a team invitation from the email

### What it's for
Join a plan-management, support-coordination or care-provider firm's team on ProtectorCare, or turn its invitation down.

### Who can do this
- Only the login the invitation was sent to, whatever its role. The firm's invite is tied to the login that already uses that email address, and the server shows, accepts and declines it for that login only.
- An external auditor login can't join a firm's team: the server refuses it.

### Before you start
- Know the password for the login that uses the email address the invitation was sent to. If you don't, use **Forgot password?** on the sign-in page first.
- Answer within 14 days of the invitation being sent. After that it expires and the firm has to invite you again.
- If you can't find the email but you sign in to pages with the left sidebar, answer from the banner instead (see the next task). Otherwise, ask the firm that invited you.

### Where
| You are | How to get there |
|---|---|
| Anyone invited | The invitation email from ProtectorCare → **Review invitation** |

Page: `/accept-invite/:id` (each invitation has its own link)

### Steps
1. In the invitation email, click **Review invitation**.
2. If the sign-in page opens, type the invited email address in **Email** and your password in **Password**.
3. Click **Sign in**. You come straight back to the invitation.
4. On **Team invitation**, read which firm invited you and the role it is inviting you as.
5. Click **Accept** to join the team, or **Decline** to turn it down.

### What you see after
- "Invitation accepted — loading your workspace…" — you are now on the firm's team. Your login reloads through the sign-in page, which takes you to your home page for your roles.
- "Invitation declined." — the invitation is closed and nothing else on your login changes. You are taken to the ProtectorCare public home page.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This invitation isn't available for your account." | You are signed in with a different login from the one the invitation was sent to, or the invitation was already accepted, declined, revoked by the firm, or is more than 14 days old. It also shows if your invitations couldn't be loaded. | Reload the page first. If it stays, click **Go to my workspace**, sign out, open the email link again and sign in with the invited email address. If the invitation has expired or was revoked, ask the firm to revoke the old one and invite you again. |
| `invitation_expired` | The invitation passed its 14 days while the page was open. | Ask the firm to revoke the old invitation and invite you again. |
| `invitation_not_pending` | The invitation was accepted, declined or revoked after the page opened, for example in another tab or by the firm. | Reload the page. If you didn't answer it yourself, ask the firm whether it revoked the invitation. |
| `entity_inactive` | The firm that invited you isn't active on ProtectorCare at the moment. | Ask the firm. You can accept once it is active again, while the invitation is still in date. |
| `workspace_not_ready` | The firm's workspace isn't set up yet, so there is nowhere to add you. | Ask the firm to contact ProtectorCare support. |
| `provider_not_linked` | The care-provider firm's provider record isn't linked yet. | Ask the firm to contact ProtectorCare support. |
| `auditor_login_cannot_hold_role` | You are signed in with an external auditor login, which stays read-only. | Ask the firm to invite a different email address. |

### Rules behind it
- The invitation is listed only for the login it was sent to, and only while it is pending and in date. — *Source:* `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` · `"WHERE e.invitee_user_id=v_uid AND e.status='pending' AND e.expires_at>now()"`
- An invitation expires 14 days after it is sent. — *Source:* `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` · `"expires_at timestamptz NOT NULL DEFAULT (now() + interval '14 days')"`
- If you aren't signed in, the invitation link sends you to the sign-in page and brings you back afterwards. — *Source:* `src/pages/AcceptInvite.tsx` · `"Must be signed in as the invited account"`
- For a login that already exists, the firm's invite only records a pending invitation. No role, team membership or organisation changes until you accept. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"never grafted: it gets a pending invitation and must accept before any role/membership/tenant change."`
- An email address with no login is added to the firm's team at once, with no invitation to accept. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"A brand-new account (invited=true) was created"`
- Accepting is refused unless the invitation is still pending and in date, and the firm is active. — *Source:* `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` · `"RAISE EXCEPTION 'invitation_not_pending'"` ; `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` · `"RAISE EXCEPTION 'entity_inactive'"`
- A plan-management or support-coordination firm adds you to its team as a plan-management or support-coordination worker (unless the firm chose another role), and your login gets the partner and employee roles. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"THEN 'pm_worker' ELSE 'sc_worker' END"` ; `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"VALUES (_user_id, 'partner')"`
- A care-provider subcontractor working under PRTCAS adds you as one of its support workers, and your login gets the provider role. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"VALUES (_user_id, 'provider')"`
- Accepting doesn't move a login that already belongs to an organisation: the login is placed in the firm's workspace only when it has no organisation. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"WHERE id=_user_id AND tenant_id IS NULL"`
- After you accept, the sign-in page chooses your home page from all your roles. Company admins, managers and platform admins still go to the dashboard. For anyone else the provider role goes to the provider portal and the partner role to the firm workspace, ahead of the employee home, so accepting can change where you land after signing in. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("provider")) return "/provider-portal";"` ; `src/pages/Login.tsx` · `"if (roles.includes("partner")) return "/entity";"`
- Declining only records your answer. — *Source:* `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` · `"SET status='declined', responded_at=now()"`
- Declining changes only an invitation that is still pending. It doesn't take away access you have already accepted. To leave a firm's team after accepting, ask the firm. — *Source:* `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` · `"WHERE id=_invitation_id AND invitee_user_id=v_uid AND status='pending'"`
- An external auditor login can't be made a member of a firm's team. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"An auditor login cannot be a member of a business entity"`
- Inviting the same email address again while the old invitation is still pending reuses it, link and all. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `".eq("status", "pending").maybeSingle()"` ; `supabase/functions/invite-entity-worker/index.ts` · `"Re-inviting reuses the invitation id (same idempotency key)"`

### Not available
> The invitation page sits outside the two-factor check that guards the app's pages, so accepting works before you have entered your two-factor code, if your login uses one. The code is asked for only when you go on to your home page (NEW-shared-71).
>
> If the invitation was already answered, for example accepted in another tab, **Decline** changes nothing, but the screen still says "Invitation declined." (NEW-shared-73).
>
> An expired invitation stays pending, so inviting you again reuses the same expired invitation and sends no new email. Ask the firm to revoke the old invitation first, then invite you again (NEW-shared-74).

### Related
- [Accept or decline a team invitation from the banner](#accept-or-decline-a-team-invitation-from-the-banner)
- [Sign in to ProtectorCare](sign-in-and-mfa.md#sign-in-to-protectorcare) and [Reset a forgotten password](sign-in-and-mfa.md#reset-a-forgotten-password)
- The firm's side (inviting a worker, revoking an invitation) is on the firm's Team page, documented in the `firms/` folder.

## Accept or decline a team invitation from the banner

### What it's for
Answer a firm's team invitation from the banner at the top of the app, without opening the email.

### Who can do this
- Only the login the invitation was sent to. The banner shows that login's own pending invitations, one line each.
- It appears only on pages that have the left sidebar. The Worker Portal, the worker phone app and the portals that open without the left sidebar don't show it. If you only use those, answer from the email link instead.

### Before you start
- Sign in with the login the invitation was sent to, and open any page that has the left sidebar.

### Where
| You are | How to get there |
|---|---|
| Signed in, on any page with the left sidebar | The banner sits under the top bar, above the page content |

Page: any page with the left sidebar.

### Steps
1. Find the line under the top bar that names the firm and the role it is inviting you as.
2. Click **Accept** to join the team, or **Decline** to turn it down.

### What you see after
- "Invitation accepted — loading your new access…" — you are now on the firm's team. The page then reloads on the ProtectorCare public home page (see Not available below).
- "Invitation declined." — the line disappears from the banner and nothing else on your login changes. The banner goes away when no invitations are left.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `invitation_expired` | The invitation passed its 14 days while the page was open. | Ask the firm to revoke the old invitation and invite you again. |
| `invitation_not_pending` | The invitation was accepted, declined or revoked after the page opened, for example in another tab or by the firm. | Reload the page. If you didn't answer it yourself, ask the firm whether it revoked the invitation. |
| `entity_inactive` | The firm that invited you isn't active on ProtectorCare at the moment. | Ask the firm. You can accept once it is active again, while the invitation is still in date. |
| `workspace_not_ready` | The firm's workspace isn't set up yet, so there is nowhere to add you. | Ask the firm to contact ProtectorCare support. |
| `provider_not_linked` | The care-provider firm's provider record isn't linked yet. | Ask the firm to contact ProtectorCare support. |
| `auditor_login_cannot_hold_role` | You are signed in with an external auditor login, which stays read-only. | Ask the firm to invite a different email address. |

### Rules behind it
- The banner is part of the main app layout, the one with the left sidebar, so it appears on every page of that layout and nowhere else. — *Source:* `src/components/AppLayout.tsx` · `"<WorkerInvitationsBanner />"`
- Logins that never open a page with the left sidebar don't see the banner, which is why the invitation email carries its own link. — *Source:* `src/pages/AcceptInvite.tsx` · `"Works for tenant-less invitees"`
- The banner lists every pending, in-date invitation for your login, and shows nothing when there are none. — *Source:* `src/components/entities/WorkerInvitationsBanner.tsx` · `"Renders nothing when there are no pending invites."`
- After you accept here, the page reloads at the site's home address, which is the public home page. — *Source:* `src/components/entities/WorkerInvitationsBanner.tsx` · `"setTimeout(() => window.location.assign("/"), 900);"`
- Accepting and declining run the same server checks as the email link. — *Source:* `src/components/entities/WorkerInvitationsBanner.tsx` · `"accept ? "accept_entity_worker_invitation" : "decline_entity_worker_invitation""`

### Not available
> After **Accept**, the banner reloads the ProtectorCare public home page instead of your workspace (NEW-shared-72). Click **Sign in** at the top (on a phone it is in the menu): you are still signed in, so it takes you straight to your home page.

### Related
- [Accept or decline a team invitation from the email](#accept-or-decline-a-team-invitation-from-the-email)
