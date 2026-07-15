// USIGN — decline to sign (anon). Marks the recipient + envelope declined.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { resolveRecipient, checkAccessCode } from "../_shared/usign-auth.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const clientIp = (req: Request) =>
  req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || null;

serveWithSentry("usign-decline", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let body: { token?: string; access_code?: string; reason?: string } = {};
  try { body = await req.json(); } catch { /* */ }

  const { error, recipient, envelope } = await resolveRecipient(admin, body.token ?? "");
  if (error) return json({ error }, error === "expired" ? 410 : 404);

  if (recipient.status === "declined") return json({ ok: true, replayed: true });
  if (recipient.status === "signed") return json({ error: "already_signed" }, 409);
  if (recipient.routing_order !== envelope.current_routing_order) return json({ error: "not_your_turn" }, 409);

  const codeState = await checkAccessCode(admin, recipient, body.access_code);
  if (codeState !== "ok") return json({ error: codeState === "needs_code" ? "needs_code" : codeState }, codeState === "locked" ? 429 : 401);

  const reason = String(body.reason ?? "").slice(0, 1000);
  const ip = clientIp(req);
  await admin.from("usign_recipients").update({ status: "declined", decline_reason: reason }).eq("id", recipient.id);
  await admin.from("usign_envelopes").update({ status: "declined" }).eq("id", envelope.id);
  await admin.from("usign_audit_events").insert({
    envelope_id: envelope.id, tenant_id: envelope.tenant_id, recipient_id: recipient.id,
    event_type: "declined", actor: recipient.email, actor_ip: ip, detail: { reason },
  });

  return json({ ok: true });
});
