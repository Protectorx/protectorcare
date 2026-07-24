import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
// ── CORS ─────────────────────────────────────────────────────────────
// This endpoint accepts/returns PII (family + NDIS participant
// details). Default-allow-all is wrong. ALLOWED_ORIGINS is a
// comma-separated env list; in production it should be just the
// marketing site origin(s) that host the verification widget.
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "https://prtcas.com.au")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function buildCors(origin: string | null): Record<string, string> {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0] ?? "";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers":
      "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

// ── Token issuance ───────────────────────────────────────────────────
// crypto.randomUUID is fine for a bearer token (122 bits of entropy)
// but we hash before persisting so a row leak is not credential leak.
async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const TOKEN_LIFETIME_DAYS = 90;

// ── Name normalisation ──────────────────────────────────────────────
// Previously this used .ilike(client_name), which means `%` and `_`
// in user input act as SQL LIKE wildcards. An attacker could submit
// name="%" with a guess at DOB and enumerate every active client.
// Switch to exact case-insensitive equality on a stripped string.
function normalizeName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // Strip wildcards and control chars; collapse whitespace; lowercase.
  return raw
    .replace(/[%_]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function clientIp(req: Request): string {
  // CF-Connecting-IP is set by Cloudflare and is the only trustworthy
  // source when behind the platform proxy. X-Forwarded-For is trivially
  // spoofable.
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-real-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

// Email the freshly-issued access code (as a magic link) to the verified family
// member. Best-effort — a delivery hiccup never fails verification (the token is
// also shown on-screen). Enqueues via the transactional email queue.
async function emailAccessCode(
  supabase: any,
  args: { tenantId: string; email: string; name: string; token: string; clientName: string },
): Promise<void> {
  const { tenantId, email, name, token, clientName } = args;
  if (!email || !token) return;
  const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const { data: tenant } = await supabase.from("tenants").select("name").eq("id", tenantId).maybeSingle();
  const tenantName = tenant?.name || "ProtectorCare";
  const originBase = Deno.env.get("PUBLIC_APP_URL") || Deno.env.get("APP_URL") || Deno.env.get("PUBLIC_SITE_ORIGIN") || "https://prtcas.com.au";
  const link = `${originBase}/family-portal?token=${encodeURIComponent(token)}`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto"><h2 style="color:#2563eb">${esc(tenantName)} — Family Portal access</h2><p>Hi ${esc(name)},</p><p>Your access to ${esc(clientName)}'s care information is ready.</p><p><a href="${esc(link)}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:600">Open the Family Portal</a></p><p style="font-size:12px;color:#6b7280">Or paste this access code: <code>${esc(token)}</code></p><p style="font-size:12px;color:#9ca3af">Access is read-only and can be revoked at any time.</p></div>`;
  await supabase.rpc("enqueue_email", {
    queue_name: "transactional_emails",
    payload: {
      message_id: crypto.randomUUID(),
      to: email,
      from: `${tenantName} <noreply@notify.prtcas.com.au>`,
      sender_domain: "notify.prtcas.com.au",
      subject: `Your ${tenantName} Family Portal access`,
      html,
      text: `Open the Family Portal: ${link}\nOr paste this access code: ${token}`,
      purpose: "transactional",
      label: "family-portal-access",
      idempotency_key: `family-verify-${token.slice(0, 12)}`,
      queued_at: new Date().toISOString(),
    },
  });
}

serveWithSentry("family-verify", async (req: Request) => {
  const origin = req.headers.get("origin");
  const corsHeaders = buildCors(origin);

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  try {
    const body = await req.json();
    const {
      family_name,
      family_email,
      relationship,
      client_name,
      ndis_number,
      aged_care_number,
      date_of_birth,
      address,
      care_type,
      child_first_name,
      child_last_name,
      child_date_of_birth,
    } = body || {};

    const isChildcare =
      care_type === "childcare" ||
      (!!child_first_name && !!child_date_of_birth && !ndis_number && !aged_care_number);

    if (!family_name || !family_email) {
      return new Response(
        JSON.stringify({ error: "Your name and email are required." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (isChildcare) {
      if (!child_first_name || !child_date_of_birth) {
        return new Response(
          JSON.stringify({ error: "Child first name and date of birth are required." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    } else {
      if (!client_name || !date_of_birth) {
        return new Response(
          JSON.stringify({ error: "Client name and date of birth are required." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
      if (!ndis_number && !aged_care_number) {
        return new Response(
          JSON.stringify({ error: "Either NDIS number or Aged Care number is required." }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    const ip = clientIp(req);

    // Rate limit BEFORE the lookup so attackers can't time-amplify by
    // looping until throttled.
    const oneHourAgo = new Date(Date.now() - 3600_000).toISOString();
    const { count: recentAttempts } = await supabase
      .from("family_verification_attempts")
      .select("*", { count: "exact", head: true })
      .eq("ip_address", ip)
      .gte("attempted_at", oneHourAgo);

    if ((recentAttempts ?? 0) >= 5) {
      return new Response(
        JSON.stringify({ error: "Too many verification attempts. Please try again later." }),
        { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // ─── Childcare verification path ─────────────────────────────────
    if (isChildcare) {
      const childDob = new Date(child_date_of_birth).toISOString().split("T")[0];
      const normFirst = normalizeName(child_first_name);
      const normLast = normalizeName(child_last_name);
      const normEmail = String(family_email).trim().toLowerCase();

      // Exact case-insensitive match on first name + DOB + parent email.
      const { data: enrolMatches, error: enrolErr } = await supabase
        .from("childcare_enrolments")
        .select("id, tenant_id, guardian_id, child_first_name, child_last_name, child_date_of_birth, parent_email, parent_name")
        .eq("child_date_of_birth", childDob)
        .not("guardian_id", "is", null)
        .is("deleted_at", null);

      const matchedEnrol = (enrolMatches || []).find((e: any) => {
        if (normalizeName(e.child_first_name) !== normFirst) return false;
        if (normalizeName(e.parent_email) !== normEmail) return false;
        if (normLast && normalizeName(e.child_last_name) !== normLast) return false;
        return true;
      });

      // Log attempt regardless of outcome (audit trail).
      await supabase.from("family_verification_attempts").insert({
        ip_address: ip,
        client_name: `${child_first_name} ${child_last_name || ""}`.trim().slice(0, 200),
        success: !!matchedEnrol,
      });

      if (enrolErr || !matchedEnrol) {
        return new Response(
          JSON.stringify({ error: "We couldn't match your child's enrolment. Please check the details with your centre." }),
          { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const guardianId = matchedEnrol.guardian_id as string;
      const tenantId = matchedEnrol.tenant_id as string;

      // Existing active portal user with valid token?
      const { data: existing } = await supabase
        .from("family_portal_users")
        .select("id, access_token_hash, is_active, expires_at, revoked_at")
        .eq("guardian_id", guardianId)
        .eq("email", normEmail)
        .maybeSingle();

      const stillValid =
        existing?.is_active &&
        !existing.revoked_at &&
        existing.expires_at &&
        new Date(existing.expires_at) > new Date();

      if (stillValid) {
        // Cannot reveal the old plaintext (we don't store it). Issue a
        // fresh one tied to the same row.
        const token = crypto.randomUUID();
        const tokenHash = await sha256Hex(token);
        await supabase
          .from("family_portal_users")
          .update({
            access_token_hash: tokenHash,
            expires_at: new Date(Date.now() + TOKEN_LIFETIME_DAYS * 86400_000).toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing!.id);
        await emailAccessCode(supabase, { tenantId: matchedEnrol.tenant_id, email: normEmail, name: String(family_name).trim(), token, clientName: `${matchedEnrol.child_first_name} ${matchedEnrol.child_last_name ?? ""}`.trim() }).catch(() => {});
        return new Response(
          JSON.stringify({
            success: true,
            token,
            client_name: `${matchedEnrol.child_first_name} ${matchedEnrol.child_last_name ?? ""}`.trim(),
            message: "A new portal link has been issued. Keep it private — it cannot be retrieved again.",
          }),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const token = crypto.randomUUID();
      const tokenHash = await sha256Hex(token);
      const expiresAt = new Date(Date.now() + TOKEN_LIFETIME_DAYS * 86400_000).toISOString();

      if (existing) {
        await supabase
          .from("family_portal_users")
          .update({
            is_active: true,
            access_token_hash: tokenHash,
            expires_at: expiresAt,
            revoked_at: null,
            verified_at: new Date().toISOString(),
            verification_method: "self_service_childcare",
            name: String(family_name).trim(),
            relationship: relationship || null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existing.id);
      } else {
        const { error: insErr } = await supabase.from("family_portal_users").insert({
          tenant_id: tenantId,
          guardian_id: guardianId,
          name: String(family_name).trim(),
          email: normEmail,
          relationship: relationship || null,
          access_token_hash: tokenHash,
          expires_at: expiresAt,
          is_active: true,
          verified_at: new Date().toISOString(),
          verification_method: "self_service_childcare",
        });
        if (insErr) {
          console.error("Portal user insert (childcare) failed:", insErr);
          return new Response(
            JSON.stringify({ error: "Could not create portal access. Please contact your centre." }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
      }

      await emailAccessCode(supabase, { tenantId: matchedEnrol.tenant_id, email: normEmail, name: String(family_name).trim(), token, clientName: `${matchedEnrol.child_first_name} ${matchedEnrol.child_last_name ?? ""}`.trim() }).catch(() => {});
      return new Response(
        JSON.stringify({
          success: true,
          token,
          client_name: `${matchedEnrol.child_first_name} ${matchedEnrol.child_last_name ?? ""}`.trim(),
          message: "Verification successful. Save your portal link — it cannot be retrieved again.",
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // ─── NDIS / Aged Care path ──────────────────────────────────────
    const normName = normalizeName(client_name);

    // Match against the ENCRYPTED number via a service-role decrypt-and-scan RPC. Plaintext
    // clients.ndis_number / aged_care_number are nulled at rest (PII cutover), so a PostgREST
    // equality filter on the column would find nothing. The RPC preserves the original AND
    // semantics (both must match when both are supplied) and is IP-rate-limited upstream.
    const { data: clients, error: clientError } = await supabase.rpc("match_clients_by_pii", {
      _ndis: ndis_number ? String(ndis_number).trim() : null,
      _aged: aged_care_number ? String(aged_care_number).trim() : null,
    });

    if (clientError) {
      console.error("Client lookup error:", clientError);
      return new Response(
        JSON.stringify({ error: "Verification failed. Please check your details." }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Exact-name match (normalized) + DOB + optional address fuzzy.
    const inputDob = new Date(date_of_birth).toISOString().split("T")[0];
    const matched = (clients ?? []).find((c: any) => {
      if (normalizeName(c.name) !== normName) return false;
      if (!c.date_of_birth) return false;
      const clientDob = new Date(c.date_of_birth).toISOString().split("T")[0];
      if (inputDob !== clientDob) return false;

      // Address is optional. If supplied, require the first 20 chars
      // of the normalised input to appear in the normalised stored
      // address. (Pre-existing behaviour; tighter would require
      // structured address fields.)
      if (address && c.address) {
        const normalize = (s: string) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
        if (!normalize(c.address).includes(normalize(String(address).substring(0, 20)))) return false;
      }

      return true;
    });

    await supabase.from("family_verification_attempts").insert({
      ip_address: ip,
      client_name: String(client_name).trim().slice(0, 200),
      success: !!matched,
    });

    if (!matched) {
      return new Response(
        JSON.stringify({ error: "Verification failed. Please check your details and try again." }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const normEmail = String(family_email).trim().toLowerCase();
    const { data: existing } = await supabase
      .from("family_portal_users")
      .select("id, access_token_hash, is_active, expires_at, revoked_at, approval_status")
      .eq("client_id", matched.id)
      .eq("email", normEmail)
      .maybeSingle();

    // Already approved by the participant's provider/PM/SC (or a legacy auto-issued grant) → issue a
    // fresh access token straight away.
    const approved =
      existing?.is_active &&
      existing?.approval_status === "approved" &&
      !existing.revoked_at &&
      existing.expires_at &&
      new Date(existing.expires_at) > new Date();

    if (approved) {
      const token = crypto.randomUUID();
      const tokenHash = await sha256Hex(token);
      const expiresAt = new Date(Date.now() + TOKEN_LIFETIME_DAYS * 86400_000).toISOString();
      await supabase
        .from("family_portal_users")
        .update({ access_token_hash: tokenHash, expires_at: expiresAt, updated_at: new Date().toISOString() })
        .eq("id", existing!.id);
      await emailAccessCode(supabase, { tenantId: matched.tenant_id, email: normEmail, name: String(family_name).trim(), token, clientName: matched.name }).catch(() => {});
      return new Response(
        JSON.stringify({
          success: true,
          token,
          client_name: matched.name,
          message: "A new portal link has been issued. Keep it private — it cannot be retrieved again.",
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Otherwise the request goes PENDING — the participant's provider/PM/SC (or umbrella staff) must
    // approve it before any access is granted. No token is issued while pending (is_active stays false,
    // so claim_family_access won't hand out access). Re-verifying after approval issues the token.
    if (existing) {
      await supabase
        .from("family_portal_users")
        .update({
          approval_status: "pending",
          is_active: false,
          revoked_at: null,
          name: String(family_name).trim(),
          relationship: relationship || null,
          verified_at: new Date().toISOString(),
          verification_method: "self_service",
          updated_at: new Date().toISOString(),
        })
        .eq("id", existing.id);
    } else {
      await supabase.from("family_portal_users").insert({
        tenant_id: matched.tenant_id,
        client_id: matched.id,
        name: String(family_name).trim(),
        email: normEmail,
        relationship: relationship || null,
        approval_status: "pending",
        is_active: false,
        verified_at: new Date().toISOString(),
        verification_method: "self_service",
      });
    }

    return new Response(
      JSON.stringify({
        pending: true,
        client_name: matched.name,
        message: `Thanks — your request to access ${matched.name}'s information has been submitted. Their provider will review and approve it, and your access will be enabled once they do.`,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    console.error("Family verification error:", msg);
    return new Response(
      JSON.stringify({ error: "An error occurred during verification." }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
