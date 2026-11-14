---
title: Coordination and leaving PRTCAS
personas: [provider]
roles: []
modules: []
routes:
  - /provider-portal/coordination
  - /provider-portal
  - /provider-portal/clients
  - /admin?tab=registration
  - /provider-portal/api
  - /provider-portal/accounting
sources:
  - src/pages/subcontractor/SubCoordination.tsx
  - src/components/subcontractor/SpaceCoordinatorPlans.tsx
  - src/components/subcontractor/SubcontractorRulePanels.tsx
  - src/pages/subcontractor/SubApi.tsx
  - src/lib/subcontractor-eligibility.ts
  - src/lib/space-coordination.ts
  - src/pages/subcontractor/SubcontractorShell.tsx
  - src/pages/subcontractor/SubClients.tsx
  - src/hooks/use-subcontractor-workspace.ts
  - src/pages/ProviderPortal.tsx
  - src/pages/Admin.tsx
  - src/components/admin/TenantRegistrationPanel.tsx
  - src/components/CommandPalette.tsx
  - src/components/AppSidebar.tsx
  - src/lib/modules.ts
  - src/pages/AiConnection.tsx
  - supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql
  - supabase/migrations/20261002020700_subcontractor_prtcas_space.sql
  - supabase/migrations/20261002020800_subcontractor_space_workspace.sql
  - supabase/migrations/20261002021000_subcontractor_space_shifts.sql
  - supabase/migrations/20261002021300_subcontractor_space_coordination.sql
  - supabase/migrations/20261002021400_space_coordinator_plan_writes.sql
  - supabase/migrations/20260929100000_coordinator_workspace.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - src/test/form-feedback.test.ts
  - docs/business-rules.md
covers: [PR-11, PR-12]
gaps: [GAP-071, NEW-provider-11, NEW-provider-12, NEW-provider-75]
status: current
last_verified: 444becf
---

# Coordination and leaving PRTCAS

Under [BR-1](../_glossary.md#br-1), a care-provider subcontractor works under [PRTCAS](../_glossary.md#prtcas)
because it is not NDIS- or aged-care-registered. This page covers two things that change as your business
grows. First, once 5 clients you onboarded are active under PRTCAS, you can offer those clients in-house
coordination: one of your own workers becomes the client's coordinator and can amend their care plan. This
is not support coordination by an outside support-coordination firm, which is separate. Second, once your
business becomes registered, you can leave PRTCAS for an organisation of its own after a 30-day notice.
Your clients stay with PRTCAS when you leave. Most of this page is for a business that works in a
[subcontractor space](../_glossary.md#subcontractor-space). Where a legacy workspace (a business with its own
organisation from before spaces existed) works differently, the task says so. The page also describes the
API / MCP connections page, which only a legacy workspace can use.

## Check your progress towards the coordination unlock

### What it's for
See how many of the clients you onboarded are active under PRTCAS, and whether in-house coordination is unlocked.

### Who can do this
- Owners and admins of a business that works in a PRTCAS space.
- Owners and admins of a legacy workspace. The line appears only for a login that is a member of the business itself, other than a field worker.
- The server returns the count only to a member of the business, to PRTCAS staff, or to a login of the business's own legacy workspace.

### Before you start
Nothing is needed. The count stays at 0 until PRTCAS activates a client you sent with **+ Onboard client**.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Menu across the top of your workspace → **My clients**. The same count is on **Coordination** and on the **Your PRTCAS space** card of the **Provider Portal**. |
| Owner or admin of a legacy workspace | Sidebar → **Care Operations** → **My clients** |

Page: `/provider-portal/clients`

### Steps
1. Open **My clients**. `→ /provider-portal/clients`
2. Read the line above your client list, beside the people icon.
3. Read the note under the progress bar.

### What you see after
- "{done} of {needed} clients onboarded — in-house coordination unlocks at {needed}" — you haven't reached 5 yet. The note says "Counts clients you brought through Onboard client that PRTCAS has activated and that are still active."
- "In-house coordination unlocked — {done} clients onboarded" — you can assign coordinators from **Coordination**.
- Once unlocked, the note also says that if the count falls below 5, "existing coordination continues but no new coordinators or assignments can be added until you're back at 5."

### If something goes wrong
If the line doesn't appear at all, the count couldn't be loaded for your login. Reload the page. If it still doesn't appear, contact PRTCAS.

### Rules behind it
- A client counts once PRTCAS has activated the Onboard client request you sent for them, and only while that client is still active. Each client counts once. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"where r.entity_id = _entity_id and r.status = 'activated' and c.status = 'active';"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"select count(distinct r.client_id)::int"`
- Clients PRTCAS allocated to you in other ways, for example from the job board, don't count. — *Source:* `docs/business-rules.md` · `"counts only clients the subcontractor onboarded itself"`
- In-house coordination unlocks at 5. — *Source:* `src/lib/subcontractor-eligibility.ts` · `"export const COORDINATION_UNLOCK_AT = 5;"`
- Below 5, nothing new can be added, but assignments already in place keep running, so a client doesn't lose their coordinator because another client left. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"Existing assignments keep running"`
- **My clients** shows the line only when your login is a member of the business, and not as a field worker. — *Source:* `src/hooks/use-subcontractor-workspace.ts` · `"e.entity_type === "provider" && e.member_role !== "field_worker""`

### Related
- Guide `provider-onboard-client` · [Onboard a new client to PRTCAS](clients-bookings-and-job-board.md#onboard-a-new-client-to-prtcas)
- [Check your PRTCAS space at a glance](your-portal.md#check-your-prtcas-space-at-a-glance)
- [Assign an in-house coordinator](#assign-an-in-house-coordinator)

## Assign an in-house coordinator

### What it's for
Choose one of your workers to coordinate a client's supports, once 5 clients you onboarded are active under PRTCAS.

The coordinator then sees the client on their own Provider Portal and can amend the client's care plan, goals and funded supports.

### Who can do this
- Owners and admins of a business that works in a PRTCAS space. The server checks that your login is an active owner or admin of an approved space that is still active and hasn't left PRTCAS.
- In a legacy workspace, this page doesn't assign coordinators. It points you to your organisation's own Coordination screen, which this page doesn't cover. The 5-client rule applies there too.

### Before you start
- 5 clients you sent to PRTCAS with **+ Onboard client** are active under PRTCAS. Until then, **Coordination** shows the count but no form.
- The worker you want as coordinator is listed as active in **My workers**.
- Your business works in a PRTCAS space. In a legacy workspace, **Coordination** only links to your organisation's own **Coordination** screen.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Menu across the top of your workspace → **Coordination** (the last item; on a phone, swipe the menu sideways) |
| Company admin or manager of a legacy workspace | There is no sidebar link. Go to `/provider-portal/coordination` in your browser. The page links to your organisation's **Coordination** screen. |

Page: `/provider-portal/coordination`

### Steps
1. Open **Coordination** from the menu across the top of your workspace. `→ /provider-portal/coordination`
2. In **Client**, choose the client.
3. In **Coordinator**, choose the worker.
4. In **From**, pick the date the coordination starts. Leave it empty to start today.
5. In **To (optional)**, pick an end date if the coordination is for a set period.
6. Click **Assign**.

### What you see after
- "Coordinator assigned" — the assignment appears in the table below the form with its period, and the form clears.
- From the **From** date, the coordinator sees the client under **My coordination caseload** on their **Provider Portal**, with **Care plan** to open the client's plan.
- If you set a **To (optional)** date, the client leaves the coordinator's caseload after that date. The row stays in your table until you click **End**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "in-house coordination unlocks once 5 clients you onboarded are active under PRTCAS (you have {n})." | Since the page loaded, the count has dropped below 5, so no new assignment can be added. | Wait until you are back at 5. Coordination already in place keeps running. |
| `coordinator_already_assigned` | That worker already coordinates that client. | Nothing to do, or choose a different worker. |
| `end_before_start` | The **To (optional)** date is before the **From** date (or before today, if **From** is empty). | Pick a later end date, or leave it empty. |
| `client_not_yours` | The client is no longer allocated to your business. | Reload the page. If you expected the client to be yours, contact PRTCAS. |
| `worker_not_yours` | The worker is no longer active in your business. | Check the worker in **My workers**, then reload the page. |
| `subcontractor_not_active` | Your business isn't active with PRTCAS at the moment, for example because it is suspended. | Contact PRTCAS. |
| `not_authorised` | Your login isn't an active owner or admin of the business. | Ask your business's owner. |

### Rules behind it
- The form appears only once the count reaches 5, and the server refuses a new assignment below 5. — *Source:* `src/pages/subcontractor/SubCoordination.tsx` · `"{coord.data?.unlocked ? ("` ; `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"in-house coordination unlocks once 5 clients you onboarded are active under PRTCAS"`
- **Coordinator** lists your business's active workers. — *Source:* `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"from public.employees w where w.subcontractor_entity_id = v_entity and w.is_active and w.deleted_at is null and w.user_id is not null"`
- **Client** lists every client actively allocated to your business, not only the ones you onboarded. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"join ndis.provider_allocations pa on pa.provider_id = b.provider_id and pa.status = 'active'"`
- An empty **From** means today. — *Source:* `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"v_start date := coalesce(_start_date, current_date);"`
- A coordination is current only from its start date to its end date. The dates are checked every hour, in the organisation's time zone. — *Source:* `supabase/migrations/20260929100000_coordinator_workspace.sql` · `"Hourly: open assignments whose start date arrived, close ones whose end date passed (tenant time)."`
- Your workers can coordinate only your own clients, never another PRTCAS client. — *Source:* `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"subcontractor_space_partition: a subcontractor"`
- Your business must be active and must not have left PRTCAS. — *Source:* `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"if e.status <> 'active' or e.exited_at is not null then raise exception 'subcontractor_not_active'; end if;"`
- Every assignment is written to the audit log. — *Source:* `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"'sub_space_coordinator_assigned'"`
- A legacy workspace manages coordinators on its organisation's Coordination screen, and the same 5-client rule applies there. — *Source:* `src/pages/subcontractor/SubCoordination.tsx` · `"Your workspace runs on its own tenant: manage coordinators from"` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"legacy own-tenant workspace"`

### Related
- [Check your progress towards the coordination unlock](#check-your-progress-towards-the-coordination-unlock)
- [End a coordinator's assignment](#end-a-coordinators-assignment)
- [Amend a client's care plan as their coordinator](#amend-a-clients-care-plan-as-their-coordinator)
- Guide `provider-add-worker` · [Add a worker and get their screening recorded](workers-and-portal-access.md#add-a-worker-and-get-their-screening-recorded)

### Help guide
```help-guide
id: provider-assign-coordinator
version: 1
keywords: [coordinator, coordination, assign coordinator, in-house coordination, 5 clients, unlock, caseload, coordinate client]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/coordination
```

## End a coordinator's assignment

### What it's for
Stop one of your workers coordinating a client, straight away.

### Who can do this
- Owners and admins of a business that works in a PRTCAS space. The server checks that the assignment belongs to one of your own workers.
- You can end an assignment even when your count is below 5.

### Before you start
- The assignment is listed in the table on **Coordination**.
- If fewer than 5 of your onboarded clients are active, you can't assign anyone new after this until you are back at 5.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Menu across the top of your workspace → **Coordination** |

Page: `/provider-portal/coordination`

### Steps
1. Open **Coordination** from the menu across the top of your workspace. `→ /provider-portal/coordination`
2. Find the client and coordinator in the table.
3. Click **End** on that row. There is no confirmation: it ends at once.

### What you see after
- "Coordination ended" — the row leaves the table.
- The coordinator no longer sees the client under **My coordination caseload**, and can no longer open or change the client's care plan.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `already_ended` | The assignment had already been ended, for example by another owner or admin. | Reload the page. |
| `assignment_not_yours` | The assignment isn't one of your workers' assignments. | Reload the page. |
| `not_authorised` | Your login isn't an active owner or admin of the business. | Ask your business's owner. |

### Rules behind it
- Ending sets the end date to today, or to the start date if the assignment hadn't started yet, and records "Ended by the subcontractor" as the reason. — *Source:* `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"end_date = greatest(start_date, least(coalesce(end_date, current_date), current_date))"` ; `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"'Ended by the subcontractor'"`
- The table lists every assignment that hasn't been ended, including one whose end date has passed. The coordinator's caseload shows only assignments that are current. — *Source:* `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"where ca.ended_at is null), '[]'::jsonb),"` ; `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"where ca.user_id = v_uid and ca.ended_at is null and ca.is_active"`
- Below 5, an ended assignment can't be reopened and no new one can be added. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"no NEW or"`
- Ending is written to the audit log. — *Source:* `supabase/migrations/20261002021300_subcontractor_space_coordination.sql` · `"'sub_space_coordinator_unassigned'"`

### Related
- [Assign an in-house coordinator](#assign-an-in-house-coordinator)

## Amend a client's care plan as their coordinator

### What it's for
Start or update the care plan, goals and funded supports of a client you coordinate for your business.

### Who can do this
- A worker of a business that works in a PRTCAS space, whom the business's owner or admin has assigned as the client's coordinator. Each time, the server checks that the assignment is your own and current, that the client is allocated to your business, and that your business is active and hasn't left PRTCAS.
- Approving a care plan stays with PRTCAS managers. Nobody can delete a plan, goal or support from here.

### Before you start
- Your business's owner or admin has assigned you as the client's coordinator, and the start date has arrived. The client is then listed under **My coordination caseload**.
- You sign in on the web. The care plan isn't in the worker phone app.

### Where
| You are | How to get there |
|---|---|
| Coordinator in a PRTCAS space | Signing in on the web opens the **Provider Portal**. Scroll to **My coordination caseload**. |

Page: `/provider-portal`

### Steps
1. Sign in on the web. The **Provider Portal** opens. `→ /provider-portal`
2. In **My coordination caseload**, click **Care plan** beside the client.
3. If the client has no plan yet, click **Start a care plan**.
4. To change the plan itself, edit **Start**, **End**, **Total budget** or **Notes**.
5. Click **Save plan**.
6. To add a goal, type it in **New goal**, and a **Category** if you want one.
7. Click **Add goal**.
8. To update a goal, change its text, its status or its **Progress notes**, then click **Save** on that row.
9. To add a funded support, type the **Support category** and an **Amount** (enter 0 if there isn't one yet), and the **Item code** if you have it.
10. Click **Add support**.
11. To update a support, change it and click **Save** on that row.

### What you see after
- "Saved" — the change is saved and the window shows the plan again.
- A plan marked **Awaiting PRTCAS approval** is waiting for a PRTCAS manager. Goals and supports you add to it wait for that approval too.
- A plan you start runs from today for 365 days with a total budget of 0 until you change it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `not_your_participant` | You aren't currently this client's coordinator: the assignment has ended, or its end date has passed, or the client is no longer allocated to your business, or your business is no longer active under PRTCAS. | Close the window and reload the page. If you think you should still coordinate this client, ask your business's owner. |
| `negative_amount` | An amount is below 0. | Enter 0 or more. |
| `invalid input syntax for type numeric: "{value}"` | Shown with nothing between the quote marks: **Amount** was empty when you clicked **Add support** (or you cleared it on a support's row and clicked **Save**), so nothing was saved. | Enter a number in **Amount**, 0 if there isn't one yet, and click the button again. |

### Rules behind it
- Only the client's own coordinator, while the assignment is current and the client is allocated to the coordinator's business, can read or change the plan. — *Source:* `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql` · `"where ca.client_id = _client_id and ca.user_id = auth.uid() and ca.is_active and ca.ended_at is null);"`
- A coordinator can never approve a plan or item. — *Source:* `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql` · `"if _fields ? 'review_status' then raise exception 'care_plan_review_requires_manager'; end if;"`
- A goal or support added under a plan awaiting approval waits too. — *Source:* `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql` · `"under a plan awaiting approval the goal waits too"`
- Plans, goals and supports can be amended but not deleted here. Every change is written to the audit log. — *Source:* `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql` · `"amend, never delete"` ; `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql` · `"'space_coordinator_plan_amended'"`
- **Save plan** sends only the fields you changed. — *Source:* `src/lib/space-coordination.ts` · `"Only the fields that changed"`
- A new plan starts today and ends 365 days later unless you set the dates. — *Source:* `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql` · `"coalesce((_fields->>'plan_end_date')::date, current_date + 365)"`
- If your business's count later falls below 5, you keep this access for the clients you already coordinate. — *Source:* `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql` · `"assignment keeps its write access"`
- An empty **Amount** is sent as empty text, and the server converts it to a number before it would default to 0, so the database refuses it. — *Source:* `src/components/subcontractor/SpaceCoordinatorPlans.tsx` · `"const [sup, setSup] = useState({ support_category: "", allocated_amount: "", item_code: "" });"` ; `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql` · `"if (_fields->>'allocated_amount')::numeric < 0"` ; `supabase/migrations/20261002021400_space_coordinator_plan_writes.sql` · `"coalesce((_fields->>'allocated_amount')::numeric, 0)"`

### Not available
> An empty **Amount** isn't treated as 0: leaving it empty when you add a support, or clearing it on a support's row, stops the save with a database message. Enter 0 when there isn't an amount yet. (NEW-provider-75)

### Related
- [Assign an in-house coordinator](#assign-an-in-house-coordinator)
- [Use the Provider Portal as a field worker](your-portal.md#use-the-provider-portal-as-a-field-worker)

## Leave PRTCAS after becoming registered

### What it's for
Move your business from under PRTCAS to an organisation of its own once it is NDIS- or aged-care-registered, after a 30-day notice.

You declare your registration, PRTCAS verifies it, and you choose a plan. That starts the 30-day notice. Your clients stay with PRTCAS.

### Who can do this
- Owners and admins of the business. The server checks that your login is an active owner or admin of it.
- In a PRTCAS space, the card is on your **Provider Portal**. In a legacy workspace, it is on the **Registration** tab of **Admin**, which only company admins can open.

### Before you start
- Your business is now registered with the NDIS Quality and Safeguards Commission or is an approved aged care provider, and you have the registration number.
- Your business is active with PRTCAS. While it is suspended, the card shows no form.
- In a legacy workspace, the same card is on the **Registration** tab of **Admin**. Open it from Ctrl/Cmd+K → **Navigation** → **Admin**.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Signing in opens the **Provider Portal**. From a workspace page, click your business name beside **PRTCAS space** at the top left. The card is below **Your PRTCAS space**. |
| Company admin of a legacy workspace | Ctrl/Cmd+K → **Navigation** → **Admin**, then the **Registration** tab |

Page: `/provider-portal` (PRTCAS space) · `/admin?tab=registration` (legacy workspace)

### Steps
1. Open the **Provider Portal**. `→ /provider-portal`
2. Scroll to **Registration — leave PRTCAS**.
3. In **Program**, choose **NDIS** or **Aged care**.
4. Type the number in **Your registration number**.
5. Click **We're now registered**.
6. When the card says your registration is verified, choose a plan in **Plan for your own tenancy**: **Starter**, **Growth**, **Business** or **Enterprise**.
7. Click **Choose plan and start 30-day notice**.

### What you see after
- "Registration declared." — the card reads "Registration declared — waiting for PRTCAS to verify it." If the provider register lists your number as registered, it is verified straight away. Otherwise PRTCAS staff check it.
- "Registration verified — choose a plan to start your 30-day notice." — your registration is verified, and **Plan for your own tenancy** appears.
- "Plan chosen — your 30-day notice has started." — the card reads "30-day notice running" and gives the date: "you move to your own tenancy on {date}".
- During the notice the card says "Until then you keep operating under PRTCAS and can't claim on your own." Your clients who have a portal login are told you are leaving and that their supports continue through PRTCAS.
- When the notice ends, a daily job creates your organisation on the plan you chose. Your owners and admins become its company admins, and your active workers are copied to it. Your clients stay with PRTCAS: their allocations to you end, and visits not yet completed that are dated on or after the day you leave go back to PRTCAS to re-roster.
- Afterwards, the **Registration** tab of **Admin** in your new organisation reads "You've left PRTCAS and operate on your own tenancy and registration."
- If PRTCAS can't verify your registration, the card reads "Your last request to leave PRTCAS was cancelled." The card doesn't show PRTCAS's reason. Message PRTCAS to ask, then declare again when it is sorted out.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `transition_already_open` | Someone else in your business has already started leaving PRTCAS. | Reload the page to see how far it has got. |
| `not_an_operating_subcontractor` | Your business isn't active with PRTCAS (for example, it is suspended), or it has already left. | Contact PRTCAS. |
| `registration_not_verified` | The request is no longer at the verified step, for example because it was cancelled. | Reload the page. |
| `not_authorised` | Your login isn't an active owner or admin of the business. | Ask your business's owner. |
| "subcontractor_cannot_register: this workspace belongs to a PRTCAS subcontractor, which operates under PRTCAS and cannot claim on its own." | In a legacy workspace, you used **Declare registration** on the **Provider registration** card. A subcontractor can't declare a registration there. | Use **Registration — leave PRTCAS** on the same tab instead. |

### Rules behind it
- Only an active owner or admin of the business can declare a registration or choose the plan. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"where m.entity_id = _entity_id and m.user_id = _uid and m.active and m.role in ('owner', 'admin'));"`
- A declared number is verified at once when the provider register lists it as registered. Otherwise PRTCAS staff verify it against the regulator, or reject it. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"v_auto := coalesce((v_match->>'found')::boolean, false) and v_match->>'status' = 'registered';"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"Step 2 (PRTCAS): verify against the regulator, or reject (closes the transition)."`
- Your business can have only one open request to leave at a time. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"on public.subcontractor_transitions (entity_id) where status in ('declared', 'verified', 'notice');"`
- The plan must be Starter, Growth, Business or Enterprise. Growth is chosen unless you pick another. — *Source:* `src/components/subcontractor/SubcontractorRulePanels.tsx` · `"{ code: "professional", label: "Growth" },"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"coalesce(_plan_code, '') not in ('starter', 'professional', 'business', 'enterprise')"`
- The notice is exactly 30 days from when you choose the plan. During it you keep operating under PRTCAS and can't claim on your own. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"v_ends := now() + interval '30 days';"` ; `src/lib/subcontractor-eligibility.ts` · `"Until then you keep operating under PRTCAS and can't claim on your own."`
- When the notice starts, participants you support who have a portal login are told. PRTCAS managers and the organisation that referred you are told at each step. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"'Your provider is changing'"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"perform public._notify_tenant_managers(v_platform, _title"`
- A daily job finishes notices that have ended. For a PRTCAS space it creates the organisation then, makes your owners and admins its company admins, and copies your active workers to it. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"subcontractor-transitions-complete"` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"insert into public.user_roles (user_id, role) values (m.user_id, 'company_admin') on conflict (user_id, role) do nothing;"` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"and its active workers are copied there"`
- Your clients stay with PRTCAS: their allocations to you end, and every visit dated on or after the day you leave that isn't completed or cancelled is released for PRTCAS to re-roster. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"Its upcoming PRTCAS shifts are released for PRTCAS to re-roster: the clients stay with PRTCAS."` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"where subcontractor_entity_id = e.id and shift_date >= current_date and status not in ('cancelled', 'completed');"` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"Ended: provider left PRTCAS (BR-1 transition)"`
- Leaving is final: a business that has left can't become a PRTCAS subcontractor again. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"this business has left PRTCAS for its own tenancy and cannot be reinstated as a subcontractor"`
- A legacy workspace can't declare itself registered on the Provider registration card. It must leave through this card. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"subcontractor_cannot_register: this workspace belongs to a PRTCAS subcontractor"`
- Every step is written to the audit log. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"'br1_transition_declared'"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"'br1_transition_notice_started'"`

### Not available
> In a PRTCAS space you don't see the notifications about your request, including PRTCAS's reason if it can't verify your registration, because the space has no notification bell. Message PRTCAS to ask how your request is going. (NEW-provider-11)

### Related
- [Cancel leaving PRTCAS and stay](#cancel-leaving-prtcas-and-stay)
- Guide `provider-message` · [Message PRTCAS, a client or a worker](messages.md#message-prtcas-a-client-or-a-worker)
- [Tell whether your business works in a PRTCAS space or its own workspace](your-portal.md#tell-whether-your-business-works-in-a-prtcas-space-or-its-own-workspace)

### Help guide
```help-guide
id: provider-leave-prtcas
version: 1
keywords: [registered, leave prtcas, own tenancy, notice, 30-day notice, registration number, ndis registration, aged care registration, choose plan]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal
```

## Cancel leaving PRTCAS and stay

### What it's for
Withdraw your request to leave PRTCAS at any step before the 30-day notice ends, so your business carries on as a PRTCAS subcontractor.

### Who can do this
- Owners and admins of the business. PRTCAS staff can also stop a request.

### Before you start
- You have started leaving PRTCAS and the move hasn't happened yet.
- Write a reason of at least 5 characters.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Signing in opens the **Provider Portal**. The card is below **Your PRTCAS space**. |
| Company admin of a legacy workspace | Ctrl/Cmd+K → **Navigation** → **Admin**, then the **Registration** tab |

Page: `/provider-portal` (PRTCAS space) · `/admin?tab=registration` (legacy workspace)

### Steps
1. Open the **Provider Portal**. `→ /provider-portal`
2. In **Registration — leave PRTCAS**, type why you are staying in **Reason (to cancel)**.
3. Click **Stay with PRTCAS**.

### What you see after
- "Cancelled — you stay with PRTCAS." — the card reads "Your last request to leave PRTCAS was cancelled." and the form to declare a registration shows again.
- If the notice was running, participants you support who have a portal login are told "The provider change announced earlier will not go ahead."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `transition_closed` | The request has already finished or been cancelled. | Reload the page. |
| `not_authorised` | Your login isn't an active owner or admin of the business. | Ask your business's owner. |

### Rules behind it
- **Stay with PRTCAS** stays greyed out until the reason has at least 5 characters, and the server checks the same. — *Source:* `src/components/subcontractor/SubcontractorRulePanels.tsx` · `"disabled={reason.trim().length < 5 || cancel.isPending}"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"if coalesce(length(btrim(_reason)), 0) < 5 then raise exception 'a reason is required'; end if;"`
- You can cancel while the request is declared, verified or in its notice. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"if t.status not in ('declared', 'verified', 'notice') then raise exception 'transition_closed'; end if;"`
- The business or PRTCAS can stop the request at any open step. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"Withdraw (subcontractor) or stop (PRTCAS) at any open step."`
- Cancelling is written to the audit log with your reason. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"'br1_transition_cancelled'"`

### Related
- [Leave PRTCAS after becoming registered](#leave-prtcas-after-becoming-registered)

## Understand the API / MCP connections page

### What it's for
See whether your organisation has its own Claude, ChatGPT, MCP or Ollama connection, and reach your accounting software settings. Only a legacy workspace can use the page.

The **Connect your API/MCP** card reads **Connected** or **Not connected**. In a legacy workspace a company admin has a **Connect** button on it (**Manage or disconnect** once connected) to add, change or remove the connection. Anyone else sees "Your organisation’s owner manages this connection." on the card instead of the button.

The accounting card shows how many accounting connections you have, and **Open Accounting integrations** opens your accounting page.

### Who can do this
- Company admins of a legacy workspace can connect, change and disconnect.
- Managers of a legacy workspace can open the page and see the status, but not connect.
- In a PRTCAS space the page can't connect anything (GAP-071).

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a legacy workspace | Sidebar → **Platform** → **API / MCP connections** |
| Other company admin or manager of a legacy workspace | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/api` in your browser. |

Page: `/provider-portal/api`

### Rules behind it
- Only company admins and platform admins see **Connect**, and the server refuses anyone else. — *Source:* `src/pages/subcontractor/SubApi.tsx` · `"const canManage = hasRole("company_admin") || hasRole("platform_admin");"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"forbidden: company_admin required to configure an AI connection"`
- A login with no organisation of its own always reads as not connected. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"if v_tenant is null then return jsonb_build_object('connected', false); end if;"`
- An MCP or Ollama endpoint must use https. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"raise exception 'endpoint URL must be https'"`
- The key is encrypted before it is stored and can't be read back. — *Source:* `src/pages/AiConnection.tsx` · `"Your key is encrypted before it is stored and cannot be read back by anyone using"`
- The page is a link in a legacy workspace's sidebar. — *Source:* `src/components/AppSidebar.tsx` · `"{ id: "sub-api", label: "API / MCP connections", icon: Plug, route: "/provider-portal/api", group: "platform""`

### Not available
> In a PRTCAS space this page isn't in the menu, always shows **Not connected**, and has no **Connect** button, because a space login has no organisation of its own to hold a connection. Its accounting card also says "Managed under Finance → Accounting integrations.", which a space doesn't have: use **Accounting** in the menu across the top instead. (GAP-071)

### Related
- Guide `provider-connect-accounting` · [Connect Xero, QuickBooks or MYOB](invoices-remittance-and-accounting.md#connect-xero-quickbooks-or-myob)

### Help guide
```help-guide
id: provider-api-connections
version: 1
kind: explainer
keywords: [api, mcp, api / mcp, mcp connection, ai connection, connect claude, connect chatgpt, ollama, own ai, api key]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/api
```
