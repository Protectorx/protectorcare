// Worker design → Profile (employee file) and Messages data.
import { useQuery } from "@tanstack/react-query";
import { useWorkerSession } from "@/contexts/WorkerSessionContext";
import { rpc } from "@/hooks/use-worker-mobile";

function useToken() { return useWorkerSession().session?.token ?? null; }
async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await rpc<T>(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export interface ProfileQual {
  id: string; type: string; number: string | null; issue_date: string | null; expiry_date: string | null;
  has_file: boolean; days: number | null; verified: boolean;
  ai_read: { expiry_date?: string | null; issue_date?: string | null; number?: string | null; document?: string | null } | null;
}
export interface ProfileDoc {
  id: string; name: string; type: string; expiry_date: string | null; issued_date: string | null; status: string | null; verified: boolean;
  has_file: boolean; source: string | null; uploaded_at: string | null;
  /** upload_scans.scan_status for the file: pending / clean / infected / error, or null when untracked. */
  scan: string | null;
}
export interface WorkerProfile {
  full_name: string | null; job_position: string | null; address: string | null; date_of_birth: string | null;
  phone: string | null; email: string | null; employment_type: string | null; schads: string | null; programs: string[];
  bank_bsb: string | null; bank_mask: string | null; bank_name: string | null;
  super_fund: string | null; super_usi_mask: string | null; super_member_mask: string | null;
  employer_super: number; voluntary_super_pct: number;
  emergency: { name?: string; phone?: string; relationship?: string };
  qualifications: ProfileQual[]; documents: ProfileDoc[]; today: string;
}
export function useWorkerProfile() {
  const token = useToken();
  return useQuery({ queryKey: ["wm-profile", token], enabled: !!token, queryFn: () => call<WorkerProfile>("worker_mobile_get_profile", { _session_token: token }) });
}

export interface PaymentSummary { fy_start: number; gross: number; tax: number; super: number; runs: number; current_year: boolean }
export function usePaymentSummaries(enabled: boolean) {
  const token = useToken();
  return useQuery({ queryKey: ["wm-pay-summaries", token], enabled: !!token && enabled, queryFn: () => call<PaymentSummary[]>("worker_mobile_get_payment_summaries", { _session_token: token }) });
}

export interface ThreadDetail { id: string; name: string; role: string | null; last_message: string | null; last_at: string; unread: number }
export function useThreadsDetail() {
  const token = useToken();
  return useQuery({
    queryKey: ["wm-threads", "detail", token], enabled: !!token, retry: false, refetchInterval: 30_000,
    // Messages renders this query's errors itself (the "needs a staff login" note for no_account, a
    // retry card otherwise); the app-wide toast would repeat it with the raw code (E2E bug #6).
    meta: { errorInline: true },
    queryFn: async () => (await call<ThreadDetail[]>("worker_mobile_get_threads_detail", { _session_token: token })) ?? [],
  });
}
