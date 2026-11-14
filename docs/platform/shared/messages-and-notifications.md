---
title: Messages and notifications
personas: [staff_admin, staff_employee]
roles: [platform_admin, company_admin, manager, employee]
modules: [discuss, communications]
routes: [/dashboard, /settings, /discuss, /communications]
sources:
  - src/components/MessagingLauncher.tsx
  - src/components/MessagingCenter.tsx
  - src/hooks/use-secure-messaging.ts
  - src/pages/WorkerPortal.tsx
  - src/components/worker/WorkerTeamLinks.tsx
  - src/components/NotificationCenter.tsx
  - src/lib/url-sanitizer.ts
  - src/pages/TeamChat.tsx
  - src/lib/team-chat.ts
  - src/pages/Communications.tsx
  - src/components/communications/SendEmailDialog.tsx
  - src/lib/communication-service.ts
  - src/components/QueryError.tsx
  - src/components/ProtectedRoute.tsx
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/components/CommandPalette.tsx
  - supabase/migrations/20260930050100_team_chat.sql
  - supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql
  - supabase/migrations/20260308132144_ff764490-17fe-427f-9364-6c29f5093a54.sql
  - supabase/migrations/20260928150000_mobile_portals.sql
  - supabase/migrations/20261002021200_subcontractor_space_messages.sql
  - supabase/migrations/20260414140033_e71182dc-c623-4e22-80fe-caff65302f6a.sql
  - supabase/functions/portal-invite/index.ts
  - supabase/functions/send-transactional-email/index.ts
  - supabase/functions/_shared/transactional-email-templates/staff-message.tsx
covers: [MSG-01, MSG-02, MSG-03]
gaps: [GAP-001, GAP-015, GAP-024, GAP-037, GAP-055, NEW-shared-31, NEW-shared-41, NEW-shared-42, NEW-shared-43, NEW-shared-45, NEW-shared-46]
status: current
last_verified: 444becf
---

# Messages and notifications

This page covers the ways people in your organisation reach each other inside ProtectorCare: secure
Messages (the round button in the corner of every back-office page), the notification bell in the top
bar, Team Chat channels and direct messages, and the Communications log of emails. Messages and the bell
are on every back-office page; Team Chat and the Communications log are modules your organisation
switches on. Three things people often assume and that are not so (each task's Not available section has the details): a message you send from the back
office does not notify the other person, Team Chat does not include participants or families, and the
Communications log records that an email was queued, not that it was delivered.

## Send a secure message

### What it's for
Start a conversation with one or more people who have a login in your organisation, from the Messages button on any page.
Tick one person for a one-to-one conversation, or several for a group.

### Who can do this
- Every back-office login: platform admins, company admins, managers, employees and viewers. The Messages button is on every page that has the sidebar and top bar, and in the Worker Portal. It is hidden from external auditors, whose access is read-only.

### Before you start
- Only people with a login in your organisation are listed. Participants and family members aren't; when one of them messages from their app, the conversation appears in your list instead.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | The round **Messages** button in the bottom-right corner of the page |
| Employee in the Worker Portal | The same round **Messages** button, or the **Messages** tab |

Page: any back-office page, for example `/dashboard`. Company admins and managers also see the same list on the Messages tab of Client Management.

### Steps
1. Click the round **Messages** button in the bottom-right corner of the page.
2. Click the plus button next to **Secure Messages**. The **New Conversation** window opens.
3. Under **Participants**, tick the person you want to message, or tick several people for a group. Leave your own name unticked: you are always added.
4. For a group, type a name in **Title (optional)**.
5. Click **Create**.
6. Type your message in **Type a message...** and press Enter, or click the send button beside it.

### What you see after
- The new conversation opens on the right and is listed on the left, with the most recently active conversation at the top.
- The other people see the conversation the next time they open **Messages**.
- Your messages show on the right with the time. "✓✓" appears on a message once someone else in the conversation has opened it.
- A conversation without a title is listed as **Direct Message**, even when it is a group.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Select at least one participant" | You clicked **Create** without ticking anyone. | Tick at least one person under **Participants**, then click **Create**. |
| "Failed to create conversation" | The conversation couldn't be saved. | Check your connection and try again. |
| "Something went wrong" | Your message wasn't saved. A technical message can appear instead of these words. | The box clears as soon as you send, so type the message again and resend it. |

### Rules behind it
- The **Participants** list is every profile with a login in your organisation, your own included. — *Source:* `src/components/MessagingCenter.tsx` · `".eq("tenant_id", tenant!.id)"`
- Participant and family portal logins have no organisation on their profile, so they never appear in the list. — *Source:* `supabase/functions/portal-invite/index.ts` · `"Do NOT set profiles.tenant_id for portal users."`
- Ticking one person makes a direct conversation; ticking more than one makes a group. You are always added to a conversation you create. — *Source:* `src/components/MessagingCenter.tsx` · `"selectedUsers.length > 1 ? "group" : "direct""` ; `src/hooks/use-secure-messaging.ts` · `"Add all participants including self"`
- Sending a message from the back office saves it and nothing else: no notification is created. — *Source:* `src/hooks/use-secure-messaging.ts` · `".from("secure_messages")"`
- Messages are not end-to-end encrypted. The header's lock label explains what it means when you point at it. — *Source:* `src/components/MessagingCenter.tsx` · `"They are not end-to-end encrypted: authorised staff of your organisation, and ProtectorCare as the platform operator, can read them."`
- Each message sent is recorded in the audit log with its sender and length, never its text. — *Source:* `src/hooks/use-secure-messaging.ts` · `"Audit metadata only (not content)"`
- The Messages button is not shown to read-only external auditors. — *Source:* `src/components/MessagingLauncher.tsx` · `"if (isReadOnly) return null;"`

### Not available
> If a colleague isn't in the **Participants** list, they have no login in your organisation. There is no in-app way to add a new office login: a company admin asks ProtectorCare support to add one. (GAP-001)
>
> The people you message aren't sent a bell notification, and the **Messages** button shows no unread count, so they find your message only when they next open **Messages** (NEW-shared-42).

### Related
- [Read and reply to your conversations](#read-and-reply-to-your-conversations)
- [Use Team Chat channels and direct messages](#use-team-chat-channels-and-direct-messages)

### Help guide
```help-guide
id: send-secure-message
version: 1
keywords: [message, messages, secure message, chat, conversation, group message, contact worker, contact family, new conversation]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: []
surface: desktop
route: /dashboard
lead: Participants and family members aren't in the list. You can reply once they message you from their app.
```

## Read and reply to your conversations

### What it's for
Open a conversation you are part of and reply to it. This includes conversations that participants, family members and support workers start from their apps.

### Who can do this
- Every back-office login that is in the conversation. The Messages button is hidden from read-only external auditors.

### Before you start
Nothing to set up. You see only the conversations you were added to.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | The round **Messages** button in the bottom-right corner of the page |
| Employee in the Worker Portal | The same round **Messages** button, or the **Messages** tab |

Page: any back-office page, for example `/dashboard`.

### Steps
1. Click the round **Messages** button in the bottom-right corner of the page.
2. Click a conversation in the list on the left.
3. Read the messages. Yours are on the right, the others' on the left.
4. Type your reply in **Type a message...** and press Enter.

### What you see after
- Opening a conversation marks the messages other people sent you as read.
- A message a participant or family member sends from their app gives everyone else in the conversation a bell notification "New message from {name}" (see Not available).
- "No conversations yet" — you haven't been added to any conversation.
- "Select a conversation or start a new one" — shown until you click a conversation.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Something went wrong" | Your reply wasn't saved. A technical message can appear instead of these words. | The box clears as soon as you send, so type the reply again and resend it. |

### Rules behind it
- A participant's or family member's first message from their app starts a conversation with the participant's active coordinators. When the participant has no coordinator, it goes to the organisation's managers and company admins. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"participants/family into their coordinator thread"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"ur.role in ('manager'::app_role, 'company_admin'::app_role)"`
- Each message from a participant or family member notifies everyone else in the conversation, with a link to the coordinator screen of the phone app. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"'New message from ' || coalesce(v.vname, 'the app')"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"case when v.vrole = 'coordinator' then null else '/m/c' end"`
- A support worker's first message from the worker app starts a conversation named after them with the organisation's managers and company admins. — *Source:* `supabase/migrations/20261002021200_subcontractor_space_messages.sql` · `"coalesce(v_name, 'Worker') || ' — managers', w.user_id)"`
- The list shows the conversations you are a participant in, most recently active first. — *Source:* `src/hooks/use-secure-messaging.ts` · `".order("updated_at", { ascending: false })"`
- New messages in the open conversation appear without refreshing; the panel also checks every 5 seconds. — *Source:* `src/hooks/use-secure-messaging.ts` · `"refetchInterval: 5000"`
- The panel loads the first 200 messages of a conversation, oldest first. — *Source:* `src/hooks/use-secure-messaging.ts` · `".order("created_at", { ascending: true })"` ; `src/hooks/use-secure-messaging.ts` · `".limit(200)"`
- Opening a conversation marks as read only the messages other people sent. — *Source:* `src/hooks/use-secure-messaging.ts` · `".neq("sender_id", user.id)"`

### Not available
> Clicking the "New message from {name}" notification opens the coordinator screen of the phone app, not the conversation. Open **Messages** to reply here instead (NEW-shared-43).
>
> Messages from colleagues, and from support workers in the worker app, come with no notification. Open **Messages** to check for them (NEW-shared-42).
>
> Once a conversation passes 200 messages, the newer ones never appear in the back office. Start a new conversation instead (NEW-shared-45).

### Related
- [Send a secure message](#send-a-secure-message)
- [Read and clear notifications](#read-and-clear-notifications)

## Read and clear notifications

### What it's for
See the alerts ProtectorCare sends you, open the page each one points to, and mark them read or clear them.

### Who can do this
- Every back-office login. The bell is in the top bar of every page that has the sidebar, and it lists only your own notifications.

### Before you start
Nothing to set up. A number on the bell shows how many unread notifications you have.

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or viewer | Top bar → the bell (**Notifications**), just left of your avatar |
| Employee | The same bell, on back-office pages such as Team Chat and Settings. From the Worker Portal, open its **Help** tab and click **Team Chat** or **Knowledge Base** to reach a page that has the bell (see Not available). |

Page: any back-office page, for example `/settings`.

### Steps
1. Click the bell (**Notifications**) in the top bar.
2. Click a notification to open the page it points to. It is marked read.
3. To mark everything in the list as read, click **Read all**.
4. To remove everything in the list, click **Clear**.

### What you see after
- Unread notifications have a dot and a tinted background. A small arrow icon means the notification opens a page.
- The number on the bell counts the unread notifications in the list, and shows "9+" above nine.
- "No notifications yet" — your list is empty, for example after **Clear**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't mark your notifications as read. Please try again." | **Read all** didn't save. Nothing was marked read. | Click **Read all** again. |
| "Couldn't clear your notifications. Please try again." | **Clear** didn't save. Nothing was removed. | Click **Clear** again. |
| "Couldn't load notifications" | The list couldn't be read. Anything loaded earlier stays on screen. | Click **Try again**, or close and reopen the bell. |

### Rules behind it
- The bell lists your 50 most recent notifications, and only your own. — *Source:* `src/components/NotificationCenter.tsx` · `".limit(50)"` ; `supabase/migrations/20260308132144_ff764490-17fe-427f-9364-6c29f5093a54.sql` · `"Users can view own notifications"`
- The unread number is worked out from those 50, so older unread notifications aren't counted. — *Source:* `src/components/NotificationCenter.tsx` · `"const unreadCount = notifications.filter((n) => !n.is_read).length;"`
- New notifications arrive while the page is open, without refreshing. — *Source:* `src/components/NotificationCenter.tsx` · `"Realtime subscription"`
- A notification opens only a page inside ProtectorCare. A link to anywhere else is ignored, and the notification is just marked read. — *Source:* `src/lib/url-sanitizer.ts` · `"Block absolute URLs, javascript:, data:, etc."`
- **Read all** and **Clear** act only on the notifications in the list. — *Source:* `src/components/NotificationCenter.tsx` · `"const unreadIds = notifications.filter((n) => !n.is_read).map((n) => n.id);"`
- **Clear** deletes the notifications. They can't be brought back. — *Source:* `src/components/NotificationCenter.tsx` · `"has no soft-delete column, so delete the rows (RLS scopes to this user)."` ; `supabase/migrations/20260308132144_ff764490-17fe-427f-9364-6c29f5093a54.sql` · `"Users can delete own notifications"`

### Not available
> The Worker Portal has no bell, so an employee sees notifications, such as requests to read a Knowledge Base article and Team Chat direct messages, only after opening a back-office page (NEW-shared-46).

### Related
- [Set your notification preferences](profile-notifications-appearance.md#set-your-notification-preferences). The switches there don't stop any notification yet, although the hand-written guide `notification-preferences` says they do (NEW-shared-31).
- [Use Team Chat channels and direct messages](#use-team-chat-channels-and-direct-messages) (Team Chat sends some of these notifications)
- [Read and reply to your conversations](#read-and-reply-to-your-conversations) (messages from participants and families send some of them too)

### Help guide
```help-guide
id: read-notifications
version: 1
keywords: [notifications, notification, bell, alerts, unread, read all, clear notifications]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: []
surface: desktop
route: /settings
```

## Use Team Chat channels and direct messages

### What it's for
Talk with your organisation's staff and workers in shared channels, or one to one in direct messages.
Participants and families aren't in Team Chat; use Messages for them.

### Who can do this
- Platform admins, company admins, managers and employees, when your organisation has the Team Chat module switched on. The route turns other roles away, and the server refuses viewers and auditors.

### Before you start
- Your organisation has the **Team Chat** module switched on. If it isn't, ask a company admin.

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or employee | Sidebar → **Communications** → **Team Chat** |
| Any of these roles (shortcut) | Ctrl/Cmd+K → **Navigation** → **Team Chat** |
| Employee in the Worker Portal | Worker Portal → **Help** tab → **Team Chat** (shown when Team Chat is switched on) |

Page: `/discuss`

### Steps
1. Open **Team Chat**. It opens on #general. `→ /discuss`
2. Click a channel under **Channels**, or click a person's name under **Direct messages** to message them alone.
3. If the channel is greyed out, you haven't joined it yet: click **Join**.
4. Type your message in the box at the bottom and click **Send**, or press Enter.
5. To start a channel, click **+ New channel**.
6. Type a **Name**, and optionally fill in **What’s it for? (optional)**.
7. Switch on **Private channel** if only the people you add should see it.
8. Tick the people to add, then click **Create**. Typing in **Find people** narrows the list.

### What you see after
- "#{name} created." — the new channel opens. Each person you added gets a bell notification "Added to #{channel}".
- The first message you send someone in a direct message gives them a bell notification "New message from {name}". Later messages don't, until they have read the earlier ones.
- A number next to a channel or person shows messages you haven't read. Opening the channel or conversation clears it.
- "No messages yet — say hello." — nothing has been posted there yet.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "A channel with that name already exists." | Channel names are unique among channels that aren't archived. | Choose a different name. |
| "That channel isn't available — it may have been archived or you were removed." | The channel was archived, or you were taken out of a private channel. | Choose another channel. Ask the channel's owner if you need to be added back. |
| "That channel no longer exists or you can't see it." | The channel was archived, or you lost access to it, before your click went through. | Choose another channel. |
| "That channel is archived." | The channel was archived while you had it open. | Post in another channel. |
| "That person isn't on your team any more." | The person no longer has a team role in your organisation. | Message someone else, or ask a company admin. |
| "Team Chat is for your organisation's staff and workers." | Your login isn't on the team (for example, it also has the viewer role). | Ask a company admin to check your role. |
| "Couldn't load {Team Chat or messages}" | The channel list or the messages couldn't be read. | Click **Try again**. |
| "Something went wrong — please try again." | The action didn't go through. | Try again. |

### Rules behind it
- The team is the organisation's employees, managers, company admins and platform admins. Viewers and auditors are never on it. — *Source:* `supabase/migrations/20261001010000_owner_decisions_careers_chat_support.sql` · `"ur.role in ('auditor','viewer')"`
- Every Team Chat action checks on the server that the module is switched on for your organisation. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"raise exception 'chat_not_enabled'"`
- Every organisation gets a public #general channel the first time someone opens Team Chat, and Team Chat opens on it. Once you are in #general you can't leave it, and it can't be archived. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"Every team gets a public #general the first time anyone opens chat."` ; `src/pages/TeamChat.tsx` · `"channels.find((c) => c.is_default)"` ; `src/lib/team-chat.ts` · `"Everyone stays in #general."`
- Public channels can be read and joined by anyone on the team. Private channels are seen only by their members. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"Channels: public (any team member reads and may join) or private (members only)."`
- Posting in a public channel joins it. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"Posting in a public channel joins it."`
- Channel names are shown in lower case with hyphens for spaces, and need 2 to 60 characters. — *Source:* `src/lib/team-chat.ts` · `"lower case, spaces to hyphens"` ; `src/lib/team-chat.ts` · `"Channel names need 2–60 characters."`
- Messages can't be edited or deleted in the app. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"Messages cannot be edited or deleted by the app"`
- A message can be up to 4,000 characters. Each channel or conversation shows its latest 100 messages. — *Source:* `src/pages/TeamChat.tsx` · `"maxLength={4000}"` ; `src/pages/TeamChat.tsx` · `"_limit: 100"`
- A direct message sends one bell notification per run of unread messages, not one per message. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"One bell notification per unread run, not one per message."`

### Not available
> Viewers see **Team Chat** in the sidebar, but opening it sends them back to their home page: Team Chat isn't for viewers. (GAP-024)

> If Team Chat is switched off, managers and employees see a screen saying it is not switched on, with **Open Modules** and **Upgrade plan** buttons that don't work for them. Ask a company admin to switch it on. (GAP-015, GAP-055)

### Related
- [Add people to a channel, leave it or archive it](#add-people-to-a-channel-leave-it-or-archive-it)
- [Send a secure message](#send-a-secure-message) (for anyone outside Team Chat)

### Help guide
```help-guide
id: team-chat-channel
version: 1
keywords: [team chat, channel, channels, dm, direct message, group chat, discuss, new channel, private channel]
roles: [platform_admin, company_admin, manager, employee]
modules: [discuss]
surface: desktop
route: /discuss
checks:
  - file: src/pages/TeamChat.tsx
    text: '{sending ? "Sending…" : "Send"}'
  - file: src/pages/TeamChat.tsx
    text: '{create.isPending ? "Creating…" : "Create"}'
  - file: src/components/QueryError.tsx
    text: "Couldn&apos;t load {what}"
```

## Add people to a channel, leave it or archive it

### What it's for
Bring colleagues into a channel, step out of one you no longer need, or close a channel for good while keeping its messages.

### Who can do this
- Adding people: any member of a public channel. In a private channel, only its owner (whoever created it) and managers, company admins and platform admins who are in it.
- Leaving: any member, except in #general.
- Archiving: the channel's owner, and managers, company admins and platform admins. #general can't be archived.

### Before you start
- Open the channel in **Team Chat** first. The buttons you can use show at the top right of the channel.

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or employee | Sidebar → **Communications** → **Team Chat**, then click the channel under **Channels** |

Page: `/discuss`

### Steps
1. Open **Team Chat** and click the channel under **Channels**. `→ /discuss`
2. To add colleagues, click **Add people**.
3. Tick each person, then click **Add**. Typing in **Find people** narrows the list.
4. To leave the channel, click **Leave**.
5. To archive it, click **Archive**, then confirm in the box that asks "Archive #{name}? Messages are kept but no one can post."

### What you see after
- "Added {n} {people}." — each person added gets a bell notification "Added to #{channel}".
- "They were already in the channel." — everyone you ticked was already a member.
- "Channel archived." — the channel leaves everyone's list. Its messages are kept, and no one can post in it.
- After **Leave**, a private channel disappears from your list, and a public one shows greyed out until you join again.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That channel isn't available — it may have been archived or you were removed." | Someone archived the channel, or took you out of it. | Choose another channel. |
| "That channel no longer exists or you can't see it." | The channel was archived, or you lost access to it, before your click went through. | Choose another channel. |
| "Something went wrong — please try again." | The change didn't go through. | Try again. |

### Rules behind it
- Whoever creates a channel owns it. Owners and managers add people to private channels and archive channels. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"owners and managers add people to private channels and archive channels"`
- Only people on the team can be added; anyone else you tick is skipped. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"v_skipped := v_skipped + 1;"`
- Each person added is told by a bell notification that opens the channel. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"added you to the channel."`
- Archiving a channel is recorded in the audit log. — *Source:* `supabase/migrations/20260930050100_team_chat.sql` · `"'chat_channel_archived'"`
- #general can't be left or archived. — *Source:* `src/lib/team-chat.ts` · `"#general can't be archived."` ; `src/lib/team-chat.ts` · `"Everyone stays in #general."`

### Related
- [Use Team Chat channels and direct messages](#use-team-chat-channels-and-direct-messages)

## Check the Communications log

### What it's for
See the emails ProtectorCare has logged for your organisation, who they went to, and whether they were queued or not sent.

### Who can do this
- Anyone with a back-office login, when your organisation has the Communications module switched on. Everyone who can open the page sees every logged email of the organisation.

### Before you start
- Your organisation has the **Communications** module switched on. If it isn't, ask a company admin.

### Where
| You are | How to get there |
|---|---|
| Company admin or manager | Sidebar → **Communications** → **Communications** |
| Employee | There is no sidebar link: Ctrl/Cmd+K → **Navigation** → **Communications** |
| Viewer | Sidebar → **Communications** → **Communications** |

Page: `/communications`

### Steps
1. Open **Communications**. `→ /communications`
2. Choose **All** or **Sent** (outgoing emails, whatever their status).
3. To find an email, type in **Search emails...**. It searches the subject and the to and from addresses.
4. To see one status only, choose it in the status filter, for example **Queued** or **Failed**.
5. Point at a row's status to see more about it.
6. When there are more than 30 rows, use **Prev** and **Next** to move between pages.

### What you see after
- Each row shows **Contact**, **Subject**, **Entity** (the kind of record it is linked to), **Source** (who or what sent it), **Status** and **Date**.
- "queued" — "In the outbound queue. Queued does not mean delivered."
- "queued — not delivered" — "Outbound email is not configured yet, so this message cannot leave the queue."
- "not sent" — the email was refused or couldn't be queued. Point at the status to see why.
- "No communications found" — nothing matches the tab, search and filter you chose.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {communications}" | The log couldn't be read. This is not an empty log. | Click **Try again**. |

### Rules behind it
- The log is shared by everyone in your organisation. — *Source:* `supabase/migrations/20260414140033_e71182dc-c623-4e22-80fe-caff65302f6a.sql` · `"Users can view their tenant communications"`
- An email is logged as queued and stays queued here. Whether it was delivered is not recorded in this log. — *Source:* `src/lib/communication-service.ts` · `"Queued stays "queued" (the email log tracks the provider)."`
- **Total** counts every row that matches. **Sent**, **Queued** and **Failed** count only the rows on the page you are looking at. — *Source:* `src/pages/Communications.tsx` · `"total: count"` ; `src/pages/Communications.tsx` · `"queued: comms.filter((c) => c.status === "queued").length"`
- The search looks in the subject, the to address and the from address. — *Source:* `src/lib/communication-service.ts` · `"subject.ilike.%"`
- Each page holds 30 rows. — *Source:* `src/pages/Communications.tsx` · `"const limit = 30;"`

### Not available
> Nothing in ProtectorCare records received emails or confirms delivery. The **Inbox** tab and the **Received** filter stay empty, and an email sent today stays "queued" or "not sent" here, so the **Sent** count and the **Sent** filter don't fill up either. (NEW-shared-41)

> The browser tab title for this page is "Communications | ERP". It is the same page. (GAP-037)

> If Communications is switched off, managers, employees and viewers see a screen saying it is not switched on, with **Open Modules** and **Upgrade plan** buttons that don't work for them. Ask a company admin to switch it on. (GAP-015, GAP-055)

### Related
- [Send an email from Communications](#send-an-email-from-communications)

## Send an email from Communications

### What it's for
Send a plain email to any address and keep a record of it in the Communications log.

### Who can do this
- Managers, company admins and platform admins. The **Compose** button shows for everyone who can open the page, but the email service refuses anyone else, and the attempt is logged as not sent.

### Before you start
- You can send up to 30 emails an hour, and your organisation up to 200 a day.

### Where
| You are | How to get there |
|---|---|
| Company admin or manager | Sidebar → **Communications** → **Communications** → **Compose** |

Page: `/communications`

### Steps
1. Open **Communications**. `→ /communications`
2. Click **Compose**. The **Send Email** window opens.
3. In **To**, type the recipient's email address.
4. Type a **Subject**.
5. Leave **Template** on **Plain message**.
6. Type the **Message**.
7. Click **Queue email**.

### What you see after
- "Email queued" — "Queued for delivery. It goes out on the next queue run." The email is added to the log as queued.
- "Queued — not delivered" — "Queued, but not delivered — outbound email is not configured yet." The email waits in the queue and nothing leaves until outbound email is set up.
- The email is a plain message with your organisation's name at the top and a footer saying it was sent through ProtectorCare.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Email, subject and message are required" | **To**, **Subject** or **Message** is empty. | Fill in all three, then click **Queue email**. |
| "Email not sent" | The email was refused or couldn't be queued. The reason shows under it. In most cases the attempt is also logged as not sent. | Read the reason, fix it and try again. |
| "Not authorised to send this template" | Only managers, company admins and platform admins can send email here. | Ask a manager or company admin to send it. |
| "Sending limit reached (30 messages an hour per person, 200 a day per organisation). The message was not sent." | You, or your organisation, reached the sending limit. | Wait, then send it again. |
| "Not sent: the address is on the suppression list (bounced, complained or unsubscribed)." | Earlier email to this address bounced, or the person complained or unsubscribed. | Contact the person another way. |
| "Could not check the sending limit — the message was not sent. Try again shortly." | The sending limit couldn't be checked, so nothing was sent. | Wait a few minutes and try again. |

### Rules behind it
- Only managers, company admins and platform admins may send a typed message. — *Source:* `supabase/functions/send-transactional-email/index.ts` · `"const STAFF_ROLES = new Set(['platform_admin', 'company_admin', 'manager'])"`
- The limit is 30 messages an hour for each person and 200 a day for each organisation. — *Source:* `supabase/functions/send-transactional-email/index.ts` · `"p_max: 30, p_window_seconds: 3600"` ; `supabase/functions/send-transactional-email/index.ts` · `"p_max: 200, p_window_seconds: 86400"`
- The organisation named in the email is always your own, set by the server. The footer asks the recipient to reply to your organisation directly. — *Source:* `supabase/functions/_shared/transactional-email-templates/staff-message.tsx` · `"set by the server from the caller's tenant"` ; `supabase/functions/_shared/transactional-email-templates/staff-message.tsx` · `"Sent by {org} through ProtectorCare. Reply to {org} directly if you have questions."`
- The email is logged as queued before it is handed to the email queue. Only email can be sent from here. — *Source:* `src/lib/communication-service.ts` · `"Log in communications table as queued"` ; `src/lib/communication-service.ts` · `"messages cannot be sent from here."`
- **Plain message** is the only template. — *Source:* `src/components/communications/SendEmailDialog.tsx` · `"{ value: "none", label: "Plain message" }"`

### Related
- [Check the Communications log](#check-the-communications-log)
- [Send a secure message](#send-a-secure-message) (to message someone inside ProtectorCare instead)
