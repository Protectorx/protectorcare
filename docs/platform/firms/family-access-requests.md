---
title: Family access requests
personas: [support_coordinator, plan_manager, provider]
roles: []
modules: []
routes: [/entity?s=overview, /provider-portal]
sources:
  - src/components/entities/FamilyRequestsPanel.tsx
  - src/pages/EntityPortal.tsx
  - src/lib/entity-sections.ts
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/components/QueryError.tsx
  - src/pages/ProviderPortal.tsx
  - src/pages/subcontractor/SubcontractorShell.tsx
  - supabase/migrations/20260722230000_worker_authority_tightening.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [EO-12]
gaps: [GAP-066, NEW-firms-31, NEW-firms-32, NEW-firms-33, NEW-firms-35, NEW-firms-37]
status: current
last_verified: 444becf
---

# Family access requests

A family member can ask for read-only access to a participant's information through the family portal,
and a participant can nominate a family contact in their app. Either way the request waits, with no
access, until someone who works with that participant approves it. Owners and admins of a
support-coordination firm decide these requests on **Home** in the firm portal. Owners and admins of a
care-provider subcontractor working in its PRTCAS space decide them on the **Provider Portal**. The
participant's provider can decide them too. Nothing tells you when a new request arrives, so check the
list from time to time. A firm that only does plan management has no Home, so it can't see these
requests (GAP-066).

## Approve or decline a family member's access request

### What it's for
Decide whether a family member can see a participant's information in the family portal, for a participant your firm supports.

The request comes either from the family member, who asked for access on the family portal, or from the
participant, who nominated them as a family contact in their app. Both kinds look the same in the list.

### Who can do this
- Owners and admins of a support-coordination firm, or of a firm that does both support coordination and plan management. The server checks your role in the firm, and that your firm is actively engaged with the participant, when the list loads and again when you click.
- Other members of the firm (support-coordination and plan-management workers) see the card, but it is always empty for them.
- A firm that only does plan management has no Home, so its members can't reach this list (see Not available).

### Before you start
- You are an owner or admin of your firm.
- Your firm is actively engaged with the participant. When the engagement ends, that participant's requests drop off your list.
- Nothing notifies you when a request arrives, so check **Family access requests** on **Home** from time to time.

### Where
| You are | How to get there |
|---|---|
| Member of a firm without its own workspace | Signing in opens **Home**. From another section, click **Home** at the top of the left rail. On a phone, choose **Home** in the section picker at the top of the page. |
| Member of a firm with its own ProtectorCare workspace | Sidebar → **Coordination** → **Home** |
| Member of a plan-management-only firm | Your firm has no **Home**, so you can't open this list. See Not available. |

Page: `/entity?s=overview` · Section: **Home** (`?s=overview`)

### Steps
1. Open **Home**. `→ /entity?s=overview`
2. Scroll down to the **Family access requests** card.
3. Check each request: the family member's name and relationship, and under it the participant it is for.
4. Click **Approve** to approve the request, or click the cross button beside it to decline it.

### What you see after
- "Family access approved." — the request leaves the list. The contact is marked approved and switched on.
- "Request declined." — the request leaves the list straight away, and that contact is closed for good. It can't be approved later.
- Nothing is sent to the family member or the participant, whichever you choose.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No pending family access requests." | Nothing is waiting for your firm. You also see this if you are not an owner or admin, or if the participant isn't actively engaged with your firm. | If a family member says they are waiting, ask your firm's owner to check, or ask the participant's provider. |
| "Couldn't load {list}" | The list didn't load. This is a loading error, not an empty list. | Click **Try again**. |
| `not_authorised` | Since the list loaded, your role in the firm changed or your firm's engagement with the participant ended. | Reload the page. If the request has gone, it is no longer yours to decide. |
| `request_not_found` | The request no longer exists. It was removed after your list loaded. | Reload the page. There is nothing more to do. |

### Rules behind it
- A family member's request starts as pending, with no access, until someone approves it. — *Source:* `supabase/functions/family-verify/index.ts` · `"Otherwise the request goes PENDING"`
- A family contact the participant nominates in their app is also a pending request, so it appears in the same list. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"v_em, v_nm, v_rel, false, 'pending'"`
- You see a request only if you are an active owner or admin of a firm that is actively engaged with the participant. — *Source:* `supabase/migrations/20260722230000_worker_authority_tightening.sql` · `"WHERE m.user_id=v_uid AND m.active AND m.role IN ('owner','admin')"` ; `supabase/migrations/20260722230000_worker_authority_tightening.sql` · `"pe.participant_id=f.client_id AND pe.status='active'"`
- The same check runs again when you click, and the server refuses the decision if it no longer passes. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF NOT v_ok THEN RAISE EXCEPTION 'not_authorised'; END IF;"`
- Managers and company admins of the organisation the participant belongs to (the participant's provider) can also approve or decline the request. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"OR (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id"`
- The list shows the requests that were still waiting when it loaded. The decision itself doesn't check that the request is still waiting. — *Source:* `supabase/migrations/20260722230000_worker_authority_tightening.sql` · `"WHERE f.approval_status='pending' AND f.revoked_at IS NULL"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"SELECT * INTO r FROM public.family_portal_users WHERE id = _request_id;"`
- Declining closes the contact for good: a declined contact can't be switched back on. To share again, the provider adds the person as a new contact. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"SET approval_status='denied', is_active=false, approved_by=v_uid, approved_at=now(), revoked_at=now()"` ; `supabase/migrations/20260930020100_participant_family_review.sql` · `"Sharing again means adding the person as a new contact, with a new choice."`
- Each click decides at once. There is no confirmation step, and while a decision is saving every button in the card is greyed out. — *Source:* `src/components/entities/FamilyRequestsPanel.tsx` · `"onClick={() => decide.mutate({ id: r.id, approve: false })}"` ; `src/components/entities/FamilyRequestsPanel.tsx` · `"disabled={decide.isPending}"`
- Every decision is written to the audit log with who made it and when. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"CASE WHEN _approve THEN 'family_request_approved' ELSE 'family_request_denied' END"`
- Home is shown to firms that do support coordination, and not to a firm that only does plan management. — *Source:* `src/lib/entity-sections.ts` · `"const scShared = (c: EntityCaps) => c.hasSC || !c.hasPM;"`

### Not available
> A firm that only does plan management has no **Home**, so its members can't see or decide family access requests, and a link to Home opens another section instead. The participant's provider can still approve or decline the request. (GAP-066)

> Approving doesn't give the family member a way in yet. No access code is sent, and if they ask again on the family portal, their request goes back to waiting and shows in your list again (NEW-firms-31).

> Nothing tells you when a new request arrives (NEW-firms-32). The cross button has no label, and it declines for good on one click (NEW-firms-33).

> A decision doesn't check that the request is still waiting. If someone else, such as the participant's provider, approved it after your list loaded, declining it still closes that contact for good. Reload the page before you decide (NEW-firms-37).

### Related
- [Approve or decline a family member's access request in the Provider Portal](#approve-or-decline-a-family-members-access-request-in-the-provider-portal)
- Guide `provider-family-request`

### Help guide
```help-guide
id: family-access-request
version: 1
keywords: [family access, family portal, approve family, family request, decline family, family member]
personas: [plan_manager, support_coordinator]
entitySection: overview
entityCap: owner
modules: []
surface: desktop
route: /entity?s=overview
```

## Approve or decline a family member's access request in the Provider Portal

### What it's for
Decide whether a family member can see a participant's information in the family portal, for a participant allocated to your business.

The request comes either from the family member, who asked for access on the family portal, or from the
participant, who nominated them as a family contact in their app. Both kinds look the same in the list.

### Who can do this
- Owners and admins of a care-provider subcontractor that works in its PRTCAS space. When PRTCAS approves the business, its owners and admins are linked to its provider record. The server checks that link, and that the participant is actively allocated to your business, when the list loads and again when you click.
- Anyone else who opens the Provider Portal, such as a field worker, sees the card empty.
- Owners and managers of a subcontractor that runs its own workspace are taken straight to the workspace when they open the Provider Portal, so the card isn't shown to them.

### Before you start
- You are an owner or admin of your business in its PRTCAS space.
- The participant is currently allocated to your business. When the allocation ends, that participant's requests drop off your list.
- Nothing notifies you when a request arrives, so check **Family access requests** on the **Provider Portal** from time to time.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Signing in opens the **Provider Portal**. From a workspace page, click your business name beside **PRTCAS space** at the top left. |

Page: `/provider-portal`

### Steps
1. Open the **Provider Portal**. `→ /provider-portal`
2. Scroll down past **My Participants** to the **Family access requests** card.
3. Check each request: the family member's name and relationship, and under it the participant it is for.
4. Click **Approve** to approve the request, or click the cross button beside it to decline it.

### What you see after
- "Family access approved." — the request leaves the list. The contact is marked approved and switched on.
- "Request declined." — the request leaves the list straight away, and that contact is closed for good. It can't be approved later.
- Nothing is sent to the family member or the participant, whichever you choose.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No pending family access requests." | Nothing is waiting for your business. You also see this if you are not an owner or admin, or if the participant isn't actively allocated to your business. | If a family member says they are waiting, ask your business owner to check, or contact PRTCAS. |
| "Couldn't load {list}" | The list didn't load. This is a loading error, not an empty list. | Click **Try again**. |
| `not_authorised` | Since the list loaded, the participant's allocation to your business ended or your role changed. | Reload the page. If the request has gone, it is no longer yours to decide. |
| `request_not_found` | The request no longer exists. It was removed after your list loaded. | Reload the page. There is nothing more to do. |
| "Couldn't load your portal. Please try again shortly." | The Provider Portal didn't load, so the card isn't shown. | Reload the page after a few minutes. |
| "No provider access" | Your login isn't linked to a provider, so the card isn't shown. | Contact PRTCAS. |

### Rules behind it
- When PRTCAS approves a care-provider subcontractor, its active owners and admins are linked to its provider record. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"where m.entity_id = _entity_id and m.active and m.role in ('owner','admin')"`
- You see and decide a request only while the participant is actively allocated to your business. — *Source:* `supabase/migrations/20260722230000_worker_authority_tightening.sql` · `"WHERE pu.user_id=v_uid AND a.participant_id=f.client_id AND a.status='active'"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"WHERE pu.user_id = v_uid AND a.participant_id = r.client_id AND a.status='active'"`
- Owners and managers of a subcontractor with its own workspace are sent from the Provider Portal to the workspace's client list, which has no family access requests card. — *Source:* `src/pages/ProviderPortal.tsx` · `"if (tenant && roles.some((r) => r === "company_admin" || r === "manager")) return <Navigate to="/provider-portal/clients" replace />;"`
- A family member's request starts as pending, with no access, and a contact the participant nominates is pending too. — *Source:* `supabase/functions/family-verify/index.ts` · `"Otherwise the request goes PENDING"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"v_em, v_nm, v_rel, false, 'pending'"`
- Managers and company admins of the organisation the participant belongs to can also approve or decline the request. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"OR (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id"`
- Declining closes the contact for good: a declined contact can't be switched back on. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"SET approval_status='denied', is_active=false, approved_by=v_uid, approved_at=now(), revoked_at=now()"` ; `supabase/migrations/20260930020100_participant_family_review.sql` · `"Sharing again means adding the person as a new contact, with a new choice."`
- Each click decides at once, with no confirmation step. — *Source:* `src/components/entities/FamilyRequestsPanel.tsx` · `"onClick={() => decide.mutate({ id: r.id, approve: true })}"`
- The list shows the requests that were still waiting when it loaded, and the decision doesn't check that the request is still waiting. — *Source:* `supabase/migrations/20260722230000_worker_authority_tightening.sql` · `"WHERE f.approval_status='pending' AND f.revoked_at IS NULL"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"SELECT * INTO r FROM public.family_portal_users WHERE id = _request_id;"`
- Every decision is written to the audit log with who made it and when. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"CASE WHEN _approve THEN 'family_request_approved' ELSE 'family_request_denied' END"`

### Not available
> Approving doesn't give the family member a way in yet. No access code is sent, and if they ask again on the family portal, their request goes back to waiting and shows in your list again (NEW-firms-31).

> Nothing tells you when a new request arrives (NEW-firms-32). The cross button has no label, and it declines for good on one click (NEW-firms-33).

> A decision doesn't check that the request is still waiting. If someone else, such as the participant's provider, approved it after your list loaded, declining it still closes that contact for good. Reload the page before you decide (NEW-firms-37).

> Owners and managers of a subcontractor that runs its own workspace have no page that shows these requests (NEW-firms-35).

### Related
- [Approve or decline a family member's access request](#approve-or-decline-a-family-members-access-request)
- Guide `family-access-request`

### Help guide
```help-guide
id: provider-family-request
version: 1
keywords: [family request, approve family, family access, decline family, family member, family portal]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal
```
