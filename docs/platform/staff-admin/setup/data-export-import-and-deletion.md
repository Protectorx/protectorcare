---
title: Data export, import and deletion
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: [data-migration]
routes: [/data-exchange, /data-recycle, /data-migration, /settings?tab=danger]
sources:
  - src/App.tsx
  - src/pages/DataExchange.tsx
  - src/lib/data-exchange.ts
  - src/components/admin/AIDataAssistants.tsx
  - src/pages/DataRecycle.tsx
  - src/lib/billing-week.ts
  - src/pages/DataMigration.tsx
  - src/lib/migration-samples.ts
  - src/components/data-migration/ShiftsImport.tsx
  - src/lib/shift-import.ts
  - src/components/admin/DeleteOrganisationWizard.tsx
  - src/components/admin/DeletionRecoveryBanner.tsx
  - src/components/admin/GlobalControlWizard.tsx
  - src/components/AppSidebar.tsx
  - src/components/AccountMenu.tsx
  - src/pages/Settings.tsx
  - src/components/ProtectedRoute.tsx
  - src/components/TrialGate.tsx
  - src/lib/trial.ts
  - src/pages/SubscriptionSettings.tsx
  - src/pages/Enterprise.tsx
  - src/lib/modules.ts
  - src/lib/module-tiers.ts
  - src/lib/module-action.ts
  - src/components/client-management/ClientsTab.tsx
  - docs/business-rules.md
  - supabase/migrations/20261002060300_shift_import.sql
  - supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql
  - supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql
  - supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql
  - supabase/migrations/20260907160000_phaseD2_sil_module_entitlement.sql
  - supabase/migrations/20260414151327_0ab50017-1419-416b-b59b-0f202e2fed59.sql
  - supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql
covers: [export-import-data, restore-deleted-record, bulk-migration, delete-organisation]
gaps: [GAP-007, GAP-011, GAP-013, NEW-staff-admin-setup-91, NEW-staff-admin-setup-92, NEW-staff-admin-setup-93, NEW-staff-admin-setup-94, NEW-staff-admin-setup-96]
status: current
last_verified: 444becf
---

# Data export, import and deletion

These pages let a company admin take data out of ProtectorCare, bring data in, get back records that
were deleted, and close the organisation. Data Exchange exports one module's records to a file, or
imports a file into one module. The Data Recycle Bin restores deleted records or removes them for good.
Data Migration, on the Enterprise plan, bulk-imports clients, workers, invoices and future shifts from
CSV files with checks before anything is saved. The Danger Zone in Settings starts deleting the
organisation, with a 30-day grace period during which an admin can restore it. What happens to the
organisation's data when that grace period ends isn't settled, so don't plan around a date for
archiving or removal (GAP-013). All of these pages are for company admins and platform admins only.
While the workspace shows **Activate your subscription**, none of them open, so export your data
while the subscription is active.

## Export or import a module's data

### What it's for
Download one module's records as a CSV, Excel, JSON or XML file, or add records to a module from a file, with a preview before anything is saved.
Use it for a backup, to move data to another system, or before you delete the organisation.

### Who can do this
- Company admins and platform admins. The page admits only these roles. A manager who clicks a **Data** card in the Control Wizard is sent back to their home page.

### Before you start
- For an import, have a CSV, JSON or XML file whose column headings are the column names the page lists for that module.
- An import only adds records. Importing the same file twice creates every record twice.
- Save a spreadsheet as CSV before you import it. In a CSV file, a value that contains a comma, such as an address, moves the columns after it.

### Where
| You are | How to get there |
|---|---|
| Company admin | **Control Wizard** (the button at the top right, left of the notification bell) → **Data** → **Export Data** or **AI Import Assistant** |
| Platform admin | Same as a company admin |
| Manager | This page doesn't open for managers. Ask a company admin. |

Page: `/data-exchange`

### Steps
1. Click the Control Wizard icon (two sliders) at the top right of the page, to the left of the notification bell.
2. Click **Data**, then **Export Data**. `→ /data-exchange`
3. Under the assistant panel at the top of the page, choose the **Module**, for example **Clients** or **Employees**.
4. Choose the **Format**: **CSV**, **Excel (.xls)**, **JSON** or **XML**.
5. To export, open the **Export** tab under **Module** and **Format**, and click the button under **Columns included:**. The button names the format you chose.
6. To import, open the **Import** tab, click **Select File** and choose your file.
7. Check the preview of the first 10 rows, then click **Confirm Import**.

### What you see after
- "Exported {module} as {format}" — the file downloads to your computer, named after the module and today's date.
- "Parsed {count} records from {file}. Review preview then confirm import." — the file was read and nothing has been saved yet. The first 10 rows show in a table.
- "Successfully imported {count} records into {module}" — every row was saved. The line "{count} records imported successfully" stays under **Confirm Import**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No organisation loaded" | Your organisation's details haven't finished loading. | Reload the page or sign in again, then try again. |
| "Export failed: {reason}" | The records couldn't be read. | Try again. If it keeps happening, contact ProtectorCare support. |
| "Parse error: {reason}" | The file couldn't be read as the format its file name says. A JSON file must hold a list of records. | Check the file, or save it as CSV and choose it again. |
| "Imported {count} records with {errors} errors" | Some rows were saved and some weren't. Rows are saved in batches of 100, and a refused batch saves none of its rows. | Read the lines under **Confirm Import**. Fix only those rows and import just them, so the saved rows aren't added twice. |
| "Rows {from}-{to}: {reason}" | The database refused this batch of rows. The reason comes from the database. | Fix those rows, for example a value in the wrong format, and import only them again. |
| "Export of {dataset} as {format} initiated." | You used the **Export Assistant** in the assistant panel at the top of the page. It shows this message but creates no file. | Use the **Export** tab under **Module** and **Format**. |
| "Previewed {file} ({count} rows shown). Choose the same file in Data Exchange to validate and import it into {target}." | You clicked **Continue in Data Exchange** in the **AI Import Assistant** at the top of the page. It only previews a file, and nothing was imported. | Open the **Import** tab under **Module** and **Format**, and click **Select File**. |

### Rules behind it
- Only company admins and platform admins can open the page. — *Source:* `src/App.tsx` · `"<Route path="/data-exchange" element={<ModuleRoute roles={["platform_admin", "company_admin"]}>"`
- An export holds at most 10,000 records, only your organisation's, and only the columns listed under Columns included. — *Source:* `src/lib/data-exchange.ts` · `".eq("tenant_id", tenantId)"` ; `src/lib/data-exchange.ts` · `".limit(10000);"`
- The Excel option makes a tab-separated text file with an .xls name, which Excel opens. It is not a full Excel workbook. — *Source:* `src/lib/data-exchange.ts` · `"this gives tab-separated for Excel"`
- An import reads CSV, JSON (a list of records) and XML (one record element per record). Excel files are read as comma-separated text, so save a spreadsheet as CSV before you import it. — *Source:* `src/lib/data-exchange.ts` · `"return parseCsv(text);"` ; `src/lib/data-exchange.ts` · `"doc.querySelectorAll("record")"`
- A CSV import splits each line at every comma and doesn't read quoted values, so a value that contains a comma (an address, for example) moves the columns after it. — *Source:* `src/lib/data-exchange.ts` · `"const values = line.split(",")"`
- Only the module's listed columns are kept, and empty cells are left out. Column headings must be the exact column names. — *Source:* `src/lib/data-exchange.ts` · `"Filter to only valid columns and add tenant_id"`
- An import always adds new records with your own permissions. It never matches or updates existing records. — *Source:* `src/lib/data-exchange.ts` · `"await supabase.from(mod.table as any).insert(chunk as any);"`
- Rows are saved in batches of 100. — *Source:* `src/lib/data-exchange.ts` · `"const chunkSize = 100;"`
- The assistant panel at the top of the page (tabs AI Import, Export and Migration) doesn't save or download anything: its import tab only previews a file, and its export tab only shows a message. — *Source:* `src/components/admin/AIDataAssistants.tsx` · `"Nothing is written from this screen."` ; `src/components/admin/AIDataAssistants.tsx` · `"initiated."`
- While the workspace is locked by an expired trial or unpaid subscription, only the Subscription and MFA pages open. — *Source:* `src/lib/trial.ts` · `"TRIAL_EXPIRED_ALLOWED_PATHS = ["/settings/subscription", "/mfa"]"`

### Not available
> **Export** in the assistant panel at the top of the page (the **Export Assistant**) shows "Export of {dataset} as {format} initiated." but no file is made. Export from the **Export** tab under **Module** and **Format** instead. (NEW-staff-admin-setup-91)

### Related
- [Bulk-import clients, workers or invoices from a CSV file](#bulk-import-clients-workers-or-invoices-from-a-csv-file)
- [Delete your organisation (and undo it in 30 days)](#delete-your-organisation-and-undo-it-in-30-days)

### Help guide
```help-guide
id: export-import-data
version: 1
keywords: [export, import, backup, csv, excel, spreadsheet, download data, json, xml]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /data-exchange
```

## Restore something you deleted

### What it's for
Get back a record that someone deleted, such as an invoice, an employee or a contact.
Many records aren't removed straight away when someone deletes them. They are marked as deleted and kept, and the Data Recycle Bin lists them so an admin can put them back.
The bin lists contacts, deals, partners, products, sales orders, invoices, projects, employees, events, campaigns, blog posts, articles and courses. Deleted clients and purchase orders are kept too, but the bin doesn't list them, so they can't be restored here. Contact ProtectorCare support about those.

### Who can do this
- Company admins and platform admins. The page admits only these roles, and a restore only goes through when your login may change that record.

### Before you start
- The bin shows the 50 most recently deleted records of each kind. An older deletion may not be listed.

### Where
| You are | How to get there |
|---|---|
| Company admin | **Control Wizard** (top right, left of the notification bell) → **Data** → **Archive Overview** |
| Platform admin | Same as a company admin |
| Manager | This page doesn't open for managers. Ask a company admin. |

Page: `/data-recycle`

### Steps
1. Click the Control Wizard icon (two sliders) at the top right of the page, to the left of the notification bell.
2. Click **Data**, then **Archive Overview**. `→ /data-recycle`
3. Find the record by its **Type**, **Name** and **Deleted At**.
4. Click **Restore** on its row.

### What you see after
- "Record restored" — the record is back in its module and leaves the list.
- **Deleted Records** shows how many deleted records are listed now.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing was restored." | Nothing changed. Someone restored or removed the record in the meantime, or your login can't change it. The list has refreshed. | Check whether the record is back in its module. If it's still in the bin, contact ProtectorCare support. |
| "Invoice not restored: these visits must be signed again first." | Some subcontractor visits on the invoice no longer have both sign-offs covering their line. Nothing changed. | Get both sign-offs again in Subcontractor Claims. Each visit is then billed on a new invoice line by itself. |
| "Invoice not restored: one of its visits has been billed since." | A visit on this invoice was billed on another invoice after this one was deleted. Restoring it would bill the visit twice. | Leave this invoice deleted. The visit is already billed. |
| "Invoice not restored: the participant already has a draft invoice for that week." | A new draft invoice was started for that participant and week after this one was deleted. | Use the newer draft invoice. |
| "Restore failed: {reason}" | The restore was refused for another reason. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- A restore is reported only when the server confirms it changed the record. — *Source:* `src/pages/DataRecycle.tsx` · `"if (!Array.isArray(data) || data.length === 0) throw new NothingRestored();"`
- Restoring a deleted invoice never bills a visit that lacks its sign-offs. If any visit fails the check, nothing changes. — *Source:* `docs/business-rules.md` · `"Restoring a deleted invoice (Data Recycle) never bills an unsigned visit"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Re-sign these visits first, then bill them again: %."`
- The bin reads the 50 most recently deleted records of each kind it lists. — *Source:* `src/pages/DataRecycle.tsx` · `".limit(50);"`
- Clients are kept as deleted when someone deletes them, but clients aren't one of the kinds the bin lists. — *Source:* `src/components/client-management/ClientsTab.tsx` · `"await softDeleteMutation("clients", id,"` ; `src/pages/DataRecycle.tsx` · `"const SOFT_DELETE_TABLES = ["`
- Only company admins and platform admins can open the page. — *Source:* `src/App.tsx` · `"<Route path="/data-recycle" element={<ModuleRoute roles={["platform_admin", "company_admin"]}>"`

### Not available
> On the Enterprise page, the **Soft-Delete & Archive** tab says "Records soft-deleted across modules. These can be restored by admins." but it has no restore button. Restore records from the Data Recycle Bin instead. (GAP-007)

### Related
- [Permanently delete a record in the recycle bin](#permanently-delete-a-record-in-the-recycle-bin)

### Help guide
```help-guide
id: restore-deleted-record
version: 1
keywords: [restore, undo delete, recycle bin, deleted, recover, undelete, archive]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /data-recycle
```

## Permanently delete a record in the recycle bin

### What it's for
Remove a deleted record for good, so that no one can restore it.

### Who can do this
- Company admins and platform admins. The page admits only these roles.

### Before you start
- Be sure. A purged record can't be brought back in ProtectorCare.

### Where
| You are | How to get there |
|---|---|
| Company admin | **Control Wizard** (top right, left of the notification bell) → **Data** → **Archive Overview** |
| Platform admin | Same as a company admin |
| Manager | This page doesn't open for managers. Ask a company admin. |

Page: `/data-recycle`

### Steps
1. Click the Control Wizard icon (two sliders) at the top right of the page, to the left of the notification bell.
2. Click **Data**, then **Archive Overview**. `→ /data-recycle`
3. Find the record by its **Type**, **Name** and **Deleted At**.
4. Click **Purge** on its row.
5. In **Permanently delete this record?**, click **Purge**.

### What you see after
- "Record permanently deleted" — the list refreshes without the record. If the record is still listed after the refresh, it wasn't removed (NEW-staff-admin-setup-96).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Delete failed: {reason}" | The database refused to remove the record. The reason after the colon comes from the database. | Leave the record in the bin, or contact ProtectorCare support. |

### Rules behind it
- Purge removes the record from the database. Unlike Restore, it doesn't check that a record was actually removed before it shows the success message. — *Source:* `src/pages/DataRecycle.tsx` · `"await migrateMutation(table, "delete", {}, { id });"`
- The removal is written to your organisation's audit log. — *Source:* `src/lib/module-action.ts` · `"logAuditAction(tenantId, userId, action, entityType, entityId, null, ctx?.entityData);"`

### Related
- [Restore something you deleted](#restore-something-you-deleted)
- [See what changed in your organisation](users-and-roles.md#see-what-changed-in-your-organisation)

## Bulk-import clients, workers or invoices from a CSV file

### What it's for
Bring your existing clients, workers or invoices into ProtectorCare from a CSV file, with duplicate checks and a preview before you import.
It is part of the Data Migration module, which comes with the Enterprise plan. Future shifts have their own importer on the same page.

### Who can do this
- Company admins and platform admins, when the Data Migration module is switched on. The page and its sidebar link are for these roles only.

### Before you start
- Your organisation is on the Enterprise plan and the **Data Migration** module is switched on.
- Your data is in a CSV file with a heading row.
- For invoices, rows that name a client aren't saved at the moment.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Platform** → **Data Migration**, or **Control Wizard** → **Data** → **Data Migration** |
| Platform admin | Same as a company admin |
| Manager | This page doesn't open for managers. Ask a company admin. |

Page: `/data-migration`

### Steps
1. In the sidebar, under **Platform**, click **Data Migration**. `→ /data-migration`
2. Open the tab for what you're importing: **Clients / Participants**, **Workers / Employees** or **Invoices**.
3. Click **Download sample CSV** to get a template with the column headings.
4. Replace every row under the headings with your own data, including the row marked "EXAMPLE — DELETE BEFORE UPLOAD" and the sample rows under it.
5. Click **Select CSV File** and choose your file.
6. Under **Column Mapping**, check that each **CSV Column** has the right field in **Maps To**. Choose **— Skip —** for a column you don't want.
7. Click **Validate & preview**.
8. In **Import preview**, check the counts and the rows marked **Error**.
9. If some records already exist, choose **Skip duplicates** or **Update existing records**.
10. Click **Import**.

### What you see after
- "Imported {count} new {type}" — new records were added. "Updated {count} existing records" also appears if you chose to update existing ones.
- **Import complete** shows how many records were added, updated, skipped and failed. **Download Error Report** gives a CSV of each failed row and its reason, and **Import More** starts again.
- The import is recorded in your organisation's audit log. Importing workers creates their staff records only. It doesn't invite anyone to the phone app.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Could not parse CSV" | ProtectorCare couldn't find a heading row in the file. | Check that the file is a CSV with column headings in the first row. |
| "{field} is required." | A required column is empty in that row, or isn't mapped. Required fields are marked with * in **Maps To**. | Fill in the value, or map the column, then click **Validate & preview** again. |
| “NDIS number must be 9 digits starting with 43 (got "{value}", which is {length} characters).” | The NDIS number in that row isn't 9 digits starting with 43. | Correct the number in your file and upload it again. |
| “{field} isn't a valid date. Use DD/MM/YYYY format (got "{value}").” | A date isn't written as day/month/year. | Write the date as DD/MM/YYYY. |
| “Client "{name}" not found — create it first or fix the name.” | An invoice names a client that isn't in ProtectorCare. | Add the client first, or correct the name in the file. |
| “Multiple clients named "{name}" — please rename them or use a unique identifier.” | More than one client has that name, so the invoice can't be matched. | Give the clients different names, then import again. |
| "{count} rows failed — download error report below" | Some rows had errors or were refused when saved. The other rows were added, updated or skipped as the counts show. | Click **Download Error Report**, fix those rows, and import only them. |
| "A record with this unique identifier already exists." | This reason in the error report means the database already holds a record with that number or ID. | Remove the row, or choose **Update existing records** if it matches a record you want to change. |

### Rules behind it
- The page needs the Data Migration module, which is part of the Enterprise plan, and admits only company admins and platform admins. — *Source:* `src/App.tsx` · `"<Route path="/data-migration" element={<ModuleRoute moduleId="data-migration" roles={["platform_admin", "company_admin"]}>"` ; `supabase/migrations/20260907160000_phaseD2_sil_module_entitlement.sql` · `"'enterprise','data-migration'"`
- An existing record is found by NDIS number for clients, email for workers and invoice number for invoices, and otherwise by the external ID column. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"lower(email) = lower(_candidate->>'email')"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"'SELECT id FROM public.%I WHERE tenant_id = $1 AND external_id = $2 LIMIT 1'"`
- Rows are saved one at a time. A row with an error is never saved, and a failed row doesn't stop the others, so an import can be partly done. — *Source:* `src/pages/DataMigration.tsx` · `"for (const row of preview) {"`
- Update existing records writes every field that has a value in your file, plus the defaults a new record gets: a worker is made active, a client's status and a worker's department are set unless the file gives them, and an invoice gets no tax and draft status unless the file gives one. — *Source:* `src/pages/DataMigration.tsx` · `"if (!v) return;"` ; `src/pages/DataMigration.tsx` · `"if (row.duplicate && duplicateAction === "update") {"`
- For an invoice row that names a client, the importer stores the matched client in a client_id field. — *Source:* `src/pages/DataMigration.tsx` · `"if (row.resolvedClientId) record.client_id = row.resolvedClientId;"`
- New clients are saved as active. New workers are saved as active, in the Care department unless the file gives one. New invoices are saved as drafts with no tax, and the subtotal set to the total. — *Source:* `src/pages/DataMigration.tsx` · `"record.department = record.department || "Care";"` ; `src/pages/DataMigration.tsx` · `"record.tax_amount = 0;"`
- The template's example row and its sample rows are ordinary rows. For clients and workers they pass the checks and are imported if you leave them in. — *Source:* `src/lib/migration-samples.ts` · `"EXAMPLE — DELETE BEFORE UPLOAD"` ; `src/pages/DataMigration.tsx` · `"requiredFields: ["name"],"`
- An NDIS number must be nine digits starting with 43, the same rule the claim file uses. — *Source:* `src/lib/migration-samples.ts` · `"NINE digits starting with 43"`
- Each import writes one audit-log entry with its counts. — *Source:* `src/pages/DataMigration.tsx` · `"logAuditAction(tenant.id, user.id, "data_import", entityType"`

### Not available
> **Update existing records** says "Overwrite fields with values from the CSV. Fields not in the CSV stay as they are." Some fields change anyway. An update makes every matched worker active, sets a worker's department to Care and a client's status to active when your file has no value for them, and sets an invoice's tax to 0 and its status to draft unless your file gives a status. Include those columns in your file, or change those records by hand. (NEW-staff-admin-setup-92)

> Invoice rows that name a client pass **Validate & preview**, but aren't saved: the importer tries to store the matched client in a field that invoices don't have, so each of those rows fails and its reason is in the error report. Invoice rows with no client are saved as drafts that aren't linked to any client. Contact ProtectorCare support before you import invoices. (NEW-staff-admin-setup-93)

### Related
- Guide `bulk-import-shifts` · [Bulk-import your future roster from a CSV file](#bulk-import-your-future-roster-from-a-csv-file)
- [Switch a module on or off](modules-and-care-segments.md#switch-a-module-on-or-off)
- [Export or import a module's data](#export-or-import-a-modules-data)

### Help guide
```help-guide
id: bulk-import-csv
version: 1
keywords: [migration, bulk import, csv, move from another system, import clients, import workers, import invoices, template]
roles: [platform_admin, company_admin]
modules: [data-migration]
surface: desktop
route: /data-migration
```

## Bulk-import your future roster from a CSV file

### What it's for
Add future rostered shifts to the roster from a CSV file. Every row is checked on the server before anything is saved.
The clients and workers must already be in ProtectorCare. Completed or past shifts can't be imported.

### Who can do this
- Company admins and platform admins, when the Data Migration module is switched on. The server also refuses anyone who isn't staff of your organisation, and auditors.

### Before you start
- The clients and workers in your file are already in ProtectorCare, and the workers are active.
- Every scheduled shift is today or later, and no more than two years away.
- The file has at most 2,000 rows.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Platform** → **Data Migration** → **Shifts** tab, or **Control Wizard** → **Data** → **Data Migration** |
| Platform admin | Same as a company admin |
| Manager | This page doesn't open for managers. Ask a company admin. |

Page: `/data-migration` · Tab: **Shifts**

### Steps
1. In the sidebar, under **Platform**, click **Data Migration**. `→ /data-migration`
2. Open the **Shifts** tab.
3. Click **Select CSV File** and choose your file. **Download sample CSV** gives a template first if you need one.
4. Under **Column mapping**, choose the column in your file for each field. **Client**, **Worker**, **Date**, **Start time** and **End time** are required. Choose **— Not in file —** for a field your file doesn't have.
5. Click **Check every row**.
6. In **Dry run — nothing has been imported yet**, read the errors on any row marked **Error**. Click **Error report** to download them.
7. Click the import button under the rows. It imports every row when all are **Ready to import**, or only the ready rows when some have errors.

### What you see after
- "Imported {count} shifts" — the shifts are saved.
- **Import complete** says "{count} shifts added to the roster. The import is recorded in the audit log." Click **Import more** to import another file.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Could not read that CSV" | ProtectorCare couldn't find a heading row in the file. | Check that the file is a CSV with column headings in the first row. |
| "That file has more than 2,000 rows — split it and import each part." | The file is over the 2,000-row limit. | Split it into smaller files and import each one. |
| "The file has no shifts to import." | No rows were sent. | Check that the file has rows under its heading row. |
| “Client "{client}" not found — import or create the client first, or use their NDIS number or external ID.” | No client in your organisation matches that row. | Add the client first, or use their NDIS number or external ID in the file. |
| “Worker "{worker}" not found — import the worker first, or use their email or external ID.” | No worker in your organisation matches that row. | Add the worker first, or use their email or external ID in the file. |
| “{count} clients match "{client}" — use their NDIS number or external ID.” | More than one client has that name. | Use the client's NDIS number or external ID in the file. |
| “Worker "{worker}" is inactive.” | The worker on that row is marked inactive. | Make the worker active, or change the row. |
| "{worker} already has a shift then ({date} {start}–{end})." | The worker is already rostered at that time. | Change the row, or move the existing shift. |
| "Overlaps row {row} for the same {client or worker}." | Two rows in the file overlap for the same client or worker. | Fix one of the two rows. |
| "The date is more than two years away." | The shift date is more than two years after today. | Correct the date, or leave the shift out. |
| "Nothing was imported — some rows no longer pass. Review the errors below." | Something changed between the check and the import, for example a shift was rostered meanwhile. Nothing was saved. | Read the errors, fix the file, and check it again. |

### Rules behind it
- The check writes nothing. When you import, every check runs again, and either all the rows sent are saved or none are. — *Source:* `supabase/migrations/20261002060300_shift_import.sql` · `"re-runs every check; if any row has an error nothing is written"`
- Each row names a client by external ID, NDIS number or exact name, and a worker by email, external ID or exact full name. — *Source:* `supabase/migrations/20261002060300_shift_import.sql` · `"each row names a client (external ID, NDIS number or exact name)"`
- A scheduled shift can't be before today or more than two years ahead. Past shifts aren't importable, because saving a completed shift would work out pay and use plan funding. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"if v_date < v_today then"` ; `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"elsif v_date > v_today + 730 then"` ; `supabase/migrations/20261002060300_shift_import.sql` · `"Completed / historical shifts are NOT importable"`
- Every row is also tried against the roster's own rules, such as client double-booking and worker screening, without saving it. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"pass 4: every database rule, by a trial insert that is always rolled back"`
- A file can have at most 2,000 rows. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"if v_total > 2000 then"`
- Importing only the ready rows sends just those rows to be checked and saved. — *Source:* `src/components/data-migration/ShiftsImport.tsx` · `"const input = onlyValid ? preview.input.filter((r) => okRows.has(r.row)) : preview.input;"`
- An end time before the start time means an overnight shift. With no programme in the file, the shift takes the client's programme. — *Source:* `src/lib/shift-import.ts` · `"before start = overnight"` ; `src/lib/shift-import.ts` · `"ndis or aged_care (default: the client's)"`
- A completed import writes one audit-log entry. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"values (v_tenant, v_uid, 'data_import', 'client_shifts', null,"`

### Related
- Guide `bulk-import-csv` · [Bulk-import clients, workers or invoices from a CSV file](#bulk-import-clients-workers-or-invoices-from-a-csv-file)

### Help guide
```help-guide
id: bulk-import-shifts
version: 1
keywords: [import shifts, shifts csv, roster csv, import roster, bulk shifts, upload roster, future shifts, migration]
roles: [platform_admin, company_admin]
modules: [data-migration]
surface: desktop
route: /data-migration
```

## Delete your organisation (and undo it in 30 days)

### What it's for
Start deleting your organisation from ProtectorCare, with a 30-day grace period in which a company admin can restore it.
Use it when your organisation is leaving the platform.

### Who can do this
- Company admins. The Danger Zone tab is shown to company admins and platform admins, but the deletion request is accepted only from a company admin of this organisation.

### Before you start
- You know the password you sign in with. The wizard checks it by signing you in again.
- Export anything you want to keep first, in Data Exchange. **Export Data** in the wizard opens Data Exchange and ends the wizard, so you start again afterwards.
- Deleting doesn't cancel your subscription. Cancel that separately on the Subscription page.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Danger Zone** tab, or **Control Wizard** → **Exit** → **Delete Organisation**, then the **Danger Zone** tab |
| Manager | The Danger Zone tab isn't shown to managers. Ask a company admin. |

Page: `/settings?tab=danger` · Tab: **Danger Zone** (`?tab=danger`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Danger Zone** tab. `→ /settings?tab=danger`
3. Click **Begin Deletion Process**.
4. Type your password in **Account Password** and click **Verify Password**.
5. Check the record counts, type your organisation's name exactly in **Organisation Name**, and click **Confirm Name**.
6. Click **Skip and Continue**.
7. Read **Final Confirmation — Irreversible Action**, then click **Delete Organisation**.

### What you see after
- "Organisation marked for deletion. 30-day grace period has started." — the request is saved and the organisation is marked as pending deletion.
- After you reload the page, company admins and platform admins see a red banner on every page: "Your account is scheduled for deletion. You have {days left} to restore it before it is archived."
- Everything else keeps working during the grace period. Your team can still sign in, and the subscription keeps running.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Password verification failed" | The password is wrong. | Type the password you sign in with. If you've forgotten it, reset it from the sign-in page first. |
| "Verification error" | The password check couldn't run. | Check your connection and try again. |
| "Failed to process deletion request" | The deletion request couldn't be saved. You may see the server's own reason instead of this text. | Check that you hold the company admin role, then try again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- **Verify Password** signs in again with your email and the password you typed. — *Source:* `src/components/admin/DeleteOrganisationWizard.tsx` · `"supabase.auth.signInWithPassword({"`
- **Confirm Name** stays greyed out until the name you type matches the organisation's name exactly. Capitals count, and spaces at either end are ignored. — *Source:* `src/components/admin/DeleteOrganisationWizard.tsx` · `"disabled={orgNameInput.trim() !== tenant?.name}"`
- The record counts cover nine areas (such as clients, care plans, shifts, incidents, employees and invoices) and list only the areas that have records. — *Source:* `src/components/admin/DeleteOrganisationWizard.tsx` · `"if (!cancelled) setImpact(rows.filter((r) => r.count > 0));"`
- The grace period ends 30 days after you confirm. — *Source:* `src/components/admin/DeleteOrganisationWizard.tsx` · `"30 * 24 * 60 * 60 * 1000"`
- Only a company admin of this organisation can save a deletion request. — *Source:* `supabase/migrations/20260414151327_0ab50017-1419-416b-b59b-0f202e2fed59.sql` · `"Admins can create deletion requests"` ; `supabase/migrations/20260414151327_0ab50017-1419-416b-b59b-0f202e2fed59.sql` · `"public.has_role(auth.uid(), 'company_admin')"`
- Deleting saves the request and marks the organisation as pending deletion. It doesn't cancel the subscription or sign anyone out. — *Source:* `src/components/admin/DeleteOrganisationWizard.tsx` · `"await insertMutation("org_deletion_requests", {"` ; `src/components/admin/DeleteOrganisationWizard.tsx` · `"org_status: "pending_deletion","`
- **Export Data** in the wizard opens Data Exchange, which leaves the wizard. — *Source:* `src/components/admin/DeleteOrganisationWizard.tsx` · `"navigate("/data-exchange");"`
- While the workspace is locked by an expired trial or unpaid subscription, Settings doesn't open, so the Danger Zone can't be reached until the subscription is active. — *Source:* `src/lib/trial.ts` · `"TRIAL_EXPIRED_ALLOWED_PATHS = ["/settings/subscription", "/mfa"]"`

### Not available
> The wizard's wording doesn't match what is built. The record-count box is headed **Records that will be permanently deleted**, while **Final Confirmation — Irreversible Action** says the organisation is archived after the grace period and kept for 5 years. The **Exit** section of the **Control Wizard** also says deleted organisations are retained for 5 years. Nothing in ProtectorCare was found that archives or removes an organisation when the 30 days end. Ask ProtectorCare support what happens to your data after the grace period, and don't rely on a date. (GAP-013)

> **Unsubscribe** in the **Control Wizard**'s **Exit** section opens the email-unsubscribe page. It doesn't cancel your subscription. Cancel on the Subscription page with **Manage billing & cancel**. (GAP-011)

### Related
- [Restore your organisation during the grace period](#restore-your-organisation-during-the-grace-period)
- [Export or import a module's data](#export-or-import-a-modules-data)
- [Update your card, see invoices or cancel](trial-plans-and-billing.md#update-your-card-see-invoices-or-cancel)

### Help guide
```help-guide
id: delete-organisation
version: 1
keywords: [delete organisation, close account, leave, restore account, delete account, cancel deletion, grace period]
roles: [company_admin]
modules: []
surface: desktop
route: /settings?tab=danger
```

## Restore your organisation during the grace period

### What it's for
Cancel a deletion you started, so your organisation goes back to normal.

### Who can do this
- Company admins. Platform admins see the banner too, but only a company admin's restore is saved.

### Before you start
The red deletion banner is showing at the top of the page. It appears only while deletion is pending.

### Where
| You are | How to get there |
|---|---|
| Company admin | The red banner at the top of every back-office page. Its **View Details** button opens `/settings?tab=danger`. |
| Manager | Managers don't see the banner. Ask a company admin. |

Page: any back-office page.

### Steps
1. In the red banner at the top of the page, click **Restore Account**.
2. Wait for the page to reload by itself.

### What you see after
- "Organisation restored successfully. Reload to see changes." — the organisation is active again. The page reloads 1.5 seconds later and the banner is gone.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Failed to restore organisation" | The restore couldn't be saved. You may see the server's own reason instead of this text. | Try again. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- The banner shows only to company admins and platform admins, and only while deletion is pending. — *Source:* `src/components/admin/DeletionRecoveryBanner.tsx` · `"if (!isAdmin || !isPendingDeletion || !tenant) return null;"`
- The days left count down from 30, starting on the day deletion was requested, and never go below 0. — *Source:* `src/components/admin/DeletionRecoveryBanner.tsx` · `"Math.max(0, 30 - Math.floor("`
- Restoring sets the organisation back to active and clears the deletion request date and requester, then reloads the page. — *Source:* `src/components/admin/DeletionRecoveryBanner.tsx` · `"org_status: "active","` ; `src/components/admin/DeletionRecoveryBanner.tsx` · `"setTimeout(() => window.location.reload(), 1500);"`
- Only a company admin of the organisation can change it. — *Source:* `supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql` · `"Company admins can update their tenant"`

### Not available
> The banner counts down to 0 days, but nothing was found that archives or removes the organisation when it reaches 0. Don't rely on restoring after the 30 days. Ask ProtectorCare support if your grace period has run out. (GAP-013)

> A platform admin who isn't a company admin also sees **Restore Account**. Clicking it shows "Organisation restored successfully. Reload to see changes." but nothing changes, and the banner is back after the reload: only a company admin can change the organisation, and a refused change isn't reported as an error. Ask a company admin to restore it. (NEW-staff-admin-setup-94)

### Related
- [Delete your organisation (and undo it in 30 days)](#delete-your-organisation-and-undo-it-in-30-days)
