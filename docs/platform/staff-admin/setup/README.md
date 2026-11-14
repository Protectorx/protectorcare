# Staff admin: setup and account

These pages are for company admins and platform admins setting up and running their organisation's
workspace, and for managers where a task says so: signing up, the trial and billing, modules and care
segments, organisation settings, users and roles, security and single sign-on, integrations, branding,
data export and deletion, registration and subcontractors, and sites and group reporting.

Help persona: staff_admin. The guides on these pages are generated into
`src/lib/help/generated/staff-admin-setup.ts` by `npm run docs:guides -- staff-admin/setup`.

## Pages

| Page | What it covers |
|---|---|
| [Sign up and create your workspace](sign-up-and-create-workspace.md) | Creating your account, confirming your email, the set-up wizard, and what happens when a login already has a workspace. |
| [Trial, plans and billing](trial-plans-and-billing.md) | Payment details during the trial, a failed payment and the grace period, the "Activate your subscription" lock, changing plan or billing cycle, cancelling a scheduled downgrade, comparing plans, the billing portal and invoices, how the bill is worked out, and the billed worker count. |
| [Modules and care segments](modules-and-care-segments.md) | Switching modules on or off, bundles, a page that says a module is not switched on, NDIS and Aged Care segments, residential aged care, and changing the segment you are working in. |
| [Organisation settings](organisation-settings.md) | Company name, legal entity name and ABN, invoice prefix, currency, payment terms and tax rate, Field Visibility, qualification expiry emails, the approval response time, and Laya decisions. |
| [Users and roles](users-and-roles.md) | What adding an office colleague involves today, opening the Admin page, giving or removing a role, and your organisation's audit log. |
| [Security policy and single sign-on](security-policy-and-sso.md) | Requiring MFA, setting up single sign-on with its limits, and the Enterprise security posture report. |
| [Integrations, AI connection, email domain and API](integrations.md) | Integration status, connecting or disconnecting your own AI, sending email from your own domain, API clients, webhooks, and the automated decision-making register. |
| [Branding and installing the app](branding-and-install.md) | Your logo and provider name, and installing ProtectorCare on a device. |
| [Data export, import and deletion](data-export-import-and-deletion.md) | Exporting and importing a module's data, the recycle bin, bulk CSV imports (clients, workers, invoices and shifts), and deleting or restoring your organisation. |
| [Registration and subcontractors](registration-and-subcontractors.md) | Declaring your NDIS or aged-care registration, whether you can claim directly yet, adding a non-registered provider as a PRTCAS subcontractor, and activating a PRODA device. |
| [Locations and group reporting](locations-and-group-reporting.md) | Adding or closing an operating site, and franchise and group reporting: creating a group, inviting, answering and leaving, and the group report. |

## New gaps found

Gaps found while writing these pages that are not in [the gap register](../../_gaps.md). Pages cite them by
id where they describe them. They go to the owner for the register (decision D9). Ids are numbered by page:
1x sign-up-and-create-workspace, 2x trial-plans-and-billing, 3x modules-and-care-segments,
4x organisation-settings, 5x users-and-roles, 6x security-policy-and-sso, 7x integrations,
8x branding-and-install, 9x data-export-import-and-deletion, 10x registration-and-subcontractors,
11x locations-and-group-reporting. Entries marked *Security* need a fix, not only a docs note. Entries
marked *Verify* could not be settled from the repository and are not cited on a page.

### Sign up and create your workspace

- NEW-staff-admin-setup-11: The care-segment limit for a free workspace disagrees across the code. The
  wizard says a free workspace includes one segment and more come after upgrading, and `atomic-onboard`
  caps a free workspace at one. Care Services treats the free plan as Starter (two segments) and nothing
  checks on the server, so a free workspace can turn on a second segment without upgrading. Evidence:
  `src/components/OnboardingWizard.tsx` "Your free workspace includes one — add more after upgrading";
  `src/pages/CareServices.tsx` `free: "starter",`; `src/lib/plan-schemas.ts` `starter: 2,`;
  `supabase/functions/atomic-onboard/index.ts` `free: 1, starter: 2, professional: 2, business: 2`.
- NEW-staff-admin-setup-12: The paid plan chosen on the pricing page is lost, with no message, when the
  wizard is finished in another tab or browser, for example the tab the confirmation link opens. Pricing
  keeps the plan in that tab's session storage only. Sign-up also saves it, under another key and in the
  login's metadata (`selected_plan_code`), but nothing reads either, so the workspace starts on the free
  plan. Evidence: `src/pages/Pricing.tsx` `sessionStorage.setItem("protectorcare:pending_plan", code);`;
  `src/pages/Signup.tsx` `window.sessionStorage.setItem("protectorcare:selected_plan", parsed.data)`;
  `supabase/functions/public-signup/index.ts` `...(planCode ? { selected_plan_code: planCode } : {}),`;
  `src/components/OnboardingWizard.tsx` `sessionStorage.getItem("protectorcare:pending_plan")`.
- NEW-staff-admin-setup-13: There is no way to resend the sign-up confirmation email. The success screen
  has only **Back to login**, and signing up again with the same address sends nothing: it shows "An
  account with this email already exists. Try signing in or resetting your password." Evidence:
  `src/pages/Signup.tsx` (the `isSuccess` card); `supabase/functions/public-signup/index.ts`
  `Supabase does not send a second email`.
- NEW-staff-admin-setup-14: Some sign-up and wizard failures show raw or generic text. A sign-up error that
  comes back without a message (`invalid_plan`, `invalid_redirect`, `invalid_json`) shows supabase-js's
  "Edge Function returned a non-2xx status code", and the wizard shows the server's raw detail, for example
  a database insert error. Evidence: `src/pages/Signup.tsx`
  `setError(message || fnError?.message || "Signup failed. Please try again.")`;
  `src/components/OnboardingWizard.tsx` `toast.error(reason || "Setup issue. Please try again or email hello@prtcas.com.au.")`.

### Trial, plans and billing

- NEW-staff-admin-setup-21: **Manage billing & cancel** (opening the billing portal) and **Sync workers
  now** show supabase-js's generic "Edge Function returned a non-2xx status code" on every failure
  (`admin_only`, `no_stripe_customer`, Stripe errors), because they don't read the response body the way
  checkout and **Activate your subscription** do. GAP-082 covers only create-auditor and ndis-admin.
  Evidence: `src/pages/SubscriptionSettings.tsx`
  `throw new Error(error?.message || "Could not open the billing portal")` and
  `throw new Error(error.message || "Could not sync workers")`; `src/lib/edge-function-error.ts`.
- NEW-staff-admin-setup-22: After an admin cancels in the Stripe portal and the period ends, the lock
  screen gives the wrong reason. `tenant_trial_status` returns `trial_ended` for any workspace whose
  original trial end date has passed with no paid subscription and no failed charge, so a customer who
  paid and then cancelled reads "Your 30-day free trial ended on {date}". Evidence:
  `supabase/migrations/20260929090400_billing_grace_all_failures.sql`
  `when y.trial_ends_at < now() then 'trial_ended'`; `src/lib/trial.ts` `lockedWallText`.
- NEW-staff-admin-setup-23: Apps & modules says twice that every plan includes reporting ("Every plan also
  includes the platform: dashboard, settings, reporting, branding and Apps & modules." on each plan card,
  and "Every plan includes the Platform — dashboard, settings, reporting, white-label branding and Apps &
  modules." under the AI connection box). Reporting is not a platform module: it comes with Growth and
  above, so Free and Starter workspaces get the "{module} is not switched on" screen on `/reporting`.
  Evidence: `src/pages/AppsModules.tsx` (both lines); `src/lib/module-tiers.ts`
  `export const PLATFORM_MODULES = ["dashboard", "settings", "app-store", "admin", "install"];` and
  `"reporting"` first in `PROFESSIONAL_MODULES`; `plan_default_modules` in
  `supabase/migrations/20260907160000_phaseD2_sil_module_entitlement.sql`; `src/App.tsx`
  `<Route path="/reporting" element={<ModuleRoute moduleId="reporting"`.

### Modules and care segments

- NEW-staff-admin-setup-31: The plan text in App Store doesn't match what each plan includes. The Pricing
  line in a module's Learn More box says "Free — included in all plans" for every module not marked paid,
  including CRM and HR, which Starter doesn't include, and paid modules say "Included in Professional &
  Enterprise plans", although payroll is Enterprise-only and planning is in Starter. Bundle cards are also
  wrong: 'NDIS Professional' and 'HR & Payroll Pack' say "Professional plan required" but contain
  Enterprise-only add-ons (payroll, auditor-portal, ai, agents), and 'Operations Pack' says "Free with
  Professional" but contains projects and workflows (Business) and approvals (Enterprise). The card's
  **Install** or **Upgrade plan** button is the only reliable signal. Evidence: `src/lib/module-details.ts`
  `pricing: mod.isPaid ? "Included in Professional & Enterprise plans" : "Free — included in all plans",`;
  `src/lib/modules.ts` `APP_BUNDLES` pricing strings; compare `src/lib/module-tiers.ts` and
  `plan_default_modules` in `supabase/migrations/20260907160000_phaseD2_sil_module_entitlement.sql`.
- NEW-staff-admin-setup-32: App Store enables **Install** and **Uninstall** for platform admins, but the
  `tenant_modules` row-level security accepts writes only from company admins. For a platform admin
  without the company admin role, an install fails with the raw database error, and an uninstall matches
  no rows without an error, so "Module uninstalled — removed from sidebar" shows while nothing changes.
  Evidence: `src/pages/AppStore.tsx`
  `const isAdmin = hasRole("company_admin") || hasRole("platform_admin");` (the uninstall has no row-count
  check); `supabase/migrations/20260814100000_guard_billing_columns_and_module_entitlement.sql`
  `create policy tenant_modules_admin_update on public.tenant_modules` with
  `public.has_role(auth.uid(), 'company_admin')`.

### Organisation settings

- NEW-staff-admin-setup-41: **Date Format** and the **Module Defaults** card (**Default Deal Stage**,
  **Default Project Status**, **Default Task Priority**) on Settings → Customize are saved, but nothing
  reads them, so changing them has no effect. Evidence: `src/hooks/use-tenant-settings.ts` defines
  `formatDate`, which `src/pages/Finance.tsx` and `src/pages/Sales.tsx` import but never call; no file in
  `src/` outside `src/pages/Settings.tsx` and the hook reads `date_format`, `default_deal_stage`,
  `default_project_status` or `default_task_priority`.
- NEW-staff-admin-setup-42: A platform admin without the company admin role sees the Company tab and gets
  "Company details updated" on Save, but nothing is saved: row-level security lets only company admins
  update the organisation, and an update that changes no rows is not treated as an error. The hand-written
  guide `update-company-details` also lists platform admins. Evidence:
  `supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql`
  `CREATE POLICY "Company admins can update their tenant" ON public.tenants`;
  `src/lib/migrate-mutation.ts` (an update throws only on an error); `src/pages/Settings.tsx`
  `handleSaveTenant` (the success message is unconditional).
- NEW-staff-admin-setup-43: The **Currency**, **Date Format** and **Module Defaults** lists on Settings →
  Customize read the saved value only once. If the tab opens before the settings have loaded (opening
  `/settings?tab=customize` from a link or a refresh, including a guide's Take me there link), they show the
  defaults (AUD, DD/MM/YYYY, new, planning, medium) instead of the saved values until the tab is opened
  again. The approval response-time box avoids this; these lists don't. Evidence: `src/pages/Settings.tsx`
  `defaultValue={settings.currency}`, `defaultValue={settings.date_format}`,
  `defaultValue={settings.default_deal_stage}`, compared with
  ``key={`sla-${settings.approval_sla_hours ?? 48}`}``; `src/hooks/use-tenant-settings.ts` returns
  `DEFAULT_SETTINGS` while loading.

### Users and roles

- NEW-staff-admin-setup-51: The confirmation box for removing your own company admin or platform admin
  role warns "You will lose access to this Admin page immediately." That isn't so: roles are read again
  only when the account reloads (page load, sign-in, or a session refresh), so the page stays open until
  then. Meanwhile the server refuses any further role change. Evidence: `src/pages/Admin.tsx`
  `You will lose access to this Admin page immediately.`; `src/contexts/AuthContext.tsx` (roles are fetched
  in the auth-state and start-up path only); the mutation only refreshes the `admin-users` query.
- NEW-staff-admin-setup-52: The Ctrl/Cmd+K **Navigation** list shows every installed module, Admin
  included, to every role, with no role or switched-on check. Managers, employees and viewers who choose
  Admin (or another admin-only module) are sent back to their home page without a message. GAP-015 and
  GAP-016 don't name the palette. Evidence: `src/components/CommandPalette.tsx`
  `const modules = useMemo(() => getInstalledModules(), []);`; `src/lib/modules.ts` `getInstalledModules`
  (filters on status only); `src/components/ProtectedRoute.tsx` (the role redirect).
- NEW-staff-admin-setup-53: The audit trail can't answer "who changed this". It shows Action, Entity, an
  8-character Entity ID and Time, but never who made the change, or which person and role a role change
  was for, although the database records both. Evidence: `src/pages/Admin.tsx` (the audit table's
  `<TableHead>Action</TableHead>`, `<TableHead>Entity</TableHead>`, `<TableHead>Entity ID</TableHead>`,
  `<TableHead>Time</TableHead>`); `supabase/migrations/20261029130000_two_person_identity.sql`
  `_record_user_role_change` (records the actor, and the person and role in `new_data`).
- NEW-staff-admin-setup-54: Audit log paging quirks. The **All entities** list offers only the kinds of
  record on the current page, but the chosen kind stays applied after **Next** or **Previous**, so a page
  can show "No audit entries found." while the list no longer offers the chosen kind. **Next** stays enabled
  when the last page holds exactly 15 entries and opens an empty page. Evidence: `src/pages/Admin.tsx`
  `const [entityFilter, setEntityFilter] = useState<string>("all");` (not reset on a page change), the kind
  list built from the loaded page, and `disabled={(auditLogs?.length || 0) < AUDIT_PAGE_SIZE}`.

### Security policy and single sign-on

- NEW-staff-admin-setup-61: Google Workspace single sign-on may not start, and it doesn't limit sign-in to
  the domain. It calls the sign-in service's Google provider, which works only if that provider is switched
  on there; `supabase/config.toml` has no Google section, and nothing in the app can check it. The domain is
  sent to Google only as a hint (`hd`), not checked by ProtectorCare, so any Google account can finish the
  flow. A Google account whose email has no ProtectorCare login may get a new login with no organisation
  (if sign-ups are open), which lands in the set-up wizard rather than in the admin's organisation.
  Evidence: `src/components/auth/SsoSignIn.tsx` `provider: "google",` and
  `queryParams: { hd: domain, login_hint: email.trim() }`; `supabase/config.toml` (`[auth]` has only
  `[auth.mfa]`); `src/components/ProtectedRoute.tsx` (a login with no organisation gets the wizard).
- NEW-staff-admin-setup-62: Two organisations can register the same single sign-on email domain, and the
  sign-in lookup then picks one of them arbitrarily. The unique rule covers only organisation plus domain,
  and the lookup matches the domain across all organisations with a limit of one. Only the provider type is
  returned, so the effect is limited, but the lookup isn't tied to any organisation. Evidence:
  `supabase/migrations/20260416063617_68bbc9dd-ad0b-487d-8465-365b7917a78b.sql` `UNIQUE(tenant_id, domain)`;
  `supabase/functions/sso-lookup/index.ts` `.eq("domain", sanitizedDomain)` and `.limit(1)`.
- NEW-staff-admin-setup-63: The bin on a saved single sign-on configuration deletes it at once, with no
  confirmation, and a saved configuration can't be edited (the only change is the on/off switch).
  Evidence: `src/components/admin/SSOConfigManager.tsx`
  `supabase.from("sso_configs").delete().eq("id", config.id)`; `handleToggle` is the only update.

### Integrations, AI connection, email domain and API

- NEW-staff-admin-setup-71: The AI connection's **Update connection** form never loads the current
  settings. **Provider** always starts at Anthropic (Claude), and **Model** and **Endpoint** start empty.
  With a key stored, **Save changes** is enabled straight away, so saving without choosing again switches,
  for example, an OpenAI connection to Anthropic (keeping the OpenAI key) and clears the saved model and
  endpoint. Evidence: `src/pages/AiConnection.tsx`
  `const [provider, setProvider] = useState<string>("anthropic");` and `canSubmit` (allows
  `!!status?.has_key`); `supabase/migrations/20260815110000_mcp_ai_connection.sql` `set_ai_connection`
  `provider = excluded.provider,` and `model = excluded.model,`.
- NEW-staff-admin-setup-72: The AI connection page (when there is no connection) and the Apps & modules
  add-on card promise a monthly fair-use allowance for AI-assisted onboarding, after which onboarding runs
  the manual flow. Nothing measures or enforces such an allowance. Evidence: `src/pages/AiConnection.tsx`
  "No connection. AI-assisted onboarding uses your monthly fair-use allowance"; `src/pages/AppsModules.tsx`
  "beyond the fair-use allowance"; `tenant_ai_usage` is never written or read by an edge function or by
  `src/` (it is only summed for telemetry in
  `supabase/migrations/20260928130000_admin_prtcas_design.sql`).
- NEW-staff-admin-setup-73: The message after revoking an API client says existing tokens "die within the
  hour", but revoking takes effect at once. The confirm box on the same page says it is immediate, so the
  two contradict each other. Evidence: `src/pages/ApiIntegrations.tsx`
  "Client revoked — existing tokens die within the hour."; 
  `supabase/migrations/20260910150000_phaseK_verification_hardening.sql`
  `and c.revoked_at is null;   -- revoking the client kills live tokens too`.
- NEW-staff-admin-setup-74 (*Security*): `redeliver_webhook` accepts any manager, company admin or platform
  admin of the organisation, not only the admins who can open API & Integrations, and it re-enables any
  disabled endpoint, including one an admin disabled on purpose (for example because the receiving system
  was compromised). A manager could call it on a dead delivery and re-arm the endpoint, which undercuts
  **Disable** as a security control. The page warns admins not to redeliver to an endpoint they switched
  off. Evidence: `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` `redeliver_webhook`
  (`or not public.is_tenant_staff(v_uid) then`, then
  `set is_active = true, consecutive_failures = 0, disabled_reason = null`);
  `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` `is_tenant_staff` (manager, company
  admin or platform admin); `src/pages/ApiIntegrations.tsx`
  `An endpoint must be disable-able the moment its receiver is compromised`.
- NEW-staff-admin-setup-75: The webhook event name `incident.reported` is misleading. It isn't sent when an
  incident is reported, only when a regulator-notification clock is due within 48 hours or overdue (an
  hourly sweep). A receiving system that subscribes to it for new incidents gets nothing at report time.
  Evidence: `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql`
  `screening.expiring + incident.reported ride the ops-exception inserts`;
  `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql`
  `incident_clock: a regulator notification due within 48h (or overdue) and`.

### Branding and installing the app

- NEW-staff-admin-setup-81: Opening a deep link while signed out never returns you to it. The route guard
  sends you to `/login` with the page you wanted in the navigation state, but the sign-in page reads only
  `?next=`, so after signing in you land on your home page. For example, scanning the install page's QR code
  on a phone that isn't signed in ends on the dashboard, not the install page. Evidence:
  `src/components/ProtectedRoute.tsx` `return <Navigate to="/login" state={{ from: location }} replace />;`;
  `src/pages/Login.tsx` `const next = sanitizeInternalLink(params.get("next"));`.
- NEW-staff-admin-setup-82: Changing the name on White-label doesn't reach invoices printed with Finance's
  **PDF** button. `set_tenant_branding` writes the invoice-settings company name only when it creates the
  invoice settings (an update changes only the logo), and the PDF view prefers that saved name. The same
  PDF view also shows the logo before the organisation is verified. Evidence:
  `supabase/migrations/20260928130000_admin_prtcas_design.sql`
  `on conflict (tenant_id) do update set logo_url = excluded.logo_url, updated_at = now();`;
  `src/components/InvoicePrintView.tsx` `const companyName = s?.company_name || invoice.tenant_name;` and
  `useStorageUrl(s?.logo_url)`.
- NEW-staff-admin-setup-83: A logo uploaded in Finance → Invoice Settings is saved as a file reference, not
  an `https` link. White-label and the sidebar then show a broken image, and White-label refuses every save
  ("The logo must be an uploaded image."), even a change to the name only, until the logo is uploaded again
  there or removed. Both screens write the same logo column. Evidence:
  `src/components/finance/InvoiceSettingsDialog.tsx` `logo_url: toStorageRef("files", path)`;
  `src/pages/admin/WhiteLabel.tsx` `<img src={logo}`; `src/components/AppSidebar.tsx` (shows the saved logo
  as it is); `supabase/migrations/20260928130000_admin_prtcas_design.sql`
  `!~ '^https://' then raise exception 'invalid_logo_url'`.
- NEW-staff-admin-setup-84: The White-label upload box says "Drop provider logo", but dragging a file onto
  it doesn't upload it: the file input is hidden inside a label with no drop handler, so the drop falls to
  the browser's default. Evidence:
  `src/pages/admin/WhiteLabel.tsx` `"Drop provider logo"` and
  `<input type="file" accept="image/*" className="sr-only"` (no `onDrop`).
- NEW-staff-admin-setup-85: The PRTCAS organisation shows "Verified with ProtectorCare" on White-label and
  on payslips, because those count the platform organisation as verified. The worker phone app and the
  portal brand functions don't, so PRTCAS's own workers and portals show ProtectorCare unless it also has a
  verified registration. Evidence: `supabase/migrations/20260928130000_admin_prtcas_design.sql` and
  `supabase/migrations/20261002040100_payslip_branding.sql` `or coalesce(t.is_platform, false))`;
  `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` `worker_mobile_get_brand` and
  `supabase/migrations/20260928150000_mobile_portals.sql` `_mportal_brand` (`v_verified` without
  `is_platform`).

### Data export, import and deletion

- NEW-staff-admin-setup-91: Data Exchange: the Export Assistant in the panel at the top of the page shows
  "Export of {dataset} as {format} initiated." but produces no file. Evidence:
  `src/components/admin/AIDataAssistants.tsx` `ExportAssistant` `handleExport` only calls
  ``toast.success(`Export of ${entity} as ${format.toUpperCase()} initiated.`)``.
- NEW-staff-admin-setup-92: Data Migration: **Update existing records** says "Fields not in the CSV stay as
  they are.", but an update also applies the new-record defaults. Every matched worker is set active,
  department becomes Care and client status becomes active when the file has no value, and invoices get a
  tax amount of 0, a subtotal equal to the total and the draft status unless the file gives a status.
  Evidence: `src/pages/DataMigration.tsx` `handleImport`: the same `record` (`record.is_active = true;`,
  `record.status = record.status || "active";`, `record.tax_amount = 0;`,
  `record.status = record.status || "draft";`) is used for the update branch
  `if (row.duplicate && duplicateAction === "update") {`.
- NEW-staff-admin-setup-93: Data Migration → Invoices: rows that name a client pass the preview, but the
  importer writes a `client_id` the invoices table doesn't have, so each such row fails at save and the
  database's message goes into the error report. Rows with no client are saved as drafts linked to no
  client. Evidence: `src/pages/DataMigration.tsx`
  `if (row.resolvedClientId) record.client_id = row.resolvedClientId;`; no migration adds
  `invoices.client_id`, and `src/integrations/supabase/types.ts` has `contact_id` but no `client_id` on
  invoices (migration `20260929040000` adds `billing_client_id`).
- NEW-staff-admin-setup-94: The deletion banner's **Restore Account** shows "Organisation restored
  successfully. Reload to see changes." to a platform admin who isn't a company admin, but nothing changes:
  row-level security leaves the organisation row out, and an update that changes no rows returns no error.
  Evidence: `src/components/admin/DeletionRecoveryBanner.tsx` `handleRestore` (checks only `error`; the
  banner shows for company admins and platform admins);
  `supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql`
  `CREATE POLICY "Company admins can update their tenant" ON public.tenants`.
- NEW-staff-admin-setup-95 (*Verify*): Data Migration → Invoices requires **due_date** as DD/MM/YYYY but
  saves the text unconverted into a date column. Under Postgres's default date style (ISO, MDY), 31/05/2026
  would be refused and 05/06/2026 would be saved as 6 May. This needs a check of the database's date style
  setting; the shift importer converts its dates, the invoice path doesn't. Evidence:
  `src/lib/migration-samples.ts`
  `if ((field === "due_date" || field === "shift_date") && !DATE_DDMMYYYY.test(value)) {`;
  `src/pages/DataMigration.tsx` (the value is passed through: `record[k] = ... v`); no date style setting in
  `supabase/`.
- NEW-staff-admin-setup-96: The recycle bin's **Purge** shows "Record permanently deleted" without checking
  that a row was removed, so a delete the database refused would still report success. **Restore** does
  check. Evidence: `src/pages/DataRecycle.tsx` `purgeMutation` (calls `migrateMutation` delete with no
  row check, then `toast.success("Record permanently deleted");`).

### Registration and subcontractors

- NEW-staff-admin-setup-101: Saving a verified registration again with nothing changed (**Update** →
  **Save**) quietly makes it unverified, and direct claiming stops, unless the number matches the official
  register. `set_tenant_registration` writes an empty verified date whenever the register doesn't match, and
  the "submitted for verification" notification is skipped because the status and number didn't change,
  so neither the admins nor PRTCAS are told. Evidence:
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` `set_tenant_registration`
  (`verified_at = EXCLUDED.verified_at`);
  `supabase/migrations/20260814120000_registration_workflow_operability.sql`
  `and NEW.registration_number is not distinct from OLD.registration_number then`.
- NEW-staff-admin-setup-102: The "{PROGRAM} registration verified" and "{PROGRAM} registration needs
  review" notifications link to `/settings`, which shows nothing about registration. The "submitted for
  verification" and "not declared" notifications link to `/admin`, which opens the Users tab, not
  Registration. For aged care, every title shows the raw key `AGED_CARE`. Evidence:
  `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` `validate_provider_registration`
  (`false, '/settings');` and `upper(_program)||' registration verified'`);
  `supabase/migrations/20260814120000_registration_workflow_operability.sql` (`'/admin'` in
  `tg_notify_registration_declared` and `nudge_undeclared_registrations`).
- NEW-staff-admin-setup-103: A failed PRODA device activation always shows supabase-js's generic "Edge
  Function returned a non-2xx status code": the panel throws the client's message, and every failure from
  `proda-activate-device` is a non-2xx answer, so the PRODA code and message never reach the screen. The
  device list isn't reloaded after an error either, so the Pending or Expired row appears only after a page
  refresh. Evidence: `src/components/admin/ProdaSetupPanel.tsx` `if (error) throw new Error(error.message);`;
  `supabase/functions/proda-activate-device/index.ts` (answers 400, 403 or 502).
- NEW-staff-admin-setup-104: A subcontractor added from PRTCAS's own organisation (for example by a
  platform admin) records no referring organisation, and neither the "New subcontractor referral" nor the
  outcome notification is sent, yet the message still says "you'll hear when PRTCAS approves them."
  Evidence: `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql`
  `case when v_tenant = v_platform then null else v_tenant end` and `if v_tenant <> v_platform then`;
  `src/components/subcontractor/SubcontractorRulePanels.tsx`
  "you'll hear when PRTCAS approves them."

### Locations and group reporting

- NEW-staff-admin-setup-111: No screen assigns a client, a staff member or a shift to a site. The
  `location_id` columns exist, but nothing in `src/` or `supabase/functions` writes them, so every site's
  Clients, Staff and Shifts counts stay at 0 and every record shows as not attributed to any site. The empty
  list's "Add one to start attributing clients, staff and shifts." promises more than is built. Evidence:
  `supabase/migrations/20260815100000_locations_multisite.sql` (adds `location_id` to clients, employees
  and client shifts); in `src/`, `location_id` is only read (`src/pages/Locations.tsx`,
  `src/components/client-management/ClientsTab.tsx`).
- NEW-staff-admin-setup-112: The site form says "State sets the public-holiday jurisdiction for this site.",
  but nothing reads a site's state. Public holidays follow the organisation's timezone. Evidence:
  `src/pages/Locations.tsx` (the State hint); `src/lib/holidays.ts`
  `Best-effort map a tenant timezone to its state jurisdiction.`; `src/lib/payroll-engine.ts`
  `jurisdictionFromTimezone`.
- NEW-staff-admin-setup-113: The group report labels its figures 'Active clients (count)', 'Shifts in period
  (count)', 'Rostered hours in period' and 'Invoiced total in period', but the page always asks for all
  time, Clients counts inactive and prospect clients, Shifts and Hours include cancelled shifts, and
  Invoiced adds up draft, cancelled, rejected and deleted invoices. Evidence:
  `src/pages/GroupReporting.tsx` `_from: null, _to: null`;
  `supabase/migrations/20261029130000_two_person_identity.sql` `group_rollup` (the clients filter is only
  `deleted_at is null`, with no status filter on shifts, and the invoices filter is only organisation and
  date).
- NEW-staff-admin-setup-114: Inviting an organisation to a group sends no email or notification, yet the
  message says "Invitation sent — they must accept before any figures are shared". The invited organisation
  only finds out by opening Franchise & Group. Evidence:
  `supabase/migrations/20261029130000_two_person_identity.sql` `invite_tenant_to_group` (only inserts or
  updates `tenant_group_members`); no trigger on `tenant_group_members`, and nothing in
  `supabase/functions` refers to tenant groups.
- NEW-staff-admin-setup-115: The group owner can't see which invitations are still unanswered or were
  declined. The page reads only its own organisation's membership rows, and the report counts only members
  that accepted. Evidence: `src/pages/GroupReporting.tsx`
  `.select("group_id, tenant_id, status").eq("tenant_id", tenant!.id);`;
  `supabase/migrations/20261029130000_two_person_identity.sql` `where m.group_id=_group_id and m.status='active'`.
- NEW-staff-admin-setup-116: A manager who gets the main sidebar instead of Provider Operations (for
  example an entity member) sees a Franchise & Group tile that sends them back to their home page,
  because `/group-reporting` admits only company admins and platform admins and the sidebar's route-gate
  check doesn't list it. Same class as GAP-015. Evidence: `src/components/AppSidebar.tsx`
  `const ADMIN_ONLY_TILE_IDS = new Set(["install", "monitoring", "enterprise", "data-migration"]);` and
  `const isProviderOps =` (managers who are entity members get the main sidebar);
  `src/lib/provider-workspace.ts` `ADMIN_ONLY_MODULE_IDS` (Provider Operations hides it); `src/App.tsx`
  (`/group-reporting` roles).
