// Self-serve account signup behind Cloudflare Turnstile (verify_jwt=false: anonymous visitors).
//
// The browser used to call supabase.auth.signUp directly, so nothing stopped a bot. This function
// verifies the Turnstile token server-side (TURNSTILE_SECRET_KEY; the check is skipped with a warning
// while it is unset, and enforced automatically once it is set), applies per-IP and per-email limits,
// and then performs the same signUp with the public anon key — Supabase Auth sends the usual
// confirmation email and the tenant is still created only after verification
// (OnboardingWizard → atomic-onboard, where the 30-day trial clock starts).
//
// NOTE: Supabase Auth's own /signup endpoint remains reachable with the public anon key while
// "Allow new users to sign up" is on. Closing that bypass is an owner decision (see release notes):
// Supabase's built-in captcha would also require tokens on sign-in / password reset / OTP.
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
const PLAN_CODES = new Set(["free", "starter", "professional", "business", "enterprise"]);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

serveWithSentry("public-signup", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json(400, { error: "invalid_json" }); }

  const email = str(body.email).toLowerCase();
  const password = typeof body.password === "string" ? body.password : "";
  const fullName = str(body.full_name);
  const companyName = str(body.company_name);
  const planCode = str(body.selected_plan_code);
  const redirectTo = str(body.redirect_to);
  // Same rules as the form (Signup.tsx zod + passwordSchema).
  if (!EMAIL_RE.test(email) || email.length > 255) return json(400, { error: "invalid_email", message: "Please enter a valid email." });
  // The server's password rule (backend/src/account.rs, src/lib/password-schema.ts): 10+ characters with a lower-case
  // letter, an upper-case letter and a number, at most 72 bytes.
  if (Array.from(password).length < 10 || new TextEncoder().encode(password).length > 72
      || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password) || password.includes("\u0000")) {
    return json(400, { error: "weak_password", message: "Password must be at least 10 characters and include a lower-case letter, an upper-case letter and a number (at most 72 characters)." });
  }
  if (fullName.length < 2 || fullName.length > 200) return json(400, { error: "invalid_name", message: "Full name is required." });
  if (companyName.length < 2 || companyName.length > 200) return json(400, { error: "invalid_company", message: "Company name is required." });
  if (body.terms_accepted !== true) return json(400, { error: "terms_required", message: "Please accept the Terms of Service and Privacy Policy." });
  if (planCode && !PLAN_CODES.has(planCode)) return json(400, { error: "invalid_plan" });
  let redirect: string | undefined;
  if (redirectTo) {
    try {
      const u = new URL(redirectTo);
      if (u.protocol !== "https:" && u.hostname !== "localhost") throw new Error("scheme");
      redirect = u.toString();   // Supabase Auth also enforces its redirect allow-list
    } catch { return json(400, { error: "invalid_redirect" }); }
  }

  const ip = clientIp(req);
  const verdict = await verifyTurnstile({
    secret: Deno.env.get("TURNSTILE_SECRET_KEY"),
    token: body.turnstile_token,
    remoteIp: ip,
    expectedAction: "signup",
  });
  if (!verdict.ok) return json(verdict.status, { error: verdict.error, message: verdict.message });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const [ipOk, emailOk] = await Promise.all([
    admin.rpc("check_rate_limit_window", { p_identifier: ip, p_endpoint: "signup:ip", p_max: 10, p_window_seconds: 3600 }),
    admin.rpc("check_rate_limit_window", { p_identifier: email, p_endpoint: "signup:email", p_max: 5, p_window_seconds: 3600 }),
  ]);
  if (ipOk.error || emailOk.error) {
    console.error("public-signup: rate limit unavailable", (ipOk.error ?? emailOk.error)?.message);
    return json(503, { error: "rate_limit_unavailable", message: "Please try again in a minute." });
  }
  if (ipOk.data !== true || emailOk.data !== true) {
    return json(429, { error: "rate_limited", message: "Too many signup attempts. Please wait a while and try again." });
  }

  // Forward the visitor's IP so Supabase Auth's own per-IP limits apply to them, not to this function.
  const anon = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: ip !== "unknown" ? { "X-Forwarded-For": ip } : {} },
  });
  const now = new Date().toISOString();
  const { data, error } = await anon.auth.signUp({
    email,
    password,
    options: {
      ...(redirect ? { emailRedirectTo: redirect } : {}),
      data: {
        full_name: fullName,
        company_name: companyName,
        terms_accepted_at: now,
        terms_version: str(body.terms_version) || "v1",
        privacy_version: str(body.privacy_version) || "v1",
        ...(planCode ? { selected_plan_code: planCode } : {}),
      },
    },
  });
  if (error) {
    // Surface the real reason (e.g. "User already registered", password policy), as before.
    return json(error.status && error.status >= 400 && error.status < 500 ? error.status : 502, { error: "signup_failed", message: error.message });
  }
  // identities = [] → the email already has an account (Supabase does not send a second email).
  const exists = !!data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0;
  return json(200, { ok: true, already_registered: exists });
});
