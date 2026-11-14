---
title: Branding and installing the app
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: []
routes: [/admin/white-label, /install]
sources:
  - src/pages/admin/WhiteLabel.tsx
  - src/lib/admin-design.ts
  - src/components/QueryError.tsx
  - src/components/AppSidebar.tsx
  - src/components/AccountMenu.tsx
  - src/components/finance/InvoiceSettingsDialog.tsx
  - src/components/InvoicePrintView.tsx
  - src/pages/Install.tsx
  - src/lib/modules.ts
  - src/App.tsx
  - src/components/ProtectedRoute.tsx
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
  - supabase/migrations/20261002040100_payslip_branding.sql
  - supabase/migrations/20261002050100_document_branding.sql
  - supabase/migrations/20260927170000_worker_mobile_design_a1.sql
  - supabase/migrations/20260928150000_mobile_portals.sql
  - supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql
  - supabase/migrations/20260802100000_provider_register_lookup.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - src/components/family-portal/CareAppCard.tsx
  - supabase/functions/_shared/payslip.ts
  - vite.config.ts
  - src/components/mobile/MobileLayout.tsx
  - public/mobile.webmanifest
  - src/pages/Login.tsx
covers: [white-label, install-app]
gaps: [NEW-staff-admin-setup-81, NEW-staff-admin-setup-82, NEW-staff-admin-setup-83, NEW-staff-admin-setup-84, NEW-staff-admin-setup-85]
status: current
last_verified: 444becf
---

# Branding and installing the app

The White-label page holds your organisation's logo and provider name. Once the logo is saved, staff
in your organisation see it at the top of the sidebar, verified or not. Support workers, participants and
families see your name and logo in their apps only once ProtectorCare has verified your
organisation's registration; until then their apps show ProtectorCare. The Install page adds
ProtectorCare to a computer, phone or tablet so it opens like an app. Both pages are for company
admins and platform admins only; managers can't open them.

## Add your logo and provider name

### What it's for
Upload your organisation's logo and set the provider name people see in ProtectorCare. The name is
your organisation's name everywhere in the app; the logo also goes on documents and pay slips once
your registration is verified.

### Who can do this
- Company admins and platform admins. The route admits only these roles, and the database refuses a save from anyone else.
- Managers can't open the page: it sends them to their home page.

### Before you start
- Have your logo ready as an image file of 2 MB or less.
- Decide on the provider name: 2 to 120 characters. Saving it renames your organisation everywhere in ProtectorCare.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Platform** → **White-label** |
| Company admin of a plan-management or support-coordination firm | The sidebar has no White-label link for you. Use the help guide's Take me there link, or go to `/admin/white-label`. |
| Manager | You can't open this page: it sends you to your home page. Ask a company admin. |

Page: `/admin/white-label`

### Steps
1. In the sidebar, under **Platform**, click **White-label**. `→ /admin/white-label`
2. To add or replace the logo, click the box under **Provider logo** (it says **Drop provider logo** until a logo is set) and choose your image file.
3. Wait until the logo shows in the box and in **Live preview**.
4. To take the logo off instead, click **Remove logo**.
5. Type your organisation's name in **Provider name**, if it needs changing.
6. Check the **App header** and **Tax invoice** samples in **Live preview**.
7. Click **Save branding**.

### What you see after
- "Logo uploaded — save to apply it." — the file is stored, but nobody sees the new logo until you click **Save branding**.
- "Branding saved — audit-logged. The logo shows in the app header now; the new name appears on your next page load." — the logo shows at the top of your sidebar straight away, and the change is recorded in your organisation's audit log. Others in your organisation see the new name the next time they load a page.
- Under **Verification** you see **Verified with ProtectorCare** or **Verification pending**. While it is pending, the page adds "Until then workers and clients see ProtectorCare."
- **Save branding** stays greyed out until you change the name or the logo, and while a logo is uploading ("Uploading…" in the box).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Choose an image file." | The file you picked isn't an image. Nothing was uploaded. | Choose an image file of your logo. |
| "Logos must be 2 MB or smaller." | The image is bigger than 2 MB. Nothing was uploaded. | Make the image smaller, then choose it again. |
| "Upload failed." | The file couldn't be stored, or its link couldn't be made. Your saved branding hasn't changed. | Try again. If it keeps failing, contact ProtectorCare support. |
| "The provider name must be 2–120 characters." | Without spaces at the start and end, the name is shorter than 2 or longer than 120 characters. Nothing was saved. | Fix the name, then click **Save branding** again. |
| "The logo must be an uploaded image." | The logo in the box wasn't uploaded on this page. This happens when the logo was added in Finance's **Invoice Settings**: the box then shows a broken image (NEW-staff-admin-setup-83). Nothing was saved. | Upload the logo again here, or click **Remove logo**, then click **Save branding**. |
| "You don't have permission to do that." | Your login isn't a company admin or platform admin, so the save was refused. | Ask a company admin. |
| "Couldn't load {what}" | Your current branding couldn't be read, so the page can't show it. This is a loading error, not missing branding. | Click **Try again**. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- Only a company admin or platform admin can save branding, and the change always applies to the organisation you are signed in to. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if v_uid is null or not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then"`
- The provider name is your organisation's name: saving it here renames the organisation, the same as changing Company Name in Settings. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"update public.tenants t set name = v_name, updated_at = now() where t.id = v_tenant;"`
- The name must be 2 to 120 characters after spaces at the start and end are removed, and the logo must be an `https` link, which an upload on this page always gives. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"if length(v_name) < 2 or length(v_name) > 120 then raise exception 'invalid_name'; end if;"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"btrim(_logo_url) !~ '^https://' then raise exception 'invalid_logo_url'"`
- The logo is kept in the same place as the logo in Finance's Invoice Settings, so changing or removing it in one place changes both. A logo uploaded in Invoice Settings is saved as a file reference, not an `https` link, which is why this page refuses to save it. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"on conflict (tenant_id) do update set logo_url = excluded.logo_url, updated_at = now();"` ; `src/components/finance/InvoiceSettingsDialog.tsx` · `"logo_url: toStorageRef("files", path)"`
- Each upload is stored as a new private file, but its link works without signing in for 10 years, because the phone app's sign-in screen and printed documents show the logo. Upload only your logo here. — *Source:* `src/pages/admin/WhiteLabel.tsx` · `"const LOGO_URL_TTL_SECONDS = 10 * 365 * 24 * 60 * 60;"`
- Staff in your organisation see the logo at the top of the sidebar whether or not your registration is verified. — *Source:* `src/components/AppSidebar.tsx` · `"{!navCtx.isSubcontractor && branding?.logo_url && ("`
- Verified means your organisation declared itself a registered provider, with a registration number, and ProtectorCare confirmed the declaration: either the number matched a currently registered provider in the provider register ProtectorCare checks against, or a PRTCAS platform admin approved it. The PRTCAS organisation counts as verified on this page and on pay slips, but not in the worker phone app or the portals (NEW-staff-admin-setup-85). An organisation working under the PRTCAS umbrella without its own registration stays at Verification pending. — *Source:* `supabase/migrations/20261002040100_payslip_branding.sql` · `"where r.tenant_id = t.id and r.status = 'registered' and r.verified_at is not null)"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"RAISE EXCEPTION 'a registration number is required for a registered provider';"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_method := 'register_auto';"` ; `supabase/migrations/20260802100000_provider_register_lookup.sql` · `"SET verified_at = now(), verified_by = auth.uid(), verification_method = 'manual',"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"or coalesce(t.is_platform, false))"`
- The support workers' phone app and the participant and family portals show your name and logo only once you are verified; until then they show ProtectorCare. — *Source:* `supabase/migrations/20260927170000_worker_mobile_design_a1.sql` · `"'provider_name', case when v_verified then v_name else 'ProtectorCare' end,"` ; `supabase/migrations/20260928150000_mobile_portals.sql` · `"'provider_name', case when v_verified then v_name else 'ProtectorCare' end,"` ; `src/components/family-portal/CareAppCard.tsx` · `"const name = brand?.provider_name ?? fallback;"`
- Documents printed through ProtectorCare and pay slips carry your logo only once you are verified; they always carry your organisation's name. — *Source:* `supabase/migrations/20261002050100_document_branding.sql` · `"'show_logo', v.verified and l.logo_url is not null)"` ; `supabase/functions/_shared/payslip.ts` · `"if (!branding || branding.verified !== true || typeof branding.logo_url !== "string") return null;"`
- One exception: an invoice printed with the PDF button in Finance shows the logo whether or not you are verified, and shows the company name from Finance's Invoice Settings when one is saved there. This page fills in that company name only when your organisation has no invoice settings yet, so a later name change here doesn't reach those invoices; change it in Invoice Settings too (NEW-staff-admin-setup-82). — *Source:* `src/components/InvoicePrintView.tsx` · `"const companyName = s?.company_name || invoice.tenant_name;"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"insert into public.invoice_settings (tenant_id, logo_url, company_name)"`

### Not available
> Dragging a file onto the logo box doesn't upload it, even though the box says **Drop provider logo**. Click the box and choose the file instead. (NEW-staff-admin-setup-84)

### Related
- Guide `update-company-details` · [Update your company name, legal entity name and ABN](organisation-settings.md#update-your-company-name-legal-entity-name-and-abn)
- Guide `declare-registration` · [Declare your NDIS or aged-care registration](registration-and-subcontractors.md#declare-your-ndis-or-aged-care-registration) (what gets you to Verified)
- [Install ProtectorCare on a device](#install-protectorcare-on-a-device)

### Help guide
```help-guide
id: white-label-logo
version: 1
keywords: [logo, brand, branding, white label, white-label, provider name, organisation name]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /admin/white-label
```

## Install ProtectorCare on a device

### What it's for
Add ProtectorCare to a computer, phone or tablet so it opens from your home screen or app list
like an app. The installed app opens at your dashboard.

### Who can do this
- Company admins and platform admins. The route admits only these roles; anyone else who opens the page is sent to their own home page.

### Before you start
- On a computer, use Chrome or Edge. On an iPhone or iPad, use Safari.
- On each device you install on, you need to be signed in with a company admin or platform admin login to open this page.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Top-right avatar (**Account menu**) → **Install app**, or Sidebar → **Platform** → **Install App** |
| Manager, employee or viewer | There's no link for you, and the page sends you to your home page. |

Page: `/install`

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Install app**. `→ /install`
2. If the page shows an **Install App** button, click it, then confirm in the box your browser opens.
3. If there's no button, follow the numbered steps the page shows for your device. On an iPhone or iPad, that means opening the page in Safari and adding it to your home screen from the Share button.
4. To install on your phone or tablet too, scan the QR code under **Open on your phone** with that device, or click the copy button next to the link (**Copy link**) and open the link on that device.
5. On that device, sign in if asked. Signing in takes you to the dashboard, not back to the install page, so then choose **Install app** from the **Account menu** there and follow step 2 or 3.
6. When you're done, click **Back to dashboard**.

### What you see after
- "Installed!" — shown when your browser reports the install, with "Open ProtectorCare from your home screen or app list."
- "You're using the app" — what the page shows when you open it from the installed app.
- "Link copied" — the page's address is on your clipboard, ready to send to your other device.
- If you cancel your browser's install box, the **Install App** button goes and the page shows the numbered steps instead.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Available in Chrome and Edge." | You're on a computer and your browser didn't offer a one-tap install. Installing on a computer works in Chrome and Edge. | Open the page in Chrome or Edge. If you're already in one of them, check your app list: ProtectorCare may already be installed. |
| "On iPhone/iPad, install is only available in Safari." | This note always shows on an iPhone or iPad: only Safari can add ProtectorCare to the home screen. | If you're not in Safari, open the link in Safari, then follow the numbered steps. |
| "Couldn't copy — long-press the link to copy" | Your browser didn't let the page copy the link. | Select the link shown next to the QR code and copy it yourself (on a phone, long-press it). |

### Rules behind it
- Only company admins and platform admins can open the page. Anyone else who opens the link, for example from the QR code, is sent to their own home page, so the link is for your own devices. — *Source:* `src/App.tsx` · `"<Route path="/install" element={<ProtectedRoute requiredRoles={["company_admin", "platform_admin"]}>"` ; `src/components/ProtectedRoute.tsx` · `"return <Navigate to={landingRouteForRoles(roles)} replace />;"`
- The **Install App** button appears only when your browser offers a one-tap install. Otherwise the page shows steps for the kind of device it detects. — *Source:* `src/pages/Install.tsx` · `"window.addEventListener("beforeinstallprompt", handler);"` ; `src/pages/Install.tsx` · `"// Platform-tailored manual steps (used when the browser can't offer a one-tap install)."`
- If you're signed out when you open the link, you sign in first and then land on your home page (the dashboard), not on the install page (NEW-staff-admin-setup-81). — *Source:* `src/components/ProtectedRoute.tsx` · `"return <Navigate to="/login" state={{ from: location }} replace />;"` ; `src/pages/Login.tsx` · `"const next = sanitizeInternalLink(params.get("next"));"`
- The installed app opens at the dashboard. — *Source:* `vite.config.ts` · `"start_url: "/dashboard","`
- The support workers' phone app is a separate install with its own home-screen icon, offered inside the phone app, not on this page. — *Source:* `src/components/mobile/MobileLayout.tsx` · `"link.setAttribute("href", "/mobile.webmanifest");"` ; `public/mobile.webmanifest` · `""start_url": "/m/today","`
- The page opens without the sidebar, so it has its own way back to the dashboard. — *Source:* `src/pages/Install.tsx` · `"This page renders outside the sidebar — always give a way back."`

### Related
- [Add your logo and provider name](#add-your-logo-and-provider-name)

### Help guide
```help-guide
id: install-app
version: 1
keywords: [install, install app, home screen, add to home screen, app, pwa, download, desktop app]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /install
```
