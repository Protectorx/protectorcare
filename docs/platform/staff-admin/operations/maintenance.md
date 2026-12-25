---
title: Maintenance requests and equipment
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: []
routes: [/maintenance]
sources:
  - src/pages/Maintenance.tsx
  - src/App.tsx
  - src/components/ProtectedRoute.tsx
  - src/lib/automations/maintenance-inventory.ts
  - src/lib/automations/iot-maintenance.ts
  - src/lib/automations/fleet-maintenance.ts
  - src/pages/Fleet.tsx
  - src/lib/workflow-trigger.ts
  - src/lib/query-errors.ts
  - src/lib/migrate-mutation.ts
  - supabase/migrations/20260309131104_aeb28f31-7b89-4595-9e8b-ad704bb532e5.sql
  - supabase/migrations/20261029150000_cross_tenant_write_ties.sql
covers: []
gaps: [GAP-016, NEW-staff-admin-operations-91]
status: current
last_verified: 444becf
---

# Maintenance requests and equipment

The Maintenance page keeps two simple lists for your organisation: maintenance requests (repairs and
planned servicing that someone needs to do) and an equipment register. You can add to both lists and
mark a request complete. You can't edit, assign, schedule or delete anything on this page, and a request
you log here isn't linked to an item on the equipment list.

> Not available: Nothing in ProtectorCare links to this page. It isn't in the company admin or manager
> sidebar, and the search palette (Ctrl/Cmd+K) doesn't list it, so you open it by typing its address.
> The code has an IoT sensor alert whose **View** button opens this page, but nothing in ProtectorCare
> raises that alert, so you won't see it. (GAP-016)

## Log a maintenance request

### What it's for
Record a repair or a planned service as a request, so the Requests list shows what still needs doing.
Each request has a title, an optional description, a priority and a type.

### Who can do this
- Company admins, managers and platform admins. The page's route admits only these three roles; an
  employee or viewer who opens the address is sent back to their own home page. No module needs to be
  switched on.

### Before you start
- The page has no link anywhere in the app, so you open it by typing its address (see Where).
- Decide the priority (**Low**, **Medium**, **High** or **Urgent**) and whether the work is
  **Corrective** (fixing something) or **Preventive** (planned servicing).

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or platform admin | There is no sidebar or search-palette link. Type `/maintenance` after your ProtectorCare web address in the browser's address bar. |

Page: `/maintenance` · Tab: **Requests** (the page always opens on this tab)

### Steps
1. Type `/maintenance` after your ProtectorCare web address and press Enter. The page opens on the **Requests** tab. `→ /maintenance`
2. Click **New Request**.
3. Type a short title in **Title**.
4. If you want, describe the problem in **Description**.
5. In the first list, choose the priority. It starts on **Medium**.
6. In the second list, choose **Corrective** or **Preventive**. It starts on **Corrective**.
7. Click **Create**.

### What you see after
- "Request created" — the **Maintenance Request** form closes and the request appears at the top of the list (newest first), with the status `new`.
- A request with the priority `urgent` has a red priority badge.
- The request isn't linked to anything on the **Equipment** tab, because the form has no box for choosing an item.
- The description is saved, but the list doesn't show it.
- The form isn't cleared. The next time you click **New Request**, it still holds the title, description and choices from your last request, so change them before you click **Create**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load some data on this page" | The request list or the equipment list couldn't be loaded. The second line of the message gives the reason, for example that the server could not be reached. | Check your connection and reload the page before you act on what the lists show. |
| "Your session has expired — sign in again." | This line appears under "Couldn't load some data on this page" when your sign-in has timed out, so the lists couldn't be loaded. | Sign in again, then type `/maintenance` again. |

**Create** stays greyed out until **Title** has text in it.

> Not available: If you click **Create** and the form stays open with no "Request created" message, the
> request wasn't saved, and no error message is shown. Close the form, reload the page and check the list
> before you try again, so you don't log the same request twice. (NEW-staff-admin-operations-91)

### Rules behind it
- You see, and can add, requests for your own organisation only. — *Source:* `supabase/migrations/20260309131104_aeb28f31-7b89-4595-9e8b-ad704bb532e5.sql` · `"CREATE POLICY "Tenant isolation" ON public.maintenance_requests FOR ALL TO authenticated"`
- A new request starts with the status `new`. — *Source:* `supabase/migrations/20260309131104_aeb28f31-7b89-4595-9e8b-ad704bb532e5.sql` · `"status text NOT NULL DEFAULT 'new'"`
- The request records you as the person who created it, and the database refuses a new request that names anyone else as its creator. — *Source:* `supabase/migrations/20261029150000_cross_tenant_write_ties.sql` · `"create policy same_tenant_refs_insert on public.maintenance_requests as restrictive for insert to authenticated"` ; `supabase/migrations/20261029150000_cross_tenant_write_ties.sql` · `"and created_by = auth.uid()"`
- **Create** is greyed out only while **Title** is empty. It doesn't lock while the request saves, so click it once. — *Source:* `src/pages/Maintenance.tsx` · `"disabled={!reqForm.title}"`
- A request logged on this page is never linked to an equipment item: the form has no equipment box, so that link is always left empty. — *Source:* `src/pages/Maintenance.tsx` · `"equipment_id: reqForm.equipment_id || null"`
- After a save the form only closes; what you typed stays in it for the next request. — *Source:* `src/pages/Maintenance.tsx` · `"setReqOpen(false); toast.success("Request created");"`
- Requests can also appear here without anyone using this form: when someone records a vehicle cost of type maintenance on the Fleet page (Fleet module), a request titled "Vehicle maintenance: {vehicle}" is created with the priority `medium` and the type `corrective`. — *Source:* `src/pages/Fleet.tsx` · `"if (d.cost_type === "maintenance") {"` ; `src/lib/automations/fleet-maintenance.ts` · `"Vehicle maintenance"` ; `src/lib/automations/fleet-maintenance.ts` · `"request_type: "corrective","`
- An external auditor with a live assignment gets past the page's role check, but nothing they try to save here is saved, because every save is blocked while their access is read-only. This page shows them no message when that happens. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (isReadOnly) {"` ; `src/lib/migrate-mutation.ts` · `"throw new Error(READ_ONLY_MESSAGE);"`

### Related
- [Mark a maintenance request complete](#mark-a-maintenance-request-complete)
- [Add equipment to the register](#add-equipment-to-the-register)

## Mark a maintenance request complete

### What it's for
Close a request once the work is done, so the Requests list shows it as finished.

### Who can do this
- Company admins, managers and platform admins. The page's route admits only these three roles. Any of
  them can complete any request in the organisation, including one someone else logged.

### Before you start
- The request's status isn't `done` yet. **Complete** appears only on requests that aren't finished.

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or platform admin | There is no sidebar or search-palette link. Type `/maintenance` after your ProtectorCare web address in the browser's address bar. |

Page: `/maintenance` · Tab: **Requests**

### Steps
1. Type `/maintenance` after your ProtectorCare web address and press Enter. `→ /maintenance`
2. On the **Requests** tab, find the request in the list.
3. Click **Complete** in its **Actions** column.

### What you see after
- “Maintenance "{title}" completed” — the request's status changes to `done` and its **Complete** button disappears.
- There is no button to reopen a completed request on this page.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load some data on this page" | The request list couldn't be loaded. The second line of the message gives the reason. | Check your connection and reload the page before you act on what the list shows. |

> Not available: If you click **Complete** and no message appears, the change wasn't saved, and no error
> message is shown. Reload the page and try again. (NEW-staff-admin-operations-91)

### Rules behind it
- Completing a request changes only its status, to `done`. Nothing else is updated: not the equipment list, stock or purchase orders. — *Source:* `src/pages/Maintenance.tsx` · `"status: "done" as any"` ; `src/lib/workflow-trigger.ts` · `"intentionally a no-op"`
- **Complete** shows only on requests whose status isn't `done`. — *Source:* `src/pages/Maintenance.tsx` · `"r.status !== "done" &&"`
- The confirmation message is shown only after the change has been saved. — *Source:* `src/pages/Maintenance.tsx` · `"onSuccess: (req: any) => {"` ; `src/lib/automations/maintenance-inventory.ts` · `"toast.success("`

### Related
- [Log a maintenance request](#log-a-maintenance-request)
- [Add equipment to the register](#add-equipment-to-the-register)

## Add equipment to the register

### What it's for
Record a piece of equipment your organisation looks after, with its category, serial number and location.
The Equipment tab is the register.

### Who can do this
- Company admins, managers and platform admins. The page's route admits only these three roles; an
  employee or viewer who opens the address is sent back to their own home page.

### Before you start
- Have the equipment's name ready. **Name** is the only box you must fill in.

### Where
| You are | How to get there |
|---|---|
| Company admin, manager or platform admin | There is no sidebar or search-palette link. Type `/maintenance` after your ProtectorCare web address in the browser's address bar. |

Page: `/maintenance` · Tab: **Equipment**

### Steps
1. Type `/maintenance` after your ProtectorCare web address and press Enter. `→ /maintenance`
2. Click the **Equipment** tab.
3. Click **Add Equipment**.
4. Type the equipment's name in **Name**.
5. If you want, fill in **Category**, **Serial number** and **Location**.
6. Click **Add**.

### What you see after
- "Equipment added" — the **Add Equipment** form closes and the item appears in the list, which is sorted by name. Its status is `operational`.
- An empty **Category** or **Location** shows as a dash.
- The serial number is saved, but the list doesn't show it.
- The form isn't cleared. The next time you click **Add Equipment**, it still holds what you typed for the last item, so change it before you click **Add**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load some data on this page" | The equipment list couldn't be loaded. The second line of the message gives the reason. | Check your connection and reload the page before you act on what the list shows. |

**Add** stays greyed out until **Name** has text in it.

> Not available: If you click **Add** and the form stays open with no "Equipment added" message, the item
> wasn't saved, and no error message is shown. Close the form, reload the page and check the list before
> you try again. (NEW-staff-admin-operations-91)

### Rules behind it
- You see, and can add, equipment for your own organisation only. — *Source:* `supabase/migrations/20260309131104_aeb28f31-7b89-4595-9e8b-ad704bb532e5.sql` · `"CREATE POLICY "Tenant isolation" ON public.equipment FOR ALL TO authenticated"`
- A new item's status is always `operational`. The page has no way to change the status, or to edit or remove an item. — *Source:* `supabase/migrations/20260309131104_aeb28f31-7b89-4595-9e8b-ad704bb532e5.sql` · `"status text NOT NULL DEFAULT 'operational'"`
- **Add** is greyed out only while **Name** is empty. It doesn't lock while the item saves, so click it once. — *Source:* `src/pages/Maintenance.tsx` · `"disabled={!eqForm.name}"`
- The list is sorted by name. — *Source:* `src/pages/Maintenance.tsx` · `"from("equipment").select("*").order("name")"`
- After a save the form only closes; what you typed stays in it for the next item. — *Source:* `src/pages/Maintenance.tsx` · `"setEqOpen(false); toast.success("Equipment added");"`

### Related
- [Log a maintenance request](#log-a-maintenance-request)
- [Mark a maintenance request complete](#mark-a-maintenance-request-complete)
