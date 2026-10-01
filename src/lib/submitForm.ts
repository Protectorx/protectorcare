import { supabase } from "@/integrations/supabase/client";

export interface SubmitResult {
  ok: boolean;
  error?: string; // machine code: rate_limited | invalid_email | empty_submission | network | ...
  id?: string;
}

/**
 * Posts a public marketing-site form to the `submit-form` edge function (P1 form engine).
 * The function is public (verify_jwt=false); abuse controls live server-side. `hp` is the
 * honeypot value — pass through even when filled; the server silently drops those.
 */
export async function submitForm(
  formType: string,
  fields: Record<string, string>,
  opts?: { hp?: string; idempotencyKey?: string },
): Promise<SubmitResult> {
  try {
    const { data, error } = await supabase.functions.invoke("submit-form", {
      body: { formType, fields, hp: opts?.hp ?? "", idempotencyKey: opts?.idempotencyKey },
    });
    if (error) {
      // FunctionsHttpError carries the non-2xx Response on `.context` — surface the code.
      try {
        const ctx = (error as { context?: Response }).context;
        const j = ctx && typeof ctx.json === "function" ? await ctx.json() : null;
        if (j?.error) return { ok: false, error: String(j.error) };
      } catch { /* fall through */ }
      return { ok: false, error: "network" };
    }
    if (data?.ok) return { ok: true, id: data.id };
    return { ok: false, error: data?.error || "unknown" };
  } catch {
    return { ok: false, error: "network" };
  }
}

/** Human-readable message for a submit error code. */
export function submitErrorMessage(code?: string): string {
  switch (code) {
    case "rate_limited": return "You've sent a few messages recently. Please wait a little while and try again.";
    case "invalid_email": return "That email address doesn't look right. Please check it and try again.";
    case "empty_submission": return "Please add a few details before sending.";
    case "payload_too_large": return "That's a bit too long — please shorten your message.";
    case "position_closed": return "This role has just closed or been filled, so the application wasn't sent. See the other open roles.";
    case "invalid_position": return "We couldn't tell which role this is for. Go back to the role and try again.";
    case "name_and_email_required": return "Add your name and email so the hiring team can reach you.";
    default: return "Sorry, something went wrong sending your message. Please try again, or email hello@prtcas.com.au.";
  }
}
