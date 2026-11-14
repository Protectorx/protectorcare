---
title: Reporting
personas: [staff_admin]
roles: [platform_admin, company_admin, manager]
modules: [reporting]
routes: [/reporting]
sources:
  - src/pages/Reporting.tsx
  - src/components/ReportBuilder.tsx
  - src/lib/report-export.ts
  - src/components/AppSidebar.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/lib/module-tiers.ts
  - src/components/ProtectedRoute.tsx
  - src/components/dashboard/MetricValue.tsx
  - src/App.tsx
  - src/integrations/supabase/types.ts
  - supabase/functions/run-scheduled-reports/index.ts
  - supabase/migrations/20260719280000_report_schedules.sql
  - supabase/migrations/20260719290000_schedule_run_scheduled_reports.sql
  - supabase/migrations/20260312090403_1329bf8f-68b1-4eaa-ae8c-46b2002d1c29.sql
covers: [run-schedule-report]
gaps: [GAP-015, GAP-018, NEW-staff-admin-finance-61, NEW-staff-admin-finance-62, NEW-staff-admin-finance-63, NEW-staff-admin-finance-64, NEW-staff-admin-finance-65, NEW-staff-admin-finance-66, NEW-staff-admin-finance-67]
status: current
last_verified: 444becf
---

# Reporting

Reporting gives managers and admins four headline figures with charts for a period you choose, and a
report builder. The builder turns one kind of record (invoices, staff, expenses and so on) into a table
you can total by group, download, save to run again, and have emailed to people every day, week or
month. The same module also switches on Shift Profitability, which is described in
[Invoicing and payments](invoicing-and-payments.md#see-shift-profitability-by-worker-client-or-service).

> Not available: Reporting has no NDIS, funding or compliance reports, although the module's card on **Apps & modules** describes "NDIS analytics dashboards, compliance reports, and custom report builder". The builder covers invoices, deals, sales orders, employees, products, expenses, leads and helpdesk tickets only. For funding use, see Budget Reports in Client Management. (GAP-018)

## See key figures for a period

### What it's for
See your deal pipeline, invoiced amounts, stock value and task counts for a period, and download each
chart's figures as a CSV file.

### Who can do this
- Company admins, platform admins and managers. The page needs the Reporting module, and its route admits only these roles: employees and viewers are sent to their own home page.

### Before you start
- The **Reporting** module must be switched on for your organisation. It comes with the Growth plan and above.

### Where
| You are | How to get there |
|---|---|
| Company admin, platform admin or manager | Sidebar → **Platform** → **Reporting** |

Page: `/reporting` · The figures are at the top. The tabs below them don't change the page address.

### Steps
1. In the sidebar, open **Platform** → **Reporting**. `→ /reporting`
2. Click **Last 7 days**, **Last 30 days**, **Last 90 days** or **All time**. The page opens on the last 30 days.
3. For other dates, click the date button at the end of that row. It shows the dates in use, or **Custom** after you choose **All time**.
4. In the calendar, click the first day, then the last day.
5. Read **Pipeline Value**, **Total Invoiced**, **Inventory Value** and **Tasks Tracked**.
6. Open the **Pipeline**, **Invoices**, **Inventory** or **Tasks** tab to see that chart. The **Invoices** tab also shows **Paid** and **Overdue** totals.
7. To download a chart's figures, click **Export** on the chart.

### What you see after
- The figures and charts change to the period you picked, except **Inventory Value** and the **Inventory** chart, which always count every product.
- **Pipeline Value**, **Total Invoiced** or **Inventory Value** shows a dash instead of $0 when there is nothing to add up. Hover over it to see why, for example "Not computable — no invoices in this range".
- "Exported" with "{label} data downloaded as CSV." — a CSV file named after the chart and today's date downloads. It holds one row per stage, status or category, not the records themselves.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No deals in this range" | No deal was created in the period you picked. | Pick a longer period, or **All time**. |
| "No invoices in this range" | No invoice was created in the period you picked. | Pick a longer period, or **All time**. |
| "No tasks in this range" | No task was created in the period you picked. | Pick a longer period, or **All time**. |
| "No products recorded yet" | Your organisation has no product records. The period makes no difference here. | Nothing to fix if you don't keep stock in ProtectorCare. |
| "{module} is not switched on" | The Reporting module is off for your organisation. | A company admin switches it on: for company admins and platform admins, **Open Modules** on that screen opens the module list. A manager who clicks it goes back to the dashboard, so ask a company admin (GAP-015). |

### Rules behind it
- The period is matched against the date each deal, invoice or task was created, not its issue or due date. — *Source:* `src/pages/Reporting.tsx` · `"const invoices = rawInvoices.filter((i) => inRange(i.created_at, from, to));"`
- **Total Invoiced** adds up every invoice created in the period whatever its status, drafts and cancelled invoices included. **Paid** and **Overdue** add up only invoices with that status. — *Source:* `src/pages/Reporting.tsx` · `"total += Number(inv.total);"` ; `src/integrations/supabase/types.ts` · `"| "cancelled""` ; `src/pages/Reporting.tsx` · `"if (inv.status === "overdue") overdue += Number(inv.total);"`
- **Pipeline Value** adds up the value of deals from Sales & CRM. **Inventory Value** is each product's price times its stock quantity, for every product. — *Source:* `src/pages/Reporting.tsx` · `"supabase.from("crm_deals")"` ; `src/pages/Reporting.tsx` · `"const val = Number(p.price) * Number(p.stock_qty);"`
- Deleted deals, invoices and products are left out. — *Source:* `src/pages/Reporting.tsx` · `".is("deleted_at", null)"`
- **Export** downloads the chart's summary rows, not the underlying records. — *Source:* `src/pages/Reporting.tsx` · `"handleExport("pipeline", pipelineData)"`
- Only company admins, platform admins and managers can open the page, and only when the Reporting module is on. — *Source:* `src/App.tsx` · `"<Route path="/reporting" element={<ModuleRoute moduleId="reporting" roles={MANAGER_ROLES}>"` ; `src/lib/module-tiers.ts` · `""fleet", "expenses", "reporting", "communications","`

### Not available
> **Export** says "Exported" even when the chart is empty, and then no file downloads. Check that the chart shows figures before you export. (NEW-staff-admin-finance-67)

### Related
- [Build, save and schedule a report](#build-save-and-schedule-a-report)
- [See shift profitability by worker, client or service](invoicing-and-payments.md#see-shift-profitability-by-worker-client-or-service)
- [Check budget use in Budget Reports](aged-care-claims-and-budgets.md#check-budget-use-in-budget-reports)

## Build, save and schedule a report

### What it's for
Build a table from one kind of record, save the set-up to run again, and have the result emailed to people daily, weekly or monthly.
You can also download the result as a CSV or Excel file.

### Who can do this
- Company admins, platform admins and managers. The page needs the Reporting module, and its route admits only these roles. The database also limits schedules to these roles in your own organisation.

### Before you start
- The **Reporting** module must be switched on for your organisation. It comes with the Growth plan and above.
- Have the email addresses of the people who should receive a scheduled report. They don't need a ProtectorCare login.
- If you will schedule the report, pick its columns before you save it. A report saved with no columns picked emails every column of the record.

### Where
| You are | How to get there |
|---|---|
| Company admin, platform admin or manager | Sidebar → **Platform** → **Reporting**, then the **Report Builder** tab |

Page: `/reporting` · Tab: **Report Builder**, then **Saved Reports**. The tabs don't change the page address.

### Steps
1. In the sidebar, open **Platform** → **Reporting**, then click the **Report Builder** tab. `→ /reporting`
2. Under **Data Source**, choose **Invoices**, **Deals**, **Sales Orders**, **Employees**, **Products**, **Expenses**, **Leads** or **Helpdesk Tickets**.
3. Under **Columns**, click each column you want. If you pick none, every column listed is shown.
4. To narrow the rows, click **Filter**, choose a column and **Equals**, **Not Equal**, **Greater**, **Less** or **Contains**, then type the **Value**.
5. To total by group, choose a column under **Group By**, choose **Sum** or **Average** under **Aggregate**, then choose the number **Column** to total.
6. Click **Run Report**.
7. To download the result, click **CSV** or **Excel**.
8. Click **Save**, type a **Name**, then click **Save** in the **Save report** box.
9. Open the **Saved Reports** tab and click **Schedule** on the report's row.
10. Choose the **Frequency**: **Daily**, **Weekly** or **Monthly**.
11. Under **Recipients**, type the email addresses, separated by commas.
12. Click **Save schedule**.

### What you see after
- "Results — {count} rows" appears under the builder, or "Results — {count} groups" when you totalled by group. The headings are the database's column names.
- "Report saved — reuse it from Saved Reports" — the report is listed on the **Saved Reports** tab for every manager and admin in your organisation.
- "Scheduled" with "Report will be emailed on the chosen cadence." — the row shows the frequency, and its button now reads **Edit schedule**. The first email goes into the send queue at the next daily run, at 08:00 UTC (6 pm AEST, 7 pm during daylight saving).
- Each email has the report name and the date as its subject, and lists up to the first 100 rows of the result.
- "Report exported as {format}" after **CSV** or **Excel** — the file downloads.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter at least one valid recipient email" | None of the text under **Recipients** looks like an email address. | Type full email addresses, separated by commas, then click **Save schedule** again. |
| "Couldn't schedule" | No valid recipient email was typed: the line under it reads "Enter at least one valid recipient email". It doesn't appear when the database refuses the save. | Type full email addresses, separated by commas, then click **Save schedule** again. |
| "No results found. Adjust filters and try again." | Nothing matches your filters, or the database refused the query: for example **Contains** on a number, date or status column, a status typed differently from how it is stored, or a **Helpdesk Tickets** report that includes **Ticket #**. | Loosen or remove filters. Type values exactly as they appear in the results. For **Helpdesk Tickets**, pick columns other than **Ticket #**. |
| "{module} is not switched on" | The Reporting module is off for your organisation. | A company admin switches it on: for company admins and platform admins, **Open Modules** on that screen opens the module list. A manager who clicks it goes back to the dashboard, so ask a company admin (GAP-015). |

### Rules behind it
- The builder reads at most 100 rows of your organisation's records, and leaves out deleted invoices, deals, employees, products and leads. — *Source:* `src/components/ReportBuilder.tsx` · `".eq("tenant_id", tenantId).limit(100)"` ; `src/components/ReportBuilder.tsx` · `"const softDeleteTables = ["invoices", "crm_deals", "employees", "products", "leads"];"`
- Totals by group are worked out in your browser from the rows read, rounded to 2 decimal places. **Group By** offers only text columns, and the total's **Column** only number columns. — *Source:* `src/components/ReportBuilder.tsx` · `"Math.round(result * 100) / 100"` ; `src/components/ReportBuilder.tsx` · `"source.columns.filter((c) => c.type === "text")"`
- A filter with no value is ignored. **Contains** matches the text anywhere in the column, ignoring capitals, and works only on plain text columns: most status columns are fixed lists in the database. — *Source:* `src/components/ReportBuilder.tsx` · `"if (!f.value) continue;"` ; `src/integrations/supabase/types.ts` · `"status: Database["public"]["Enums"]["invoice_status"]"`
- The period buttons at the top of the page don't filter the builder. To limit it to dates, add a filter on a date column with **Greater** or **Less**. — *Source:* `src/pages/Reporting.tsx` · `"<ReportBuilder initialConfig={loadedConfig} />"`
- Choosing another **Data Source** clears the columns, filters and grouping. Unsaved settings are also lost when you open another tab on the page. — *Source:* `src/components/ReportBuilder.tsx` · `"setSelectedCols([]); setFilters([]); setGroupBy("")"` ; `src/components/ReportBuilder.tsx` · `"const [sourceIdx, setSourceIdx] = useState(0);"`
- **Save** stores the data source, columns, filters, grouping and total, and always adds a new saved report. **Save** in the box stays greyed out until you type a name. — *Source:* `src/components/ReportBuilder.tsx` · `"query_config: { sourceIdx, table: source.table, selectedCols, groupBy, aggType, aggColumn, filters },"` ; `src/components/ReportBuilder.tsx` · `"disabled={!reportName || saveMutation.isPending}"`
- Recipients can be separated by commas or spaces. Anything that doesn't look like an email address is dropped without a message. — *Source:* `src/pages/Reporting.tsx` · `"recipients.split(/[,\s]+/)"`
- Only managers, company admins and platform admins of your organisation can see, add or change schedules. — *Source:* `supabase/migrations/20260719280000_report_schedules.sql` · `"CREATE POLICY rsch_staff_all ON public.report_schedules FOR ALL TO authenticated"`
- Schedules run once a day at 08:00 UTC. A new schedule is due straight away, so it runs at the next daily run. After each run the next one is set 1 day, 7 days or 1 month later. — *Source:* `supabase/migrations/20260719290000_schedule_run_scheduled_reports.sql` · `"'0 8 * * *'"` ; `supabase/migrations/20260719280000_report_schedules.sql` · `"DEFAULT (now()::date)"` ; `supabase/functions/run-scheduled-reports/index.ts` · `"d.setUTCDate(d.getUTCDate() + 7)"`
- The daily run reads up to 500 rows, totals them the same way, and puts the first 100 in the email. The email is queued in your organisation's name, one per recipient. — *Source:* `supabase/functions/run-scheduled-reports/index.ts` · `".limit(500)"` ; `supabase/functions/run-scheduled-reports/index.ts` · `"const MAX_ROWS_EMAILED = 100;"` ; `supabase/functions/run-scheduled-reports/index.ts` · `"noreply@${SENDER_DOMAIN}"`

### Not available
> The builder reads at most 100 rows, in no set order, and totals by group cover only those rows. The scheduled email reads up to 500, so its totals can differ from the screen. If the result shows 100 rows, assume it is cut short and add filters until it shows fewer. (NEW-staff-admin-finance-61)

> **Count** under **Aggregate** shows the plain rows unless a **Column** was picked first. To count by group, choose **Sum**, pick a **Column**, then switch to **Count**. **Leads** and **Helpdesk Tickets** have no number column to pick. (NEW-staff-admin-finance-62)

> If you save a report without picking columns, its scheduled email holds every column of that record, not only the ones listed under **Columns**. For **Employees** that includes home address, emergency contact, BSB, bank account name and super details. Pick the columns before you save a report you will schedule. (NEW-staff-admin-finance-63)

> **Helpdesk Tickets** lists a **Ticket #** column that the database doesn't have, so a run with no columns picked, or with **Ticket #** picked, shows "No results found. Adjust filters and try again." Pick the other columns. (NEW-staff-admin-finance-64)

> **PDF** doesn't give you a printable report. Use **CSV** or **Excel**. (NEW-staff-admin-finance-65)

> Nothing in the app shows when a schedule last ran or whether its emails went out. A schedule that can't run is skipped every day without a message, for example one for a report saved before scheduled emails were added in July 2026. Ask a recipient to confirm the first email arrives. If it doesn't, **Run** the saved report, **Save** it again under a new name and schedule the new one. (NEW-staff-admin-finance-66)

> "Scheduled" appears even when the schedule wasn't saved, because the page doesn't check the database's answer. After you click **Save schedule**, check the report's row on **Saved Reports**: if it doesn't show the frequency you chose, the schedule wasn't saved. (NEW-staff-admin-finance-66)

### Related
- [Run or delete a saved report](#run-or-delete-a-saved-report)
- [Change or stop a report's schedule](#change-or-stop-a-reports-schedule)
- [See key figures for a period](#see-key-figures-for-a-period)

### Help guide
```help-guide
id: build-schedule-report
version: 1
keywords: [report, reporting, report builder, build report, schedule report, email report, scheduled report, saved report, export, csv, excel, group by]
roles: [platform_admin, company_admin, manager]
modules: [reporting]
surface: desktop
route: /reporting
lead: Reporting has no NDIS or compliance reports. Its builder covers invoices, deals, sales orders, employees, products, expenses, leads and helpdesk tickets.
```

## Run or delete a saved report

### What it's for
Run a report someone in your organisation saved, or delete one you no longer need.

### Who can do this
- Company admins, platform admins and managers, on the Reporting page. Saved reports are shared across your organisation.

### Before you start
- Someone in your organisation has saved a report from the **Report Builder** tab.

### Where
| You are | How to get there |
|---|---|
| Company admin, platform admin or manager | Sidebar → **Platform** → **Reporting**, then the **Saved Reports** tab |

Page: `/reporting` · Tab: **Saved Reports**. The tabs don't change the page address.

### Steps
1. In the sidebar, open **Platform** → **Reporting**, then click the **Saved Reports** tab. `→ /reporting`
2. Click **Run** on the report's row. The **Report Builder** tab opens with the saved settings and runs them.
3. To keep a changed version, change the settings, click **Save** and give it a new name.
4. To delete a saved report, click the red bin button at the end of its row on the **Saved Reports** tab.

### What you see after
- "Results — {count} rows" (or "Results — {count} groups") under the builder, using the saved settings.
- A deleted report disappears from the list straight away. There is no confirmation and no message.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No saved reports yet. Build a report in the Report Builder tab and click Save to reuse it here." | Nobody in your organisation has saved a report. | Build one and save it: see [Build, save and schedule a report](#build-save-and-schedule-a-report). |
| "No results found. Adjust filters and try again." | Nothing matches the saved filters today, or the database refused the query. | Change the filters, then save the changed version under a new name. |

### Rules behind it
- Saved reports belong to your organisation, so every manager and admin who can open Reporting sees and can delete them. The list is newest first. — *Source:* `supabase/migrations/20260312090403_1329bf8f-68b1-4eaa-ae8c-46b2002d1c29.sql` · `"CREATE POLICY "Tenant isolation" ON public.report_definitions"` ; `src/pages/Reporting.tsx` · `".order("created_at", { ascending: false })"`
- A saved report can't be renamed or changed: **Save** always adds a new one. — *Source:* `src/components/ReportBuilder.tsx` · `"await insertMutation("report_definitions", {"`
- Deleting a saved report removes it for good. — *Source:* `src/pages/Reporting.tsx` · `"await migrateMutation("report_definitions", "delete", {}, { id: id });"`
- Deleting a scheduled report also stops its emails: the daily run skips a schedule whose report is gone. — *Source:* `supabase/functions/run-scheduled-reports/index.ts` · `"skipped: "no_table""`

### Related
- [Build, save and schedule a report](#build-save-and-schedule-a-report)
- [Change or stop a report's schedule](#change-or-stop-a-reports-schedule)

## Change or stop a report's schedule

### What it's for
Change how often a saved report is emailed and who receives it, or stop the emails.

### Who can do this
- Company admins, platform admins and managers. The database limits schedules to these roles in your own organisation.

### Before you start
- The report already has a schedule: its row on the **Saved Reports** tab shows the frequency and an **Edit schedule** button.

### Where
| You are | How to get there |
|---|---|
| Company admin, platform admin or manager | Sidebar → **Platform** → **Reporting**, then the **Saved Reports** tab |

Page: `/reporting` · Tab: **Saved Reports**. The tabs don't change the page address.

### Steps
1. In the sidebar, open **Platform** → **Reporting**, then click the **Saved Reports** tab. `→ /reporting`
2. To change the schedule, click **Edit schedule** on the report's row.
3. Change the **Frequency** or the **Recipients**, then click **Save schedule**.
4. To stop the emails, click the calendar button just after **Edit schedule** on that row. Its tooltip reads **Remove schedule**.

### What you see after
- "Scheduled" — the new frequency and recipients apply from the next run. The date of the next run doesn't change.
- "Schedule removed" — the frequency disappears from the row and its button reads **Schedule** again. There is no confirmation, and no more emails are sent.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter at least one valid recipient email" | None of the text under **Recipients** looks like an email address. | Type full email addresses, separated by commas. To stop the emails altogether, use **Remove schedule** instead. |
| "Couldn't schedule" | No valid recipient email was typed: the line under it reads "Enter at least one valid recipient email". It doesn't appear when the database refuses the change. | Type full email addresses, separated by commas, then click **Save schedule** again. |

### Rules behind it
- Saving a changed schedule updates only the frequency and recipients, so the next run stays on the date already set. For example, a monthly schedule changed to daily waits until its monthly date before the first daily email. — *Source:* `src/pages/Reporting.tsx` · `".update({ frequency, recipients: emails })"`
- **Remove schedule** deletes the schedule. To start again, click **Schedule** on the row. — *Source:* `src/pages/Reporting.tsx` · `"from("report_schedules").delete()"`
- Only managers, company admins and platform admins of your organisation can change or remove schedules. — *Source:* `supabase/migrations/20260719280000_report_schedules.sql` · `"CREATE POLICY rsch_staff_all ON public.report_schedules FOR ALL TO authenticated"`

### Not available
> Nothing in the app shows when a schedule last ran, when it will run next, or whether its emails went out. Ask a recipient if you need to know. (NEW-staff-admin-finance-66)

> "Scheduled" and "Schedule removed" appear even when the change wasn't saved, because the page doesn't check the database's answer. Check the report's row on **Saved Reports** afterwards: it shows the frequency the schedule really has, and **Schedule** when there is none. (NEW-staff-admin-finance-66)

### Related
- [Build, save and schedule a report](#build-save-and-schedule-a-report)
- [Run or delete a saved report](#run-or-delete-a-saved-report)
