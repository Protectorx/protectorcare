---
title: Support inbox
personas: [prtcas_operator]
roles: [platform_admin, company_admin]
modules: []
routes: [/admin/support-inbox, /admin/support-inbox?view=insights]
sources:
  - src/pages/admin/SupportInbox.tsx
  - src/components/help/HelpInsights.tsx
  - src/components/AppSidebar.tsx
  - src/lib/admin-design.ts
  - src/components/QueryError.tsx
  - src/components/help/HelpAssistant.tsx
  - src/lib/help/capabilities.ts
  - src/App.tsx
  - supabase/migrations/20261028190000_help_handover.sql
  - supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql
  - supabase/migrations/20261028170000_help_guide_misses.sql
  - supabase/migrations/20261001020000_mfa_policy_help_feedback.sql
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
covers: [op-support-reply, op-support-internal-note, op-support-status, op-help-insights]
gaps: [GAP-081]
status: current
last_verified: 5a172483
---

# Support inbox

The Support inbox is where ProtectorCare answers people the help assistant couldn't help. When someone
clicks "Talk to a person" in the help assistant, their conversation comes here as a question with a
reference that starts with `PS-`. Organisation admins and staff, plan managers, support coordinators and
providers send their questions here. A worker's question normally goes to their own organisation's
Helpdesk or managers instead, and comes here only when that organisation has nobody to receive it. You
reply in the inbox, and the person reads your reply in their help assistant. The second tab lists what
people asked the help assistant that nobody answered, and how they rated its guides, so you can decide
which guides to write or fix next. Only [PRTCAS operators](../_glossary.md#prtcas) can open it.

## Answer a question sent to ProtectorCare

### What it's for
Reply to a question someone sent to ProtectorCare with "Talk to a person" in the help assistant. They read
your reply in their help assistant, under their questions.

### Who can do this
- PRTCAS operators: a platform_admin, or a company_admin of the PRTCAS organisation. The page has a
  PRTCAS-only gate, so anyone else who opens its address lands on the dashboard. The server checks again
  on every reply.

### Before you start
- You are in the **PRTCAS platform admin** view of **Signed in as**, so the **Support inbox** link shows in the sidebar.
- The question is not **Closed**. A closed question has no reply box.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Sidebar → **Operations** → **Support inbox**. The link shows a count of questions waiting on PRTCAS. It is hidden while **Signed in as** is set to the tenant-admin view. |
| Following a notification | In the notification bell, click a "New support question" or "Reply on" notification. It opens the inbox with that question already open. |

Page: `/admin/support-inbox` · Tab: **Questions sent to us**

### Steps
1. Open **Support inbox** in the sidebar. `→ /admin/support-inbox`
2. On the **Questions sent to us** tab, keep the **Open** filter. It lists questions that are new or in progress.
3. Find the question. A question that needs an answer has "waiting on us" after its reference.
4. Click **Open** on the question's row.
5. Read **What they sent (from the help assistant, redacted)** and the messages under it.
6. Type your answer in the box under the messages. Leave **Internal note (not sent to them)** unticked.
7. Click **Send reply**.

### What you see after
- "Reply sent — they'll see it in their help assistant" — for organisation admins and staff, plan managers and support coordinators the message ends "and get a notification". For providers and workers it doesn't, because their pages may not show the notification bell.
- A **New** question moves to **In progress**, and if nobody was handling it, your name appears next to **Handled by**. It no longer shows "waiting on us" until they reply.
- Where their pages have the notification bell, they see "ProtectorCare replied to your question", which opens their help assistant on the conversation. Under **Your questions** it reads "A person replied".
- You can still reply to a **Resolved** question. It stays resolved.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This question is closed." | Someone closed the question while you had it open. A closed question takes no more replies. | Write to them from the email address shown on the question if they still need an answer. |
| "Not found — it may have been changed by someone else." | The question no longer exists. It is removed when the person's login is deleted. | Reload the page. |
| "Only PRTCAS operators can do that." | Your login is no longer a PRTCAS operator, so the server refused the reply. | Ask a platform_admin to check your role. |
| "This is a loading error, not an empty list." | The list of questions couldn't be loaded. The box above it says why. | Click **Try again**. |

### Rules behind it
- Only PRTCAS operators can open the page or reply: a platform_admin, or a company_admin of the organisation marked as the platform. — *Source:* `src/App.tsx` · `"<PrtcasOnly><SupportInbox />"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"t.is_platform is true"`
- Every inbox action calls a server function that refuses anyone who isn't a PRTCAS operator. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"v_uid uuid := public._require_prtcas();"`
- A reply moves a new question to in progress, records the first response time, makes you the handler if it had none, and notifies the person. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"status = case when status = 'open' and not v_internal then 'in_progress' else status end"` ; `supabase/migrations/20261028190000_help_handover.sql` · `"assigned_to = coalesce(assigned_to, v_uid)"`
- The notification opens the page their help assistant lives on, with that conversation open. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"coalesce('?help=' || _conversation_id::text, '')"`
- The success message promises a notification only to organisation staff, plan managers and support coordinators. — *Source:* `src/lib/help/capabilities.ts` · `"if (persona === "provider") return hasTenant === true;"` ; `src/pages/admin/SupportInbox.tsx` · `"replyNotifies(persona, null)"`
- A question shows "waiting on us" while it is new or in progress and the person wrote last (or nobody has written yet). Internal notes don't count. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"where m.ticket_id = _ticket and not m.is_internal and m.author_kind in ('requester', 'support')"`
- The sidebar count on **Support inbox** is the number of new or in-progress questions waiting on PRTCAS. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"'support_inbox', case when v_prtcas then"`
- **Send reply** stays greyed out until the box has text, and the box stops at 5,000 characters. — *Source:* `src/pages/admin/SupportInbox.tsx` · `"disabled={!reply.trim() || post.isPending}"` ; `src/pages/admin/SupportInbox.tsx` · `"maxLength={5000}"`

### Not available
> There is no way to assign a question to a colleague. **Handled by** shows whoever first replied, added a note or changed the status. There is no search, and each filter lists at most the 200 most recently active questions. (GAP-081)

### Related
- [Add an internal note to a support question](#add-an-internal-note-to-a-support-question)
- [Resolve, reopen or close a support question](#resolve-reopen-or-close-a-support-question)
- [Tell who sent a support question and what they asked](#tell-who-sent-a-support-question-and-what-they-asked)

### Help guide
```help-guide
id: op-reply-support-question
version: 1
keywords: [support inbox, reply, question, ticket, ps-, talk to a person, answer support, assign, assign to colleague, handled by, waiting on us]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/support-inbox
```

## Add an internal note to a support question

### What it's for
Leave a note on a support question for other PRTCAS operators. The person who asked never sees it, and
nobody is notified.

### Who can do this
- PRTCAS operators: a platform_admin, or a company_admin of the PRTCAS organisation. The server checks
  again when you add the note.

### Before you start
- The question is not **Closed**. A closed question has no note box.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Sidebar → **Operations** → **Support inbox** (shown in the **PRTCAS platform admin** view of **Signed in as**) |

Page: `/admin/support-inbox` · Tab: **Questions sent to us**

### Steps
1. Open **Support inbox** in the sidebar. `→ /admin/support-inbox`
2. Click **Open** on the question's row.
3. Tick **Internal note (not sent to them)**.
4. Type the note in the box, whose hint now reads **Internal note — only PRTCAS sees it**.
5. Click **Add note**.

### What you see after
- "Internal note added — only PRTCAS sees it." — the note appears in the messages with an **Internal** tag.
- The status doesn't change and the person isn't told. A question that was "waiting on us" still is.
- The tick box clears after each note, so the next thing you send is a reply unless you tick it again.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This question is closed." | Someone closed the question while you had it open. Nothing more can be added to it. | Nothing to do: a closed question takes no more notes. |
| "Only PRTCAS operators can do that." | Your login is no longer a PRTCAS operator. | Ask a platform_admin to check your role. |

### Rules behind it
- Internal notes are never shown to the person who asked: their help assistant reads only the messages that aren't internal. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"from public.platform_support_messages m where m.ticket_id = s.id and not m.is_internal"`
- A note doesn't change the status or the first response time, and it sends no notification. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"set first_response_at = case when v_internal then first_response_at"` ; `supabase/migrations/20261028190000_help_handover.sql` · `"perform public._support_notify_requester(t, 'ProtectorCare replied to your question', t.subject, 'info');"`
- A note still makes you the handler when the question had none. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"assigned_to = coalesce(assigned_to, v_uid)"`
- After a note is added the box and the tick box are cleared. — *Source:* `src/pages/admin/SupportInbox.tsx` · `"setReply(""); setInternal(false);"`

### Related
- [Answer a question sent to ProtectorCare](#answer-a-question-sent-to-protectorcare)

### Help guide
```help-guide
id: op-internal-note
version: 1
keywords: [internal note, private note, note, support inbox]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/support-inbox
```

## Resolve, reopen or close a support question

### What it's for
Move a support question on when it is answered, when it turns out not to be sorted, or when it is
finished. The person is told when it is resolved or closed.

### Who can do this
- PRTCAS operators: a platform_admin, or a company_admin of the PRTCAS organisation. The server checks
  again on every change.

### Before you start
- The question is not **Closed**. A closed question has no buttons.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Sidebar → **Operations** → **Support inbox** (shown in the **PRTCAS platform admin** view of **Signed in as**) |

Page: `/admin/support-inbox` · Tab: **Questions sent to us**

### Steps
1. Open **Support inbox** in the sidebar. `→ /admin/support-inbox`
2. Choose the filter that holds the question: **Open** for new or in progress, **Resolved / closed**, or **All**.
3. Click **Open** on the question's row.
4. For a **New** or **In progress** question, click **Mark resolved**.
5. For a **Resolved** question, click **Reopen** to put it back in progress, or **Close** under the reply box to finish it for good.

### What you see after
- "Marked {status} — recorded in the audit log." — {status} is resolved, in progress or closed. A note "Status changed from {old} to {new}." is added to the messages, tagged **Internal**.
- When it is resolved or closed, the person is notified "Your question {ref} is {status}". A resolved one also invites them to reply if it isn't sorted.
- The list reloads, so a question you resolve leaves the **Open** filter: find it under **Resolved / closed**.
- If the person replies to a resolved question, it goes back to **New** and you are notified "Reply on {ref}", saying the request is open again.
- A closed question shows no reply box and no buttons. Their help assistant says "This request is closed. Ask a new question to start again."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing to change." | The question already has that status. Someone else probably changed it at the same time. | Reload the page to see its current status. |
| "This question is closed." | Someone closed the question. A closed question can't change status. | Nothing to do: it is finished. |
| "Not found — it may have been changed by someone else." | The question no longer exists. | Reload the page. |

### Rules behind it
- The buttons follow the status: **Mark resolved** for a new or in-progress question; **Reopen** (back to in progress) and **Close** for a resolved one; none for a closed one. — *Source:* `src/pages/admin/SupportInbox.tsx` · `"if (s === "open" || s === "in_progress") return [{ status: "resolved", label: "Mark resolved" }];"` ; `src/pages/admin/SupportInbox.tsx` · `"{ status: "in_progress", label: "Reopen", variant: "outline" }"`
- Closed is final: the server refuses any change, reply or note on a closed question. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"if t.status = 'closed' then raise exception 'ticket_closed'"`
- Every status change is written to the audit log of the PRTCAS organisation. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"'platform_support_status', 'platform_support_tickets'"`
- A reply from the person reopens a resolved question as new, and they can't reply to a closed one. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"set status = case when status = 'resolved' then 'open' else status end"` ; `supabase/migrations/20261028190000_help_handover.sql` · `"hint = 'This request is closed. Ask a new question.'"`
- The person is notified only when a question becomes resolved or closed, not when it is reopened. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"if n.status in ('resolved', 'closed') then"`

### Not available
> A **Closed** question can't be reopened or answered by anyone, and the person can't reply to it. Leave it **Resolved** while they might still need help: their reply reopens it. Both the row's own button and the button under the reply box on a resolved question read **Close**: the one on the row only folds the row away, the one under the reply box closes the question for good. A notification link to a question that has since been resolved or closed opens on the **Open** filter, where that question isn't listed: choose **Resolved / closed** to find it. (GAP-081)

### Related
- [Answer a question sent to ProtectorCare](#answer-a-question-sent-to-protectorcare)

### Help guide
```help-guide
id: op-resolve-support
version: 1
keywords: [resolve, close ticket, reopen, mark resolved, support status, closed, new, in progress, status meaning]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/support-inbox
```

## Tell who sent a support question and what they asked

### What it's for
Read who sent a question, what kind of login they used, which organisation or firm they belong to, and
what the help assistant showed them before they asked for a person.

### Who can do this
- PRTCAS operators: a platform_admin, or a company_admin of the PRTCAS organisation.

### Before you start
Nothing is needed. This only reads the question.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Sidebar → **Operations** → **Support inbox** (shown in the **PRTCAS platform admin** view of **Signed in as**) |

Page: `/admin/support-inbox` · Tab: **Questions sent to us**

### Steps
1. Open **Support inbox** in the sidebar. `→ /admin/support-inbox`
2. Read the **From** column: the person's name, and under it their kind of login and their organisation.
3. Click **Open** on the question's row.
4. Read **Email:** and **Handled by:** at the top.
5. Read **What they sent (from the help assistant, redacted)**.

### What you see after
- The kind of login is one of **Organisation admin**, **Organisation staff**, **Plan manager**, **Support coordinator**, **Provider / subcontractor** or **Worker**, followed by their organisation, or their firm when they have no organisation.
- **(applicant)** after the kind means they belong to a firm that ProtectorCare is still onboarding. The firm name after it is in quotes because it is what they typed when they registered, not a verified organisation.
- **Handled by:** shows "nobody yet" until an operator replies, adds a note or changes the status.
- **What they sent (from the help assistant, redacted)** starts "Sent from the help assistant." and gives their own message after "Message:", if they wrote one. Then each step of the conversation follows on its own line: "Asked:" for each question, "Shown guides:" for the guides it showed, and "No answer found" where it had nothing.
- When the conversation was too long, the oldest lines are left out, and a line says how many earlier lines "of the conversation left out to fit".
- "No open questions." means nothing is new or in progress.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No open questions." | Nothing is new or in progress. | Choose **Resolved / closed** or **All** to see the rest. |
| "This is a loading error, not an empty list." | The list of questions couldn't be loaded. The box above it says why. | Click **Try again**. |

### Rules behind it
- The kind of login is worked out on the server from the login itself, not from what the browser says. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"v_persona := public._help_persona_for(v_uid, v_conv.persona);"`
- An applicant belongs to a firm whose status is anything but active, rejected or exited. Their firm name is put on one line, cut to 120 characters and quoted. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"and b.status not in ('active', 'rejected', 'exited')"` ; `src/pages/admin/SupportInbox.tsx` · `"(t.requester_applicant ? " (applicant)" : "")"`
- For everyone else the organisation shown is their organisation, or else their oldest active firm. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"their organisation, or else their oldest active firm"`
- A worker's question goes to their own organisation's Helpdesk, or its admins and managers, when it has either. Everyone else's comes here. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"a worker (an employees login in their organisation) → their own organisation"`
- One login can send at most 10 questions to ProtectorCare in any 24 hours, and each conversation can be sent once. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if v_recent >= 10 then"` ; `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"raise exception 'already_with_a_person'"`
- What they sent is built on the server from the stored conversation, kept to 5,000 characters, with email addresses, dates, and phone and ID numbers removed. Names and street addresses are not removed. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"v_body := public._help_handover_body(v_conv.id, v_msg, 5000, v_note);"` ; `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"Names and street addresses can't be told apart"`

### Related
- [Answer a question sent to ProtectorCare](#answer-a-question-sent-to-protectorcare)

## Review unanswered questions and guide feedback

### What it's for
See which questions the help assistant couldn't answer, and how people rated its guides, to decide which
guides to write or fix next.

### Who can do this
- PRTCAS operators: a platform_admin, or a company_admin of the PRTCAS organisation. Both lists come from
  server functions that refuse everyone else.

### Before you start
Nothing is needed. This tab only reads; nothing is changed from it.

### Where
| You are | How to get there |
|---|---|
| PRTCAS operator (platform_admin or PRTCAS company_admin) | Sidebar → **Operations** → **Support inbox** → **Unanswered questions & guide feedback** tab |

Page: `/admin/support-inbox?view=insights` · Tab: **Unanswered questions & guide feedback** (`?view=insights`)

### Steps
1. Open **Support inbox** in the sidebar. `→ /admin/support-inbox`
2. Open the **Unanswered questions & guide feedback** tab. `→ /admin/support-inbox?view=insights`
3. Under **Unanswered questions**, pick the period: the last 7, 30 or 90 days. It starts at 30.
4. Read each row's **Question**, **Why**, **Times**, **Last asked** and **What it showed**.
5. Under **Guide feedback (all time)**, compare **Helpful** and **Not helpful** for each guide, and read **Recent “not helpful” questions**.
6. Pass a question that keeps coming back as **No answer found**, or a guide with many **Not helpful** votes, to whoever maintains the documentation, to write or fix the guide.

### What you see after
- **No answer found** also counts off-topic questions, and questions asked where AI answers aren't on offer. **Answer didn't help** means they said the answer didn't answer their question. **AI couldn't be reached** marks an outage, not a missing guide.
- The same question asked several times is one row, in lower case, with the number of times in **Times**.
- Votes are kept for each version of a guide. "the guide is now version {n}" under a guide means it has changed since those votes, so judge the new version by the new votes.
- "(no longer in the library)" after a name means that guide has been removed.
- "No unanswered questions in the last {n} days." or "Nobody has rated a guide yet." means there is nothing to show yet.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This is a loading error, not an empty list." | One of the two lists couldn't be loaded. The box says which, and why. The other list still shows. | Click **Try again**. |
| "The summary came back in a form this page doesn't recognise." | The server's answer wasn't a list this page can read. | Click **Try again**. If it keeps happening, report it to the engineering team. |

### Rules behind it
- Both lists are for PRTCAS operators only and cover every organisation. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"perform public._require_prtcas();"` ; `supabase/migrations/20261001020000_mfa_policy_help_feedback.sql` · `"perform public._require_prtcas();"`
- Questions are grouped by their lower-case text, and the 200 most-asked are shown. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"group by reason, lower(query)"`
- Each question is cleaned on the server before it is stored, and kept to 200 characters. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"v_query := btrim(left(public._help_redact(left(coalesce(_query, ''), 2000)), 200));"`
- One login records at most 30 unanswered questions an hour, plus 30 asked during an outage, so nobody can flood the list. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"Thirty unanswered questions have been recorded from this login in the last hour."`
- Some questions are never recorded: one too short to search (under 2 characters once personal details are taken out), and, on the Provider Portal, one that went unanswered only because the check of who runs the provider's workspace had failed. — *Source:* `src/components/help/HelpAssistant.tsx` · `"It is never counted as a missing guide"` ; `src/components/help/HelpAssistant.tsx` · `"A failed provider lookup is not demand for a guide, so it isn't counted at all."` ; `src/components/help/HelpAssistant.tsx` · `"say so, and count no missing guide."`
- Unanswered questions older than 180 days are deleted every day. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"delete from public.help_guide_misses where created_at < now() - interval '180 days';"`
- Guide feedback is counted for each guide and version, with the 10 latest "not helpful" questions. — *Source:* `supabase/migrations/20261001020000_mfa_policy_help_feedback.sql` · `"order by f2.updated_at desc limit 10"`
- A guide is changed by changing the documentation page it is built from, and its version goes up when its text changes. — *Source:* `docs/platform/README.md` · `"so a guide always says what its page says."` ; `docs/platform/README.md` · `"When a guide's reader-facing text changes"`

### Related
- [Answer a question sent to ProtectorCare](#answer-a-question-sent-to-protectorcare)

### Help guide
```help-guide
id: op-unanswered-questions
version: 1
keywords: [unanswered, guide feedback, not helpful, misses, unanswered questions, help assistant, guide votes]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/support-inbox?view=insights
```
