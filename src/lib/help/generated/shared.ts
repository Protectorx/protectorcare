// GENERATED FILE — do not edit. Built from docs/platform/shared/*.md by scripts/docs/build-guides.mjs.
// Change the documentation, then run: npm run docs:guides -- shared
import type { HelpGuide } from "../guide-types";

/** Goes up by one whenever this folder's set of guide ids changes (library version = base + Σ REVISION). */
export const REVISION = 1;

export const GUIDES: HelpGuide[] = [
  {
    "id": "find-page-not-in-sidebar",
    "version": 1,
    "title": "Find a page that isn't in your sidebar",
    "summary": "Open a page that your sidebar doesn't list, using the search box, Ctrl/Cmd+K, a notification or the page's address.",
    "keywords": [
      "can't find",
      "missing",
      "sidebar",
      "where is",
      "menu",
      "admin page",
      "not in sidebar"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/dashboard",
    "lead": "The sidebar doesn't list every page you can open, so use search, a notification link or the page's address to reach the rest.",
    "when": [
      "The page must be open to your role. If it isn't, choosing it returns you to your home page with no message.",
      "A module's page opens only when your organisation has switched that module on."
    ],
    "steps": [
      {
        "text": "Click the search box at the top of the page (Search modules, records...) and type part of the page's name."
      },
      {
        "text": "Choose the page under Modules."
      },
      {
        "text": "If it isn't listed, press Ctrl+K (⌘K on a Mac) and, without typing anything, choose the page from the Navigation list."
      },
      {
        "text": "For a page that isn't a module, such as Subcontractor Claims or Ops Inbox, click the link in a notification about it."
      },
      {
        "text": "If nothing links to the page, type its address in your browser's address bar, for example /admin/restricted-payments, and press Enter."
      }
    ],
    "notes": [
      "The page opens if your role and your organisation's modules allow it.",
      "If its module is switched off, you see \"{module} is not switched on\" in place of the page.",
      "If the page isn't open to your role, you are returned to your home page with no message: the Dashboard for company admins, managers and viewers, or the Worker Portal (or Coordination) for employees.",
      "The sidebar leaves out pages your role can open. Managers have no link to Client Management, Rostering, Helpdesk, Timesheets, Audit Reports, Billing Ops, Subcontractor Claims, Restricted payments, Reportable incidents, Ops Inbox, Worker support, Job board approvals, Form Submissions or Coordination. Company admins have none to Intake pipeline, Care plan intake, Service agreements, Roster builder, Compliance register, Costing & invoicing, Capacity, Plan reviews or Audit Reports. Employees and viewers can open Leave Management and Attendances, but neither is in their sidebar. Nothing in the app links to Restricted payments or Reportable incidents. Type the address instead: /admin/restricted-payments, /admin/reportable-incidents, or /admin/billing-ops when Subcontractor Claims shows no Billing Ops button. The Provider Operations pages are at /ops/pipeline, /ops/care-plan, /ops/agreements, /ops/roster, /ops/compliance, /ops/costing, /ops/capacity and /ops/reviews."
    ],
    "errors": [
      {
        "message": "{module} is not switched on",
        "meaning": "Your organisation hasn't switched this module on, or your plan doesn't include it.",
        "fix": "Company admins: click Open Modules, or Upgrade plan if your plan doesn't include it. Everyone else: ask a company admin."
      },
      {
        "message": "Couldn't check which modules are switched on",
        "meaning": "Your organisation's list of modules couldn't be read, so the page can't tell whether it is allowed.",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/shared/getting-around.md#find-a-page-that-isnt-in-your-sidebar",
    "checks": [
      {
        "file": "src/components/GlobalSearch.tsx",
        "text": "Search modules, records..."
      },
      {
        "file": "src/components/GlobalSearch.tsx",
        "text": "Modules"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Subcontractor Claims"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Ops Inbox"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Client Management"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Rostering"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Helpdesk"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Timesheets"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Audit Reports"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Billing Ops"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Restricted payments"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Reportable incidents"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Worker support"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Job board approvals"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Form Submissions"
      },
      {
        "file": "src/components/AppSidebar.tsx",
        "text": "Coordination"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Intake pipeline"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Care plan intake"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Service agreements"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Roster builder"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Compliance register"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Costing & invoicing"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Capacity"
      },
      {
        "file": "src/lib/provider-workspace.ts",
        "text": "Plan reviews"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Leave Management"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Attendances"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Open Modules"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Upgrade plan"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Couldn't check which modules are switched on"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "find-admin-page",
    "version": 1,
    "title": "Open the Admin page",
    "summary": "Open the Admin page with Ctrl/Cmd+K or the search box, because it has no link in the sidebar or in the menu under your name.",
    "keywords": [
      "admin page",
      "admin",
      "platform admin",
      "users and roles",
      "where is admin",
      "audit log"
    ],
    "roles": [
      "platform_admin",
      "company_admin"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/admin",
    "lead": "The Admin page has no link in the sidebar. Open it with Ctrl+K (⌘K on a Mac).",
    "when": [
      "You need the company admin role. If you're not sure, open the Account menu: your roles are shown under your name, and company admin shows as Admin."
    ],
    "steps": [
      {
        "text": "Press Ctrl+K (⌘K on a Mac) on any back-office page."
      },
      {
        "text": "Without typing anything, choose Admin near the top of the Navigation list."
      },
      {
        "text": "Or type \"admin\" in the search box at the top (Search modules, records...) and choose Admin under Modules."
      },
      {
        "text": "Open the tab you need, for example Users & Roles, Audit Log, Auditors or Registration."
      }
    ],
    "notes": [
      "The Admin page opens on the Users & Roles tab.",
      "Its other tabs are Permissions, Modules, Audit Log, Auditors, Fairness, Registration, Plan and PRODA.",
      "A platform admin also sees the Tenants and Launch Checklist tabs.",
      "The page is headed Platform Admin, but for a company admin it covers only your own organisation. Its Modules tab only shows which modules are on; switch modules on in App Store. Changes on the Permissions tab are saved but have no effect yet."
    ],
    "errors": [
      {
        "message": "Activate your subscription",
        "meaning": "Your organisation's free trial has ended, or a failed payment's grace period has run out, so back-office pages are locked.",
        "fix": "Click Activate your subscription (or Activate — pay now), or Choose a different plan."
      }
    ],
    "doc": "docs/platform/shared/getting-around.md#open-the-admin-page",
    "checks": [
      {
        "file": "src/components/AccountMenu.tsx",
        "text": "Account menu"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Admin"
      },
      {
        "file": "src/components/CommandPalette.tsx",
        "text": "Navigation"
      },
      {
        "file": "src/components/GlobalSearch.tsx",
        "text": "Search modules, records..."
      },
      {
        "file": "src/components/GlobalSearch.tsx",
        "text": "Modules"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Users & Roles"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Audit Log"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Auditors"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Registration"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Permissions"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Fairness"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "Plan"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "PRODA"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Tenants"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Launch Checklist"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "Platform Admin"
      },
      {
        "file": "src/lib/modules.ts",
        "text": "App Store"
      },
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Activate your subscription"
      },
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Activate — pay now"
      },
      {
        "file": "src/components/TrialGate.tsx",
        "text": "Choose a different plan"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "<TabsTrigger value=\"auditors\">Auditors</TabsTrigger>"
      },
      {
        "file": "src/pages/Admin.tsx",
        "text": "<TabsTrigger value=\"billing\">Plan</TabsTrigger>"
      }
    ]
  },
  {
    "id": "confirm-knowledge-article",
    "version": 1,
    "title": "Read and confirm a Knowledge Base article",
    "summary": "Open a procedure or policy your organisation has published and confirm you've read and understood it.",
    "keywords": [
      "policy",
      "procedure",
      "confirm",
      "read and understood",
      "knowledge base",
      "acknowledge",
      "sop"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager",
      "employee",
      "viewer"
    ],
    "modules": [
      "knowledge"
    ],
    "surface": "desktop",
    "route": "/knowledge-base",
    "when": [
      "Your organisation must have the Knowledge Base switched on.",
      "Employees and viewers see only published articles written for Everyone on the team. Drafts, archived articles and Managers only articles are shown to managers and admins only."
    ],
    "steps": [
      {
        "text": "Open the Knowledge Base.",
        "route": "/knowledge-base"
      },
      {
        "text": "To list only the articles waiting for you, switch on Only what I need to confirm. To look for something else, type in Search articles."
      },
      {
        "text": "Click the article in the list. Articles waiting for you carry a Confirm tag."
      },
      {
        "text": "Read the article. The Read and confirm tag under its title shows that it asks for confirmation."
      },
      {
        "text": "At the end of the article, click I've read and understood this."
      }
    ],
    "notes": [
      "\"Confirmed — thank you.\" — your confirmation of this version is saved and the button goes away.",
      "The tag under the title changes to \"You confirmed {date}\", and the article no longer shows under Only what I need to confirm.",
      "If a manager later changes the article's title or text, it becomes a new version and you're asked to confirm again. A notification titled \"Updated: {title}\" appears in the bell.",
      "On the \"{module} is not switched on\" screen, Open Modules and Upgrade plan lead to pages only company admins can use. Anyone else who clicks them lands on another page with no message, and nothing is switched on, so ask a company admin instead."
    ],
    "errors": [
      {
        "message": "Nothing has been published yet.",
        "meaning": "No article for everyone on the team has been published.",
        "fix": "Ask a manager."
      },
      {
        "message": "No articles match.",
        "meaning": "Your search, or the Only what I need to confirm switch, hides every article.",
        "fix": "Clear the search box, or switch off Only what I need to confirm."
      },
      {
        "message": "This article is empty.",
        "meaning": "The article was saved with no text.",
        "fix": "Ask a manager to add the text."
      },
      {
        "message": "That article no longer exists or you can't see it.",
        "meaning": "While you had the article open, a manager unpublished or archived it, or made it Managers only.",
        "fix": "Refresh the page. If the article is gone, ask a manager."
      },
      {
        "message": "Only published articles can be confirmed.",
        "meaning": "You're a manager or admin, and while you had the article open someone moved it back to draft or archived it.",
        "fix": "Refresh the page."
      },
      {
        "message": "The Knowledge Base isn't switched on for your organisation. An admin can turn it on in Apps & modules.",
        "meaning": "The Knowledge Base was switched off for your organisation.",
        "fix": "Ask a company admin to switch it back on."
      },
      {
        "message": "{module} is not switched on",
        "meaning": "Your organisation hasn't switched on the Knowledge Base, so the page doesn't open.",
        "fix": "Ask a company admin to switch it on."
      },
      {
        "message": "The Knowledge Base is for your organisation's staff and workers.",
        "meaning": "Your login has none of the staff roles in this organisation, for example an external auditor login.",
        "fix": "Use your organisation's staff login."
      },
      {
        "message": "Couldn't load {what}",
        "meaning": "The list of articles couldn't be loaded (the screen says Couldn't load the knowledge base).",
        "fix": "Click Try again."
      }
    ],
    "doc": "docs/platform/shared/knowledge-base.md#read-and-confirm-a-knowledge-base-article",
    "checks": [
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Knowledge Base"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Everyone on the team"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Managers only"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Only what I need to confirm"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Search articles"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Confirm"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Read and confirm"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "I’ve read and understood this"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Confirmed — thank you."
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "You confirmed"
      },
      {
        "file": "supabase/migrations/20260930050200_knowledge_base.sql",
        "text": "Updated:"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Open Modules"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Upgrade plan"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Nothing has been published yet."
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "No articles match."
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "This article is empty."
      },
      {
        "file": "src/lib/knowledge-base.ts",
        "text": "That article no longer exists or you can't see it."
      },
      {
        "file": "src/lib/knowledge-base.ts",
        "text": "Only published articles can be confirmed."
      },
      {
        "file": "src/lib/knowledge-base.ts",
        "text": "The Knowledge Base isn't switched on for your organisation. An admin can turn it on in Apps & modules."
      },
      {
        "file": "src/lib/knowledge-base.ts",
        "text": "The Knowledge Base is for your organisation's staff and workers."
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Couldn't load"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "write-knowledge-article",
    "version": 1,
    "title": "Write and publish a Knowledge Base article",
    "summary": "Write a procedure, policy or how-to for your team and publish it, asking readers to confirm they've read it if you need that.",
    "keywords": [
      "write article",
      "publish policy",
      "procedure",
      "new article",
      "knowledge base",
      "publish",
      "sop",
      "policy"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager"
    ],
    "modules": [
      "knowledge"
    ],
    "surface": "desktop",
    "route": "/knowledge-base",
    "when": [
      "Your organisation must have the Knowledge Base switched on.",
      "Have the text ready. Articles are plain text of up to 50,000 characters, and line breaks are kept.",
      "Decide who reads it (Everyone on the team or Managers only) and whether readers must confirm it."
    ],
    "steps": [
      {
        "text": "Open the Knowledge Base.",
        "route": "/knowledge-base"
      },
      {
        "text": "Click + New article."
      },
      {
        "text": "Type the Title (at least 3 characters)."
      },
      {
        "text": "Type a Category, or leave it as General."
      },
      {
        "text": "Under Who can read it, choose Everyone on the team or Managers only."
      },
      {
        "text": "To ask readers to confirm, switch on Ask readers to confirm they've read and understood it."
      },
      {
        "text": "Type the article in Text."
      },
      {
        "text": "Click Save. The article is saved as a draft and opens."
      },
      {
        "text": "Check the draft, then click Publish."
      }
    ],
    "notes": [
      "\"Draft saved. Publish it when it's ready.\" — the draft is saved and opened, with the tag \"Draft — only managers can see it\".",
      "\"Published — {n} {people} asked to read and confirm.\" — the article is live. Everyone in its audience except you gets a notification in the bell titled \"Please read: {title}\" that opens the article.",
      "\"Published.\" — the article is live. It doesn't ask for confirmation (or there was nobody to ask), so nobody is notified.",
      "Managers who see the \"{module} is not switched on\" screen can't use its Open Modules and Upgrade plan buttons: they land on another page with no message. Ask a company admin to switch the Knowledge Base on."
    ],
    "errors": [
      {
        "message": "Write the article before publishing it.",
        "meaning": "You clicked Publish on an article with no text.",
        "fix": "Click Edit, type the article in Text, click Save, then click Publish."
      },
      {
        "message": "Please sign in again.",
        "meaning": "The server received the request without a signed-in login.",
        "fix": "The article window stays open: copy your text, sign in again, then add the article again."
      },
      {
        "message": "{module} is not switched on",
        "meaning": "Your organisation hasn't switched on the Knowledge Base.",
        "fix": "Company admins: switch the Knowledge Base on for your organisation. Managers: ask a company admin."
      }
    ],
    "doc": "docs/platform/shared/knowledge-base.md#write-and-publish-a-knowledge-base-article",
    "checks": [
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Knowledge Base"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Everyone on the team"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Managers only"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "+ New article"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Title"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Category"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Who can read it"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Ask readers to confirm they’ve read and understood it"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Text"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Save"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Publish"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Draft saved. Publish it when it’s ready."
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Draft — only managers can see it"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Published —"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "asked to read and confirm."
      },
      {
        "file": "supabase/migrations/20260930050200_knowledge_base.sql",
        "text": "Please read:"
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Published."
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Open Modules"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Upgrade plan"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "is not switched on"
      },
      {
        "file": "src/lib/knowledge-base.ts",
        "text": "Write the article before publishing it."
      },
      {
        "file": "src/pages/KnowledgeBase.tsx",
        "text": "Edit"
      },
      {
        "file": "src/lib/knowledge-base.ts",
        "text": "Please sign in again."
      }
    ]
  },
  {
    "id": "send-secure-message",
    "version": 1,
    "title": "Send a secure message",
    "summary": "Start a conversation with one or more people who have a login in your organisation, from the Messages button on any page.",
    "keywords": [
      "message",
      "messages",
      "secure message",
      "chat",
      "conversation",
      "group message",
      "contact worker",
      "contact family",
      "new conversation"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager",
      "employee",
      "viewer"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/dashboard",
    "lead": "Participants and family members aren't in the list. You can reply once they message you from their app.",
    "when": [
      "Only people with a login in your organisation are listed. Participants and family members aren't; when one of them messages from their app, the conversation appears in your list instead."
    ],
    "steps": [
      {
        "text": "Click the round Messages button in the bottom-right corner of the page."
      },
      {
        "text": "Click the plus button next to Secure Messages. The New Conversation window opens."
      },
      {
        "text": "Under Participants, tick the person you want to message, or tick several people for a group. Leave your own name unticked: you are always added."
      },
      {
        "text": "For a group, type a name in Title (optional)."
      },
      {
        "text": "Click Create."
      },
      {
        "text": "Type your message in Type a message... and press Enter, or click the send button beside it."
      }
    ],
    "notes": [
      "The new conversation opens on the right and is listed on the left, with the most recently active conversation at the top.",
      "The other people see the conversation the next time they open Messages.",
      "Your messages show on the right with the time. \"✓✓\" appears on a message once someone else in the conversation has opened it.",
      "If a colleague isn't in the Participants list, they have no login in your organisation. There is no in-app way to add a new office login: a company admin asks ProtectorCare support to add one. The people you message aren't sent a bell notification, and the Messages button shows no unread count, so they find your message only when they next open Messages."
    ],
    "errors": [
      {
        "message": "Select at least one participant",
        "meaning": "You clicked Create without ticking anyone.",
        "fix": "Tick at least one person under Participants, then click Create."
      },
      {
        "message": "Failed to create conversation",
        "meaning": "The conversation couldn't be saved.",
        "fix": "Check your connection and try again."
      },
      {
        "message": "Something went wrong",
        "meaning": "Your message wasn't saved. A technical message can appear instead of these words.",
        "fix": "The box clears as soon as you send, so type the message again and resend it."
      }
    ],
    "doc": "docs/platform/shared/messages-and-notifications.md#send-a-secure-message",
    "checks": [
      {
        "file": "src/components/MessagingLauncher.tsx",
        "text": "Messages"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "Secure Messages"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "New Conversation"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "Participants"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "Title (optional)"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "Create"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "Type a message..."
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "✓✓"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "Select at least one participant"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "Failed to create conversation"
      },
      {
        "file": "src/hooks/use-secure-messaging.ts",
        "text": "Something went wrong"
      }
    ]
  },
  {
    "id": "read-notifications",
    "version": 1,
    "title": "Read and clear notifications",
    "summary": "See the alerts ProtectorCare sends you, open the page each one points to, and mark them read or clear them.",
    "keywords": [
      "notifications",
      "notification",
      "bell",
      "alerts",
      "unread",
      "read all",
      "clear notifications"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager",
      "employee",
      "viewer"
    ],
    "modules": [],
    "surface": "desktop",
    "route": "/settings",
    "steps": [
      {
        "text": "Click the bell (Notifications) in the top bar."
      },
      {
        "text": "Click a notification to open the page it points to. It is marked read."
      },
      {
        "text": "To mark everything in the list as read, click Read all."
      },
      {
        "text": "To remove everything in the list, click Clear."
      }
    ],
    "notes": [
      "Unread notifications have a dot and a tinted background. A small arrow icon means the notification opens a page.",
      "The number on the bell counts the unread notifications in the list, and shows \"9+\" above nine.",
      "\"No notifications yet\" — your list is empty, for example after Clear.",
      "The Worker Portal has no bell, so an employee sees notifications, such as requests to read a Knowledge Base article and Team Chat direct messages, only after opening a back-office page."
    ],
    "errors": [
      {
        "message": "Couldn't mark your notifications as read. Please try again.",
        "meaning": "Read all didn't save. Nothing was marked read.",
        "fix": "Click Read all again."
      },
      {
        "message": "Couldn't clear your notifications. Please try again.",
        "meaning": "Clear didn't save. Nothing was removed.",
        "fix": "Click Clear again."
      },
      {
        "message": "Couldn't load notifications",
        "meaning": "The list couldn't be read. Anything loaded earlier stays on screen.",
        "fix": "Click Try again, or close and reopen the bell."
      }
    ],
    "doc": "docs/platform/shared/messages-and-notifications.md#read-and-clear-notifications",
    "checks": [
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Notifications"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Read all"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Clear"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "9+"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "No notifications yet"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Couldn't mark your notifications as read. Please try again."
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Couldn't clear your notifications. Please try again."
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Couldn't load notifications"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Try again"
      }
    ]
  },
  {
    "id": "team-chat-channel",
    "version": 1,
    "title": "Use Team Chat channels and direct messages",
    "summary": "Talk with your organisation's staff and workers in shared channels, or one to one in direct messages.",
    "keywords": [
      "team chat",
      "channel",
      "channels",
      "dm",
      "direct message",
      "group chat",
      "discuss",
      "new channel",
      "private channel"
    ],
    "roles": [
      "platform_admin",
      "company_admin",
      "manager",
      "employee"
    ],
    "modules": [
      "discuss"
    ],
    "surface": "desktop",
    "route": "/discuss",
    "when": [
      "Your organisation has the Team Chat module switched on. If it isn't, ask a company admin."
    ],
    "steps": [
      {
        "text": "Open Team Chat. It opens on #general.",
        "route": "/discuss"
      },
      {
        "text": "Click a channel under Channels, or click a person's name under Direct messages to message them alone."
      },
      {
        "text": "If the channel is greyed out, you haven't joined it yet: click Join."
      },
      {
        "text": "Type your message in the box at the bottom and click Send, or press Enter."
      },
      {
        "text": "To start a channel, click + New channel."
      },
      {
        "text": "Type a Name, and optionally fill in What’s it for? (optional)."
      },
      {
        "text": "Switch on Private channel if only the people you add should see it."
      },
      {
        "text": "Tick the people to add, then click Create. Typing in Find people narrows the list."
      }
    ],
    "notes": [
      "\"#{name} created.\" — the new channel opens. Each person you added gets a bell notification \"Added to #{channel}\".",
      "The first message you send someone in a direct message gives them a bell notification \"New message from {name}\". Later messages don't, until they have read the earlier ones.",
      "A number next to a channel or person shows messages you haven't read. Opening the channel or conversation clears it.",
      "Viewers see Team Chat in the sidebar, but opening it sends them back to their home page: Team Chat isn't for viewers.",
      "If Team Chat is switched off, managers and employees see a screen saying it is not switched on, with Open Modules and Upgrade plan buttons that don't work for them. Ask a company admin to switch it on."
    ],
    "errors": [
      {
        "message": "A channel with that name already exists.",
        "meaning": "Channel names are unique among channels that aren't archived.",
        "fix": "Choose a different name."
      },
      {
        "message": "That channel isn't available — it may have been archived or you were removed.",
        "meaning": "The channel was archived, or you were taken out of a private channel.",
        "fix": "Choose another channel. Ask the channel's owner if you need to be added back."
      },
      {
        "message": "That channel no longer exists or you can't see it.",
        "meaning": "The channel was archived, or you lost access to it, before your click went through.",
        "fix": "Choose another channel."
      },
      {
        "message": "That channel is archived.",
        "meaning": "The channel was archived while you had it open.",
        "fix": "Post in another channel."
      },
      {
        "message": "That person isn't on your team any more.",
        "meaning": "The person no longer has a team role in your organisation.",
        "fix": "Message someone else, or ask a company admin."
      },
      {
        "message": "Team Chat is for your organisation's staff and workers.",
        "meaning": "Your login isn't on the team (for example, it also has the viewer role).",
        "fix": "Ask a company admin to check your role."
      },
      {
        "message": "Couldn't load {Team Chat or messages}",
        "meaning": "The channel list or the messages couldn't be read.",
        "fix": "Click Try again."
      },
      {
        "message": "Something went wrong — please try again.",
        "meaning": "The action didn't go through.",
        "fix": "Try again."
      }
    ],
    "doc": "docs/platform/shared/messages-and-notifications.md#use-team-chat-channels-and-direct-messages",
    "checks": [
      {
        "file": "src/components/worker/WorkerTeamLinks.tsx",
        "text": "Team Chat"
      },
      {
        "file": "src/components/worker/WorkerTeamLinks.tsx",
        "text": "Channels"
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "Direct messages"
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "Join"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "Send"
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "+ New channel"
      },
      {
        "file": "src/pages/WorkerPortal.tsx",
        "text": "Name"
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "What’s it for? (optional)"
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "Private channel"
      },
      {
        "file": "src/components/MessagingCenter.tsx",
        "text": "Create"
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "Find people"
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "created."
      },
      {
        "file": "supabase/migrations/20260930050100_team_chat.sql",
        "text": "Added to #"
      },
      {
        "file": "supabase/migrations/20260930050100_team_chat.sql",
        "text": "New message from"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Open Modules"
      },
      {
        "file": "src/components/ProtectedRoute.tsx",
        "text": "Upgrade plan"
      },
      {
        "file": "src/lib/team-chat.ts",
        "text": "A channel with that name already exists."
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "That channel isn’t available — it may have been archived or you were removed."
      },
      {
        "file": "src/lib/team-chat.ts",
        "text": "That channel no longer exists or you can't see it."
      },
      {
        "file": "src/lib/team-chat.ts",
        "text": "That channel is archived."
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "That person isn’t on your team any more."
      },
      {
        "file": "src/lib/team-chat.ts",
        "text": "Team Chat is for your organisation's staff and workers."
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Couldn't load"
      },
      {
        "file": "src/components/NotificationCenter.tsx",
        "text": "Try again"
      },
      {
        "file": "src/lib/team-chat.ts",
        "text": "Something went wrong — please try again."
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "{sending ? \"Sending…\" : \"Send\"}"
      },
      {
        "file": "src/pages/TeamChat.tsx",
        "text": "{create.isPending ? \"Creating…\" : \"Create\"}"
      },
      {
        "file": "src/components/QueryError.tsx",
        "text": "Couldn&apos;t load {what}"
      }
    ]
  }
];
