// USIGN — verify a sealed envelope's integrity (staff JWT). Recomputes the sealed
// PDF's SHA-256 and verifies the stored RSA signature against the public key that
// sealed it (matched by fingerprint, so key rotation still verifies old docs).
import { createClient } from "npm:@supabase/supabase-js@2";
import { usignPathInEnvelope } from "../_shared/storage-path.ts";

const cors = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return a;
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!bearer || bearer === anonKey) return json({ error: "auth_required" }, 401);

  const { data: { user } } = await admin.auth.getUser(bearer);
  if (!user) return json({ error: "unauthorized" }, 401);
  const roleChecks = await Promise.all(
    ["manager", "company_admin", "platform_admin"].map((r) => admin.rpc("has_role", { _user_id: user.id, _role: r })),
  );
  if (!roleChecks.some((r) => r.data === true)) return json({ error: "forbidden" }, 403);
  const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });

  let body: { envelope_id?: string } = {};
  try { body = await req.json(); } catch { /* */ }
  if (!body.envelope_id) return json({ error: "envelope_id_required" }, 400);

  const { data: env } = await admin.from("usign_envelopes").select("*").eq("id", body.envelope_id).maybeSingle();
  if (!env || env.tenant_id !== tenantId) return json({ error: "not_found" }, 404);
  if (!env.sealed_document_path || !env.seal_signature) return json({ sealed: false });
  // usign/seal stores the sealed copy and the certificate in the envelope's own folder; anything else is not opened
  // (task #12 round 4: these paths come from the row and are signed with the service role).
  if (!usignPathInEnvelope(env.sealed_document_path, env)
      || (env.certificate_path && !usignPathInEnvelope(env.certificate_path, env))) {
    return json({ error: "bad_document_path" }, 409);
  }

  // Recompute the sealed PDF's hash.
  const { data: blob, error: dlErr } = await admin.storage.from("files").download(env.sealed_document_path);
  if (dlErr || !blob) return json({ error: "sealed_download_failed" }, 500);
  const sealedBytes = new Uint8Array(await blob.arrayBuffer());
  const recomputed = hex(await crypto.subtle.digest("SHA-256", sealedBytes));
  const hashMatch = recomputed === env.document_hash;

  // Verify the signature against the sealing key's public half.
  const { data: authority } = await admin.from("usign_signing_authority")
    .select("public_key_jwk").eq("key_fingerprint", env.seal_key_fingerprint).maybeSingle();
  let signatureValid = false;
  if (authority?.public_key_jwk) {
    try {
      const pubKey = await crypto.subtle.importKey(
        "jwk", authority.public_key_jwk as JsonWebKey,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
      );
      signatureValid = await crypto.subtle.verify(
        { name: "RSASSA-PKCS1-v1_5" }, pubKey, b64ToBytes(env.seal_signature), sealedBytes,
      );
    } catch { signatureValid = false; }
  }

  const { data: sealedSigned } = await admin.storage.from("files").createSignedUrl(env.sealed_document_path, 300);
  const { data: certSigned } = env.certificate_path
    ? await admin.storage.from("files").createSignedUrl(env.certificate_path, 300)
    : { data: null };

  return json({
    sealed: true,
    valid: hashMatch && signatureValid,
    hash_match: hashMatch,
    signature_valid: signatureValid,
    document_hash: env.document_hash,
    key_fingerprint: env.seal_key_fingerprint,
    sealed_url: sealedSigned?.signedUrl ?? null,
    certificate_url: certSigned?.signedUrl ?? null,
  });
}
