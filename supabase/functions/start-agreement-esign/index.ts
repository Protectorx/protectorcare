// Self-serve subcontractor-agreement e-sign. An entity owner starts signing from their onboarding
// form: this generates the agreement PDF, creates a usign envelope + recipient (the owner) + a
// signature/date field, mints a signing token and returns it. The owner signs via the normal
// /sign/:token flow; on completion the sealed PDF is auto-filed into their compliance pack (trigger).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { PDFDocument, StandardFonts, rgb } from "npm:pdf-lib@1.17.1";
import { randomToken, sha256Hex } from "../_shared/usign-auth.ts";
import { appUrlOrResponse } from "../_shared/app-url.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (status: number, obj: unknown) =>
  new Response(JSON.stringify(obj), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const AGREEMENT_CLAUSES = [
  "1. Engagement. The Subcontractor is engaged to deliver services to participants under the umbrella of Protector & Care Advocacy Services (\"ProtectorCare\"), a registered NDIS provider.",
  "2. Compliance. The Subcontractor will comply with the NDIS Code of Conduct, NDIS Practice Standards, the NDIS Quality and Safeguards Commission requirements, and all applicable Australian laws.",
  "3. Insurance & checks. The Subcontractor will maintain current public liability insurance, professional indemnity insurance (where applicable), NDIS Worker Screening Checks and police checks for all personnel, and provide evidence on request.",
  "4. Records & invoicing. The Subcontractor will keep accurate service records and invoice only for services actually delivered, in line with the current NDIS Pricing Arrangements and Price Limits.",
  "5. Conflicts of interest. The Subcontractor will disclose any conflict of interest and will not misuse its position to steer participants.",
  "6. Confidentiality & privacy. The Subcontractor will protect participant information in accordance with the Privacy Act 1988 (Cth).",
  "7. Term & termination. Either party may end this agreement on written notice. ProtectorCare may suspend the Subcontractor immediately where compliance lapses (e.g. an expired insurance or worker check).",
];

Deno.serve(async (req) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
    try {
      const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
      const authHeader = req.headers.get("Authorization") || "";
      const jwt = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
      if (!jwt || jwt === anonKey) return json(401, { error: "Not authenticated" });
      const { data: userData } = await admin.auth.getUser(jwt);
      const callerId = userData?.user?.id;
      if (!callerId) return json(401, { error: "Not authenticated" });

      const body = await req.json().catch(() => ({} as Record<string, unknown>));
      const entityId = body?.entity_id as string | undefined;
      if (!entityId) return json(400, { error: "entity_id required" });

      // caller must be an owner/admin member of this entity
      const { data: mem } = await admin.from("business_entity_members").select("role")
        .eq("entity_id", entityId).eq("user_id", callerId).eq("active", true).maybeSingle();
      if (!mem || !["owner", "admin"].includes(mem.role)) return json(403, { error: "Only the business owner can sign the agreement" });

      const { data: entity } = await admin.from("business_entities")
        .select("id, tenant_id, legal_name, abn, contact_email, onboarding_status").eq("id", entityId).maybeSingle();
      if (!entity) return json(404, { error: "Entity not found" });
      if (["rejected"].includes(entity.onboarding_status)) return json(400, { error: "Onboarding is closed" });
      // The envelope is the entity's organisation's: U-Sign switched on, in its plan and paid up (SEC6).
      const { data: usignOn, error: entErr } = await admin.rpc("module_active_for_tenant", { _tenant_id: entity.tenant_id, _module_id: "usign" });
      if (entErr) return json(500, { error: "entitlement_check_failed" });
      if (usignOn !== true) return json(403, { error: "module_not_enabled", module: "usign" });
      const { data: prof } = await admin.from("profiles").select("full_name").eq("id", callerId).maybeSingle();
      const signerName = (prof?.full_name as string | undefined) || entity.legal_name || "Authorised signatory";
      const signerEmail = (entity.contact_email as string | undefined) || "";
      if (!signerEmail) return json(400, { error: "Add a contact email before signing" });
      // The signing link goes to the app (the APP_URL secret; no fallback: board task CFG2). Checked before the
      // envelope is created.
      const origin = appUrlOrResponse(corsHeaders);
      if (origin instanceof Response) return origin;

      // 1. Generate the agreement PDF
      const pdf = await PDFDocument.create();
      const page = pdf.addPage([595, 842]);
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
      const draw = (t: string, x: number, y: number, size = 10, f = font) => page.drawText(t, { x, y, size, font: f, color: rgb(0.1, 0.13, 0.12), maxWidth: 515, lineHeight: 14 });
      draw("SUBCONTRACTOR AGREEMENT", 40, 800, 16, bold);
      draw(`Protector & Care Advocacy Services  —  ${entity.legal_name || ""}`, 40, 778, 11, bold);
      draw(`ABN: ${entity.abn || "—"}    Date: ${new Date().toISOString().slice(0, 10)}`, 40, 762, 9);
      let y = 735;
      for (const c of AGREEMENT_CLAUSES) { draw(c, 40, y, 9.5); y -= 14 * (Math.ceil(c.length / 95) + 0.6) + 6; }
      draw("Signed by the Subcontractor:", 40, 150, 10, bold);
      page.drawLine({ start: { x: 40, y: 120 }, end: { x: 260, y: 120 }, thickness: 0.6, color: rgb(0.6, 0.65, 0.63) });
      page.drawLine({ start: { x: 320, y: 120 }, end: { x: 470, y: 120 }, thickness: 0.6, color: rgb(0.6, 0.65, 0.63) });
      draw("Signature", 40, 106, 8); draw("Date", 320, 106, 8);
      draw(signerName, 40, 92, 9);
      const bytes = await pdf.save();

      const path = `agreements/${entityId}-${Date.now()}.pdf`;
      const { error: upErr } = await admin.storage.from("files").upload(path, bytes, { contentType: "application/pdf", upsert: true });
      if (upErr) return json(500, { error: "Could not prepare the agreement", detail: upErr.message });

      // 2. Envelope + recipient + fields
      const { data: env, error: envErr } = await admin.from("usign_envelopes").insert({
        tenant_id: entity.tenant_id, created_by: callerId, title: `Subcontractor Agreement — ${entity.legal_name || "Subcontractor"}`,
        status: "sent", doc_type: "subcontractor_agreement", source_document_path: path, business_entity_id: entityId,
        current_routing_order: 1, expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(),
      }).select("id").single();
      if (envErr || !env) return json(500, { error: "Could not create the signing envelope", detail: envErr?.message });

      const { data: rec, error: recErr } = await admin.from("usign_recipients").insert({
        envelope_id: env.id, tenant_id: entity.tenant_id, name: signerName, email: signerEmail,
        routing_order: 1, recipient_role: "signer", auth_method: "email", status: "sent",
      }).select("id").single();
      if (recErr || !rec) return json(500, { error: "Could not add the signer", detail: recErr?.message });

      await admin.from("usign_fields").insert([
        { envelope_id: env.id, tenant_id: entity.tenant_id, recipient_id: rec.id, field_type: "signature", page: 1, pos_x: 0.07, pos_y: 0.855, width: 0.37, height: 0.045, required: true },
        { envelope_id: env.id, tenant_id: entity.tenant_id, recipient_id: rec.id, field_type: "date", page: 1, pos_x: 0.54, pos_y: 0.855, width: 0.25, height: 0.035, required: true },
      ]);

      // 3. Mint a signing token (returned directly — no email dependency)
      const token = randomToken();
      await admin.from("usign_recipients").update({
        access_token_hash: await sha256Hex(token), token_expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(), status: "sent",
      }).eq("id", rec.id);
      await admin.from("usign_audit_events").insert({
        envelope_id: env.id, tenant_id: entity.tenant_id, recipient_id: rec.id, event_type: "sent",
        actor: callerId, detail: { self_serve: true, doc_type: "subcontractor_agreement" },
      });

      return json(200, { ok: true, token, sign_url: `${origin}/sign/${token}` });
    } catch (err) {
      console.error("[start-agreement-esign] fatal", (err as Error).message);
      return json(500, { error: "Internal server error" });
    }
});
