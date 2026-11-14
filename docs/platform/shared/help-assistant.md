---
title: The help assistant
personas: [staff_admin, staff_employee]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: []
routes: [/dashboard]
sources:
  - src/components/help/HelpAssistant.tsx
  - src/lib/help/capabilities.ts
  - src/lib/help/handover.ts
  - src/lib/help/ai-errors.ts
  - src/lib/help/search.ts
  - src/lib/help/personas.ts
  - src/lib/help/surface.ts
  - src/lib/help/history.ts
  - src/lib/help/screens.json
  - src/components/help/HelpInsights.tsx
  - supabase/functions/ai-assistant/help.ts
  - supabase/functions/_shared/help-guide-ai.ts
  - supabase/functions/_shared/pii-redact.ts
  - supabase/functions/create-auditor/index.ts
  - supabase/migrations/20261028180000_help_conversations.sql
  - supabase/migrations/20261028190000_help_handover.sql
  - supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql
  - supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql
  - supabase/migrations/20260930050000_helpdesk.sql
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
covers: [HELP-01]
gaps: [NEW-shared-62]
status: current
last_verified: 5a172483
---

# The help assistant

The help assistant is the round help button at the bottom right of every back-office page. You type a
question such as "how do I approve timesheets?" and it shows the step-by-step guide for that task, with
links that take you to the right page. When no guide answers your question, you can send the
conversation to a real person and read their reply in the same place. It answers only from guides that
were written and checked against the app. It does not guess, it does not look at your organisation's
records, and it is not the place for client names or other personal details. If no guide fits, it says
so plainly. The phone app (`/m`) has no help button; it has its own Help page.

## Ask the help assistant how to do something

### What it's for
Find the step-by-step guide for a task without leaving the page you are on. Use it when you know what you
want to do but not where it is or which buttons to press.

### Who can do this
- Anyone signed in to the back office with an organisation: company admins, managers and platform admins, and employees and viewers. The button shows on every signed-in desktop page. It doesn't show on the sign-in and MFA screens, the public website, signing links, invitation links or the phone app.
- You see only the guides written for your role, and only those whose module your organisation has switched on. Platform admins see every module's guides.
- External auditor logins don't get the help button: their only role is the auditor role, and the panel is for organisation roles.
- AI search (see Rules behind it) is used only when your organisation has the AI Assistant module on, AI is set up, and the organisation's monthly AI allowance isn't used up.

### Before you start
- Don't type client names or personal details. The line under the question box says "Don't type client names or personal details — the assistant is about how to use the app."
- If an error message is on screen, you can paste it in as your question. When your question is the whole message, word for word, a guide that lists that message opens with **The message you saw**, then what it means and what to do. When you type only the start of the message or a piece of it, the guide opens with **If you saw this message** instead. A question that merely shares a few words with a message opens with the guide's steps, and the message is listed further down.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | The round help button at the bottom right of the page (**Open the help assistant**) |

Page: any back-office page, for example `/dashboard` · Panel: **Help assistant** · Tab: **Ask**

### Steps
1. Click the round help button at the bottom right of the page (**Open the help assistant**). The **Help assistant** panel opens on the **Ask** tab.
2. Type your question in your own words in the box at the bottom (it says "How do I…?").
3. Press Enter, or click the arrow button (**Ask**).
4. Read the first guide card, which opens by itself. Click the title of any other match to open it.
5. Follow the guide's numbered steps. Click **Take me there** beside a step, or at the bottom of the card, to open that page.

### What you see after
- At the top of the panel, "Step-by-step guides for this app." When AI search is available to you, it adds "If no guide matches your words, AI looks for the closest guide — it never makes up steps."
- "Here's the guide:" or "These guides match — the best match is first:" — up to three guides whose title, keywords, summary or error messages match your words.
- "AI picked {this guide or these guides} for your question:" — no guide matched your words, so AI search chose from your guides instead.
- "Looking for an answer…" — shows while AI search is working.
- Clicking **Take me there** closes the panel and opens the page. Your conversation is still there when you open the panel again.
- Instead of asking, you can click one of the suggested guides under the first message, or open **All guides** at the bottom of the panel and pick one.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "I don't have a guide for that." | No guide matched your words, and AI search wasn't available or found nothing. | Try other words, preferably the words you see on screen. Look through **All guides**, or click **Talk to a person**. |
| "Type a few words about what you're trying to do — for example the name of the page or the button." | Your question was too short to search: less than 2 characters once personal details are taken out. It isn't sent to AI search and isn't counted as an unanswered question. | Ask again in a few words. |
| "I couldn't get an answer from the AI." | AI search was asked to find a guide and failed. The line under it says why, and ends "No guide matched your words — try other words, or browse the guides below." | Do what that line says. Other words can still find a guide without AI. |
| "{AI search is} paused for now — too many questions went to the AI in a short time. You can ask again {when}." | Your organisation asked the AI more than 30 questions in the last minute (AI search shares this limit with the organisation's other AI Assistant requests), or the AI provider is busy. | Wait until the time shown, or try other words. |
| "Your organisation's monthly AI allowance is used up." | AI search can't run until the allowance resets at the start of next month. | Try other words, or look through **All guides**. Keyword search doesn't use the allowance. |
| "The AI didn't answer in time. Asking again may work." | The AI took longer than the assistant waits. | Ask again. |
| "The AI service had a problem just now. Asking again in a little while may work." | The AI provider failed for a moment. | Ask again in a little while. |
| "The AI service couldn't read this request, so the AI wasn't asked. If this keeps happening, reload the page." | ProtectorCare's AI service couldn't read what the page sent, which usually means this page is out of step with ProtectorCare's server. AI search stays on: your next question tries it again. | Ask again. If you see it again, reload the page. |
| "Couldn't reach ProtectorCare — check your internet connection, then ask again." | Your browser couldn't reach ProtectorCare. | Check your connection, then ask again. |
| "Your session has expired — sign in again, then ask again." | You have been signed out. | Sign in again, then ask again. |
| "Your organisation's own AI connection isn't working, so nothing was sent to the AI. An admin can check it under Settings → AI connection." | Your organisation connected its own AI, and that connection is failing. AI search doesn't switch to ProtectorCare's AI instead. | Ask a company admin to check the AI connection. Keyword search still works. |
| "{AI search isn't} working on ProtectorCare at the moment — ProtectorCare's AI provider is refusing its requests until ProtectorCare fixes its AI account." | ProtectorCare's own AI account is refusing requests. Nothing in your organisation causes it. | Use keyword search, or click **Talk to a person**. |
| "Couldn't check whether AI search is available ({reason}), so the AI wasn't asked." | The assistant couldn't find out whether AI search is on for you. | Try other words, or close the panel and ask again later. |
| "Couldn't check which modules your organisation has on, so guides for module pages are hidden. Reload to try again." | Your organisation's modules didn't load, so guides for module pages are hidden. Guides that need no module still show. | Reload the page. |

### Rules behind it
- Guides are matched to your words in your browser, by their title, keywords, summary and error messages. This needs no AI and no network. — *Source:* `src/lib/help/search.ts` · `"Pure functions, no network: the help assistant works"`
- You get only guides for your role and for modules your organisation has switched on, so a guide never sends you to a page you can't open. — *Source:* `src/lib/help/search.ts` · `"a guide to a page they can't open would be a dead end"`
- Who the panel answers as depends on your role: company admins, managers and platform admins get organisation-admin guides, employees and viewers get employee guides, and a login with neither (such as an external auditor) gets no panel. — *Source:* `src/lib/help/personas.ts` · `"if (opts.roles.some((r) => MANAGER_ROLES.includes(r))) return ["staff_admin"];"` ; `src/lib/help/personas.ts` · `"if (opts.roles.some((r) => r === "employee" || r === "viewer")) return ["staff_employee"];"` ; `supabase/functions/create-auditor/index.ts` · `"insert({ user_id: auditorId, role: "auditor" })"`
- AI search runs only when keyword search finds nothing, for organisation staff who aren't read-only and whose organisation has the AI Assistant module on. — *Source:* `src/lib/help/capabilities.ts` · `"const guidePickerPossible = o.staff && !o.readOnly && o.aiModuleOn && o.guides > 0"`
- Before AI search is offered, ProtectorCare checks that AI is set up, the module is on and the monthly allowance isn't used up. — *Source:* `supabase/functions/ai-assistant/help.ts` · `"guide_picker_available: usable && !readOnly && moduleOn && allowanceLeft,"`
- AI search can only pick from the guides it is sent, at most three. It never writes steps. — *Source:* `supabase/functions/_shared/help-guide-ai.ts` · `"Parse the model's reply into ids that exist in the catalogue (max 3)."`
- AI search is sent your question and the 40 guides closest to its words, never your whole guide list. — *Source:* `src/components/help/HelpAssistant.tsx` · `"never the whole visible library"` ; `src/lib/help/search.ts` · `"export const HELP_PICKER_CATALOGUE_MAX = 40;"`
- AI search runs only while your organisation has monthly AI allowance left. Each organisation can ask the AI 30 questions a minute, counting AI search and its other AI Assistant requests together. — *Source:* `supabase/functions/ai-assistant/help.ts` · `"Your organisation's monthly AI allowance is used up."` ; `supabase/functions/ai-assistant/help.ts` · `"export const HELP_GUIDE_RATE = { key: "ai-assistant", max: 30, windowSeconds: 60 };"` ; `supabase/functions/ai-assistant/help.ts` · `"the same counter the generic ai-assistant modes use"`
- After an AI search failure that asking again can't fix, AI search isn't tried again until you reload the page. An unreadable answer from the AI service, or a request it couldn't read, doesn't count: the next question tries AI search again. — *Source:* `src/components/help/HelpAssistant.tsx` · `"after a picker failure asking again can't fix, it is dropped for"` ; `src/components/help/HelpAssistant.tsx` · `"const PASSING_FAILURES: ReadonlySet<string> = new Set(["unknown", "invalid_help_request"]);"`
- A question shorter than 2 characters, once personal details are taken out, is never searched or sent to AI search, and isn't counted as an unanswered question. — *Source:* `src/components/help/HelpAssistant.tsx` · `"const HELP_MIN_QUESTION = 2;"` ; `src/components/help/HelpAssistant.tsx` · `"if (redactQuestion(question).length < HELP_MIN_QUESTION) {"`
- A guide card leads with one of its error messages only when your question quotes it: the whole message word for word ("The message you saw"), or its start or a piece of it ("If you saw this message"). Sharing words with a message isn't enough. — *Source:* `src/lib/help/search.ts` · `"Sharing words with a message is not enough"` ; `src/components/help/HelpAssistant.tsx` · `"const leadLabel = (lead: HelpErrorLead) => (lead.verbatim ? "The message you saw" : "If you saw this message");"`
- A question can be up to 300 characters. Email addresses, dates, phone and ID numbers, BSBs and account numbers are taken out before it is saved or sent anywhere. Names and street addresses can't be caught, which is why you are asked not to type them. — *Source:* `src/components/help/HelpAssistant.tsx` · `"maxLength={300}"` ; `supabase/functions/_shared/pii-redact.ts` · `"What it can NOT catch, by design: people's names and street addresses."`

### Related
- [Say whether a guide helped](#say-whether-a-guide-helped)
- [Talk to a person](#talk-to-a-person)
- [Find a page that isn't in your sidebar](getting-around.md#find-a-page-that-isnt-in-your-sidebar)
- [See which AI the help assistant uses](profile-notifications-appearance.md#see-which-ai-the-help-assistant-uses)

## Say whether a guide helped

### What it's for
Tell ProtectorCare whether a guide answered your question, so guides that miss can be fixed.

### Who can do this
- Anyone who can see guides in the help assistant. Logins with the external auditor role can't leave feedback.

### Before you start
- Ask a question or open a guide first, so a guide card is on screen.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | **Open the help assistant** → under an answer, or at the bottom of a guide card |

Page: any back-office page, for example `/dashboard` · Panel: **Help assistant**

### Steps
1. Under an answer, at **Did that answer your question?**, click **Yes** or **No**.
2. At the bottom of a guide card, next to **Was this helpful?**, click the thumbs-up or the thumbs-down.

### What you see after
- "Glad that helped." — after **Yes**.
- "Sorry about that — try asking another way, with the words you see on screen" — after **No**, with a **Talk to a person** button.
- "Thanks — {reply}" — after a thumb. The reply is "glad it helped." for a thumbs-up, or "we'll use that to improve this guide." for a thumbs-down.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't save your feedback — try again." | Your vote didn't reach ProtectorCare. | Click the thumb again. |
| "Read-only access can't leave feedback." | Your login has the external auditor role, which is read-only. | Nothing to do: auditor logins can't leave feedback. |

### Rules behind it
- **No** records your question as not answered, for PRTCAS to review. — *Source:* `src/components/help/HelpAssistant.tsx` · `"if (!yes) logMiss("not_answered", t.question, ids);"`
- Questions nobody could answer go to a summary only PRTCAS can read, so new guides follow what people actually ask. — *Source:* `src/components/help/HelpAssistant.tsx` · `"Questions nobody could answer go to the PRTCAS-only summary"` ; `src/components/help/HelpInsights.tsx` · `"Both summaries are PRTCAS-only RPCs"`
- Unanswered questions are kept for 180 days. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"delete from public.help_guide_misses where created_at < now() - interval '180 days';"`
- You have one thumb vote per guide version. Voting again on the same version replaces your earlier vote. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"on conflict (user_id, guide_id, guide_version) do update"`
- The question saved with a vote has personal numbers taken out and is cut to 200 characters. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"v_query := nullif(btrim(left(public._help_redact(left(coalesce(_query, ''), 2000)), 200)), '');"`

### Related
- [Ask the help assistant how to do something](#ask-the-help-assistant-how-to-do-something)
- [Talk to a person](#talk-to-a-person)

## Talk to a person

### What it's for
Send your question to a real person when no guide answers it. Their reply comes back into the same
conversation.

### Who can do this
- Any back-office login except read-only access, which never sees **Talk to a person**.
- Who answers depends on your login, and the panel tells you before you send:
  - Company admins, managers and platform admins: the ProtectorCare support team.
  - Employees and viewers with an employee record in their organisation: the organisation's Helpdesk when it has the Helpdesk module on, otherwise its admins and managers. If the organisation has neither, the question goes to the ProtectorCare support team.
  - Any other employee or viewer login: the ProtectorCare support team.

### Before you start
- Ask your question in the help assistant first. **Talk to a person** appears once something has been asked.
- Don't put client names or personal details in your message. The panel reminds you: "Don't include client names or personal details."
- A conversation can go to a person once. After that, you reply on the same request.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | **Open the help assistant** → **Ask** tab, under an answer that didn't help |

Page: any back-office page, for example `/dashboard` · Panel: **Help assistant** · Tab: **Ask**

### Steps
1. Ask your question on the **Ask** tab.
2. Click **Talk to a person**. It shows under "I don't have a guide for that." and after you click **No**. Typing "talk to a person" as a question opens it too.
3. Read who the conversation goes to, in the line that starts "This conversation goes to".
4. If it helps, type in the message box what you're trying to do or where you got stuck. This is optional.
5. Click **Send to a person**.

### What you see after
- "Sent to {audience}" — your conversation went to the person named: "the ProtectorCare support team", "your organisation's Helpdesk" or "your organisation's admins and managers".
- "Reference {ref} · {status}." — the request's reference and where it stands. A new request is "waiting for a reply".
- "A person will reply here, and you'll get a notification." — replies appear in this conversation and under **Your questions**.
- The person sees your questions, what the assistant showed you and your message: "They'll see your questions and what I showed you, and your message below — nothing else."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nobody is available to take questions right now." | There is nobody to send it to: ProtectorCare has no support team set up to take questions, and your login has no organisation desk to send it to instead. | Nothing you change will fix this. Look through **All guides**, or ask a colleague. |
| "You've sent a lot of questions today. Reply on one you already sent instead." | You reached the daily limit: 10 questions a day to ProtectorCare, or 20 requests a day to your organisation's desk. | Open the request under **Your questions** and reply there. |
| "This conversation is already with a person — reply below instead." | This conversation was sent to a person already. | Reply in the conversation below. |
| "This conversation couldn't be saved, so it can't be sent to a person yet. Check your connection and press Send again — it will try to save it again." | Your questions weren't saved, so there was nothing on the server to send. | Check your connection, then click **Send to a person** again. |
| "You've started a lot of help conversations today, so this one can't be saved or sent. Carry on in one you already have under Your questions." | You started 100 help conversations in the last 24 hours. | Open a conversation under **Your questions** and carry on there. |
| "Read-only access can't contact support." | Your login has the external auditor role, which is read-only. | Ask someone without read-only access to send the question. |
| "Couldn't {action}. Try again in a minute." | Checking who can answer, or sending your question, failed for another reason, usually the connection. | Wait a minute, then click **Send to a person** again. |

### Rules behind it
- Company admins, managers and platform admins always go to ProtectorCare: the organisation desk is tried only for logins that aren't organisation staff. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"if not public.is_tenant_staff(v_uid) then"` ; `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"SELECT public.has_role(_uid,'manager'::app_role)"`
- A login with an employee record in its own organisation goes to that organisation, as long as it has the Helpdesk module on or at least one admin or manager to receive it. — *Source:* `supabase/migrations/20260930050000_helpdesk.sql` · `"kind := 'worker'; tenant := e.tenant_id;"` ; `supabase/migrations/20261028190000_help_handover.sql` · `"if r.kind = 'worker' and (public._helpdesk_enabled(r.tenant) or public._support_contacts(r.tenant) > 0) then"`
- A question goes to ProtectorCare only while it has at least one support operator. Otherwise nobody is offered. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"if public._prtcas_tenant_id() is not null and exists (select 1 from public._prtcas_operator_ids()) then"` ; `src/lib/help/handover.ts` · `"export const HANDOVER_NO_OPERATORS = "Nobody is available to take questions right now.";"`
- What is sent is built on the server from your saved conversation (questions already redacted) and your message, which is redacted the same way. Nothing from your organisation's records is sent. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"Never records from the organisation."` ; `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"v_msg text := nullif(left(public._help_redact(_message), 1000), '');"`
- A long conversation is cut to 5,000 characters from its oldest part, never your question. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"v_body := public._help_handover_body(v_conv.id, v_msg, 5000, v_note);"`
- One login can send ProtectorCare 10 questions a day. Its organisation's desk takes 20 requests a day from one login, counting requests raised anywhere, not only from the help assistant. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if v_recent >= 10 then"` ; `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if v_recent >= 20 then raise exception 'too_many_requests'"`
- A conversation is sent to a person once. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"raise exception 'already_with_a_person'"`
- Read-only access never gets **Talk to a person**. — *Source:* `src/components/help/HelpAssistant.tsx` · `"const canHandOver = !isReadOnly &&"`

### Related
- [Read replies and reopen your questions](#read-replies-and-reopen-your-questions)
- [Ask the help assistant how to do something](#ask-the-help-assistant-how-to-do-something)

## Read replies and reopen your questions

### What it's for
Find a question you asked earlier, read a person's reply and answer it. Every question you ask is saved
under **Your questions** for you to come back to.

### Who can do this
- Any back-office login except read-only access, which doesn't see the **Your questions** tab.

### Before you start
- A conversation is kept for 180 days after it was last added to, then deleted. The empty tab says so: "Questions you ask are kept here for 180 days."

### Where
| You are | How to get there |
|---|---|
| Any back-office role | **Open the help assistant** → **Your questions** tab |
| After ProtectorCare replies | The bell notification "ProtectorCare replied to your question" opens the help assistant on that conversation |
| After your organisation replies | Open **Your questions** to read the reply (see Not available) |

Page: any back-office page; the ProtectorCare reply notification opens `/dashboard` · Panel: **Help assistant** · Tab: **Your questions**

### Steps
1. Click the round help button at the bottom right of the page (**Open the help assistant**).
2. Open the **Your questions** tab.
3. Click the conversation you want. The line under each title says where it stands.
4. Read the person's reply under **Sent to** in the conversation.
5. Type your answer in the reply box.
6. Click **Send reply**.

### What you see after
- Each conversation shows one of "Answered", "Not answered yet", "Asked", "With a person", "A person replied" or "Resolved by a person". The tab lists your 30 most recent conversations.
- Your reply appears in the conversation. Replying to a request that was resolved opens it again.
- "This request is closed. Ask a new question to start again." — a closed request has no reply box.
- To start again, click **New question**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That request is closed. Ask a new question to start again." | The person closed the request. A closed request can't be reopened. | Click **New question** and ask again. |
| "Your reply was sent. Couldn't refresh the conversation, so anything newer won't show until you reopen it from Your questions." | Your reply went through, but the conversation didn't reload. | Don't send it again. Reopen the conversation from **Your questions** later. |
| "Couldn't {action}. Try again in a minute." | Your reply didn't go through, usually because of the connection. | Wait a minute, then click **Send reply** again. |
| "Couldn't open that conversation. You'll find it under Your questions." | A notification link couldn't open the conversation. | Open it from the **Your questions** tab. |
| "Those guides aren't available to you any more. Ask again for an up-to-date answer." | The guides shown in that answer have changed or are no longer yours (for example, a module was switched off). | Ask the question again. |
| "Couldn't load your questions" | Your saved conversations didn't load. | Close the panel and open **Your questions** again. |
| "Your questions aren't being saved right now, so this conversation won't appear under Your questions." | Saving this conversation failed. You can still read the answers. | Carry on. To send it to a person, click **Send to a person**: it tries to save the conversation again. |
| "You've started a lot of help conversations today, so this one isn't being saved under Your questions. Carry on in one you already have there." | You started 100 help conversations in the last 24 hours. | Carry on in a conversation under **Your questions**. |

### Rules behind it
- Only you can read your conversations. They belong to you, not to your organisation. — *Source:* `supabase/migrations/20261028180000_help_conversations.sql` · `"each one limited to the caller's OWN conversations"` ; `supabase/migrations/20261028180000_help_conversations.sql` · `"A conversation belongs to a person,"`
- A daily job deletes conversations nobody has added to for 180 days. — *Source:* `supabase/migrations/20261028180000_help_conversations.sql` · `"delete from public.help_conversations where updated_at < now() - interval '180 days';"`
- The tab lists your 30 most recent conversations. — *Source:* `src/components/help/HelpAssistant.tsx` · `"myConversations(30)"`
- A reopened conversation is checked against today's guides, so it never shows a guide you can no longer open. — *Source:* `src/components/help/HelpAssistant.tsx` · `"re-validated against today's screens and guides"`
- A ProtectorCare reply sends a notification that opens the help assistant on your conversation. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"'ProtectorCare replied to your question'"` ; `supabase/migrations/20261028190000_help_handover.sql` · `"coalesce('?help=' || _conversation_id::text, '')"`
- A reply from your organisation's desk sends the notification it sends for any support request, with that request's link. The reply also shows in your conversation. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"else 'Reply to your request ' || public._helpdesk_ref(t.ticket_no) end,"` ; `supabase/migrations/20260930050000_helpdesk.sql` · `"select case _kind when 'worker' then '/worker?tab=tickets'"`
- Replying to a resolved request opens it again, whether it went to ProtectorCare or to your organisation. A closed request takes no more replies. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"set status = case when status = 'resolved' then 'open' else status end,"` ; `supabase/migrations/20261028190000_help_handover.sql` · `"raise exception 'ticket_closed'"` ; `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"set status = case when status in ('resolved','waiting') then 'open' else status end,"`

### Not available
> When your organisation's own desk replies, the bell notification "Reply to your request {ref}" doesn't open the help assistant. If your login is linked to a staff record, it links to the Worker Portal's support list, which managers and viewers can't open. Open **Your questions** to read the reply instead (NEW-shared-62).

### Related
- [Talk to a person](#talk-to-a-person)
- [Ask the help assistant how to do something](#ask-the-help-assistant-how-to-do-something)
