---
title: Security policy and single sign-on
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: [enterprise]
routes: [/settings?tab=security, /settings?tab=sso, /enterprise, /data-recycle, /login]
sources:
  - src/components/admin/SSOConfigManager.tsx
  - src/components/auth/SsoSignIn.tsx
  - supabase/functions/sso-lookup/index.ts
  - supabase/migrations/20260416063617_68bbc9dd-ad0b-487d-8465-365b7917a78b.sql
  - src/components/AccountMenu.tsx
  - src/pages/Settings.tsx
  - src/components/security/MfaSettingsCard.tsx
  - src/lib/mfa.ts
  - src/pages/Mfa.tsx
  - src/components/ProtectedRoute.tsx
  - supabase/migrations/20261001020000_mfa_policy_help_feedback.sql
  - supabase/migrations/20261001040000_user_mfa_opt_in.sql
  - src/components/AppSidebar.tsx
  - src/pages/Enterprise.tsx
  - src/lib/security-posture.ts
  - src/components/QueryError.tsx
  - supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql
  - src/lib/module-tiers.ts
  - src/hooks/use-tenant-modules.ts
covers: [require-mfa-org, configure-sso]
gaps: [GAP-004, GAP-005, GAP-007, GAP-009, NEW-staff-admin-setup-61, NEW-staff-admin-setup-63]
status: current
last_verified: 444becf
---

# Security policy and single sign-on

These are the organisation-wide security settings a company admin controls: whether two-factor
authentication (MFA) is compulsory, single sign-on (SSO) for your email domain, and the security
posture report on the Enterprise page. Turning MFA on or off for your own login is a personal setting
on the same Security tab, and has its own in-app guide (`turn-on-mfa`). Single sign-on can be saved
here, but it does not yet do everything its screen says: read its "Not available" note before you rely
on it.

> Not available: IP allow-lists are not built. The Enterprise module's description and the Enterprise
> plan card on Apps & modules mention them, but there is no screen or rule that limits sign-in by
> network address. (GAP-004)

## Require MFA for company admins or everyone

### What it's for
Make two-factor authentication compulsory for your company admins, or for every staff login in your organisation. Until you choose this, MFA is optional and each person decides for themselves.

### Who can do this
- Company admins and platform admins. The **Organisation MFA policy** card is shown only to them, and the server refuses anyone else.
- Your own session must be verified with an authenticator code. Until it is, **Save policy** stays greyed out.

### Before you start
- Turn on two-factor authentication for yourself first, in the **Two-factor authentication (MFA)** card on the same tab (**Turn on two-factor authentication**).
- If **Save policy** is still greyed out after that, sign out and sign back in with your authenticator code.
- Tell your staff before you save: from the next time they open ProtectorCare, the people the policy covers need an authenticator app on their phone.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Security** tab |

Page: `/settings?tab=security` · Tab: **Security** (`?tab=security`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Security** tab. `→ /settings?tab=security`
3. Scroll down to the **Organisation MFA policy** card.
4. Open **Policy** and choose **Required for company admins** or **Required for everyone in the organisation**.
5. Click **Save policy**.

### What you see after
- "Organisation MFA policy: {policy}." — the new policy is saved, and the change is written to your organisation's audit log.
- The people it covers are sent to a two-factor page the next time they open ProtectorCare: "Set up two-factor authentication" if they have no authenticator yet, or "Enter your authenticator code" if they have one. They can't open any other signed-in page until they finish that step or click **Sign out**.
- On their own Security tab, the **Two-factor authentication (MFA)** card shows **Required by your organisation**, and they can't turn MFA off.
- To make MFA optional again, choose **Optional — each person chooses** and click **Save policy**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "To change this policy, your own session must be verified with two-factor authentication." | You haven't entered an authenticator code in this session, so **Save policy** is greyed out. | Turn on MFA for yourself in the card above, or sign out and sign back in with your code. |
| "Changing this needs your own two-factor authentication: turn it on above (or sign in again with your code) first." | The server refused the change because your session isn't verified with an authenticator code. | Turn on MFA for yourself, or sign out and sign back in with your code, then save again. |
| "Only a company admin can change this." | Your login isn't a company admin (or platform admin) of this organisation. | Ask one of your company admins to change it. |
| "Couldn't save: {reason}" | Something else stopped the save; the reason is the server's own message. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Only a company admin or platform admin of the organisation can change the policy, and only on a session verified with an authenticator code. — *Source:* `supabase/migrations/20261001020000_mfa_policy_help_feedback.sql` · `"raise exception 'forbidden' using errcode = '42501';"` ; `supabase/migrations/20261001020000_mfa_policy_help_feedback.sql` · `"if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;"`
- The card is shown only to company admins and platform admins, and **Save policy** works only when you have picked a different policy and your session is verified. — *Source:* `src/pages/Settings.tsx` · `"(hasRole("company_admin") || hasRole("platform_admin")) && tenant && <TenantMfaPolicyCard />"` ; `src/components/security/MfaSettingsCard.tsx` · `"disabled={busy || value === current || !verifiedSession}"`
- **Required for company admins** covers logins with the company admin role only. **Required for everyone in the organisation** covers company admins, managers, employees and viewers. External auditors and portal logins are never covered. — *Source:* `src/lib/mfa.ts` · `"if (policy === "admins") return roles.includes("company_admin");"` ; `src/lib/mfa.ts` · `"return roles.some((r) => r === "company_admin" || r === "manager" || r === "employee" || r === "viewer");"`
- New organisations start with MFA optional. — *Source:* `supabase/migrations/20261001020000_mfa_policy_help_feedback.sql` · `"add column if not exists mfa_policy text not null default 'off'"`
- The policy can't be changed any other way: the database refuses a direct change, and every change is recorded in the audit log. — *Source:* `supabase/migrations/20261001020000_mfa_policy_help_feedback.sql` · `"raise exception 'mfa_policy_change_forbidden: use set_tenant_mfa_policy()'"` ; `supabase/migrations/20261001020000_mfa_policy_help_feedback.sql` · `"'tenant_mfa_policy_changed'"`
- The check happens each time a covered person opens a page: until their session is verified, they are sent to `/mfa`. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (mfaRequired && location.pathname !== "/mfa") {"`
- If the app can't read how a session was verified, it lets the person in rather than locking everyone out. Payment releases and other sensitive server actions still insist on a verified session. — *Source:* `src/lib/mfa.ts` · `"Fail-open when the AAL is unknown (null)"` ; `src/lib/mfa.ts` · `"do NOT fail open"`
- Workers who sign in to the phone app with a PIN are not asked for a code by this policy, because the phone app has its own sign-in. — *Source:* `src/lib/mfa.ts` · `"portals (worker-mobile PIN, family magic-link) don't use Supabase Auth sessions"`

### Related
- Guide `require-mfa-organisation` (the hand-written in-app guide for this task)
- Guide `turn-on-mfa` (turn MFA on for your own login first)
- [Set up single sign-on (Google Workspace or SAML)](#set-up-single-sign-on-google-workspace-or-saml)

## Set up single sign-on (Google Workspace or SAML)

### What it's for
Add a single sign-on configuration for your organisation's email domain, using Google Workspace or a SAML 2.0 identity provider. People on that domain can then choose to sign in through it instead of typing their ProtectorCare password.

### Who can do this
- Company admins and platform admins. The **SSO** tab is shown only to them, and the database lets only them add, switch or remove configurations. Other staff can't change anything here.
- The tab appears on every plan, although the plan cards list SSO as an Enterprise feature (GAP-005).

### Before you start
- Know the email domain your staff sign in with: the part of their work email after the @.
- For **SAML 2.0**, have your identity provider's entity ID (issuer), sign-in URL and X.509 certificate ready.
- Plan to test it with one person on the domain before you tell everyone to use it.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Top-right avatar (**Account menu**) → **Profile & settings** → **SSO** tab |

Page: `/settings?tab=sso` · Tab: **SSO** (`?tab=sso`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **SSO** tab. `→ /settings?tab=sso`
3. If you use **SAML 2.0**, copy the **ACS URL** and **Entity ID** from **Service Provider Details (for your Identity Provider)** into your identity provider.
4. Click **Add SSO Configuration**.
5. In **Provider**, choose **Google Workspace** or **SAML 2.0**.
6. In **Email Domain**, type your organisation's email domain.
7. For **SAML 2.0**, fill in **SAML Entity ID (Issuer)**, **SAML SSO URL** and **SAML Certificate (X.509)** from your identity provider.
8. Leave the **Enforce SSO** switch off. Today it only adds an **Enforced** badge to the row, and people can still sign in with their password.
9. Click **Save Configuration**.

### What you see after
- "SSO configuration saved" — the configuration is listed under its domain with an **Active** badge, and a **Google Workspace** or **SAML** badge.
- On the sign-in page, people click **Sign in with SSO**, type their **Work email** and click **Continue with SSO**. ProtectorCare looks up their email domain and, for **Google Workspace**, sends them to Google to sign in. **SAML 2.0** sign-in may not start yet (GAP-005).
- To turn a configuration off without deleting it, use the switch on its row ("SSO {enabled or disabled} for @{domain}"); the badge changes to **Disabled**. The bin removes it straight away, with no confirmation ("SSO config for @{domain} removed") (NEW-staff-admin-setup-63).
- There is no way to edit a saved configuration. To change one, remove it and add it again.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Domain is required" | The **Email Domain** box is empty. | Type your organisation's email domain. |
| "Please enter a valid domain (e.g. acme.com)" | The domain has characters a domain can't have, such as an @, a space or `https://`. | Type only the domain: letters, numbers, dots and hyphens, ending in a dot and at least two letters. |
| "All SAML fields are required" | You chose **SAML 2.0** and left one of the three SAML boxes empty. | Fill in all three boxes from your identity provider. |
| "Failed to save SSO config" | The configuration wasn't saved. Usually the server's own reason appears instead of this text, for example when that domain already has a configuration in your organisation. | Check the list. To replace a configuration, remove the old one first. |
| "Failed to update SSO config" | The switch didn't change the configuration. | Reload the page and try again. |
| "Failed to remove SSO config" | The configuration wasn't removed. | Reload the page and try again. |
| "Enter your work email address." | On the sign-in page, the **Work email** box doesn't hold a full email address. | Type the whole work email address. |
| "Single sign-on isn’t set up for that email domain. Sign in with your password instead." | On the sign-in page, no switched-on configuration matches the domain typed. The configuration is missing, switched off, or the domain is spelt differently. | Check that the domain shows **Active** on the **SSO** tab. Meanwhile, sign in with a password. |
| "Single sign-on couldn’t start. Ask your administrator to check the SSO setup, or sign in with your password." | The domain lookup failed (for example, too many tries from the same network), or Google or the identity provider couldn't be started. For SAML this is expected today (GAP-005). | Sign in with a password. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Only company admins and platform admins of the organisation can add, switch or remove configurations, and the **SSO** tab is shown only to them. — *Source:* `supabase/migrations/20260416063617_68bbc9dd-ad0b-487d-8465-365b7917a78b.sql` · `"CREATE POLICY "Admins manage SSO configs""` ; `src/pages/Settings.tsx` · `"{isAdmin && <TabsTrigger value="sso">"`
- Each email domain can have one configuration in your organisation. The domain is saved in lower case. — *Source:* `supabase/migrations/20260416063617_68bbc9dd-ad0b-487d-8465-365b7917a78b.sql` · `"UNIQUE(tenant_id, domain)"` ; `src/components/admin/SSOConfigManager.tsx` · `"const domainClean = domain.toLowerCase().trim();"`
- The only change you can make to a saved configuration is switching it on or off. The bin deletes it at once. — *Source:* `src/components/admin/SSOConfigManager.tsx` · `"updateMutation("sso_configs", config.id, { enabled: !config.enabled })"` ; `src/components/admin/SSOConfigManager.tsx` · `"supabase.from("sso_configs").delete().eq("id", config.id)"`
- At sign-in, only switched-on configurations are found, and the lookup tells the sign-in page only which provider to use. — *Source:* `supabase/functions/sso-lookup/index.ts` · `".eq("enabled", true)"` ; `supabase/functions/sso-lookup/index.ts` · `"Intentionally NOT returning"`
- The lookup allows 20 tries from one network address every 5 minutes. — *Source:* `supabase/functions/sso-lookup/index.ts` · `"const MAX_LOOKUPS_PER_IP_PER_5MIN = 20;"`
- Google Workspace sign-in sends the person to Google with your domain and their email filled in. — *Source:* `src/components/auth/SsoSignIn.tsx` · `"queryParams: { hd: domain, login_hint: email.trim() }"`
- Single sign-on is for people who already have a login in your organisation. It doesn't add anyone to your organisation. — *Source:* `src/components/auth/SsoSignIn.tsx` · `"SSO replaces the password for people who already have an"`
- Signing in through SSO doesn't count as two-factor authentication. Only a session verified with an authenticator code does, so anyone your MFA policy covers still enters their code after signing in with SSO. — *Source:* `src/lib/mfa.ts` · `"if (!aal || aal.current === "aal2") return false;"`

### Not available
> **Enforce SSO (block password login for this domain)** does nothing yet: nothing checks it at sign-in, so people on the domain can still sign in with their password. The **Enforced** badge, and the line above the list ("When enforced, users with matching email domains must use SSO to sign in."), describe a rule that isn't in force. Nothing in ProtectorCare registers a SAML identity provider with the sign-in service, so **SAML 2.0** sign-in may not start at all. Contact ProtectorCare support before you rely on single sign-on. (GAP-005)

> **Google Workspace** sign-in starts only if Google sign-in is switched on for ProtectorCare's sign-in service, which nothing on this page can check. Your domain is passed to Google only as a hint, so Google doesn't stop someone finishing the sign-in with an account outside your domain. Test with one person before anyone relies on it. (NEW-staff-admin-setup-61)

### Related
- [Require MFA for company admins or everyone](#require-mfa-for-company-admins-or-everyone)
- [Read your organisation's security posture report](#read-your-organisations-security-posture-report)

### Help guide
```help-guide
id: configure-sso
version: 1
keywords: [sso, saml, google workspace, okta, azure, single sign-on, identity provider, enforce sso, domain]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings?tab=sso
lead: Turning on Enforce SSO does not stop password sign-in yet, and SAML sign-in may not start.
checks:
  - file: src/pages/Settings.tsx
    text: "{isAdmin && <TabsTrigger value=\"sso\">"
```

## Read your organisation's security posture report

### What it's for
Check how your organisation stands on database security, MFA, audit logging, webhook signing and single sign-on, read live from your workspace. The same page also counts archived records and shows a reference table of field permissions.

### Who can do this
- Company admins and platform admins. The page admits only those two roles, and the report's server function refuses anyone else.
- The **Enterprise** module must be switched on, and it is available only on the Enterprise plan.

### Before you start
- Your organisation is on the Enterprise plan and the **Enterprise** module is switched on. If it isn't, the page says the module is not switched on.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Platform** → **Enterprise**. The link is there only while the **Enterprise** module is switched on. |

Page: `/enterprise` · Tab: **Compliance** (the page always opens on **Soft-Delete & Archive**; there is no link straight to the tab)

### Steps
1. In the sidebar, under **Platform**, click **Enterprise**. `→ /enterprise`
2. Click the **Compliance** tab.
3. Read each row of the **Tenant Compliance Report** and the badge beside it.

### What you see after
- One row each for **Row-Level Security**, **MFA — company admins (enforced at sign-in)**, **MFA — managers (optional)**, **Audit log hash chain**, **Audit logging (last 30 days)**, **Webhook signing** and **Single sign-on**. A green badge means the check passes; an amber badge means it needs a look.
- The MFA rows read "{people} of {total} enrolled": how many of your company admins (or managers) have an authenticator set up. They read "no admins" or "no managers" when there is nobody in that role.
- **Row-Level Security** reads "on for all {count} tables" when every table is protected, or "{unprotected} of {total} tables without RLS" when some are not. **Audit logging (last 30 days)** reads "{count} entries". **Webhook signing** reads "no active endpoints", "all {count} signed" or "{unsigned} of {total} unsigned". **Audit log hash chain** reads "verified {date}", "not verified", "not yet anchored" or "BREAK detected". **Single sign-on** reads "enabled (not enforced)" or "not configured" (see Not available for "enabled and enforced").
- At the bottom, "Checked {date and time}." shows when the report was read.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{Module} is not switched on" | The Enterprise module is off for your organisation, or your plan isn't Enterprise. | On the Enterprise plan, click **Open Modules** and switch the module on. On any other plan, the module needs the Enterprise plan, which you arrange with ProtectorCare sales. |
| "Couldn't load {item}" | The report (or, on the **Soft-Delete & Archive** tab, the archived record counts) couldn't be read. | Click **Try again**. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- Only company admins and platform admins can open the page, and the report reads only your own organisation. — *Source:* `src/App.tsx` · `"<Route path="/enterprise" element={<ModuleRoute moduleId="enterprise" roles={["platform_admin", "company_admin"]}>"` ; `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"raise exception 'not_authorised' using errcode = '42501';"`
- The Enterprise module is an Enterprise-plan add-on; on any other plan it counts as off even if it was switched on. — *Source:* `src/lib/module-tiers.ts` · `"return plan === "enterprise";"` ; `src/hooks/use-tenant-modules.ts` · `"if (isPremiumModule(moduleId) && !canAccessPremium(tenantPlan)) return false;"`
- The MFA rows count people with a confirmed authenticator, whether or not they have turned MFA on. A manager who is also a company admin is counted only as a company admin. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"f.status = 'verified') as has_mfa"` ; `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"'managers', (select count(*) from mfa where is_manager and not is_admin)"`
- **Row-Level Security** counts every table in the platform's database, not only your organisation's data. **Audit logging** counts your organisation's audit entries from the last 30 days. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"where n.nspname = 'public' and c.relkind = 'r'"` ; `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"l.created_at > now() - interval '30 days'"`
- **Single sign-on** passes when at least one SSO configuration is switched on. — *Source:* `src/lib/security-posture.ts` · `"ok: p.sso_enabled"`
- The tabs can't be linked directly: the page always opens on the first tab. — *Source:* `src/pages/Enterprise.tsx` · `"<Tabs defaultValue="archive">"`

### Not available
> The **MFA — company admins (enforced at sign-in)** row is misleading: MFA is required at sign-in only when your **Organisation MFA policy** says so. Both MFA rows count people who have an authenticator set up, not whether anyone is made to use it. (GAP-009)

> "enabled and enforced" on the **Single sign-on** row doesn't mean password sign-in is turned off for that domain: the Enforce switch is not checked at sign-in. (GAP-005)

> The **Field Permissions** tab is a reference table only; it changes nothing. The **Archived Records** card says "These can be restored by admins.", but there is no restore control on this page. Restore records from the Data Recycle Bin page (`/data-recycle`) instead. (GAP-007)

### Related
- [Require MFA for company admins or everyone](#require-mfa-for-company-admins-or-everyone)
- [Set up single sign-on (Google Workspace or SAML)](#set-up-single-sign-on-google-workspace-or-saml)
- Guide `require-mfa-organisation`
