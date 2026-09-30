// Readiness, TFN declaration, onboarding submission and phone self-service — phone (PIN session) and
// web (signed-in worker) variants, plus the manager's view.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { rpc } from "@/hooks/use-worker-mobile";
import { dbUntyped } from "@/integrations/supabase/db";
import { readinessError, type Readiness, type TaxDeclarationView, type TaxForm, taxFormArgs } from "@/lib/worker-readiness";

async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await rpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}
const useToken = () => useWorkerSession().session?.token ?? null;

// ── phone ──────────────────────────────────────────────────────────────────────────────────────
export function useMobileReadiness() {
  const token = useToken();
  return useQuery({ queryKey: ["wm-readiness", token], enabled: !!token, queryFn: () => call<Readiness>("worker_mobile_get_readiness", { _session_token: token }) });
}
export function useMobileTaxDeclaration() {
  const token = useToken();
  return useQuery({ queryKey: ["wm-tax", token], enabled: !!token, queryFn: () => call<TaxDeclarationView | null>("worker_mobile_get_tax_declaration", { _session_token: token }) });
}
export function useMobileSubmitTax() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (f: TaxForm) => call<TaxDeclarationView>("worker_mobile_submit_tax_declaration", { _session_token: token, ...taxFormArgs(f) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["wm-tax"] }); qc.invalidateQueries({ queryKey: ["wm-readiness"] }); toast.success("Tax declaration saved — payroll uses it from your next pay"); },
    onError: (e) => toast.error(readinessError(e)),
  });
}
export function useMobileSubmitOnboarding() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => call<{ status: string; changed: boolean }>("worker_mobile_submit_onboarding", { _session_token: token }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ["wm-readiness"] }); toast.success(r.changed ? "Sent to your manager for approval" : "Already with your manager"); },
    onError: (e) => toast.error(readinessError(e)),
  });
}
export function useMobileUpdateContact() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { address: string | null; name: string | null; relationship: string | null; phone: string | null }) =>
      call<void>("worker_mobile_update_contact", { _session_token: token, _address: v.address, _ec_name: v.name, _ec_relationship: v.relationship, _ec_phone: v.phone }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["wm-profile"] }); qc.invalidateQueries({ queryKey: ["wm-readiness"] }); toast.success("Saved"); },
    onError: (e) => toast.error(readinessError(e)),
  });
}
export function useMobileUpdateDetails() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { phone: string | null; email: string | null; dob: string | null }) =>
      call<void>("worker_mobile_update_details", { _session_token: token, _phone: v.phone, _email: v.email, _date_of_birth: v.dob }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["wm-profile"] }); qc.invalidateQueries({ queryKey: ["wm-readiness"] }); toast.success("Saved"); },
    onError: (e) => toast.error(readinessError(e)),
  });
}
export function useMobileAddQualification() {
  const token = useToken();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { type: string; expiry: string; number: string }) =>
      call<string>("worker_mobile_add_qualification", { _session_token: token, _type: v.type, _expiry_date: v.expiry, _number: v.number || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["wm-profile"] }); qc.invalidateQueries({ queryKey: ["wm-readiness"] }); },
    onError: (e) => toast.error(readinessError(e)),
  });
}

// ── web worker portal ──────────────────────────────────────────────────────────────────────────
export function useMyReadiness(enabled = true) {
  return useQuery({ queryKey: ["my-readiness"], enabled, meta: { errorInline: true }, queryFn: () => call<Readiness>("get_my_readiness") });
}
export function useMyTaxDeclaration(enabled = true) {
  return useQuery({ queryKey: ["my-tax"], enabled, meta: { errorInline: true }, queryFn: () => call<TaxDeclarationView | null>("get_my_tax_declaration") });
}
export function useSetMyDateOfBirth() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (dob: string) => call<void>("set_my_date_of_birth", { _date_of_birth: dob }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["my-readiness"] }); qc.invalidateQueries({ queryKey: ["my_employee_record"] }); toast.success("Date of birth saved"); },
    onError: (e) => toast.error(readinessError(e)),
  });
}
export function useSubmitMyTax() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (f: TaxForm) => call<TaxDeclarationView>("submit_my_tax_declaration", taxFormArgs(f)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["my-tax"] }); qc.invalidateQueries({ queryKey: ["my-readiness"] }); toast.success("Tax declaration saved — payroll uses it from your next pay"); },
    onError: (e) => toast.error(readinessError(e)),
  });
}

// ── managers ───────────────────────────────────────────────────────────────────────────────────
export function useWorkersReadiness(ids: string[]) {
  return useQuery({
    queryKey: ["workers-readiness", [...ids].sort().join(",")],
    enabled: ids.length > 0,
    meta: { errorInline: true },
    queryFn: async () => {
      const rows = await call<Readiness[]>("get_workers_readiness", { _employee_ids: ids });
      return new Map((rows ?? []).map((r) => [r.employee_id, r]));
    },
  });
}
export function useReviewOnboarding() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { employeeId: string; decision: "approve" | "changes"; reason?: string }) =>
      call<Readiness>("review_worker_onboarding", { _employee_id: v.employeeId, _decision: v.decision, _reason: v.reason ?? null }),
    onSuccess: (_r, v) => {
      qc.invalidateQueries({ queryKey: ["onboarding_approvals"] });
      qc.invalidateQueries({ queryKey: ["workers-readiness"] });
      toast.success(v.decision === "approve" ? "Onboarding approved — worker activated" : "Changes requested — the worker sees your note");
    },
    onError: (e) => toast.error(readinessError(e)),
  });
}
export function useStaffTaxDeclaration(employeeId: string | null) {
  return useQuery({
    queryKey: ["staff-tax", employeeId],
    enabled: !!employeeId,
    meta: { errorInline: true },
    queryFn: async () => {
      // Staff read the table directly (RLS: staff of the tenant; the TFN ciphertext column isn't granted).
      const { data, error } = await dbUntyped.from("employee_tax_declarations")
        .select("tfn_status, tfn_mask, residency, claims_tax_free_threshold, has_study_loan, signed_name, declared_at, source")
        .eq("employee_id", employeeId!).is("superseded_at", null).maybeSingle();
      if (error) throw error;
      return (data ?? null) as TaxDeclarationView | null;
    },
  });
}
export function useStaffRecordTax(employeeId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (f: TaxForm) => call<TaxDeclarationView>("staff_record_tax_declaration", { _employee_id: employeeId, ...taxFormArgs(f) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["staff-tax", employeeId] }); qc.invalidateQueries({ queryKey: ["workers-readiness"] }); toast.success("Paper TFN declaration recorded"); },
    onError: (e) => toast.error(readinessError(e)),
  });
}
