// Public form-engine intake endpoint (P1). Self-contained single-file deploy.
// The PRTCAS marketing site posts here UNAUTHENTICATED (verify_jwt=false); this is a
// public endpoint by design, so abuse controls stand in for auth: honeypot, strict
// server-side validation, size caps, and a per-IP hourly rate limit. Writes go through
// the SERVICE ROLE (no anon INSERT policy on the intake tables — see
// 20260718190000_ndis_form_engine_tables). Submissions are tenant-scoped to the
// canonical PRTCAS platform tenant (tenants.is_platform). No money moves here:
// reimbursement/invoice land as intake requests for a support coordinator to approve.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { invokeInternalFunction } from "../_shared/service-auth.ts";
import { checkTenantWritable } from "../_shared/tenant-access.ts";

// SEC6: what a member of the public is told when the organisation a form files into has had its subscription end.
const NOT_TAKING = "This organisation isn't taking submissions through ProtectorCare at the moment.";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const FORM_TYPES = new Set([
  "enquiry", "reimbursement", "provider_invoice", "provider_registration", "feedback",
  "privacy_complaint", "incident", "plan_review", "whistleblower",
  "participant_referral", "ndis_intake", "job_application",
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// NDIS-plan upload (ndis_intake only): private bucket, service-role writes, staff-only reads.
const UPLOAD_BUCKET = "intake-uploads";
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // mirrors the bucket file_size_limit
const UPLOAD_CONTENT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
};
// Form types that may carry a supporting document: the NDIS plan (ndis_intake) and claim evidence
// (reimbursement receipt, provider invoice/bill, plan-review document) which the AI claim-check reads.
const UPLOAD_FORM_TYPES = new Set(["ndis_intake", "reimbursement", "provider_invoice", "plan_review"]);
// The provider invoice form is the invoice itself: the document is required (G3).
const FILE_REQUIRED_FORM_TYPES = new Set(["provider_invoice"]);
// Knowledge Hub referral attribution (G12): the article a visitor read before a referral/intake.
const ARTICLE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,159}$/;
const FEEDBACK_TYPES = new Set(["compliment", "feedback", "complaint"]);
const INVOLVEMENT = new Set(["participant", "family_or_carer", "provider", "worker", "member_of_public", "other"]);

const MAX_VALUE_LEN = 5000;
const MAX_PAYLOAD_BYTES = 20000;
const RATE_LIMIT_PER_HOUR = 10;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Spoof-resistant magic-byte check per accepted extension — an extension-only gate is trivially
// bypassed (rename anything to .pdf). A file whose real bytes don't match its extension is rejected
// before it is ever stored. (.docx is a ZIP container; legacy .doc is an OLE compound file.)
const MAGIC_OK: Record<string, (b: Uint8Array) => boolean> = {
  pdf:  (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46,
  jpg:  (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  jpeg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png:  (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  webp: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  docx: (b) => b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05),
  doc:  (b) => b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0,
};
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(d)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

function clampStr(v: unknown): string {
  return String(v ?? "").trim().slice(0, MAX_VALUE_LEN);
}
function centsFrom(v: unknown): number {
  const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
function isoDateOrNull(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  try {
    // Two body shapes: plain JSON (every form), or multipart/form-data (ndis_intake with an
    // attached NDIS plan) — a "payload" part carrying the same JSON plus an optional "file".
    let body: Record<string, unknown> = {};
    let uploadFile: File | null = null;
    const contentType = req.headers.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
      let form: FormData;
      try { form = await req.formData(); } catch { return json({ error: "bad_form" }, 400); }
      const payloadStr = String(form.get("payload") ?? "");
      if (payloadStr.length > MAX_PAYLOAD_BYTES) return json({ error: "payload_too_large" }, 413);
      try { body = JSON.parse(payloadStr || "{}"); } catch { return json({ error: "bad_json" }, 400); }
      const f = form.get("file");
      if (f instanceof File && f.size > 0) uploadFile = f;
    } else {
      const raw = await req.text();
      if (raw.length > MAX_PAYLOAD_BYTES) return json({ error: "payload_too_large" }, 413);
      try { body = JSON.parse(raw || "{}"); } catch { return json({ error: "bad_json" }, 400); }
    }

    // Honeypot: bots fill hidden fields. Pretend success and drop.
    if (clampStr(body.hp)) return json({ ok: true });

    const formType = String(body.formType || "");
    if (!FORM_TYPES.has(formType)) return json({ error: "invalid_form_type" }, 400);

    const fieldsIn = (body.fields && typeof body.fields === "object") ? body.fields as Record<string, unknown> : {};
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(fieldsIn)) {
      if (typeof k !== "string") continue;
      const val = clampStr(v);
      if (val) fields[k.slice(0, 60)] = val;
    }
    // Storage paths are SERVER-SET ONLY. A client must never be able to inject a claim_file/plan_file
    // path into the payload (confused-deputy: staff/AI would then sign+open an attacker-chosen path).
    delete fields.claim_file; delete fields.plan_file;
    delete fields.claim_file_name; delete fields.plan_file_name;

    // Must carry at least one substantive free-text field. ndis_intake is substantive via its
    // structured identity fields instead (name + phone) — its free-text fields are all optional.
    const substantive = ["message", "body", "description", "disclosure", "supports", "support_needs", "notes", "reason"];
    const isSubstantive = formType === "ndis_intake"
      ? Boolean(fields.first_name && fields.phone)
      : substantive.some((f) => fields[f]);
    if (!isSubstantive) return json({ error: "empty_submission" }, 400);

    // File uploads are accepted for the NDIS intake form and claim forms; validate before any insert.
    if (uploadFile && !UPLOAD_FORM_TYPES.has(formType)) uploadFile = null;
    if (!uploadFile && FILE_REQUIRED_FORM_TYPES.has(formType)) return json({ error: "file_required" }, 400);
    let uploadExt = "";
    let uploadBytes: Uint8Array | null = null;
    if (uploadFile) {
      if (uploadFile.size > MAX_UPLOAD_BYTES) return json({ error: "file_too_large" }, 413);
      uploadExt = (uploadFile.name.toLowerCase().match(/\.(pdf|docx?|jpe?g|png|webp)$/)?.[1]) ?? "";
      if (!uploadExt || !UPLOAD_CONTENT_TYPES[uploadExt]) return json({ error: "invalid_file" }, 400);
      // Magic-byte check: the real content must match the declared extension.
      uploadBytes = new Uint8Array(await uploadFile.arrayBuffer());
      const magic = MAGIC_OK[uploadExt];
      if (!magic || !magic(uploadBytes)) return json({ error: "invalid_file_content" }, 400);
    }

    const email = fields.email ? fields.email.toLowerCase() : "";
    if (email && !EMAIL_RE.test(email)) return json({ error: "invalid_email" }, 400);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // Tenant: a job application belongs to the organisation that published the position (careers
    // page, owner decision 1 Oct); every other form goes to the canonical PRTCAS platform tenant.
    let tenantId: string | undefined;
    const positionId = formType === "job_application" ? String(fields.position_id || "") : "";
    if (formType === "job_application") {
      if (!UUID_RE.test(positionId)) return json({ error: "invalid_position" }, 400);
      if (!fields.name || !email) return json({ error: "name_and_email_required" }, 400);
      const { data: posTenant, error: posErr } = await supabase.rpc("svc_careers_position_tenant", { _position_id: positionId });
      if (posErr) { console.error("[submit-form] position lookup", posErr.code); return json({ error: "server_error" }, 500); }
      if (!posTenant) return json({ error: "position_closed" }, 410);
      tenantId = posTenant as string;
    } else {
      const { data: tenantRow } = await supabase.from("tenants").select("id").eq("is_platform", true).maybeSingle();
      tenantId = tenantRow?.id as string | undefined;
    }
    if (!tenantId) { console.error("[submit-form] no platform tenant flagged"); return json({ error: "server_error" }, 500); }
    // SEC6: nothing is filed into an organisation whose subscription has ended (read-only or closed), before
    // anything is counted, stored or saved (the platform organisation never lapses)
    const writable = await checkTenantWritable(supabase, tenantId);
    if (!writable.ok) {
      return json(writable.status === 403 ? { error: "organisation_read_only", message: NOT_TAKING } : writable.body, writable.status);
    }

    const ipHeader = req.headers.get("x-forwarded-for") || "";
    const ip = ipHeader.split(",")[0].trim() || null;
    const userAgent = clampStr(req.headers.get("user-agent")).slice(0, 500);

    // Per-IP hourly rate limit (best-effort; service-role read).
    if (ip) {
      const sinceIso = new Date(Date.now() - 3600_000).toISOString();
      const { count } = await supabase
        .from("form_submissions")
        .select("id", { count: "exact", head: true })
        .eq("ip", ip)
        .gte("submitted_at", sinceIso);
      if ((count ?? 0) >= RATE_LIMIT_PER_HOUR) return json({ error: "rate_limited" }, 429);
    }

    // ── feedback → dedicated table ──
    if (formType === "feedback") {
      // Feedback rows go to feedback_submissions (no ip column), so the form_submissions count above
      // never saw them: the feedback form had no per-IP limit at all. Count it on the shared window table
      // (best-effort, like the check above). Each complaint can also start a background Laya check, so an
      // unlimited anonymous loop would have reached the shared Laya server (review fix, PR #58).
      if (ip) {
        const { data: allowed, error: rlErr } = await supabase.rpc("check_rate_limit_window", {
          p_identifier: ip, p_endpoint: "submit-form:feedback:ip", p_max: RATE_LIMIT_PER_HOUR, p_window_seconds: 3600,
        });
        if (rlErr) console.error("[submit-form] feedback rate limit unavailable", rlErr.code);
        else if (allowed !== true) return json({ error: "rate_limited" }, 429);
      }
      const submissionType = FEEDBACK_TYPES.has(fields.feedback_type) ? fields.feedback_type : "feedback";
      const involvement = INVOLVEMENT.has(fields.involvement) ? fields.involvement : null;
      const { error } = await supabase.from("feedback_submissions").insert({
        tenant_id: tenantId,
        submission_type: submissionType,
        name: fields.name || null,
        email: email || null,
        phone: fields.phone || null,
        involvement,
        is_confidential: /^(true|on|yes|1)$/i.test(fields.confidential || ""),
        body: fields.message || fields.body || fields.description || "",
      });
      if (error) { console.error("[submit-form] feedback insert", error.code); return json({ error: "server_error" }, 500); }
      return json({ ok: true });
    }

    // Link this submission to the participant it belongs to, so it shows up under that individual for
    // their provider. Two ways: (1) a logged-in participant submitting from their portal — resolve their
    // own client record from the verified JWT; (2) a public submission that carries a matching NDIS
    // number. Anonymous, unmatched submissions stay unlinked (participant_id null → staff link later).
    let participantId: string | null = null;
    const authHeader = req.headers.get("Authorization") || "";
    const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    if (bearer && bearer !== anonKey) {
      try {
        const { data: u } = await supabase.auth.getUser(bearer);
        if (u?.user?.id) {
          const { data: c } = await supabase.from("clients").select("id").eq("user_id", u.user.id).maybeSingle();
          if (c?.id) participantId = c.id as string;
        }
      } catch { /* not a user token — public submission */ }
    }
    if (!participantId && ["reimbursement", "plan_review", "provider_invoice"].includes(formType) && fields.ndis_number) {
      try {
        // Service role has no session, so the tenant must be explicit — resolve_client_by_ndis
        // derived it from auth.uid() and always returned null here (the link never happened).
        const { data: cid } = await supabase.rpc("svc_resolve_client_by_ndis", { _tenant_id: tenantId, _ndis: fields.ndis_number });
        if (cid) participantId = cid as string;
      } catch { /* best-effort match */ }
    }

    // Knowledge Hub attribution: kept only when it names a published public article.
    let sourceArticle: string | null = null;
    const articleIn = clampStr(body.sourceArticle).toLowerCase();
    if (articleIn && ARTICLE_SLUG_RE.test(articleIn)) {
      const { data: art, error: artErr } = await supabase.from("knowledge_articles").select("id")
        .eq("slug", articleIn).eq("is_public", true).eq("is_published", true).is("deleted_at", null).maybeSingle();
      if (artErr) console.error("[submit-form] article attribution lookup", artErr.code);
      else if (art?.id) sourceArticle = articleIn;
    }

    // ── everything else → form_submissions (intake + approval queue) ──
    const idempotencyKey = clampStr(body.idempotencyKey) || null;
    const insertRow: Record<string, unknown> = {
      tenant_id: tenantId,
      form_type: formType,
      participant_id: participantId,
      submitted_by_email: email || null,
      payload: fields,
      status: "received",
      idempotency_key: idempotencyKey,
      source_article_slug: sourceArticle,
      ip,
      user_agent: userAgent || null,
    };
    const { data: sub, error: subErr } = await supabase
      .from("form_submissions").insert(insertRow).select("id").single();

    if (subErr) {
      // Duplicate idempotency key → treat as already-received (double submit).
      if ((subErr as { code?: string }).code === "23505") {
        // A job application is only "received" if the first attempt reached the pipeline. If its key
        // could not be released after a failed apply, don't confirm a duplicate of a failure.
        if (formType === "job_application" && idempotencyKey) {
          const { data: prior } = await supabase.from("form_submissions").select("id").eq("idempotency_key", idempotencyKey).maybeSingle();
          const { count: failed, error: evErr } = prior?.id
            ? await supabase.from("submission_events").select("id", { count: "exact", head: true })
                .eq("submission_id", prior.id).eq("event_type", "apply_failed")
            : { count: 1, error: null };
          if (evErr || (failed ?? 0) > 0) return json({ error: "server_error" }, 500);
        }
        return json({ ok: true, deduped: true });
      }
      console.error("[submit-form] form_submissions insert", (subErr as { code?: string }).code);
      return json({ error: "server_error" }, 500);
    }
    const submissionId = sub!.id as string;

    // Append-only intake event.
    await supabase.from("submission_events").insert({
      tenant_id: tenantId, submission_id: submissionId, event_type: "received", actor: "public",
      detail: { form_type: formType },
    });

    // Job application → an applicant on the position in that organisation's Recruitment pipeline; its
    // admins and managers are notified. A failure here is reported, not swallowed: the applicant must
    // not be told "received" when the application never reached the pipeline.
    if (formType === "job_application") {
      const { error: appErr } = await supabase.rpc("svc_careers_apply", {
        _position_id: positionId, _name: fields.name, _email: email, _phone: fields.phone || null,
        _message: fields.message || null, _resume_link: fields.resume_link || null, _submission_id: submissionId,
      });
      if (appErr) {
        console.error("[submit-form] svc_careers_apply", appErr.code, appErr.message);
        await supabase.from("submission_events").insert({
          tenant_id: tenantId, submission_id: submissionId, event_type: "apply_failed", actor: "system",
          detail: { error: appErr.message },
        });
        // Release the idempotency key: the form keeps the same key across retries, so leaving it on
        // this row would send the applicant's "Try again" down the duplicate path and tell them
        // "sent" although no applicant was created.
        const { error: relErr } = await supabase.from("form_submissions")
          .update({ idempotency_key: null }).eq("id", submissionId);
        if (relErr) console.error("[submit-form] release idempotency key", relErr.code);
        return json({ error: (appErr.message || "").includes("position_closed") ? "position_closed" : "server_error" },
                    (appErr.message || "").includes("position_closed") ? 410 : 500);
      }
      return json({ ok: true, id: submissionId });
    }

    // NDIS-plan / claim attachment: store under an unguessable per-submission path, then record the
    // storage path in the submission payload. The submission stands without it, but the response says
    // attachment: "failed" so the form tells the submitter to send the file another way.
    let attachment: "stored" | "failed" | "none" = "none";
    if (uploadFile && uploadExt && uploadBytes) {
      const isPlan = formType === "ndis_intake";
      const path = `${isPlan ? "ndis-intake" : "claims"}/${submissionId}/${crypto.randomUUID()}.${uploadExt}`;
      const { error: upErr } = await supabase.storage
        .from(UPLOAD_BUCKET)
        .upload(path, uploadBytes, { contentType: UPLOAD_CONTENT_TYPES[uploadExt] });
      if (upErr) {
        console.error("[submit-form] upload failed (non-fatal)", (upErr as { message?: string }).message);
        attachment = "failed";
        await supabase.from("submission_events").insert({
          tenant_id: tenantId, submission_id: submissionId, event_type: "attachment_failed", actor: "system",
          detail: { reason: "storage_upload_failed" },
        });
      } else {
        const key = isPlan ? "plan_file" : "claim_file";
        fields[key] = path;
        fields[`${key}_name`] = clampStr(uploadFile.name).slice(0, 120);
        const { error: linkErr } = await supabase.from("form_submissions").update({ payload: fields }).eq("id", submissionId);
        attachment = linkErr ? "failed" : "stored";
        if (linkErr) console.error("[submit-form] attachment link failed", linkErr.code);
        // Quarantine record — the file is NOT servable to staff/AI until scan-upload marks it 'clean'.
        // The storage trigger (tg_storage_object_quarantine) has usually recorded this object already,
        // WITHOUT a tenant or submission (the key isn't tenant-prefixed and this upload has no owner),
        // so a plain insert hit the primary key and the attribution was lost — which later broke the
        // manual release (E2E #17). Upsert only the attribution: scan_status is left to the scanner
        // (it defaults to 'pending' when this is the first write).
        const { error: scanRowErr } = await supabase.from("upload_scans").upsert({
          bucket: UPLOAD_BUCKET, path, tenant_id: tenantId, submission_id: submissionId,
          sha256: await sha256Hex(uploadBytes), declared_type: uploadExt,
          size_bytes: uploadBytes.length,
        }, { onConflict: "bucket,path" });
        if (scanRowErr) console.error("[submit-form] quarantine attribution failed (file stays quarantined)", scanRowErr.code);
        // Kick the internal AV scan worker now (vault service token — the runtime key 401'd at
        // scan-upload's verify_jwt gateway). Quarantine holds regardless of the outcome and the
        // scheduled sweep rescans any row still 'pending'; a failed kick is logged, not hidden.
        const scanKick = invokeInternalFunction(supabase, "scan-upload", { bucket: UPLOAD_BUCKET, path }, 30_000)
          .then((scan) => {
            if (!scan.ok) console.error("[submit-form] scan-upload kick failed (row stays pending for the sweep)", scan.error);
          });
        // Don't hold the public form response on the scan: let the runtime finish it in the background.
        const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
        if (runtime?.waitUntil) runtime.waitUntil(scanKick); else await scanKick;
      }
    }

    // Reimbursement: create the financial intake record (status 'submitted' = awaiting
    // coordinator approval). No payment is initiated here.
    if (formType === "reimbursement") {
      const { error: rErr } = await supabase.from("reimbursements").insert({
        tenant_id: tenantId,
        participant_id: participantId,
        submission_id: submissionId,
        claimable_amount_cents: centsFrom(fields.amount),
        receipt_number: fields.receipt_number || fields.receipt || null,
        payment_date: isoDateOrNull(fields.service_date || fields.payment_date),
        evidence_ref: fields.claim_file || null,
        reason: fields.description || fields.reason || null,
        submitted_by_email: email || null,
        submitted_by_name: fields.name || null,
        status: "submitted",
      });
      if (rErr) console.error("[submit-form] reimbursement insert (non-fatal)", (rErr as { code?: string }).code);
    }

    return json({ ok: true, id: submissionId, attachment });
  } catch (e) {
    console.error("[submit-form] unhandled", (e as Error)?.message);
    return json({ error: "server_error" }, 500);
  }
});
