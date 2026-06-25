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
  fundName: string;
  fundAbn: string;
  memberNumber: string;
}

export interface SuperBatchResult {
  batchId: string;
  providerReference: string | null;
  status: "submitted" | "failed";
  errors: string[];
}

export interface SuperStatusResult {
  providerReference: string;
  status: "processing" | "completed" | "failed";
  employeeStatuses: { employeeId: string; status: string; error?: string }[];
}

// ─── Adapter interface ────────────────────────────────
export interface SuperProviderAdapter {
  readonly name: string;
  submitBatch(batch: SuperBatchInput): Promise<SuperBatchResult>;
  getStatus(providerReference: string): Promise<SuperStatusResult>;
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
      return {
        batchId: data.batchId,
        providerReference: data.providerReference || null,
        status: "submitted",
        errors: [],
      };
    } catch (err: any) {
      return {
        batchId: "",
        providerReference: null,
        status: "failed",
        errors: [err.message || "Beam API call failed"],
      };
    }
  }

  async getStatus(providerReference: string): Promise<SuperStatusResult> {
    const { data, error } = await supabase.functions.invoke("check-super-status", {
      body: { provider: "beam", providerReference },
    });
    return data as SuperStatusResult;
  }
}

// ─── Fallback adapter (manual/CSV export) ─────────────
export class FallbackAdapter implements SuperProviderAdapter {
  readonly name = "manual";

  async submitBatch(batch: SuperBatchInput): Promise<SuperBatchResult> {
    // Manual mode: just mark as submitted for CSV export
    return {
      batchId: crypto.randomUUID(),
      providerReference: `MANUAL-${Date.now()}`,
      status: "submitted",
      errors: [],
    };
  }

  async getStatus(): Promise<SuperStatusResult> {
    return {
      providerReference: "",
      status: "processing",
      employeeStatuses: [],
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
  // 1. Fetch super_records for this payroll run
  const { data: superRecords, error: srErr } = await supabase
    .from("super_records")
    .select("*, employees(full_name)")
    .eq("payroll_entry_id", payrollRunId);
  if (!superRecords || superRecords.length === 0) {
    throw new Error("No super records found for this payroll run");
  }

  const totalAmount = superRecords.reduce((s: number, r: any) => s + Number(r.super_amount || 0), 0);

  // 2. Create batch record
  const { data: batch, error: batchErr } = await supabase
    .from("super_batches")
    .insert({
      tenant_id: tenantId,
      payroll_run_id: payrollRunId,
      provider,
      total_amount: totalAmount,
      employee_count: superRecords.length,
      status: "draft",
      created_by: userId,
    } as any)
    .select()
    .single();
  const batchId = (batch as any).id;

  // 3. Link super records to batch
  const recordIds = superRecords.map((r: any) => r.id);
  await supabase
    .from("super_records")
    .update({ batch_id: batchId } as any)
    .in("id", recordIds);

  // 4. Submit via adapter
  const adapter = getSuperProvider(provider);
  const records: SuperRecordInput[] = superRecords.map((r: any) => ({
    id: r.id,
    employeeId: r.employee_id,
    employeeName: r.employees?.full_name || "Unknown",
    superAmount: Number(r.super_amount),
    fundName: r.fund_name || "",
    fundAbn: r.fund_abn || "",
    memberNumber: r.member_number || "",
  }));

  const result = await adapter.submitBatch({
    tenantId,
    userId,
    payrollRunId,
    records,
  });

  // 5. Update batch status
  const updateData: any = {
    status: result.status === "submitted" ? "submitted" : "failed",
    submitted_at: result.status === "submitted" ? new Date().toISOString() : null,
    provider_reference_id: result.providerReference,
    error_message: result.errors.length > 0 ? result.errors.join("; ") : null,
    updated_at: new Date().toISOString(),
  };
  await updateMutation("super_batches", batchId, updateData);

  // 6. Audit log
  logAuditAction(tenantId, userId, "super_batch_submitted", "super_batch", batchId, null, {
    provider,
    total_amount: totalAmount,
    employee_count: superRecords.length,
    status: result.status,
  });

  return { batchId, status: result.status };
}
