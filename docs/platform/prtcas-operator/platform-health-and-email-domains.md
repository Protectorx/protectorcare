---
title: Platform health and email domains
personas: [prtcas_operator]
roles: [platform_admin]
modules: [monitoring]
routes: [/monitoring, /settings/integrations, /admin/email-domains, /admin/audit-log]
sources:
  - src/components/AppSidebar.tsx
  - src/pages/admin/TenantEmailDomains.tsx
  - src/hooks/use-email-domain.ts
  - src/pages/Monitoring.tsx
  - src/lib/platform-monitoring.ts
  - src/components/QueryError.tsx
  - src/components/ProtectedRoute.tsx
  - src/lib/admin-design.ts
  - src/pages/IntegrationStatus.tsx
  - src/lib/integration-health.ts
  - src/components/CommandPalette.tsx
  - src/components/NotificationCenter.tsx
  - src/App.tsx
  - supabase/functions/_shared/email-domain.ts
  - supabase/functions/tenant-email-domain/index.ts
  - supabase/functions/integration-health/index.ts
  - supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql
  - supabase/migrations/20261001030000_tenant_email_domains.sql
covers: [op-monitoring, op-email-domains]
gaps: [GAP-079, GAP-080]
status: current
last_verified: 444becf
---

# Platform health and email domains

Three screens tell you whether the platform's plumbing is working, and let you act on the email domains
organisations send from. **Monitoring** reads the whole platform once a minute: scheduled jobs, the email,
webhook and workflow queues, the dead-letter queue, Stripe events, error reports from people's browsers,
PRODA submissions and audit chains. **Integrations Status** is the page every organisation's admins read
to see which integrations are live: PRTCAS operators keep its wording up to date, and live credential
checks override that wording when email, SMS, Stripe, bank feeds or accounting aren't configured.
**Tenant email domains** lists the sending domains organisations have connected on Amazon SES, and is
where a platform admin pauses, resumes, removes or releases one. Monitoring and Integrations Status only
report: neither restarts a job, retries an email or fixes a credential, and Monitoring shows no agent
metrics or performance figures.

This page lists platform admins as its audience because Tenant email domains is for platform admins only.
Company admins of the [PRTCAS](../_glossary.md#prtcas) organisation can do the Monitoring and Integrations
Status tasks too. The full table of who can do what is on
[PRTCAS access, views and staff](access-views-and-staff.md).

## Check platform health

### What it's for
See at a glance whether scheduled jobs, email, webhooks, Stripe events and audit chains are working across every tenant.
Use it for routine checks, and when email, webhooks or billing events seem to go missing.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS organisation. The page is PRTCAS-only: anyone else who types its address is sent back to their home page, and the server refuses the numbers to anyone who isn't a PRTCAS operator.
- The Monitoring module must be switched on for your organisation. The route checks it before the page opens.

### Before you start
- The Monitoring module is switched on for your organisation. If it isn't, the page offers **Open Modules** and **Upgrade plan** instead.
- To see **Monitoring** in the sidebar, choose **PRTCAS platform admin** under **Signed in as**. In the tenant-admin view the link is hidden, but the page still opens.

### Where
| You are | How to get there |
|---|---|
| Platform admin, or company admin of the PRTCAS organisation | Sidebar (PRTCAS view) → **Platform** → **Monitoring** |
| Either, in the tenant-admin view | Press Ctrl+K (Cmd+K on a Mac), then choose **Monitoring** under **Navigation** without typing. |

Page: `/monitoring`

### Steps
1. In the sidebar, under **Platform**, click **Monitoring**. `→ /monitoring`
2. Read the tag beside the page title: the number of issues that need attention, or **No problems measured**.
3. If a **Needs attention** box shows, read its lines. Each one names what is failing, for example a scheduled job or the email dead-letter queue.
4. Check the cards, such as **Email (24 h)**, **Webhooks (24 h)**, **Stripe events** and **Audit chains**, for the counts behind each line.
5. In the **Scheduled jobs** table, look for a job whose status is failed. Its last message is shown under the status.
6. In **Latest client error reports**, read the newest errors reported from people's browsers, with the tenant and where each happened.
7. If a chain-break line appears under the cards, click its **Audit log** link to verify that tenant's chain. `→ /admin/audit-log`
8. To check the credentials for email, SMS, Stripe and accounting, click **Integrations status** at the bottom of the page. `→ /settings/integrations`

### What you see after
- "No problems measured" — none of the measured numbers is wrong. The tag is worked out from the numbers on the page; it is never a fixed message.
- The cards, the tag and the jobs table refresh every minute; the error reports load when you open the page. The page only reads: nothing you do here changes jobs, queues or tenants.
- "Email queue depth could not be measured" — the email queue couldn't be read. It is listed as a problem, and the **Email (24 h)** card shows a dash for the queued count instead of zero.
- "Chain break: {tenants} — investigate before any export." — the latest audit-chain check failed for at least one tenant. The line names each tenant and the first broken entry. Don't export that tenant's audit records until the break has been investigated.
- **Scheduled jobs** lists each job's schedule, last run, status and runs / failures in the last 24 hours. A paused job shows "(paused)" and isn't counted as failing. A job that has never run shows "not run yet".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {list}" | The platform numbers (platform monitoring) or the error reports (error reports) couldn't be read. The line under it gives the reason. This is a loading error: it doesn't mean nothing is wrong. | Click **Try again**. |
| "Only PRTCAS operators can do that." | Shown under the loading error when the server doesn't count your login as a PRTCAS operator. | Ask a platform admin to check your roles. |
| "{module} is not switched on" | The Monitoring module is off for your organisation, so the page doesn't open. | Click **Open Modules** to switch it on, or **Upgrade plan** if your plan doesn't include it. |
| "Couldn't check which modules are switched on" | Your organisation's modules couldn't be read, so the app can't tell whether Monitoring is on. | Click **Try again**. |

### Rules behind it
- Only PRTCAS operators can open the page or get its numbers: a platform admin, or a company admin of the PRTCAS organisation. The route also needs the Monitoring module. — *Source:* `src/App.tsx` · `"<ModuleRoute moduleId="monitoring" roles={["platform_admin", "company_admin"]}><PrtcasOnly><Monitoring /></PrtcasOnly>"` ; `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"perform public._require_prtcas();"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"and t.is_platform is true"`
- The numbers cover every tenant, not only your organisation. — *Source:* `src/pages/Monitoring.tsx` · `"Platform health across every tenant"`
- The platform numbers are read again every minute while the page is open. — *Source:* `src/pages/Monitoring.tsx` · `"refetchInterval: 60_000"`
- The tag at the top is worked out from the measured numbers only. — *Source:* `src/lib/platform-monitoring.ts` · `"The headline is derived from measured values only"`
- A scheduled job counts as failing when it is active and either failed in the last 24 hours or failed on its last run. Paused jobs are left out. — *Source:* `src/lib/platform-monitoring.ts` · `"j.active && (j.failures_24h > 0 || j.last_status === "failed")"`
- Failed email counts the emails that failed, went to the dead-letter queue or bounced in the last 24 hours. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"e.status in ('failed', 'dlq', 'bounced')"`
- A workflow event counts as waiting once it has been pending for over 10 minutes, and a Stripe event counts as stuck once it has been processing for over 15 minutes. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"o.status = 'pending' and o.created_at < now() - interval '10 minutes'"` ; `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"s.status = 'processing' and s.started_at < now() - interval '15 minutes'"`
- If the email queue can't be read, its depth is reported as not measurable, never as zero. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"reported as "not measurable", never as 0"`
- **Audit chains** reads each tenant's latest audit-chain anchor. A tenant whose latest check failed counts as broken. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"select distinct on (x.tenant_id) x.* from public.audit_chain_anchors x order by x.tenant_id, x.anchored_at desc"` ; `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"count(*) filter (where a.verified_ok is false)"`
- **Latest client error reports** shows the 25 newest reports, with each error cut to 400 characters. — *Source:* `src/pages/Monitoring.tsx` · `"_limit: 25"` ; `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"left(e.error_msg, 400)"`
- The Monitoring link is listed in the sidebar only in the PRTCAS view. — *Source:* `src/components/AppSidebar.tsx` · `"const PRTCAS_ONLY_MODULE_IDS = new Set(["monitoring"]);"`

### Related
- Guide `op-export-audit-log` · [Verify a tenant's audit chain and export its log](audit-access-and-exports.md#verify-a-tenants-audit-chain-and-export-its-log)
- [Correct an integration's status for every tenant](#correct-an-integrations-status-for-every-tenant)

### Help guide
```help-guide
id: op-monitoring
version: 1
keywords: [monitoring, platform health, failed jobs, scheduled jobs, cron, queue, dead-letter queue, errors, client errors, stripe events, audit chain]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: [monitoring]
surface: desktop
route: /monitoring
```

## Correct an integration's status for every tenant

### What it's for
Change the state and message that the Integrations Status page shows every organisation for one integration, such as email, SMS or Stripe.
Use it when an integration goes live, moves to manual handling, or is switched off.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS organisation. Only they see **Edit** on each card, and the server refuses a change from anyone else.
- Company admins of other organisations can open the page to read it. Managers and other roles can't open it.

### Before you start
- Read the card's **Live check:** line first, if it has one. When the live check finds an integration down, the card shows that result instead of the state you choose.
- Have a status message of at least 10 characters ready. **Save** stays greyed out until the message is that long.

### Where
| You are | How to get there |
|---|---|
| Platform admin, or company admin of the PRTCAS organisation | Click your name at the bottom of the sidebar (the **Settings menu**) → **Integrations** |
| On the Monitoring page | The **Integrations status** link at the bottom of the page |

Page: `/settings/integrations`

### Steps
1. Click your name at the bottom of the sidebar (the **Settings menu**), then click **Integrations**. `→ /settings/integrations`
2. On the integration's card, click **Edit**.
3. In **State**, choose **Live**, **Beta**, **Manual (beta)**, **Planned** or **Disabled**.
4. In **Status message**, write what organisations should know, in at least 10 characters.
5. If admins need to do something, write it in **What the user should do (optional)**. Leave it empty to show no instruction.
6. Click **Save**.

### What you see after
- "Integration status updated — every tenant sees it now. Audit-logged." — the card shows the new state and message, and its **Last updated** date changes.
- Under the integration's name, each state shows its meaning: **Live** is "Fully operational", **Beta** is "Working, not battle-tested", **Manual (beta)** is "Functionality exists; integration step done by humans during beta", **Planned** is "On the roadmap, not yet built" and **Disabled** is "Explicitly turned off".
- When the live check finds email, SMS, Stripe, bank feeds or accounting not configured, the badge shows the check's result, for example "Not configured", with "Down — not working right now", whatever state you saved.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {list}" | The saved statuses (integration status) or the live checks (live integration checks) couldn't be read. If only the live checks failed, the cards show the saved text alone, which can say Live for something that is down. | Click **Try again**. |
| "Only PRTCAS operators can do that." | The server doesn't count your login as a PRTCAS operator, so the change wasn't saved. | Ask a platform admin to check your roles. |
| "Not found — it may have been changed by someone else." | The integration's row no longer exists. | Reload the page. |

### Rules behind it
- Only PRTCAS operators get the **Edit** button, and the server checks again on every save. — *Source:* `src/pages/IntegrationStatus.tsx` · `"isOperator && <Button"` ; `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"v_uid uuid := public._require_prtcas(); v_old public.integration_status;"`
- The status message must be at least 10 characters, not counting spaces at either end. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"if coalesce(length(btrim(_message)), 0) < 10 then raise exception 'message_required'"`
- An empty **What the user should do (optional)** box removes the instruction from the card. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"user_action = nullif(btrim(coalesce(_user_action, '')), '')"`
- Every save writes an audit log entry with the old and new state, message and instruction. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"'integration_status_updated', 'integration_status', v_old.id"`
- Saving changes the row and writes the audit entry. No notification is sent, so organisations see the change the next time they open the page. — *Source:* `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"set state = _state, status_message = btrim(_message)"`
- Live checks run for company admins and platform admins, and report only whether each integration's credentials are set, never a secret. — *Source:* `supabase/functions/integration-health/index.ts` · `"booleans only — never a secret value"` ; `supabase/functions/integration-health/index.ts` · `"r.role === "company_admin" || r.role === "platform_admin""`
- A live check that finds an integration down replaces the card's badge, whatever its saved state. — *Source:* `src/lib/integration-health.ts` · `"A row whose credentials are missing is shown as down"` ; `src/pages/IntegrationStatus.tsx` · `"description: "Down — not working right now""`
- Email shows as down when the Amazon SES keys are missing, or as degraded when emails have waited over an hour without being handed to the mail provider. — *Source:* `supabase/functions/integration-health/index.ts` · `"configured: has("SES_AWS_ACCESS_KEY_ID", "SES_AWS_SECRET_ACCESS_KEY")"` ; `src/lib/integration-health.ts` · `"have waited over an hour without being handed to the mail provider"`
- Stripe shows as partly configured when a public plan has no Stripe price. — *Source:* `src/lib/integration-health.ts` · `"label: "Partly configured""`

### Related
- [Check platform health](#check-platform-health)

## Pause, resume or release a tenant's sending domain

### What it's for
Pause a tenant's sending domain while you review its email, resume it afterwards, or release a domain so its new owner can add it.
A domain whose hard-bounce or complaint rate goes over the platform's limits is paused automatically, and only a platform admin can resume it.

### Who can do this
- Platform admins only. The page, and the list, pause, resume and release functions behind it, all check for the platform_admin role. A company admin of the PRTCAS organisation who opens the page is sent to the dashboard.
- Only an organisation's own company admins can add a domain, in their own settings. A platform admin can't add one for them.

### Before you start
- Your login holds the platform_admin role. If it doesn't, ask a platform admin whose own login is in the PRTCAS organisation to give it to you. If there is none, the platform's engineering team has to add the role in the database.
- Before you resume a domain, find out why it was paused (the reason shows when you open **Review & resume**) and check with the tenant what has changed.
- Before you release a domain, confirm who owns it now, and check that no organisation still has it, or a parent or subdomain of it, set up.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar (PRTCAS view) → **Platform** → **Tenant email domains** |
| Platform admin, after a domain was paused automatically | The bell (**Notifications**) → the "Email domain paused: {domain}" notification |
| Platform admin whose login isn't in the PRTCAS organisation | The sidebar has no link for you. Use the guide's Take me there link. |

Page: `/admin/email-domains`

### Steps
1. In the sidebar, under **Platform**, click **Tenant email domains**. `→ /admin/email-domains`
2. Find the tenant's row. A paused domain shows paused, or **auto-paused** if the platform paused it. **Bounce** and **Complaint** show its 7-day rates, and **Held** counts the emails waiting.
3. To pause a domain, click **Pause** on its row.
4. Type why in **Reason**, then click **Pause** in the box.
5. To resume a paused domain, click **Review & resume** on its row.
6. Type what you checked in **What was reviewed**.
7. If the box lists held emails, choose **Send them now (re-queued)** or **Discard them (recorded as not sent)**.
8. Click **Resume**.
9. To release a domain for a new owner, click **Release a domain for a new owner** at the top of the page.
10. Type the domain in **Domain**, and how you confirmed the owner in **How the new owner was confirmed**.
11. Click **Release**.

### What you see after
- "{domain} paused" — the row is marked paused and moves to the top of the list. The tenant's campaign and CRM email is held, and invoices and other one-to-one email go from the platform address until you resume.
- "{domain} resumed" — followed by ", {n} released" or ", {n} discarded" when email was held. A verified domain sends from its own address again. Released emails are queued to send; discarded ones are recorded as not sent.
- "{domain} released" — the old records of that domain are marked released, and the new owner's company admin can now add it in their own settings. Nothing is deleted.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That domain is already paused or no longer active." | It was paused, automatically or by another admin, or removed while your page was open. | Reload the page to see its current state. |
| "That domain is not paused." | Someone resumed it while your page was open. | Reload the page. |
| "that domain (or a parent / subdomain) is still set up by an organisation — remove it first" | An organisation still has this domain, or a parent or subdomain of it, connected. Only removed domains can be released. | Remove that organisation's domain first, then release it. |
| "There is no removed, previously verified record of that domain to release." | No organisation ever verified this domain, or it has already been released. | Check the spelling. If nobody verified it before, the new owner can add it without a release. |
| "Enter a domain like example.com.au — no http://, @ or spaces." | The **Domain** box holds a web address or an email address instead of a domain. | Type only the domain. |
| "Could not load tenant email domains" | The list couldn't be read. The reason shows next to **Try again**. | Click **Try again**. |

### Rules behind it
- Only platform admins can list, pause, resume or release domains, and the page's route admits no other role. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"if not public.has_role(auth.uid(), 'platform_admin') then raise exception 'not_authorised'"` ; `src/App.tsx` · `"<Route path="/admin/email-domains" element={<ModuleRoute roles={["platform_admin"]}>"`
- The sidebar link shows in the PRTCAS view to admins whose login is in the PRTCAS organisation, which includes company admins who can't open the page. — *Source:* `src/components/AppSidebar.tsx` · `"route: "/admin/email-domains", group: "platform", lead: true, prtcasOnly: true, show: (c) => c.isPlatformAdmin"` ; `src/components/AppSidebar.tsx` · `"const isPlatformAdmin = isAdmin && (devBypass || !!tenant?.is_platform);"`
- While a domain is paused, the tenant's campaign and CRM email is held, and its other email goes from the platform address with the tenant's reply-to address. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"return jsonb_build_object('mode', 'hold', 'reason', 'domain_paused'"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"return jsonb_build_object('mode', 'platform', 'reason', 'domain_paused'"`
- A domain is paused automatically when, over the window, it sent at least the minimum number of emails and its hard-bounce or complaint rate is over the limit. By default the window is 7 days, the minimum is 200 emails, and the limits are 5% hard bounces and 0.1% complaints. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"s.window_days := 7; s.min_sends := 200; s.bounce_rate_threshold := 0.05; s.complaint_rate_threshold := 0.001;"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"case when c.n_sent > 0 and c.n_sent >= s.min_sends"`
- Domains are checked every hour, and again whenever a bounce or complaint is recorded. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"perform cron.schedule('evaluate-tenant-email-reputation', '23 * * * *',"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"if v_tenant is not null and v_new > 0 then v_eval := public.evaluate_tenant_email_reputation(v_tenant); end if;"`
- An automatic pause notifies every platform admin, with a link to this page, and the tenant's company admins. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"'Email domain paused: ' || d.domain"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"case when u.is_platform then '/admin/email-domains' else '/settings/email-domain' end"`
- After you resume a domain, the automatic check counts only email sent since the resume, so the bounces you reviewed don't pause it again. The rates in the list still cover the full 7 days. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"select * into r from public._tenant_email_rates(p_tenant_id, d.resumed_at);"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"cross join lateral public._tenant_email_rates(d.tenant_id) r"`
- Resuming sends or discards all of the tenant's held email at once. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"perform public.enqueue_email(h.queue_name, h.payload || jsonb_build_object('queued_at', now()));"` ; `src/pages/admin/TenantEmailDomains.tsx` · `"Discard them (recorded as not sent)"`
- **Resume** stays greyed out until **What was reviewed** has text and, when email is held, you have chosen what happens to it. — *Source:* `src/pages/admin/TenantEmailDomains.tsx` · `"disabled={!note.trim() || release === null || resume.isPending}"`
- The pause reason, the review note, and who paused and resumed the domain are kept on the domain's record. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"paused_reason = trim(p_reason), paused_by = auth.uid()"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"resumed_by = auth.uid(), resume_note = trim(p_note)"`
- A domain that another organisation once verified can't be added by anyone else until a platform admin releases it, because its DNS may still carry that organisation's DKIM records. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"domain_previously_verified: that domain was verified by another organisation on this platform."` ; `src/pages/admin/TenantEmailDomains.tsx` · `"because its DNS may still carry"`
- Release marks the removed, previously verified records of the domain, and of its parent and subdomains, as released and stores your note. Nothing is deleted. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"where o.removed_at is not null and o.ever_verified and o.transfer_released_at is null"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"transfer_note = trim(p_note)"`
- A claim that hasn't verified within 7 days of being added expires and is removed automatically. Until then the row shows "Unverified claim" with the time left. — *Source:* `src/pages/admin/TenantEmailDomains.tsx` · `"A claim that has not verified within 7 days of being added expires and is removed automatically"` ; `src/pages/admin/TenantEmailDomains.tsx` · `"Unverified claim"`

### Not available
> The **Tenant email domains** link also shows in the sidebar for company admins of the PRTCAS organisation, but the page is for platform admins only and sends them to the dashboard. If you need it, ask a platform admin whose own login is in the PRTCAS organisation to give your login the platform_admin role; if there is none, the platform's engineering team has to add it in the database. (GAP-079, GAP-080)

### Related
- [Remove a sending domain from a tenant](#remove-a-sending-domain-from-a-tenant)
- [PRTCAS access, views and staff](access-views-and-staff.md)

### Help guide
```help-guide
id: op-email-domain-pause
version: 1
keywords: [email domain, sending domain, pause, resume, bounce, complaint, held email, auto-paused, release domain, new owner, tenant email domains]
roles: [platform_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/email-domains
```

## Remove a sending domain from a tenant

### What it's for
Take a sending domain away from an organisation, for example one that claimed a domain it doesn't own, so the real owner can add it.
The domain is deleted from Amazon SES, and the organisation's email goes from the platform address from then on.

### Who can do this
- Platform admins only. Removing another organisation's domain is refused for anyone else.

### Before you start
- Amazon SES must be set up for the platform. If it isn't, nothing is removed and you see the first message in the table below.
- Tell the organisation first: its email switches to the platform address straight away, and any held email is discarded.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar (PRTCAS view) → **Platform** → **Tenant email domains** |

Page: `/admin/email-domains`

### Steps
1. In the sidebar, under **Platform**, click **Tenant email domains**. `→ /admin/email-domains`
2. On the domain's row, click **Remove**.
3. Type the domain exactly as shown in the box (**Type the domain to confirm**).
4. Click **Remove**.

### What you see after
- "{domain} removed" — the row leaves the list. The organisation's email goes from the platform address, and its held email is discarded.
- "The SES configuration set {name} could not be deleted ({reason}); it is unused and can be deleted in the AWS console." — shown as a warning after the domain is removed. The domain is gone; only an unused SES setting is left for someone with AWS access to delete.
- If the organisation had verified the domain, no other organisation can add it until you release it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Amazon SES is not configured for this platform (SES_AWS_ACCESS_KEY_ID / SES_AWS_SECRET_ACCESS_KEY are not set). Nothing was created or checked." | The platform's Amazon SES keys aren't set, so the domain couldn't be deleted. Nothing was removed. | Ask whoever manages the platform's server secrets to set the SES keys, then try again. |
| "Amazon SES did not delete the domain, so it was not removed: {reason}" | Amazon SES refused or failed the deletion. The domain is still connected. | Try again later. If it keeps failing, pass the reason to the engineers. |
| "The domain was deleted from Amazon SES but could not be marked removed here: {reason}" | The domain is gone from Amazon SES, but the platform still lists it. | Click **Remove** again. Repeating it is safe and finishes the removal. |
| "No email domain is set up." | The domain was already removed, for example by the organisation itself, or its claim expired. | Reload the page. |
| "Only a platform admin can remove another organisation's domain" | Your login doesn't hold the platform_admin role. | Ask an existing platform admin to remove it. |
| "The domain could not be removed" | The removal failed without a reason from the server. | Try again. |

### Rules behind it
- Only a platform admin can remove another organisation's domain. — *Source:* `supabase/functions/tenant-email-domain/index.ts` · `"Only a platform admin can remove another organisation's domain"`
- Without the Amazon SES keys, removal is refused and nothing changes. — *Source:* `supabase/functions/tenant-email-domain/index.ts` · `"if (!sesConfigured()) return json({ error: NOT_CONFIGURED, code: "ses_not_configured" }, 503);"`
- **Remove** stays greyed out until the typed domain matches, and the server checks it again. — *Source:* `src/pages/admin/TenantEmailDomains.tsx` · `"disabled={normaliseDomain(typed) !== row.domain || remove.isPending}"` ; `supabase/functions/tenant-email-domain/index.ts` · `"Type the domain exactly to confirm removal."`
- The domain is deleted from Amazon SES first. If that fails, nothing changes. — *Source:* `supabase/functions/tenant-email-domain/index.ts` · `"Amazon SES did not delete the domain, so it was not removed"`
- A domain already gone from Amazon SES counts as deleted, so a removal that stopped halfway can be repeated. — *Source:* `supabase/functions/_shared/ses-identity.ts` · `"if (e instanceof SesApiError && e.notFound) return "absent";"`
- The domain's record is kept as history and marked removed, and the organisation's held email is discarded. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"Mark removed (history kept). Held mail of the tenant is discarded"`
- With no active domain, the organisation's email goes from the platform address. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"'reason', 'no_custom_domain'"`

### Related
- [Pause, resume or release a tenant's sending domain](#pause-resume-or-release-a-tenants-sending-domain)
