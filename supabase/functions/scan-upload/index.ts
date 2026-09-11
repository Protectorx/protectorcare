// Internal AV-scan worker. Called server-to-server (submit-form fires it after an upload; an admin
// "rescan" can re-invoke it) with the SERVICE-ROLE key as the bearer. Downloads the stored object,
// re-verifies its magic bytes against the declared type, records a SHA-256, runs the AV adapter, and
// writes the verdict to upload_scans. Files stay quarantined (scan_status != 'clean') until this
// returns a clean verdict. Fail-closed: any error leaves the row non-'clean'.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { scanBytes } from "../_shared/av.ts";
import { detectFileType, extMatchesBytes, sha256Hex } from "../_shared/filetype.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "null", // internal-only; no browser origin should call this
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serveWithSentry("scan-upload", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    // Internal caller only. The pg_cron sweep authenticates with the VAULT
    // service_role_key, which differs from the runtime env key — the shared
    // helper accepts both (requires verify_jwt=true so the gateway has already
    // verified the token's signature). Exact-matching the env key alone left
    // every sweep call 401ing and no quarantined upload was ever scanned.
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    if (!isServiceRoleAuth(req)) return json(401, { error: "unauthorized" });

    const { bucket, path } = await req.json().catch(() => ({}));
    if (!bucket || !path) return json(400, { error: "bucket and path required" });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey);
    const { data: row } = await admin.from("upload_scans").select("*").eq("bucket", bucket).eq("path", path).maybeSingle();
    if (!row) return json(404, { error: "scan_row_not_found" });
    if (row.scan_status === "clean") return json(200, { status: "clean", cached: true });

    const { data: fileData, error: dlErr } = await admin.storage.from(bucket).download(path);
    if (dlErr || !fileData) {
      await admin.from("upload_scans").update({ scan_status: "error", scan_detail: "download_failed", scanned_at: new Date().toISOString() }).eq("bucket", bucket).eq("path", path);
      return json(200, { status: "error", detail: "download_failed" });
    }
    const bytes = new Uint8Array(await fileData.arrayBuffer());

    // Defence-in-depth: re-verify the bytes match the declared extension family.
    const declared = String(row.declared_type ?? "");
    const detected = detectFileType(bytes);
    if (declared && !extMatchesBytes(declared, bytes)) {
      await admin.from("upload_scans").update({
        scan_status: "error", detected_type: detected, scan_detail: `type_mismatch declared=${declared} detected=${detected}`,
        sha256: row.sha256 ?? await sha256Hex(bytes), scanned_at: new Date().toISOString(),
      }).eq("bucket", bucket).eq("path", path);
      return json(200, { status: "error", detail: "type_mismatch" });
    }

    const sha = row.sha256 ?? await sha256Hex(bytes);
    const result = await scanBytes(bytes, path.split("/").pop() || "upload.bin");

    await admin.from("upload_scans").update({
      scan_status: result.status === "clean" ? "clean" : result.status === "infected" ? "infected" : "error",
      scan_engine: result.engine ?? null,
      scan_detail: result.detail ?? (result.status === "unconfigured" ? "no AV provider configured" : null),
      detected_type: detected,
      sha256: sha,
      size_bytes: bytes.length,
      scanned_at: new Date().toISOString(),
    }).eq("bucket", bucket).eq("path", path);

    return json(200, { status: result.status, engine: result.engine, detail: result.detail });
  } catch (err) {
    console.error("[scan-upload] fatal", err);
    return json(500, { error: "internal_error" });
  }
});
