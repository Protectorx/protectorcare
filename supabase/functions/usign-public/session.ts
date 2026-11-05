// USIGN — signer session (anon). Resolves the signer by link token, enforces the
// routing turn + optional access code, and returns the document (short-TTL signed
// URL) + this signer's fields + consent requirement.
import { createClient } from "npm:@supabase/supabase-js@2";
import { resolveRecipient, checkAccessCode } from "../_shared/usign-auth.ts";
import { usignPathInEnvelope } from "../_shared/storage-path.ts";

const cors = {
  "Access-Control-Allow-Origin": "*", // link-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const clientIp = (req: Request) =>
  req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null;

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let body: { token?: string; access_code?: string } = {};
  try { body = await req.json(); } catch { /* */ }

  const { error, recipient, envelope } = await resolveRecipient(admin, body.token ?? "");
  if (error) return json({ error }, error === "expired" ? 410 : 404);

  if (!["sent", "in_progress"].includes(envelope.status)) return json({ error: "envelope_" + envelope.status }, 409);
  if (recipient.status === "signed") return json({ error: "already_signed" }, 409);
  if (recipient.status === "declined") return json({ error: "declined" }, 409);
  if (recipient.routing_order !== envelope.current_routing_order) return json({ error: "not_your_turn" }, 409);

  const codeState = await checkAccessCode(admin, recipient, body.access_code);
  if (codeState === "needs_code") return json({ needs_code: true });
  if (codeState === "locked") return json({ error: "locked" }, 429);
  if (codeState === "bad_code") {
    await admin.from("usign_audit_events").insert({
      envelope_id: envelope.id, tenant_id: envelope.tenant_id, recipient_id: recipient.id,
      event_type: "authenticated", actor: recipient.email, actor_ip: clientIp(req), detail: { code_failed: true },
    });
    return json({ error: "bad_code" }, 401);
  }

  // First view → mark viewed + audit once.
  if (recipient.status === "sent") {
    await admin.from("usign_recipients").update({ status: "viewed", viewed_at: new Date().toISOString() }).eq("id", recipient.id);
    if (envelope.status === "sent") {
      await admin.from("usign_envelopes").update({ status: "in_progress" }).eq("id", envelope.id);
    }
    await admin.from("usign_audit_events").insert({
      envelope_id: envelope.id, tenant_id: envelope.tenant_id, recipient_id: recipient.id,
      event_type: "viewed", actor: recipient.email, actor_ip: clientIp(req),
    });
  }

  // Short-TTL signed URL for the source PDF: only one in the envelope's own folder, judged as the storage service
  // resolves it (a startsWith() on the raw text let "{tenant}/usign/{id}/%2e%2e/..." through; task #12 round 5).
  if (!usignPathInEnvelope(envelope.source_document_path, envelope)) return json({ error: "bad_document_path" }, 500);
  const { data: signed } = await admin.storage.from("files").createSignedUrl(envelope.source_document_path, 600);

  const { data: fields } = await admin.from("usign_fields").select("*").eq("recipient_id", recipient.id);

  return json({
    envelope: { id: envelope.id, title: envelope.title, doc_type: envelope.doc_type },
    recipient: { name: recipient.name, email: recipient.email, auth_method: recipient.auth_method },
    document_url: signed?.signedUrl ?? null,
    fields: (fields ?? []).map((f: Record<string, unknown>) => ({
      id: f.id, field_type: f.field_type, page: f.page,
      pos_x: f.pos_x, pos_y: f.pos_y, width: f.width, height: f.height, required: f.required,
    })),
    consent_required: true,
  });
}
