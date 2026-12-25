---
title: PRTCAS access, views and staff
personas: [prtcas_operator]
roles: [platform_admin, company_admin]
modules: []
routes: [/signup, /prtcas-approvals, /apps, /admin?tab=users]
sources:
  - src/components/AppSidebar.tsx
  - src/components/AppLayout.tsx
  - src/pages/Signup.tsx
  - src/components/OnboardingWizard.tsx
  - supabase/functions/atomic-onboard/index.ts
  - supabase/functions/_shared/abn.ts
  - supabase/migrations/20261029100000_platform_operator_claim.sql
  - src/pages/Admin.tsx
  - src/lib/user-roles.ts
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/pages/Settings.tsx
  - supabase/migrations/20261029130000_two_person_identity.sql
  - src/App.tsx
  - src/hooks/use-prtcas-operator.ts
  - src/pages/admin/TenantBilling.tsx
covers: [op-get-access, op-switch-view, op-staff-roles]
gaps: [GAP-001, GAP-076, GAP-077, GAP-078, GAP-079, GAP-080, NEW-prtcas-operator-13]
status: current
last_verified: 444becf
---

# PRTCAS access, views and staff

How PRTCAS staff get operator access to ProtectorCare, how to move between the PRTCAS platform view and
the tenant-admin view of your own organisation, and how roles change for PRTCAS staff who already have a
login. A [PRTCAS](../_glossary.md#prtcas) operator is a platform admin, or a company admin of the PRTCAS
organisation (the platform tenant). A manager or employee of the PRTCAS organisation is not an operator
and never sees the PRTCAS-only pages.

Both kinds of operator open the PRTCAS-only pages, but many platform features are kept for platform
admins, and the support sign-up gives company admin, not platform admin. Who can do what:

| Feature | Platform admin | Company admin of the PRTCAS organisation | Where the app decides |
|---|---|---|---|
| The "Signed in as" switch, and the PRTCAS-only pages: PRTCAS Approvals, Sales enquiries, Support inbox, AI & automations, Access & roles, Audit log, Audit Reports, Regulatory Notices, ROI & telemetry and Tenant billing | Yes | Yes | `PrtcasOnly` in `src/App.tsx`; `usePrtcasOperator()` |
| Monitoring | Yes, while the Monitoring module is switched on | Yes, while the Monitoring module is switched on | `PrtcasOnly` and `moduleId="monitoring"` in `src/App.tsx` |
| Knowledge Hub (SEO) | Only when their own login is in the PRTCAS organisation | Yes | `tenant?.is_platform` in `src/App.tsx` |
| Tenant billing: Check Stripe (dry run) and Resync from Stripe | Yes | No | `src/pages/admin/TenantBilling.tsx` |
| NDIS Providers | Yes | No | `requiredRoles={["platform_admin"]}` in `src/App.tsx` |
| Tenant email domains | Yes | No | `roles={["platform_admin"]}` in `src/App.tsx` |
| Admin: the Tenants and Launch Checklist tabs | Yes | No | `isPlatformAdmin` in `src/pages/Admin.tsx` |
| Admin → Plan: the Set to buttons | Yes | No (they see the billing buttons instead) | `src/pages/Admin.tsx` |
| Admin → Registration: register sources and pending verifications | Yes | No | `src/components/admin/RegistrationWorkflowPanel.tsx`, `src/components/admin/TenantRegistrationPanel.tsx` |
| Admin → Auditors | Any organisation | Their own organisation only | `src/components/admin/AuditorAssignmentManager.tsx` |
| Users & Roles: give or take away platform_admin | Yes | No | `grant_user_role` / `revoke_user_role` |

> Not available: The support sign-up makes you a company admin only, so a PRTCAS operator who needs a
> platform-admin feature above must be given platform_admin on Admin → Users & Roles by a platform admin
> whose own login is in the PRTCAS organisation: that list shows only the signed-in organisation's people,
> for platform admins too. If there is no such platform admin, the role has to be added in the database by
> the platform's engineering team (GAP-080). The Tenant email domains link shows to company admins of the PRTCAS
> organisation, but the page is for platform admins only and sends anyone else to the dashboard
> (GAP-079). The Set to buttons on Admin → Plan change only the signed-in organisation's plan (GAP-077).
> NDIS Providers opens without the sidebar or header: use the browser's Back button to leave it
> (GAP-078). Admin → Tenants may list only your own organisation; use Tenant billing to see every tenant
> (GAP-076).

## Become the PRTCAS support operator

### What it's for
Join the existing PRTCAS organisation as its support operator, by signing up with the listed PRTCAS email
address and PRTCAS's ABN. You do it once, before you use the Support inbox and the other PRTCAS pages.

### Who can do this
- Only a new login whose email address is on the PRTCAS operator list, which holds support@prtcas.com.au. The server decides (`svc_platform_claim`), not the wizard.
- Every other PRTCAS staff member is refused. See *Not available* below.

### Before you start
- You can open the support@prtcas.com.au inbox. Sign-up sends a confirmation link there, and the server checks that the address has been confirmed.
- The login is brand new: it doesn't belong to any organisation, and it has no role or portal access yet.
- You have PRTCAS's ABN, 67 679 017 488. If you leave the ABN blank or type any other valid ABN, the wizard creates a new, separate organisation instead, and that login can't join PRTCAS afterwards.

### Where
| You are | How to get there |
|---|---|
| The new PRTCAS support login | The sign-up page `/signup`, then the setup wizard that opens the first time you sign in |

Page: `/signup`

### Steps
1. Open the sign-up page. `→ /signup`
2. Fill in **Full name**, **Company name**, **Work email** and **Password**. Use the listed PRTCAS address as the work email.
3. Tick the box to agree to the Terms of Service and Privacy Policy, and complete the verification check if one is shown.
4. Click **Create account**. The page changes to "Check your email".
5. In the support inbox, open the confirmation email and click its link. If the sign-in page opens instead of the wizard, sign in with the same email and password.
6. When the wizard shows "Welcome to ProtectorCare", click **Get Started**.
7. On **Your Company**, keep the **Company Name** from sign-up (it needs at least 2 characters).
8. Type 67 679 017 488 in **ABN (optional)**, then click **Continue**.
9. On **Your Name**, check **Your Full Name**, then click **Continue**.
10. On "Which service do you provide?", leave **NDIS** selected and click **Continue**.
11. On "Are you a registered NDIS provider?", choose **No — we're not registered**. The answer isn't used when you join PRTCAS.
12. Click **Create Workspace**.

### What you see after
- "You've joined {organisation} as its support operator. Reloading…" — the page reloads. You are now a company admin of the PRTCAS organisation, and **Signed in as** appears at the top of the sidebar.
- Every other PRTCAS operator gets a bell notification, "New PRTCAS support operator", saying "{email} joined Protector & Care Advocacy Services as an admin." It opens **Access & roles**.
- The join is written to the PRTCAS organisation's audit log as `platform_operator_claimed`.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "An account with this email already exists. Try signing in or resetting your password." | A login with the support address was made earlier. | Sign in with it. If it doesn't belong to an organisation yet, the setup wizard opens and you carry on from step 6. |
| "That ABN fails the ATO checksum — check for a mistyped or swapped digit." | A digit of the ABN is wrong or swapped. **Continue** stays greyed out. | Type 67 679 017 488 again. |
| "An ABN is 11 digits — this has {count}." | Digits are missing or extra. | Type all 11 digits. Spaces are fine. |
| "Confirm your email address first, using the link we sent you, then finish setting up." | The support address hasn't been confirmed yet. | Click the link in the confirmation email, then finish the wizard again. |
| "That ABN belongs to Protector & Care Advocacy Services. Only its support login can join it this way. Check the ABN, or leave it blank to set up your own organisation." | Your email address isn't at the PRTCAS domain. | Sign up again with the listed PRTCAS address. Leave the ABN blank only if you really want a new, separate organisation. |
| "Protector & Care Advocacy Services is on ProtectorCare. Ask support@prtcas.com.au to add you from Team instead of setting up a new organisation." | Your address is at the PRTCAS domain, but it isn't the listed one. | Nothing in the app can add you yet. See *Not available* below. |
| "Setup issue. Please try again or email hello@prtcas.com.au." | The setup request failed without giving a reason. | Try again. If it keeps failing, email the address shown. |

### Rules behind it
- The ABN alone never gives access, because anyone can look it up. The server also needs the login's email address to be confirmed. — *Source:* `supabase/migrations/20261029100000_platform_operator_claim.sql` · `"return jsonb_build_object('claim', 'refused', 'reason', 'email_not_confirmed');"`
- Only an address on the operator list, exactly, joins. Another address at the same domain is refused as `invite_required`, and an address at any other domain as `not_prtcas_email`. — *Source:* `supabase/migrations/20261029100000_platform_operator_claim.sql` · `"return jsonb_build_object('claim', 'refused', 'reason', 'invite_required');"` ; `supabase/migrations/20261029100000_platform_operator_claim.sql` · `"return jsonb_build_object('claim', 'refused', 'reason', 'not_prtcas_email');"`
- The operator list holds support@prtcas.com.au. It has no screen, and only the claim can read it. — *Source:* `supabase/migrations/20261029100000_platform_operator_claim.sql` · `"insert into public.platform_operator_emails (email) values ('support@prtcas.com.au')"` ; `supabase/migrations/20261029100000_platform_operator_claim.sql` · `"No policies and no client grants: only the claim below reads it."`
- The ABN must equal the one stored on the PRTCAS organisation, which the same update set to 67 679 017 488 where none was stored. — *Source:* `supabase/migrations/20261029100000_platform_operator_claim.sql` · `"update public.tenants set abn = '67679017488' where is_platform is true and abn is null;"`
- A login that already belongs to an organisation, holds any role or is a member of a business is never moved into PRTCAS. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"User already has a workspace"` ; `supabase/migrations/20261029100000_platform_operator_claim.sql` · `"return jsonb_build_object('claim', 'refused', 'reason', 'already_member');"`
- Joining makes you a company admin of the PRTCAS organisation, never a platform admin. — *Source:* `supabase/migrations/20261029100000_platform_operator_claim.sql` · `"insert into public.user_roles (user_id, role) values (_uid, 'company_admin');"`
- Any other valid ABN is not a claim: the wizard creates a new organisation and stores that ABN on it. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"abn: abnDigits || null"`
- A refused claim creates nothing, so the wizard opens again the next time you sign in. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"if (claim?.claim === "refused") {"` ; `src/components/ProtectedRoute.tsx` · `"if (user && !tenant) {"`
- When you join, the wizard's plan, care service and registration answers are not used. — *Source:* `src/components/OnboardingWizard.tsx` · `"if (data?.joined_platform) {"`

### Not available
> Only the listed address can join this way. Another PRTCAS staff member who signs up with the PRTCAS ABN is told to ask support@prtcas.com.au to add them from Team, but **Invite** on Team shows "Email invites aren't enabled yet" and sends nothing, and there is no in-app way to add a new office login to the PRTCAS organisation (GAP-001, NEW-prtcas-operator-13). Adding a new PRTCAS office login, or another address to the operator list, takes a change in the database by the platform's engineering team or owner.

### Related
- [Switch between the PRTCAS and tenant-admin views](#switch-between-the-prtcas-and-tenant-admin-views)
- [Change a PRTCAS staff member's roles](#change-a-prtcas-staff-members-roles)

## Switch between the PRTCAS and tenant-admin views

### What it's for
Choose whether the sidebar shows the PRTCAS platform links or only the tenant-admin links of your own organisation. It changes the sidebar, not what you're allowed to open.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS organisation. The sidebar shows the switch only to them.

### Before you start
- You are a PRTCAS operator. Managers of the PRTCAS organisation, and company admins of any other organisation, don't get **Signed in as**.
- The sidebar is expanded. While it is collapsed to icons, **Signed in as** is hidden.

### Where
| You are | How to get there |
|---|---|
| Platform admin, or company admin of the PRTCAS organisation | The top of the sidebar → **Signed in as** |

Page: `/prtcas-approvals` (PRTCAS view) · `/apps` (tenant-admin view)

### Steps
1. If the sidebar shows only icons, click **Toggle sidebar** at the left of the header, or press Ctrl+B (Cmd+B on a Mac).
2. To work on the platform, click **PRTCAS platform admin** under **Signed in as** at the top of the sidebar. `→ /prtcas-approvals`
3. To work as your own organisation's admin, click **Tenant admin** (followed by your organisation's name) under **Signed in as**. `→ /apps`

### What you see after
- In the PRTCAS view, the sidebar header reads **PRTCAS Platform Admin**, the line under your name at the bottom reads "PRTCAS · platform operations", and the PRTCAS-only links appear, such as **PRTCAS Approvals**, **Support inbox**, **Sales enquiries** and **Tenant billing**.
- In the tenant-admin view, the header reads **Tenant Admin**, the line under your name reads "{organisation} · tenant admin", and the PRTCAS-only links and **Monitoring** are hidden.
- The view changes only the sidebar. PRTCAS-only pages still open in either view from a notification, a bookmark or the help assistant.
- Some PRTCAS links also depend on your role: **NDIS Providers** shows to platform admins only. See the table at the top of this page.
- Your choice is saved in this browser only. Another browser or device starts in the PRTCAS view.

### If something goes wrong
No messages appear for this task. If **Signed in as** is missing, the sidebar is collapsed to icons (expand it with **Toggle sidebar**), or your login isn't a PRTCAS operator.

### Rules behind it
- Only PRTCAS operators get the switch: a platform admin, or a company admin of the PRTCAS organisation. — *Source:* `src/components/AppSidebar.tsx` · `"const isPrtcasOperator = isPlatformRole || isPlatformAdmin;"` ; `src/hooks/use-prtcas-operator.ts` · `"return hasRole("platform_admin") || (hasRole("company_admin") && !!tenant?.is_platform);"`
- Choosing a view opens that view's home page: PRTCAS Approvals, or Apps & modules. — *Source:* `src/components/AppSidebar.tsx` · `"navigate(href(view === "prtcas" ? "/prtcas-approvals" : "/apps"));"`
- Links marked PRTCAS-only, and the Monitoring module, are listed only in the PRTCAS view. — *Source:* `src/components/AppSidebar.tsx` · `".filter((l) => !l.prtcasOnly || prtcasView)"` ; `src/components/AppSidebar.tsx` · `"const PRTCAS_ONLY_MODULE_IDS = new Set(["monitoring"]);"`
- The view is saved in the browser. With nothing saved (a new browser, or storage blocked), you start in the PRTCAS view. — *Source:* `src/components/AppSidebar.tsx` · `"const VIEW_STORAGE_KEY = "pc:workspace-view";"` ; `src/components/AppSidebar.tsx` · `"return localStorage.getItem(VIEW_STORAGE_KEY) === "tenant" ? "tenant" : "prtcas";"`
- PRTCAS-only pages check your role, not the view, and send anyone who isn't an operator to the dashboard. — *Source:* `src/App.tsx` · `"if (!ok) return <Navigate to="/dashboard" replace />;"`
- The help assistant shows the PRTCAS guides to every operator, whichever view is chosen. — *Source:* `src/lib/help/search.ts` · `"if (g.prtcasOnly && !operator) return false;"`

### Related
- [Become the PRTCAS support operator](#become-the-prtcas-support-operator)
- [Change a PRTCAS staff member's roles](#change-a-prtcas-staff-members-roles)

### Help guide
```help-guide
id: op-switch-view
version: 1
keywords: [switch view, prtcas view, tenant admin view, signed in as, platform admin view, workspace view, prtcas links]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /prtcas-approvals
```

## Change a PRTCAS staff member's roles

### What it's for
Give a person who already has a login in the PRTCAS organisation a role, or take one away. Use it to make someone a PRTCAS operator (company admin), to give the platform-admin features, or to narrow someone's access.

### Who can do this
- Company admins of the PRTCAS organisation: company_admin, manager, employee and viewer, for people in the PRTCAS organisation. The server checks this on every change.
- Platform admins: platform_admin as well.
- The Admin page opens for platform admins and company admins only.

### Before you start
- The person already has a login in the PRTCAS organisation, so they are listed in **Users & Role Management**. There's no in-app way to add a new one: see *Not available* below.
- Only a company admin (or a platform admin) is a PRTCAS operator. A manager or employee of the PRTCAS organisation doesn't see the PRTCAS-only pages.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Admin isn't in the sidebar. Press Ctrl+K (Cmd+K on a Mac), then choose **Admin** under **Navigation** without typing. |

Page: `/admin?tab=users` · Tab: **Users & Roles** (`?tab=users`)

### Steps
1. Press Ctrl+K (Cmd+K on a Mac). Without typing anything, scroll the **Navigation** list and choose **Admin**. `→ /admin?tab=users`
2. On the **Users & Roles** tab, find the person's row in **Users & Role Management**.
3. To give a role, pick it from **Add role...** in the **Add Role** column.
4. To take a role away, click the × on that role's badge in **Current Roles**.
5. In the "Remove the {role} role?" box, click **Remove role**.

### What you see after
- "Role added" or "Role removed" — the list updates, and the change is written to the role history and the audit log.
- "They already have the {role} role." or "They no longer had the {role} role." — someone else made the same change first, so nothing more changed.
- Giving someone company_admin or manager in the PRTCAS organisation, or platform_admin anywhere, sends the other PRTCAS operators (not you, and not that person) a bell notification, "PRTCAS access granted", that names the person, the role and who gave it, and opens **Access & roles**.
- If you take away your own company_admin or platform_admin role, the box warns "You will lose access to this Admin page immediately."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This is the organisation's only company admin. Make someone else a company admin first." | You tried to take away the last company admin role in the organisation. | Give another person company_admin first, then try again. |
| "Only a platform admin can give or remove the platform admin role." | You're a company admin, and the role is platform_admin. | Ask a platform admin whose own login is in the PRTCAS organisation to make the change. |
| "Auditor login — can't hold other roles" | The person's login is an auditor login, so it can't be given a staff role. | They need a separate login for staff work. |
| "This is an auditor login. Auditor logins stay read-only and can't hold any other role — this person needs a separate login for staff work." | The server refused a role for an auditor login. | They need a separate login for staff work. |
| "You don't have permission to change this person's roles. A company admin can change roles only for people in their own organisation." | The person isn't in your organisation, or you aren't a company admin or platform admin. | Ask an admin of their organisation, or a platform admin. |
| "Role changes are unavailable until the latest server update is applied. Try again later." | The server doesn't have the role-change update yet. | Try again later. Tell whoever deploys the platform. |
| "The role was not added — the server did not confirm the change. Refresh and check before trying again." | The server answered without confirming the change. | Refresh the page and check the person's roles before you try again. |

### Rules behind it
- Roles change only through two audited server functions, and every change goes into the role history and the audit log. — *Source:* `src/lib/user-roles.ts` · `"Each change is written to the role history and the audit log by the database, on every path."`
- A company admin can change roles only for people in their own organisation, and never platform_admin. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"You can change roles only for people in your organisation."` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"Only a platform admin can give or remove platform_admin."`
- The Add role... list offers platform_admin only to platform admins. — *Source:* `src/pages/Admin.tsx` · `"const assignableRoles = isPlatformAdmin ? ALL_ROLES : TENANT_ASSIGNABLE_ROLES;"`
- Manager, company_admin and platform_admin can go only to a login that belongs to an organisation. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"raise exception 'role_requires_tenant'"`
- The auditor role is never given here: auditor logins are made under Admin → Auditors. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"raise exception 'auditor_role_via_create_auditor_only'"`
- The last company admin of an organisation can't be taken away, on this page or any other way. — *Source:* `supabase/migrations/20260929000100_audit_money_write_security.sql` · `"create trigger trg_keep_last_company_admin"`
- A login is a PRTCAS operator when it is a platform admin, or a company admin of the PRTCAS organisation. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"create or replace function public.is_prtcas_operator(_uid uuid)"` ; `src/hooks/use-prtcas-operator.ts` · `"return hasRole("platform_admin") || (hasRole("company_admin") && !!tenant?.is_platform);"`
- The other PRTCAS operators are told whenever someone is given PRTCAS access. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"select v_plat, o.uid, 'PRTCAS access granted',"`
- The list shows only the people in your own organisation, for platform admins too. — *Source:* `src/pages/Admin.tsx` · `"supabase.from("profiles").select("*").eq("tenant_id", tenant.id);"`

### Not available
> There is no in-app way to add a new PRTCAS staff login. **Invite** on Settings → Team shows "Email invites aren't enabled yet" and sends nothing, and signing up always creates a new organisation, or, with the PRTCAS ABN, is refused unless the address is on the operator list (GAP-001). Adding a new PRTCAS office login, or another address to the operator list, takes a change in the database by the platform's engineering team or owner.

### Related
- Guide `invite-team-member`
- [Become the PRTCAS support operator](#become-the-prtcas-support-operator)
- [Switch between the PRTCAS and tenant-admin views](#switch-between-the-prtcas-and-tenant-admin-views)
