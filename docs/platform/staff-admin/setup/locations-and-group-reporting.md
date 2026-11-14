---
title: Locations and group reporting
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: [locations, franchise]
routes: [/locations, /group-reporting, /settings?tab=company]
sources:
  - src/pages/Locations.tsx
  - src/pages/GroupReporting.tsx
  - src/lib/form-feedback.ts
  - src/components/ProtectedRoute.tsx
  - src/lib/modules.ts
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/components/provider/ProviderSidebarBody.tsx
  - src/App.tsx
  - src/pages/Settings.tsx
  - src/components/AccountMenu.tsx
  - src/lib/groupReporting.ts
  - src/lib/holidays.ts
  - src/lib/payroll-engine.ts
  - supabase/migrations/20260815100000_locations_multisite.sql
  - supabase/migrations/20260815130000_franchise_groups.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [add-site]
gaps: [NEW-staff-admin-setup-111, NEW-staff-admin-setup-112, NEW-staff-admin-setup-113, NEW-staff-admin-setup-114, NEW-staff-admin-setup-115, NEW-staff-admin-setup-116]
status: current
last_verified: 444becf
---

# Locations and group reporting

Two pages for organisations that are bigger than one office. **Locations & Multi-site** keeps a list
of the sites your organisation operates from (branches, offices or service hubs) and lets you close or
reopen one. **Franchise & group reporting** lets separate organisations that agree to it pool a few
headline figures into a group report. No records ever cross between organisations. A site is part of
your own organisation, not a separate one.

> Not available: No screen assigns a client, a staff member or a shift to a site yet, so every
> site's counts stay at 0. Use sites as a list of where you operate, not as a per-site report.
> (NEW-staff-admin-setup-111)

## Add or close an operating site

### What it's for
Record the sites your organisation operates from, and close or reopen a site. Each site has a name and,
if you like, a short code, a suburb, a state and a postcode.

### Who can do this
- Company admins, platform admins and managers. The page admits only these three roles, and only
  while the Locations & Multi-site module is switched on. The database also lets only these roles add
  or change a site.

### Before you start
- **Locations & Multi-site** must be switched on for your organisation. If it isn't, there is no link
  in the sidebar and the page says it is not switched on.
- If you use codes, choose a different **Code** for each site: two sites in your organisation can't
  share one.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Operations** → **Locations & Multi-site** |
| Manager | Sidebar → **Operations** → **Locations & Multi-site** |

Page: `/locations`

### Steps
1. In the sidebar, under **Operations**, click **Locations & Multi-site**. `→ /locations`
2. In **Add a site**, type the site's name in **Name**.
3. If you want, fill in **Code**, **Suburb**, **State** and **Postcode**.
4. Click **Add site**.
5. To close a site, click **Close** in its row in the **Sites** table.
6. To reopen a closed site, click **Reopen** in its row.

### What you see after
- The new site appears in the **Sites** table, in name order, and a short *Site added* message
  appears. A new site is open, so its button reads **Close**. The form is cleared.
- After **Close** or **Reopen**, a short *Site updated* message appears and the button changes to the
  other label. Nothing is deleted: a closed site stays in the table.
- When some clients, staff or shifts have no site, a box under the table starting "Not attributed to
  any site:" counts them.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{field} is required" | The **Name** box is empty. | Type the site's name. |
| "{field} must be at least {n} characters" | The name is shorter than 2 characters. | Type a longer name. |
| "{field} must be {n} characters or fewer" | The code is longer than 16 characters. | Shorten the code. |
| "Postcode must be 4 digits" | The postcode isn't 4 digits. | Type a 4-digit postcode, or leave it empty. |
| "Please fix the {n} highlighted fields" | More than one box has a problem. Each one shows its own message underneath. | Fix each highlighted box, then click **Add site** again. |
| "A {entity} with this {field} already exists." | Another site in your organisation already uses that code. | Choose a different code, or leave **Code** empty. |
| "You don't have permission to {verb} this {entity}. Ask an administrator for access." | Your login no longer has the manager, company admin or platform admin role. | Reload the page. If you still can't add sites, ask a company admin. |
| "Couldn't load sites." | The list of sites couldn't be read. It doesn't mean you have no sites. | Reload the page. |
| "{module} is not switched on" | Locations & Multi-site isn't switched on for your organisation. | Ask a company admin to switch it on, if your plan includes it. |

### Rules behind it
- Only managers, company admins and platform admins can add, close or reopen a site. — *Source:* `supabase/migrations/20260815100000_locations_multisite.sql` · `"create policy locations_manage on public.locations"` ; `supabase/migrations/20260815100000_locations_multisite.sql` · `"public.has_role(auth.uid(), 'manager'::public.app_role)"`
- Your browser checks the form before anything is saved: the name needs at least 2 characters, a code can have up to 16 characters, and a postcode must be 4 digits. — *Source:* `src/pages/Locations.tsx` · `"name: { required: true, minLength: 2 }"` ; `src/pages/Locations.tsx` · `"code: { maxLength: 16 }"`
- A code is optional, but it must be unique within your organisation. Sites without a code don't clash. — *Source:* `supabase/migrations/20260815100000_locations_multisite.sql` · `"constraint locations_code_unique_per_tenant unique (tenant_id, code)"` ; `src/pages/Locations.tsx` · `"code: draft.code.trim() || null,"`
- **Close** and **Reopen** only switch a site between open and closed. You can't rename or delete a site on this page. — *Source:* `src/pages/Locations.tsx` · `".update({ is_active: v.next, updated_at: new Date().toISOString() })"`
- Closed sites stay in the table with their counts, and sites are listed in name order. — *Source:* `supabase/migrations/20260815100000_locations_multisite.sql` · `"'is_active', l.is_active,"` ; `supabase/migrations/20260815100000_locations_multisite.sql` · `"coalesce(jsonb_agg(x order by x->>'name'), '[]'::jsonb)"`
- **Clients** counts clients that aren't deleted, **Staff** counts active staff records, and **Shifts** counts shifts on any date, cancelled ones included. — *Source:* `supabase/migrations/20260815100000_locations_multisite.sql` · `"and e.deleted_at is null and e.is_active"` ; `supabase/migrations/20260815100000_locations_multisite.sql` · `"where s.tenant_id = v_tenant and s.location_id is null"`
- Public holidays follow your organisation's timezone, not a site's state. — *Source:* `src/lib/holidays.ts` · `"Best-effort map a tenant timezone to its state jurisdiction."` ; `src/lib/payroll-engine.ts` · `"jurisdictionFromTimezone((tenantRow as { timezone?: string } | null)?.timezone)"`

### Not available
> No screen in ProtectorCare assigns a client, a staff member or a shift to a site yet. Every site's **Clients**, **Staff** and **Shifts** stay at 0, and all your records are counted as "Not attributed to any site". The page's hint "No sites yet. Add one to start attributing clients, staff and shifts." promises more than is built. (NEW-staff-admin-setup-111)

> The note under the form says "State sets the public-holiday jurisdiction for this site.", but nothing reads a site's state yet. Public holidays still follow your organisation's timezone. (NEW-staff-admin-setup-112)

### Related
- [Switch on a module when a page says it is not switched on](modules-and-care-segments.md#switch-on-a-module-when-a-page-says-it-is-not-switched-on)
- [Create a reporting group and invite organisations](#create-a-reporting-group-and-invite-organisations)

### Help guide
```help-guide
id: add-site
version: 1
keywords: [site, sites, location, locations, branch, multi-site, office, add site, close site, reopen site, site code]
roles: [platform_admin, company_admin, manager]
modules: [locations]
surface: desktop
route: /locations
lead: No screen assigns clients, staff or shifts to a site yet, so a site's counts stay at 0.
checks:
  - file: src/pages/Locations.tsx
    text: reportSaveSuccess("Site", "added")
  - file: src/pages/Locations.tsx
    text: reportSaveSuccess("Site", "updated")
```

## Create a reporting group and invite organisations

### What it's for
Set up a franchise or provider group so you can see headline figures from other organisations that
agree to join. Nothing is shared until each organisation accepts.

### Who can do this
- Company admins. The page admits company admins and platform admins, and only while the Franchise &
  Group module is switched on. Inviting also needs the company admin role in the organisation that owns
  the group, so a platform admin without that role can create a group but can't invite anyone.
- Managers can't open this page: it sends them back to their home page. The Provider Operations
  sidebar that managers see has no link to it. A manager who gets the main sidebar instead (for example
  an entity member) can still see a Franchise & Group tile, which sends them back the same way (NEW-staff-admin-setup-116).

### Before you start
- **Franchise & Group** must be switched on for your organisation.
- Your organisation must not own or belong to a group already. The **Create a group** card appears
  only then.
- Ask each organisation's company admin for their workspace identifier. It is the **Slug** on their
  Settings **Company** tab.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Operations** → **Franchise & Group** |
| Manager | You can't open this page. |

Page: `/group-reporting`

### Steps
1. In the sidebar, under **Operations**, click **Franchise & Group**. `→ /group-reporting`
2. In **Create a group**, type a name in **Group name**.
3. Click **Create**.
4. In **Invite an organisation (their workspace identifier)**, type the other organisation's slug.
5. Click **Invite**.
6. Repeat the last two steps for each organisation you want in the group.

### What you see after
- "Group created": the group card appears, marked **owner**, with your organisation as the only
  contributing member and "(you)" after its name.
- "Invitation sent — they must accept before any figures are shared": the organisation is invited.
  Its row appears only after its company admin accepts.
- Once more than one organisation contributes, a **Group total** row adds up their figures.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "no organisation matches that identifier" | No workspace has that slug. On purpose, the message doesn't say whether a slug exists. | Check the slug with the other organisation's company admin and type it exactly. |
| "forbidden: only the group owner may invite" | Your login isn't a company admin of the organisation that owns the group. | Ask a company admin of your organisation to send the invitation. |
| "forbidden: company_admin required" | Only company admins and platform admins can create a group. | Ask a company admin. |
| "Couldn't load your group reporting: {error}" | The group details couldn't be read. It doesn't mean you have no group. | Click **Try again** before you create a group. |
| "{module} is not switched on" | Franchise & Group isn't switched on for your organisation. | Switch it on in your modules, if your plan includes it. |

### Rules behind it
- Creating a group makes your organisation its owner and its first contributing member. — *Source:* `supabase/migrations/20260815130000_franchise_groups.sql` · `"The owner joins its own group without an invite: it is consenting by creating it."`
- Only a company admin of the owner organisation can invite. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"if v_owner is distinct from v_tenant or not public.has_role(v_uid,'company_admin'::public.app_role) then"`
- The identifier must match the other organisation's slug exactly; spaces at either end are ignored. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"where slug = btrim(_tenant_slug)"`
- An invitation shares nothing. Only organisations that have accepted are counted in the report. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"where m.group_id=_group_id and m.status='active'"`
- Inviting an organisation that declined or left sends it a new invitation. An organisation already contributing stays as it is. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"set status = case when public.tenant_group_members.status = 'active' then 'active' else 'invited' end"`
- An organisation can contribute to only one group at a time. — *Source:* `supabase/migrations/20260815130000_franchise_groups.sql` · `"exclude using gist (tenant_id with =) where (status = 'active')"`
- The owner can't leave its own group, and the page has no way to remove a member, rename the group or delete it. — *Source:* `src/pages/GroupReporting.tsx` · `"{canManage && !roll.viewer_is_owner && ("`

### Not available
> Nothing tells the other organisation it has been invited. No email or notification goes out, although the message says "Invitation sent". Tell their company admin yourself and ask them to open **Franchise & Group**. (NEW-staff-admin-setup-114)

> Your page doesn't list the organisations you've invited, so you can't see who hasn't answered yet or who declined. Only organisations that have accepted appear in the report. (NEW-staff-admin-setup-115)

### Related
- [Accept, decline or leave a group](#accept-decline-or-leave-a-group)
- [Read your group report](#read-your-group-report)

## Accept, decline or leave a group

### What it's for
Answer another organisation's invitation to share your headline figures with its group, or stop
sharing them.

### Who can do this
- Company admins and platform admins. The page admits only these roles, and only while the Franchise
  & Group module is switched on. The database lets only them answer an invitation or leave a group.

### Before you start
- The group's owner must have invited your organisation using your **Slug**. To find it, open the
  top-right avatar (**Account menu**) → **Profile & settings** → **Company** tab.
- **Franchise & Group** must be switched on for your organisation, or you can't open the page to
  answer.
- To join, your organisation must not contribute to another group, including one it owns.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Operations** → **Franchise & Group** |
| Finding your slug | Top-right avatar (**Account menu**) → **Profile & settings** → **Company** tab → **Slug** |

Page: `/group-reporting` · Slug: `/settings?tab=company`

### Steps
1. In the sidebar, under **Operations**, click **Franchise & Group**. `→ /group-reporting`
2. Find the group's name in the **Invitation pending** card.
3. Click **Accept** to join the group, or **Decline** to refuse.
4. To stop sharing later, click **Leave group** on the group card.

### What you see after
- "Joined — your headline figures are now shared with the group owner": the group card shows only your
  own line, with "You are a member. You see your own contribution; other members' figures are not shown to you."
- "Invitation declined": the invitation disappears. The owner can invite you again.
- "Left the group — you stop contributing immediately": your figures drop out of the group's report
  straight away, and the **Create a group** card appears.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "no pending invitation for your organisation" | The invitation has already been answered, perhaps by another admin. | Reload the page to see where things stand. |
| `tenant_group_members_one_active_group` | Your organisation already contributes to another group, possibly one it owns. | Leave the other group first. An organisation can't leave a group it owns. |
| "forbidden: company_admin required" | Only company admins and platform admins can answer an invitation or leave a group. | Ask a company admin. |
| "Couldn't load your group reporting: {error}" | The group details couldn't be read. | Click **Try again**. |

### Rules behind it
- Only your own organisation can answer its invitation. — *Source:* `supabase/migrations/20260815130000_franchise_groups.sql` · `"Only the INVITED tenant may answer for itself. This is the consent gate."`
- Leaving takes effect at once and needs no one's approval. — *Source:* `supabase/migrations/20260815130000_franchise_groups.sql` · `"Withdrawal is unilateral and immediate"`
- A member organisation sees only its own line. The owner sees every contributing organisation. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"and (v_is_owner or t.id = v_tenant)"`
- The contributing badge counts the lines you can see, so a member's badge counts only itself. — *Source:* `src/pages/GroupReporting.tsx` · `"{roll.members.length} contributing"`
- An organisation can contribute to only one group at a time. — *Source:* `supabase/migrations/20260815130000_franchise_groups.sql` · `"exclude using gist (tenant_id with =) where (status = 'active')"`
- The page reports on the group your organisation owns or has joined. A group you were only invited to has no report until you accept. — *Source:* `src/lib/groupReporting.ts` · `"if (owned) return owned;"` ; `src/lib/groupReporting.ts` · `"m.tenant_id === tenantId && m.status ==="`

### Related
- [Create a reporting group and invite organisations](#create-a-reporting-group-and-invite-organisations)
- [Read your group report](#read-your-group-report)

## Read your group report

### What it's for
See the headline figures of each organisation in your group side by side, and the group total. Only
counts and totals are shared, never a participant, worker, shift or note.

### Who can do this
- Company admins and platform admins of an organisation that owns the group or has joined it. The
  owner sees every contributing organisation; a member sees only its own line.

### Before you start
- Your organisation must own the group, or have accepted an invitation to it.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Operations** → **Franchise & Group** |

Page: `/group-reporting`

### Steps
1. In the sidebar, under **Operations**, click **Franchise & Group**. `→ /group-reporting`
2. In the group card, read each organisation's **Clients**, **Staff**, **Shifts**, **Hours** and **Invoiced**.
3. If you own the group, read the **Group total** row at the bottom of the table.

### What you see after
- If you own the group, the badge "{n} contributing" counts the organisations that have accepted,
  including yours, and the card is marked **owner**. A member sees only its own line, so its badge
  counts only itself.
- The box **What a group can and cannot see** lists the five figures that are shared.
- At the bottom of the page, a note says: "With only two contributing organisations, each can infer the other's figures from the group total."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load your group reporting: {error}" | The group details couldn't be read. | Click **Try again**. |

### Rules behind it
- **Clients** counts every client that isn't deleted, including inactive ones. **Staff** counts active staff records. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"where c.tenant_id=t.id and c.deleted_at is null"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"where e.tenant_id=t.id and e.deleted_at is null and e.is_active"`
- **Shifts** and **Hours** don't look at a shift's status, so cancelled shifts are counted too. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"where s.tenant_id=t.id and s.start_time is not null and s.end_time is not null"`
- **Invoiced** adds up the totals of all the organisation's invoices, whatever their status, deleted ones included. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"'invoiced',(select coalesce(round(sum(i.total)::numeric, 2), 0) from public.invoices i"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"where i.tenant_id=t.id"`
- The page asks for every figure over all time; there is no date range to choose. — *Source:* `src/pages/GroupReporting.tsx` · `"_group_id: activeGroup.id, _from: null, _to: null"`
- **Hours** adds up each shift's start-to-finish time, and a shift that finishes after midnight counts the hours past midnight too. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"then extract(epoch from (s.end_time - s.start_time)) / 3600.0 + 24"`
- **Invoiced** is shown in Australian dollars, rounded to whole dollars. — *Source:* `src/pages/GroupReporting.tsx` · `"maximumFractionDigits: 0"`
- The report is worked out on the server and returns only counts and totals, never another organisation's records. — *Source:* `supabase/migrations/20260815130000_franchise_groups.sql` · `"AGGREGATES ONLY. Returns per-member counts and sums for a group"`

### Not available
> There is no date range: every figure covers all time, although the box calls them "Shifts in period (count)", "Rostered hours in period" and "Invoiced total in period". **Invoiced** also includes draft, cancelled, rejected and deleted invoices, **Shifts** and **Hours** include cancelled shifts, and **Clients** includes inactive clients, though the box says "Active clients (count)". Treat the figures as rough all-time totals. (NEW-staff-admin-setup-113)

### Related
- [Create a reporting group and invite organisations](#create-a-reporting-group-and-invite-organisations)
- [Accept, decline or leave a group](#accept-decline-or-leave-a-group)
