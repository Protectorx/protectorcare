import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

// ─── Types ────────────────────────────────────────────
export interface SuperBatchInput {
  tenantId: string;
  userId: string;
  payrollRunId: string;
  records: SuperRecordInput[];
}

export interface SuperRecordInput {
  id: string;
  employeeId: string;
  employeeName: string;
  superAmount: number;
  /** Employer super guarantee part of superAmount (SuperStream contribution type SG). */
  sgAmount?: number;
  /** Salary-sacrificed part of superAmount (contribution type salary sacrifice). */
  salarySacrificeAmount?: number;
  fundName: string;
  fundAbn: string;
  memberNumber: string;
}

export interface SuperBatchResult {
  batchId: string;
  providerReference: string | null;
  // manual_pending = recorded for reconciliation but NOT lodged with a fund
  // (no live clearing-house integration). Never report this as "submitted".
  status: "submitted" | "manual_pending" | "failed";
  errors: string[];
}

// ─── Adapter interface ────────────────────────────────
export interface SuperProviderAdapter {
  readonly name: string;
  submitBatch(batch: SuperBatchInput): Promise<SuperBatchResult>;
}

// ─── Beam adapter (stub — requires BEAM_API_KEY) ──────
export class BeamAdapter implements SuperProviderAdapter {
  readonly name = "beam";

  async submitBatch(batch: SuperBatchInput): Promise<SuperBatchResult> {
    // In production, this calls the Beam super clearing API via edge function
    try {
      const { data, error } = await supabase.functions.invoke("submit-super-batch", {
        body: {
          provider: "beam",
          tenantId: batch.tenantId,
          payrollRunId: batch.payrollRunId,
          records: batch.records,
        },
      });
      // supabase-js does not throw on non-2xx responses from invoke; it
      // resolves with `error` populated. Previously this branch silently
      // surfaced a TypeError when `data` was null, hiding real failures.
      if (error || !data || !data.batchId) {
        const msg =
          error?.message ??
          (data && (data as any).error) ??
          "Super clearing house request failed";
        return {
          batchId: "",
          providerReference: null,
          status: "failed",
          errors: [String(msg)],
        };
      }
      return {
        batchId: data.batchId,
        providerReference: data.providerReference || null,
        // Trust the edge function's status. Until the Beam clearing-house API is
        // live it returns "manual_pending" — do NOT upgrade that to "submitted".
        status: data.status === "submitted" ? "submitted" : "manual_pending",
        errors: [],
      };
    } catch (err: any) {
      return {
        batchId: "",
        providerReference: null,
        status: "failed",
        errors: [err.message || "Super clearing house request failed"],
      };
    }
  }

}

// ─── Fallback adapter (manual/CSV export) ─────────────
export class FallbackAdapter implements SuperProviderAdapter {
  readonly name = "manual";

  async submitBatch(batch: SuperBatchInput): Promise<SuperBatchResult> {
    // Manual mode: prepared for CSV export but NOT lodged with a fund.
    return {
      batchId: crypto.randomUUID(),
      providerReference: `MANUAL-${Date.now()}`,
      status: "manual_pending",
      errors: [],
    };
  }

}

// ─── Factory ──────────────────────────────────────────
const adapters: Record<string, SuperProviderAdapter> = {
  beam: new BeamAdapter(),
  manual: new FallbackAdapter(),
};

export function getSuperProvider(name: string = "beam"): SuperProviderAdapter {
  return adapters[name] || adapters.manual;
}

// ─── Orchestrator ─────────────────────────────────────
export async function createAndSubmitSuperBatch(
  tenantId: string,
  userId: string,
  payrollRunId: string,
  provider: string = "beam"
): Promise<{ batchId: string; status: string }> {
  // 1. Fetch super_records for this payroll run.
  // NOTE: super_records has BOTH payroll_run_id (this run) and
  // payroll_entry_id (per-employee row). We want all records for the run,
  // so filter on payroll_run_id. The previous query filtered on
  // payroll_entry_id with a run id, which can never match, so every batch
  // failed end-to-end with "No super records found for this payroll run".
  const { data: superRecords, error: srErr } = await supabase
    .from("super_records")
    .select("*, employees(full_name)")
    .eq("tenant_id", tenantId)
    .eq("payroll_run_id", payrollRunId)
    // only those not yet in a batch: a record is linked to one batch, once (tg_super_records_batch_link)
    .is("batch_id", null);
  if (srErr) {
    throw new Error(`Failed to load super records: ${srErr.message}`);
  }
  if (!superRecords || superRecords.length === 0) {
    throw new Error("No super records of this payroll run are waiting for a batch");
  }

  const recordIds = superRecords.map((r: any) => r.id);
  const records: SuperRecordInput[] = superRecords.map((r: any) => ({
    id: r.id,
    employeeId: r.employee_id,
    employeeName: r.employees?.full_name || "Unknown",
    superAmount: Number(r.super_amount),
    sgAmount: r.sg_amount != null ? Number(r.sg_amount) : Number(r.super_amount) - Number(r.salary_sacrifice_amount ?? 0),
    salarySacrificeAmount: Number(r.salary_sacrifice_amount ?? 0),
    fundName: r.fund_name || "",
    fundAbn: r.fund_abn || "",
    memberNumber: r.member_number || "",
  }));
  const totalAmount = records.reduce((s, r) => s + r.superAmount, 0);

  // 2. Submit via the submit-super-batch edge function — the SINGLE writer for the
  //    super_batches row (idempotent + tenant-pinned), for both the beam and
  //    manual providers. Previously the client inserted a draft AND the edge
  //    inserted a second row → orphan/duplicate batches per run.
  const { data, error } = await supabase.functions.invoke("submit-super-batch", {
    body: { provider, tenantId, payrollRunId, records },
  });
  if (error) throw new Error(error.message || "Super batch submission failed");
  const res = data as { batchId?: string; status?: string; error?: string } | null;
  if (!res || res.error || !res.batchId) {
    throw new Error(res?.error || "Super batch submission failed");
  }
  const batchId = res.batchId;
  const status = res.status || "manual_pending";

  // 3. Link the super records to the batch.
  const { error: linkErr } = await supabase.from("super_records").update({ batch_id: batchId } as any)
    .in("id", recordIds).is("batch_id", null);
  if (linkErr) throw new Error(`The batch was submitted, but its super records could not be linked to it: ${linkErr.message}`);

  // 4. Audit log
  logAuditAction(tenantId, userId, "super_batch_submitted", "super_batch", batchId, null, {
    provider,
    total_amount: totalAmount,
    employee_count: records.length,
    status,
  });

  return { batchId, status };
}
