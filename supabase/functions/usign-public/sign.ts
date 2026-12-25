// USIGN — capture a signer's completion (anon). Records consent + field values,
// marks the recipient signed, and advances sequential routing (emails the next
// signer) or completes the envelope. Idempotent: a signed recipient replays.
import { createClient } from "npm:@supabase/supabase-js@2";
import { resolveRecipient, checkAccessCode, mintAndInvite } from "../_shared/usign-auth.ts";
import { invokeInternalFunction } from "../_shared/service-auth.ts";
import { appUrlOrResponse } from "../_shared/app-url.ts";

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
  let body: { token?: string; access_code?: string; consent?: boolean; fields?: Array<{ id: string; value: string }> } = {};
  try { body = await req.json(); } catch { /* */ }

  const { error, recipient, envelope } = await resolveRecipient(admin, body.token ?? "");
  if (error) return json({ error }, error === "expired" ? 410 : 404);

  // Idempotent replay — already signed.
  if (recipient.status === "signed") return json({ ok: true, replayed: true, completed: envelope.status === "completed" });
  if (recipient.status === "declined") return json({ error: "declined" }, 409);
  if (!["sent", "in_progress"].includes(envelope.status)) return json({ error: "envelope_" + envelope.status }, 409);
  if (recipient.routing_order !== envelope.current_routing_order) return json({ error: "not_your_turn" }, 409);

  const codeState = await checkAccessCode(admin, recipient, body.access_code);
  if (codeState !== "ok") return json({ error: codeState === "needs_code" ? "needs_code" : codeState }, codeState === "locked" ? 429 : 401);

  if (body.consent !== true) return json({ error: "consent_required" }, 400);

  const ip = clientIp(req);
  const { data: fields } = await admin.from("usign_fields").select("*").eq("recipient_id", recipient.id);
  const provided = new Map((body.fields ?? []).map((f) => [f.id, f.value]));

  // Every required field must have a non-empty value.
  for (const f of fields ?? []) {
    if (f.required && !String(provided.get(f.id) ?? "").trim()) {
      return json({ error: "missing_required_field", field_id: f.id }, 400);
    }
  }

  // The next signer, if any, is emailed a link into the app (the APP_URL secret; no fallback: board task CFG2).
  // Looked up before anything is written, so a missing setting records nothing rather than a signature whose
  // envelope can go no further.
  const { data: next } = await admin.from("usign_recipients").select("*")
    .eq("envelope_id", envelope.id).gt("routing_order", recipient.routing_order)
    .order("routing_order", { ascending: true }).limit(1).maybeSingle();
  let origin = "";
  if (next) {
    const app = appUrlOrResponse(cors);
    if (app instanceof Response) return app;
    origin = app;
  }

  // Persist field values.
  for (const f of fields ?? []) {
    if (provided.has(f.id)) {
      await admin.from("usign_fields").update({ value: provided.get(f.id) }).eq("id", f.id);
    }
  }

  // Consent + completion audit.
  await admin.from("usign_audit_events").insert([
    { envelope_id: envelope.id, tenant_id: envelope.tenant_id, recipient_id: recipient.id, event_type: "authenticated", actor: recipient.email, actor_ip: ip, detail: { consent: true } },
    { envelope_id: envelope.id, tenant_id: envelope.tenant_id, recipient_id: recipient.id, event_type: "field_signed", actor: recipient.email, actor_ip: ip, detail: { fields: (fields ?? []).length } },
    { envelope_id: envelope.id, tenant_id: envelope.tenant_id, recipient_id: recipient.id, event_type: "recipient_completed", actor: recipient.email, actor_ip: ip },
  ]);

  await admin.from("usign_recipients").update({
    status: "signed", signed_at: new Date().toISOString(), signed_ip: ip,
  }).eq("id", recipient.id);

  // Sequential routing → next recipient (looked up above), else complete.
  if (next) {
    await admin.from("usign_envelopes").update({ current_routing_order: next.routing_order }).eq("id", envelope.id);
    await mintAndInvite(admin, envelope, next, origin);
    await admin.from("usign_audit_events").insert({
      envelope_id: envelope.id, tenant_id: envelope.tenant_id, recipient_id: next.id,
      event_type: "routing_advanced", actor: recipient.email, detail: { to: next.email, routing_order: next.routing_order },
    });
    return json({ ok: true, completed: false });
  }

  await admin.from("usign_envelopes").update({ status: "completed", completed_at: new Date().toISOString() }).eq("id", envelope.id);

  // Seal + certify (internal call with the vault service token — the runtime key was rejected by the
  // verify_jwt gateway and the discarded result hid it). Signing is complete either way; a seal failure
  // is recorded on the envelope's audit trail so staff can re-seal from the envelope.
  const seal = await invokeInternalFunction<{ ok?: boolean; error?: string }>(admin, "usign/seal", { envelope_id: envelope.id }, 60_000);
  if (!seal.ok) {
    console.error("usign/seal failed", seal.error);
    await admin.from("usign_audit_events").insert({
      envelope_id: envelope.id, tenant_id: envelope.tenant_id, event_type: "seal_failed",
      actor: "system", detail: { status: seal.status, error: String(seal.error ?? "").slice(0, 500) },
    });
    return json({ ok: true, completed: true, sealed: false });
  }

  return json({ ok: true, completed: true, sealed: true });
}
