// Client-side webhook URL validation. Same rules the delivery workers enforce server-side
// (supabase/functions/_shared/url-safety.ts), so an unsafe URL is refused when it is entered rather
// than silently failing on every delivery. The database repeats the syntactic check
// (webhook_endpoints_url_safe) and the workers re-check the resolved DNS answer.
import { checkWebhookUrl } from "../../supabase/functions/_shared/url-safety";

/** Returns an error message for an unacceptable webhook URL, or null when it may be saved. */
export function webhookUrlError(raw: string): string | null {
  const r = checkWebhookUrl(raw);
  return r.ok ? null : `Webhook URL rejected: ${r.reason}`;
}
