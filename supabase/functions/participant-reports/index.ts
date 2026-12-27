// Subcontractor external-report upload. When a subcontractor receives an external report (OT, physio,
// GP/doctor, etc.) for a participant they're engaged to, they upload it here. The file + metadata land
// under the REAL participant in the UMBRELLA tenant (client_documents) — so ProtectorCare sees it in the
// participant's record natively — attributed to the uploading subcontractor entity. Cross-tenant, so
// this runs as service-role after verifying the caller is actively engaged (via _caller_delivery_entity).
//
// Actions: upload (file base64) · list (the caller-entity's reports for a participant) · sign (a signed
// URL for a report the caller uploaded).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { participantReportPathOk } from "../_shared/storage-path.ts";
import { checkTenantWritable } from "../_shared/tenant-access.ts";

// SEC6: what the subcontractor is told when the participant's provider's subscription has ended.
const NOT_FILED = "The participant's provider's ProtectorCare subscription has ended, so reports can't be filed into its records.";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (status: number, obj: unknown) =>
  new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const REPORT_TYPES = ["ot_report", "physio_report", "doctor_report", "specialist_report", "external_report", "other"];
const BUCKET = "files";
const MAX_BYTES = 15 * 1024 * 1024; // 15 MB

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const authHeader = req.headers.get("Authorization") || "";
    const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    if (!jwt || jwt === anonKey) return json(401, { error: "Not authenticated" });

    const userClient = createClient(url, anonKey, { global: { headers: { Authorization: authHeader } } });
    const { data: userData } = await userClient.auth.getUser();
    const callerId = userData?.user?.id;
    if (!callerId) return json(401, { error: "Not authenticated" });

    const body = await req.json().catch(() => ({} as Record<string, unknown>));
    const action = String(body?.action || "upload");
    const participantId = body?.participant_id as string | undefined;
    if (!participantId) return json(400, { error: "participant_id required" });

    // Engagement gate — the caller must be actively engaged to this participant (resolves their entity).
    const { data: entityId } = await userClient.rpc("_caller_delivery_entity", { _participant_id: participantId });
    if (!entityId) return json(403, { error: "You're not engaged with this participant" });
    const uploadedBy = `entity:${entityId}`;

    const admin = createClient(url, serviceKey);

    // Participant + their (umbrella) tenant.
    const { data: participant } = await admin.from("clients").select("id, tenant_id, name").eq("id", participantId).is("deleted_at", null).maybeSingle();
    if (!participant?.tenant_id) return json(404, { error: "Participant not found" });

    if (action === "list") {
      const { data: docs } = await admin.from("client_documents")
        .select("id, file_name, document_type, created_at, notes")
        .eq("tenant_id", participant.tenant_id).eq("client_id", participantId).eq("uploaded_by", uploadedBy)
        .order("created_at", { ascending: false }).limit(100);
      return json(200, { reports: docs ?? [] });
    }

    if (action === "sign") {
      const docId = body?.document_id as string | undefined;
      if (!docId) return json(400, { error: "document_id required" });
      const { data: doc } = await admin.from("client_documents")
        .select("file_path, uploaded_by, client_id").eq("id", docId).maybeSingle();
      if (!doc || doc.client_id !== participantId || doc.uploaded_by !== uploadedBy) return json(403, { error: "Not found" });
      // only where the upload action below stores a report (task #12 round 4: the path comes from the row)
      if (!participantReportPathOk(doc.file_path, participant.tenant_id, participantId)) return json(403, { error: "Not found" });
      const { data: signed, error: signErr } = await admin.storage.from(BUCKET).createSignedUrl(doc.file_path as string, 300);
      if (signErr || !signed) return json(500, { error: "Could not open the report" });
      return json(200, { url: signed.signedUrl });
    }

    // action === "upload"
    // SEC6: nothing is filed into an organisation whose subscription has ended (read-only or closed), before the
    // file is read or stored
    const writable = await checkTenantWritable(admin, participant.tenant_id);
    if (!writable.ok) {
      return json(writable.status, writable.status === 403 ? { error: "organisation_read_only", message: NOT_FILED } : writable.body);
    }
    const fileB64 = body?.file_base64 as string | undefined;
    const fileName = String(body?.file_name || "report.pdf").slice(0, 200).replace(/[^\w.\-() ]+/g, "_");
    const mimeType = String(body?.mime_type || "application/octet-stream");
    const reportType = REPORT_TYPES.includes(String(body?.report_type)) ? String(body?.report_type) : "external_report";
    const title = body?.title ? String(body.title).slice(0, 500) : null;
    if (!fileB64) return json(400, { error: "file_base64 required" });

    let bytes: Uint8Array;
    try {
      const b64 = fileB64.includes(",") ? fileB64.slice(fileB64.indexOf(",") + 1) : fileB64;
      bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    } catch { return json(400, { error: "invalid file encoding" }); }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) return json(400, { error: "file must be between 1 byte and 15 MB" });

    // Store under the umbrella tenant's prefix so ProtectorCare's existing document flows serve it.
    const path = `${participant.tenant_id}/participant-reports/${participantId}/${crypto.randomUUID()}-${fileName}`;
    const { error: upErr } = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: mimeType, upsert: false });
    if (upErr) return json(500, { error: "Could not store the report", detail: upErr.message });

    const { data: docRow, error: docErr } = await admin.from("client_documents").insert({
      tenant_id: participant.tenant_id, client_id: participantId, file_name: fileName, file_path: path,
      file_size: bytes.byteLength, mime_type: mimeType, document_type: reportType, status: "received",
      uploaded_by: uploadedBy, notes: title,
    }).select("id").single();
    if (docErr) {
      await admin.storage.from(BUCKET).remove([path]).catch(() => {});
      return json(500, { error: "Could not record the report", detail: docErr.message });
    }

    await admin.from("audit_logs").insert({
      tenant_id: participant.tenant_id, user_id: callerId, action: "subcontractor_participant_report",
      entity_type: "client_documents", new_data: { participant_id: participantId, entity_id: entityId, document_id: docRow.id, report_type: reportType },
    }).catch(() => {});

    return json(200, { ok: true, document_id: docRow.id });
  } catch (err) {
    console.error("[participant-reports] fatal", (err as Error).message);
    return json(500, { error: "Internal server error" });
  }
});
