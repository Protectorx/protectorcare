// Participant / full-access family: a five-minute download link for a document the provider has
// shared with them (client_documents.shared_with_client). The decision is the database's:
// mportal_document_access runs as the caller (their JWT) with the same consent rules as every other
// mportal_* RPC — participant, or a family contact with full access; only shared, filed documents of
// their own participant — and audit-logs the open. Only then is the link signed with the service key.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { objectPathSegments } from "../_shared/storage-path.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const TTL_SECONDS = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// RPC errors that mean "no" rather than "broken".
const DENIED: Record<string, number> = {
  document_not_found: 404, family_access_care_only: 403, not_a_portal_user: 403, unauthenticated: 401,
};

serveWithSentry("mportal-document-url", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const auth = req.headers.get("Authorization") || "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!bearer || bearer === anonKey) return json({ error: "unauthenticated" }, 401);

  let body: { document_id?: unknown };
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const documentId = String(body.document_id ?? "");
  if (!UUID_RE.test(documentId)) return json({ error: "document_id_required" }, 400);

  // Forward the caller's IP and browser so the audit row matches the request.
  const fwd: Record<string, string> = { Authorization: `Bearer ${bearer}` };
  const ip = req.headers.get("x-forwarded-for"); if (ip) fwd["x-forwarded-for"] = ip;
  const userClient = createClient(url, anonKey, { global: { headers: fwd }, auth: { persistSession: false } });
  const { data, error } = await userClient.rpc("mportal_document_access", { _document_id: documentId });
  if (error) {
    // anon has no EXECUTE on mportal_document_access: a caller who isn't signed in is unauthenticated, not
    // a broken access check (the anon-key check above misses the legacy anon JWT under a publishable key).
    if (error.code === "42501" && /permission denied for function/i.test(error.message || "")) {
      return json({ error: "unauthenticated" }, 401);
    }
    const status = DENIED[error.message];
    if (status) return json({ error: error.message }, status);
    console.error("[mportal-document-url] access check failed", error.message);
    return json({ error: "access_check_failed" }, 500);
  }
  const doc = data as { path?: string; name?: string } | null;
  if (!doc?.path) return json({ error: "document_not_found" }, 404);
  // The RPC requires client-docs/{tenant}/{client}/ as a text prefix; the path must also be a plain key once the
  // storage service has decoded it, or "%2e%2e" segments would take the signed link out of that folder (round 5).
  if (!objectPathSegments(doc.path)) return json({ error: "document_not_found" }, 404);

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: signed, error: signErr } = await admin.storage.from("files")
    .createSignedUrl(doc.path, TTL_SECONDS, { download: doc.name || true });
  if (signErr || !signed?.signedUrl) {
    console.error("[mportal-document-url] sign failed", signErr?.message);
    return json({ error: "file_unavailable" }, 502);
  }
  return json({ url: signed.signedUrl, name: doc.name ?? null, expires_in: TTL_SECONDS });
});
