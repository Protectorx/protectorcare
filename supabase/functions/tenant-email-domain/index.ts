// Tenant sending domains on Amazon SES (Settings → Email domain). verify_jwt=true.
//
// Actions (POST JSON { action, ... }):
//   config           any company/platform admin, or anyone who may send email campaigns (the tenant's
//                    company admins and managers, _email_campaign_can_manage): is SES configured, which
//                    region, is bounce/complaint tracking (SES_SNS_TOPIC_ARN) configured. Read-only and
//                    never returns a secret. The campaign page uses it to say plainly when queued mail
//                    will not be delivered (E2E #11).
//   add              company admin of the caller's OWN tenant only (owner decision, PR #48 — a platform
//                    admin cannot claim for an organisation): claim the domain (begin_tenant_email_domain),
//                    create the tenant's configuration set + its SNS bounce/complaint destination,
//                    CreateEmailIdentity (Easy DKIM, RSA 2048), PutEmailIdentityMailFromAttributes
//                    (mail.<domain>), and record the DKIM tokens SES returned.
//   check            GetEmailIdentity for the tenant's domain and record DKIM / MAIL FROM status
//                    (re-applies the MAIL FROM setting if SES does not have it).
//   remove           DeleteEmailIdentity + DeleteConfigurationSet, then mark the row removed (history
//                    kept). Requires confirm_domain to equal the domain. A platform admin may pass
//                    domain_id to remove ANOTHER organisation's domain (e.g. a domain claimed by an
//                    organisation that does not own it, which blocks the real owner).
//   refresh_pending  service role only (pg_cron, every 30 min): check every pending domain, and every
//                    verified domain not checked for 24 hours (so a domain whose DKIM records were
//                    taken down falls back to the platform sender instead of failing every send).
//                    It first expires unverified claims older than 7 days (claim_expires_at): re-check
//                    SES, DeleteEmailIdentity + DeleteConfigurationSet, THEN expire_tenant_email_domain.
//                    A claim whose SES deletion fails stays active, is retried next run, and the call
//                    answers 502 — it is never reported as expired.
//
// When SES credentials are not configured, add / check / remove answer 503 and change nothing — the
// page says so plainly. AWS credentials are read from Supabase secrets only; nothing secret is stored.
import { checkTenantWritable } from "../_shared/tenant-access.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { AwsClient } from "npm:aws4fetch@1.0.20";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
import { sesConfigured, sesRegion } from "../_shared/ses-email.ts";
import { SesApiError, sesIdentityApi, type SesIdentityApi } from "../_shared/ses-identity.ts";
import { expireDueClaims } from "../_shared/email-domain-expiry.ts";
import {
  domainRejection, fromNameRejection, localPartRejection, normaliseDomain, parseSesIdentity, replyToRejection,
} from "../_shared/email-domain.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const NOT_CONFIGURED =
  "Amazon SES is not configured for this platform (SES_AWS_ACCESS_KEY_ID / SES_AWS_SECRET_ACCESS_KEY are not set). Nothing was created or checked.";

interface DomainRow {
  id: string; tenant_id: string; domain: string; mail_from_domain: string; configuration_set: string | null;
  status: string; dkim_tokens: string[];
}

function ses(): SesIdentityApi {
  const client = new AwsClient({
    accessKeyId: Deno.env.get("SES_AWS_ACCESS_KEY_ID")!,
    secretAccessKey: Deno.env.get("SES_AWS_SECRET_ACCESS_KEY")!,
    service: "ses",
    region: sesRegion(),
  });
  return sesIdentityApi((url, init) => client.fetch(url, init), sesRegion());
}

function sesMessage(e: unknown): string {
  if (e instanceof SesApiError) return `Amazon SES: ${e.message} (${e.type})`;
  return e instanceof Error ? e.message : String(e);
}

/** Map a Postgres error from the RPCs to an HTTP status. */
function pgStatus(code: string | undefined): number {
  if (code === "42501") return 403;
  if (code === "22023") return 400;
  if (code === "23505") return 409;
  // not found: PT404 since Q59 (20261226174200), P0002 before it
  if (code === "PT404" || code === "P0002") return 404;
  return 500;
}
function pgMessage(msg: string): string {
  // "invalid_domain: Enter a domain…" → the human part.
  const i = msg.indexOf(": ");
  return i > 0 && /^[a-z_]+$/.test(msg.slice(0, i)) ? msg.slice(i + 2) : msg;
}

/** GetEmailIdentity → record. Returns the recorded status or throws. */
async function checkDomain(db: SupabaseClient, api: SesIdentityApi, row: DomainRow) {
  let identity: unknown;
  try {
    identity = await api.getEmailIdentity(row.domain);
  } catch (e) {
    if (e instanceof SesApiError && e.notFound) {
      const { data, error } = await db.rpc("record_tenant_email_domain_status", {
        p_domain_id: row.id, p_dkim_status: "FAILED", p_mail_from_status: "NOT_STARTED",
        p_verified_for_sending: false, p_dkim_tokens: null,
        p_setup_error: "Amazon SES has no identity for this domain. Remove it and add it again.",
      });
      if (error) throw new Error(`could not record status: ${error.message}`);
      return data;
    }
    throw e;
  }
  let st = parseSesIdentity(identity);
  let setupError: string | null = null;
  if (!st.mailFromDomain) {
    try {
      await api.putMailFrom(row.domain, row.mail_from_domain);
      st = { ...st, mailFromStatus: "PENDING", mailFromDomain: row.mail_from_domain };
    } catch (e) {
      setupError = `Custom MAIL FROM could not be set: ${sesMessage(e)}`;
    }
  }
  const { data, error } = await db.rpc("record_tenant_email_domain_status", {
    p_domain_id: row.id, p_dkim_status: st.dkimStatus, p_mail_from_status: st.mailFromStatus,
    p_verified_for_sending: st.verifiedForSending, p_dkim_tokens: st.dkimTokens.length ? st.dkimTokens : null,
    p_setup_error: setupError,
  });
  if (error) throw new Error(`could not record status: ${error.message}`);
  return data;
}

serveWithSentry("tenant-email-domain", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const action = String(body.action ?? "");

  // ── cron: refresh every pending domain ──
  if (action === "refresh_pending") {
    if (!isServiceRoleAuth(req)) return json({ error: "Forbidden" }, 403);
    if (!sesConfigured()) return json({ skipped: true, reason: "ses_not_configured" });
    const api = ses();

    // 1. Expire unverified claims past their 7 days (database clock decides which are due).
    const { data: due, error: dueErr } = await db.rpc("tenant_email_domains_due_for_expiry", { p_limit: 100 });
    if (dueErr) return json({ error: `Could not list expiring claims: ${dueErr.message}` }, 500);
    const expiry = await expireDueClaims((due ?? []) as DomainRow[], {
      recheck: async (row) => ((await checkDomain(db, api, row)) as { status?: string } | null)?.status,
      deleteIdentity: (domain) => api.deleteEmailIdentity(domain),
      deleteConfigurationSet: (name) => api.deleteConfigurationSet(name),
      markExpired: async (id) => {
        const { error: expErr } = await db.rpc("expire_tenant_email_domain", { p_domain_id: id });
        if (expErr) throw new Error(expErr.message);
      },
      describeError: sesMessage,
    });
    if (expiry.failures.length) console.error("tenant-email-domain expiry failures", expiry.failures);

    // 2. Status refresh.
    const staleBefore = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { data: rows, error } = await db.from("tenant_email_domains")
      .select("id, tenant_id, domain, mail_from_domain, configuration_set, status, dkim_tokens")
      .is("removed_at", null)
      .or(`status.eq.pending,and(status.eq.verified,last_checked_at.lt."${staleBefore}")`)
      .order("last_checked_at", { ascending: true, nullsFirst: true })
      .limit(200);
    if (error) return json({ error: error.message }, 500);
    let checked = 0; const failures: string[] = [];
    for (const row of (rows ?? []) as DomainRow[]) {
      try { await checkDomain(db, api, row); checked++; } catch (e) { failures.push(`${row.domain}: ${sesMessage(e)}`); }
    }
    if (failures.length) console.error("tenant-email-domain refresh failures", failures);
    const expiryReport = {
      expired: expiry.expired.length, kept_verified: expiry.kept.length,
      expiry_failed: expiry.failures.length, expiry_failures: expiry.failures,
    };
    // An expiry that did not complete is a failure (retried next run), never a quiet success.
    const status = expiry.failures.length || (failures.length && !checked) ? 502 : 200;
    return json({ checked, failed: failures.length, ...expiryReport }, status);
  }

  // ── signed-in admin ──
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  if (!bearer || bearer === (Deno.env.get("SUPABASE_ANON_KEY") || "")) return json({ error: "Authentication required" }, 401);
  const { data: { user }, error: authErr } = await db.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);
  const { data: tenantId } = await db.rpc("get_user_tenant_id", { _user_id: user.id });
  if (!tenantId) return json({ error: "No organisation" }, 403);
  const { data: isAdmin, error: adminErr } = await db.rpc("_is_tenant_email_admin", { p_uid: user.id, p_tenant: tenantId });
  if (adminErr) return json({ error: `Could not check your role: ${adminErr.message}` }, 500);
  // SEC6: reading the configuration stays open; adding, checking or removing a domain changes the organisation's
  // records, so not while its subscription has ended (read-only or closed)
  if (action !== "config") {
    const writable = await checkTenantWritable(db, tenantId as string);
    if (!writable.ok) return json(writable.body, writable.status);
  }

  if (action === "config") {
    // Read-only, secret-free. Campaign senders (managers too) need to know whether mail is delivered.
    if (isAdmin !== true) {
      const { data: canSend, error: sendErr } = await db.rpc("_email_campaign_can_manage", { p_uid: user.id, p_tenant: tenantId });
      if (sendErr) return json({ error: `Could not check your role: ${sendErr.message}` }, 500);
      if (canSend !== true) return json({ error: "Only company admins and managers can check the email configuration" }, 403);
    }
    return json({
      ses_configured: sesConfigured(),
      region: sesRegion(),
      feedback_configured: !!Deno.env.get("SES_SNS_TOPIC_ARN"),
    });
  }

  if (isAdmin !== true) return json({ error: "Only a company admin can manage the email domain" }, 403);
  if (!["add", "check", "remove"].includes(action)) return json({ error: "Unknown action" }, 400);
  if (!sesConfigured()) return json({ error: NOT_CONFIGURED, code: "ses_not_configured" }, 503);
  const api = ses();

  const loadActive = async () => {
    const { data, error } = await db.from("tenant_email_domains")
      .select("id, tenant_id, domain, mail_from_domain, configuration_set, status, dkim_tokens")
      .eq("tenant_id", tenantId).is("removed_at", null).maybeSingle();
    if (error) throw new Error(error.message);
    return data as DomainRow | null;
  };

  if (action === "add") {
    // Only the tenant's own company admins claim a domain (begin_tenant_email_domain re-checks).
    const { data: isCompanyAdmin, error: caErr } = await db.rpc("_is_tenant_company_admin", { p_uid: user.id, p_tenant: tenantId });
    if (caErr) return json({ error: `Could not check your role: ${caErr.message}` }, 500);
    if (isCompanyAdmin !== true) {
      return json({ error: "Only a company admin of this organisation can add an email domain." }, 403);
    }
    const topicArn = Deno.env.get("SES_SNS_TOPIC_ARN") ?? "";
    if (!topicArn) {
      return json({
        error: "Bounce and complaint tracking is not configured (SES_SNS_TOPIC_ARN is not set), so the reputation guard could not protect this domain. Nothing was created.",
        code: "feedback_not_configured",
      }, 503);
    }
    const domain = normaliseDomain(String(body.domain ?? ""));
    const fromName = String(body.from_name ?? "").trim();
    const localPart = String(body.from_local_part ?? "hello").trim().toLowerCase();
    const replyTo = String(body.reply_to ?? "").trim();
    const invalid = domainRejection(domain) ?? localPartRejection(localPart) ?? fromNameRejection(fromName) ?? replyToRejection(replyTo);
    if (invalid) return json({ error: invalid }, 400);

    const { data: domainId, error: beginErr } = await db.rpc("begin_tenant_email_domain", {
      p_tenant_id: tenantId, p_domain: domain, p_user: user.id,
      p_from_name: fromName || null, p_from_local_part: localPart, p_reply_to: replyTo || null,
    });
    if (beginErr) return json({ error: pgMessage(beginErr.message) }, pgStatus(beginErr.code));
    const { data: row, error: rowErr } = await db.from("tenant_email_domains")
      .select("id, tenant_id, domain, mail_from_domain, configuration_set, status, dkim_tokens")
      .eq("id", domainId).single();
    if (rowErr || !row) return json({ error: `Could not read the new domain: ${rowErr?.message}` }, 500);
    const r = row as DomainRow;

    // Nothing usable was created in SES: drop the claim so the tenant can try again.
    const abandon = async (msg: string, status: number) => {
      const { error: delErr } = await db.from("tenant_email_domains").delete().eq("id", r.id);
      if (delErr) console.error("tenant-email-domain: could not drop failed claim", delErr.message);
      return json({ error: msg }, status);
    };

    try {
      await api.createConfigurationSet(r.configuration_set!);
      await api.createSnsEventDestination(r.configuration_set!, topicArn);
    } catch (e) {
      return abandon(`The SES configuration set could not be created. ${sesMessage(e)}`, 502);
    }

    let created: unknown;
    try {
      created = await api.createEmailIdentity(r.domain, r.configuration_set);
    } catch (e) {
      if (e instanceof SesApiError && e.alreadyExists) {
        return abandon("This domain is already registered in the platform's Amazon SES account (an earlier setup that was not removed). Ask platform support to remove it, then try again.", 409);
      }
      return abandon(`Amazon SES did not create the domain. ${sesMessage(e)}`, 502);
    }
    const st = parseSesIdentity(created);
    let setupError: string | null = null;
    let mailFromStatus = "NOT_STARTED";
    try {
      await api.putMailFrom(r.domain, r.mail_from_domain);
      mailFromStatus = "PENDING";
    } catch (e) {
      setupError = `Custom MAIL FROM could not be set yet (Check status retries it): ${sesMessage(e)}`;
    }
    const { error: recErr } = await db.rpc("record_tenant_email_domain_status", {
      p_domain_id: r.id, p_dkim_status: st.dkimStatus === "NOT_STARTED" ? "PENDING" : st.dkimStatus,
      p_mail_from_status: mailFromStatus, p_verified_for_sending: st.verifiedForSending,
      p_dkim_tokens: st.dkimTokens, p_setup_error: setupError,
    });
    if (recErr) {
      // The identity exists in SES; say so rather than pretend nothing happened.
      return json({ error: `The domain was created in Amazon SES but its DNS records could not be saved: ${recErr.message}. Use Check status to retry.` }, 500);
    }
    if (st.dkimTokens.length !== 3) {
      return json({ ok: true, domain_id: r.id, warning: `Amazon SES returned ${st.dkimTokens.length} DKIM tokens (3 expected). Use Check status to refresh.` });
    }
    return json({ ok: true, domain_id: r.id, warning: setupError });
  }

  let row: DomainRow | null;
  const otherDomainId = action === "remove" && typeof body.domain_id === "string" && body.domain_id ? body.domain_id : null;
  if (otherDomainId) {
    // Platform admin removing any organisation's domain (from /admin/email-domains).
    const { data: isPlatform, error: roleErr } = await db.rpc("has_role", { _user_id: user.id, _role: "platform_admin" });
    if (roleErr) return json({ error: `Could not check your role: ${roleErr.message}` }, 500);
    if (isPlatform !== true) return json({ error: "Only a platform admin can remove another organisation's domain" }, 403);
    const { data, error } = await db.from("tenant_email_domains")
      .select("id, tenant_id, domain, mail_from_domain, configuration_set, status, dkim_tokens")
      .eq("id", otherDomainId).is("removed_at", null).maybeSingle();
    if (error) return json({ error: error.message }, 500);
    row = data as DomainRow | null;
  } else {
    try { row = await loadActive(); } catch (e) { return json({ error: (e as Error).message }, 500); }
  }
  if (!row) return json({ error: "No email domain is set up." }, 404);

  if (action === "check") {
    try {
      const result = await checkDomain(db, api, row);
      return json({ ok: true, result });
    } catch (e) {
      return json({ error: `Status check failed: ${sesMessage(e)}` }, e instanceof SesApiError ? 502 : 500);
    }
  }

  // remove
  if (normaliseDomain(String(body.confirm_domain ?? "")) !== row.domain) {
    return json({ error: "Type the domain exactly to confirm removal." }, 400);
  }
  try {
    await api.deleteEmailIdentity(row.domain);
  } catch (e) {
    return json({ error: `Amazon SES did not delete the domain, so it was not removed: ${sesMessage(e)}` }, 502);
  }
  let configSetNote: string | null = null;
  if (row.configuration_set) {
    try { await api.deleteConfigurationSet(row.configuration_set); } catch (e) {
      configSetNote = `The SES configuration set ${row.configuration_set} could not be deleted (${sesMessage(e)}); it is unused and can be deleted in the AWS console.`;
      console.error("tenant-email-domain:", configSetNote);
    }
  }
  const { error: remErr } = await db.rpc("mark_tenant_email_domain_removed", { p_domain_id: row.id, p_user: user.id });
  if (remErr) {
    return json({ error: `The domain was deleted from Amazon SES but could not be marked removed here: ${remErr.message}` }, 500);
  }
  return json({ ok: true, warning: configSetNote });
});
