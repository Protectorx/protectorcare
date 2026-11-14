---
title: Workers of a subcontractor space
personas: [worker]
roles: []
modules: []
routes: [/reset-password, /m/login, /m/pin, /m/today, /m/messages, /m/work, /m/work?tab=leave, /m/work?tab=expenses, /m/work?tab=pay, /m/work?tab=timesheets, /m/profile, /m/profile?sec=bank, /m/profile?sec=summaries]
sources:
  - src/pages/mobile/Messages.tsx
  - src/pages/mobile/TeamChatPanel.tsx
  - src/pages/mobile/Work.tsx
  - src/pages/mobile/work/Timesheets.tsx
  - src/pages/mobile/Profile.tsx
  - src/pages/mobile/Login.tsx
  - src/pages/mobile/SetupPin.tsx
  - src/pages/ResetPassword.tsx
  - src/pages/Login.tsx
  - src/pages/subcontractor/SubWorkers.tsx
  - src/components/mobile/MobileLayout.tsx
  - src/components/mobile/ReadinessCard.tsx
  - src/components/mobile/ds.tsx
  - src/hooks/use-worker-chat.ts
  - src/hooks/use-worker-mobile.ts
  - src/hooks/use-worker-work.ts
  - src/lib/worker-mobile.ts
  - src/lib/worker-queue.ts
  - src/lib/password-schema.ts
  - src/lib/query-errors.ts
  - src/components/ProtectedRoute.tsx
  - supabase/functions/invite-entity-worker/index.ts
  - supabase/migrations/20261002021200_subcontractor_space_messages.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20261002021000_subcontractor_space_shifts.sql
  - supabase/migrations/20260926150000_worker_mobile_more.sql
  - supabase/migrations/20260927180000_worker_mobile_design_a2.sql
  - supabase/migrations/20260930030000_worker_onboarding_readiness.sql
covers: []
gaps: [GAP-001, GAP-042, GAP-059, NEW-worker-13, NEW-worker-52, NEW-worker-68, NEW-worker-69, NEW-worker-70, NEW-worker-71]
status: current
last_verified: 444becf
---

# Workers of a subcontractor space

Some care providers work for PRTCAS as subcontractors, through a subcontractor space ([BR-1](../_glossary.md#br-1),
[subcontractor space](../_glossary.md#subcontractor-space)). Their support workers use the same worker app
on their phone as PRTCAS's own workers. Your employer is the subcontractor: it pays your wages, and your
shifts are its visits. So the parts of the app that belong to PRTCAS's own staff and payroll are closed to
you.

These work as they do for any worker: **Today**, your roster, checking in, completing a shift and its notes,
your profile details, and your qualifications and documents. You can also see this week's timesheet.

These are closed to you: leave, expense claims, new timesheet entries, pay slips and payment summaries, bank
and super changes, extra super, Team chat and the Knowledge Base.

"Your manager" isn't the same person everywhere in the app. **+ Message the office** in **Messages** reaches
the subcontractor's owners and admins. Your onboarding, sent with **Send to my manager for approval** on
**Today**, goes to PRTCAS's managers to review.

You use the phone app only. Your login is set up for the provider portal, not the web Worker Portal, so
the web Worker Portal doesn't open for you.

## Sign in to the worker app for the first time

### What it's for
Set your password from your subcontractor's invitation, then sign in to the worker app on your phone and
create your PIN.

### Who can do this
- Workers a subcontractor adds with **+ Add worker** on **My workers** in its provider portal. The invitation creates your login and links it to your worker record.

### Before you start
- You need the invitation email from your subcontractor's invite. Your subcontractor invites you by email, not with a worker app invite link.
- Use your phone for the worker app.
- You need signal.

### Where
| You are | How to get there |
|---|---|
| Worker of a subcontractor space | The link in your invitation email, then the worker app's **Sign in** page on your phone |

Page: `/reset-password`, then `/m/login`

### Steps
1. Open the link in your invitation email. It opens **Set new password**. `→ /reset-password`
2. Type a password in **New password**, type it again in **Confirm password**, and tap **Update password**.
3. On your phone, open the worker app's **Sign in** page. `→ /m/login`
4. Type your **Email**, type your new password in **Password**, and tap **Sign in**.
5. On **Create a 4-digit PIN**, choose a PIN, then type it again on **Confirm your PIN**.

### What you see after
- "Password updated" after step 2. Don't use its **Sign in with new password** button: it opens the office sign-in page, which takes a subcontractor's worker to the provider portal, not the worker app.
- After your PIN, the worker app opens. From then on you can sign in with your email and your 4-digit PIN.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Invalid or expired link" | The invitation link has expired or was already used. | Tap **Request new link** and reset your password, then carry on from step 3. |
| "Passwords do not match" | The two password boxes hold different text. | Type the same password in both boxes. |
| "Password must be at least 8 characters" | The password is too short. | Choose a password with at least 8 characters. |
| "Password must contain at least one uppercase letter" | The password has no capital letter. | Add a capital letter. |
| "Password must contain at least one number" | The password has no digit. | Add a number. |
| "Email or password isn’t right." | The email or password is wrong. | Check both and try again. |
| "This login isn’t linked to a worker, participant or family profile. Providers, plan managers and admins use the browser workspace." | Your login has no active worker record behind it. | Ask the subcontractor's owner to check you're still on **My workers**. |
| "Couldn’t sign you in. Try again." | Sign-in failed. | Wait a few minutes and try again. If it keeps happening, ask the subcontractor's owner. |

### Rules behind it
- The subcontractor's invite creates your login, and its link opens the set-password page. — *Source:* `supabase/functions/invite-entity-worker/index.ts` · `"const redirectTo = (Deno.env.get("APP_URL") ?? "https://prtcas.com.au") + "/reset-password";"`
- Your login gets the provider-portal role and is linked to your worker record with the subcontractor. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'provider') ON CONFLICT (user_id, role) DO NOTHING;"`
- Signing in on the phone with a password finds your active worker record through your login, then asks for a PIN. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"where e.user_id = auth.uid() and coalesce(e.is_active, true)"` ; `src/pages/mobile/Login.tsx` · `"navigate("/m/pin", { replace: true })"`
- The office sign-in page sends a login with the provider role to the provider portal. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("provider")) return "/provider-portal";"`
- A login with the provider role and no organisation is sent to the provider portal, so the web Worker Portal doesn't open for a subcontractor's worker. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (roles.includes("provider") && !tenant) {"`

### Not available
> Your subcontractor has no screen that sends you a worker app invite link, so you can't set up a PIN from an invite the way other workers do. Sign in with your email and password, then create your PIN. (NEW-worker-70)
>
> **Sign in with new password** opens the office sign-in page, not the worker app. Open the worker app's **Sign in** page yourself. (NEW-worker-71)

### Related
- [Sign in to the worker app](getting-started.md#sign-in-to-the-worker-app)
- [Reset a forgotten password](web-login.md#reset-a-forgotten-password)
- [If you forget your PIN](getting-started.md#if-you-forget-your-pin)

## Message your managers at the subcontractor

### What it's for
Send a private message to the owners and admins of the subcontractor you work for, from the worker app on
your phone.

### Who can do this
- Workers of a subcontractor space whose worker record has a login. A worker the subcontractor adds on **My workers** gets one.

### Before you start
- You need signal.
- A message can be up to 4,000 characters.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Messages** → **Care team** |

Page: `/m/messages`

### Steps
1. Tap **Messages** in the bar at the bottom of the screen. `→ /m/messages`
2. Make sure **Care team** is chosen at the top.
3. Tap a conversation to open it, or tap **+ Message the office** to start a new one.
4. Type your message in the box at the bottom.
5. Tap **Send**.

### What you see after
- Your message shows on the right of the conversation, with "You" and the time.
- A new conversation from **+ Message the office** goes to the subcontractor's owners and admins. The screen says "Your message goes to your organisation’s managers.": for you, that means the subcontractor's.
- Conversations that the subcontractor's owners or admins start with you show in the same list.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Messages need a staff login linked to your worker record. Ask your manager to set one up — until then, call the office." | Your worker record has no login. | Phone the subcontractor's owner and ask them to add you on **My workers**. |
| "This needs a staff login linked to your worker record. Ask your manager to set one up." | Your worker record has no login, so the message wasn't sent. | Phone the subcontractor's owner. |
| `not_a_participant` | You aren't in that conversation any more (GAP-042). | Start a new conversation with **+ Message the office**. |
| "Couldn’t load {your messages}" | The list couldn't be loaded, usually because you have no signal. | Tap **Try again** when you have signal. |

### Rules behind it
- A new conversation from a subcontractor's worker goes to that subcontractor's active owners and admins, never to PRTCAS staff. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"where m.entity_id = v_space and m.active and m.role in ('owner', 'admin') and m.user_id <> w.user_id;"`
- The subcontractor's owners and admins can start a conversation with you from their portal. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"insert into public.thread_participants (thread_id, user_id, role) values (v_thread, v_uid, 'owner'), (v_thread, v_worker, 'member');"`
- Messages need a login linked to your worker record. — *Source:* `supabase/migrations/20260926150000_worker_mobile_more.sql` · `"if user_id is null then raise exception 'no_account'; end if;"`
- A message longer than 4,000 characters is refused. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"if length(_body) > 4000 then raise exception 'message_too_long'; end if;"`

### Not available
> If your worker record has no login, the app tells you to ask your manager to set one up. A manager can't create one in the app. Ask the subcontractor's owner to add you on **My workers** instead. (GAP-001, NEW-worker-13)

### Related
- [Message your care team or the office](messages-chat-and-knowledge.md#message-your-care-team-or-the-office)
- [Recognise a screen that isn't open to you](#recognise-a-screen-that-isnt-open-to-you)

## Recognise a screen that isn't open to you

### What it's for
Tell when a screen in the worker app is closed to you because you work for a subcontractor, so you know to
ask your employer instead of retrying.

### Who can do this
- Workers of a subcontractor space using the worker app on their phone.

### Before you start
- Make sure you have signal. A screen that is closed to you shows the same card as one that couldn't load for lack of signal.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Work** → **Leave**, **Expenses**, **Pay slips** or **Timesheets**; **Messages** → **Team chat** or **Knowledge**; or **Profile** → **Bank & super** or **Payment summaries** |

Page: `/m/work`

### Steps
1. Tap **Work** in the bar at the bottom of the screen. `→ /m/work`
2. Open the tab you need, for example **Leave**. `→ /m/work?tab=leave`
3. If the screen says it couldn't load while you have signal, or a message shows `not_available_in_subcontractor_space`, that part of the app is closed to you.
4. Ask the subcontractor you work for how they handle it.

### What you see after
- On **Leave**, **Expenses** and **Pay slips**: a card saying "Couldn’t load {your leave}" (or your expenses, or your pay slips) with "Check your connection and try again.", and pop-ups "Couldn't load some data on this page" whose text starts with `not_available_in_subcontractor_space`.
- On **Team chat** and **Knowledge**: "Couldn’t load {team chat}" or "Couldn’t load {the knowledge base}", with no pop-up.
- On **Timesheets**, your entries show, but saving a **+ New entry** is refused with `not_available_in_subcontractor_space`. An entry you save without signal waits on the phone, and is refused and removed when you're back online.
- On **Profile**, the pop-up "Couldn't load some data on this page" appears each time you open it. In **Bank & super**, **Change bank**, **Change super** and the **Extra super contribution** buttons are refused with `not_available_in_subcontractor_space`.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `not_available_in_subcontractor_space` | That part of the app is for PRTCAS's own staff and payroll. As a subcontractor's worker, it is handled by your employer (GAP-059). | Ask the subcontractor you work for. |
| "Couldn't load some data on this page" | On **Leave**, **Expenses**, **Pay slips** or **Profile** with signal, this means your leave or pay details are closed to you. | Ask the subcontractor you work for. |
| "Couldn’t load {your leave}" | With signal, this means leave is closed to you. Without signal, it is a connection problem. | If you have signal, ask your employer about leave. |
| "Couldn’t load {team chat}" | With signal, this means Team chat is closed to you. | Message your managers at the subcontractor instead. |

### Rules behind it
- Team chat, the Knowledge Base, leave, expenses, manual timesheet entries, extra super, bank and super changes, and pay views are refused for a subcontractor's workers. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"knowledge base, leave / expense / timesheet / super / profile-change requests and PRTCAS pay views. Their pay"`
- Pay slips, payment summaries, bank and super changes and your pay settings are on that list. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_get_payslips', 'worker_mobile_get_payslip_detail', 'worker_mobile_get_payment_summaries',"` ; `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_get_pay_context', 'worker_mobile_get_pay_settings'])"`
- Today, the roster, shifts, check-in, completing a shift, notes and your profile work as they do for other workers. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"employee), so today / roster / shift / check-in / complete / notes / profile / alerts work unchanged for a space"`
- You are never paid through PRTCAS payroll. — *Source:* `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"this worker is paid by their subcontractor, not through PRTCAS payroll"`
- The server refuses with the code `not_available_in_subcontractor_space`; its explanation isn't shown in the app. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"hint = 'This part of the app is for PRTCAS staff. As a subcontractor''s worker, ask your employer.';"`
- **Profile** loads your pay settings whenever it opens, and has no error card for them, so the app-wide pop-up shows. — *Source:* `src/pages/mobile/Profile.tsx` · `"const pay = usePaySettings();"` ; `src/hooks/use-worker-mobile.ts` · `"call<PaySettings>("worker_mobile_get_pay_settings", { _session_token: token })"`
- Team chat and Knowledge show only their own error card, so the code isn't shown there. — *Source:* `src/hooks/use-worker-chat.ts` · `"// Team chat / Knowledge render their own errors (chatProblem or a retry card): no app-wide toast too."`
- An entry saved without signal that the server refuses is removed from the phone, and you're told. — *Source:* `src/lib/worker-queue.ts` · `"a server refusal drops that item and"`

### Not available
> The app doesn't say that a screen is closed to you. It shows "Couldn’t load {your leave}" with "Check your connection and try again.", or the raw code `not_available_in_subcontractor_space`. **Payment summaries** shows "Nothing on file yet." with the pop-up. Treat any of these, when you have signal, as a sign to ask your employer. (GAP-042, GAP-059, NEW-worker-52)
>
> On **Today**, the **Before your first shift** card lists "Bank account for pay" until your bank details are on file. Its **Add** button opens **Bank & super**, where **Change bank** is refused, so the card never goes away. It also asks for a tax file number declaration, which is saved with PRTCAS although PRTCAS doesn't pay you. Ask the subcontractor you work for before you fill it in. (GAP-059, NEW-worker-68)
>
> When you ask to swap a shift, the list of colleagues includes people who don't work for your subcontractor. A swap with one of them is refused when it is approved, so choose a colleague from your own subcontractor. (NEW-worker-69)

### Related
- [Message your managers at the subcontractor](#message-your-managers-at-the-subcontractor)
- [Before your first shift](before-your-first-shift.md)
- [Availability and leave](availability-and-leave.md)
- [Pay and expenses](pay-and-expenses.md)
- [Your details, bank and super](your-details-bank-and-super.md)
- [Timesheets](timesheets.md)
