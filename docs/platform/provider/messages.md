---
title: Messages with PRTCAS, clients and workers
personas: [provider]
roles: []
modules: []
routes: [/provider-portal/messages]
sources:
  - src/pages/subcontractor/SubMessages.tsx
  - src/hooks/use-subcontractor-workspace.ts
  - src/pages/subcontractor/SubcontractorShell.tsx
  - src/pages/subcontractor/SubPortals.tsx
  - src/components/AppSidebar.tsx
  - src/components/AppLayout.tsx
  - src/components/NotificationCenter.tsx
  - supabase/migrations/20261002021200_subcontractor_space_messages.sql
  - supabase/migrations/20260928140000_subcontractor_design.sql
  - supabase/migrations/20261002020800_subcontractor_space_workspace.sql
covers: [PR-08]
gaps: [NEW-provider-11, NEW-provider-12, NEW-provider-61]
status: current
last_verified: 444becf
---

# Messages with PRTCAS, clients and workers

Messages is the part of the provider workspace where a care-provider subcontractor talks to
[PRTCAS](../_glossary.md#prtcas) operations, to its own clients and to its own workers, all in one list
of conversations. Under [BR-1](../_glossary.md#br-1) your business works under PRTCAS, so PRTCAS is
always one of the people you can message. Your workers read and reply in the worker app, and your clients
in their phone portal. Messages are text only: you can't attach a file. You can't message your clients'
family members from here. Field workers don't use this page. A business that works in a
[subcontractor space](../_glossary.md#subcontractor-space) and a business with its own legacy workspace
use the same page, but their conversations are held in different places (see the rules under each task).

## Message PRTCAS, a client or a worker

### What it's for
Start a conversation with PRTCAS operations, one of your clients or one of your workers. If you already
have a conversation with that person, your message is added to it.

### Who can do this
- Owners and admins of a business that works in a PRTCAS space. Each time you send, the server checks that your login is an active owner or admin of an approved space that hasn't left PRTCAS.
- Company admins and managers of a legacy workspace (a business that still runs its own workspace). Each time you send, the server checks that you are still a company admin or manager of that workspace, or an active owner or admin of your business.
- Field workers can't open Messages. They are sent back to the Provider Portal overview, and they message you from the worker app instead.

### Before you start
- To message a client, the client needs a portal login. PRTCAS sends the client's portal invite when it activates the client. **My portals** shows each client's portal status.
- To message a worker, the worker must be active in **My workers** and have a login linked to their worker record.
- A message can be up to 4,000 characters of text.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | In the menu across the top of any workspace page, click **Messages**. |
| Owner or admin of a legacy workspace | Sidebar → **Communications** → **Messages** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/messages` in your browser. |

Page: `/provider-portal/messages`

### Steps
1. Open **Messages**. `→ /provider-portal/messages`
2. Click **New message**.
3. In **To**, choose who the message is for: **PRTCAS operations**, a client (marked (client) after their name) or a worker (marked (worker) after their name).
4. Type your message in the **Write a message** box.
5. Click **Send**.

### What you see after
- "Reply sent" — your message to PRTCAS operations is sent. You see these words even for your first message to PRTCAS.
- "Message sent" — your message to the worker is sent. The worker reads it and replies in the worker app.
- "Message sent — your client reads it in their portal" — your message is sent, and your client gets a notification, "New message from {business}", that opens Messages in their phone portal.
- The window closes and the conversation moves to the top of your list.
- **To** starts on **PRTCAS operations**. If you already have a conversation with PRTCAS, **Open your conversation with PRTCAS** appears under **To**: click it to read that conversation before you write.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That client doesn't have a portal login yet, so they can't receive messages." | The client has no portal login, so nothing was sent. | Check the client in **My portals**. PRTCAS sends the portal invite, so contact PRTCAS if it hasn't gone out. |
| "That client's portal access is suspended, so they can't receive messages." | The client's portal access has been suspended, so nothing was sent. | Contact PRTCAS. |
| "That worker hasn't signed in to the worker app yet, so they can't receive messages." | The worker's record has no login linked to it, or the worker is no longer active in your business. Nothing was sent. | Check the worker in **My workers**. |
| "Only your organisation's owners and managers can do this." | Your login no longer manages your business (as an active owner or admin, or in a legacy workspace as a company admin or manager), or the client is no longer an active client allocated to your business. Nothing was sent. | Reload the page. If it keeps happening, contact PRTCAS. |
| "Couldn't load your clients' portal logins — only PRTCAS and workers are listed." | The list of your clients didn't load, so **To** shows only PRTCAS and your workers. | Click **Cancel** and try again shortly. |
| "None of your clients has a portal login yet, so they can't be messaged here." | No client allocated to your business has a portal login yet. | Message PRTCAS or a worker instead, or check your clients in **My portals**. |
| "Something went wrong — please try again." | The message couldn't be sent for another reason. | Try again. If it keeps happening, contact PRTCAS. |

### Rules behind it
- The first time you message PRTCAS, a conversation is created in PRTCAS's own workspace with you and PRTCAS's managers and company admins in it. Each owner or admin of your business who messages PRTCAS gets a conversation of their own, which the others don't see. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"values (b.tenant_id, 'direct', b.name || ' — PRTCAS operations', v_uid)"` ; `supabase/migrations/20260928140000_subcontractor_design.sql` · `"where pr.tenant_id = b.tenant_id and ur.role in ('manager'::app_role, 'company_admin'::app_role) and ur.user_id <> v_uid;"`
- Once you have a conversation with PRTCAS, every new message to PRTCAS is added to it instead of starting another. — *Source:* `src/pages/subcontractor/SubMessages.tsx` · `"sendPrtcas.mutate({ threadId: prtcas?.id ?? null, body: text }"`
- **To** lists your active workers whose record is linked to a login (never yourself), and your clients who have a portal login, whether or not they have signed in yet. — *Source:* `src/pages/subcontractor/SubMessages.tsx` · `"(workers.data ?? []).filter((w) => w.user_id && w.user_id !== user?.id)"` ; `src/pages/subcontractor/SubMessages.tsx` · `"u.kind === "client" && (u.status === "active" || u.status === "invited")"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"when (select au.last_sign_in_at from auth.users au where au.id = mine.puser) is null then 'invited'"`
- The server sends to a client only while they are an active client allocated to your business and their portal access isn't suspended. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"join public.clients m on m.id = cp.client_id and m.deleted_at is null and m.status = 'active'"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"raise exception 'client_portal_suspended';"`
- The server sends to a worker only while they are active in your business and have a login. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"where e.id = _employee_id and e.is_active and e.deleted_at is null"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"if v_worker is null then raise exception 'worker_has_no_login'; end if;"`
- A conversation you start with a client or a worker has just the two of you in it, so the other owners and admins of your business don't see it. Messaging the same person again adds to that conversation. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"(select count(*) from public.thread_participants a where a.thread_id = mt.id) = 2"`
- In a PRTCAS space, your conversations with your workers and clients are held by PRTCAS and kept apart for your business. In a legacy workspace they are held in your own workspace. Your conversation with PRTCAS is held by PRTCAS either way. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"A space's own conversations (with its workers and its clients) live in the PRTCAS tenant, partitioned by"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"v_home := coalesce(v_own, v_umbrella);"`
- A message to a client from **New message** also sends them a notification that opens Messages in their phone portal. A reply from the conversation window, and any message to a worker or to PRTCAS, sends no notification. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"'New message from ' || coalesce(v_sub, 'your provider')"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"'/m/p/messages'"`
- The message box stops at 4,000 characters and **Send** stays greyed out until you type something. The server checks the same limit. — *Source:* `src/pages/subcontractor/SubMessages.tsx` · `"maxLength={4000}"` ; `src/pages/subcontractor/SubMessages.tsx` · `"disabled={!body.trim() || pending}"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"if length(_body) > 4000 then raise exception 'message_too_long'; end if;"`
- Messages opens in the PRTCAS space frame for an active owner or admin of an approved space, and in the full app for a company admin or manager of a legacy workspace. Everyone else is sent back to the Provider Portal overview. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"or (b.own_tenant_id is null and b.space_activated_at is not null"` ; `src/pages/subcontractor/SubcontractorShell.tsx` · `"if (ctx.data?.mode === "space") {"` ; `src/pages/subcontractor/SubcontractorShell.tsx` · `"r === "company_admin" || r === "manager""` ; `src/pages/subcontractor/SubcontractorShell.tsx` · `"if (!tenant || !isManager) return <Navigate to="/provider-portal" replace />;"`
- The server accepts a message from an active owner or admin of your business, or, in a legacy workspace, from a manager or company admin of that workspace, while your business hasn't left PRTCAS. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"where b.entity_type = 'provider' and b.exited_at is null"` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"(public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role))"` ; `supabase/migrations/20260928140000_subcontractor_design.sql` · `"if v_uid is null or v_entity is null then raise exception 'not_authorised'; end if;"`

### Related
- [Read a conversation and reply](#read-a-conversation-and-reply)
- [Open the Provider Portal and get around your workspace](your-portal.md#open-the-provider-portal-and-get-around-your-workspace)

### Help guide
```help-guide
id: provider-message
version: 1
keywords: [message, messages, contact prtcas, client message, message worker, message client, new message, send message]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/messages
```

## Read a conversation and reply

### What it's for
Read a conversation with PRTCAS, a client or a worker, and send a reply in it.

### Who can do this
- Owners and admins of a business that works in a PRTCAS space, and company admins and managers of a legacy workspace. The server lets you read and reply only in conversations you are part of.
- Field workers can't open Messages. They read and reply in the worker app.

### Before you start
- The conversation is in your **Messages** list: one you started, a client's reply, or a message a worker sent you from the worker app.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | In the menu across the top of any workspace page, click **Messages**. |
| Owner or admin of a legacy workspace | Sidebar → **Communications** → **Messages** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/messages` in your browser. |

Page: `/provider-portal/messages`

### Steps
1. Open **Messages**. `→ /provider-portal/messages`
2. Find the conversation. **From** shows who it is with, **Message** shows the latest message and **When** shows when it was sent.
3. Click **Reply** on its row. If the latest message is yours, the button reads **Open** instead.
4. Read the conversation. Your own messages are marked **You**.
5. Type your reply in the **Write a reply** box.
6. Click **Send**.
7. Click **Close** when you have finished.

### What you see after
- "Reply sent" — your reply is added to the conversation and the box is cleared. The window stays open.
- Opening a conversation marks it as read. A row with unread messages shows how many are new, and its latest message is in bold.
- In a legacy workspace, the **Messages** link in the sidebar shows how many conversations have unread messages. The menu in a PRTCAS space shows no count.
- **From** reads **PRTCAS operations** for your conversation with PRTCAS. Other conversations show the names of the other people in them, with (client) or (worker) added when one of them is your client or worker.
- **When** shows "Today" and the time for today's messages, "Yesterday", the day of the week for the past week, and the day and month for anything older.
- The list checks for new messages every minute. An open conversation doesn't update by itself: close it and open it again a little later to see a new reply.
- In a legacy workspace, a client's reply from their phone portal also appears under **Notifications** (the bell at the top of the page) as "New message from {client}". Clicking it opens Messages. A worker's message sends no notification.
- In a legacy workspace, the list also shows your other conversations in your own workspace.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No conversations yet. Your workers can message you from the worker app." | You have no conversations yet. | Click **New message** to start one. |
| "You're not part of that conversation." | The server couldn't find you in that conversation, so your reply wasn't sent. | Reload the page and open the conversation again. If it keeps happening, contact PRTCAS. |
| "Only your organisation's owners and managers can do this." | Your login no longer manages your business (as an active owner or admin, or in a legacy workspace as a company admin or manager), so your reply wasn't sent. | Contact PRTCAS, or the owner of your business. |
| "Couldn't load this section. Please try again shortly." | The list of conversations didn't load. | Reload the page after a few minutes. |
| "Something went wrong — please try again." | Your reply couldn't be sent for another reason. | Try again. If it keeps happening, contact PRTCAS. |

### Rules behind it
- **Reply** shows when the latest message in a conversation came from someone else, and **Open** when it came from you. — *Source:* `src/pages/subcontractor/SubMessages.tsx` · `"{t.awaiting_reply ? "Reply" : "Open"}"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"coalesce(l.sender_id <> v_uid, false)"`
- The new-message count is the messages from other people since you last opened the conversation. Opening it marks it read up to its newest message. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"and m.created_at > coalesce(t.last_read_at, 'epoch'::timestamptz)),"` ; `supabase/migrations/20260928140000_subcontractor_design.sql` · `"read up to the newest message"`
- The list shows your 100 most recent conversations and refreshes every minute. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"limit 100;"` ; `src/hooks/use-subcontractor-workspace.ts` · `"refetchInterval: 60_000,"`
- The conversation window loads up to 200 messages, starting from the oldest. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"order by m.created_at asc"` ; `supabase/migrations/20260928140000_subcontractor_design.sql` · `"limit 200;"`
- You can reply only in a conversation you are part of. — *Source:* `supabase/migrations/20260928140000_subcontractor_design.sql` · `"if v_tenant is null then raise exception 'not_a_participant'; end if;"`
- In a PRTCAS space, a worker's message to their managers from the worker app goes to every active owner and admin of your business, never to PRTCAS staff. In a legacy workspace it goes to your workspace's managers and company admins. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"where m.entity_id = v_space and m.active and m.role in ('owner', 'admin') and m.user_id <> w.user_id;"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"where pr.tenant_id = w.tenant_id and ur.role in ('manager'::app_role, 'company_admin'::app_role)"`
- The list shows the conversations you are part of in PRTCAS's workspace and, for a legacy workspace, in your own workspace too. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"where p.user_id = v_uid and mt.tenant_id in (v_umbrella, v_own)"`
- A client's reply from their phone portal sends every other person in the conversation a notification that opens Messages. The bell sits in the full app's header, which a legacy workspace uses; the PRTCAS space frame has none. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"perform public._notify_user(t.tenant_id, r.user_id, 'New message from ' || coalesce(v.vname, 'a client'),"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"left(btrim(_body), 140), 'info', '/provider-portal/messages');"` ; `src/components/AppLayout.tsx` · `"<NotificationCenter />"` ; `src/pages/subcontractor/SubcontractorShell.tsx` · `"<span className="text-xs font-normal text-muted-foreground">· PRTCAS space</span>"`
- The count beside **Messages** in a legacy workspace's sidebar is the number of conversations with unread messages. — *Source:* `src/hooks/use-subcontractor-workspace.ts` · `""sub-messages": (i.threads ?? []).filter((t) => t.unread > 0).length,"` ; `src/components/AppSidebar.tsx` · `"subBadges[l.id]"`

### Not available
> The PRTCAS space frame has no notifications bell, so in a space you see a client's reply only in your **Messages** list. (NEW-provider-11)

> The conversation window shows the first 200 messages of a conversation, oldest first. In a longer conversation the newest messages don't appear in the window, although the list still shows the latest one. (NEW-provider-61)

### Related
- [Message PRTCAS, a client or a worker](#message-prtcas-a-client-or-a-worker)
- [Open the Provider Portal and get around your workspace](your-portal.md#open-the-provider-portal-and-get-around-your-workspace)
