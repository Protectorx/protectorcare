---
title: Users and roles
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: []
routes: [/settings?tab=team, /admin?tab=users, /admin?tab=audit, /admin?tab=permissions]
sources:
  - src/components/GlobalSearch.tsx
  - src/pages/Admin.tsx
  - src/lib/user-roles.ts
  - src/pages/Settings.tsx
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20260929000100_audit_money_write_security.sql
  - supabase/migrations/20260308133026_1c66fa33-f169-40ef-9b59-de681b40077f.sql
  - src/components/PermissionsMatrix.tsx
  - src/lib/search/module-search.ts
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/lib/module-tiers.ts
  - src/components/AccountMenu.tsx
  - src/components/AppSidebar.tsx
  - src/components/admin/GlobalControlWizard.tsx
  - src/components/employees/WorkerMobileInviteButton.tsx
  - src/components/QueryError.tsx
  - src/components/ProtectedRoute.tsx
  - src/App.tsx
  - src/contexts/AuthContext.tsx
  - supabase/functions/atomic-onboard/index.ts
covers: [invite-team-member, assign-remove-role, audit-log]
gaps: [GAP-001, GAP-006, GAP-012, GAP-016, GAP-020, NEW-staff-admin-setup-51, NEW-staff-admin-setup-52, NEW-staff-admin-setup-53, NEW-staff-admin-setup-54]
status: current
last_verified: 444becf
---

# Users and roles

Company admins decide who in the organisation is a company admin, manager, employee or viewer, and can
read the organisation's audit trail. Both happen on the Admin page, which has no sidebar link. Two things
people often expect are not there: there is no in-app way to add a brand-new office login to your
organisation (GAP-001), and the Permissions tab on the Admin page changes nothing (GAP-006).

## Add an office colleague: what works today

### What it's for
Give a colleague access to your organisation's back office. How you do it depends on whether they already
have a login in your organisation, because no screen in ProtectorCare can create a new office login.

### Who can do this
- Company admins and platform admins. The **Team** tab in Settings and the Admin page are shown only to them.
- A new office login for your organisation comes from ProtectorCare support.

### Before you start
- Find out whether the person is an office colleague or a support worker. Support workers use the phone app, which has its own invite.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Team** tab, or click your name at the bottom of the sidebar (**Settings menu**) → **Settings & Admin** → **Team** tab |
| Platform admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Team** tab, or click your name at the bottom of the sidebar (**Settings menu**) → **Settings & Admin** → **Team** tab |

Page: `/settings?tab=team` · Tab: **Team** (`?tab=team`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Team** tab. `→ /settings?tab=team`
3. Look for the person under **Team Members**.
4. If they are listed, give them the role they need on the Admin page (see [Make someone a manager or company admin, or remove a role](#make-someone-a-manager-or-company-admin-or-remove-a-role)).
5. If they are a support worker, invite them to the phone app instead: in the sidebar, open **Employees** (under **Human Resources**, when that module is switched on) and click **Invite to mobile** on their row.
6. If they are an office colleague who isn't listed, contact ProtectorCare support to get them a login in your organisation.

### What you see after
- Each person under **Team Members** shows their roles as badges, or **No role** when they have none.
- Nothing on the **Team** tab sends anything to the person or creates a login.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No role" | The person has a login in your organisation but holds no role. | Give them a role on the Admin page, on the **Users & Roles** tab. |
| "Add an email to this employee first" | You clicked **Invite to mobile** for an employee record that has no email address. | Add their email address to the employee record, then click **Invite to mobile** again. |

### Rules behind it
- The **Invite** button on the Team tab only shows a message: it creates no login and nothing is sent. — *Source:* `src/pages/Settings.tsx` · `"Email invites are not enabled yet — there is no edge function sending them."`
- Signing up creates a new organisation and makes the person its company admin. The only sign-up that joins an organisation that already exists is a claim on PRTCAS's own organisation. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"supabase.from("user_roles").insert({ user_id: userId, role: "company_admin" })"` ; `supabase/functions/atomic-onboard/index.ts` · `"PRTCAS's own ABN is a claim on the existing PRTCAS organisation, never"`
- A login that already belongs to an organisation can't sign up for another one. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"User already has a workspace"`
- The Team tab lists only logins whose profile belongs to your organisation. — *Source:* `src/pages/Settings.tsx` · `"const { data: profiles, error: profilesError } = await supabase.from("profiles").select("*").eq("tenant_id", tenant.id);"`
- The **Employees** module is not part of every plan, so its sidebar entry can be missing. — *Source:* `src/lib/module-tiers.ts` · `"export const FREE_MODULES = ["client-management", "worker-portal", "discuss", "documents"];"`

### Not available
> **Invite** on the **Team** tab shows "Email invites aren't enabled yet" and sends nothing. Its message suggests sending your sign-up link instead, but signing up creates a separate, new organisation; it never adds the person to yours. To get a new office login for your organisation, contact ProtectorCare support. (GAP-001)

### Related
- Guide `invite-team-member` (the hand-written in-app guide for this task)
- [Make someone a manager or company admin, or remove a role](#make-someone-a-manager-or-company-admin-or-remove-a-role)
- [Use a login that already has a workspace](sign-up-and-create-workspace.md#use-a-login-that-already-has-a-workspace)

## Open the Admin page

### What it's for
Open the Admin page, where you change people's roles and read your organisation's audit trail. It has no
link in the sidebar, so you open it from the search box.

### Who can do this
- Company admins and platform admins. The page's route admits only those two roles, and the search box doesn't offer **Admin** to managers, employees or viewers.

### Before you start
Nothing needs to be set up first.

### Where
| You are | How to get there |
|---|---|
| Company admin | Search box at the top of the page → type admin → **Admin** under **Modules**, or Ctrl/Cmd+K → **Navigation** → **Admin** |
| Platform admin | Search box at the top of the page → type admin → **Admin** under **Modules**, or Ctrl/Cmd+K → **Navigation** → **Admin** |

Page: `/admin?tab=users` · Tab: **Users & Roles** (`?tab=users`)

### Steps
1. Click the search box at the top of the page (**Search modules, records...**) and type admin.
2. Choose **Admin** under **Modules**. `→ /admin?tab=users`
3. Open the tab you need, for example **Users & Roles** or **Audit Log**.

### What you see after
- The page is headed **Platform Admin**, even for a company admin, and opens on the **Users & Roles** tab. (GAP-020)
- Company admins see the tabs **Users & Roles**, **Permissions**, **Modules**, **Audit Log**, **Auditors**, **Fairness**, **Registration**, **Plan** and **PRODA**. Platform admins also see **Tenants** and **Launch Checklist**.
- The **Modules** tab only lists each module as **Active** or **Off**. Modules are switched on and off in the App Store, not here. (GAP-020)

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No matches for '{text}'" | Nothing matches what you typed in the search box at the top of the page. Managers, employees and viewers aren't offered **Admin** there. | Check the spelling. If you typed admin and still see this, your login is not a company admin: ask a company admin in your organisation. |
| "No results found." | You typed in the Ctrl/Cmd+K search box. Once two or more characters are typed, its **Navigation** list is hidden and only records are searched. | Clear the box, then choose **Admin** from the **Navigation** list, or use the search box at the top of the page instead. |

If ProtectorCare takes you to your usual home page instead of the Admin page, your login is not a company
admin. Ask a company admin in your organisation to give you the role.

### Rules behind it
- Only company admins and platform admins can open the Admin page. Anyone else is sent to their own home page, without a message. — *Source:* `src/App.tsx` · `"<ModuleRoute moduleId="admin" roles={["platform_admin", "company_admin"]}><Admin />"` ; `src/components/ProtectedRoute.tsx` · `"Send them to their own home instead."`
- The Admin page can't be switched off: it is one of the platform modules that are always on. — *Source:* `src/lib/module-tiers.ts` · `"export const PLATFORM_MODULES = ["dashboard", "settings", "app-store", "admin", "install"];"`
- The search box at the top of the page doesn't offer **Admin** to managers, employees or viewers. — *Source:* `src/lib/search/module-search.ts` · `"const ADMIN_ONLY_IDS = new Set(["install", "monitoring", "enterprise", "data-migration", "admin", "webhooks"]);"`
- The Ctrl/Cmd+K box lists every module under **Navigation**, whatever your role, so a manager can choose **Admin** there and is then sent back to their home page (NEW-staff-admin-setup-52). — *Source:* `src/components/CommandPalette.tsx` · `"const modules = useMemo(() => getInstalledModules(), []);"`
- The Ctrl/Cmd+K box shows the **Navigation** list only while fewer than 2 characters are typed. — *Source:* `src/components/CommandPalette.tsx` · `"{debouncedQuery.length < 2 && ("`
- The page opens on the Users & Roles tab unless the link names another tab. — *Source:* `src/pages/Admin.tsx` · `"const initialTab = searchParams.get("tab") || "users";"`
- The Tenants and Launch Checklist tabs are shown only to platform admins. — *Source:* `src/pages/Admin.tsx` · `"{isPlatformAdmin && <TabsTrigger value="tenants">Tenants</TabsTrigger>}"` ; `src/pages/Admin.tsx` · `"{isPlatformAdmin && <TabsTrigger value="launch">Launch Checklist</TabsTrigger>}"`

### Not available
> There is no sidebar link to the Admin page. **Settings & Admin**, in the menu under your name at the bottom of the sidebar, opens Settings, not the Admin page. (GAP-016)

### Related
- [Make someone a manager or company admin, or remove a role](#make-someone-a-manager-or-company-admin-or-remove-a-role)
- [See what changed in your organisation](#see-what-changed-in-your-organisation)
- [Switch a module on or off](modules-and-care-segments.md#switch-a-module-on-or-off)

## Make someone a manager or company admin, or remove a role

### What it's for
Give or remove a role for someone who already has a login in your organisation. The roles are
company_admin, manager, employee and viewer, and a person can hold more than one.

### Who can do this
- Company admins, for people whose login belongs to their own organisation. The database checks this again on every change.
- Platform admins, who can also give and remove the platform_admin role. Company admins can't.

### Before you start
- The person must already have a login in your organisation, so that they are listed in **Users & Role Management**. A new office login comes from ProtectorCare support.
- To take **company_admin** away from someone, another person in your organisation must already hold it.

### Where
| You are | How to get there |
|---|---|
| Company admin | Search box at the top of the page → type admin → **Admin** → **Users & Roles** tab |
| Platform admin | Search box at the top of the page → type admin → **Admin** → **Users & Roles** tab |

Page: `/admin?tab=users` · Tab: **Users & Roles** (`?tab=users`)

### Steps
1. In the search box at the top of the page, type admin and choose **Admin** under **Modules**. `→ /admin?tab=users`
2. On the **Users & Roles** tab, find the person in **Users & Role Management**.
3. To give a role, open **Add role...** in their row and choose the role, for example **manager** or **company_admin**.
4. To remove a role, click the × on that role's badge under **Current Roles**.
5. In the confirmation box, click **Remove role**.

### What you see after
- "Role added" or "Role removed" — their row changes straight away. If they are signed in, their own screens catch up when their app next loads their account, for example when they reload the page or sign in again.
- "They already have the {role} role." or "They no longer had the {role} role." — someone else made the same change first, so nothing more changed.
- If you remove your own **company_admin** role, the confirmation box warns "You will lose access to this Admin page immediately." Unless you are also a platform admin, the server refuses any role change you try from then on, and the Admin page closes for you when your account next loads (NEW-staff-admin-setup-51).
- Someone who holds no role shows **No roles** under **Current Roles**.
- A row that reads **Auditor login — can't hold other roles** has no **Add role...** list. Auditor logins stay read-only.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This is the organisation's only company admin. Make someone else a company admin first." | You tried to remove the last **company_admin** in your organisation. | Give **company_admin** to someone else first, then remove it. |
| "You don't have permission to change this person's roles. A company admin can change roles only for people in their own organisation." | The person no longer belongs to your organisation, or you are no longer a company admin. | Reload the page and check their row. If you have lost the role, ask another company admin. |
| "This is an auditor login. Auditor logins stay read-only and can't hold any other role — this person needs a separate login for staff work." | The person signs in with an auditor login. | Contact ProtectorCare support for a separate staff login for them. |
| "That login no longer exists." | The login was deleted after the page loaded. | Reload the page. |
| "The role was not added — the server did not confirm the change. Refresh and check before trying again." | The server answered without confirming the change. | Reload the page and check their row before you try again. |
| "The role was not removed — the server did not confirm the change. Refresh and check before trying again." | The server answered without confirming the change. | Reload the page and check their row before you try again. |
| "Role changes are unavailable until the latest server update is applied. Try again later." | The server doesn't have the update that role changes need yet. | Try again later. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Signed-in users can't write roles directly. Every change goes through two server functions that check who is asking. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"revoke insert, update, delete on public.user_roles from authenticated, anon;"`
- A company admin can change roles only for people in their own organisation, and never the platform_admin role. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"You can change roles only for people in your organisation."` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"Only a platform admin can give or remove platform_admin."`
- The × on a platform_admin badge is greyed out unless you are a platform admin, and platform_admin is offered in **Add role...** only to platform admins. — *Source:* `src/pages/Admin.tsx` · `"(r.role === "platform_admin" && !isPlatformAdmin)"` ; `src/pages/Admin.tsx` · `"const assignableRoles = isPlatformAdmin ? ALL_ROLES : TENANT_ASSIGNABLE_ROLES;"`
- An organisation always keeps at least one company admin. The page checks before it asks you to confirm, and the database refuses the removal too. — *Source:* `src/pages/Admin.tsx` · `"if (admins <= 1) {"` ; `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"Never remove a tenant's last company_admin (self-lockout)."`
- The auditor role is never given on this tab, and an auditor login can hold no other role. Auditor logins are created separately, on the Auditors tab. — *Source:* `src/pages/Admin.tsx` · `"const ALL_ROLES: AppRole[] = ["platform_admin", "company_admin", "manager", "employee", "viewer"];"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"Auditor access is issued with Create auditor, which makes a dedicated auditor login."`
- The manager, company_admin and platform_admin roles can be given only to a login that belongs to an organisation. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"%s can be given only to someone who belongs to an organisation."`
- The list shows only logins whose profile belongs to your organisation, platform admins included. — *Source:* `src/pages/Admin.tsx` · `"const { data: profiles, error: profilesError } = await supabase.from("profiles").select("*").eq("tenant_id", tenant.id);"`
- Every role change is written to the role history and to your organisation's audit log. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"insert into public.user_role_history (op, user_id, role, tenant_id, actor, via, source, reason, role_row_id)"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"case _op when 'grant' then 'user_role_granted' else 'user_role_revoked' end"`
- A change is reported only when the server confirms it happened. — *Source:* `src/lib/user-roles.ts` · `"if (r?.granted === true) return { already: false };"` ; `src/lib/user-roles.ts` · `"if (r?.revoked === true) return { missing: false };"`
- A person's roles are read each time their app loads their account: when the page loads, when they sign in, and when their session changes. — *Source:* `src/contexts/AuthContext.tsx` · `"Fetch user roles (a failure here must not leave roles = [] as if the user had none)."` ; `src/contexts/AuthContext.tsx` · `"supabase.auth.onAuthStateChange("`

### Not available
> The **Permissions** tab (**Permissions Matrix**) saves ticks for each role, but nothing in ProtectorCare reads them. Changing these has no effect today, even when the page confirms the change. (GAP-006)

> In the Control Wizard, **Users & Permissions** only opens Settings. It has no role controls. (GAP-012)

### Related
- Guide `invite-team-member` (getting a colleague access in the first place)
- [Open the Admin page](#open-the-admin-page)
- [See what changed in your organisation](#see-what-changed-in-your-organisation)

### Help guide
```help-guide
id: change-user-role
version: 1
keywords: [role, admin, manager, permission, promote, rights, remove admin, access, company admin, viewer, employee, last admin, auditor]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /admin?tab=users
checks:
  - file: src/lib/modules.ts
    text: 'id: "admin", name: "Admin"'
  - file: src/lib/search/module-search.ts
    text: '"data-migration", "admin", "webhooks"'
```

## See what changed in your organisation

### What it's for
See the audit trail recorded for your organisation, newest first, 15 entries per page. Each entry shows the
action, the kind of record and when it happened, for example a role given or removed.

### Who can do this
- Company admins and platform admins. The Admin page is limited to them, and the database shows an organisation's audit entries only to its company admins and platform admins.

### Before you start
Nothing needs to be set up first.

### Where
| You are | How to get there |
|---|---|
| Company admin | Search box at the top of the page → type admin → **Admin** → **Audit Log** tab |
| Platform admin | Search box at the top of the page → type admin → **Admin** → **Audit Log** tab |

Page: `/admin?tab=audit` · Tab: **Audit Log** (`?tab=audit`)

### Steps
1. In the search box at the top of the page, type admin and choose **Admin** under **Modules**.
2. Open the **Audit Log** tab. `→ /admin?tab=audit`
3. Read the **Audit Trail**: each row shows the **Action**, the **Entity** (the kind of record), the start of the **Entity ID** and the **Time**.
4. To show one kind of record, choose it in the **All entities** list.
5. Click **Next** for older entries, and **Previous** to go back.

### What you see after
- The **All entities** list offers only the kinds of record on the page you are looking at. The kind you chose stays chosen when you click **Next** or **Previous**, so a page with none of that kind shows "No audit entries found." (NEW-staff-admin-setup-54)
- A role change shows the action `user_role_granted` or `user_role_revoked`, with the entity `user_roles`.
- The trail doesn't show who made a change, which person a role change was for, or the values before and after (NEW-staff-admin-setup-53).
- **Next** is greyed out when a page holds fewer than 15 entries. If the last page holds exactly 15, **Next** opens an empty page (NEW-staff-admin-setup-54).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No audit entries found." | Nothing is recorded on this page, or nothing on it matches the kind of record you chose. | Choose **All entities**, or click **Previous** to go back a page. |
| "This is a loading error, not an empty list." | The audit trail couldn't be loaded. It does not mean nothing was recorded. | Reload the page. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Entries are read for your organisation only, newest first, 15 at a time. — *Source:* `src/pages/Admin.tsx` · `"const AUDIT_PAGE_SIZE = 15;"` ; `src/pages/Admin.tsx` · `".order("created_at", { ascending: false })"`
- The database lets only a company admin or platform admin of the organisation read its audit entries. — *Source:* `supabase/migrations/20260308133026_1c66fa33-f169-40ef-9b59-de681b40077f.sql` · `"AND (has_role(auth.uid(), 'platform_admin') OR has_role(auth.uid(), 'company_admin'))"`
- The table has four columns: Action, Entity, Entity ID (its first 8 characters) and Time. — *Source:* `src/pages/Admin.tsx` · `"log.entity_id ? log.entity_id.slice(0, 8)"`
- The kind-of-record filter works on the 15 entries already loaded, not on the whole trail, and it is kept when you change page. — *Source:* `src/pages/Admin.tsx` · `"return auditLogs.filter((l: any) => l.entity_type === entityFilter);"` ; `src/pages/Admin.tsx` · `"const [entityFilter, setEntityFilter] = useState<string>("all");"`
- **Next** is greyed out when the page holds fewer than 15 entries. — *Source:* `src/pages/Admin.tsx` · `"disabled={(auditLogs?.length || 0) < AUDIT_PAGE_SIZE}"`
- Role changes write an audit entry as they happen. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"case _op when 'grant' then 'user_role_granted' else 'user_role_revoked' end"`

### Related
- [Make someone a manager or company admin, or remove a role](#make-someone-a-manager-or-company-admin-or-remove-a-role)
- [Open the Admin page](#open-the-admin-page)

### Help guide
```help-guide
id: own-audit-log
version: 1
keywords: [audit log, audit trail, history, who changed, activity, changes, log]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /admin?tab=audit
lead: The audit trail shows the action and when it happened, not who made the change.
checks:
  - file: src/lib/modules.ts
    text: 'id: "admin", name: "Admin"'
```
