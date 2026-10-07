// Cloudflare Turnstile server-side verification for public forms (demo request, self-serve signup,
// business registration). OPTIONAL while unconfigured: with TURNSTILE_SECRET_KEY unset the check is
// skipped (a warning is logged and any client token is ignored) so the public forms stay open; the
// callers' rate limits still apply. Once the secret is set it enforces automatically and fails CLOSED:
// a missing token, Cloudflare unreachable, or a token Cloudflare does not accept → the form is refused
// with a message the visitor can act on.
// Pure (fetch is injectable) so vitest can exercise it.

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileVerdict =
  | { ok: true; hostname?: string; skipped?: true }
  | { ok: false; status: number; error: string; message: string };

export interface TurnstileOptions {
  secret: string | undefined | null;
  token: unknown;
  remoteIp?: string | null;
  /** The action the widget was rendered with (e.g. "demo_request"); a token for another form is refused. */
  expectedAction?: string;
  fetchImpl?: typeof fetch;
}

const CONTACT = "Please email hello@prtcas.com.au and we'll help directly.";

export async function verifyTurnstile(o: TurnstileOptions): Promise<TurnstileVerdict> {
  if (!o.secret) {
    // Not configured yet: skip the check (the token, if any, is ignored). Set TURNSTILE_SECRET_KEY
    // (and VITE_TURNSTILE_SITE_KEY on the frontend) to enforce it.
    console.warn("turnstile not configured — check skipped");
    return { ok: true, skipped: true };
  }
  const token = typeof o.token === "string" ? o.token.trim() : "";
  // Cloudflare tokens are at most 2048 characters.
  if (!token || token.length > 2048) {
    return { ok: false, status: 400, error: "captcha_required", message: "Please complete the verification check and try again." };
  }
  const form = new URLSearchParams({ secret: o.secret, response: token });
  if (o.remoteIp && o.remoteIp !== "unknown") form.set("remoteip", o.remoteIp);

  let body: { success?: boolean; action?: string; hostname?: string; "error-codes"?: string[] };
  try {
    const res = await (o.fetchImpl ?? fetch)(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    });
    if (!res.ok) throw new Error(`siteverify HTTP ${res.status}`);
    body = await res.json();
  } catch (e) {
    console.error("turnstile: verification unavailable", (e as Error).message);
    return {
      ok: false, status: 503, error: "captcha_unavailable",
      message: `We couldn't verify the spam check just now. Please try again in a minute. ${CONTACT}`,
    };
  }

  if (body.success !== true) {
    const codes = body["error-codes"] ?? [];
    const expired = codes.includes("timeout-or-duplicate");
    return {
      ok: false, status: 403, error: "captcha_failed",
      message: expired
        ? "The verification check expired. Please complete it again and resubmit."
        : "The verification check failed. Please complete it again and resubmit.",
    };
  }
  if (o.expectedAction && body.action && body.action !== o.expectedAction) {
    return { ok: false, status: 403, error: "captcha_failed", message: "The verification check failed. Please complete it again and resubmit." };
  }
  return { ok: true, hostname: body.hostname };
}

/** Best client IP behind Supabase's gateway (Cloudflare header first). */
export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ||
    (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
}
