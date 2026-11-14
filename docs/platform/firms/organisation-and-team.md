---
title: Your organisation and team
personas: [plan_manager, support_coordinator]
roles: []
modules: []
routes: [/entity?s=organisation, /entity?s=team]
sources:
  - src/components/QueryError.tsx
  - src/components/entities/EntityOrganisationPanel.tsx
  - src/components/entities/TeamPanel.tsx
  - supabase/functions/invite-entity-worker/index.ts
  - src/lib/entity-sections.ts
  - src/pages/EntityPortal.tsx
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/components/AppSidebar.tsx
  - src/components/entities/WorkerInvitationsBanner.tsx
  - src/lib/edge-function-error.ts
  - src/pages/ResetPassword.tsx
  - src/pages/Login.tsx
  - supabase/migrations/20260721060000_subcontractor_onboarding_phase_d.sql
  - supabase/migrations/20260804111000_entity_org_self_service.sql
  - supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
covers: [EO-10, EO-11]
gaps: [GAP-061, NEW-applicant-11, NEW-firms-21, NEW-firms-22, NEW-firms-23, NEW-firms-24]
status: current
last_verified: 444becf
---

# Your organisation and team

Once Protector & Care ([PRTCAS](../_glossary.md#prtcas)) has approved your plan-management or
support-coordination firm, two sections of your workspace look after the firm itself. **Organisation**
shows your business record: everyone in the firm can read it, and owners and admins can keep the contact
details up to date. **Team** is where owners and admins invite colleagues into the portal, cancel
invitations and switch people's membership off or back on. These pages can't change your legal name, ABN,
NDIS registration ID or bank details, and they can't make anyone an admin: those changes go through
Protector & Care.

## Update your business contact details

### What it's for
Change your firm's trading name, contact email or registered address after Protector & Care has approved
your firm. The same page shows the details only Protector & Care can change.

### Who can do this
- Owners and admins of the firm. The page works this out from your role in the firm, and the server
  checks it again when you save.
- Every other member can open **Organisation** and read it, but the contact boxes are greyed out and no
  save button appears.

### Before you start
- Your firm must be approved. Until then the portal shows your onboarding pack instead of its sections.
- You must be an owner or admin of the firm. Other members see "Only an owner or admin of your business can change these."

### Where
| You are | How to get there |
|---|---|
| A firm member in the full app (your firm's sections are at the top of the left sidebar) | Sidebar → under the **Organisation** heading, click **Organisation** |
| A firm member in the firm workspace (a left rail under your firm's name) | Rail → **Organisation** |
| On a phone, in the firm workspace | The section list under your firm's name at the top → **Organisation** |

Page: `/entity?s=organisation`

### Steps
1. Open **Organisation**. `→ /entity?s=organisation`
2. Under **Contact details**, change **Trading name**, **Contact email** or **Registered address**.
3. Click **Save changes**.

### What you see after
- "Business details updated." — the new details are saved. The heading of the top card shows your trading name, or your legal name if you cleared the trading name.
- **Save changes** is greyed out again until you change something.
- Before you save, **Discard** puts back the saved values.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "contact_email must be a valid email address" | The contact email has no @ in it. | Type the full email address and click **Save changes** again. |
| "not authorised for this entity" | Your login is not an active owner or admin of the firm, for example because your role changed after the page opened. | Refresh the page. If the boxes are now greyed out, ask your firm's owner to make the change. |
| "Couldn't load your business record: {message}" | The page couldn't read your firm's record. | Refresh the page. If it keeps happening, contact Protector & Care. |
| "No business record is linked to your account." | Your login is not an active member of any firm, for example because an owner or admin deactivated you. | Ask your firm's owner or an admin to reactivate you on **Team**. |

### Rules behind it
- Only owners and admins can save, and the server checks it again on every save. — *Source:* `supabase/migrations/20260804111000_entity_org_self_service.sql` · `"RAISE EXCEPTION 'not authorised for this entity'"`
- Only three details can be changed here: trading name, contact email and registered address. Legal name, ABN, status and bank details are read-only. — *Source:* `supabase/migrations/20260804111000_entity_org_self_service.sql` · `"Deliberately CANNOT touch legal_name, abn, status"`
- Your ABN is what the provider register is matched against, so changing it, or your legal name, is a conversation with Protector & Care. — *Source:* `src/components/entities/EntityOrganisationPanel.tsx` · `"Matched against the provider register"` ; `src/components/entities/EntityOrganisationPanel.tsx` · `"Contact Protector & Care to change your legal name"`
- Your onboarding form closes when your firm is approved, so business identity and bank details can't be edited from the portal after that. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"onboarding is closed for this entity"`
- Bank details are never shown: the page only says whether they are on file. — *Source:* `supabase/migrations/20260804111000_entity_org_self_service.sql` · `"Presence only. The value itself never leaves the server here."`
- Saving an empty box clears that detail. — *Source:* `supabase/migrations/20260804111000_entity_org_self_service.sql` · `"NULLIF(btrim(_trading_name),'')"`
- The only check on the contact email is that it contains an @. — *Source:* `supabase/migrations/20260804111000_entity_org_self_service.sql` · `"position('@' in _contact_email) = 0"`
- Each save is written to Protector & Care's audit log with the old and new values. — *Source:* `supabase/migrations/20260804111000_entity_org_self_service.sql` · `"'entity_contact_updated'"`
- Every member of the firm can open **Organisation**. — *Source:* `src/lib/entity-sections.ts` · `"when: () => true"`
- If your login belongs to more than one firm, the page shows the first one by legal name. — *Source:* `supabase/migrations/20260804111000_entity_org_self_service.sql` · `"ORDER BY b.legal_name;"` ; `src/components/entities/EntityOrganisationPanel.tsx` · `"const p = profiles[0];"`

### Not available
> You can't add or change your NDIS registration ID here. A plan-management firm approved without one can't add it itself, and claim exports need it: contact Protector & Care to have it added. (GAP-061)

### Related
- [Invite a worker to your firm's portal](#invite-a-worker-to-your-firms-portal)
- [Revoke an invitation or deactivate a member](#revoke-an-invitation-or-deactivate-a-member)

### Help guide
```help-guide
id: firm-update-contact-details
version: 1
keywords: [business details, contact details, email, address, trading name, abn, legal name, organisation, ndis registration, registration number, registration id]
personas: [plan_manager, support_coordinator]
entitySection: organisation
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=organisation
```

## Invite a worker to your firm's portal

### What it's for
Give a colleague access to your firm's portal, limited to the participants engaged with your firm. No
approval from Protector & Care is needed.

### Who can do this
- Owners and admins of an approved firm. **Team** appears in your sections only for them, and the server
  checks both your role and your firm's approval again when you send the invite.

### Before you start
- Your firm must be approved and you must be its owner or an admin, or **Team** isn't in your sections.
- Use the email address the person signs in with. If they already have a ProtectorCare login, that email sends the invitation to their account.

### Where
| You are | How to get there |
|---|---|
| Owner or admin in the full app (your firm's sections are at the top of the left sidebar) | Sidebar → under the **Organisation** heading, click **Team** |
| Owner or admin in the firm workspace (a left rail under your firm's name) | Rail → **Team** |
| On a phone, in the firm workspace | The section list under your firm's name at the top → **Team** |

Page: `/entity?s=team`

### Steps
1. Open **Team**. `→ /entity?s=team`
2. Click the **Invite** worker button at the top right of **Your team**.
3. Type the person's email address in **Email**.
4. If you like, type their name in **Full name**.
5. Click **Send invite**.

### What you see after
- "Worker added — they'll get a set-password email." — the email had no ProtectorCare login, so one was made and the person joined your team straight away. They appear under **Your team** as a **Plan-management worker** or **Support-coordination worker**, and they set a password from the emailed link before they sign in.
- "Invitation sent — they'll accept it from their own account before joining." — the email already has a login. Nothing changes on their account until they accept. Until then they are listed under **Awaiting acceptance**.
- "Invitation recorded, but the email could not be sent. They can accept it from the banner when they next sign in." — the invitation stands, but no email went out. To try the email again, revoke the invitation and invite them again.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | The server refused the invite, and the screen doesn't say why. The usual reasons: your login is no longer an active owner or admin of the firm, the firm is no longer approved, your firm's workspace was never set up, or no account could be made or found for that email. | Refresh the page, check that **Team** is still in your sections and that the email is right, then try again. If it still fails, contact Protector & Care. |
| "Couldn't load {what}" | Your team list, or the list of invitations waiting to be accepted, didn't load. "This is a loading error, not an empty list." | Click **Try again**, or refresh the page. |

### Rules behind it
- **Team** is shown only to an owner or admin of a firm whose status is active. — *Source:* `src/lib/entity-sections.ts` · `"when: (c) => c.owner"` ; `src/pages/EntityPortal.tsx` · `"caps = { hasSC, hasPM, pmAdmin: !!pmEntity, owner: !!ownedEntity }"`
- The server refuses the invite unless you are an active owner or admin and the firm is approved. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"Only the business owner can add workers"` ; `supabase/functions/invite-entity-worker/index.ts` · `"Your business must be approved before adding workers"`
- A new email address gets a login and joins at once. An email that already has a login gets an invitation instead, and its account changes only when the person accepts. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"never grafted: it gets a pending invitation and must accept before any role/membership/tenant change"`
- Everyone you invite joins as a plan-management worker or support-coordination worker, never as an admin, because the Team page sends no role with the invite. If your firm needs another admin, contact Protector & Care. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"CASE WHEN v_ent.entity_type='plan_management' THEN 'pm_worker' ELSE 'sc_worker' END"` ; `src/components/entities/TeamPanel.tsx` · `"body: { entity_id: entityId, email: form.email.trim(), full_name: form.full_name.trim() || undefined }"`
- People you invite see only the participants engaged with your firm. — *Source:* `src/components/entities/TeamPanel.tsx` · `"They'll get scoped portal access to your engaged participants."` ; `src/pages/EntityPortal.tsx` · `"You see only the participants engaged with your business."`
- A name typed in **Full name** replaces the name on the person's profile when they join. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"UPDATE public.profiles SET full_name=_full_name"`
- An invitation can be accepted for 14 days. There is one waiting invitation per email for your firm. Inviting the same email again while it waits reuses that invitation and doesn't send another email if the first one went out, although the screen still says "Invitation sent". — *Source:* `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` · `"DEFAULT (now() + interval '14 days')"` ; `supabase/functions/invite-entity-worker/index.ts` · `"Re-inviting reuses the invitation id (same idempotency key)"`
- For an existing login, ProtectorCare tries to email a link to accept, and the message you see says whether that email went out. An email already sent for the same invitation counts as sent, so it isn't sent again. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"the caller is told truthfully whether the email was queued"` ; `supabase/functions/invite-entity-worker/index.ts` · `"Re-inviting reuses the invitation id (same idempotency key): an email already sent for it counts."`
- The invitation banner is part of the full app's page frame, not the firm workspace. — *Source:* `src/components/AppLayout.tsx` · `"<WorkerInvitationsBanner />"`
- **Send invite** stays greyed out until the email looks like an address. — *Source:* `src/components/entities/TeamPanel.tsx` · `"disabled={invite.isPending ||"`
- When the server refuses an invite, its reason isn't shown: the screen gets only the general message. — *Source:* `src/components/entities/TeamPanel.tsx` · `"throw new Error((data as { error?: string })?.error || error?.message"` ; `src/lib/edge-function-error.ts` · `"supabase-js turns every non-2xx into a FunctionsHttpError"`

### Not available
> When the server refuses an invite, the screen doesn't say why (NEW-firms-21).

> The set-password link a new worker gets may not sign them in, so the page shows "Invalid or expired link" even for a new invitation. This hasn't been checked on the live site. If it happens, they click **Request new link** on that page (or **Forgot password?** on the sign-in page), type their email and open the new email in the same browser (NEW-applicant-11).

> Inviting the same email again while its invitation is waiting reuses that invitation and doesn't send another email, although the screen still says "Invitation sent — they'll accept it from their own account before joining." An invitation more than 14 days old can't be accepted, yet it stays under **Awaiting acceptance**, and inviting again reuses it too. To send a fresh invitation, click **Revoke**, then invite the person again (NEW-firms-22).

> The banner with **Accept** and **Decline** that the invitation message mentions shows only in the full app with the left sidebar. Someone who signs in only to the firm workspace or another portal never sees it, so they need the email to accept (NEW-firms-23).

### Related
- [Revoke an invitation or deactivate a member](#revoke-an-invitation-or-deactivate-a-member)
- [Update your business contact details](#update-your-business-contact-details)

### Help guide
```help-guide
id: firm-invite-team-member
version: 1
keywords: [invite, team, staff, add worker, colleague, new user, give access]
personas: [plan_manager, support_coordinator]
entitySection: team
entityCap: owner
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=team
```

## Revoke an invitation or deactivate a member

### What it's for
Cancel an invitation nobody has accepted yet, or switch a team member's membership of your firm off or
back on.

### Who can do this
- Owners and admins of an approved firm, on **Team**. The firm's owner can't be deactivated.

### Before you start
- Your firm must be approved and you must be its owner or an admin, or **Team** isn't in your sections.

### Where
| You are | How to get there |
|---|---|
| Owner or admin in the full app (your firm's sections are at the top of the left sidebar) | Sidebar → under the **Organisation** heading, click **Team** |
| Owner or admin in the firm workspace (a left rail under your firm's name) | Rail → **Team** |
| On a phone, in the firm workspace | The section list under your firm's name at the top → **Team** |

Page: `/entity?s=team`

### Steps
1. Open **Team**. `→ /entity?s=team`
2. To cancel an invitation, find the email under **Awaiting acceptance** and click **Revoke**.
3. To switch someone's membership off, click **Deactivate** on their row.
4. To switch it back on, click **Reactivate** on their row.

### What you see after
- "Invitation revoked" — the invitation leaves **Awaiting acceptance** and can no longer be accepted.
- "Updated" — after **Deactivate** the member's row shows **inactive**; after **Reactivate** it no longer does. Deactivated members stay in the list so you can switch them back on.
- **Deactivate** takes effect straight away. There is no confirmation step.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "not authorised" | Your login is no longer an active owner or admin of the firm. | Refresh the page. If **Team** has gone from your sections, ask your firm's owner. |
| "Couldn't load {what}" | Your team list, or the list of invitations waiting to be accepted, didn't load. "This is a loading error, not an empty list." | Click **Try again**, or refresh the page. |

### Rules behind it
- Only a waiting invitation can be revoked, and only by an active owner or admin of the firm. If it was accepted or declined in the meantime, nothing changes. — *Source:* `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` · `"WHERE e.id=_invitation_id AND e.status='pending'"`
- An invitation more than 14 days old can't be accepted, but it stays under **Awaiting acceptance**. To send a fresh one, revoke it and invite the person again. — *Source:* `supabase/migrations/20260723050000_entity_worker_invitation_handshake.sql` · `"IF inv.expires_at < now() THEN"` ; `src/components/entities/TeamPanel.tsx` · `"const pending = invites.filter"` ; `supabase/functions/invite-entity-worker/index.ts` · `"Re-inviting reuses the invitation id (same idempotency key)"`
- The owner can't be deactivated. Anyone else can, including other admins, and your own row too if you're an admin: deactivating yourself switches off your own membership. — *Source:* `supabase/migrations/20260721060000_subcontractor_onboarding_phase_d.sql` · `"target.role NOT IN ('owner')"`
- **Deactivate** switches off the person's membership of your firm. It doesn't delete their login. — *Source:* `supabase/migrations/20260721060000_subcontractor_onboarding_phase_d.sql` · `"UPDATE public.business_entity_members SET active = _active WHERE id = _ref_id;"`
- Once deactivated, the person's firm portal no longer lists your firm, its participants or its business record. — *Source:* `supabase/migrations/20260722180000_provider_field_worker_portal.sql` · `"WHERE m.user_id = auth.uid() AND m.active"` ; `supabase/migrations/20260720030000_entity_portal_firewall.sql` · `"WHERE m.user_id = auth.uid() AND m.active"` ; `supabase/migrations/20260804111000_entity_org_self_service.sql` · `"WHERE m.user_id = auth.uid() AND m.active"`
- Joining through **Team** also gives the person an employee record and an employee login in your firm's own workspace. **Deactivate** leaves both as they are, so if that access must go too, contact Protector & Care. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'employee')"` ; `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"UPDATE public.profiles SET tenant_id=v_ws, updated_at=now() WHERE id=_user_id AND tenant_id IS NULL;"`

### Not available
> **Deactivate** leaves the employee record and employee login your firm's workspace gave the person, so it doesn't end their access to the workspace. Contact Protector & Care to remove that access too (NEW-firms-24).

### Related
- [Invite a worker to your firm's portal](#invite-a-worker-to-your-firms-portal)

### Help guide
```help-guide
id: firm-deactivate-member
version: 1
keywords: [remove staff, deactivate, reactivate, revoke invite, cancel invitation, remove access]
personas: [plan_manager, support_coordinator]
entitySection: team
entityCap: owner
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=team
```
