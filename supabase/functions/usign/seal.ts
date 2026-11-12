// USIGN — seal + certify a completed envelope. Flattens all signatures into the
// PDF, SHA-256 hashes the result, RSA-signs the hash with the platform Vault key,
// stores the sealed doc + a completion certificate, and records the seal on the
// envelope. Invoked internally by usign-public/sign (service-role) or by staff (JWT).
// Idempotent: an already-sealed envelope replays.
import { createClient } from "npm:@supabase/supabase-js@2";
import { importRsaPrivateKey } from "../_shared/proda.ts";
import { sealDocument, buildCertificate, type SealField } from "../_shared/usign-pdf.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
import { usignSourcePathOk } from "../_shared/storage-path.ts";

const cors = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";

  // Internal (usign-public/sign) presents the vault service_role JWT; staff use their JWT. The claims
  // check is safe only because the `usign` function is pinned verify_jwt=true (the gateway verified
  // the signature).
  let staffTenant: string | null = null;
  const internal = isServiceRoleAuth(req);
  if (!internal) {
    const { data: { user } } = await admin.auth.getUser(bearer);
    if (!user) return json({ error: "unauthorized" }, 401);
    const roleChecks = await Promise.all(
      ["manager", "company_admin", "platform_admin"].map((r) => admin.rpc("has_role", { _user_id: user.id, _role: r })),
    );
    if (!roleChecks.some((r) => r.data === true)) return json({ error: "forbidden" }, 403);
    const { data: t } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
    staffTenant = t as string;
  }

  let body: { envelope_id?: string } = {};
  try { body = await req.json(); } catch { /* */ }
  if (!body.envelope_id) return json({ error: "envelope_id_required" }, 400);

  const { data: env } = await admin.from("usign_envelopes").select("*").eq("id", body.envelope_id).maybeSingle();
  if (!env) return json({ error: "not_found" }, 404);
  if (staffTenant && env.tenant_id !== staffTenant) return json({ error: "forbidden" }, 403);
  if (env.sealed_document_path) return json({ ok: true, replayed: true, document_hash: env.document_hash });
  if (env.status !== "completed") return json({ error: "not_completed", status: env.status }, 409);

  const { data: recipients } = await admin.from("usign_recipients").select("*")
    .eq("envelope_id", env.id).order("routing_order", { ascending: true });
  const { data: fields } = await admin.from("usign_fields").select("*").eq("envelope_id", env.id);

  // Download the source PDF - only the envelope's own (task #12 round 4): the service role opens any path, and the
  // path comes from the row, so a path in another tenant's namespace is refused here as well as by the database.
  if (!usignSourcePathOk(env.source_document_path, env)) return json({ error: "bad_document_path" }, 409);
  const { data: srcBlob, error: dlErr } = await admin.storage.from("files").download(env.source_document_path);
  if (dlErr || !srcBlob) return json({ error: "source_download_failed" }, 500);
  const sourceBytes = new Uint8Array(await srcBlob.arrayBuffer());

  // Flatten signatures → sealed PDF → hash.
  const sealed = await sealDocument(sourceBytes, (fields ?? []) as SealField[]);
  const documentHash = hex(await crypto.subtle.digest("SHA-256", sealed));

  // RSA-sign with the platform Vault key.
  const { data: pem } = await admin.rpc("usign_get_decrypted_private_key");
  if (!pem) return json({ error: "signing_authority_not_provisioned" }, 503);
  const { data: authority } = await admin.from("usign_signing_authority").select("key_fingerprint").eq("is_active", true).maybeSingle();
  const privKey = await importRsaPrivateKey(pem as string);
  const sigBuf = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, privKey, sealed);
  const signatureB64 = btoa(String.fromCharCode(...new Uint8Array(sigBuf)));
  const sealedAt = new Date().toISOString();
  const fingerprint = (authority?.key_fingerprint as string) ?? "";

  // Store sealed doc + certificate.
  const sealedPath = `${env.tenant_id}/usign/${env.id}/sealed.pdf`;
  const certPath = `${env.tenant_id}/usign/${env.id}/certificate.pdf`;
  await admin.storage.from("files").upload(sealedPath, new Blob([sealed], { type: "application/pdf" }), { upsert: true, contentType: "application/pdf" });

  const certBytes = await buildCertificate({
    envelope: { ...env, completed_at: env.completed_at ?? sealedAt },
    recipients: recipients ?? [], documentHash, signatureB64, keyFingerprint: fingerprint, sealedAt,
  });
  await admin.storage.from("files").upload(certPath, new Blob([certBytes], { type: "application/pdf" }), { upsert: true, contentType: "application/pdf" });

  await admin.from("usign_envelopes").update({
    sealed_document_path: sealedPath, certificate_path: certPath,
    document_hash: documentHash, seal_signature: signatureB64, seal_key_fingerprint: fingerprint, sealed_at: sealedAt,
  }).eq("id", env.id);

  await admin.from("usign_audit_events").insert([
    { envelope_id: env.id, tenant_id: env.tenant_id, event_type: "sealed", actor: internal ? "system" : "staff", detail: { document_hash: documentHash, key_fingerprint: fingerprint } },
    { envelope_id: env.id, tenant_id: env.tenant_id, event_type: "certified", actor: internal ? "system" : "staff", detail: { certificate_path: certPath } },
  ]);

  return json({ ok: true, document_hash: documentHash, key_fingerprint: fingerprint });
}
