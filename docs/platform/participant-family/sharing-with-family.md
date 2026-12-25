---
title: Sharing with your family
personas: [participant, family]
roles: []
modules: []
routes: [/m/consent, /m/me, /client]
sources:
  - src/pages/mobile/portal/Consent.tsx
  - src/pages/mobile/portal/Settings.tsx
  - src/lib/mobile-portal.ts
  - src/lib/portal-docs.ts
  - src/components/mobile/PortalLayout.tsx
  - src/components/family-portal/CareAppCard.tsx
  - src/pages/ClientPortal.tsx
  - src/pages/mobile/portal/ClientHome.tsx
  - src/pages/mobile/portal/ClientNotes.tsx
  - supabase/migrations/20260928150000_mobile_portals.sql
  - supabase/migrations/20260930020000_participant_family_gaps.sql
  - supabase/migrations/20260930020100_participant_family_review.sql
  - supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql
  - supabase/functions/family-portal-data/index.ts
  - src/components/client-management/FamilyPortalTab.tsx
covers: [fp-consent, fp-sharing-settings]
gaps: [NEW-participant-family-21, NEW-participant-family-22, NEW-participant-family-23, NEW-participant-family-24]
status: current
last_verified: 444becf
---

# Sharing with your family

In the care app, a participant decides what each family contact can see and do. A family contact is a
family member or carer that the participant's provider has added or approved. There are two choices:
**Full access** or **Care updates only**. The app asks the participant to choose the first time they
sign in after a contact is added. After that, they can change the choice, stop sharing, or nominate
someone new in Settings. Family contacts can check in their own Settings what has been shared with
them. The choice belongs to the participant. A family contact can't change it, and staff can only
record a choice the participant gave them.

What a family contact can see and do:

| In the care app | Before the participant chooses | Care updates only | Full access |
|---|---|---|---|
| Visits, including upcoming visits | Yes | Yes | Yes |
| Care notes and wellbeing | No | Yes | Yes |
| Incident alerts | No | Yes | Yes |
| Plan and goals | No | Yes, without the agreement's value | Yes, with the agreement's value (not for plan-managed plans) |
| Messages with the coordinator, feedback and complaints | Yes | Yes | Yes |
| Budget or statements, and approving or querying invoices | No | No | Yes |
| Requesting extra support, cancelling visits, asking for a change | No | No | Yes |
| Shared documents | No | No | Yes |

## Choose what a family contact can see when you first sign in

### What it's for
Decide, once for each family contact, whether they get full access or care updates only. The care app
asks you this the first time you sign in after your provider adds a contact for you.

### Who can do this
- Participants. The care app shows this screen only to a login that is linked to your own client record.
- Your provider's managers and company admins can record the same choice for you when you give it to them on paper or by phone.

### Before you start
- Your provider has added at least one family contact for you, or approved one you nominated, and you haven't chosen for them yet.
- You can sign in to the care app with your email and password.

### Where
| You are | How to get there |
|---|---|
| Participant, in the care app (phone or browser) | Sign in. The app opens **Sharing with your family** before anything else. |
| Participant, in the desktop Client Portal | **Overview** tab → **Choose what your family can see** → **Choose now** (Client Portal: `/client`) |

Page: `/m/consent`

### Steps
1. Sign in to the care app. The **Sharing with your family** screen opens by itself. `→ /m/consent`
2. Check the name, relationship and email on the contact's card.
3. Read what **Full access** and **Care updates only** each share.
4. Tap **I consent — full access**, or tap **Care updates only**.
5. If the screen shows another contact, make the choice for them too. The line above the heading says how many contacts are waiting.

### What you see after
- "{name} now has full access — you can change this in Settings" — the contact can now see care notes and visits, budgets, invoices and approvals. They can also request extra services and cancel visits for you.
- "{name} will see care updates only" — the contact sees visits, care notes and wellbeing, and nothing about money, approvals or changes.
- When no contact is left to decide, the app opens your Home screen.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That contact isn't on your record any more." | The contact's record no longer exists. | Close the app and sign in again. If the person should still be your contact, ask your provider. |
| Any other message, shown as the server or your browser sent it, or "Something went wrong — try again." when there is no detail | Your choice wasn't saved. | Check your connection, then tap your choice again. If it keeps happening, contact your provider. |

### Rules behind it
- While any contact is waiting for your choice, the app sends you to this screen first. Only Settings, feedback and complaints, and Updates open without it. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"The first-sign-in sharing choice comes first"` ; `src/lib/mobile-portal.ts` · `"? "/m/consent" : "/m/p""`
- The screen fills the whole app: the header with your role tag and Updates, and the tab bar, are hidden until you have chosen. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"const fullScreen = path === "/m/consent";"`
- A new contact starts on care updates only, and sees visits only until you choose. Care notes and wellbeing reach them once the choice is made. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"New and existing contacts start at 'care'"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"until then family see visits only"`
- Full access covers visits, care notes, wellbeing, budget, invoices, approvals, requests and cancellations. Care updates only covers visits, care notes and wellbeing. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"else array['visits', 'care_notes', 'wellbeing'] end"`
- Your choice is saved on the contact and as a consent record. A later choice closes the earlier record as superseded. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"revocation_reason = 'superseded'"`
- Staff can't change a contact's access by editing the contact. They can only record a choice you gave them, through the same consent step. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"raise exception 'use_mportal_set_family_access'"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"Staff recording a consent the participant gave on paper or verbally."`
- A message the app has no wording for is shown as the server or the browser sent it. Only an empty message becomes "Something went wrong — try again." — *Source:* `src/lib/mobile-portal.ts` · `"return map[msg] ?? (msg || "Something went wrong — try again.");"`

### Not available
> The sharing screen has no link to Settings, feedback and complaints, Updates or signing out, and it hides the header and the tab bar. Until you have chosen, you can reach those screens only by typing their address in the browser: `/m/me`, `/m/p/speak` or `/m/inbox`. (NEW-participant-family-22)

### Related
- [Change what a family contact can see](#change-what-a-family-contact-can-see)
- [Nominate a family member or carer](#nominate-a-family-member-or-carer)
- [Check what's shared with you](#check-whats-shared-with-you)

## Change what a family contact can see

### What it's for
Switch a family contact between full access and care updates only, at any time after your first
sign-in.

### Who can do this
- Participants. Family contacts don't see this section. The server accepts a change only from you, or from a manager or company admin at your provider recording a choice you gave them.

### Before you start
- The contact is listed under **Sharing with your family**. Nominations your provider hasn't approved yet are listed with a tag instead of the two choices.

### Where
| You are | How to get there |
|---|---|
| Participant, in the care app | Tap the **Participant** tag in the top-right corner → **Sharing with your family** |

Page: `/m/me`

### Steps
1. Tap the **Participant** tag in the top-right corner of the care app. `→ /m/me`
2. Under **Sharing with your family**, find the contact.
3. Tap **Full access** or **Care updates only**.

### What you see after
- "Full access saved" or "Care updates only saved" — the choice you tapped is highlighted, and a new consent record replaces the old one.
- From then on, the server checks the new choice on everything the contact does. With care updates only, it refuses budgets, invoices, requests, cancellations, changes and documents.
- If your provider has switched the contact off, your choice is still saved without an error, and the contact drops off your list when it refreshes.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That contact isn't on your record any more." | The contact's record no longer exists. | Close Settings and open it again to refresh the list. Ask your provider if the person should still be your contact. |
| Any other message, shown as the server or your browser sent it, or "Something went wrong — try again." when there is no detail | The change wasn't saved. | Check your connection, then tap the choice again. If it keeps happening, contact your provider. |

### Rules behind it
- A change is accepted only from the participant the contact belongs to, or from a manager or company admin at the same provider. Anyone else is refused. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if v.vrole = 'participant' and v.vclient = f.client_id then"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"raise exception 'not_authorised'"`
- Every change writes a new consent record and closes the one before it. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"revocation_reason = 'superseded'"`
- Settings shows the sharing section only to participants. — *Source:* `src/pages/mobile/portal/Settings.tsx` · `"ctx.role === "participant" && ("`
- A contact you have stopped sharing with can't be given access again. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"a withdrawn contact stays withdrawn"`

### Not available
> If sharing with a contact was already stopped while your Settings screen was open, for example from another device, tapping a choice for that contact shows a message written for staff, saying their access was withdrawn and "To share again, add them as a new contact so the participant can choose again." Close Settings and open it again: the contact is no longer listed. To share with them again, nominate them again. (NEW-participant-family-23)

### Related
- [Stop sharing with a family contact](#stop-sharing-with-a-family-contact)
- [Choose what a family contact can see when you first sign in](#choose-what-a-family-contact-can-see-when-you-first-sign-in)

## Stop sharing with a family contact

### What it's for
End a family contact's access to your care in the app straight away. Use it when you no longer want
someone to see your care.

### Who can do this
- Participants. Only you can stop sharing in the app.
- Your provider's staff have no screen to stop sharing for you. They can switch a contact off in Client Management → Family Portal, with the contact's Active switch. That blocks the contact's access and takes them off your list, but it doesn't close the consent record and isn't final: staff can switch the contact back on.

### Before you start
- Stopping is final for that contact. To share with them again later, you nominate them again and your provider approves them again.
- A reason is optional. If you give one, it is kept on your record, up to 500 characters.

### Where
| You are | How to get there |
|---|---|
| Participant, in the care app | Tap the **Participant** tag in the top-right corner → **Sharing with your family** → the contact |

Page: `/m/me`

### Steps
1. Tap the **Participant** tag in the top-right corner of the care app. `→ /m/me`
2. Under **Sharing with your family**, tap **Stop sharing with** and the contact's first name.
3. If you want to, type a reason in **Reason (optional, kept on your record)**.
4. Tap **Stop sharing**, or tap **Keep** to leave things as they are.

### What you see after
- "Sharing stopped — they can no longer open your care in the app" — the contact is taken off your list straight away.
- "They aren't sent a message about it." — the confirmation box says this before you stop, and it is true: the contact isn't told.
- Your reason, if you gave one, is kept with the closed consent record.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Their access has already been stopped." | Sharing with this contact was already stopped, for example from another device. | Nothing more is needed. Close Settings and open it again to refresh the list. |
| "That contact isn't on your record any more." | The contact's record no longer exists. | Close Settings and open it again to refresh the list. |
| Any other message, shown as the server or your browser sent it, or "Something went wrong — try again." when there is no detail | Sharing wasn't stopped. | Check your connection, then tap **Stop sharing** again. If it keeps happening, contact your provider. |

### Rules behind it
- Stopping marks the contact as stopped and inactive, and closes every open consent record for them, with your reason. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"set revoked_at = now(), is_active = false, updated_at = now()"` ; `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"revocation_reason = 'withdrawn by '"`
- It is recorded in your provider's audit log. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"'family_access_revoked'"`
- Nothing can switch a stopped contact back on. Sharing again means adding them as a new contact. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"To share again, add them as a new contact so the participant can choose again."`
- The desktop Family Portal also refuses a stopped contact. — *Source:* `supabase/functions/family-portal-data/index.ts` · `".is("revoked_at", null)"`
- The contact isn't notified. — *Source:* `src/pages/mobile/portal/Settings.tsx` · `"They aren’t sent a message about it."`
- The staff screens only switch a contact on or off. They don't stop sharing or close the consent record. — *Source:* `src/components/client-management/FamilyPortalTab.tsx` · `".update({ is_active: active, updated_at: new Date().toISOString() })"`

### Related
- [Nominate a family member or carer](#nominate-a-family-member-or-carer)
- [Change what a family contact can see](#change-what-a-family-contact-can-see)

## Nominate a family member or carer

### What it's for
Ask your provider to add someone as a family contact, so that you can then share your care with them.
Your provider checks every new contact first.

### Who can do this
- Participants. Family contacts can't nominate anyone.

### Before you start
- You need the person's full name and the email address they will sign in with.
- You can have up to five nominations waiting for approval at a time.

### Where
| You are | How to get there |
|---|---|
| Participant, in the care app | Tap the **Participant** tag in the top-right corner → **Sharing with your family** → **Nominate a family member or carer** |

Page: `/m/me`

### Steps
1. Tap the **Participant** tag in the top-right corner of the care app. `→ /m/me`
2. Under **Sharing with your family**, tap **Nominate a family member or carer**.
3. Type their name in **Their full name**.
4. Type their email address in **Their email (they sign in with it)**.
5. If you want to, type how they are related to you in **How they're related to you (optional)**.
6. Tap **Nominate**.

### What you see after
- "Sent — your provider will check and approve them" — the nomination is listed under Sharing with your family with the tag "Waiting for approval". Your coordinators are told, or your provider's managers and company admins if you have no coordinator.
- "{name} was approved as your family contact" — this appears in your Updates when your provider approves. The next time you open the app, it asks you what to share with them. Your provider sets up their login separately.
- "{name} was not added as a family contact" — this appears in your Updates, with your provider's reason, when they decline. The nomination shows "Not approved" for 90 days.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter their full name." | The name has fewer than 2 characters. | Type their full name. |
| "Enter a valid email address — it's how they'll sign in." | The email address is missing or incomplete. | Check the email address and type it again. |
| "That person is already a contact, or waiting for approval." | Someone with that email address is already your contact, or is already nominated and waiting. | Check your list under Sharing with your family. |
| "You have five contacts waiting for approval — wait for those first." | Five of your nominations are already waiting. | Wait for your provider to decide them, or contact your provider. |
| Any other message, shown as the server or your browser sent it, or "Something went wrong — try again." when there is no detail | The nomination wasn't sent. | Check your connection, then tap **Nominate** again. If it keeps happening, contact your provider. |

### Rules behind it
- The server repeats the checks: a name of 2 to 120 characters, a valid email address, and a relationship of at most 60 characters. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"if length(v_nm) < 2 or length(v_nm) > 120 then raise exception 'name_required'; end if;"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"raise exception 'relationship_too_long'"`
- An email address already used by a current or waiting contact is refused, and at most five nominations can wait at once. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"raise exception 'contact_exists'"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"if v_n >= 5 then raise exception 'too_many_pending'; end if;"`
- A nomination gives no access. It is saved as a waiting, inactive contact until a manager or company admin at your provider approves it. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"values (v.vtenant, v.vclient, v_em, v_nm, v_rel, false, 'pending'"` ; `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"if not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)) then raise exception 'not_authorised'; end if;"`
- Your care team is told: your coordinators, or your provider's managers and company admins when no coordinator is assigned. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"Notify the client's coordinators (or, with none assigned, the tenant's managers)."`
- Approving shares nothing by itself. You choose what to share next, and staff send the login invite. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"Approving opens nothing by itself"`
- A declined nomination stays on your list for 90 days. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"(f.approval_status = 'denied' and f.approved_at > now() - interval '90 days')"`

### Not available
> The message "Sent — your provider will check and approve them" doesn't mean approval is certain. Your provider can decline the nomination, and you then see "Not approved" on the list and an update with the reason. (NEW-participant-family-24)

### Related
- [Choose what a family contact can see when you first sign in](#choose-what-a-family-contact-can-see-when-you-first-sign-in)
- [Stop sharing with a family contact](#stop-sharing-with-a-family-contact)
- [Get a login from your provider](getting-access.md#get-a-login-from-your-provider)

## Check what's shared with you

### What it's for
See whether the participant has given you full access or care updates only. It explains why some
tabs and buttons are missing from your care app.

### Who can do this
- Family contacts that the participant's provider has approved, signed in to the care app. The choice is the participant's, so you can't change it yourself.

### Before you start
- Your provider has approved you as a contact, and you can sign in to the care app.

### Where
| You are | How to get there |
|---|---|
| Family contact, in the care app | Tap the **Family** tag in the top-right corner → **What's shared with you** |

Page: `/m/me`

### Steps
1. Tap the **Family** tag in the top-right corner of the care app. `→ /m/me`
2. Read **What's shared with you**.

### What you see after
- "{name} has given you full access: care notes and visits, budgets, invoices & approvals, requesting services and cancelling visits." — you also see the Budget (or Statements) tab, Documents and Ask for a change.
- "{name} has shared care updates with you: visits, care notes and wellbeing." — your Home screen also says "{name} has shared care updates with you. Budgets, approvals and changes aren't enabled — {name} can grant full access in their Settings."
- Until the participant has chosen, you see visits only. See Not available below.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only care updates are shared with you — ask for full access to do this." | You tried something that needs full access, such as a budget, an invoice, a request or a cancellation. | Ask the participant to choose Full access for you in their Settings. |
| "Nothing to show for this login" | The participant stopped sharing with you, or your provider hasn't approved you yet or has switched your access off. | Ask the participant or their provider. |

### Rules behind it
- With care updates only, the server refuses budgets, statements, invoices, requests, cancellations and changes. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if _full and v.vscope <> 'full' then raise exception 'family_access_care_only'; end if;"`
- Shared documents are open only to full-access contacts. — *Source:* `supabase/migrations/20261002030000_participant_docs_agreement_nomination.sql` · `"if v.vrole = 'family' and v.vscope <> 'full' then"`
- The Budget tab appears only with full access. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"{full && <Tab to="/m/f/budget""`
- Care notes, wellbeing and the plan reach you only after the participant has made the choice. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if not public._mportal_notes_shared(v.vrole, v.vfamily) then return '[]'::jsonb; end if;"` ; `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"return jsonb_build_object('shared', false);"`
- Incident alerts go only to contacts the participant has made the choice for. For the most serious kinds, the care team decides how you are told. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"f.access_scope_set_at is not null"` ; `src/pages/mobile/portal/ClientHome.tsx` · `"for the most serious kinds, the care team decides how you’re told"`
- The Settings line depends only on the access level, and every contact starts at care updates only, so a contact still waiting for the choice sees the care updates wording. — *Source:* `src/pages/mobile/portal/Settings.tsx` · `"has shared care updates with you: visits, care notes and wellbeing."` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"add column if not exists access_scope text not null default 'care'"`

### Not available
> Before the participant has chosen, **What's shared with you** already says "{name} has shared care updates with you: visits, care notes and wellbeing.", but care notes, wellbeing and the plan stay hidden until they choose. Your Notes tab says "Care notes are shared once {name} has chosen what to share with you." (NEW-participant-family-21)

### Related
- [Choose what a family contact can see when you first sign in](#choose-what-a-family-contact-can-see-when-you-first-sign-in)
- [Change what a family contact can see](#change-what-a-family-contact-can-see)
