---
title: Helpdesk and worker support
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [helpdesk, live-chat]
routes: [/helpdesk, /support-requests, /live-chat]
sources:
  - src/pages/Helpdesk.tsx
  - src/lib/helpdesk.ts
  - src/hooks/use-helpdesk.ts
  - src/pages/SupportRequests.tsx
  - src/components/AppSidebar.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/components/ProtectedRoute.tsx
  - src/components/QueryError.tsx
  - src/components/NotificationCenter.tsx
  - src/components/family-portal/FamilyChatWidget.tsx
  - src/pages/LiveChat.tsx
  - src/App.tsx
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
  - supabase/migrations/20260930050000_helpdesk.sql
  - supabase/migrations/20260930050300_sc_provider_review.sql
  - supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql
  - supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql
covers: [HD-01, HD-02, HD-03]
gaps: [GAP-016, GAP-084, GAP-085, NEW-staff-admin-operations-71, NEW-staff-admin-operations-73, NEW-staff-admin-operations-74]
status: current
last_verified: 444becf
---

# Helpdesk and worker support

Workers, participants and family members can ask your office for help from their own app, and you
can log a phone call, email or visit for them. Where those requests land depends on whether your
organisation has switched on the Helpdesk module:

| Your organisation | Workers' requests go to | Participants' and families' requests |
|---|---|---|
| Helpdesk switched on | The Helpdesk (`/helpdesk`) | The Helpdesk |
| Helpdesk switched off | Worker support (`/support-requests`) | Can't be raised in the app (GAP-085) |

The Helpdesk is the full desk: replies, internal notes, status, priority, category, an owner for each
request and first-reply targets. Worker support is a smaller page for organisations without the
Helpdesk: you can reply to a worker and mark the request resolved, and nothing else. Both pages are for
managers, company admins and platform admins.

## Log a request on someone's behalf

### What it's for
Record a request that came in by phone, email or in person, so it sits in the Helpdesk queue with the
others. If the person has a login, they can follow it and your replies in their own app.

### Who can do this
- Managers, company admins and platform admins of your organisation. The page is gated to those roles and to the Helpdesk module, and the server checks both again. External auditors can't log requests.

### Before you start
- The **Helpdesk** module must be switched on for your organisation.
- Know who the request is for: a participant, a family member, a worker, or your own team.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Operations** → **Helpdesk** |
| Manager | There's no sidebar link. Press Ctrl+K (Cmd+K on a Mac), then choose **Helpdesk** under **Navigation** (GAP-016). |

Page: `/helpdesk`

### Steps
1. Open the Helpdesk: company admins from the sidebar under **Operations**; managers with Ctrl+K (Cmd+K on a Mac), then **Helpdesk** under **Navigation**. `→ /helpdesk`
2. Click **+ Log a request**.
3. Under **Who is it for?**, choose **Participant / client**, **Family member**, **Worker** or **Internal (staff)**.
4. Under **How did it come in?**, choose **Phone**, **Email** or **In person**.
5. In **Find the person**, type part of their name, then click them in the list. Skip this for **Internal (staff)**.
6. Type a **Subject** of at least 3 characters.
7. Type what they asked for in **Details**.
8. If needed, change the category (it starts at **General**) and the priority (it starts at **Medium**).
9. Click **Log request**.

### What you see after
- "Logged {ref} — they can follow it in their portal." — the request is in the queue as **Open** and unassigned. The person sees it, and every reply you send, in their own app.
- "Logged {ref} — they have no login, so keep them updated directly." — the request is in the queue, but no app shows it to the person. Phone or email them yourself, and record what you told them on the request.
- In **Find the person**, each name shows **has a login** or **no login**, so you know before you log it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That person isn't in this organisation." | The person was removed from your organisation after the list loaded. | Close the box, open **+ Log a request** again and choose someone in the list. |
| "No one matches." | No name contains what you typed. | Type less of the name, or check the spelling. |
| "Couldn't load people: {reason}" | The list of people didn't load. | Close the box and try again. |
| "{module} is not switched on" | The Helpdesk module is off for your organisation. | An admin switches it on with **Open Modules**. |
| "Your organisation hasn't switched on the Helpdesk, so requests can't be raised here. Message your manager or care team instead." | The Helpdesk was switched off while you had the page open. | Ask an admin to switch the Helpdesk back on. |

### Rules behind it
- Only managers, company admins and platform admins of your organisation can use the Helpdesk; auditors are refused. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"if public.current_user_is_auditor() or not public.is_tenant_staff(v_uid) then"` ; `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"OR public.has_role(_uid,'company_admin'::app_role)"`
- Every Helpdesk action is refused while the Helpdesk module is switched off. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"if not public._helpdesk_enabled(v_tenant) then raise exception 'helpdesk_not_enabled'"`
- **Log request** stays greyed out until the subject has at least 3 characters and you've picked a person (not needed for **Internal (staff)**). — *Source:* `src/pages/Helpdesk.tsx` · `"const ready = subject.trim().length >= 3 && (kind === "staff" || !!who);"`
- **Find the person** shows at most 50 people whose name contains what you typed. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"order by full_name limit 50"`
- A family member's login sees the request only while their family portal access is active, approved and not expired. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"A family contact's login only sees the ticket while their portal access is valid."`
- With **Internal (staff)**, you are recorded as the person who asked. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"elsif _requester_kind = 'staff' then"`
- Each request gets a reference made of HD- and six digits. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"select 'HD-' || lpad(_no::text, 6, '0')"`
- Logging a request is recorded in your organisation's audit log. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"'helpdesk_ticket_logged'"`

### Related
- Guide `log-helpdesk-request` (the hand-written in-app guide for this task)
- [Reply to, assign and resolve a helpdesk request](#reply-to-assign-and-resolve-a-helpdesk-request)

## Reply to, assign and resolve a helpdesk request

### What it's for
Answer a support request, keep notes for your team, and set who owns it, how urgent it is and when
it's done. The person who asked follows the status and your replies in their own app.

### Who can do this
- Managers, company admins and platform admins of your organisation, while the Helpdesk module is on. The page is gated to those roles and the module, and every read and change is checked again on the server. External auditors can't use it.

### Before you start
- The **Helpdesk** module must be switched on for your organisation.
- A closed request can't be changed or answered, so check its status first.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Operations** → **Helpdesk** |
| Manager | There's no sidebar link. Press Ctrl+K (Cmd+K on a Mac), then choose **Helpdesk** under **Navigation** (GAP-016). |
| Anyone told about a new request | Open **Notifications** and click the "New helpdesk request" notification. It opens that request. |

Page: `/helpdesk`

### Steps
1. Open the Helpdesk: company admins from the sidebar under **Operations**; managers with Ctrl+K (Cmd+K on a Mac), then **Helpdesk** under **Navigation**. `→ /helpdesk`
2. Choose a filter above the list (**Active**, **Open**, **In progress**, **Waiting**, **Resolved**, **Closed** or **All**), or switch on **Assigned to me**.
3. Click a request in the list to open it.
4. Read the request and the conversation under it.
5. Type your answer in the box at the bottom, then click **Send reply**.
6. To write something only your team sees, switch on **Internal note**, type it, then click **Add note**.
7. Change **Status**, **Priority**, **Category** or **Assigned to** as needed. Each change saves straight away.
8. When the request is sorted, click **Mark resolved**.

### What you see after
- "Reply sent — the requester has been notified." — your reply shows in the conversation, and the person gets a notification and sees the reply in their app.
- "Reply saved, but the requester has no login to see it. Contact them directly." — the person has no login, or their access has ended. The reply stays on the request as a record of what you told them.
- "Internal note added — the requester can't see it." — the note shows with an **Internal** tag, for your team only.
- "Request updated." — after you change **Status**, **Priority**, **Category** or **Assigned to**. A status change or a new owner also adds a line to the conversation that only your team sees.
- Someone you assign gets the notification "Helpdesk request assigned to you". When you set a request to **Resolved** or **Closed**, the person who asked is notified "Your request {ref} is {status}", if they have a login that still works.
- The person who asked sees **Open** as **Received**, **In progress** as **Being looked at**, and **Waiting on requester** as **Waiting on you**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Only managers and admins of this organisation can be assigned." | The person you picked is no longer a manager or admin of your organisation. | Pick someone else in **Assigned to**. |
| "This request is closed. Raise a new one if you still need help." | Someone closed the request while you had it open. A closed request can't be changed or answered. | Log a new request if more needs doing. |
| "That request no longer exists or isn't yours." | The request isn't in your organisation's Helpdesk, for example from an old link. | Go back to the list and choose the request again. |
| "Couldn’t load team" | The list of people you can assign didn't load, so **Assigned to** is greyed out. | Reload the page. |
| "Couldn't load {what}" | The Helpdesk list, or the request you opened, didn't load. The line under the message says why. | Click **Try again**. |
| "{module} is not switched on" | The Helpdesk module is off for your organisation. | An admin switches it on with **Open Modules**. |
| "Your organisation hasn't switched on the Helpdesk, so requests can't be raised here. Message your manager or care team instead." | The Helpdesk was switched off while you had the page open. | Ask an admin to switch the Helpdesk back on. Until then, workers' requests go to **Worker support**. |
| "You don't have access to the helpdesk." | Your login is no longer a manager or admin of this organisation. | Ask a company admin to check your role. |

### Rules behind it
- Only managers, company admins and platform admins of your organisation can read or change requests, and only while the Helpdesk is on. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"Every RPC refuses auditors and callers from another tenant, and refuses when the tenant has not"`
- A new request from a worker, participant or family member notifies every manager, company admin and platform admin of your organisation. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"then 'New helpdesk request ' else 'Worker support request ' end"`
- A reply or an internal note on an **Open** request moves it to **In progress**, and makes you its owner if nobody owns it yet. — *Source:* `supabase/migrations/20260930050300_sc_provider_review.sql` · `"status = case when status = 'open' then 'in_progress' else status end"` ; `supabase/migrations/20260930050300_sc_provider_review.sql` · `"assigned_to = coalesce(assigned_to, auth.uid())"`
- Internal notes never reach the person who asked. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"is_internal notes are staff-only and never reach the"`
- A reply reaches the person only while their access is still valid: the worker is still on your staff with a login, the participant isn't deleted, or the family member's portal access is active. — *Source:* `supabase/migrations/20260930050300_sc_provider_review.sql` · `"Staff are told a reply will reach the person only while their access is valid."`
- When the person replies, a **Waiting on requester** or **Resolved** request goes back to **Open**. Its owner is notified, or every manager and admin if it has no owner. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"status = case when status in ('resolved','waiting') then 'open' else status end"`
- **Closed** is final: nothing on the request can be changed or added, by your team or by the person who asked. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"if t.status = 'closed' then raise exception 'ticket_closed'"`
- Only managers and admins of your organisation can own a request. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"hint = 'Only managers and admins of this organisation can be assigned.'"`
- The list shows the 500 requests with the most recent activity that match the filter, most urgent first. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"order by h.last_activity_at desc limit 500"`
- Participants and family members can raise a request in their app only while the Helpdesk is on (GAP-085). — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if not v_enabled and r.kind <> 'worker' then raise exception 'helpdesk_not_enabled'"`
- Every change of status, priority, category or owner is recorded in your organisation's audit log. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"'helpdesk_ticket_updated'"`

### Not available
> Messages family members send from **Support Chat** in the family portal don't come to the Helpdesk. They go to the **Live Chat** inbox (`/live-chat`), and the chat opens even when Live Chat isn't switched on for your organisation, so those messages can go unseen. If families use the family portal, switch on **Live Chat** and check it. (GAP-084)

> An internal note on an **Open** request also moves it to **In progress** and makes you its owner, so the person who asked sees **Being looked at** before anyone has replied to them. The request still counts as overdue until you send a reply. (NEW-staff-admin-operations-74)

### Related
- [Answer requests within the first-reply target](#answer-requests-within-the-first-reply-target)
- [Log a request on someone's behalf](#log-a-request-on-someones-behalf) · Guide `log-helpdesk-request`
- [Answer worker support requests (no Helpdesk)](#answer-worker-support-requests-no-helpdesk)

### Help guide
```help-guide
id: reply-helpdesk-request
version: 1
keywords: [helpdesk, ticket, reply, assign, resolve, support request, internal note, priority, close request]
roles: [platform_admin, company_admin, manager]
modules: [helpdesk]
surface: desktop
route: /helpdesk
```

## Answer requests within the first-reply target

### What it's for
See which Helpdesk requests are waiting too long for a first reply, and answer them. Each request has a
target set by its priority; the target is for your team and the person who asked never sees it.

### Who can do this
- Managers, company admins and platform admins of your organisation, while the Helpdesk module is on.

### Before you start
- The **Helpdesk** module must be switched on for your organisation.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Operations** → **Helpdesk** |
| Manager | There's no sidebar link. Press Ctrl+K (Cmd+K on a Mac), then choose **Helpdesk** under **Navigation** (GAP-016). |

Page: `/helpdesk`

### Steps
1. Open the Helpdesk. `→ /helpdesk`
2. Look at the **Reply overdue** card to see how many active requests are past their target.
3. Choose the **Active** filter. Requests past their target show **Reply overdue** in red in the list.
4. Click a request to open it. The line under the person's name says how long is left, or how far past the target it is.
5. Type your answer and click **Send reply**.

### What you see after
- "Responded" — shown on the request once the first reply has gone out. It no longer counts as overdue.
- "Reply due in {hours} h" or "Reply due within the hour" — the time left before the target.
- "Reply overdue by {hours} h" — the request is past its target and counts in **Reply overdue**.
- "No reply needed" — the request was resolved or closed before anyone replied, so it doesn't count as overdue.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {what}" | The list or the request didn't load. The line under it says why. | Click **Try again**. |
| "This request is closed. Raise a new one if you still need help." | Someone closed the request while you had it open. | Log a new request if more needs doing. |

### Rules behind it
- The targets are 4 hours for urgent, 8 for high, 24 for medium and 72 for low, in calendar hours, counted from when the request was opened. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"case _priority when 'urgent' then 4 when 'high' then 8 when 'medium' then 24 else 72 end"`
- The target follows the request's current priority, so changing **Priority** moves the due time. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"t.created_at + make_interval(hours => public._helpdesk_target_hours(t.priority))"`
- Only a reply the person can see counts as the first reply; an internal note doesn't. — *Source:* `supabase/migrations/20260930050300_sc_provider_review.sql` · `"set first_response_at = case when not coalesce(_internal, false) then coalesce(first_response_at, now()) else first_response_at end"`
- A request that is resolved or closed never counts as overdue. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"'response_overdue', t.first_response_at is null and t.status not in ('resolved','closed')"`
- Requests participants and family members raise in their app always start at medium priority. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if r.kind in ('participant','family') then v_prio := 'medium'; end if;"`
- The person who asked never sees the target. — *Source:* `src/pages/Helpdesk.tsx` · `"They are targets for your team, not promises shown to the requester."`

### Related
- [Reply to, assign and resolve a helpdesk request](#reply-to-assign-and-resolve-a-helpdesk-request)

## Answer worker support requests (no Helpdesk)

### What it's for
Answer the support requests your workers raise when your organisation doesn't use the Helpdesk. You can
reply, and mark a request resolved; internal notes, priorities and owners are only in the Helpdesk.

### Who can do this
- Managers, company admins and platform admins of your organisation. The page is gated to those roles but not to any module, and the server checks the role again. External auditors can't use it.

### Before you start
- Your organisation hasn't switched on the **Helpdesk**. If it has, answer workers in the Helpdesk instead.
- A worker has raised a request from their Support tab, or handed a help assistant conversation to a person.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Communications** → **Worker support**. The link is there only while the Helpdesk is switched off. |
| Manager | There's no sidebar link, and it isn't in Ctrl/Cmd+K. Open **Notifications** and click the "Worker support request" notification, or use the in-app guide's Take me there link (GAP-016). |

Page: `/support-requests`

### Steps
1. Open Worker support: company admins from the sidebar under **Communications**; managers from the worker support notification under **Notifications**. `→ /support-requests`
2. Make sure **Needs attention** is selected above the list.
3. Click a request to open it.
4. Read the worker's message and any replies under it.
5. Type your answer in **Reply to the worker**.
6. Click **Send reply**, or click **Reply and mark resolved** if your answer settles it.
7. To close a request off without writing anything, leave the box empty and click **Mark resolved**.

### What you see after
- "{action} — the worker has been notified." — the action is "Reply sent" or "Marked resolved". The worker gets a notification and sees your reply in their Support tab.
- "{action}, but the worker no longer has access to see it. Contact them directly." — the worker has no login, has left, or their login is no longer linked to their staff record. Contact them another way.
- A reply on a new request moves it to **In progress** and makes you its owner. A resolved request moves from **Needs attention** to **Resolved**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That request is already resolved." | Someone else resolved it while you had the page open. | Nothing to do. To add something, type a reply and click **Send reply**. |
| "That request no longer exists or isn't yours." | The request isn't one of your organisation's worker requests, for example from an old link. | Go back to the list and choose it again. |
| "Couldn't load {what}" | The list of worker requests didn't load. The line under the message says why. | Click **Try again**. |
| "You don't have access to the helpdesk." | Your login is no longer a manager or admin of this organisation. | Ask a company admin to check your role. |

### Rules behind it
- This page and its replies work whether or not the Helpdesk module is on; only managers, company admins and platform admins can use them. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"same people as the Helpdesk desk, NOT gated on the module"` ; `src/App.tsx` · `"Worker support for organisations without the Helpdesk module: not module-gated"`
- Without the Helpdesk, a worker's request notifies every manager, company admin and platform admin of your organisation. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"then 'New helpdesk request ' else 'Worker support request ' end"`
- Without the Helpdesk, if your organisation has no manager or admin at all, a worker's request is refused rather than sent to no one. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if v_route = 'managers' and public._support_contacts(r.tenant) = 0 then"`
- With the Helpdesk switched on, new worker requests are notified with a Helpdesk link, and this page shows a note pointing to the Helpdesk. It still lists workers' requests. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"v_link := case when v_route = 'helpdesk' then '/helpdesk?ticket=' else '/support-requests?ticket=' end"` ; `src/pages/SupportRequests.tsx` · `"Requests from before are still listed here."`
- The page lists only workers' requests, at most 200, newest activity first. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"order by h.last_activity_at desc limit 200"`
- A reply on an open request moves it to in progress and makes you its owner if it has none. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"status = case when v_resolve then 'resolved' when status = 'open' then 'in_progress' else status end"`
- When the worker replies, a resolved request reopens, and the reply goes to whichever desk your organisation uses at that moment. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"routed_to = case when v_enabled then 'helpdesk' else 'managers' end"`
- A request someone closed in the Helpdesk can't be answered here; sending gives "This request is closed. Raise a new one if you still need help." — *Source:* `src/lib/helpdesk.ts` · `"ticket_closed: "This request is closed. Raise a new one if you still need help.","`
- A notification link to a request that is already resolved still opens it: the list switches to **All**. — *Source:* `src/pages/SupportRequests.tsx` · `"A notification link to a resolved request should still open it."`
- When a worker hands a help assistant conversation to a person, it arrives here (or in the Helpdesk) as a request whose subject starts "Help assistant:". — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"public._help_one_line('Help assistant: ' || v_conv.title, 200)"`

### Not available
> With the Helpdesk switched on, this page still lists every worker request, new ones included, although its note says only "Requests from before are still listed here." Answer each request in one place, preferably the Helpdesk, so a worker doesn't get two different answers. (NEW-staff-admin-operations-71)

> "This worker can no longer sign in to see replies — contact them directly." shows only for a request with no worker login at all. A worker who has left or been unlinked gets no warning until you send a reply. (NEW-staff-admin-operations-73)

### Related
- [Reply to, assign and resolve a helpdesk request](#reply-to-assign-and-resolve-a-helpdesk-request)
- [Answer requests within the first-reply target](#answer-requests-within-the-first-reply-target)

### Help guide
```help-guide
id: answer-worker-support
version: 1
keywords: [worker support, support request, reply worker, worker question, mark resolved, no helpdesk]
roles: [platform_admin, company_admin, manager]
modules: []
surface: desktop
route: /support-requests
```
