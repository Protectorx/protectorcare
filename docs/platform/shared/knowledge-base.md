---
title: Knowledge Base
personas: [staff_admin, staff_employee]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: [knowledge]
routes: [/knowledge-base]
sources:
  - src/pages/KnowledgeBase.tsx
  - src/lib/knowledge-base.ts
  - supabase/migrations/20260930050200_knowledge_base.sql
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
  - supabase/migrations/20260926130000_job_board_flow.sql
  - src/App.tsx
  - src/lib/modules.ts
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/components/worker/WorkerTeamLinks.tsx
  - src/pages/WorkerPortal.tsx
  - src/components/CommandPalette.tsx
  - src/components/NotificationCenter.tsx
  - src/components/ProtectedRoute.tsx
  - src/components/QueryError.tsx
covers: [KB-01]
gaps: [GAP-015, GAP-055, NEW-shared-51, NEW-shared-52, NEW-shared-54]
status: current
last_verified: 444becf
---

# Knowledge Base

The Knowledge Base holds your organisation's own procedures, policies and how-tos. Managers and admins
write and publish articles. Everyone on the team reads them, and where an article asks for it, each
reader confirms they've read and understood it. Those confirmations are kept for audit. The Knowledge
Base is separate from the public Knowledge Hub that ProtectorCare runs on its website: nothing you write
here is ever public. It is also not the in-app help assistant.

## Read and confirm a Knowledge Base article

### What it's for
Open a procedure or policy your organisation has published and confirm you've read and understood it.
Your confirmation is kept for audit, against the version of the article you read.

### Who can do this
- Everyone with a back-office login in the organisation: employees, viewers, managers, company admins and platform admins. The page admits all five roles, and the server checks again that your login belongs to the organisation.
- External auditor logins can't read the Knowledge Base.

### Before you start
- Your organisation must have the **Knowledge Base** switched on.
- Employees and viewers see only published articles written for **Everyone on the team**. Drafts, archived articles and **Managers only** articles are shown to managers and admins only.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Communications** → **Knowledge Base** |
| Manager | Sidebar → **Communications** → **Knowledge Base** |
| Viewer | Sidebar → **Communications** → **Knowledge Base** |
| Employee | In the Worker Portal, open the **Help** tab and choose the **Knowledge Base** card. On other back-office pages: Sidebar → **Communications** → **Knowledge Base** |
| Asked to confirm an article | On any page with the sidebar: top bar → **Notifications** (the bell) → the "Please read: …" notification, which opens the article. The Worker Portal has no bell. |
| Any role, on a page with the sidebar | Ctrl/Cmd+K → **Navigation** → **Knowledge Base** |

Page: `/knowledge-base`

### Steps
1. Open the **Knowledge Base**. `→ /knowledge-base`
2. To list only the articles waiting for you, switch on **Only what I need to confirm**. To look for something else, type in **Search articles**.
3. Click the article in the list. Articles waiting for you carry a **Confirm** tag.
4. Read the article. The **Read and confirm** tag under its title shows that it asks for confirmation.
5. At the end of the article, click **I've read and understood this**.

### What you see after
- "Confirmed — thank you." — your confirmation of this version is saved and the button goes away.
- The tag under the title changes to "You confirmed {date}", and the article no longer shows under **Only what I need to confirm**.
- If a manager later changes the article's title or text, it becomes a new version and you're asked to confirm again. A notification titled "Updated: {title}" appears in the bell.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing has been published yet." | No article for everyone on the team has been published. | Ask a manager. |
| "No articles match." | Your search, or the **Only what I need to confirm** switch, hides every article. | Clear the search box, or switch off **Only what I need to confirm**. |
| "This article is empty." | The article was saved with no text. | Ask a manager to add the text. |
| "That article no longer exists or you can't see it." | While you had the article open, a manager unpublished or archived it, or made it **Managers only**. | Refresh the page. If the article is gone, ask a manager. |
| "Only published articles can be confirmed." | You're a manager or admin, and while you had the article open someone moved it back to draft or archived it. | Refresh the page. |
| "The Knowledge Base isn't switched on for your organisation. An admin can turn it on in Apps & modules." | The Knowledge Base was switched off for your organisation. | Ask a company admin to switch it back on. |
| "{module} is not switched on" | Your organisation hasn't switched on the Knowledge Base, so the page doesn't open. | Ask a company admin to switch it on. |
| "The Knowledge Base is for your organisation's staff and workers." | Your login has none of the staff roles in this organisation, for example an external auditor login. | Use your organisation's staff login. |
| "Couldn't load {what}" | The list of articles couldn't be loaded (the screen says *Couldn't load the knowledge base*). | Click **Try again**. |

### Rules behind it
- The page admits all five back-office roles and needs the Knowledge Base module. — *Source:* `src/App.tsx` · `"ModuleRoute moduleId="knowledge" roles={["platform_admin", "company_admin", "manager", "employee", "viewer"]}"`
- Employees and viewers are sent only published articles whose audience is everyone on the team. Managers and admins get every article. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"and (v_editor or (a.status = 'published' and a.audience = 'team'))"`
- The confirm button shows only on a published article that asks for confirmation, when you haven't confirmed its current version. — *Source:* `src/pages/KnowledgeBase.tsx` · `"a.requires_ack && a.status === "published" && !a.my_ack_at && !readOnly"`
- A confirmation is recorded once per person for each version. Clicking again changes nothing. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"on conflict (article_id, version, user_id) do nothing"`
- Nobody can change or delete a confirmation from the app, so the record stays for audit. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"revoke insert, update, delete on public.kb_articles, public.kb_acknowledgements from anon, authenticated"`
- The server refuses every Knowledge Base request while the module is switched off, whatever the page shows. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"raise exception 'knowledge_not_enabled'"`
- A login that is an external auditor is never a reader. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"and not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role = 'auditor')"`
- Confirming checks the article again on the server: someone who can no longer see it is told it no longer exists, and an article that isn't published can't be confirmed. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"if a.status <> 'published' then raise exception 'article_not_published'"`

### Not available
> On the "{module} is not switched on" screen, **Open Modules** and **Upgrade plan** lead to pages only company admins can use. Anyone else who clicks them lands on another page with no message, and nothing is switched on, so ask a company admin instead. (GAP-015, GAP-055)

### Related
- Guide `write-knowledge-article` · [Write and publish a Knowledge Base article](#write-and-publish-a-knowledge-base-article)
- [See who has confirmed an article](#see-who-has-confirmed-an-article)
- [Read and clear notifications](messages-and-notifications.md#read-and-clear-notifications)
- [Work out why a page won't open](getting-around.md#work-out-why-a-page-wont-open)
- Workers who use the phone app can confirm articles there too; the worker pages cover it.

### Help guide
```help-guide
id: confirm-knowledge-article
version: 1
keywords: [policy, procedure, confirm, read and understood, knowledge base, acknowledge, sop]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: [knowledge]
surface: desktop
route: /knowledge-base
```

## Write and publish a Knowledge Base article

### What it's for
Write a procedure, policy or how-to for your team and publish it, asking readers to confirm they've read it if you need that.
New articles start as drafts, so only managers and admins see them until you publish.

### Who can do this
- Managers, company admins and platform admins. The server decides: **+ New article** shows only when it says you can edit, and it checks your role again on every save.
- Employees and viewers can read articles but not write them.

### Before you start
- Your organisation must have the **Knowledge Base** switched on.
- Have the text ready. Articles are plain text of up to 50,000 characters, and line breaks are kept.
- Decide who reads it (**Everyone on the team** or **Managers only**) and whether readers must confirm it.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Communications** → **Knowledge Base** |
| Manager | Sidebar → **Communications** → **Knowledge Base** |
| Any of these roles | Ctrl/Cmd+K → **Navigation** → **Knowledge Base** |

Page: `/knowledge-base`

### Steps
1. Open the **Knowledge Base**. `→ /knowledge-base`
2. Click **+ New article**.
3. Type the **Title** (at least 3 characters).
4. Type a **Category**, or leave it as General.
5. Under **Who can read it**, choose **Everyone on the team** or **Managers only**.
6. To ask readers to confirm, switch on **Ask readers to confirm they've read and understood it**.
7. Type the article in **Text**.
8. Click **Save**. The article is saved as a draft and opens.
9. Check the draft, then click **Publish**.

### What you see after
- "Draft saved. Publish it when it's ready." — the draft is saved and opened, with the tag "Draft — only managers can see it".
- "Published — {n} {people} asked to read and confirm." — the article is live. Everyone in its audience except you gets a notification in the bell titled "Please read: {title}" that opens the article.
- "Published." — the article is live. It doesn't ask for confirmation (or there was nobody to ask), so nobody is notified.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Write the article before publishing it." | You clicked **Publish** on an article with no text. | Click **Edit**, type the article in **Text**, click **Save**, then click **Publish**. |
| "Please sign in again." | The server received the request without a signed-in login. | The article window stays open: copy your text, sign in again, then add the article again. |
| "{module} is not switched on" | Your organisation hasn't switched on the Knowledge Base. | Company admins: switch the Knowledge Base on for your organisation. Managers: ask a company admin. |

### Rules behind it
- Only managers, company admins and platform admins can write, change or publish articles. The server checks this on every request. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"if _editor and not public.is_tenant_staff(v_uid)"` ; `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"SELECT public.has_role(_uid,'manager'::app_role)"`
- **Save** stays greyed out until the title has at least 3 characters. The server accepts titles of 3 to 200 characters. — *Source:* `src/pages/KnowledgeBase.tsx` · `"disabled={title.trim().length < 3 || save.isPending}"` ; `supabase/migrations/20260930050200_knowledge_base.sql` · `"length(btrim(_title)) < 3 or length(btrim(_title)) > 200"`
- A new article is always saved as a draft. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"status text not null default 'draft'"`
- An article with no text can't be published. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"if _status = 'published' and length(btrim(a.body)) = 0 then raise exception 'empty_article'"`
- Readers are notified only when the article asks for confirmation, and only those in its audience: for a Managers only article, just managers and admins. The notification is an in-app notification in the bell. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"if _status = 'published' and a.status <> 'published' and n.requires_ack then"` ; `supabase/migrations/20260930050200_knowledge_base.sql` · `"and (_a.audience = 'team' or public.is_tenant_staff(p.id))"` ; `supabase/migrations/20260926130000_job_board_flow.sql` · `"insert into public.notifications (tenant_id, user_id, title, message, type, link)"`
- Creating, changing and publishing an article are written to the audit log. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"'kb_article_created'"` ; `supabase/migrations/20260930050200_knowledge_base.sql` · `"'kb_article_' || _status"`
- Articles are listed by category, A to Z, with General first. — *Source:* `src/lib/knowledge-base.ts` · `"Categories A–Z, "General" first"`

### Not available
> Managers who see the "{module} is not switched on" screen can't use its **Open Modules** and **Upgrade plan** buttons: they land on another page with no message. Ask a company admin to switch the Knowledge Base on. (GAP-015)

### Related
- Guide `confirm-knowledge-article` · [Read and confirm a Knowledge Base article](#read-and-confirm-a-knowledge-base-article)
- [Change a Knowledge Base article](#change-a-knowledge-base-article)
- [See who has confirmed an article](#see-who-has-confirmed-an-article)
- [Work out why a page won't open](getting-around.md#work-out-why-a-page-wont-open)

### Help guide
```help-guide
id: write-knowledge-article
version: 1
keywords: [write article, publish policy, procedure, new article, knowledge base, publish, sop, policy]
roles: [platform_admin, company_admin, manager]
modules: [knowledge]
surface: desktop
route: /knowledge-base
```

## Change a Knowledge Base article

### What it's for
Correct or update an article. Changing the title or text of a published article makes a new version, and
if the article asks for confirmation, everyone is asked to confirm again.

### Who can do this
- Managers, company admins and platform admins. **Edit** shows only to them.

### Before you start
- Decide whether the change needs a new confirmation. Changing the title or text of a published article makes a new version. Changing only the category, the audience or the confirmation switch doesn't.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Communications** → **Knowledge Base** |
| Manager | Sidebar → **Communications** → **Knowledge Base** |

Page: `/knowledge-base`

### Steps
1. Open the **Knowledge Base**. `→ /knowledge-base`
2. Click the article in the list.
3. Click **Edit**.
4. Change the **Title**, **Category**, **Who can read it**, the confirmation switch or the **Text**.
5. Click **Save**.

### What you see after
- "Saved." — the change is saved without a new version: the article is a draft or archived, or only its category, audience or confirmation setting changed.
- "Saved as version {n} — readers will be asked to confirm again." — the published article's title or text changed, so it is now a new version. If it asks for confirmation, everyone in its audience gets a notification titled "Updated: {title}" and must confirm the new version.
- Switching on the confirmation for an article that is already published, without changing its title or text, notifies nobody. Readers see the **Confirm** tag the next time they open the Knowledge Base.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Please sign in again." | The server received the request without a signed-in login. | The article window stays open: copy your changes, sign in again, then make them again. |
| "That article no longer exists or you can't see it." | The server couldn't find the article in your organisation's Knowledge Base. | Refresh the page and open the article again. |

### Rules behind it
- A new version is made only when a published article's title or text changes. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"v_bump := a.status = 'published' and (a.title <> btrim(_title) or a.body <> coalesce(_body, ''));"`
- Readers are notified and asked again only when the new version asks for confirmation. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"if v_bump and n.requires_ack then"`
- Earlier confirmations stay on record against the version they were given for. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"unique (article_id, version, user_id)"`
- Making a published article Managers only hides it from employees and viewers straight away. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"_status = 'published' and _audience = 'team'"`
- Every change is written to the audit log with the old and new title, version, audience and confirmation setting. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"'kb_article_updated'"`

### Not available
> "Saved as version {n} — readers will be asked to confirm again." also appears when the article doesn't ask for confirmation. In that case nobody is asked or notified (NEW-shared-51). A published article can be saved with its text removed, although an empty article can't be published, and readers then see "This article is empty." Check the **Text** before you click **Save** (NEW-shared-52).

### Related
- [Write and publish a Knowledge Base article](#write-and-publish-a-knowledge-base-article)
- [Unpublish, archive or republish an article](#unpublish-archive-or-republish-an-article)

## Unpublish, archive or republish an article

### What it's for
Take an article off readers' lists, retire it, or put it back. There is no delete: you retire an article by
archiving it, and an archived article can be published again.

### Who can do this
- Managers, company admins and platform admins. The buttons show only to them.

### Before you start
- The change happens as soon as you click. You aren't asked to check first.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Communications** → **Knowledge Base** |
| Manager | Sidebar → **Communications** → **Knowledge Base** |

Page: `/knowledge-base`

### Steps
1. Open the **Knowledge Base**. `→ /knowledge-base`
2. Click the article in the list. Drafts carry a **Draft** tag and archived articles an **Archived** tag.
3. Click **Unpublish** to move a published article back to draft, **Archive** to retire it, or **Publish** to put a draft or archived article back.

### What you see after
- "Moved back to draft." — the article is a draft again, and only managers and admins can see it.
- "Archived." — the article is retired, with the tag "Archived — only managers can see it".
- "Published." or "Published — {n} {people} asked to read and confirm." — the article is live again. If it asks for confirmation, everyone in its audience is notified again (see Not available).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Write the article before publishing it." | The article has no text, so it can't be published. | Click **Edit**, type the article in **Text**, click **Save**, then click **Publish**. |
| "Please sign in again." | The server received the request without a signed-in login. | Sign in again and repeat the change. |

### Rules behind it
- **Unpublish** shows only on a published article, **Archive** on any article that isn't archived, and **Publish** on drafts and archived articles. — *Source:* `src/pages/KnowledgeBase.tsx` · `"setStatus.mutate("draft")}>Unpublish"` ; `src/pages/KnowledgeBase.tsx` · `"setStatus.mutate("archived")}>Archive"` ; `src/pages/KnowledgeBase.tsx` · `"setStatus.mutate("published")}>Publish"`
- Drafts and archived articles are visible only to managers and admins. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"or (public._kb_is_reader(auth.uid(), _tenant) and _status = 'published' and _audience = 'team')"`
- Publishing again notifies readers again when the article asks for confirmation. The version doesn't change, so confirmations already given for it still count. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"if _status = 'published' and a.status <> 'published' and n.requires_ack then"` ; `supabase/migrations/20260930050200_knowledge_base.sql` · `"on conflict (article_id, version, user_id) do nothing"`
- Nobody can delete an article or a confirmation from the app. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"revoke insert, update, delete on public.kb_articles, public.kb_acknowledgements from anon, authenticated"`
- Each status change is written to the audit log. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"'kb_article_' || _status"`

### Not available
> Publishing an article again sends "Please read: {title}" to everyone in its audience, including people who already confirmed this version. Their earlier confirmation still counts, so for them the notification asks for nothing (NEW-shared-54).

### Related
- [Change a Knowledge Base article](#change-a-knowledge-base-article)
- [See who has confirmed an article](#see-who-has-confirmed-an-article)

## See who has confirmed an article

### What it's for
Check who has confirmed the current version of an article, and who hasn't yet. The list shows names and
dates only; it has no reminder or export button.

### Who can do this
- Managers, company admins and platform admins. The server refuses the list to anyone else.

### Before you start
- The article must be published and ask readers to confirm. Otherwise **Who has confirmed** doesn't show.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Communications** → **Knowledge Base** |
| Manager | Sidebar → **Communications** → **Knowledge Base** |

Page: `/knowledge-base`

### Steps
1. Open the **Knowledge Base**. `→ /knowledge-base`
2. Click the article in the list.
3. Click **Who has confirmed**.

### What you see after
- A list of everyone who can read the article, with a count such as "Version {n}. {done} of {total} confirmed."
- Next to each name: "Confirmed {date}", "Confirmed an earlier version ({date})" or "Not yet".
- "Confirmed an earlier version" means the person confirmed before the title or text last changed, and hasn't confirmed the new version yet.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {what}" | The list couldn't be loaded (the window says *Couldn't load confirmations*). | Click **Try again**. |

### Rules behind it
- Only managers, company admins and platform admins can open the list. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"-- Managers: who has confirmed the current version."` ; `supabase/migrations/20260930050200_knowledge_base.sql` · `"if _editor and not public.is_tenant_staff(v_uid)"`
- The list covers everyone in the organisation who can read the article: employees, viewers, managers and admins, or only managers and admins for a Managers only article. External auditor logins are never listed. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"and (a.audience = 'team' or public.is_tenant_staff(p.id))"`
- A confirmation counts only for the current version. An older one shows as an earlier version. — *Source:* `supabase/migrations/20260930050200_knowledge_base.sql` · `"k.version < a.version"`
- **Who has confirmed** shows only on a published article that asks for confirmation. — *Source:* `src/pages/KnowledgeBase.tsx` · `"onClick={() => setReport(true)}>Who has confirmed"`

### Related
- [Read and confirm a Knowledge Base article](#read-and-confirm-a-knowledge-base-article)
- [Change a Knowledge Base article](#change-a-knowledge-base-article)
