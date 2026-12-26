// Public self-registration for Plan Management / Support Coordination businesses and care-provider
// subcontractors joining under the umbrella.
//
// BR-1 (docs/business-rules.md) applies to CARE PROVIDERS only (entity_type 'provider'): a subcontractor is a
// provider that is NOT NDIS- or aged-care-registered and operates under PRTCAS. A registration number is not
// asked for. If a provider applicant gives one, or the NDIS / aged-care provider register lists their ABN or
// name, they are not created as a subcontractor: the response routes them (prefilled) to the
// registered-provider path — choose a plan and sign up for their own tenancy. PM / SC firms have their own
// portal and registration and are unaffected. Creates a business_entities row in status 'pending' — it does NOT go live until PRTCAS
// (the platform owner/operator) approves it in the PM/SC Providers admin. No auth required (public
// signup), rate-limited by the shared check_public_rate_limit, attached to the platform tenant.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { clientIp, verifyTurnstile } from "../_shared/turnstile.ts";
import { appUrlOrResponse } from "../_shared/app-url.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // public form; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const TYPE_MAP: Record<string, string> = { pm: "plan_management", plan_management: "plan_management", sc: "support_coordination", support_coordination: "support_coordination", provider: "provider" };

// ── ABN ──────────────────────────────────────────────────────────────
// This endpoint is public and unauthenticated: it is the easiest place in the product to put a
// fabricated business on file, and the ABN is the only cheap offline proof that the business exists
// before the umbrella starts paying it. The browser form checks the ABN, but a form check is a
// suggestion to whoever chooses to use the form — anyone can POST here directly.
//
// This is the ATO modulus-89 check (subtract 1 from the first of the 11 digits, weight them
// 10,1,3,5,7,9,11,13,15,17,19, sum must divide by 89). It is a deliberate third copy of the same
// algorithm: src/lib/abn.ts for the browser, public.is_valid_abn() for the CHECK constraint on
// business_entities, and this one — Deno edge functions cannot import from src/, and the constraint
// would reject the row with a 500 rather than a message the registrant can act on. All three
// normalise to digits first and refuse a leading zero the ATO never issues; change one, change all.
const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];

function normalizeAbn(raw: unknown): string {
  return raw === null || raw === undefined ? "" : String(raw).replace(/[^0-9]/g, "");
}

function isValidAbn(digits: string): boolean {
  if (digits.length !== 11 || digits[0] === "0") return false;
  const nums = digits.split("").map(Number);
  nums[0] -= 1;
  return nums.reduce((acc, n, i) => acc + n * ABN_WEIGHTS[i], 0) % 89 === 0;
}

/** The message a registrant can act on, or null when the value is fine. An absent ABN stays allowed
 *  here (the constraint reads `abn is null or is_valid_abn(abn)`) — PRTCAS chases it at review. */
function abnProblem(digits: string): string | null {
  if (!digits) return null;
  // The count, not the submitted string: this response is public, and echoing input back is a habit
  // worth not having. The wording matches src/lib/abn.ts so the two surfaces read identically.
  if (digits.length !== 11) return `An ABN is 11 digits — this has ${digits.length}.`;
  if (!isValidAbn(digits)) return "That ABN fails the ATO checksum — check for a mistyped or swapped digit.";
  return null;
}

// ── BR-1 (care providers) ────────────────────────────────────────────
// Same field list and wording as src/lib/subcontractor-eligibility.ts (edge functions cannot import from src/).
const REGISTRATION_FIELDS = ["ndis_registration_id", "ndis_registration_number", "aged_care_registration_id", "aged_care_provider_number", "registration_number"];
const REGISTERED_ROUTE_DECLARED =
  "You told us your business is registered, so you don't join as a PRTCAS subcontractor. " +
  "Choose a plan to set up your own tenancy — we've kept your details.";
const REGISTERED_ROUTE_REGISTER =
  "The NDIS or aged care provider register lists your business as registered, so you can't join as a PRTCAS " +
  "subcontractor. Choose a plan to set up your own tenancy — we've kept your details.";

function declaredRegistration(body: Record<string, unknown>): string | null {
  for (const k of REGISTRATION_FIELDS) {
    const v = body[k];
    if (v !== null && v !== undefined && String(v).trim() !== "") return String(v).trim();
  }
  return String(body.registration_status ?? "").trim().toLowerCase() === "registered" ? "" : null;
}

serveWithSentry("register-business-entity", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  try {
    const body = await req.json().catch(() => ({}));
    const entity_type = TYPE_MAP[String(body.entity_type || "").toLowerCase()];
    const legal_name = String(body.legal_name || "").trim();
    const contact_email = String(body.contact_email || "").trim();
    const abnDigits = normalizeAbn(body.abn);
    if (!entity_type) return json(400, { error: "entity_type must be pm, sc, or provider" });
    if (legal_name.length < 2) return json(400, { error: "legal_name required" });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email)) return json(400, { error: "valid contact_email required" });
    const abnFault = abnProblem(abnDigits);
    if (abnFault) return json(400, { error: "invalid_abn", detail: abnFault });

    // BR-1: what the registered-provider path gets prefilled with if this applicant isn't a subcontractor.
    const isProvider = entity_type === "provider";
    const declared = isProvider ? declaredRegistration(body) : null;
    const prefill = {
      legal_name, trading_name: (body.trading_name ? String(body.trading_name).trim() : ""),
      abn: abnDigits, contact_email, registration_number: declared ?? "",
    };
    const routeRegistered = (reason: string, detail: string, extra: Record<string, unknown> = {}) =>
      json(200, { ok: true, route: "registered_provider", reason, detail, prefill, ...extra });
    // A provider who gives a registration number is not a subcontractor — nothing is written.
    if (declared !== null) return routeRegistered("declared_registered", REGISTERED_ROUTE_DECLARED);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // The contact's set-password link returns to the app (APP_URL; no fallback: board task CFG2). Checked before
    // anything is written, so a missing setting registers nothing rather than an entity whose contact gets no invite.
    const app = appUrlOrResponse(corsHeaders);
    if (app instanceof Response) return app;

    // Cloudflare Turnstile, verified server-side when TURNSTILE_SECRET_KEY is set (skipped with a
    // warning while it is unset). The per-IP rate limit below applies either way.
    const ip = clientIp(req);
    const verdict = await verifyTurnstile({
      secret: Deno.env.get("TURNSTILE_SECRET_KEY"),
      token: body.turnstile_token,
      remoteIp: ip,
      expectedAction: "business_registration",
    });
    if (!verdict.ok) return json(verdict.status, { error: verdict.error, detail: verdict.message });

    // Per-IP limit. The old call passed argument names check_public_rate_limit does not have, so it
    // errored on every request and the error was ignored — there was no limit at all.
    const { data: allowed, error: rlErr } = await admin.rpc("check_rate_limit_window", {
      p_identifier: ip, p_endpoint: "register-entity:ip", p_max: 5, p_window_seconds: 3600,
    });
    if (rlErr) {
      console.error("register-business-entity: rate limit unavailable", rlErr.message);
      return json(503, { error: "rate_limit_unavailable", detail: "Please try again in a minute." });
    }
    if (allowed !== true) return json(429, { error: "too_many_requests", detail: "Too many registrations from your network. Please try again later." });

    // BR-1 hard stop: a provider the NDIS or aged-care register lists as registered is not a subcontractor.
    // A program whose register isn't loaded can't be checked (reported, not treated as a match).
    let registerCheck: Record<string, unknown> | null = null;
    if (isProvider) {
      const { data: screen, error: screenErr } = await admin.rpc("provider_register_screen", {
        _abn: abnDigits || null, _legal_name: legal_name, _registration_number: null,
      });
      if (screenErr) {
        console.error("register-business-entity: register screen unavailable", screenErr.message);
        return json(503, { error: "register_check_unavailable", detail: "We couldn't check the provider registers. Please try again shortly." });
      }
      registerCheck = screen as Record<string, unknown>;
      if (registerCheck?.registered === true) return routeRegistered("register_match", REGISTERED_ROUTE_REGISTER, { register_check: registerCheck });
    }

    // Attach to the platform/umbrella tenant (the owner/operator that approves onboardings).
    const { data: t } = await admin.from("tenants").select("id").eq("is_platform", true).order("created_at", { ascending: true }).limit(1).maybeSingle();
    const tenantId = (t?.id as string | undefined);
    if (!tenantId) return json(503, { error: "platform_not_configured" });

    const { data: created, error } = await admin.from("business_entities").insert({
      tenant_id: tenantId,
      entity_type,
      legal_name,
      trading_name: (body.trading_name ? String(body.trading_name).trim() : null),
      abn: (abnDigits || null),   // stored as the 11 digits, never as the spaces/hyphens people paste
      contact_email,
      // PM / SC keep their registration; a care-provider subcontractor never has one (BR-1).
      ndis_registration_id: (!isProvider && body.ndis_registration_id ? String(body.ndis_registration_id).trim() : null),
      status: "invited",
      onboarding_status: "invited",   // completes the compliance pack, then auto-submits for PRTCAS review
    }).select("id").single();
    if (error?.message?.includes("subcontractor_registered_provider")) return routeRegistered("register_match", REGISTERED_ROUTE_REGISTER);
    if (error || !created) { console.error("[register-business-entity]", error?.message); return json(500, { error: "could_not_register" }); }

    // Provision the primary contact's login so they can complete onboarding: invite (or find) the auth
    // user, link them as the entity's first member, grant the tenant-less 'partner' routing role, and
    // send a set-password email that returns them to the portal. Best-effort — the entity still exists
    // for a PRTCAS admin to invite a member manually if the email step fails.
    let contactInvited = false;
    let registeredContact = false;
    try {
      const redirectTo = `${app}/reset-password`;
      const { data: inv } = await admin.auth.admin.inviteUserByEmail(contact_email, { redirectTo });
      let uid: string | null = inv?.user?.id ?? null;
      if (uid) contactInvited = true;
      if (!uid) {
        const perPage = 1000;
        for (let page = 1; page <= 50 && !uid; page++) {
          const { data: list } = await admin.auth.admin.listUsers({ page, perPage });
          const existing = (list?.users ?? []).find((x: { email?: string }) => (x.email || "").toLowerCase() === contact_email);
          if (existing?.id) { uid = existing.id; break; }
          if ((list?.users?.length ?? 0) < perPage) break;
        }
      }
      if (uid) {
        const { error: memberErr } = await admin.from("business_entity_members").upsert(
          { entity_id: created.id, user_id: uid, role: "owner", active: true }, { onConflict: "entity_id,user_id" });
        // BR-1: the database refuses to make a login from a registered provider's tenancy the owner of a
        // care-provider subcontractor — that applicant is a registered provider.
        if (memberErr?.message?.includes("subcontractor_registered_provider")) registeredContact = true;
        else await admin.from("user_roles").upsert({ user_id: uid, role: "partner" }, { onConflict: "user_id,role,tenant_id", ignoreDuplicates: true });
      }
    } catch (e) { console.error("[register-business-entity] contact invite", (e as Error).message); }

    if (registeredContact) {
      await admin.from("business_entities").delete().eq("id", created.id);
      return routeRegistered("registered_login", REGISTERED_ROUTE_REGISTER.replace("The NDIS or aged care provider register lists your business", "Your login belongs to a registered provider"));
    }

    return json(200, { ok: true, status: "invited", entity_id: created.id, contact_invited: contactInvited,
      ...(registerCheck ? { register_check: registerCheck } : {}) });
  } catch (err) {
    console.error("[register-business-entity] fatal", err);
    return json(500, { error: "internal_error" });
  }
});
