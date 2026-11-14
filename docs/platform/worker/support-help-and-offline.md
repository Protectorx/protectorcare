---
title: Support, help and working offline
personas: [worker]
roles: []
modules: []
routes: [/m/profile, /m/help, /m/today, /worker?tab=tickets, /worker?tab=help, /worker?tab=referrals, /worker?tab=today, /login]
sources:
  - src/pages/mobile/Help.tsx
  - src/pages/mobile/Profile.tsx
  - src/components/mobile/MobileLayout.tsx
  - src/components/mobile/ds.tsx
  - src/lib/worker-queue.ts
  - src/hooks/use-worker-work.ts
  - src/pages/mobile/work/Offers.tsx
  - src/pages/mobile/work/Timesheets.tsx
  - src/pages/mobile/CompleteShift.tsx
  - src/lib/worker-mobile.ts
  - src/lib/worker-work.ts
  - src/contexts/WorkerSessionContext.tsx
  - src/components/WorkerSupportTickets.tsx
  - src/lib/helpdesk.ts
  - src/hooks/use-helpdesk.ts
  - src/components/worker/WorkerHelpTab.tsx
  - src/components/worker/help-content.ts
  - src/components/SpeakUpLinks.tsx
  - src/components/help/HelpAssistant.tsx
  - src/pages/WorkerPortal.tsx
  - src/App.tsx
  - src/components/worker/RequiresOnline.tsx
  - src/components/OfflineIndicator.tsx
  - src/components/compliance/ShiftCompletionWizard.tsx
  - supabase/functions/submit-form/index.ts
  - supabase/migrations/20260927190000_worker_mobile_design_b.sql
  - supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql
  - supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql
  - supabase/migrations/20260405143252_e72dc41e-843b-4705-8a35-152b15520462.sql
  - supabase/migrations/20261029150000_cross_tenant_write_ties.sql
covers: [W31, W32, W33, W35]
gaps: [GAP-042, GAP-043, GAP-058, NEW-worker-4, NEW-worker-15, NEW-worker-51, NEW-worker-64, NEW-worker-65, NEW-worker-66, NEW-worker-67, NEW-worker-74]
status: current
last_verified: 5a172483
---

# Support, help and working offline

This page covers getting help, and what keeps working when you lose signal. In the web Worker Portal,
the **Support** tab sends a question or problem to your organisation and shows the replies, the **Help**
tab has short how-to articles, and the **Referrals** tab passes on a new worker or client. In the worker
app on your phone, **Profile** → **Help & how-to** has step-by-step guides for the app.

Support requests and referrals are on the web Worker Portal only, which needs a staff login. For an
incident or a safety concern, don't raise a support request: report it in the incident step when you
complete the shift, or tell your manager straight away.

## Raise a support request

### What it's for
Ask your organisation for help with a question or problem from the web Worker Portal, and follow the
replies in the same place.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login linked to their worker record. The portal admits the employee, company admin and platform admin roles, and needs the Client Management module.
- If your organisation uses the Helpdesk, the request goes there. If it doesn't, the request goes to its admins and managers as a notification.

### Before you start
- You need a connection.
- Give the request a subject of at least 3 characters.
- Not for incidents or safety concerns. Report an incident in the incident step when you complete the shift (**Report an incident** in the worker app, the **Incidents** step on the web), or tell your manager straight away.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Support** tab. |

Page: `/worker?tab=tickets` · Tab: **Support** (`?tab=tickets`)

### Steps
1. In the Worker Portal, open the **Support** tab. `→ /worker?tab=tickets`
2. Click **New request**.
3. Type a short summary in **Subject**.
4. Choose a **Category**.
5. In **How urgent?**, choose how urgent it is.
6. Describe the problem in **Details**.
7. Click **Send request**.

### What you see after
- "Request {ref} sent — {who} notified. Their reply will appear here." — your organisation doesn't use the Helpdesk, so its admins and managers were notified directly. {who} says how many.
- "Request {ref} sent to the helpdesk — {who} notified." — the request is in your organisation's Helpdesk and its managers were notified. If nobody could be notified, you see "Request {ref} is in the helpdesk queue." instead.
- The request shows in the list with its reference, category, subject and the time you raised it. Its tag shows **Received**, **Being looked at**, **Waiting on you**, **Resolved** or **Closed**.
- To read replies, click the request. To answer, type in the box under the conversation and click **Send**. "Reply sent — the request is open again." means a resolved request was reopened by your reply.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Your organisation has no admin or manager set up to receive support requests, so a request would reach no one. Contact your organisation directly." | Your organisation doesn't use the Helpdesk and has no admin or manager to notify, so **New request** isn't shown. | Phone your organisation. |
| "Your organisation has no admin or manager set up to receive support requests, so it wasn't sent. Contact your organisation directly." | The last admin or manager was removed after the page opened, so the request wasn't saved. | Phone your organisation. |
| "Support requests can't be raised from your account here." | Your login isn't set up to raise requests from the portal. | Click **Open messages** to message your manager instead. |
| "Give the request a short subject (at least 3 characters)." | The subject is too short. | Type a longer subject. |
| "You've raised 20 requests today. Add to one of your open requests instead." | You have raised 20 requests in the last 24 hours. | Reply on one of your open requests. |
| "This request is closed. Raise a new one if you still need help." | The request was closed while you were writing your reply. | Click **New request** and raise a new one. |
| "You haven’t raised any support requests." | You have no requests yet. | Click **New request** to raise one. |

### Rules behind it
- Without the Helpdesk module, a worker's request goes to the organisation's admins and managers. If there is nobody to receive it, it is refused. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"-- Without the Helpdesk module a WORKER's request goes to the admins and managers as a notification;"` ; `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"raise exception 'no_support_contacts' using errcode = '42501',"`
- You can raise up to 20 requests in 24 hours. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if v_recent >= 20 then raise exception 'too_many_requests'"`
- Raising a request notifies the managers, and a high or urgent request is flagged as a warning. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"case when t.priority in ('high','urgent') then 'warning' else 'info' end, v_link);"`
- Your reply on a resolved request, or on one waiting on you, sets it back to open. A closed request takes no more replies. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"set status = case when status in ('resolved','waiting') then 'open' else status end,"` ; `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"if t.status = 'closed' then raise exception 'ticket_closed'"`
- The categories offered to workers are General, Shifts & rosters, Pay, Leave, App or login problem, Compliance & documents and Other. — *Source:* `src/lib/helpdesk.ts` · `"worker: ["general", "shift", "pay", "leave", "technical", "compliance", "other"],"`
- **Send request** stays greyed out until the subject has at least 3 characters. The subject can be up to 200 characters and the details up to 5,000. — *Source:* `src/components/WorkerSupportTickets.tsx` · `"disabled={form.subject.trim().length < 3 || raise.isPending}"` ; `src/lib/helpdesk.ts` · `"description_too_long: "The details are too long — keep them under 5,000 characters.","`

### Not available
> Support requests can't be raised from the phone app. You aren't told in the portal when someone replies: open the **Support** tab to check. (GAP-058, NEW-worker-15)

> The **Report an incident** link on the **Help** tab doesn't reach your organisation: it files the report with PRTCAS. (NEW-worker-64)

> If the help panel's Take me there link doesn't switch tabs, click the **Support** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Use the Help tab on the web](#use-the-help-tab-on-the-web)
- [Use the Messages tab on the web](messages-chat-and-knowledge.md#use-the-messages-tab-on-the-web)

### Help guide
```help-guide
id: worker-raise-support-request
version: 1
keywords: [support, support request, help, ticket, question, problem, contact support, raise a request]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=tickets
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<Ticket className="h-3.5 w-3.5" /> Support'
  - file: src/components/WorkerSupportTickets.tsx
    text: '<Plus className="mr-1 h-3.5 w-3.5" /> New request'
```

## Find a guide in the worker app

### What it's for
Look up step-by-step guides for the worker app on your phone, and jump straight to the screen a guide is
about.

### Who can do this
- Any worker signed in to the worker app on their phone.

### Before you start
- The guides are part of the app, so searching them works without signal.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **Help & how-to** |

Page: `/m/help`

### Steps
1. Tap **Profile** in the bar at the bottom of the screen. `→ /m/profile`
2. Tap **Help & how-to**. `→ /m/help`
3. Type a few words in **Search the guides**, or scroll **All guides**.
4. Tap a guide to open its steps.
5. Tap **Take me there** to go to the screen it is about.

### What you see after
- Each guide shows its steps, any notes, and **Take me there** links.
- "No guide matches those words. Try different words, or ask your manager." — no guide matched what you typed.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No guide matches those words. Try different words, or ask your manager." | None of the guides use those words. | Try other words, such as the name of the screen. |

### Rules behind it
- The screen lists only the guides written for the phone app, and searches them on your phone. Nothing is sent anywhere. — *Source:* `src/pages/mobile/Help.tsx` · `"const MOBILE_GUIDES = guidesFor({ roles: ["employee"], enabledModules: [], surface: "mobile" });"` ; `src/pages/mobile/Help.tsx` · `"Search is local (no AI, no network)"`

### Related
- [What works without signal](#what-works-without-signal)
- [Use the Help tab on the web](#use-the-help-tab-on-the-web)

## Use the Help tab on the web

### What it's for
Find short how-to articles and answers to common questions on the web Worker Portal, and raise a support
request when they don't answer your question.

### Who can do this
- Workers signed in to the web Worker Portal. The portal admits the employee, company admin and platform admin roles, and needs the Client Management module.

### Before you start
- The articles are the same for every organisation. For your organisation's own procedures, use the Knowledge Base.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Help** tab. |

Page: `/worker?tab=help` · Tab: **Help** (`?tab=help`)

### Steps
1. In the Worker Portal, open the **Help** tab. `→ /worker?tab=help`
2. Type a few words in the search box under **Help centre**, or open a topic below it.
3. Click an article to open it.
4. If nothing answers your question, click **Contact support**.

### What you see after
- The articles are grouped by topic, with **Frequently asked** questions after them.
- **Contact support** opens the **Support** tab so you can raise a request.
- The round help button at the bottom right of the page (**Open the help assistant**) answers how-to questions with the in-app guides.
- Under **Report a concern or give feedback**, the **Report an incident**, **Give feedback**, **Make a complaint** and **Whistleblower** links open public forms. What you send there goes to PRTCAS (Protector & Care, which runs ProtectorCare), not to your organisation.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No guides matched. A support ticket is the fastest way to get help." | No article uses the words you typed. | Try other words, or click **Contact support**. |

### Rules behind it
- The articles are fixed text that is the same for every organisation. — *Source:* `src/components/worker/help-content.ts` · `"No DB/RLS surface: this is product how-to, identical for every"`
- **Contact support** switches to the **Support** tab. — *Source:* `src/pages/WorkerPortal.tsx` · `"<WorkerHelpTab onContactSupport={() => setTab("tickets")} />"`
- The forms under **Report a concern or give feedback** are the public website forms. Apart from job applications, everything sent through them is filed with the platform's own organisation (PRTCAS). — *Source:* `src/components/SpeakUpLinks.tsx` · `"{ to: "/incidents", label: "Report an incident", icon: ShieldAlert },"` ; `supabase/functions/submit-form/index.ts` · `"every other form goes to the canonical PRTCAS platform tenant."`

### Not available
> The **Report an incident** link doesn't reach your organisation's incident register: the report is filed with PRTCAS. To report an incident from a shift, use the incident step when you complete the shift, or tell your manager straight away. (NEW-worker-64)

### Related
- [Raise a support request](#raise-a-support-request)
- [Open Team Chat or the Knowledge Base](messages-chat-and-knowledge.md#open-team-chat-or-the-knowledge-base)

## What works without signal

### What it's for
Without signal, the worker app keeps some of what you send on your phone and sends it when you are back
online.

What waits on the phone: answers to shift offers, manual timesheet entries, unavailability, leave requests
and expense claims. A waiting timesheet entry, unavailability, leave request or expense claim shows
**Waiting to sync**. An offer you answered shows **Will send when back online**.

Everything else needs signal. That includes checking in to a shift and **Submit & check out** at the end
of a shift. Your answers in the completion steps stay on the phone, so you can submit when you are back
in signal.

Open the screen you need while you still have signal. Each form is on its screen's list, and a screen
that hasn't loaded can't show its list or its form until you are back in signal.

When you are back online, waiting items are sent in the order you saved them. If one is refused, a red
message names it and gives the reason.

### Who can do this
- Any worker signed in to the worker app on their phone.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | The main screens show a signal icon at the top right. |

Page: `/m/today`

### What you see after
- With no signal, a bar at the top says "Offline — changes saved to this device", with the number of items waiting.
- "Saved — will sync when online" — shown when you save an offer answer, timesheet entry, unavailability, leave request or expense claim with no signal.
- "Back online — {count} saved {items} sent" — the waiting items were sent.
- If a waiting item is refused when it is sent, it is removed, and a red message gives its name followed by the reason.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t load {what}" | The screen hadn't loaded before you lost signal, so it can't show its list or its form. | Wait until you have signal, then tap **Try again**. |
| `past_dates` | Shown after the item's name. An unavailability block waited on the phone until its first day was more than a day in the past, so it was refused and removed. | Add the block again from today. |
| `manual_entry_window` | Shown after the item's name. A timesheet entry waited on the phone until its day was more than 28 days ago, so it was refused and removed. | Ask your manager to record the time. |

### Rules behind it
- Five kinds of thing wait on the phone: offer answers, timesheet entries, unavailability, leave and expenses. — *Source:* `src/lib/worker-queue.ts` · `"export type QueueKind = "offer" | "timesheet" | "unav" | "leave" | "expense";"`
- With no signal, these forms save to the phone instead of sending. A send that fails for lack of signal is saved to the phone too. — *Source:* `src/hooks/use-worker-work.ts` · `"if (typeof navigator !== "undefined" && !navigator.onLine) { enqueue(v); return "queued" as const; }"` ; `src/hooks/use-worker-work.ts` · `"if (error && isNetworkError(error.message)) { enqueue(v); return "queued" as const; }"`
- Waiting items are sent one at a time in order. Sending stops at the first network failure, and an item the server refuses is dropped and reported. — *Source:* `src/lib/worker-queue.ts` · `"Stops at the first network failure; a server refusal drops that item and"`
- A screen that can't load shows the "Couldn't load" card instead of its list and form. — *Source:* `src/pages/mobile/work/Timesheets.tsx` · `"if (isError) return <LoadError what="your timesheets""`
- Your completion answers are kept on the phone until you submit. — *Source:* `src/lib/worker-mobile.ts` · `"// The wizard draft survives a reload or a dropped connection (design: offline capture must persist)."`
- Waiting items are kept in the phone's browser storage until they are sent, and signing out doesn't remove them. — *Source:* `src/lib/worker-queue.ts` · `"const KEY = "pc_wm_queue";"` ; `src/contexts/WorkerSessionContext.tsx` · `"const signOut = useCallback(() => {"`

### Not available
> The offline bar says "Offline — changes saved to this device", but a check-in and **Submit & check out** are not saved for later: without signal they fail. Check in and submit when you have signal. (GAP-043)

> A refused item shows the server's code after its name, such as `past_dates`, instead of a sentence. (GAP-042)

> Items waiting on the phone stay there after you sign out, and are sent as the next worker who signs in on that phone. On a shared phone, make sure nothing shows **Waiting to sync** before you sign out. (NEW-worker-4)
>
> Saving for later only works on a screen you opened while you had signal. A screen you didn't open first shows a spinner or "Couldn’t load {what}" instead of its form. (NEW-worker-65)

### Related
- [Work without signal on the web](#work-without-signal-on-the-web)
- [Check in to a shift](today-and-check-in.md#check-in-to-a-shift)
- [Complete a shift and check out](completing-a-shift.md#complete-a-shift-and-check-out)
- [Sign out of the worker app](getting-started.md#sign-out-of-the-worker-app)

### Help guide
```help-guide
id: mobile-offline
version: 1
kind: explainer
keywords: [offline, no signal, no reception, sync, saved locally, waiting to sync, no internet, connection]
roles: [employee]
modules: []
surface: mobile
route: /m/today
checks:
  - file: src/lib/worker-work.ts
    text: '"Waiting to sync"'
  - file: src/pages/mobile/CompleteShift.tsx
    text: '"Submit & check out"'
```

## Work without signal on the web

### What it's for
Know what the web Worker Portal can still do when you lose signal: your saved schedule stays on screen
and a check-out is saved in the browser, but most tabs need a connection. A shift completion is saved
for later only if you opened its wizard while you had signal.

### Who can do this
- Workers signed in to the web Worker Portal. The portal admits the employee, company admin and platform admin roles, and needs the Client Management module.

### Before you start
- Open the Worker Portal while you have signal at least once, so your schedule is saved in the browser.
- **Sign out** clears the schedule saved in the browser.
- To be able to save a shift completion for later, check out and open the completion wizard while you still have signal. A wizard opened with no signal, or after a check-out saved offline, stays blocked until you are back online.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | The Worker Portal's **Today** tab. The connection chip is in the header. |

Page: `/worker?tab=today` · Tab: **Today** (`?tab=today`)

### Steps
1. Look at the header. **Offline** shows when you have no connection, with the number of changes waiting.
2. Use the **Today** tab to see your saved schedule.
3. To check out of a shift, click **Check Out** as usual. The check-out is saved in the browser.
4. If you lose signal while you are completing a shift in a wizard you opened online, finish the steps and click **📶 Queue Completion**.
5. When you are back online, check the header chip. If it says changes need attention, click **Retry** on it, or click the chip to open **Sync Queue** and click **Sync All**.

### What you see after
- "You're offline — showing your saved schedule" with how long ago it was saved — you are seeing the copy saved on this device.
- "Check-out queued offline" — the check-out is saved in this browser and sent when you are back online.
- "Shift completion queued — will sync when connected" — you lost signal in a wizard you opened online. The completion record is saved in this browser and sent when you are back online.
- The **Timesheet**, **Availability**, **Leave**, **Expenses**, **Payslips**, **Documents** and **Offers** tabs show "{tab} needs a connection" and "You're offline. This will be available again once you're back online" until you reconnect.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{count} need attention" | Something saved in the browser was refused when it was sent, so it isn't recorded. | Click the chip to open **Sync Queue**, read the reason next to the item, then tell your manager. |
| "Arrival: no check-in record found — check in before completing" | You opened the completion wizard with no signal, so it couldn't look up your check-in. The button at the end shows **⊘ Blocked**. | Complete the shift when you are back online. |
| "Exit: worker must check out before completing shift" | Your check-out hasn't reached the server yet, for example because you checked out with no signal, or you opened the wizard offline. | Complete the shift once you are back online and the check-out has been sent. |

### Rules behind it
- Your shifts are loaded online first, and from the copy saved in the browser when you are offline. — *Source:* `src/pages/WorkerPortal.tsx` · `"online-first, falling back to the worker-scoped offline cache"`
- A check-out is saved in the browser first and sent when there is a connection. — *Source:* `src/pages/WorkerPortal.tsx` · `"toast.success(navigator.onLine ? "Checked out" : "Check-out queued offline");"`
- Tabs that need live data show an offline notice instead. — *Source:* `src/components/worker/RequiresOnline.tsx` · `"Wraps worker tabs that need a live connection"`
- Signing out of the portal clears the saved copy. — *Source:* `src/pages/WorkerPortal.tsx` · `"onClick={async () => { await clearWorkerCache(); signOut(); }}"`
- The completion wizard looks up your check-in and check-out only while you are online, and can't be completed without both. Offline, a complete record is queued instead of sent. — *Source:* `src/components/compliance/ShiftCompletionWizard.tsx` · `"enabled: !!shiftId && !!shift && open && navigator.onLine,"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `"const exitValid = !!clientConditionEnd && !!attendance?.check_out"` ; `src/components/compliance/ShiftCompletionWizard.tsx` · `"toast.info("Shift completion queued — will sync when connected""`

### Not available
> The offline banner says "Clock-ons are saved and sync automatically when you're back online.", but checking in on the web needs a connection: the pre-shift check is saved to the server first. Only a check-out is always saved for later. (GAP-043)
>
> A shift completion can be saved for later only if you opened the wizard while online, after your check-out reached the server. A wizard opened with no signal, or after a check-out saved offline, stays **⊘ Blocked**, so complete the shift once you are back online. (NEW-worker-74)
>
> The notice on tabs that need a connection says your shifts and clock-ons keep working, but a web check-in fails without signal. (NEW-worker-67)

### Related
- [What works without signal](#what-works-without-signal) (the phone app)
- [Check in and out of a shift (web)](today-and-check-in.md#check-in-and-out-of-a-shift-web)
- [Complete a shift and sign off (web)](completing-a-shift.md#complete-a-shift-and-sign-off-web)

## Refer a new worker or client

### What it's for
Pass the details of someone who could work for your organisation, or a person who needs support, to your
organisation from the web Worker Portal.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login. The portal admits the employee, company admin and platform admin roles, and needs the Client Management module.
- You see only the referrals you made. Company admins in your organisation can see and manage them.

### Before you start
- You need the person's full name. A phone number, address and notes are optional.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Referrals** tab. |

Page: `/worker?tab=referrals` · Tab: **Referrals** (`?tab=referrals`)

### Steps
1. In the Worker Portal, open the **Referrals** tab. `→ /worker?tab=referrals`
2. In **Referral Type**, choose **New Worker** or **New Client**.
3. In **Care Type**, choose **NDIS** or **Aged Care**.
4. Type the person's name in **Full Name**.
5. If you have them, fill in **Contact Phone**, **Address** and **Notes**.
6. Click **Submit Referral**.

### What you see after
- "Referral submitted successfully" — the referral is saved and the form is cleared.
- The referral shows under **Past Referrals** with its type, name, phone, care type, status and date. Its status starts as pending.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Missing data" | The portal couldn't tell which organisation or login the referral is for, so it wasn't saved. | Sign out and in again. If it keeps happening, raise a support request. |

### Rules behind it
- **Submit Referral** stays greyed out until **Full Name** has something in it. — *Source:* `src/pages/WorkerPortal.tsx` · `"disabled={!form.name.trim() || submitReferral.isPending}"`
- The referral is saved for your own organisation as coming from a worker, with the status pending. — *Source:* `src/pages/WorkerPortal.tsx` · `"source: "worker","` ; `supabase/migrations/20261029150000_cross_tenant_write_ties.sql` · `"with check (tenant_id = public.get_user_tenant_id(auth.uid()) and submitted_by = auth.uid());"`
- You can see only the referrals you made. Company admins and platform admins in your organisation manage all of them. — *Source:* `supabase/migrations/20260405143252_e72dc41e-843b-4705-8a35-152b15520462.sql` · `"USING (submitted_by = auth.uid());"` ; `supabase/migrations/20260405143252_e72dc41e-843b-4705-8a35-152b15520462.sql` · `"CREATE POLICY "Admins manage referrals" ON worker_referrals"`

### Not available
> Referrals can be made from the web Worker Portal only, not the phone app. (GAP-058)
>
> The **Referrals** tab shows even when your organisation doesn't use referrals. Managers can't see portal referrals, and nobody is notified of a new one, so tell your manager or company admin after you submit. (NEW-worker-66)

> If the help panel's Take me there link doesn't switch tabs, click the **Referrals** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Raise a support request](#raise-a-support-request)

### Help guide
```help-guide
id: worker-refer
version: 1
keywords: [refer, referral, referrals, recommend a friend, refer a worker, refer a client, new client, new worker]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=referrals
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<Users className="h-3.5 w-3.5" /> Referrals'
  - file: src/pages/WorkerPortal.tsx
    text: '"Submit Referral"'
```
