import { supabase } from "@/integrations/supabase/client";
import { attributedArticle } from "@/lib/public-sales";

export interface SubmitResult {
  ok: boolean;
  error?: string; // machine code: rate_limited | invalid_email | empty_submission | network | ...
  id?: string;
  /** For forms that carry a document: whether the server stored it. "failed" = the submission was
   *  saved but the file wasn't — the form must say so. */
  attachment?: "stored" | "failed" | "none";
}

/**
 * Posts a public marketing-site form to the `submit-form` edge function (P1 form engine).
 * The function is public (verify_jwt=false); abuse controls live server-side. `hp` is the
 * honeypot value — pass through even when filled; the server silently drops those.
 */
export async function submitForm(
  formType: string,
  fields: Record<string, string>,
  opts?: { hp?: string; idempotencyKey?: string; file?: File | null },
): Promise<SubmitResult> {
  try {
    // The Knowledge Hub article the visitor read last (30-day window) — referral attribution. The
    // server keeps it only if it names a published article.
    const sourceArticle = attributedArticle();
    const payload = { formType, fields, hp: opts?.hp ?? "", idempotencyKey: opts?.idempotencyKey, sourceArticle };
    let body: FormData | typeof payload = payload;
    if (opts?.file) {
      const fd = new FormData();
      fd.append("payload", JSON.stringify(payload));
      fd.append("file", opts.file);
      body = fd;
    }
    const { data, error } = await supabase.functions.invoke("submit-form", { body });
    if (error) {
      // FunctionsHttpError carries the non-2xx Response on `.context` — surface the code.
      try {
        const ctx = (error as { context?: Response }).context;
        const j = ctx && typeof ctx.json === "function" ? await ctx.json() : null;
        if (j?.error) return { ok: false, error: String(j.error) };
      } catch { /* fall through */ }
      return { ok: false, error: "network" };
    }
    if (data?.ok) return { ok: true, id: data.id, attachment: data.attachment };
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
    case "invalid_file": return "That file type isn't accepted — attach a PDF, Word document or image.";
    case "invalid_file_content": return "That file doesn't look like the type its name says. Attach the original PDF or image.";
    case "file_required": return "Attach the invoice (PDF or image) before submitting.";
    case "file_too_large": return "That file is over 10MB — please attach a smaller copy.";
    case "invalid_amount": return "That amount doesn't look right. Please check it and try again.";
    case "too_slow":
    case "busy":
    case "too_many_uploads":
    case "rate_limit_unavailable":
      return "That took too long to send, or we're busy right now. Please try again in a minute — a smaller file may help.";
    default: return "Sorry, something went wrong sending your message. Please try again, or email hello@prtcas.com.au.";
  }
}
