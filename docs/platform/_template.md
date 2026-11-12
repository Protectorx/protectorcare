---
title: <Area name, e.g. "Approving worker onboarding">
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: []
routes: []
sources: []
covers: []
gaps: []
status: current
last_verified: <short sha>
---

# <Area name>

<One paragraph: what this part of ProtectorCare is for and when people use it. State plainly what it
does NOT do if people commonly assume it does (cite the gap).>

## <Task, as an imperative: "Approve a worker's onboarding or ask for changes">

### What it's for
<First sentence = the in-app guide summary. Keep it under 160 characters.>

### Who can do this
- <Role or persona> — <how the app decides: route gate / module / firm owner-admin / MFA / Tier 2>.

### Before you start
- <Precondition or time window, with the exact label of anything the user must see first.>

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **<Group>** → **<Link>** |
| Manager | <Sidebar link, or Ctrl/Cmd+K → **Navigation** → **<Module>**, or the guide's Take me there link> |

Page: `<route>` · Tab: **<Tab label>** (`?tab=<value>`)

### Steps
1. <One action, exact labels in bold.> `→ <route if it moves page>`
2. …

### What you see after
- "<exact toast / status text>" — <what changed, who is notified, what happens next>.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "<exact message, {placeholders} for dynamic parts>" | <plain cause> | <fix, or who to ask> |

### Rules behind it
- <Rule in plain words.> — *Source:* `<path>` · `"<snippet present in that file>"`

### Not available
> <Only if something nearby is unbuilt, unwired or misleading. Say what to do instead.> (GAP-nnn)

### Related
- Guide `<id>` · [<page title>](<relative link>#<task-anchor>)

### Help guide
```help-guide
id: <kebab-id>
version: 1
keywords: [<words people type>]
roles: [<web roles>]            # staff guides; omit for portal guides
personas: [<worker|provider|plan_manager|support_coordinator>]   # portal guides
entitySection: <section id>     # /entity guides only (src/lib/entity-sections.ts)
entityCap: <pmAdmin|owner>      # optional: owner/admin-only actions inside a section
prtcasOnly: false               # true = only PRTCAS operators see it
modules: [<module ids>]
surface: desktop                # desktop | mobile
route: <route>
lead: <optional one line when the question assumes something false>
```
