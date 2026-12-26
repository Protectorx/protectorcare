import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";

// CORS headers — inlined because @supabase/supabase-js does not export
// a /cors subpath. The previous import path would fail to resolve at
// cold start.
const ALLOWED_ORIGIN = Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "*";
const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

interface SuperRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  superAmount: number;
  fundName: string;
  fundAbn: string;
  memberNumber: string;
}

/** Minimal hand-rolled validator — Zod is not yet in the edge-function dep set. */
function validateRecords(input: unknown): SuperRecord[] {
  if (!Array.isArray(input)) {
    throw new Error("records must be an array");
  }
  if (input.length === 0) {
    throw new Error("records is empty");
  }
  if (input.length > 5000) {
    throw new Error("records exceeds maximum batch size of 5000");
  }
  const isStr = (v: unknown) => typeof v === "string" && v.length > 0 && v.length < 256;
  return input.map((r, idx) => {
    if (!r || typeof r !== "object") throw new Error(`records[${idx}] not an object`);
    const rec = r as Record<string, unknown>;
    if (!isStr(rec.id)) throw new Error(`records[${idx}].id invalid`);
    if (!isStr(rec.employeeId)) throw new Error(`records[${idx}].employeeId invalid`);
    if (!isStr(rec.employeeName)) throw new Error(`records[${idx}].employeeName invalid`);
    const amt = Number(rec.superAmount);
    if (!Number.isFinite(amt) || amt <= 0 || amt > 1_000_000) {
      throw new Error(`records[${idx}].superAmount out of range`);
    }
    return {
      id: rec.id as string,
      employeeId: rec.employeeId as string,
      employeeName: rec.employeeName as string,
      superAmount: Math.round(amt * 100) / 100,
      fundName: typeof rec.fundName === "string" ? rec.fundName : "",
      fundAbn: typeof rec.fundAbn === "string" ? rec.fundAbn : "",
      memberNumber: typeof rec.memberNumber === "string" ? rec.memberNumber : "",
    };
  });
}

serveWithSentry("submit-super-batch", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json(405, { error: "method_not_allowed" });
  }

  // ─── Auth ────────────────────────────────────────────────────────
  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return json(401, { error: "unauthorized" });
  }

  // Anon-key client carrying the caller's JWT — RLS applies, so any
  // table read below is automatically tenant-scoped to the caller.
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );

  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();
  if (userErr || !user) {
    return json(401, { error: "unauthorized" });
  }

  // Resolve tenant from the caller's profile. NEVER trust the body.
  // The legacy code took `tenantId` from the body, which let any
  // authenticated user submit a batch into someone else's tenant.
  const { data: profile, error: profileErr } = await supabase
    .from("profiles")
    .select("tenant_id")
    .eq("id", user.id)
    .maybeSingle();
  if (profileErr || !profile?.tenant_id) {
    return json(403, { error: "no_tenant" });
  }
  const tenantId = profile.tenant_id as string;

  // ─── Input parsing ───────────────────────────────────────────────
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "invalid_json" });
  }

  const provider = typeof body.provider === "string" ? body.provider : "beam";
  const payrollRunId = typeof body.payrollRunId === "string" ? body.payrollRunId : "";
  if (!payrollRunId) {
    return json(400, { error: "missing_payroll_run_id" });
  }

  let records: SuperRecord[];
  try {
    records = validateRecords(body.records);
  } catch (e) {
    return json(400, { error: "invalid_records", detail: (e as Error).message });
  }

  // ─── Idempotency ────────────────────────────────────────────────
  // Caller may supply an explicit key, else we derive a stable one
  // from (payroll_run_id, provider). A repeat call with the same
  // payroll run and provider always collapses to the same batch row.
  const idempotencyKey =
    (typeof body.idempotency_key === "string" && body.idempotency_key) ||
    `${payrollRunId}:${provider}`;

  // Service-role client for the idempotency lookup + write. RLS bypass
  // is safe because every write below pins tenant_id to the caller's
  // tenant — never to a value from the body.
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!serviceKey) {
    console.error("submit-super-batch: SUPABASE_SERVICE_ROLE_KEY not set");
    return json(500, { error: "internal_error" });
  }
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey);
  if (await callerIsAuditor(admin, user.id)) return json(403, AUDITOR_READ_ONLY_ERROR);

  // Super batches are payroll data (SEC6B). The service-role reads and writes below pass the payroll module's table
  // gate, so the organisation's entitlement is checked here, before any payroll row is read: payroll switched on, in
  // its plan, and not expired (module_active_for_tenant, as generate-payslip and deliver-payslips do).
  const { data: payrollOn, error: entErr } = await admin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: "payroll" });
  if (entErr) {
    console.error("submit-super-batch entitlement check failed:", entErr);
    return json(500, { error: "entitlement_check_failed" });
  }
  if (payrollOn !== true) return json(403, { error: "module_not_enabled", module: "payroll" });

  // Has this batch already been submitted?
  const { data: existing, error: existingErr } = await admin
    .from("super_batches")
    .select("id, provider_reference_id, status")
    .eq("tenant_id", tenantId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  if (existingErr) {
    console.error("submit-super-batch existing lookup failed:", existingErr);
    return json(500, { error: "internal_error" });
  }
  if (existing) {
    return json(200, {
      batchId: existing.id,
      providerReference: existing.provider_reference_id,
      status: existing.status,
      errors: [],
      replayed: true,
    });
  }

  // Verify the payroll run actually belongs to the caller's tenant.
  // Cheap defense-in-depth on top of the upstream RLS check.
  const { data: run, error: runErr } = await admin
    .from("payroll_runs")
    .select("id, tenant_id, status")
    .eq("id", payrollRunId)
    .maybeSingle();
  if (runErr) {
    console.error("submit-super-batch payroll lookup failed:", runErr);
    return json(500, { error: "internal_error" });
  }
  if (!run || run.tenant_id !== tenantId) {
    return json(404, { error: "payroll_run_not_found" });
  }
  // A draft's super is not batched: the run may still be discarded or replaced (as the Rust service refuses too).
  if (!["approved", "processed", "paid"].includes(String(run.status))) {
    return json(409, { error: "payroll_run_not_approved" });
  }

  // ─── Provider call ──────────────────────────────────────────────
  // The real Beam clearing-house API is NOT built yet, so no batch is actually
  // lodged with a super fund. We must not report "submitted" — that would tell
  // Finance the money is on its way when it isn't. Record a manual reference and
  // leave the batch as manual_pending so it's clearly awaiting real lodgement.
  let providerReference: string;
  // const until the Beam call below is implemented (see the TODO) — at which point
  // this becomes `let` again and is set from the provider response.
  const submittedToProvider = false;
  if (provider === "beam") {
    const BEAM_API_KEY = Deno.env.get("BEAM_API_KEY");
    if (!BEAM_API_KEY) {
      console.warn("submit-super-batch: BEAM_API_KEY not configured — manual_pending");
    }
    // TODO: when the Beam API is implemented, call it here and set
    // submittedToProvider = true + providerReference from the response.
    providerReference = `MANUAL-${Date.now()}`;
  } else {
    providerReference = `MANUAL-${Date.now()}`;
  }
  const batchStatus = submittedToProvider ? "submitted" : "manual_pending";

  const totalAmount = records.reduce((s, r) => s + r.superAmount, 0);

  // ─── Persist batch row ──────────────────────────────────────────
  // The unique index uq_super_batches_tenant_idempotency catches the
  // race where two concurrent requests arrive before either has
  // committed. On conflict, re-read the winning row and return it.
  const { data: inserted, error: insertErr } = await admin
    .from("super_batches")
    .insert({
      tenant_id: tenantId,
      payroll_run_id: payrollRunId,
      provider,
      provider_reference_id: providerReference,
      total_amount: totalAmount,
      employee_count: records.length,
      status: batchStatus,
      submitted_at: submittedToProvider ? new Date().toISOString() : null,
      idempotency_key: idempotencyKey,
      created_by: user.id,
    })
    .select("id, provider_reference_id, status")
    .single();

  if (insertErr) {
    // 23505 = unique_violation. Race lost — re-read the winner.
    if ((insertErr as { code?: string }).code === "23505") {
      const { data: winner } = await admin
        .from("super_batches")
        .select("id, provider_reference_id, status")
        .eq("tenant_id", tenantId)
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (winner) {
        return json(200, {
          batchId: winner.id,
          providerReference: winner.provider_reference_id,
          status: winner.status,
          errors: [],
          replayed: true,
        });
      }
    }
    console.error("submit-super-batch insert failed:", insertErr);
    return json(500, { error: "internal_error" });
  }

  return json(200, {
    batchId: inserted!.id,
    providerReference: inserted!.provider_reference_id,
    status: inserted!.status,
    errors: [],
    replayed: false,
  });
});
