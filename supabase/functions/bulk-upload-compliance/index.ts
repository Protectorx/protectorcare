import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { tenantFolderPathOk } from "../_shared/storage-path.ts";
// Per-file and per-request caps. PDF compliance docs are the supported
// format; anything else is rejected by magic byte (not header).
const MAX_FILES_PER_REQUEST = 50;
const MAX_BYTES_PER_FILE = 10 * 1024 * 1024; // 10 MiB
const PDF_MAGIC = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // "%PDF-"

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function startsWithPdfMagic(bytes: Uint8Array): boolean {
  if (bytes.length < PDF_MAGIC.length) return false;
  for (let i = 0; i < PDF_MAGIC.length; i++) {
    if (bytes[i] !== PDF_MAGIC[i]) return false;
  }
  return true;
}

serveWithSentry("bulk-upload-compliance", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  try {
    // ── Auth ─────────────────────────────────────────────────────────
    // Previously this function had NO authentication. Any caller could
    // overwrite (upsert: true) any tenant's compliance docs by writing
    // to any storage path under the compliance-docs bucket. NDIS audit
    // documents are exactly the kind of file you do not want an
    // unauthenticated bystander rewriting.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return json(401, { error: "unauthorized" });
    }

    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user }, error: userErr } = await userClient.auth.getUser();
    if (userErr || !user) return json(401, { error: "unauthorized" });

    // Tenant resolution — NEVER trust a header or form field. Use the
    // caller's profile.tenant_id and require every storagePath to live
    // under that tenant's prefix.
    const { data: profile } = await userClient
      .from("profiles")
      .select("tenant_id")
      .eq("id", user.id)
      .maybeSingle();
    const tenantId = profile?.tenant_id as string | undefined;
    if (!tenantId) return json(403, { error: "no_tenant" });

    // Service-role client for the actual storage write. Safe because
    // every path is validated against the caller's tenant_id below.
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // ── Parse form ──────────────────────────────────────────────────
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return json(400, { error: "invalid_form" });
    }

    const entries = Array.from(formData.entries()).filter(
      ([, v]) => v instanceof File,
    ) as [string, File][];

    if (entries.length === 0) return json(400, { error: "no_files" });
    if (entries.length > MAX_FILES_PER_REQUEST) {
      return json(413, {
        error: "too_many_files",
        max: MAX_FILES_PER_REQUEST,
        got: entries.length,
      });
    }

    const allowedPrefix = `${tenantId}/`;
    const results: {
      path: string;
      ok: boolean;
      error?: string;
    }[] = [];

    for (const [storagePath, file] of entries) {
      // 1. Tenant-prefix guard. Path must be under the caller's tenant.
      //    Block `..` traversal and absolute paths defensively, and judge the path as the storage service resolves
      //    it: "{tenant}/%2e%2e/{other}/x.pdf" passed the text checks and the upload landed in the other tenant's
      //    folder (task #12 round 5).
      if (
        typeof storagePath !== "string" ||
        !storagePath.startsWith(allowedPrefix) ||
        storagePath.includes("..") ||
        storagePath.startsWith("/") ||
        !tenantFolderPathOk(storagePath, tenantId)
      ) {
        results.push({ path: storagePath, ok: false, error: "path_not_in_tenant" });
        continue;
      }

      // 2. Size cap.
      if (file.size > MAX_BYTES_PER_FILE) {
        results.push({ path: storagePath, ok: false, error: "file_too_large" });
        continue;
      }

      // 3. Magic-byte check. Trusting the upload's claimed content-type
      //    would let a .html file masquerade as a PDF and execute when
      //    served from storage. The first five bytes of every valid
      //    PDF are "%PDF-".
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (!startsWithPdfMagic(bytes)) {
        results.push({ path: storagePath, ok: false, error: "not_a_pdf" });
        continue;
      }

      // 4. Upload. upsert:false so an attacker who guesses an existing
      //    path can't overwrite it; the UI should pick unique names.
      const { error } = await admin.storage
        .from("compliance-docs")
        .upload(storagePath, bytes, {
          contentType: "application/pdf",
          upsert: false,
        });
      results.push({
        path: storagePath,
        ok: !error,
        error: error?.message,
      });
    }

    return json(200, { uploaded: results.length, results });
  } catch (err) {
    console.error("[bulk-upload-compliance] fatal:", err);
    return json(500, { error: "internal_error" });
  }
});
