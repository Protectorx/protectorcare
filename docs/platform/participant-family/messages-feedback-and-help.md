---
title: "Messages, feedback and help"
personas: [participant, family]
roles: []
modules: []
routes: [/m/p/messages, /m/f/messages, /m/p/speak, /m/f/speak, /m/p/help, /m/f/help, /m/me, /client]
sources:
  - src/pages/mobile/portal/ClientMessages.tsx
  - src/pages/mobile/portal/ui.tsx
  - src/pages/mobile/portal/SpeakUp.tsx
  - src/pages/mobile/portal/Help.tsx
  - src/pages/mobile/portal/Settings.tsx
  - src/components/mobile/PortalLayout.tsx
  - src/pages/ClientPortal.tsx
  - src/lib/portal-plan.ts
  - src/lib/mobile-portal.ts
  - src/lib/helpdesk.ts
  - src/hooks/use-helpdesk.ts
  - src/hooks/use-mobile-portal.ts
  - supabase/migrations/20260928150000_mobile_portals.sql
  - supabase/migrations/20261002020200_sub_client_threads.sql
  - supabase/migrations/20261002021200_subcontractor_space_messages.sql
  - supabase/migrations/20260930020100_participant_family_review.sql
  - supabase/migrations/20260718190000_ndis_form_engine_tables.sql
  - supabase/migrations/20260930050000_helpdesk.sql
  - supabase/migrations/20260930050300_sc_provider_review.sql
  - supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql
  - supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql
  - supabase/migrations/20260807104000_shift_not_taken_path.sql
covers: [fp-messages, fp-speak-up, fp-get-help]
gaps: [GAP-074, GAP-085, GAP-086, NEW-participant-family-51, NEW-participant-family-52, NEW-participant-family-53, NEW-participant-family-54]
status: current
last_verified: 444becf
---

# Messages, feedback and help

Participants and their family contacts use these screens in the care app (on a phone, or in a web
browser) to reach their provider: send a message to the coordinator, send a compliment, feedback, a
complaint or an incident report, and ask the care team for help. Everything goes to the participant's
own provider, not to ProtectorCare. The desktop Client Portal and Family Portal have their own message
and chat screens, covered in [The Family Portal and Client Portal on a computer](desktop-portals.md).

On this page, *your coordinator* means the coordinator your provider assigns to you, not a separate
support-coordination business. Messages to your coordinator go to your provider's assigned
coordinators, or to its managers and company admins when none is assigned, never to a support
coordinator from another business (GAP-074).

> Not available: participant and family logins have no help assistant or chatbot. To get help, use
> Messages or Get help from your care team, both described below. (GAP-086)

## Message your coordinator or care team

### What it's for
Send a secure message to your coordinator, or to your provider's care team when no coordinator is
assigned to you. Participants also use it to answer a provider that delivers some of their supports and
has started a conversation with them.

### Who can do this
- Participants with a care app login. If a family contact is waiting for your sharing choice, the app asks for that choice first.
- Family contacts, whether they have full access or care updates only. The **Messages** tab is shown to both.
- Only participants see conversations that another provider started with them.

### Before you start
- If you are a participant and the app opens your family-sharing choice instead of your home screen, make that choice first.

### Where
| You are | How to get there |
|---|---|
| Participant | Bar at the bottom of the screen → **Messages** |
| Family member | Bar at the bottom of the screen → **Messages** |

Page: `/m/p/messages` (participant) · `/m/f/messages` (family)

### Steps
1. Tap **Messages** in the bar at the bottom of the screen.
2. If a row of buttons shows at the top, tap the conversation you want: your coordinator's (**{first name} · coordinator**, or **Care team** when no coordinator is named) or a provider's.
3. Type your message in the box at the bottom.
4. Tap **Send**, or press Enter.

### What you see after
- Your message appears at the bottom of the conversation, with the time it was sent.
- The screen checks for new messages every 5 seconds, so replies show up without you refreshing.
- A conversation with nothing in it yet shows "No messages yet."
- When a provider's conversation has new messages, its button shows how many are new. Opening it marks them as read.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load {what}" | Your messages didn't load. | Check your connection, then tap **Try again**. |
| `message_too_long` | Your message is longer than 4,000 characters. The app shows this code instead of a sentence. | Split it into shorter messages. |
| "This login isn’t linked to a participant or family record." | Your access in the app was stopped or changed while the screen was open. | Phone your provider. |

### Rules behind it
- The first time you send a message, your conversation is set up with the coordinators assigned to you at that moment. If none is assigned, it goes to your provider's managers and company admins instead. Everyone on the conversation is notified of each new message. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"where ca.client_id = v.vclient and ca.is_active and ca.tenant_id = v.vtenant and ca.user_id <> v_uid loop"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"ur.role in ('manager'::app_role, 'company_admin'::app_role) and ur.user_id <> v_uid"`
- The people on your conversation don't change after that first message. A coordinator assigned to you later isn't added, even though the name at the top of the conversation shows who is assigned now. If your coordinator has changed and no one replies, phone your provider. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"v_thread := public._mportal_my_thread(v_uid, v.vclient);"` ; `supabase/migrations/20261002020200_sub_client_threads.sql` · `"'coordinator', public._mportal_coordinator_names(v.vclient)"`
- Each login has its own conversation with the coordinator. A family contact's messages aren't in the participant's conversation, and the participant's aren't in theirs. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"where t.client_id = _client_id and t.created_by = _uid and t.thread_type = 'direct'"`
- A message can be up to 4,000 characters. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"if length(_body) > 4000 then raise exception 'message_too_long'"`
- A conversation shows its latest 200 messages. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"order by sm.created_at desc limit 200"`
- Only a participant can answer a conversation a provider started, and the app has no way for them to start one. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"if v.vrole <> 'participant' then raise exception 'not_a_participant'"`
- Family contacts get the **Messages** tab whatever their sharing choice. The budget tab needs full access. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"<Tab to="/m/f/messages""` ; `src/components/mobile/PortalLayout.tsx` · `"{full && <Tab to="/m/f/budget""`
- A participant whose family sharing choice is still waiting is sent to that choice from every screen except Settings, Updates and feedback. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"["/m/consent", "/m/me", "/m/p/speak", "/m/inbox"].includes(path)"`
- The screen fetches new messages every 5 seconds. — *Source:* `src/hooks/use-mobile-portal.ts` · `"refetchInterval: 5_000"`

### Not available
> A message longer than 4,000 characters shows the code `message_too_long` instead of a sentence, and the
> box doesn't stop you typing more. (NEW-participant-family-51)

> A coordinator assigned to you after your first message isn't added to your conversation, so they don't
> see your messages or get told about them, although the top of the conversation shows their name. If your
> coordinator has changed and nobody replies, phone your provider. (NEW-participant-family-52)

### Related
- [Ask your care team for help](#ask-your-care-team-for-help)
- [Send feedback, a complaint or an incident report](#send-feedback-a-complaint-or-an-incident-report)
- [Chat with the provider's team from the Family Portal](desktop-portals.md#chat-with-the-providers-team-from-the-family-portal)

## Send feedback, a complaint or an incident report

### What it's for
Send a compliment, feedback, a complaint or an incident report straight to your provider's managers.
You can leave your name and email off, and you can keep a complaint to your provider's administrators.

### Who can do this
- Participants, even before they have made their family-sharing choice.
- Family contacts, whether they have full access or care updates only.

### Before you start
- If someone is in danger or hurt right now, call 000 first.
- For an incident, the day it happened must be today or earlier, and within the last year. You can also leave the day out.

### Where
| You are | How to get there |
|---|---|
| Participant | Tap **Participant** at the top right to open **Settings** → **Feedback, complaints or an incident** |
| Family member | Tap **Family** at the top right to open **Settings** → **Feedback, complaints or an incident** |
| Participant on a computer (`/client`) | **Overview** tab → **Report or give feedback** → **Feedback, complaint or incident** |

Page: `/m/p/speak` (participant) · `/m/f/speak` (family)

### Steps
1. Tap **Participant** (or **Family**) at the top right of the screen to open **Settings**. `→ /m/me`
2. Under **Feedback & complaints**, tap **Feedback, complaints or an incident**.
3. Choose **Compliment**, **Feedback**, **Complaint** or **Report an incident**.
4. For an incident, pick the day in **Day it happened (optional)** if you know it.
5. Answer the question above the box, in up to 4,000 characters. The question changes with your choice.
6. To leave your name and email off, tick **Send without my name or email**. An incident report still stays linked to the participant's care record so it can be followed up.
7. For a complaint, to keep it to your provider's administrators, tick **Keep it confidential — only {provider}'s administrators can read it**.
8. Tap **Send**.

### What you see after
- "Sent to {provider}" pops up, and a card replaces the form: "Thank you — sent" for a compliment or feedback, "Complaint lodged" for a complaint, and "Incident report sent" for an incident.
- After a compliment or feedback, the card reads "{provider}'s managers will read it."
- After a complaint, the card reads "{provider} will acknowledge it and work to resolve it. You can also contact the NDIS Quality and Safeguards Commission on 1800 035 544." *The phone number is quoted from the app, for a domain reviewer to confirm (owner decision D8).*
- After an incident report, the card reads "{provider}'s managers have been told. If anyone is in danger now, call 000."
- Your provider's managers and company admins get a notification asking them to review it in their Submissions page.
- Tap **Send another** to send something else.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Tell us what happened." | The box is empty. | Write what happened, then tap **Send**. |
| "Keep it under 4,000 characters." | What you wrote is longer than 4,000 characters. | Shorten it and send again. |
| "The day it happened can’t be in the future." | The day you picked is after today. | Pick today or an earlier day, or leave the day out. |
| "Pick the day it happened — today or earlier, within the last year." | Your provider's server found the day is after today in its time zone, or more than a year ago. | Pick a day within the last year, or leave the day out and give the date in the details. |
| "You’ve sent several reports in the last hour — please call your provider if it’s urgent." | You have sent 10 incident reports with your name in the last hour. | Phone your provider. If someone is in danger, call 000. |
| "This login isn’t linked to a participant or family record." | Your access in the app was stopped or changed. | Phone your provider. |

### Rules behind it
- Everything goes to your own provider, not to ProtectorCare. Compliments, feedback and complaints go into its feedback register. Incident reports go into its queue of submissions for staff to triage, and don't create an incident record on their own. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"insert into public.feedback_submissions (tenant_id, submission_type, name, email, involvement, is_confidential, body)"` ; `supabase/migrations/20260930020100_participant_family_review.sql` · `"Triage it in Submissions."`
- Your provider's managers and company admins are notified. The notification names the kind of report, not you or your coordinator. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"received in the care app"` ; `supabase/migrations/20260930020100_participant_family_review.sql` · `"where p.tenant_id = _tenant and ur.role in ('manager'::app_role, 'company_admin'::app_role) loop"`
- With **Send without my name or email** ticked, your name and email aren't saved with what you send. An incident report still names the participant it is about. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"if not v_anon then"` ; `supabase/migrations/20260930020100_participant_family_review.sql` · `"values (v.vtenant, 'incident', v.vclient, v_email,"`
- A confidential complaint can be read only by your provider's administrators (company admins or platform admins). Managers are still notified that it arrived, but they can't open it. — *Source:* `supabase/migrations/20260718190000_ndis_form_engine_tables.sql` · `"OR public.has_role(auth.uid(),'company_admin'::app_role)"`
- The confidential choice is offered only for a complaint. — *Source:* `src/pages/mobile/portal/SpeakUp.tsx` · `"_confidential: kind === "complaint" && confidential"`
- Up to 10 incident reports sent with your name are accepted in an hour. Reports sent without your name aren't counted. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"if v_recent >= 10 then raise exception 'rate_limited'"`
- The day an incident happened must be no later than today and no more than 366 days ago, by your provider's time zone. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"_incident_date < v_today - 366"`
- The complaint card names the NDIS Quality and Safeguards Commission for every participant, whatever their funding. A domain reviewer is to confirm which body aged-care participants should be pointed to (owner decision D8). — *Source:* `src/pages/mobile/portal/SpeakUp.tsx` · `"You can also contact the NDIS Quality and Safeguards Commission on 1800 035 544."`
- A participant can reach this screen before making their family-sharing choice. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"never stands between a participant and"`

### Not available
> The complaint card names the NDIS Quality and Safeguards Commission for every participant, including
> aged-care participants, whose complaints body may be different. A domain reviewer is to confirm the
> right body for aged care (owner decision D8). (NEW-participant-family-53)

### Related
- [Message your coordinator or care team](#message-your-coordinator-or-care-team)
- [Ask your care team for help](#ask-your-care-team-for-help)

## Ask your care team for help

### What it's for
Ask your provider's care team about the app, invoices or your supports, and follow their replies in one
place. It works only when your provider uses ProtectorCare's Helpdesk.

### Who can do this
- Participants and family contacts, whatever the family sharing choice, when their provider has switched on the Helpdesk.

### Before you start
- Your provider must have switched on its Helpdesk. If it hasn't, the screen says so and there is no **Ask for help** button.
- If you are a participant and the app opens your family-sharing choice first, make that choice.
- To report an incident or make a complaint, use [Send feedback, a complaint or an incident report](#send-feedback-a-complaint-or-an-incident-report) instead.

### Where
| You are | How to get there |
|---|---|
| Participant | Tap **Participant** at the top right to open **Settings** → **Get help from your care team** |
| Family member | Tap **Family** at the top right to open **Settings** → **Get help from your care team** |

Page: `/m/p/help` (participant) · `/m/f/help` (family)

### Steps
1. Tap **Participant** (or **Family**) at the top right of the screen to open **Settings**. `→ /m/me`
2. Under **Help**, tap **Get help from your care team**.
3. Tap **Ask for help**.
4. In **What do you need help with?**, type a short subject of at least 3 characters.
5. Choose a **Topic**.
6. Add more in **Details** if you want to, in up to 5,000 characters.
7. Tap **Send**.
8. To follow up later, tap the request under **Your requests**.
9. Type in the **Reply…** box, then tap **Send**.

### What you see after
- "Request {ref} sent to the helpdesk — {who} notified." The message gives the request's reference and how many of your provider's admins and managers were told. If nobody could be told, it reads "Request {ref} is in the helpdesk queue."
- The request is listed under **Your requests** with its status: "Received", "Being looked at", "Waiting on you", "Resolved" or "Closed".
- Replies from your care team appear in the request, under the sender's name or "Your care team". Each reply also puts "Reply to your request {ref}" in your **Updates**.
- After you reply you see "Reply sent." If the request had been resolved, you see "Reply sent — the request is open again."
- A closed request shows "This request is closed. Ask for help again if you still need it." and has no reply box.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Your provider doesn’t take help requests in the app. Use Messages to reach your care team." | Your provider hasn't switched on the Helpdesk. | Use **Messages** to reach your care team. |
| "Your organisation hasn't switched on the Helpdesk, so requests can't be raised here. Message your manager or care team instead." | Your provider switched the Helpdesk off after the screen opened. | Use **Messages** to reach your care team. |
| "You've raised 20 requests today. Add to one of your open requests instead." | You have raised 20 requests in the last 24 hours. | Open one of your requests and reply there. |
| "Keep the message under 5,000 characters." | Your reply is longer than 5,000 characters. | Shorten it, or send it in parts. |
| "This request is closed. Raise a new one if you still need help." | Your care team closed the request while you had it open. | Go back and tap **Ask for help** to raise a new one. |
| "That request no longer exists or isn't yours." | Your access to the request changed, for example because your family access was stopped. | Phone your provider. |
| "Couldn’t load {what}" | Your requests didn't load. | Check your connection, then tap **Try again**. |

### Rules behind it
- Participant and family requests need the provider's Helpdesk switched on. Without it you can't raise a request or reply to one. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if not v_enabled and r.kind <> 'worker' then raise exception 'helpdesk_not_enabled'"` ; `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"if not v_enabled and t.requester_kind <> 'worker' then raise exception 'helpdesk_not_enabled'"`
- While the Helpdesk is off, the screen hides your earlier requests as well. — *Source:* `src/pages/mobile/portal/Help.tsx` · `"{q.data?.enabled && ("`
- Your request is always given medium priority. Your care team sorts it from there. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if r.kind in ('participant','family') then v_prio := 'medium'; end if;"`
- You can raise up to 20 requests in any 24 hours. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if v_recent >= 20 then raise exception 'too_many_requests'"`
- Your provider's managers, company admins and platform admins are notified, with a link to the request in their Helpdesk. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"v_link := case when v_route = 'helpdesk' then '/helpdesk?ticket='"` ; `supabase/migrations/20260807104000_shift_not_taken_path.sql` · `"and ur.role in ('manager'::app_role, 'company_admin'::app_role, 'platform_admin'::app_role)"`
- The topics offered are General, Care & supports, Invoices & billing, App or login problem, Access & permissions and Other. — *Source:* `src/lib/helpdesk.ts` · `"participant: ["general", "care", "billing", "technical", "access", "other"]"`
- Replying to a resolved request opens it again. A closed request can't take a reply. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"set status = case when status in ('resolved','waiting') then 'open' else status end"` ; `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"if t.status = 'closed' then raise exception 'ticket_closed'"`
- Your care team's internal notes are never shown to you. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"(_include_internal or not m.is_internal)"` ; `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"public._helpdesk_messages_json(t.id, false)"`
- The list shows your 100 most recently active requests and refreshes every 30 seconds. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"order by h.last_activity_at desc limit 100"` ; `src/hooks/use-helpdesk.ts` · `"refetchInterval: 30_000"`

### Not available
> If your provider hasn't switched on its Helpdesk, **Get help from your care team** still shows in Settings, but the screen only says "Your provider doesn’t take help requests in the app. Use Messages to reach your care team." You can't raise a request there, or see earlier ones. Use **Messages** instead. (GAP-085)

> The help request form says "To report an incident or make a complaint, contact your provider directly.", but you can send both from this app with **Feedback, complaints or an incident** in Settings, and they go straight to your provider. (NEW-participant-family-54)

> There is no help assistant or chatbot for participant and family logins, and the help panel that staff use isn't shown to you. If a participant or family login tries to start one, the server refuses with "The help assistant is for people who work in ProtectorCare. For help with your care or services, ask your provider." (GAP-086)

### Related
- [Message your coordinator or care team](#message-your-coordinator-or-care-team)
- [Send feedback, a complaint or an incident report](#send-feedback-a-complaint-or-an-incident-report)
