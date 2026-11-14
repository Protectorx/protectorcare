---
title: SIL homes and the Roster of Care
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [sil-homes]
routes: [/sil]
sources:
  - src/pages/SilHouses.tsx
  - src/components/sil/SilReconcilePanel.tsx
  - src/lib/sil-claims.ts
  - src/lib/sil-reconcile.ts
  - src/App.tsx
  - src/components/ProtectedRoute.tsx
  - src/components/AppSidebar.tsx
  - src/components/provider/ProviderSidebarBody.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/lib/module-tiers.ts
  - src/lib/query-errors.ts
  - src/integrations/supabase/db.ts
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
  - supabase/migrations/20260907150000_phaseD1_sil_domain.sql
  - supabase/migrations/20260907190000_phaseD3_sil_reconciliation.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20261029150000_cross_tenant_write_ties.sql
covers: []
gaps: [NEW-staff-admin-operations-81, NEW-staff-admin-operations-82, NEW-staff-admin-operations-83, NEW-staff-admin-operations-84, NEW-staff-admin-operations-85]
status: current
last_verified: 444becf
---

# SIL homes and the Roster of Care

The SIL Homes page keeps your supported independent living (SIL) houses, the participants who live in
each one, and each house's Roster of Care (RoC): the weekly blocks of support, and how each block is
shared between the residents. The Roster of Care is versioned. You build a draft, a second staff member
activates it, and from then on it can't be changed: any correction is a new version. The page also has a
Reconcile & claim panel that compares a period against the Roster of Care. You can't rename, edit or
remove a house on this page, change a resident's details once added, or change or delete an absence.

> Not available: The Reconcile & claim panel can't produce claims yet. It compares the Roster of Care with
> the support workers actually gave in the house, but nothing in ProtectorCare records that support, so
> every rostered hour shows as a gap and no claim can be drafted. (NEW-staff-admin-operations-82)

> Not available: Several buttons on this page show a success message without checking that the change was
> saved: creating a house, adding a resident, recording a move-out and adding a block. After each one, check
> that the list on the page shows the change. (NEW-staff-admin-operations-81)

## Add a SIL house

### What it's for
Add a supported independent living (SIL) house with its address, number of rooms, and whether it is SDA
enrolled or high intensity. A house must exist before you can add residents or build its Roster of Care.

### Who can do this
- Company admins, managers and platform admins. The `/sil` route admits only these three roles and needs
  the SIL Homes & Roster of Care module switched on. The database lets only these roles save SIL records.

### Before you start
- The **SIL Homes & Roster of Care** module is switched on for your organisation. If it isn't, ask a company admin to switch it on (your plan must include it).

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click **House** at the top right of the page.
3. Type the house's name in **Name**.
4. If you want, type the address in **Address**.
5. Type the number of rooms in **Capacity (rooms)**. It starts at 3.
6. Tick **SDA enrolled** if the house is enrolled as Specialist Disability Accommodation.
7. Tick **High-intensity supports (claims the HI SIL line items)** if the house provides high-intensity supports.
8. Click **Create**.

### What you see after
- "House created" — the **New SIL house** form closes and the house appears in the **Houses** list, which is sorted by name.
- Under each house's name you see its address (or a dash), *cap* and the number of rooms, then *SDA* and *HI* when those boxes were ticked.
- Click a house in the **Houses** list to work on it. Until you choose one, the page shows the first house in the list.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Name the house" | **Name** is empty. | Type a name, then click **Create** again. |
| "Couldn't load some data on this page" | The list of houses couldn't be loaded. The second line gives the reason. | Check your connection and reload the page. While the list can't load, the page also says there are no houses, so don't add the house again until it loads. |
| "{module name} is not switched on" | The SIL Homes & Roster of Care module is off for your organisation. | Ask a company admin to switch it on. Your plan must include it. |

### Rules behind it
- A blank capacity, or one below 1, is saved as 1 room. — *Source:* `src/pages/SilHouses.tsx` · `"capacity: Math.max(1, Number(houseForm.capacity) || 1)"`
- The **Houses** list shows only your organisation's active houses, sorted by name. — *Source:* `src/pages/SilHouses.tsx` · `".eq("tenant_id", tenant!.id).eq("is_active", true).order("name")"`
- Only managers, company admins and platform admins can save SIL records, and only for their own organisation. — *Source:* `supabase/migrations/20260907150000_phaseD1_sil_domain.sql` · `"create policy %I_write on public.%I for all to authenticated"` ; `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"SELECT public.has_role(_uid,'manager'::app_role)"`
- The module is part of the Growth plan and above. — *Source:* `src/lib/module-tiers.ts` · `"SIL homes + roster of care — Growth+"`
- **Create** shows "House created" without checking whether the database saved the house. — *Source:* `src/pages/SilHouses.tsx` · `"await dbUntyped.from("sil_houses").insert({"` ; `src/integrations/supabase/db.ts` · `"export const dbUntyped = supabase as any;"`

### Not available
> "House created" appears even if the house wasn't saved. If the house isn't in the **Houses** list after the message, reload the page before you try again. (NEW-staff-admin-operations-81)

### Related
- [Switch a house between standard and high intensity](#switch-a-house-between-standard-and-high-intensity)
- [Add a resident to a house](#add-a-resident-to-a-house)
- Guide `enable-module` (switching a module on)

## Switch a house between standard and high intensity

### What it's for
Correct whether a house claims the high-intensity or the standard SIL support items. Use it when a house
was set up with the wrong setting.

### Who can do this
- Company admins, managers and platform admins, on the `/sil` page.

### Before you start
- The house is in the **Houses** list.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click the house in the **Houses** list.
3. In the **Residents** card, click the intensity button. It shows the current setting: **Standard intensity** or **High intensity**.

### What you see after
- "House marked high-intensity — future reconciliations claim the HI items" or "House marked standard intensity" — the setting is saved straight away. There is no confirmation step.
- The button now shows the new setting, and *HI* appears or disappears under the house's name in the **Houses** list.

### If something goes wrong
If the change can't be saved, the database's own message is shown and the setting stays as it was. The
button is greyed out while the change is saving.

### Rules behind it
- A reconciliation reads the house's setting when you run it, so the change applies to reconciliations you run from now on. Saved reconciliations keep the support items they were built with. — *Source:* `src/lib/sil-claims.ts` · `"dbUntyped.from("sil_houses").select("high_intensity").eq("id", houseId).single()"` ; `src/pages/SilHouses.tsx` · `"prospectively (past reconciliations keep"`
- A high-intensity house uses the high-intensity SIL items (01_811 to 01_816) instead of the standard ones (01_801 to 01_806). — *Source:* `supabase/migrations/20260907190000_phaseD3_sil_reconciliation.sql` · `"Claims use the high-intensity 0138 series (01_811-816) instead of standard (01_801-806)."`

### Related
- [Add a SIL house](#add-a-sil-house)
- [Run a reconciliation for a house](#run-a-reconciliation-for-a-house)

## Add a resident to a house

### What it's for
Record that a participant lives in a SIL house, with their room, move-in date and tenancy reference. Only
current residents can be given a share of the house's Roster of Care.

### Who can do this
- Company admins, managers and platform admins, on the `/sil` page.

### Before you start
- The participant is already a client in your organisation. **Participant** offers every client that hasn't been deleted.
- The house has a free room. The **Residents** card heading shows the number of current residents against the house's capacity.
- The participant doesn't live in another SIL house. If they do, record their move-out there first.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click the house in the **Houses** list.
3. In the **Residents** card, click **Add resident**.
4. In **Participant**, choose the participant.
5. If you want, type the room in **Room**.
6. Check the date in **Move-in** and change it if needed.
7. If you want, type the tenancy agreement's reference in **Tenancy agreement reference**.
8. Tick **Related-party arrangement declared (provider/landlord connected)** if your organisation and the landlord are connected.
9. Click **Add**.

### What you see after
- "Resident added" — the form closes and the participant appears in the **Residents** card with their room, move-in date and tenancy reference. The count in the heading goes up by one.
- If you open **Add resident** again, it still holds the details you entered last time.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Choose the participant" | **Participant** is empty. | Choose the participant, then click **Add** again. |

If "Resident added" appears but the participant isn't in the **Residents** card, the database refused the
resident and no error message is shown. The usual reasons are that the house is full, or that the
participant still lives in another SIL house (they have no move-out date there).

### Rules behind it
- A participant can live in only one SIL house at a time: they can't be added while another house still lists them with no move-out date. — *Source:* `supabase/migrations/20260907150000_phaseD1_sil_domain.sql` · `"create unique index if not exists sil_residency_one_current"`
- A house never takes more residents without a move-out date than its capacity. — *Source:* `supabase/migrations/20260907150000_phaseD1_sil_domain.sql` · `"raise exception 'the house is at capacity (% of % rooms occupied)', v_occ, v_cap"`
- **Move-in** starts on today's date in UTC, so on an Australian morning (before 10 am AEST, 11 am AEDT) it shows yesterday's date. — *Source:* `src/pages/SilHouses.tsx` · `"move_in_date: new Date().toISOString().slice(0, 10)"`
- **Participant** lists every client in your organisation that hasn't been deleted, including clients already living in a house. — *Source:* `src/pages/SilHouses.tsx` · `".eq("tenant_id", tenant!.id).is("deleted_at", null).order("name")"`
- **Add** shows "Resident added" without checking whether the database saved the resident. — *Source:* `src/pages/SilHouses.tsx` · `"await dbUntyped.from("sil_residencies").insert({"`

### Not available
> "Resident added" appears even when the database refuses the resident, for example because the house is full. Check the **Residents** card after you add someone. (NEW-staff-admin-operations-81)

### Related
- [Record a resident's move-out](#record-a-residents-move-out)
- [Add a coverage block to a draft Roster of Care](#add-a-coverage-block-to-a-draft-roster-of-care)
- Guide `create-client` · [Create a client](clients.md#create-a-client)

## Record a resident's move-out

### What it's for
Record that a resident has left a SIL house, which frees their room. The move-out is recorded with
today's date.

### Who can do this
- Company admins, managers and platform admins, on the `/sil` page.

### Before you start
- The resident has left the house today. You can't choose another date.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click the house in the **Houses** list.
3. In the **Residents** card, click **Move out** on the resident's row.
4. In the confirmation, click **Move out**.

### What you see after
- "Move-out recorded" — the resident's row is struck through and shows the move-out date. The count in the **Residents** heading goes down by one.
- The resident stays in the list. There is no way to undo a move-out on this page.

### If something goes wrong
If "Move-out recorded" appears but the row isn't struck through, the move-out wasn't saved and no error
message is shown. This happens when the resident's move-in date is later than the move-out date being
recorded, because a move-out can't come before the move-in.

### Rules behind it
- The move-out date is today's date in UTC, so on an Australian morning (before 10 am AEST, 11 am AEDT) the previous day is recorded. — *Source:* `src/pages/SilHouses.tsx` · `"update({ move_out_date: new Date().toISOString().slice(0, 10) })"`
- A move-out date can't be earlier than the move-in date. — *Source:* `supabase/migrations/20260907150000_phaseD1_sil_domain.sql` · `"check (move_out_date is null or move_out_date >= move_in_date)"`
- A reconciliation shares each block's hours using the shares saved in the Roster of Care version, not the list of residents. — *Source:* `src/lib/sil-reconcile.ts` · `"apportioned across residents by the RoC's share model"`
- **Move out** shows "Move-out recorded" without checking whether the database saved the change. — *Source:* `src/pages/SilHouses.tsx` · `"await dbUntyped.from("sil_residencies").update({ move_out_date"`

### Not available
> The confirmation says "They stop counting toward this house's SIL sharing and claims from that date." That isn't so: reconciliations follow the shares in the active Roster of Care version, which keeps the resident's share until a new version without them is activated. To take them out, start a new draft without them and have it activated. (NEW-staff-admin-operations-83)

> "Move-out recorded" appears even when the change wasn't saved. Check that the row is struck through. (NEW-staff-admin-operations-81)

### Related
- [Start a new Roster of Care version](#start-a-new-roster-of-care-version)
- [Activate a Roster of Care version](#activate-a-roster-of-care-version)

## Start a new Roster of Care version

### What it's for
Create a draft version of a house's Roster of Care, starting empty or from a copy of an earlier version.
An active version can't be changed, so every change to a house's roster starts with a new draft.

### Who can do this
- Company admins, managers and platform admins, on the `/sil` page.

### Before you start
- The house's current residents are recorded. A block's shares can go only to residents with no move-out date.
- Choose an **Effective from** date later than the effective date of the house's active version. Otherwise the draft can't be activated.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click the house in the **Houses** list.
3. In the **Roster of Care** card, click **New draft version**.
4. Set the date in **Effective from**. It starts on today's date.
5. In **Copy blocks from**, keep **Start empty**, or choose an earlier version to copy its blocks.
6. If you want, add a note in **Notes**.
7. Click **Create draft**.

### What you see after
- "Draft version created" — the new version is added to the row of versions, marked `draft`, and is selected. Its number is one more than the house's highest version.
- If you copied a version, its blocks are listed in the table. Otherwise the table says there are no coverage blocks.
- **Add block** and **Activate** appear next to the version's heading while it is a draft.

### If something goes wrong
If the draft can't be saved, the database's own message is shown and nothing is created.

### Rules behind it
- The version number is the house's highest version number plus one. — *Source:* `src/pages/SilHouses.tsx` · `"const nextNo = (versions[0]?.version_no ?? 0) + 1;"`
- Copied blocks keep their shares as they were, including shares for residents who have since moved out. Activation refuses a block that shares to someone who doesn't live in the house on the effective date, so remove and re-add those blocks. — *Source:* `src/pages/SilHouses.tsx` · `"await dbUntyped.from("sil_roc_blocks").insert({ ...b, tenant_id: tenant!.id, roc_version_id: (inserted as { id: string }).id });"`
- When a version is activated, the version it replaces ends the day before the new one starts, so the new **Effective from** must be later than the old version's. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"effective_to = v.effective_from - 1,"` ; `supabase/migrations/20260907150000_phaseD1_sil_domain.sql` · `"check (effective_to is null or effective_to >= effective_from)"`
- **Effective from** starts on today's date in UTC, so on an Australian morning it shows yesterday's date. — *Source:* `src/pages/SilHouses.tsx` · `"effective_from: new Date().toISOString().slice(0, 10), copy_from: "none""`

### Not available
> Copying blocks isn't checked: if a block fails to copy, no message says so. Compare the new draft with the version you copied before you ask for it to be activated. (NEW-staff-admin-operations-81)

### Related
- [Add a coverage block to a draft Roster of Care](#add-a-coverage-block-to-a-draft-roster-of-care)
- [Activate a Roster of Care version](#activate-a-roster-of-care-version)

## Add a coverage block to a draft Roster of Care

### What it's for
Add one weekly block of support to a draft Roster of Care: the day, the start and end times, the type of
cover, and how the block is shared between residents.

### Who can do this
- Company admins, managers and platform admins, on the `/sil` page.

### Before you start
- The house has a draft version. Blocks can't be added to an active or superseded version.
- The residents who share the block are recorded in the house with no move-out date.
- When residents share the same hours unequally, add each arrangement as its own block for the same hours, with its own shares.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click the house in the **Houses** list.
3. In the **Roster of Care** card, click the version marked `draft`.
4. Click **Add block**.
5. Choose the day in **Day**.
6. Set the times in **Start** and **End**. For an overnight block, set an end time earlier than the start time.
7. In **Type**, choose the kind of cover: active day, evening, sleepover or active night.
8. If you want, change **Workers** and type a **Ratio label**.
9. In **Resident shares (must sum to 1)**, type each resident's share of the block, or click **Split equally**.
10. Check that the line under the shares reads *Sum: 1.0000* with a tick.
11. Click **Add block** at the bottom of the form.

### What you see after
- "Block added" — the form closes and the block appears in the table, sorted by day and start time, with each resident's share as a percentage.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Resident shares sum to {sum} — they must sum to 1" | The shares don't add up to 1. | Change the shares, or click **Split equally**, until the line under them shows a tick. |
| "Blocks can only be added to a draft version" | The selected version isn't a draft. | Click the draft version, or start a new draft. |

### Rules behind it
- The shares must add up to 1, to within 0.001. — *Source:* `src/pages/SilHouses.tsx` · `"if (Math.abs(shareSum - 1) > 0.001) throw new Error("`
- A resident whose share is 0 is left out of the block. — *Source:* `src/pages/SilHouses.tsx` · `"for (const [k, v] of Object.entries(shares)) if (Number(v) > 0) shareObj[k] = Number(v);"`
- The form offers a share box only for residents with no move-out date. — *Source:* `src/pages/SilHouses.tsx` · `"const currentResidents = residencies.filter((r) => !r.move_out_date);"`
- An end time at or before the start time means the block runs past midnight. — *Source:* `src/lib/sil-reconcile.ts` · `"(<= start means overnight)"`
- The database refuses any change to the blocks of a version that isn't a draft. — *Source:* `supabase/migrations/20260907150000_phaseD1_sil_domain.sql` · `"raise exception 'the RoC version is % — blocks are frozen; corrections are a NEW version', v_status"`
- A reconciliation reads each block's day, times, type and shares only. **Workers** and **Ratio label** are saved and shown, but don't change the hours or amounts. — *Source:* `src/lib/sil-claims.ts` · `"sil_roc_blocks(day_of_week, start_time, end_time, coverage_type, shares)"`
- **Add block** shows "Block added" without checking whether the database saved the block. — *Source:* `src/pages/SilHouses.tsx` · `"await dbUntyped.from("sil_roc_blocks").insert({"`

### Not available
> **Workers** and **Ratio label** don't affect reconciliation: each block's hours are shared once between its residents, whatever number of workers you enter. (NEW-staff-admin-operations-84)

> "Block added" appears even when the database refuses the block, for example because someone activated the version while the form was open. Check the table after you add a block. (NEW-staff-admin-operations-81)

### Related
- [Remove a coverage block from a draft Roster of Care](#remove-a-coverage-block-from-a-draft-roster-of-care)
- [Activate a Roster of Care version](#activate-a-roster-of-care-version)

## Remove a coverage block from a draft Roster of Care

### What it's for
Delete a block from a draft Roster of Care before the draft is activated.

### Who can do this
- Company admins, managers and platform admins, on the `/sil` page.

### Before you start
- The block belongs to a draft version. Blocks of an active or superseded version can't be removed.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click the house in the **Houses** list.
3. In the **Roster of Care** card, click the version marked `draft`.
4. Click **Remove** on the block's row.
5. In the confirmation, click **Remove block**.

### What you see after
- The block disappears from the table. No message is shown.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "the RoC version is {status} — blocks are frozen; corrections are a NEW version" | Someone activated the version while you had it open. | Reload the page. To change the roster now, start a new draft. |

### Rules behind it
- **Remove** appears only on the blocks of a draft version. — *Source:* `src/pages/SilHouses.tsx` · `"{version.status === "draft" && ("`
- The database refuses to remove a block from a version that isn't a draft. — *Source:* `supabase/migrations/20260907150000_phaseD1_sil_domain.sql` · `"raise exception 'the RoC version is % — blocks are frozen; corrections are a NEW version', v_status"`

### Related
- [Add a coverage block to a draft Roster of Care](#add-a-coverage-block-to-a-draft-roster-of-care)

## Activate a Roster of Care version

### What it's for
Make a draft Roster of Care the version in force from its effective date. Activation needs a second staff
member: the person who created the draft can't activate it.

### Who can do this
- A company admin, manager or platform admin in the same organisation who didn't create the draft. The
  database checks this when you click **Activate**.

### Before you start
- Someone else created the draft.
- Every block's shares add up to 1 and go only to people living in the house on the draft's effective date.
- The draft's effective date is later than the effective date of the house's active version.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click the house in the **Houses** list.
3. In the **Roster of Care** card, click the version marked `draft`.
4. Check the blocks in the table.
5. Click **Activate**.

### What you see after
- "Version activated — it now governs claiming from its effective date" — the version is marked `active`. There is no confirmation step before this.
- The version that was active is marked `superseded`, and its date range now ends the day before the new version starts.
- **Add block**, **Activate** and **Remove** disappear: the version can't be changed or deleted from now on.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "the RoC author cannot activate their own version — a second staff member must review and activate" | You created this draft. | Ask another manager or admin to activate it. |
| "the version has no coverage blocks — nothing to activate" | The draft has no blocks. | Add the blocks first. |
| "block dow={day} {time}: resident shares sum to {sum} — they must sum to 1" | A block's shares don't add up to 1. The day is a number: 0 is Sunday, 1 is Monday, through to 6 for Saturday. The time is the block's start. | Remove that block and add it again with shares that add up to 1. |
| "block dow={day} {time}: share participant {participant} is not a resident of the house on {date}" | A block shares to someone who didn't live in the house on the effective date. This often happens with blocks copied from an older version. | Remove that block and add it again, or check the resident's move-in and move-out dates. |
| "only a draft can be activated (this version is {status})" | Someone already activated this version, or it was replaced. | Reload the page. |

If the draft's effective date isn't later than the active version's effective date, the database refuses
the activation with its own message about a check constraint. Start a new draft with a later
**Effective from** date.

### Rules behind it
- The person who created a draft can never activate it. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"if v.created_by is not null and v.created_by = v_uid then"`
- Shares are checked against the residents living in the house on the effective date. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"and r.move_in_date <= v.effective_from"`
- Activation marks the old active version superseded and ends it the day before. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"set status = 'superseded',"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"effective_to = v.effective_from - 1,"`
- An activated version is never edited or deleted. — *Source:* `supabase/migrations/20260907150000_phaseD1_sil_domain.sql` · `"an activated RoC version is claiming history — it is never deleted"`
- Each activation is written to the audit log. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"values (v.tenant_id, v_uid, 'roc_version_activated', 'sil_roc_versions', _version,"`

### Related
- [Start a new Roster of Care version](#start-a-new-roster-of-care-version)
- [Run a reconciliation for a house](#run-a-reconciliation-for-a-house)

## Record a resident's absence

### What it's for
Record the dates a resident is away from the house, for example in hospital, and whether their share
should be claimed as irregular SIL supports (IRSS) or written off.

### Who can do this
- Company admins, managers and platform admins, on the `/sil` page.

### Before you start
- The resident is recorded in the house with no move-out date. **Resident** lists only those residents.
- Check whether the resident's service agreement allows IRSS to be claimed while they're away.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click the house in the **Houses** list.
3. In the **Reconcile & claim** card, click **Record absence**.
4. In **Resident**, choose the resident.
5. Set the first and last days of the absence in **From** and **To**.
6. In **Treatment**, keep **Claim as IRSS (irregular SIL supports)**, or choose **Write off the share**.
7. Tick **The service agreement permits IRSS claiming during absence** only if the agreement allows it.
8. If you want, type the reason in **Reason**.
9. Click **Record**.

### What you see after
- "Absence recorded — re-run the reconciliation to apply it" — the form closes and the absence is listed in the **Reconcile & claim** card, marked IRSS or write-off.
- The card lists the 10 most recent absences for the house.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Resident and both dates are required" | **Resident**, **From** or **To** is empty. | Fill in all three, then click **Record** again. |

If **To** is before **From**, the database refuses the absence and shows its own message. Correct the
dates and click **Record** again.

### Rules behind it
- A share is claimed as IRSS only when the treatment is IRSS and the service agreement box is ticked. Otherwise it is written off. — *Source:* `src/lib/sil-reconcile.ts` · `"if (ab.treatment === "irss" && ab.agreement_permits_irss) {"`
- An absent resident's share is never moved to the other residents. — *Source:* `src/components/sil/SilReconcilePanel.tsx` · `"It is never redistributed to the other residents."`
- The last day can't be before the first day. — *Source:* `supabase/migrations/20260907190000_phaseD3_sil_reconciliation.sql` · `"check (to_date >= from_date)"`
- An absence changes only support that was actually given in the house: those hours become IRSS or written off. — *Source:* `src/lib/sil-reconcile.ts` · `"if (baseKind === "delivered") {"`

### Not available
> Because nothing in ProtectorCare records the support given in a house, an absence doesn't change what a reconciliation shows yet. You can't edit or delete an absence on this page either. (NEW-staff-admin-operations-82)

### Related
- [Run a reconciliation for a house](#run-a-reconciliation-for-a-house)

## Run a reconciliation for a house

### What it's for
Compare a period against the house's Roster of Care and see the hours and dollars for each outcome, per
resident. You can save the result for review.

### Who can do this
- Company admins, managers and platform admins, on the `/sil` page.

### Before you start
- The house has an active Roster of Care version that covers the period.
- The period runs from **From** to **To**. They start on the last full Monday-to-Sunday week.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Care Operations** → **SIL Homes & Roster of Care** |
| Manager | Sidebar → **Care modules** → **SIL Homes & Roster of Care** |

Page: `/sil`

### Steps
1. Open **SIL Homes & Roster of Care** from the sidebar. `→ /sil`
2. Click the house in the **Houses** list.
3. In the **Reconcile & claim** card, check the dates in **From** and **To**.
4. Click **Run reconciliation**.
5. Read the totals and the table.
6. To keep the result, click **Save for review**.

### What you see after
- The totals line shows **Claimable**, **IRSS portion**, **Gaps** (hours and dollars foregone), **Written off**, **Extra hours** and **Sleepover nights**.
- The table has one row per outcome (**Delivered**, **Gap**, **Extra (review)**, **Absence → IRSS**, **Absence → write-off**, **Sleepover** or **Sleepover active**) with **Hours**, **Amount** and the amount **Per resident**.
- "Reconciliation saved for review" — the run is listed under **Saved runs** with the status `review`. The list shows the house's 8 most recent runs.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{days} day(s) in the period have NO active RoC version — nothing can be claimed for them." | No active version covers those days. The red line "No active RoC on: {dates}" lists them. | Activate a version that covers the days, then run the reconciliation again. |
| "Nothing to reconcile — no RoC blocks or coverage in this period." | The active version has no blocks on the days in the period. | Check the dates and the house's Roster of Care. |

**Save for review** appears only after a run that produced at least one line.

### Rules behind it
- A reconciliation reads only the house's active version. — *Source:* `src/lib/sil-claims.ts` · `".eq("house_id", houseId).eq("status", "active")"`
- Support counts only from completed coverage records for the house, and nothing in ProtectorCare creates those records. — *Source:* `src/lib/sil-reconcile.ts` · `"(c) => c.shift_date === date && c.status === "completed","` ; `supabase/migrations/20261029150000_cross_tenant_write_ties.sql` · `"'public.sil_coverage_shifts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'"`
- Hours are split into rate windows: weekday daytime from 6 am to 8 pm, evening from 8 pm to midnight, night from midnight to 6 am, and whole days for Saturday, Sunday and public holidays. — *Source:* `src/lib/sil-reconcile.ts` · `"[06:00, 20:00), evening [20:00, 24:00), night [00:00, 06:00); Saturday /"`
- Public holidays are those of the state or territory of your organisation's time zone. — *Source:* `src/lib/sil-claims.ts` · `"jurisdictionFromTimezone("`
- Prices come from your price list for the SIL items, using rows effective on or before the period's last day. An item with no price uses the built-in rate. — *Source:* `src/lib/sil-claims.ts` · `".lte("effective_from", periodEnd)"` ; `src/lib/sil-reconcile.ts` · `"missing items fall back to the engine constants"`
- **From** and **To** start on the most recent completed Monday-to-Sunday week. — *Source:* `src/components/sil/SilReconcilePanel.tsx` · `"// most recent COMPLETED Mon–Sun week"`
- If a run's lines can't be saved, the whole run is removed, so a saved run is never half-written. — *Source:* `src/lib/sil-claims.ts` · `"await dbUntyped.from("sil_reconciliations").delete().eq("id", recon.id);"`

### Not available
> Nothing in ProtectorCare records the support workers give in a house, so every hour in the Roster of Care shows as **Gap** and **Claimable** stays at $0. **Generate claims** on a saved run then says "No claimable lines in this run." (NEW-staff-admin-operations-82)

> Days covered by a superseded version count as having no active version, so reconciling a period from before the current version started shows those days as unclaimable. (NEW-staff-admin-operations-85)

### Related
- [Record a resident's absence](#record-a-residents-absence)
- [Activate a Roster of Care version](#activate-a-roster-of-care-version)
- Guide `add-prices` (setting your price list)
