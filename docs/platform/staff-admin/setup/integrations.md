---
title: Integrations, AI connection, email domain and API
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: []
routes: [/settings/integrations, /settings/ai-connection, /settings/email-domain, /api-integrations]
sources:
  - src/pages/IntegrationStatus.tsx
  - src/lib/integration-health.ts
  - supabase/functions/integration-health/index.ts
  - src/components/BetaIntegrationsBanner.tsx
  - src/components/QueryError.tsx
  - src/pages/AiConnection.tsx
  - supabase/migrations/20260815110000_mcp_ai_connection.sql
  - supabase/functions/_shared/tenant-ai.ts
  - src/pages/AppsModules.tsx
  - src/pages/EmailDomain.tsx
  - src/components/email-domain/DnsRecordsTable.tsx
  - src/hooks/use-email-domain.ts
  - supabase/functions/_shared/email-domain.ts
  - supabase/functions/tenant-email-domain/index.ts
  - supabase/migrations/20261001030000_tenant_email_domains.sql
  - src/pages/ApiIntegrations.tsx
  - src/lib/webhook-url.ts
  - supabase/functions/_shared/url-safety.ts
  - supabase/functions/deliver-webhooks/index.ts
  - supabase/functions/public-api/index.ts
  - supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql
  - supabase/migrations/20260910150000_phaseK_verification_hardening.sql
  - supabase/migrations/20260908150000_phaseF1_ops_inbox.sql
  - supabase/migrations/20260911090000_phaseL_ops_actions_act.sql
  - supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql
  - src/components/AppSidebar.tsx
  - src/lib/modules.ts
  - src/components/CommandPalette.tsx
  - src/App.tsx
covers: [integration-status, connect-ai, disconnect-ai, add-email-domain, remove-email-domain, api-client, webhook-endpoint]
gaps: [NEW-staff-admin-setup-71, NEW-staff-admin-setup-72, NEW-staff-admin-setup-73, NEW-staff-admin-setup-74, NEW-staff-admin-setup-75]
status: current
last_verified: 444becf
---

# Integrations, AI connection, email domain and API

These pages connect your organisation to services outside ProtectorCare. You can check which
platform integrations (email, SMS, Stripe, accounting and others) are working, run ProtectorCare's AI
features on your own AI account, send your organisation's email from your own domain, and give other
systems access through the API and webhooks. The API page also holds the automated decision-making
register behind your privacy policy. All four pages are for company admins and platform admins only;
managers can't open them. The platform integrations themselves are set up by ProtectorCare: on the
Integrations Status page you can see their state, but you can't change it.

## Check which integrations are live

### What it's for
See which integrations are Live, Beta, Manual (beta), Planned or Disabled, and whether a live check finds their credentials. Use it before you rely on email, SMS, Stripe payments or an accounting connection.

### Who can do this
- Company admins and platform admins. The route admits only these roles, and the live check refuses anyone else.
- The page is read-only for you. Only PRTCAS operators see an **Edit** button on each card.

### Before you start
Nothing is needed. Opening the page changes nothing.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | At the bottom of the sidebar, click your name (the **Settings menu**) → **Integrations** |
| Company admin or platform admin, when the yellow beta banner shows | **See current status** in the banner at the top of the page |
| Manager | You can't open this page: it sends you to your home page. Ask a company admin. |

Page: `/settings/integrations`

### Steps
1. At the bottom of the sidebar, click your name (the **Settings menu**) and choose **Integrations**. `→ /settings/integrations`
2. Read the badge on each card: **Live**, **Beta**, **Manual (beta)**, **Planned** or **Disabled**.
3. If a card has a **Live check:** line, read it. It says whether the server credentials for that integration are present right now.
4. If a card has a **What you should do:** box, follow it.

### What you see after
- Each badge is explained under the card's name: **Live** "Fully operational", **Beta** "Working, not battle-tested", **Manual (beta)** "Functionality exists; integration step done by humans during beta", **Planned** "On the roadmap, not yet built", **Disabled** "Explicitly turned off".
- When a live check fails, the card shows a red badge such as **Not configured**, **Degraded** or **Partly configured**, and "Down — not working right now" under its name, whatever its written status says.
- When the live check answers, the email, SMS, Stripe and accounting cards always show its result. The bank feeds card shows one only when bank feeds aren't set up. Each card also shows "Last updated {date}", the date its text was last changed.
- The **You're in beta** box says you'll be told as each integration goes fully live, but changing a card sends no notification. Check this page again before you rely on an integration.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {what}" | When it names the live integration checks, the live check didn't answer: no card shows a **Live check:** line, but the written statuses still show. When it names the integration status, the list itself couldn't be read. Either way it is a loading error, not an empty list. | Click **Try again**. If it keeps failing, contact ProtectorCare support. |

### Rules behind it
- Only company admins and platform admins can open the page. — *Source:* `src/App.tsx` · `"path="/settings/integrations" element={<ModuleRoute roles={["company_admin", "platform_admin"]}>"`
- The live check reports only whether each integration's server credentials are present, never their values, and it refuses anyone who is not a company admin or platform admin. — *Source:* `supabase/functions/integration-health/index.ts` · `"Only organisation administrators can view integration health."`
- A failed live check overrides the written status on the card. — *Source:* `src/lib/integration-health.ts` · `"A row whose credentials are missing is shown as down, whatever its"`
- Only PRTCAS operators can change a card's state or text, and each change is written to the audit log. — *Source:* `src/pages/IntegrationStatus.tsx` · `"isOperator && <Button"` ; `supabase/migrations/20260930040200_platform_ops_monitoring_billing.sql` · `"'integration_status_updated'"`

### Related
- [Send email from your own domain](#send-email-from-your-own-domain)
- [Connect your own AI (Anthropic, OpenAI, MCP or Ollama)](#connect-your-own-ai-anthropic-openai-mcp-or-ollama)

### Help guide
```help-guide
id: integration-status-check
version: 1
keywords: [integration, integrations, live, beta, status, stripe, email, sms, accounting, proda, manual, not configured]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/integrations
```

## Connect your own AI (Anthropic, OpenAI, MCP or Ollama)

### What it's for
Run the AI features in ProtectorCare on your organisation's own AI account and key instead of ProtectorCare's. The page lists what runs on your connection, including the in-app assistant, the help assistant's AI, automation agents and form generation.

### Who can do this
- Company admins and platform admins. The route admits only these roles, and the server refuses anyone else. A platform admin connects their own organisation's AI.
- **Apps & modules** shows it as a free add-on. The page itself isn't switched on or off as a module: you can always open it. Only the **MCP / AI Connection** sidebar link needs that module switched on.

### Before you start
- For **Anthropic (Claude)** or **OpenAI (ChatGPT)**, have an API key from that provider ready.
- For **MCP endpoint** or **Ollama (self-hosted)**, have the endpoint's address ready. It must start with https://.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Platform** → **Apps & modules** (followed by your organisation's name) → **Connect API/MCP — free**, or **Manage connection** once connected |
| Company admin or platform admin, MCP module on | Sidebar → **AI & Automation** → **MCP / AI Connection** |
| Company admin or platform admin, any page | Ctrl/Cmd+K → **Navigation** → **MCP / AI Connection** |
| Manager | You can't open this page: it sends you to your home page. Ask a company admin. |

Page: `/settings/ai-connection`

### Steps
1. In the sidebar, open **Apps & modules** and click **Connect API/MCP — free**. `→ /settings/ai-connection`
2. In **Connect**, choose the **Provider**: **Anthropic (Claude)**, **OpenAI (ChatGPT)**, **MCP endpoint** or **Ollama (self-hosted)**.
3. If you want a particular model, type its name in **Model (optional)**.
4. For Anthropic or OpenAI, paste the key into **API key**. For an MCP endpoint or Ollama, type the address into **Endpoint URL (https)**.
5. Click **Connect**.

### What you see after
- "Connection saved — it will be verified on first use" — the connection is saved, and **Status** shows **connected, not yet verified**.
- **Status** changes to **connected & verified** only after a real AI call through your connection succeeds. If a call fails, **Status** goes back to **connected, not yet verified** and shows "Last attempt failed: {error}". The call is not re-run on ProtectorCare's AI.
- To change the connection later, use **Update connection** and click **Save changes**. The form doesn't load your current settings: **Provider** starts at **Anthropic (Claude)** and the other boxes start empty, and saving replaces the provider, model and endpoint with what the form holds. Choose the provider again and re-type the model and endpoint each time (NEW-staff-admin-setup-71). Leave **API key** blank to keep the stored key.
- To stop using your own AI, click **Disconnect and delete credential**.
- Saving any change clears the verification until the next successful call.
- **Status** also says whether the help assistant runs on this connection: "The help assistant's AI uses this connection · model {model}" when it does.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "endpoint URL must be https" | The endpoint address doesn't start with https://. | Use the endpoint's https:// address, then click **Connect** again. |
| "forbidden: company_admin required to configure an AI connection" | Your login is not a company admin or platform admin. | Ask a company admin to connect it. |
| "Last attempt failed: {error}" | A real call through your connection failed: for example the key is wrong, the account has no credit, the model doesn't exist, or the provider was busy. | Check the key, credit and model with your AI provider, then update the connection. |
| "Your organisation's saved AI key couldn't be read, so nothing was sent — and nothing was sent to ProtectorCare's AI instead. An admin can re-enter the key under Settings → AI connection." | The stored key could not be decrypted, so AI calls stop rather than move to ProtectorCare's AI. | Choose your **Provider** again, paste the key into **API key** and click **Save changes**. |
| "Couldn't load {what}" | The status of your AI connection couldn't be checked. It does not mean you have no connection. | Click **Try again** before you connect again. |

### Rules behind it
- The key is encrypted before it is stored, and no one using the app can read it back. The page only shows whether a key is stored. — *Source:* `supabase/migrations/20260815110000_mcp_ai_connection.sql` · `"v_enc := pgp_sym_encrypt(btrim(_api_key), v_key);"`
- A blank API key on an existing connection keeps the stored key. — *Source:* `supabase/migrations/20260815110000_mcp_ai_connection.sql` · `"if coalesce(btrim(_api_key), '') <> '' then"`
- **Save changes** replaces the provider, model and endpoint with what the form holds, and the form always starts at Anthropic with the other boxes empty. An empty model clears the saved one. — *Source:* `src/pages/AiConnection.tsx` · `"const [provider, setProvider] = useState<string>("anthropic");"` ; `supabase/migrations/20260815110000_mcp_ai_connection.sql` · `"provider = excluded.provider,"` ; `supabase/migrations/20260815110000_mcp_ai_connection.sql` · `"model = excluded.model,"`
- Endpoint addresses must be https. — *Source:* `supabase/migrations/20260815110000_mcp_ai_connection.sql` · `"raise exception 'endpoint URL must be https'"`
- Saving any change clears the verified mark. Only the server, after a real call through your connection, can set it again, and a failed call clears it. — *Source:* `supabase/migrations/20260815110000_mcp_ai_connection.sql` · `"verified_at = null,"` ; `supabase/migrations/20260815110000_mcp_ai_connection.sql` · `"Only an edge function that actually made the call may set verified_at"` ; `supabase/migrations/20260815110000_mcp_ai_connection.sql` · `"set verified_at = case when _ok then now() else null end,"`
- A call on your connection that fails is never re-run on ProtectorCare's AI key. — *Source:* `supabase/functions/_shared/tenant-ai.ts` · `"A tenant connection that FAILS never silently falls back to the platform key."`
- **Connect** stays greyed out until the provider's required box (endpoint or key) is filled. — *Source:* `src/pages/AiConnection.tsx` · `"(!p.needsUrl || endpointUrl.trim().length > 0) &&"`

### Related
- [Disconnect your AI connection](#disconnect-your-ai-connection)
- [Check which integrations are live](#check-which-integrations-are-live)

### Help guide
```help-guide
id: connect-own-ai
version: 1
keywords: [ai, ai connection, claude, anthropic, openai, chatgpt, api key, mcp, ollama, own key, not verified, byo ai]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/ai-connection
```

## Disconnect your AI connection

### What it's for
Stop using your own AI account and delete the stored key. AI features then go back to ProtectorCare's own AI, where the platform has one set up.

### Who can do this
- Company admins and platform admins. The route admits only these roles, and the server refuses anyone else.

### Before you start
- **Status** shows **connected & verified** or **connected, not yet verified**.
- There is no confirmation step: the click deletes the connection straight away.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Platform** → **Apps & modules** → **Manage connection** |
| Company admin or platform admin, any page | Ctrl/Cmd+K → **Navigation** → **MCP / AI Connection** |
| Manager | You can't open this page. Ask a company admin. |

Page: `/settings/ai-connection`

### Steps
1. Open the AI connection page. `→ /settings/ai-connection`
2. In **Status**, click **Disconnect and delete credential**.

### What you see after
- "Disconnected — your credential has been deleted" — the connection and its key are deleted, and **Status** shows **not connected**.
- To use your own AI again, fill in **Connect** again with the key or endpoint.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "forbidden: company_admin required" | Your login is not a company admin or platform admin. | Ask a company admin. |

### Rules behind it
- Disconnecting deletes the connection and its key rather than switching it off. — *Source:* `supabase/migrations/20260815110000_mcp_ai_connection.sql` · `"delete from public.tenant_ai_connections where tenant_id = v_tenant;"`
- With no connection of your own, AI features use ProtectorCare's key when one is set up. — *Source:* `supabase/functions/_shared/tenant-ai.ts` · `"and through the platform's key only when they have not."`

### Not available
> After you disconnect, the page says AI-assisted onboarding uses a monthly fair-use allowance, and the add-on card on Apps & modules says the same. Nothing measures or limits AI use against such an allowance today. (NEW-staff-admin-setup-72)

### Related
- [Connect your own AI (Anthropic, OpenAI, MCP or Ollama)](#connect-your-own-ai-anthropic-openai-mcp-or-ollama)
- Guide `connect-own-ai`

## Send email from your own domain

### What it's for
Add your organisation's domain so its email goes out from your own address, then publish the DNS records and check that it verifies. Once verified, invoices, statements, payslips, notices, messages, campaigns and workflow email go from your domain; sign-in and account email always comes from the platform address.

### Who can do this
- Company admins of your organisation. Only they can add a domain.
- Platform admins can open the page, check the status and remove a domain, but they can't add one on an organisation's behalf.

### Before you start
- You need access to your domain's DNS settings, where you add records.
- Use a domain your organisation owns. Free email providers (Gmail, Outlook, Yahoo, iCloud) can't be used, and each organisation can have one domain.
- If the page shows **Amazon SES is not configured**, a domain can't be added or verified yet. This is a platform setting: contact ProtectorCare support.

### Where
| You are | How to get there |
|---|---|
| Company admin | At the bottom of the sidebar, click your name (the **Settings menu**) → **Email domain** |
| Platform admin | The same way. You can check and remove a domain, but not add one. |
| Manager | You can't open this page: it sends you to your home page. Ask a company admin. |

Page: `/settings/email-domain`

### Steps
1. At the bottom of the sidebar, click your name (the **Settings menu**) and choose **Email domain**. `→ /settings/email-domain`
2. In **Add your domain**, type your domain in **Domain**.
3. If you want, fill in **From name**, **From address** (the part before the @) and **Reply-to (optional)**.
4. Click **Add domain**.
5. Under **DNS records to add at your DNS provider**, add each record at your DNS provider, copying its **Type**, **Name / host** and **Value**.
6. Click **Check status** until the badge next to your domain shows **Verified**.

### What you see after
- "{domain} added — publish the DNS records below, then check status" — the domain shows **Waiting for DNS** and lists the records to publish. The **DMARC** record is marked **recommended**: skip it if your domain already has a DMARC record.
- "Status: {status}" after each **Check status**. "Pending domains are re-checked automatically every 30 minutes." When Amazon SES confirms the records, the badge shows **Verified** and your email starts going from your domain.
- The domain must verify within 7 days of being added, or the claim expires and is removed. Company admins are notified a day before. A verified domain never expires.
- **Which address your email comes from** shows the address used right now for **Invoices, statements, payslips and notices** and for **Messages, campaigns and workflow email**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter a domain like example.com.au — no http://, @ or spaces." | You typed a web address, an email address or a name with spaces. | Type only the domain. |
| "Free email providers (Gmail, Outlook, Yahoo, iCloud…) cannot be used. Use a domain your organisation owns." | The domain belongs to a free email service. | Use your organisation's own domain. |
| "That is a domain ending (like com.au), not your organisation's domain." | You typed only the ending. | Type the full domain. |
| "Amazon SES is not configured for this platform, so a domain cannot be added or verified yet." | ProtectorCare's email service is not set up, so **Add domain** is greyed out. | Contact ProtectorCare support. |
| "Bounce and complaint tracking (Amazon SNS) is not configured, so a domain cannot be added yet." | A platform setting is missing, so **Add domain** is greyed out. | Contact ProtectorCare support. |
| "The email configuration could not be checked, so a domain cannot be added right now." | The page couldn't ask whether ProtectorCare's email service is set up. A red **Could not check the email configuration** box shows the reason. | Click **Try again** in that box. If it keeps failing, contact ProtectorCare support. |
| "Only a company admin of this organisation can add an email domain (platform admins cannot add one on an organisation's behalf)." | You are signed in as a platform admin without the company admin role. | Ask a company admin of the organisation to add it. |
| "that domain is already set up by another organisation" | Another organisation on ProtectorCare has this domain. | If the domain is yours, contact ProtectorCare support. |
| "that domain overlaps a domain another organisation has set up" | Another organisation has verified a parent domain or subdomain of it. | If the domain is yours, contact ProtectorCare support. |
| "that domain was verified by another organisation on this platform. A platform admin must confirm the new owner and release it (Tenant email domains) before it can be added" | Another organisation verified this domain before. | Contact ProtectorCare support to confirm you own it. |
| "This domain is already registered in the platform's Amazon SES account (an earlier setup that was not removed). Ask platform support to remove it, then try again." | An old setup of this domain was never removed. | Contact ProtectorCare support, then add it again. |
| "Amazon SES has not returned the DKIM records for this domain yet. Use “Check status” to fetch them." | The records aren't ready yet. | Click **Check status**. |
| "Verification failed" | Amazon SES could not confirm the DKIM records, or the domain overlaps one another organisation has verified (a red box under the domain says so). | Check each record against the table exactly, then click **Check status**. |
| "Amazon SES has no identity for this domain. Remove it and add it again." | The domain is missing on the email service. | Click **Remove domain**, then add it again and publish the new records. |
| "This domain overlaps a domain another organisation on this platform has verified, so it cannot be used. Contact platform support." | Another organisation has verified this domain, or a parent domain or subdomain of it, so yours shows **Verification failed** even if your records are right. | If the domain is yours, contact ProtectorCare support. |
| "Email is being signed for {domain}. The MAIL FROM records (mail.{domain}) are not verified yet" | Email already goes from your domain, but bounces use Amazon's address. | Publish the **MAIL FROM** and **SPF** records from the table. |
| "Status check failed: {detail}" | Amazon SES didn't answer the check. | Try **Check status** again later. |

### Rules behind it
- Only your organisation's own company admins can add a domain. — *Source:* `supabase/functions/tenant-email-domain/index.ts` · `"Only a company admin of this organisation can add an email domain."` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"only the tenant's OWN company admins add (or re-add) a claim"`
- An organisation has one active domain. Remove the current one before you add another. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"domain_exists: remove the current email domain before adding another"`
- A domain counts as verified when Amazon SES confirms its DKIM records. MAIL FROM records that are still pending only mean bounces use Amazon's address. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"v_status := case when v_dkim = 'SUCCESS' and coalesce(p_verified_for_sending, false) then 'verified'"`
- A domain that overlaps one another organisation has verified (the same domain, a parent or a subdomain) is never marked verified. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"if another tenant has verified an overlapping domain (and it has not"`
- An unverified claim expires 7 days after it is added. Once a domain has verified, it never expires. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"claim_expires_at      timestamptz default (now() + interval '7 days')"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"claim_expires_at = case when ever_verified or v_status = 'verified' then null else claim_expires_at end"`
- The address is chosen when each email is sent. Until the domain is verified, the platform address is used, and sign-in and account email always uses the platform address. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"if d.status <> 'verified' then"` ; `supabase/functions/_shared/email-domain.ts` · `"Platform email (sign-in, account) always uses the platform address."`
- Pending domains are re-checked every 30 minutes, and verified domains at least once a day, so a domain whose records were taken down falls back to the platform address. — *Source:* `supabase/functions/tenant-email-domain/index.ts` · `"refresh_pending  service role only (pg_cron, every 30 min)"`

### Related
- [Change the sender name, address or reply-to](#change-the-sender-name-address-or-reply-to)
- [Check deliverability and a paused email domain](#check-deliverability-and-a-paused-email-domain)
- [Remove your email domain](#remove-your-email-domain)

### Help guide
```help-guide
id: email-domain-add
version: 1
keywords: [email domain, own domain, dns, dkim, ses, from address, sender, verify domain, send email, custom domain]
roles: [company_admin]
modules: []
surface: desktop
route: /settings/email-domain
```

## Change the sender name, address or reply-to

### What it's for
Change the name, the address before the @ and the reply-to address that your organisation's email uses on your own domain.

### Who can do this
- Company admins and platform admins. The server refuses anyone else.

### Before you start
- A domain is set up on the **Email domain** page. It doesn't have to be verified yet.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | At the bottom of the sidebar, click your name (the **Settings menu**) → **Email domain** |
| Manager | You can't open this page. Ask a company admin. |

Page: `/settings/email-domain`

### Steps
1. At the bottom of the sidebar, click your name (the **Settings menu**) and choose **Email domain**. `→ /settings/email-domain`
2. Under **Sender**, change **From name**, **From address** or **Reply-to (optional)**.
3. Click **Save sender**.

### What you see after
- "Sender saved" — email from your domain uses the new sender from now on. **Which address your email comes from** shows the result once the domain is verified.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Keep the name to 80 characters." | **From name** is too long. | Shorten it. |
| "The name cannot contain quotes, < or >." | **From name** has a character that isn't allowed. | Remove it. |
| "Enter the part before the @, e.g. hello." | **From address** is empty. | Type the part before the @. |
| "Use letters, numbers, dots, dashes, + or _ (e.g. hello, care.team)." | **From address** has a character that isn't allowed. | Use only those characters. |
| "Enter a valid email address." | **Reply-to (optional)** isn't a full email address. | Type a full address, or leave it empty. |
| "Add an email domain first." | There is no domain to change. | [Send email from your own domain](#send-email-from-your-own-domain) first. |

### Rules behind it
- An empty **From name** uses your organisation's name, and an empty **From address** uses hello. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"select coalesce(nullif(trim(d.from_name), ''), t.name) into v_name"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"lower(coalesce(nullif(trim(p_from_local_part), ''), 'hello'))"`
- Only company admins and platform admins can change the sender. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"not_authorised: only a company admin can change the sender"`
- **Save sender** stays greyed out while any box shows an error. — *Source:* `src/pages/EmailDomain.tsx` · `"disabled={!!err || save.isPending}"`

### Related
- [Send email from your own domain](#send-email-from-your-own-domain)

## Check deliverability and a paused email domain

### What it's for
See your organisation's email bounce and complaint rates, and what happens when sending from your domain is paused for a review.

### Who can do this
- Company admins and platform admins can see it. Only a platform admin (PRTCAS) can resume a paused domain.

### Before you start
Nothing is needed. The **Deliverability** card shows even before you add a domain, because it counts all your organisation's email.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | At the bottom of the sidebar, click your name (the **Settings menu**) → **Email domain** |
| Manager | You can't open this page. Ask a company admin. |

Page: `/settings/email-domain`

### Steps
1. At the bottom of the sidebar, click your name (the **Settings menu**) and choose **Email domain**. `→ /settings/email-domain`
2. In the **Deliverability** card, read **Sent**, **Hard bounces**, and the bounce and complaint rates next to their limits.
3. If a red alert says sending from your domain is paused, read the reason under it.

### What you see after
- "Above either limit, campaign / CRM email from your domain pauses automatically for a review." Until enough email has been sent, the card says "Automatic pausing applies from {n} emails ({sent} so far)."
- When the domain is paused, the page shows "Sending from {domain} is paused for a deliverability review" and a **Paused** badge. Messages, campaigns and workflow email are held, not sent. Invoices, statements and other one-to-one email still go out from the platform address.
- Company admins get a notification titled "Email domain paused: {domain}".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Sending from {domain} is paused for a deliverability review" | Too many of your emails bounced or drew complaints. | You can't resume it yourself. Fix the cause (for example remove addresses that bounce), then contact ProtectorCare support: a platform admin reviews it, resumes the domain, and either sends or discards the held email. |

### Rules behind it
- By default, the domain is paused when, over the last 7 days and at least 200 sent emails, the hard-bounce rate is above 5% or the complaint rate is above 0.1%. The card shows the limits in force. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"min_sends                int not null default 200"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"bounce_rate_threshold    numeric not null default 0.05"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"complaint_rate_threshold numeric not null default 0.001"`
- While paused, campaign and CRM email is held; your other email goes from the platform address. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"PAUSED + category 'crm'                → HOLD (not sent at all)"`
- Only a platform admin resumes a paused domain. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"Only a platform admin resumes."`
- After a review, only email sent since the review counts towards pausing again. — *Source:* `src/pages/EmailDomain.tsx` · `"only email sent after it counts towards automatic pausing"`

### Related
- Guide `email-domain-add` · [Send email from your own domain](#send-email-from-your-own-domain)

### Help guide
```help-guide
id: email-domain-paused
version: 1
keywords: [paused, email paused, domain paused, deliverability, bounce, bounces, complaint, complaint rate, held email, emails not sending]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/email-domain
```

## Remove your email domain

### What it's for
Delete your sending domain so your organisation's email goes from the platform address again. Any email held for a review is discarded.

### Who can do this
- Company admins and platform admins. The server refuses anyone else.

### Before you start
- A domain is set up on the **Email domain** page. **Remove domain** is greyed out while Amazon SES is not configured.
- Removing it deletes it from Amazon SES straight away. To use it again, a company admin adds it again and publishes its DNS records, which may change.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | At the bottom of the sidebar, click your name (the **Settings menu**) → **Email domain** |
| Manager | You can't open this page. Ask a company admin. |

Page: `/settings/email-domain`

### Steps
1. At the bottom of the sidebar, click your name (the **Settings menu**) and choose **Email domain**. `→ /settings/email-domain`
2. Click **Remove domain**, next to **Check status**.
3. Type the domain exactly as shown in the box (**Type the domain to confirm**).
4. Click **Remove**.

### What you see after
- "{domain} removed" — your email goes from the platform address straight away, and the domain is listed under **Previous domains**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Type the domain exactly to confirm removal." | The typed text doesn't match the domain. | Type the domain exactly as shown. |
| "Amazon SES did not delete the domain, so it was not removed: {detail}" | The email service refused, so nothing changed. | Try again later. If it keeps failing, contact ProtectorCare support. |
| "No email domain is set up." | There is no domain to remove. | Nothing to do. |

### Rules behind it
- The domain is deleted from Amazon SES first, and only then marked removed; the record is kept as history. — *Source:* `supabase/functions/tenant-email-domain/index.ts` · `"Amazon SES did not delete the domain, so it was not removed"` ; `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"Mark removed (history kept)."`
- Email held for a review is discarded when the domain is removed. — *Source:* `supabase/migrations/20261001030000_tenant_email_domains.sql` · `"Held mail of the tenant is discarded"`
- **Remove** stays greyed out until the typed text matches the domain. — *Source:* `src/pages/EmailDomain.tsx` · `"disabled={normaliseDomain(typed) !== domain || remove.isPending}"`

### Related
- [Send email from your own domain](#send-email-from-your-own-domain)

### Help guide
```help-guide
id: email-domain-remove
version: 1
keywords: [remove domain, delete domain, email domain, stop sending, platform address]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings/email-domain
```

## Create or revoke an API client

### What it's for
Create a client ID and secret so another system can use ProtectorCare's API with only the scopes you choose. The secret is shown once, and revoking a client cuts that system off.

### Who can do this
- Company admins and platform admins. The route admits only these roles, and the server refuses anyone else.

### Before you start
- Know which scopes the other system needs: `roster:read`, `claims:read`, `participants:read`, `bookings:write` and `provider:read`.
- Be ready to store the secret straight away. It is shown only once.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Platform** → **API & Integrations** |
| Company admin or platform admin, any page | Ctrl/Cmd+K → **Navigation** → **API & Webhooks** |
| Manager | You can't open this page: it sends you to your home page. Ask a company admin. |

Page: `/api-integrations`

### Steps
1. In the sidebar, open **Platform** → **API & Integrations**. `→ /api-integrations`
2. In **API clients**, click **Client**.
3. In **New API client**, type a name in **Integration name**.
4. Under **Scopes**, tick only the scopes the other system needs.
5. Keep **Sandbox (real reads, simulated writes — nothing is ever created)** ticked while you test. Untick it for live use.
6. Click **Create**.
7. In **Copy the secret NOW**, copy the **client_id** and the **client_secret** and store them, then click **I've stored it**.
8. To revoke a client, click **Revoke** on its row, then click **Revoke client**.

### What you see after
- The new client is listed with its client ID and scopes, a **sandbox** badge if it is a sandbox client, and **never used** until the other system first asks for a token.
- After **Revoke client**: "Client revoked — existing tokens die within the hour." In fact the API refuses that client's tokens straight away (NEW-staff-admin-setup-73). The row shows **revoked**, and this can't be undone: create a new client to reconnect.
- The API address is shown under the page title. The other system swaps its client ID and secret for a token that lasts one hour.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Name the integration" | **Integration name** is empty. | Type a name, then click **Create**. |
| "only admins can create API clients" | Your login is not a company admin or platform admin. | Ask a company admin. |
| "Couldn't load {what}" | The list of API clients couldn't be read. It doesn't mean there are no clients. | Click **Try again**. |

### Rules behind it
- The secret is shown once; only its hash is stored. — *Source:* `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"The secret appears ONCE, here. Only its hash is stored."`
- Only these five scopes exist. — *Source:* `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"v_allowed text[] := array['roster:read','claims:read','participants:read','bookings:write','provider:read'];"`
- A new client starts with **Sandbox** ticked and the `roster:read` and `claims:read` scopes. — *Source:* `src/pages/ApiIntegrations.tsx` · `"scopes: ["roster:read", "claims:read"] as string[], sandbox: true"`
- A token lasts one hour. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"now() + interval '1 hour'"`
- Revoking takes effect at once: tokens the client already holds are refused too. — *Source:* `supabase/migrations/20260910150000_phaseK_verification_hardening.sql` · `"and c.revoked_at is null;   -- revoking the client kills live tokens too"`
- A sandbox client reads real data, but its writes are only simulated. — *Source:* `supabase/functions/public-api/index.ts` · `"a sandbox POST never creates anything"`
- Each client can make 60 requests a minute. — *Source:* `supabase/functions/public-api/index.ts` · `"60 requests per minute per client"`

### Related
- [Add, disable or redeliver a webhook](#add-disable-or-redeliver-a-webhook)
- [Update the automated decision-making register](#update-the-automated-decision-making-register)

### Help guide
```help-guide
id: api-client-create
version: 1
keywords: [api, api client, client id, client secret, secret, integration, oauth, sandbox, scopes, revoke, token]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /api-integrations
```

## Add, disable or redeliver a webhook

### What it's for
Send signed event notifications to another system's web address, and turn them off or resend them when needed. The events are `shift.completed`, `timesheet.approved`, `claim.rejected`, `booking.confirmed`, `screening.expiring` and `incident.reported`. `incident.reported` means a regulator notification is falling due, not that an incident has just been reported (NEW-staff-admin-setup-75): see Rules behind it.

### Who can do this
- Company admins and platform admins. The route admits only these roles, and only they can add or change an endpoint.

### Before you start
- Have the receiving system's web address ready. It must be a public https:// address.
- Decide which events it needs.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Platform** → **API & Integrations** |
| Company admin or platform admin, any page | Ctrl/Cmd+K → **Navigation** → **API & Webhooks** |
| Manager | You can't open this page: it sends you to your home page. Ask a company admin. |

Page: `/api-integrations`

### Steps
1. In the sidebar, open **Platform** → **API & Integrations**. `→ /api-integrations`
2. In **Webhook endpoints**, click **Endpoint**.
3. In **New webhook endpoint**, type the address in **URL (https)**.
4. Under **Events**, tick the events to send.
5. Click **Add**.
6. Click **Secret** on the endpoint's row to copy its signing secret, and give it to the receiving system so it can check each delivery's signature.
7. To stop deliveries, click **Disable** on the row. Click **Re-enable** to start them again.
8. To resend a delivery that has stopped retrying (marked `dead`), find it under **Recent deliveries** and click **Redeliver**.

### What you see after
- "Endpoint added — the signing secret is in the list below." — the endpoint is listed as **active**, with its events.
- "Endpoint disabled — no further deliveries." or "Endpoint re-enabled — the failure counter was reset." after **Disable** or **Re-enable**. A disabled endpoint shows the reason under it, for example "disabled by an administrator".
- "Queued for redelivery (endpoint re-armed if the breaker had tripped)." — the delivery is tried again on the next run, within about 5 minutes.
- After 10 failed deliveries in a row, the endpoint is disabled and your organisation's managers and admins get a notification titled "Webhook endpoint disabled". If a delivery finds that the address leads to a private or internal address, the endpoint is disabled straight away and the notification is titled "Webhook endpoint blocked".
- Under **Recent deliveries**, each delivery shows `delivered`, `pending` (still being retried) or `dead` (no more retries), with its number of attempts and the last error.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Webhook URL rejected: {reason}" | The address is not a public https:// address: for example it uses http://, has no full host name, or points at a private or internal address. | Use the receiving system's public https:// address. |
| "Subscribe to at least one event" | No event is ticked. | Tick at least one event, then click **Add**. |
| "circuit breaker: {n} consecutive delivery failures (last: {error})" | Deliveries kept failing, so the endpoint was disabled. | Fix the receiving system, then click **Re-enable**, or click **Redeliver** on a `dead` delivery to resend it, which also turns the endpoint back on. |
| "blocked destination: {reason}" | When a delivery was tried, the address pointed at a private or internal address, so the endpoint was disabled. | Change the receiving system to a public https:// address, then add it as a new endpoint. |
| "endpoint disabled (circuit breaker)" | This delivery was waiting when its endpoint was disabled. | Click **Redeliver** once the receiving system works again. |

### Rules behind it
- Each delivery is signed with HMAC-SHA256 in an X-Signature header, and receivers should reject anything older than 5 minutes. — *Source:* `src/pages/ApiIntegrations.tsx` · `"reject anything older than 5 minutes"` ; `supabase/functions/deliver-webhooks/index.ts` · `"hmacSha256Hex(ep.secret"`
- The delivery worker runs every 5 minutes. A failed delivery is retried with growing waits of up to 24 hours, and gives up after 12 attempts. — *Source:* `supabase/functions/deliver-webhooks/index.ts` · `"const MAX_ATTEMPTS = 12;"` ; `supabase/functions/deliver-webhooks/index.ts` · `"Math.min(2 ** attempts, 1440)"` ; `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"select cron.schedule('deliver-webhooks', '*/5 * * * *', $$"`
- Ten failures in a row disable the endpoint and notify the organisation's managers and admins. — *Source:* `supabase/functions/deliver-webhooks/index.ts` · `"const BREAKER_THRESHOLD = 10;"`
- **Redeliver** also turns a disabled endpoint back on, even one you disabled yourself. Don't redeliver to an endpoint you switched off on purpose (NEW-staff-admin-setup-74). — *Source:* `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"Re-arm the endpoint if the breaker tripped."` ; `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"where id = d.endpoint_id and is_active = false;"`
- A delivery is marked `dead` after its last retry, or straight away when its endpoint was already disabled. **Redeliver** shows only on deliveries that are no longer being retried. — *Source:* `supabase/functions/deliver-webhooks/index.ts` · `"status: isDead ? "dead" : "pending","` ; `src/pages/ApiIntegrations.tsx` · `"(d.status === "failed" || d.status === "dead") &&"`
- `incident.reported` is not sent when an incident is reported. An hourly check sends it when a regulator notification for an incident is due within 48 hours, or overdue, and hasn't been submitted. `screening.expiring` is sent when a worker's cleared screening check expires within 14 days, or their screening is in a blocking state. Each is sent once per situation. — *Source:* `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"screening.expiring + incident.reported ride the ops-exception inserts"` ; `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"the sweep already dedupes, so the webhook fires once per situation."` ; `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` · `"incident_clock: a regulator notification due within 48h (or overdue) and"` ; `supabase/migrations/20260911090000_phaseL_ops_actions_act.sql` · `"screening_block: a cleared check expiring within 14 days, or a worker in a"` ; `supabase/migrations/20260908150000_phaseF1_ops_inbox.sql` · `"select cron.schedule('ops-inbox-sweep', '17 * * * *',"`
- **Events** starts with `claim.rejected` ticked. — *Source:* `src/pages/ApiIntegrations.tsx` · `"events: ["claim.rejected"] as string[]"`
- Redirects are never followed, and private, loopback and cloud-metadata addresses are refused. — *Source:* `supabase/functions/deliver-webhooks/index.ts` · `"Never follow redirects"` ; `supabase/functions/_shared/url-safety.ts` · `"cloud metadata hosts are not allowed"`
- Events fire from the records themselves, whichever screen changed them: for example `shift.completed` fires when a shift's status becomes completed. — *Source:* `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"Emitters, bound at the ROW so every path fires them."`
- **Recent deliveries** shows the last 30 deliveries and refreshes every minute. — *Source:* `src/pages/ApiIntegrations.tsx` · `".limit(30)"` ; `src/pages/ApiIntegrations.tsx` · `"refetchInterval: 60_000"`

### Related
- [Create or revoke an API client](#create-or-revoke-an-api-client)

### Help guide
```help-guide
id: webhook-endpoint-add
version: 1
keywords: [webhook, webhooks, endpoint, events, signing secret, redeliver, disable webhook, circuit breaker, notifications to another system]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /api-integrations
```

## Update the automated decision-making register

### What it's for
Record which automated or AI-driven features your organisation uses, and copy the matching paragraph into your privacy policy. The page says the paragraph belongs in your privacy policy under Australian Privacy Principle 1 (APP 1), mandatory from 10 December 2026, and that every NDIS provider is an APP entity (an organisation the Australian Privacy Principles apply to). Those two statements are quoted from the screen and still need a domain reviewer's check (owner decision D8).

### Who can do this
- Company admins and platform admins. The route admits only these roles, and only they can change the register.

### Before you start
- Know which of the listed features your organisation actually uses.

### Where
| You are | How to get there |
|---|---|
| Company admin or platform admin | Sidebar → **Platform** → **API & Integrations** |
| Company admin or platform admin, any page | Ctrl/Cmd+K → **Navigation** → **API & Webhooks** |
| Manager | You can't open this page. Ask a company admin. |

Page: `/api-integrations`

### Steps
1. In the sidebar, open **Platform** → **API & Integrations**. `→ /api-integrations`
2. In **Automated decision-making register**, tick each feature your organisation uses and untick each one it doesn't.
3. Under **Generated privacy-policy paragraph**, click **Copy**.
4. Paste the paragraph into your privacy policy.

### What you see after
- Each tick saves straight away, with no message. A feature you have changed shows **customised**.
- The paragraph lists only the ticked features. With none ticked, it says "We do not use computer programs to make decisions or suggestions that could substantially affect your interests."

### If something goes wrong
If a change can't be saved, the error appears as a message and the box keeps its earlier state. Try again, or ask another company admin.

### Rules behind it
- The list of features, the kind of decision each makes and the personal information it uses come from ProtectorCare. Timesheet tolerance auto-approval starts unticked. — *Source:* `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"timesheet auto-approval must default INACTIVE in the register (it is opt-in)"`
- The paragraph is built from the ticked features only. — *Source:* `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"where coalesce(o.active, d.active)"`
- Only company admins and platform admins of your organisation can change the register. — *Source:* `supabase/migrations/20260909150000_phaseH1_public_api_webhooks_adm.sql` · `"Admin-manage tables (clients, endpoints, register): company admins only."`
- The page states the APP 1 date. — *Source:* `src/pages/ApiIntegrations.tsx` · `"mandatory from 10 December 2026; every NDIS provider is an APP entity"`

### Related
- [Create or revoke an API client](#create-or-revoke-an-api-client)
