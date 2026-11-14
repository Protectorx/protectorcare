---
title: Messages, Team chat and the Knowledge Base
personas: [worker]
roles: []
modules: [discuss, knowledge]
routes: [/m/messages, /worker?tab=messages, /worker?tab=help, /discuss, /knowledge-base, /login]
sources:
  - src/pages/mobile/Messages.tsx
  - src/pages/mobile/TeamChatPanel.tsx
  - src/hooks/use-worker-chat.ts
  - src/components/mobile/MobileLayout.tsx
  - src/components/mobile/ds.tsx
  - src/hooks/use-worker-mobile.ts
  - src/hooks/use-worker-profile.ts
  - src/lib/worker-mobile.ts
  - src/components/MessagingCenter.tsx
  - src/components/MessagingLauncher.tsx
  - src/hooks/use-secure-messaging.ts
  - src/components/worker/WorkerTeamLinks.tsx
  - src/pages/WorkerPortal.tsx
  - src/pages/KnowledgeBase.tsx
  - src/pages/TeamChat.tsx
  - src/components/ProtectedRoute.tsx
  - src/App.tsx
  - supabase/migrations/20261002021200_subcontractor_space_messages.sql
  - supabase/migrations/20260926150000_worker_mobile_more.sql
  - supabase/migrations/20261002020500_worker_mobile_chat_kb.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20260930050100_team_chat.sql
  - supabase/migrations/20260930050200_knowledge_base.sql
covers: [W29, W30]
gaps: [GAP-001, GAP-055, NEW-worker-13, NEW-worker-51, NEW-worker-52, NEW-worker-53, NEW-worker-62, NEW-worker-63, NEW-worker-72]
status: current
last_verified: 444becf
---

# Messages, Team chat and the Knowledge Base

In the worker app on your phone, **Messages** has three parts. **Care team** holds your private
conversations with the office and your care team. **Team chat** has your organisation's channels and
direct messages. **Knowledge** has your organisation's policies and procedures, some of which ask you to
confirm you have read them.

All three work through your staff login, so they need a staff login (email and password) linked to your
worker record. A worker who only has the phone app's PIN can't use them yet.

In the web Worker Portal, the **Messages** tab has your conversations, and the **Help** tab links to Team
Chat and the Knowledge Base when your organisation has them switched on.

> Not available: The phone tells a worker with no staff login to ask their manager to set one up, but a
> manager can't create a staff login in the app. Your company admin asks ProtectorCare support for one.
> Until then, phone the office. (GAP-001, NEW-worker-13)

## Message your care team or the office

### What it's for
Send a private message to the office or your care team from the worker app on your phone, and read their
replies.

### Who can do this
- Workers signed in to the worker app whose worker record is linked to a staff login. The app finds the login from your worker record.
- A new conversation started with **+ Message the office** goes to the managers and company admins in your organisation. If you work for a subcontractor that works under PRTCAS, it goes to that subcontractor's owners and admins instead.

### Before you start
- You need signal. Messages aren't saved on the phone to send later.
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
- "Your message goes to your organisation’s managers." — shown above a new conversation before you send it.
- Back in the list, each conversation shows who it is with, their role, the last message and how many messages you haven't read. The list refreshes about every 30 seconds, and an open conversation about every 15 seconds.
- "No messages yet." — you have no conversations yet.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Messages need a staff login linked to your worker record. Ask your manager to set one up — until then, call the office." | Your worker record has no staff login, so messages can't be sent or read. | Phone the office. Your company admin can ask ProtectorCare support for a staff login. |
| "This needs a staff login linked to your worker record. Ask your manager to set one up." | Shown when sending fails for the same reason. | Phone the office. |
| `not_a_participant` | You aren't in that conversation any more. | Go back to the list and start a new conversation with **+ Message the office**. |
| "Couldn’t load {your messages}" | The list couldn't be loaded, usually because you have no signal. | Tap **Try again** when you have signal. |
| "Couldn’t load {this conversation}" | One conversation couldn't be loaded. | Tap **Try again** when you have signal. |
| "Your session has ended — sign in again." | Your worker app sign-in has ended, and the app signs you out. | Sign in again. |

### Rules behind it
- The phone acts through the staff login linked to your worker record. With no linked login, it refuses. — *Source:* `supabase/migrations/20260926150000_worker_mobile_more.sql` · `"if user_id is null then raise exception 'no_account'; end if;"`
- Each message you send after tapping **+ Message the office** starts a new conversation with the managers and company admins in your organisation. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"elsif v_thread is null then"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"where pr.tenant_id = w.tenant_id and ur.role in ('manager'::app_role, 'company_admin'::app_role)"`
- For a worker of a subcontractor that works under PRTCAS, the new conversation goes to that subcontractor's owners and admins, never to PRTCAS staff. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"-- BR-1 space worker: "managers" are their subcontractor's owners/admins, never PRTCAS staff."`
- A message can't be empty or longer than 4,000 characters, and you can reply only in conversations you are part of. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"if length(_body) > 4000 then raise exception 'message_too_long'; end if;"` ; `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"raise exception 'not_a_participant';"`
- Messages are stored encoded, the same way the web Messages tab stores them, so a conversation reads the same on the phone and the web. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"values (w.tenant_id, v_thread, w.user_id, public._msg_encode(btrim(_body)), 'text');"` ; `supabase/migrations/20260926150000_worker_mobile_more.sql` · `"message sent from the phone reads normally on the web and vice versa."`
- The conversation list refreshes every 30 seconds and an open conversation every 15 seconds. — *Source:* `src/hooks/use-worker-profile.ts` · `"retry: false, refetchInterval: 30_000,"` ; `src/hooks/use-worker-mobile.ts` · `"refetchInterval: 15_000, meta: { errorInline: true },"`

### Not available
> If your worker record has no staff login, **Messages** can't be used. A manager can't create a staff login in the app; your company admin asks ProtectorCare support. Until then, phone the office. (GAP-001, NEW-worker-13)

### Related
- [Use the Messages tab on the web](#use-the-messages-tab-on-the-web)
- [Get a staff login for the web Worker Portal](web-login.md#get-a-staff-login-for-the-web-worker-portal)
- [Message your managers at the subcontractor](subcontractor-space-workers.md#message-your-managers-at-the-subcontractor)

### Help guide
```help-guide
id: mobile-message-office
version: 1
keywords: [message, messages, office, coordinator, contact manager, message manager, care team, text the office]
roles: [employee]
modules: []
surface: mobile
route: /m/messages
lead: Messages need a staff login linked to your worker record. Without one, phone the office.
checks:
  - file: src/components/mobile/MobileLayout.tsx
    text: 'label="Messages"'
  - file: src/pages/mobile/Messages.tsx
    text: '["inbox", "Care team"]'
  - file: src/pages/mobile/Messages.tsx
    text: '+ Message the office'
```

## Use Team chat on your phone

### What it's for
Read and post in your organisation's Team chat channels, and send direct messages to people on the team,
from the worker app on your phone.

### Who can do this
- Workers signed in to the worker app whose worker record is linked to a staff login, when the organisation has Team chat switched on.
- Not open to workers of a subcontractor that works under PRTCAS.

### Before you start
- You need signal.
- On the phone you can read, post, join a public channel and send direct messages. Creating a channel is done on the web.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Messages** → **Team chat** |

Page: `/m/messages`

### Steps
1. Tap **Messages** in the bar at the bottom of the screen. `→ /m/messages`
2. Tap **Team chat** at the top.
3. Under **Channels**, tap a channel, or under **People**, tap a person. A channel marked "tap to join" adds you when you tap it.
4. Type your message in the box at the bottom.
5. Tap **Send**.

### What you see after
- Your message shows on the right, with "You" and the time.
- Opening a channel or conversation marks it as read. The overview refreshes about every 30 seconds, and an open conversation about every 10 seconds.
- "No messages yet — say hello." — nobody has posted in that channel or conversation yet.
- "No one else on the team yet." — nobody else in your organisation is in Team chat yet.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Team chat needs a staff login linked to your worker record. Ask your manager to set one up." | Your worker record has no staff login. | Phone the office. Your company admin can ask ProtectorCare support for a staff login. |
| "Team chat isn’t switched on for your organisation." | Your organisation doesn't use Team chat. | Use **Care team** to message the office. |
| "Your login isn’t on the team for chat — ask your manager." | Your login can't take part in Team chat. | Ask your manager. |
| "Couldn’t join #{channel} — try again." | You couldn't be added to the channel. | Tap the channel again. |
| "Your message wasn’t sent — try again." | The message didn't reach ProtectorCare. | Check your signal, then tap **Send** again. |
| "Couldn’t load {team chat}" | Team chat couldn't be loaded, usually because you have no signal. Subcontractor workers always see this (NEW-worker-52). | Tap **Try again** when you have signal. |
| "Couldn’t load {these messages}" | An open channel or conversation couldn't be loaded. | Tap **Try again** when you have signal. |

### Rules behind it
- The phone uses the same Team chat rules as the web: membership, private channels and the module switch. — *Source:* `supabase/migrations/20261002020500_worker_mobile_chat_kb.sql` · `"same RPC as that login for the duration of the call, so every rule is the web's rule: Team Chat"`
- Only reading, posting, joining a public channel, direct messages and acknowledging articles are open on the phone. — *Source:* `supabase/migrations/20261002020500_worker_mobile_chat_kb.sql` · `"-- Only reading, posting, joining a public channel, direct messages and acknowledging are exposed —"`
- You see a private channel only if you are already a member of it. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"and (not c.is_private or m.user_id is not null)"`
- Workers of a subcontractor working under PRTCAS are refused Team chat and the Knowledge Base. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_chat_dm_mark_read', 'worker_mobile_chat_dm_send', 'worker_mobile_chat_dm_thread', 'worker_mobile_chat_join',"`
- The overview refreshes every 30 seconds and an open conversation every 10 seconds. Opening a conversation marks it read. — *Source:* `src/hooks/use-worker-chat.ts` · `"refetchInterval: 30_000"` ; `src/hooks/use-worker-chat.ts` · `"// Opening a conversation marks it read; a failure here must not hide the messages."`

### Not available
> A subcontractor's worker sees "Couldn’t load {team chat}" with "Check your connection and try again." even when they have signal, because the screen doesn't say Team chat isn't open to them. (NEW-worker-52)

### Related
- [Message your care team or the office](#message-your-care-team-or-the-office)
- [Open Team Chat or the Knowledge Base](#open-team-chat-or-the-knowledge-base) (on the web)

## Acknowledge a policy article

### What it's for
Read a policy or procedure in the worker app on your phone and confirm you have read and understood it,
when your organisation asks you to.

### Who can do this
- Workers signed in to the worker app whose worker record is linked to a staff login, when the organisation has the Knowledge Base switched on.
- Not open to workers of a subcontractor that works under PRTCAS.

### Before you start
- You need signal.
- Articles that ask you to confirm show **To acknowledge** in the list.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Messages** → **Knowledge** |

Page: `/m/messages`

### Steps
1. Tap **Messages** in the bar at the bottom of the screen. `→ /m/messages`
2. Tap **Knowledge** at the top.
3. Tap an article marked **To acknowledge**.
4. Read the article.
5. Tap **I’ve read and understood this** at the end.

### What you see after
- "Acknowledged" — your confirmation is saved, and the button is replaced by "You acknowledged this version on {date}."
- If the article is changed into a new version, you are asked to confirm it again.
- "No articles published for the team yet." — your organisation hasn't published any articles for workers.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "The knowledge base isn’t switched on for your organisation." | Your organisation doesn't use the Knowledge Base. | Ask your manager where policies are kept. |
| "Team chat needs a staff login linked to your worker record. Ask your manager to set one up." | Shown on **Knowledge** too when your worker record has no staff login (NEW-worker-53). | Phone the office. Your company admin can ask ProtectorCare support for a staff login. |
| "Your acknowledgement wasn’t saved — try again." | The confirmation didn't reach ProtectorCare. | Check your signal, then tap **I’ve read and understood this** again. |
| "Couldn’t load {the knowledge base}" | The articles couldn't be loaded, usually because you have no signal. Subcontractor workers always see this (NEW-worker-52). | Tap **Try again** when you have signal. |

### Rules behind it
- The phone shows the same published articles you would see on the web, and saves the same confirmation. — *Source:* `supabase/migrations/20261002020500_worker_mobile_chat_kb.sql` · `"gate, private channels, Knowledge Base audience and published-only reads, acknowledgements."`
- Workers see only articles that are published for the team. Drafts, archived articles and managers-only articles are hidden. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"(v_editor or (a.status = 'published' and a.audience = 'team'))"`
- A confirmation is for one version. Changing an article's title or text makes a new version, and readers are asked to confirm again. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"k.version = a.version and k.user_id = auth.uid()"` ; `src/pages/KnowledgeBase.tsx` · `"Changing its title or text makes a new version; if it asks for confirmation, everyone is asked again."`
- Workers of a subcontractor working under PRTCAS are refused the Knowledge Base. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_kb_library', 'worker_mobile_kb_acknowledge',"`

### Not available
> A subcontractor's worker sees "Couldn’t load {the knowledge base}" with "Check your connection and try again." even when they have signal, because the screen doesn't say the Knowledge Base isn't open to them. A worker with no staff login is shown the Team chat message on **Knowledge** too, and a login the Knowledge Base refuses is told "Your login isn’t on the team for chat — ask your manager." (NEW-worker-52, NEW-worker-53)

### Related
- [Open Team Chat or the Knowledge Base](#open-team-chat-or-the-knowledge-base) (on the web)
- [Use Team chat on your phone](#use-team-chat-on-your-phone)

### Help guide
```help-guide
id: mobile-acknowledge-article
version: 1
keywords: [policy, policies, procedure, acknowledge, read and understood, knowledge, knowledge base, confirm article]
roles: [employee]
modules: []
surface: mobile
route: /m/messages
checks:
  - file: src/pages/mobile/Messages.tsx
    text: '["kb", "Knowledge"]'
  - file: src/pages/mobile/TeamChatPanel.tsx
    text: 'I’ve read and understood this'
```

## Use the Messages tab on the web

### What it's for
Read and send private messages from the web Worker Portal, and start a conversation with people in your
organisation.

### Who can do this
- Workers signed in to the web Worker Portal with a staff login linked to their worker record.

### Before you start
- Conversations you started or replied to in the phone app's **Care team** show here too, because both use your staff login.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Messages** tab, or click the floating messages button (**Open messages**). |

Page: `/worker?tab=messages` · Tab: **Messages** (`?tab=messages`)

### Steps
1. In the Worker Portal, open the **Messages** tab. `→ /worker?tab=messages`
2. Under **Secure Messages**, click a conversation. To start a new one, click the plus button beside **Secure Messages**.
3. For a new conversation, tick the people under **Participants**, give it a name in **Title (optional)** if you like, and click **Create**.
4. Type your message in the box at the bottom.
5. Press Enter, or click the send button beside the box.

### What you see after
- Your message shows in the conversation. An open conversation checks for new messages about every 5 seconds.
- "Select a conversation or start a new one" — shown until you choose a conversation.
- "No conversations yet" — you have no conversations.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Select at least one participant" | You clicked **Create** without ticking anyone. | Tick at least one person under **Participants**. |
| "Failed to create conversation" | The conversation couldn't be started. | Try again. If it keeps happening, raise a support request. |

### Rules behind it
- A conversation with one other person is a direct message; with more, it is a group. — *Source:* `src/components/MessagingCenter.tsx` · `"threadType: selectedUsers.length > 1 ? "group" : "direct","`
- The people you can add are the logins in your organisation. — *Source:* `src/components/MessagingCenter.tsx` · `".eq("tenant_id", tenant!.id);"`
- An open conversation is fetched again every 5 seconds. — *Source:* `src/hooks/use-secure-messaging.ts` · `"refetchInterval: 5000, // Poll every 5s as backup to realtime"`

### Not available
> If the help panel's Take me there link doesn't switch tabs, click the **Messages** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)
>
> The conversation list doesn't refresh by itself. A new conversation someone else starts with you shows only after you reload the page or come back to the window. (NEW-worker-62)
>
> The **Participants** list includes your own name. Leave it unticked. (NEW-worker-63)

### Related
- [Message your care team or the office](#message-your-care-team-or-the-office) (on your phone)
- [Raise a support request](support-help-and-offline.md#raise-a-support-request)

## Open Team Chat or the Knowledge Base

### What it's for
Get to your organisation's Team Chat and Knowledge Base from the web Worker Portal, through the cards on
the **Help** tab.

### Who can do this
- Workers signed in to the web Worker Portal. A card shows only when your organisation has that module switched on.
- Team Chat (`/discuss`) and the Knowledge Base (`/knowledge-base`) admit the employee role.

### Before you start
- If neither card shows, your organisation has neither switched on.
- Use a computer. On a phone, a worker login is sent back from these pages to the Worker Portal, or to the worker app if you are signed in to it on that phone. The worker app has **Team chat** and **Knowledge** under **Messages**.

### Where
| You are | How to get there |
|---|---|
| Worker (web Worker Portal) | Sign in at `/login`. In the Worker Portal, open the **Help** tab. The cards are at the top. |

Page: `/worker?tab=help` · Tab: **Help** (`?tab=help`)

### Steps
1. In the Worker Portal, open the **Help** tab. `→ /worker?tab=help`
2. Click **Team Chat** to open your organisation's channels and direct messages, or **Knowledge Base** to open its procedures and policies.
3. In the Knowledge Base, click an article marked **Confirm**. To list only those articles, turn on **Only what I need to confirm** first.
4. Read the article, then click **I’ve read and understood this** at the bottom.

### What you see after
- **Team Chat** opens the Team Chat page, with your **Channels** and **Direct messages**.
- "Confirmed — thank you." — your confirmation of an article is saved, and the article shows "You confirmed {date}" instead of **Read and confirm**.
- If the article is changed into a new version, you are asked to confirm it again.
- "Nothing has been published yet." — your organisation hasn't published any articles for the team.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{Module} is not switched on" | You opened Team Chat or the Knowledge Base from a link, but your organisation hasn't switched it on. | Go back to the Worker Portal. Only an admin can switch a module on. |

### Rules behind it
- The cards show only for modules your organisation has switched on. — *Source:* `src/components/worker/WorkerTeamLinks.tsx` · `"isModuleEnabled("discuss") && { to: "/discuss", icon: MessageCircle, title: "Team Chat","`
- Team Chat admits platform admins, company admins, managers and employees; the Knowledge Base also admits viewers. — *Source:* `src/App.tsx` · `"<Route path="/discuss" element={<ModuleRoute moduleId="discuss" roles={["platform_admin", "company_admin", "manager", "employee"]}><TeamChat /></ModuleRoute>} />"`
- Workers see only articles published for the team, and a confirmation is for the article's current version. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"(v_editor or (a.status = 'published' and a.audience = 'team'))"` ; `supabase/migrations/20260930050200_knowledge_base.sql` · `"k.version = a.version and k.user_id = auth.uid()"`
- Your confirmation of an article is kept for audit. — *Source:* `src/pages/KnowledgeBase.tsx` · `"that confirmation is kept for audit."`

### Not available
> The page shown when a module is switched off also shows **Open Modules** and **Upgrade plan** buttons. They are for admins, and don't work for workers. (GAP-055)
>
> If you are already in the Worker Portal, a help guide's Take me there link may not switch to the **Help** tab. Click the **Help** tab yourself. (NEW-worker-51)
>
> In a phone's browser, Team Chat and the Knowledge Base don't open for a worker login: the link sends you back to the Worker Portal, or to the worker app if you are signed in to it on that phone. Use a computer, or **Messages** in the worker app. (NEW-worker-72)

### Related
- [Use Team chat on your phone](#use-team-chat-on-your-phone)
- [Acknowledge a policy article](#acknowledge-a-policy-article) (on your phone)
- [Use the Help tab on the web](support-help-and-offline.md#use-the-help-tab-on-the-web)

### Help guide
```help-guide
id: worker-team-chat-knowledge
version: 1
keywords: [team chat, chat, channels, knowledge base, policies, procedures, read and confirm, discuss]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=help
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<LifeBuoy className="h-3.5 w-3.5" /> Help'
  - file: src/components/worker/WorkerTeamLinks.tsx
    text: 'title: "Knowledge Base"'
```
