// Public "Book a demo" form (verify_jwt=false: anonymous visitors). The ONLY writer of demo_requests:
// the anonymous INSERT policy was removed (20260929070000) so the captcha cannot be skipped by writing
// through PostgREST. Cloudflare Turnstile is verified server-side once TURNSTILE_SECRET_KEY is set
// (while unset the check is skipped with a warning; the per-IP rate limit still applies). The
// demo-invitation email is still sent by the browser calling send-transactional-email with the id
// returned here (that path checks the request exists, is recent, and throttles per IP and recipient).
//
// The same endpoint serves the Pricing page's "Contact sales" (source=contact_sales, plan_interest=
// enterprise). A BEFORE INSERT trigger (20261002010000_sales_enquiries) turns every row into a lead in
// the PRTCAS platform tenant's CRM and notifies the PRTCAS operators; the response carries lead_id and
// notified_admins so the form can say truthfully what happened. No platform tenant → the insert fails.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { clientIp, verifyTurnstile } from "../_shared/turnstile.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // public form
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE_RE = /^[+\d\s\-()]+$/;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const SOURCES = new Set(["demo", "contact_sales"]);
const PLANS = new Set(["starter", "professional", "business", "enterprise"]);

serveWithSentry("submit-demo-request", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { error: "invalid_json" }); }

  // Same rules as the form (DemoRequestModal's zod schema).
  const name = str(body.name), email = str(body.email).toLowerCase(), phone = str(body.phone);
  const company = str(body.company), message = str(body.message);
  if (name.length < 1 || name.length > 100) return json(400, { error: "invalid_name", message: "Full name is required." });
  if (!EMAIL_RE.test(email) || email.length > 255) return json(400, { error: "invalid_email", message: "Please enter a valid email address." });
  if (phone.length < 6 || phone.length > 20 || !PHONE_RE.test(phone)) return json(400, { error: "invalid_phone", message: "Please enter a valid phone number." });
  if (company.length < 1 || company.length > 100) return json(400, { error: "invalid_company", message: "Company name is required." });
  if (message.length > 1000) return json(400, { error: "message_too_long", message: "Message is too long (1000 characters max)." });
  const source = str(body.source) || "demo";
  if (!SOURCES.has(source)) return json(400, { error: "invalid_source", message: "Please try again." });
  const planInterest = str(body.plan_interest) || null;
  if (planInterest !== null && !PLANS.has(planInterest)) return json(400, { error: "invalid_plan", message: "Please try again." });

  const ip = clientIp(req);
  const verdict = await verifyTurnstile({
    secret: Deno.env.get("TURNSTILE_SECRET_KEY"),
    token: body.turnstile_token,
    remoteIp: ip,
    expectedAction: "demo_request",
  });
  if (!verdict.ok) return json(verdict.status, { error: verdict.error, message: verdict.message });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: allowed, error: rlErr } = await admin.rpc("check_rate_limit_window", {
    p_identifier: ip, p_endpoint: "demo-request:ip", p_max: 10, p_window_seconds: 3600,
  });
  if (rlErr) {
    console.error("submit-demo-request: rate limit unavailable", rlErr.message);
    return json(503, { error: "rate_limit_unavailable", message: "Please try again in a minute." });
  }
  if (allowed !== true) return json(429, { error: "rate_limited", message: "Too many requests from your network. Please try again later." });

  const { data: row, error } = await admin.from("demo_requests").insert({
    name, email, phone, company, message: message || null, source, plan_interest: planInterest,
  }).select("id, lead_id, notified_admins").single();
  if (error) {
    // The per-email trigger (enforce_demo_requests_rate_limit) raises 22000 with a readable reason.
    if ((error as { code?: string }).code === "22000") {
      const tooMany = /too many/i.test(error.message);
      return json(tooMany ? 429 : 400, {
        error: tooMany ? "rate_limited" : "invalid_request",
        message: tooMany ? "We've already received several requests for this email. We'll be in touch." : "Please check your details and try again.",
      });
    }
    if (/no_platform_tenant/.test(error.message)) {
      console.error("submit-demo-request: no platform tenant flagged — enquiry not stored");
      return json(500, { error: "routing_unavailable", message: "We couldn't pass your request to our team. Please try again later or use the Contact page." });
    }
    console.error("submit-demo-request: insert failed", error.message);
    return json(500, { error: "save_failed", message: "We couldn't save your request. Please try again." });
  }
  if (!row.lead_id) {
    // The trigger always sets lead_id or fails the insert; a missing one means the routing did not run.
    console.error("submit-demo-request: stored without a lead", row.id);
    return json(500, { error: "routing_failed", message: "We saved your request but couldn't pass it to our team. Please use the Contact page." });
  }
  if ((row.notified_admins ?? 0) === 0) console.warn("submit-demo-request: lead created but no PRTCAS operator to notify", row.lead_id);
  return json(200, { ok: true, id: row.id, lead_id: row.lead_id, notified_admins: row.notified_admins ?? 0 });
});
