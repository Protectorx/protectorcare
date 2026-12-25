// Office staff check each qualification and record how (verify_employee_qualification); participants see it as
// checked only after that (C19, 20261225003300). A certificate uploaded from the phone also shows what the AI read.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { CredentialCheckControl } from "@/components/employees/CredentialCheckControl";
import { credentialCheckError, type StaffCheckMethod } from "@/lib/credentials";

type CheckRow = {
  id: string;
  ai_read: { expiry_date?: string | null; number?: string | null } | null;
  verified_at: string | null;
  verification_method: string | null;
  expiry_date: string | null;
  updated_at: string;
};

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export function useQualificationChecks(employeeId?: string) {
  return useQuery({
    queryKey: ["qualification_checks", employeeId],
    enabled: !!employeeId,
    queryFn: async (): Promise<Record<string, CheckRow>> => {
      const { data, error } = await dbUntyped.from("employee_qualifications")
        .select("id, ai_read, verified_at, verification_method, expiry_date, updated_at").eq("employee_id", employeeId).is("deleted_at", null);
      if (error) throw error;
      return Object.fromEntries(((data ?? []) as CheckRow[]).map((r) => [r.id, r]));
    },
  });
}

export function QualificationCheck({ row, employeeId }: { row?: CheckRow; employeeId: string }) {
  const qc = useQueryClient();
  const tick = useMutation({
    mutationFn: async (method: StaffCheckMethod) => {
      // _seen: the database refuses the check if the qualification changed after this screen read it
      const { error } = await dbRpc("verify_employee_qualification", { _qualification_id: row!.id, _method: method, _seen: row!.updated_at });
      if (error) throw new Error(credentialCheckError(error.message));
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["qualification_checks", employeeId] }); toast.success("Marked checked"); },
    onError: (e: Error) => { qc.invalidateQueries({ queryKey: ["qualification_checks", employeeId] }); toast.error(e.message); },
  });
  if (!row) return null;
  const exp = row.ai_read?.expiry_date ? new Date(`${row.ai_read.expiry_date}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : null;
  return (
    <div className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
      {row.ai_read && <div>AI read{exp ? `: expires ${exp}` : ": no expiry found"}{row.ai_read.number ? ` · no. ${row.ai_read.number}` : ""}</div>}
      <CredentialCheckControl checkedAt={row.verified_at} method={row.verification_method}
        expired={!!row.expiry_date && row.expiry_date < localToday()} pending={tick.isPending} onCheck={(m) => tick.mutate(m)} />
    </div>
  );
}
