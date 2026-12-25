---
title: The Family Portal and Client Portal on a computer
personas: [participant, family]
roles: []
modules: []
routes: [/family, /client, /login, /reimbursement, /request-plan-review, /m/p, /m/f, /m/p/messages, /m/p/speak, /whistleblower]
sources:
  - src/pages/FamilyPortal.tsx
  - src/components/family-portal/PortalRequestPanel.tsx
  - src/components/family-portal/FamilyChatWidget.tsx
  - src/components/family-portal/CareAppCard.tsx
  - src/pages/ClientPortal.tsx
  - src/components/ProviderChoicePanel.tsx
  - src/components/MessagingLauncher.tsx
  - src/components/MessagingCenter.tsx
  - src/pages/public/ReimbursementPage.tsx
  - src/pages/public/PlanReviewRequestPage.tsx
  - src/lib/submitForm.ts
  - src/lib/mobile-portal.ts
  - src/lib/portal-plan.ts
  - src/lib/edge-function-error.ts
  - supabase/functions/family-portal-feedback/index.ts
  - supabase/functions/family-portal-data/index.ts
  - supabase/functions/family-portal-chat/index.ts
  - supabase/functions/submit-form/index.ts
  - supabase/migrations/20260928150000_mobile_portals.sql
  - supabase/migrations/20260930020000_participant_family_gaps.sql
  - supabase/migrations/20260805090000_coi_selection_and_fairness.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [fp-desktop-family-extras, fp-client-providers]
gaps: [GAP-074, GAP-084, GAP-086, NEW-participant-family-31, NEW-participant-family-32, NEW-participant-family-61, NEW-participant-family-62, NEW-participant-family-63, NEW-participant-family-64, NEW-participant-family-65, NEW-participant-family-66]
status: current
last_verified: 444becf
---

# The Family Portal and Client Portal on a computer

The Family Portal (`/family`) and the Client Portal (`/client`) are the computer versions of the
participant and family portals. In the Family Portal, a family member sees visits and care plan dates,
rates a completed visit, refers someone new to the provider, makes requests and chats with the
provider's team. In the Client Portal, a participant sees their upcoming support, chooses between the
providers their support coordinator has offered, stops working with a provider, makes requests, and
lodges reimbursement claims and plan reviews. Care notes, budgets, invoices, statements, the service
agreement, shared documents and messages with the coordinator are in the care app, which also works in
a computer's browser: open it with the care app card on the Overview tab. This page doesn't cover
signing in; see [Sign in on a computer](getting-access.md#sign-in-on-a-computer).

Two kinds of coordinator appear on this page. *The coordinator* (with the coordinator app) is the one
your provider assigns to you: requests and messages go to them, or to the provider's managers and
company admins when none is assigned. A *support coordinator* is a separate support-coordination
business that offers you a choice of providers. Requests and messages never reach a support coordinator
from another business (GAP-074).

Some screens name PRTCAS or Protector & Care. [PRTCAS](../_glossary.md#prtcas) is Protector & Care, the
organisation behind ProtectorCare.

> Not available: Participant and family logins have no in-app help assistant (GAP-086). If you are stuck,
> contact your provider.

## See visits and care information in the Family Portal

### What it's for
Check which visits have happened, who came, and what is booked for the coming week. Once the participant
has chosen what to share with you, you also see their care plans' dates and status.

### Who can do this
- Family members whose access the provider has approved and that hasn't expired or been withdrawn, either signed in or using an access token. The server checks this every time the portal loads.

### Before you start
- Sign in with your family login, or have your access token ready.

### Where
| You are | How to get there |
|---|---|
| Family member with a login | Sign in at `/login`. A family login opens the Family Portal. |
| Family member with an access token | Go to `/family` and click **I Have a Token** |

Page: `/family` · Tabs: **Overview**, **Shift History**, **Schedule**, **Care Information** (the tabs have no web address of their own)

### Steps
1. Open the Family Portal. `→ /family`
2. On **Overview**, read the totals: **Completed Shifts**, **Upcoming Shifts** and **Care Plans**. **Next Scheduled Shift** shows the next booked visit.
3. Click **Shift History** to see completed visits: the date, the worker and the times.
4. Click **Schedule** to see the visits booked for the next 7 days, with the worker if one is assigned.
5. Click **Care Information** to see each care plan's type, status and dates.

### What you see after
- Until the participant has chosen what to share with you, **Care Information** says "Care information is shared once {name} has chosen what to share with you." and "Until then you can see visit times." The **Care Plans** total shows a dash.
- With nothing to show, the tabs say "No completed shifts yet", "No upcoming shifts scheduled" or "No care plans uploaded yet".
- If you signed in, **Overview** also has the care app card, with an **Open** button for the care app. Care notes and messages with the coordinator are there.
- **Sign Out** signs you out. If you used an access token, it also removes the token from this browser, so you'll need to paste it again next time.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Invalid or expired token" | Your access isn't active any more, or the portal couldn't be loaded. The page shows this heading even when you signed in with a password. | Click **Try a different token**. If it happens again, see [Fix a login the portal doesn't recognise](getting-access.md#fix-a-login-the-portal-doesnt-recognise). |

### Rules behind it
- Every load checks that your access is active, approved and not expired, whether you signed in or used a token. — *Source:* `supabase/functions/family-portal-data/index.ts` · `".is("revoked_at", null).eq("approval_status", "approved")"` ; `supabase/migrations/20260930020100_participant_family_review.sql` · `"and coalesce(fpu.approval_status, 'approved') = 'approved'"`
- **Shift History** shows the last 30 completed visits, with the date, times and worker only. The worker's notes are never sent to the Family Portal. — *Source:* `supabase/functions/family-portal-data/index.ts` · `".limit(30);"` ; `supabase/functions/family-portal-data/index.ts` · `"Select only the"`
- **Schedule** shows booked visits from today to 7 days ahead. — *Source:* `supabase/functions/family-portal-data/index.ts` · `"const nextWeek = new Date(Date.now() + 7 * 86_400_000)"`
- Care plans are sent only after the participant has made their sharing choice, and then only their type, status and dates (at most 5), never the plan's notes. — *Source:* `supabase/functions/family-portal-data/index.ts` · `"const shared = !!familyUser.access_scope_set_at;"` ; `supabase/functions/family-portal-data/index.ts` · `"free-text clinical content — dropped."`
- An access token is kept in this browser until you click **Sign Out**. — *Source:* `src/pages/FamilyPortal.tsx` · `"localStorage.setItem(TOKEN_KEY, t);"` ; `src/pages/FamilyPortal.tsx` · `"localStorage.removeItem(TOKEN_KEY);"`

### Related
- [Open the Family Portal with an access token](getting-access.md#open-the-family-portal-with-an-access-token)
- [Check what's shared with you](sharing-with-family.md#check-whats-shared-with-you)
- [Give feedback on a completed visit](#give-feedback-on-a-completed-visit)

## Give feedback on a completed visit

### What it's for
Tell the provider whether a completed visit went as expected. Choose **Yes** or **Issue** and add a
comment if you like.

### Who can do this
- Family members using the Family Portal, signed in or with an access token. The server checks the access the same way as when the portal loads.

### Before you start
- At least one visit has been completed. Until then the tab says "No completed shifts to provide feedback on yet."

### Where
| You are | How to get there |
|---|---|
| Family member | Open the Family Portal at `/family` → **Feedback** tab |

Page: `/family` · Tab: **Feedback**

### Steps
1. Open the Family Portal and click **Feedback**. `→ /family`
2. Under **Submit Feedback**, choose the visit in **Select Shift**.
3. Under **Was support delivered as expected?**, click **Yes** or **Issue**. **Yes** is selected to start with.
4. Type a **Comment** if you want to say more.
5. Click **Submit Feedback**.

### What you see after
- "Feedback submitted. Thank you!" — your rating is saved against the visit, and the provider's team can see it with the participant's family portal feedback.
- **Past Feedback** lists your feedback, newest first. A new entry appears there after you reload the page.
- An **Issue** is also added to the provider's activity log. See Not available below.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No completed shifts to provide feedback on yet." | No visit has been completed yet. | Come back after a visit. |
| "Edge Function returned a non-2xx status code" | The feedback wasn't saved. Your access may have ended, or the server couldn't save it. The message doesn't say which. | Reload the page and try again. If it keeps failing, contact the provider. |

### Rules behind it
- A rating is either *positive* (**Yes**) or *issue* (**Issue**). — *Source:* `supabase/functions/family-portal-feedback/index.ts` · `"!["positive", "issue"].includes(rating)"`
- An Issue rating adds a note to the provider's activity log. — *Source:* `supabase/functions/family-portal-feedback/index.ts` · `"entity_type: "family_feedback","`
- **Past Feedback** shows your own last 20 entries. — *Source:* `supabase/functions/family-portal-data/index.ts` · `".eq("portal_user_id", familyUser.id)"`
- The provider's staff read the feedback for the participant on their side of ProtectorCare. — *Source:* `src/components/client-management/FamilyPortalTab.tsx` · `"from("family_portal_feedback")"`
- Saving shows a message but doesn't reload the list. — *Source:* `src/pages/FamilyPortal.tsx` · `"onSuccess: () => toast.success("Feedback submitted. Thank you!"),"`

### Not available
> An **Issue** rating sends nobody an alert, so nobody at the provider is told straight away. If something
> is urgent or unsafe, phone the provider. (NEW-participant-family-64)

> When saving fails, the message is always "Edge Function returned a non-2xx status code", whatever the
> reason. (NEW-participant-family-61)

### Related
- [See visits and care information in the Family Portal](#see-visits-and-care-information-in-the-family-portal)
- [Refer someone new to the provider](#refer-someone-new-to-the-provider)

## Refer someone new to the provider

### What it's for
Pass on the details of someone who could use the provider's NDIS or aged-care services. The provider's
team follows it up.

### Who can do this
- Family members using the Family Portal, signed in or with an access token.

### Before you start
- Have the person's full name. Their phone number and address are optional.

### Where
| You are | How to get there |
|---|---|
| Family member | Open the Family Portal at `/family` → **Referrals** tab |

Page: `/family` · Tab: **Referrals**

### Steps
1. Open the Family Portal and click **Referrals**. `→ /family`
2. Under **Refer a New Client**, choose **NDIS** or **Aged Care** in **Care Type**.
3. Type the person's **Full Name**.
4. Add their **Phone**, **Address** and any **Notes** if you have them.
5. Click **Submit Referral**.

### What you see after
- "Referral submitted! The team will follow up." — the referral goes to the provider's team as a new client referral, and the form is cleared.
- Under the button: "Your referral has been received. Our team will be in touch."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | The referral wasn't saved. The name may be shorter than 2 characters, your access may have ended, or the server couldn't save it. | Check the full name, reload the page and try again. If it keeps failing, give the details to the provider another way. |

### Rules behind it
- **Submit Referral** stays greyed out until **Full Name** has something in it, and the server refuses a name shorter than 2 characters. — *Source:* `src/pages/FamilyPortal.tsx` · `"disabled={!form.name.trim() || submitReferral.isPending}"` ; `supabase/functions/family-portal-feedback/index.ts` · `"referral.name.trim().length < 2"`
- The referral is saved in the participant's provider's organisation as a client referral from family, waiting for follow-up. — *Source:* `supabase/functions/family-portal-feedback/index.ts` · `"referral_type: "client","` ; `supabase/functions/family-portal-feedback/index.ts` · `"source: "family","`

### Not available
> When a referral isn't saved, the message is always "Edge Function returned a non-2xx status code", so
> you can't tell a short name from ended access or a server problem. (NEW-participant-family-61)

### Related
- [Give feedback on a completed visit](#give-feedback-on-a-completed-visit)

## Chat with the provider's team from the Family Portal

### What it's for
Send a message to the provider's team from the Family Portal and read their replies in the same window.

### Who can do this
- Family members using the Family Portal, signed in or with an access token. Each family contact has their own chat. Other family contacts can't read it. The provider's team reads and answers it, if the provider uses Live Chat (see Not available below).

### Before you start
There is nothing to set up. The chat button is on every tab of the Family Portal.

### Where
| You are | How to get there |
|---|---|
| Family member | Open the Family Portal at `/family` → the round chat button in the bottom-right corner (**Open support chat**) |

Page: `/family`

### Steps
1. Open the Family Portal. `→ /family`
2. Click the round chat button in the bottom-right corner (**Open support chat**). The **Support Chat** window opens.
3. Type your message in **Type a message…**.
4. Press Enter, or click the send button.
5. Leave the window open to see replies. Click **Close chat** to close it.

### What you see after
- Your message appears on the right. The first message starts the conversation.
- The window checks for replies every 5 seconds while it is open. Replies appear on the left.
- When you come back to the portal later, your earlier messages are shown again, unless the provider's team has ended the chat. Then your next message starts a new one.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | The message wasn't sent. It may be longer than 2,000 characters, the provider's team may have ended the chat, or your access may have ended. Your text is put back in the box. | If the message is long, shorten it. Otherwise reload the page and send it again: if the chat had ended, this starts a new one. |

### Rules behind it
- Opening the window doesn't start a conversation. Your first message does. — *Source:* `supabase/functions/family-portal-chat/index.ts` · `"create the session on the FIRST message"`
- A message can be up to 2,000 characters. — *Source:* `supabase/functions/family-portal-chat/index.ts` · `"const MAX_MSG_LEN = 2000;"`
- Once the provider's team ends a chat, it takes no more messages. — *Source:* `supabase/functions/family-portal-chat/index.ts` · `"This chat has ended"`
- A chat belongs to the family contact who started it: other family contacts can't open it, but the provider's staff read it. — *Source:* `supabase/functions/family-portal-chat/index.ts` · `"if (!data || data.family_user_id !== familyUser.id) return null;"`
- The provider's staff answer in their Live Chat inbox, which only opens for providers using the Live Chat module. — *Source:* `supabase/functions/family-portal-chat/index.ts` · `"Staff answer from the Live Chat inbox (/live-chat)."` ; `src/App.tsx` · `"<Route path="/live-chat" element={<ModuleRoute moduleId="live-chat">"`
- The window asks for new replies every 5 seconds while it is open. — *Source:* `src/components/family-portal/FamilyChatWidget.tsx` · `"}, 5000);"`

### Not available
> Your messages reach the provider's team only if the provider uses ProtectorCare's Live Chat. The chat button appears whether or not they do, and nothing tells you when nobody can see your messages. If you get no reply, contact the provider another way. (GAP-084)

> When the provider's team ends the chat while your window is open, the window doesn't say so. Your next message fails with "Edge Function returned a non-2xx status code" until you reload the page, which starts a new chat. (NEW-participant-family-65, NEW-participant-family-61)

### Related
- [Make a request from the Family Portal or Client Portal](#make-a-request-from-the-family-portal-or-client-portal)

## Make a request from the Family Portal or Client Portal

### What it's for
Ask for an extra visit, more hours each week, or a change to the participant's details. Extra visits go
to the coordinator for approval; other changes go to the care team.

### Who can do this
- Participants, signed in to the Client Portal.
- Family members signed in to the Family Portal whom the participant has given full access. With care updates only, or with an access token, you can't make requests. The server refuses requests from anyone else.

### Before you start
- Sign in. The **Requests** tab isn't shown when you use an access token.
- An extra visit needs a service funded in the plan that still has money left, on a day from tomorrow on.

### Where
| You are | How to get there |
|---|---|
| Participant | Sign in at `/login` → Client Portal → **Requests** tab |
| Family member with full access | Sign in at `/login` → Family Portal → **Requests** tab |

Page: `/client` or `/family` · Tab: **Requests**

### Steps
1. Open the Client Portal (participants) or the Family Portal (family) and click **Requests**.
2. Under **Make a request**, choose an option in **What do you need?**: **An extra visit**, **More hours each week** or **Update details**.
3. For an extra visit, pick the service in **Service (funded in the plan)**, then set **Day**, **From** and **To**.
4. For more hours, type the number in **Extra hours per week**.
5. For a change of details, describe it in **What should change?**. For the other options, add anything else in **Anything we should know? (optional)**.
6. Click **Send request**.

### What you see after
- "Request sent to the coordinator for approval." — for an extra visit. When the coordinator approves it in their coordinator app, the visit is booked and offered to a suitable worker automatically.
- "Sent — the care team will review it." — for more hours or a change of details.
- **Where your requests are up to** lists your last 5 extra visits from the past 60 days (**Awaiting approval**, **Approved**, **Worker matched**, **Not approved**, **Cancelled**) and changes (**With the team**, **Approved**, **Done**, **Not approved**). A reply from the team shows under the request.
- The participant's coordinators get a notification. If no coordinator is assigned, the provider's managers and company admins get it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{name} has shared care updates with you. Requesting services or changes needs full access, which they can give you in their Settings." | The participant has given you care updates only. | Ask the participant to give you full access. |
| "Requests are available once your login is linked to your care record — contact your provider." | Your login isn't linked to a participant or family record. | Contact your provider. |
| "No funded services have money left right now — message the coordinator to talk about options." | No service in the plan has money left, so an extra visit can't be requested. | Message the coordinator from the care app. |
| "Pick a service first." | No service was chosen. | Pick one in **Service (funded in the plan)**. |
| "Pick a day." | No day was chosen for the extra visit. | Set **Day**. |
| "Pick a day from tomorrow on." | The day is today or earlier. | Choose tomorrow or a later day. |
| "Check the times — the finish must be after the start." | **To** isn't after **From**. | Fix the times. |
| "That service isn’t funded in the plan — pick one from the list." | The service is no longer funded, or has no money left. | Reload the page and pick another service. |
| "Tell us what should change." | **What should change?** is empty. | Describe the change. |
| "Enter the extra hours per week (1–80)." | The number of hours is missing, or isn't between 1 and 80. | Type a number from 1 to 80. |
| "Keep it under 1,000 characters." | The note is too long. | Shorten it. |
| "Couldn’t load your requests" | The tab couldn't check your access. The reason is shown underneath. | Click **Try again**. |

### Rules behind it
- Family members need full access to make a request. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if _full and v.vscope <> 'full' then raise exception 'family_access_care_only'; end if;"`
- Only services funded in the plan that have money left can be requested. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"coalesce(fb.allocated_amount, 0) - coalesce(fb.spent_amount, 0) - coalesce(fb.committed_amount, 0) > 0"`
- An extra visit must be on a later day than today, in the provider's time zone, and finish after it starts. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if _date is null or _date <= v_today then raise exception 'date_must_be_future'; end if;"`
- Extra hours must be more than 0 and no more than 80 a week, and a change of details needs a description. — *Source:* `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"if _kind = 'additional_hours' and (_hours is null or _hours <= 0 or _hours > 80) then raise exception 'invalid_hours'; end if;"`
- When the coordinator approves an extra visit, the visit is booked and offered to a suitable worker straight away. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"v_emp := public._mportal_offer_next(v_shift, auth.uid());"`
- The participant's active coordinators are notified. If there are none, the provider's managers and company admins are. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"for r in select distinct ca.user_id from public.coordinator_assignments ca"`
- The list shows the last 5 extra-visit requests from the past 60 days and the last 20 changes. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"and pr.created_at > now() - interval '60 days'"` ; `supabase/migrations/20260930020000_participant_family_gaps.sql` · `"order by pr.created_at desc limit 20) r), '[]'::jsonb);"`
- In the Family Portal, the **Requests** tab is shown only to signed-in family members. — *Source:* `src/pages/FamilyPortal.tsx` · `"<TabsTrigger value="requests""`

### Not available
> If the provider approves an extra visit on its office screens instead of the coordinator app, no visit
> is booked and no worker is offered it: the request stays at **Approved** until the provider arranges a
> worker by hand. Decisions made on the office screens, and decisions on changes, add no reply under the
> request. If a request doesn't move, message the coordinator from the care app.
> (NEW-participant-family-31, NEW-participant-family-32)

### Related
- [Request an extra visit](visits-and-requests.md#request-an-extra-visit)
- [Check what's shared with you](sharing-with-family.md#check-whats-shared-with-you)
- [Change what a family contact can see](sharing-with-family.md#change-what-a-family-contact-can-see)

## See your upcoming support and care plans in the Client Portal

### What it's for
Check your next visits and your care plans, and open the care app for everything else. This is the
first thing you see when you sign in to the Client Portal.

### Who can do this
- Participants signed in to the Client Portal. Your login is linked to your record when the portal opens.

### Before you start
- Sign in with the login your provider set up for you.

### Where
| You are | How to get there |
|---|---|
| Participant | Sign in at `/login`. A participant login opens the Client Portal. |

Page: `/client` · Tab: **Overview**

### Steps
1. Open the Client Portal. `→ /client`
2. On **Overview**, read **Upcoming support** for your next booked visits.
3. Read **Care plans** for each plan's type, dates and status.
4. To see care notes, your budget or statements, or to message your coordinator, click **Open** on **Your care app**. `→ /m/p`

### What you see after
- **Upcoming support** lists up to 20 booked visits from today, with the date, times and status. If there are none, it says "No upcoming shifts scheduled."
- **Care plans** shows up to 5 plans. It is hidden when you have none.
- **Report or give feedback** has **Feedback, complaint or incident**, which opens the care app's form, and **Whistleblower disclosure**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Can't load your portal" | Your login isn't linked to a participant record, or the portal couldn't load. The reason is shown underneath. | See [Fix a login the portal doesn't recognise](getting-access.md#fix-a-login-the-portal-doesnt-recognise). |
| "No conversations yet" | The round **Messages** button in the bottom-right corner opens **Secure Messages**, but it doesn't connect participant logins to anyone: it shows no conversations, and **Create** says "Select at least one participant". | Click **Open** on **Your care app**, then **Messages** (`/m/p/messages`). |

### Rules behind it
- **Upcoming support** shows visits that are booked or approved, from today on, at most 20. — *Source:* `src/pages/ClientPortal.tsx` · `".in("status", ["scheduled", "approved"])"`
- The **Messages** panel lists conversations only for logins that belong to an organisation, and portal logins don't. — *Source:* `src/hooks/use-secure-messaging.ts` · `"if (!tenantId || !user?.id) return [];"` ; `supabase/functions/portal-invite/index.ts` · `"Do NOT set profiles.tenant_id for portal users."`
- The care app works in a computer's browser as well as on a phone. — *Source:* `src/components/family-portal/CareAppCard.tsx` · `"It works in any browser, phone or"`

### Not available
> The round **Messages** button in the Client Portal doesn't work for participant logins: it never shows a
> conversation and can't start one. Use **Messages** in the care app instead.
> (NEW-participant-family-62)

### Related
- [Sign in on a computer](getting-access.md#sign-in-on-a-computer)
- [Choose a provider your coordinator has offered](#choose-a-provider-your-coordinator-has-offered)

## Choose a provider your coordinator has offered

### What it's for
Pick the provider you want from the options your support coordinator has offered you. Your choice is
saved as yours, so it is clear that you made it freely.

### Who can do this
- Participants, signed in to the Client Portal. You see only the options offered to you.

### Before you start
- Your support coordinator has offered you options. Until then, **Choose your provider** isn't shown.
- Talk to your coordinator first if you aren't sure. You can choose only once for each set of options.

### Where
| You are | How to get there |
|---|---|
| Participant | Sign in at `/login` → Client Portal → **Overview** tab → **Choose your provider** |

Page: `/client` · Tab: **Overview**

### Steps
1. Open the Client Portal. `→ /client`
2. On **Overview**, find **Choose your provider**. Each set of options shows the support it is for, and when and by whom it was offered.
3. Read the options. **Includes a provider related to Protector & Care** marks a set with a provider related to Protector & Care (PRTCAS, the organisation behind ProtectorCare). You are free to choose any option.
4. Click **Choose** next to the provider you want. There is no confirmation step.

### What you see after
- "Your choice has been recorded." — the choice moves to **Your past choices**, marked **You chose this here**.
- Your support coordinator can see which provider you chose.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "a choice is already recorded for this recommendation" | A choice was already made for this set of options, by you or recorded by your coordinator. | A choice can't be changed. Ask your coordinator for a new set of options. |
| "that provider was not one of the options offered to the participant" | The options changed after the page loaded. | Reload the page and choose again. |
| "not authorised for this recommendation" | These options aren't for your record. | Contact your coordinator. |
| "Couldn't load your provider options: {reason}" | The options couldn't be loaded. | Reload the page. If it keeps happening, contact your coordinator. |

### Rules behind it
- A support coordinator must offer at least 3 different providers. — *Source:* `supabase/migrations/20260805091000_sc_affiliation_server_authoritative.sql` · `"IF jsonb_array_length(NEW.options) < 3 THEN RAISE EXCEPTION 'recommendation_needs_at_least_3_options'; END IF;"`
- You see only the options offered to you. — *Source:* `supabase/migrations/20260805090000_coi_selection_and_fairness.sql` · `"WHERE c.user_id = auth.uid() AND c.deleted_at IS NULL"`
- You can choose only a provider that was offered, and only once. A different choice needs a new set of options. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"RAISE EXCEPTION 'a choice is already recorded for this recommendation';"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"Changing one is a new recommendation, not an edit"`
- A choice you make here is saved as made by you in the portal, and written to the audit log. Choosing a provider related to Protector & Care also records that you were told so. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"WHEN v_is_participant THEN 'participant_portal'"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"'affiliated_provider_selected'"`
- Your support coordinator's firm sees which provider you chose. — *Source:* `supabase/migrations/20260805092000_sc_recommendations_include_options.sql` · `"and which provider the participant chose."`

### Related
- [Stop working with a provider or coordinator](#stop-working-with-a-provider-or-coordinator)

## Stop working with a provider or coordinator

### What it's for
End your relationship with a provider, plan manager or support coordinator from the Client Portal. They
stop being engaged with you straight away.

### Who can do this
- Participants, signed in to the Client Portal. The server accepts only you, or a manager or admin of your provider.

### Before you start
- Check the name in **Your providers & coordinators**. This list shows only the businesses currently engaged with you.

### Where
| You are | How to get there |
|---|---|
| Participant | Sign in at `/login` → Client Portal → **Overview** tab → **Your providers & coordinators** |

Page: `/client` · Tab: **Overview**

### Steps
1. Open the Client Portal. `→ /client`
2. On **Overview**, find the business in **Your providers & coordinators**.
3. Click **Stop working with** on its row.
4. Read the message, then click **Yes, stop working with them**. Click **Keep them** to change your mind.

### What you see after
- "Done — they can no longer see you or your details." — the business is removed from the list.
- Your other providers aren't affected.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Managed by PRTCAS" | Shown on a row instead of **Stop working with**. That provider's arrangement isn't linked to a business you can end here. | Contact your provider or support coordinator. |
| "No providers or coordinators are currently engaged." | No business is engaged with you at the moment. | Nothing to do. |
| "We couldn't identify your record" | The portal couldn't find your participant record. | Reload the page. If it keeps happening, contact your provider. |
| `not_authorised` | The server didn't accept the request from your login. | Contact your provider. |

### Rules behind it
- Stopping ends the business's active plan-management or support-coordination engagement with you, and its provider allocation if it is a provider. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"-- Model B — PM/SC engagement."` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"-- Model A — provider allocation (only if this entity is a delivery provider)."`
- Only you, or a manager, company admin or platform admin of your provider, can do this. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_is_participant := (v_client.user_id IS NOT DISTINCT FROM v_uid);"`
- Each one is written to the audit log. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"'subcontractor_disengaged'"`
- The list shows only active engagements and allocations. A provider allocation with no linked business shows **Managed by PRTCAS** and no button. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"WHERE pe.participant_id = v_pid AND pe.status = 'active'"` ; `src/pages/ClientPortal.tsx` · `"<span className="text-xs text-muted-foreground shrink-0">Managed by PRTCAS</span>"`

### Related
- [Choose a provider your coordinator has offered](#choose-a-provider-your-coordinator-has-offered)
- [Stop sharing with a family contact](sharing-with-family.md#stop-sharing-with-a-family-contact)

## Lodge a reimbursement claim or plan review and see where it's up to

### What it's for
Claim back an expense, or ask for a plan review or reassessment, and then follow each one in the Client
Portal.

### Who can do this
- Participants, signed in to the Client Portal. The forms themselves are open to anyone. What you lodge while signed in is linked to your record and shown in the Client Portal.

### Before you start
- Stay signed in while you fill in the form, so it is linked to your record.
- For a claim, have the receipt or tax invoice ready, if you have one, as a PDF or an image under 10MB.

### Where
| You are | How to get there |
|---|---|
| Participant | Sign in at `/login` → Client Portal → **Overview** tab → **Claims & plan review** |
| Participant, checking progress | Client Portal → **Claims & reviews** tab |

Page: `/client` · Tabs: **Overview**, **Claims & reviews**

### Steps
1. Open the Client Portal. `→ /client`
2. For a claim, on **Overview**, in **Claims & plan review**, click **Submit a reimbursement claim**. `→ /reimbursement`
3. For a plan review, click **Apply for a plan review** there instead. `→ /request-plan-review`
4. Fill in the form. For a claim, fill in **Your name**, **Amount (AUD)** and **What was it for?**, and attach the receipt in **Receipt or tax invoice** if you have it. For a plan review, fill in **Your name** and **What's changed / why do you need a review?**, and attach any report in **Supporting document (optional)**.
5. Click **Submit claim** for a claim, or **Submit reassessment request** for a plan review.
6. Go back to the Client Portal and click **Claims & reviews**. `→ /client`

### What you see after
- "Claim received" or "Request received" — the form is sent. **Back to home** goes to the public home page, not the Client Portal.
- **Your claims & plan reviews** lists each one, newest first, with the date lodged and its status.
- Under an attachment, you see "Attachment received", "Attachment being checked", "Attachment blocked by security scan" or "Attachment couldn't be checked — your provider will follow up".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "You haven't lodged anything yet." | Nothing linked to your record has been lodged. A claim lodged while you were signed out isn't linked to you, and a plan review is linked only if its NDIS number matched a record PRTCAS holds. | Sign in and lodge it again, or tell your provider about it. |
| "Please add a few details before sending." | **What was it for?** or **What's changed / why do you need a review?** is empty. | Fill it in and submit again. |
| "Attach a PDF or an image (JPG/PNG) of the receipt or invoice." | The receipt isn't a PDF or an image. | Attach a PDF, JPG or PNG. |
| "That file is over 10MB — please attach a smaller copy." | The file is too big. | Attach a smaller copy. |
| "You've sent a few messages recently. Please wait a little while and try again." | Too many forms have been sent from your connection in the last hour. | Wait, then try again. |

### Rules behind it
- A claim or plan review lodged while you are signed in is linked to your record. Signed out, only a plan review can be linked, when its NDIS number matches a participant record PRTCAS holds. — *Source:* `supabase/functions/submit-form/index.ts` · `"(1) a logged-in participant submitting from their portal"` ; `supabase/functions/submit-form/index.ts` · `"(2) a public submission that carries a matching NDIS"`
- These forms are filed with PRTCAS, the organisation behind ProtectorCare, whoever your provider is. If PRTCAS isn't your provider, tell your provider you have lodged one. — *Source:* `supabase/functions/submit-form/index.ts` · `"every other form goes to the canonical PRTCAS platform tenant."`
- A claim is recorded for review. No payment is started when you lodge it. — *Source:* `supabase/functions/submit-form/index.ts` · `"No payment is initiated here."`
- **Claims & reviews** lists the reimbursement claims and plan-review requests linked to your record. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"WHERE fs.form_type='plan_review' AND fs.participant_id = v_client_id"`
- Forms are limited per connection each hour. — *Source:* `supabase/functions/submit-form/index.ts` · `"if ((count ?? 0) >= RATE_LIMIT_PER_HOUR) return json({ error: "rate_limited" }, 429);"`

### Not available
> **Claims & reviews** says "Your provider reviews each one.", but these forms are filed with PRTCAS
> whoever your provider is. If PRTCAS isn't your provider, tell your provider you have lodged a claim or
> asked for a plan review. (NEW-participant-family-63)

> After you send a form, the only link on the confirmation screen is **Back to home**, which opens the
> public home page. To get back to the Client Portal, sign in again at `/login` or go to `/client`.
> (NEW-participant-family-66)

### Related
- [See your upcoming support and care plans in the Client Portal](#see-your-upcoming-support-and-care-plans-in-the-client-portal)
