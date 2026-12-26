// BR-1 (docs/business-rules.md): ANY organisation's admin or manager may add (refer) a care-provider
// subcontractor. The subcontractor is created under PRTCAS — never under the referring organisation —
// through refer_provider_subcontractor (called AS THE CALLER, so the database does the authorisation and
// the register hard stop), and its contact is sent the same onboarding invite as a public sign-up. It
// cannot provide care until it completes onboarding and PRTCAS approves it. The referrer is told the
// outcome (business_entities_notify_referrer).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { appUrlOrResponse } from "../_shared/app-url.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// The database's error codes, in words the referrer can act on.
const MESSAGES: Record<string, string> = {
  not_authorised: "Only an organisation admin or manager can add a subcontractor.",
  legal_name_required: "Enter the business's legal name.",
  contact_email_required: "Enter a valid contact email — that's where the onboarding invite goes.",
  platform_not_configured: "PRTCAS isn't configured on this platform yet.",
  read_only: "Auditor accounts are read-only.",
};

serveWithSentry("refer-subcontractor", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  try {
    const authHeader = req.headers.get("Authorization") || "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    if (!jwt || jwt === anonKey) return json(401, { error: "not_authenticated" });

    const body = await req.json().catch(() => ({}));
    const legal_name = String(body.legal_name || "").trim();
    const contact_email = String(body.contact_email || "").trim().toLowerCase();
    const abn = body.abn ? String(body.abn).replace(/[^0-9]/g, "") : null;
    const trading_name = body.trading_name ? String(body.trading_name).trim() : null;

    // The contact's set-password link returns to the app (APP_URL; no fallback: board task CFG2). Checked before
    // the subcontractor is created, so a missing setting refers nothing rather than leaving a record with no invite.
    const app = appUrlOrResponse(corsHeaders);
    if (app instanceof Response) return app;

    // As the caller: refer_provider_subcontractor checks their role and runs the BR-1 triggers.
    const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, anonKey, { global: { headers: { Authorization: `Bearer ${jwt}` } } });
    const { data: entityId, error } = await asCaller.rpc("refer_provider_subcontractor", {
      _legal_name: legal_name, _abn: abn, _contact_email: contact_email, _trading_name: trading_name,
    });
    if (error) {
      // anon has no EXECUTE on refer_provider_subcontractor, so a caller who isn't signed in lands here
      // (the anon-key check above misses the legacy anon JWT when the runtime key is a publishable key).
      if (error.code === "42501" && /permission denied for function/i.test(error.message || "")) {
        return json(401, { error: "not_authenticated" });
      }
      const code = (error.message || "").split(":")[0].trim();
      if (code === "subcontractor_registered_provider") {
        return json(422, { error: code, detail: "That business is a registered provider (it is on the NDIS or aged care provider register), so it can't be a PRTCAS subcontractor. A registered provider signs up for its own tenancy." });
      }
      if (MESSAGES[code]) return json(code === "not_authorised" ? 403 : 400, { error: code, detail: MESSAGES[code] });
      console.error("[refer-subcontractor]", error.message);
      return json(500, { error: "could_not_refer" });
    }

    // Onboarding invite for the contact (same as the public sign-up). Best-effort: the record exists for
    // PRTCAS to invite manually if the email step fails.
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    let contactInvited = false;
    try {
      const redirectTo = `${app}/reset-password`;
      const { data: inv } = await admin.auth.admin.inviteUserByEmail(contact_email, { redirectTo });
      const uid: string | null = inv?.user?.id ?? null;
      if (uid) {
        const { error: memberErr } = await admin.from("business_entity_members").upsert(
          { entity_id: entityId, user_id: uid, role: "owner", active: true }, { onConflict: "entity_id,user_id" });
        if (!memberErr) {
          await admin.from("user_roles").upsert({ user_id: uid, role: "partner" }, { onConflict: "user_id,role,tenant_id", ignoreDuplicates: true });
          contactInvited = true;
        }
      }
    } catch (e) { console.error("[refer-subcontractor] contact invite", (e as Error).message); }

    return json(200, { ok: true, entity_id: entityId, contact_invited: contactInvited });
  } catch (err) {
    console.error("[refer-subcontractor] fatal", err);
    return json(500, { error: "internal_error" });
  }
});
