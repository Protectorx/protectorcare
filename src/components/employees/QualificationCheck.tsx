// A certificate a worker uploaded from the phone is read for its dates; a manager ticks the
// details off here for audit (verify_employee_qualification).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";

type CheckRow = { id: string; ai_read: { expiry_date?: string | null; number?: string | null } | null; verified_at: string | null };

export function useQualificationChecks(employeeId?: string) {
  return useQuery({
    queryKey: ["qualification_checks", employeeId],
    enabled: !!employeeId,
    queryFn: async (): Promise<Record<string, CheckRow>> => {
      const { data, error } = await dbUntyped.from("employee_qualifications").select("id, ai_read, verified_at").eq("employee_id", employeeId).is("deleted_at", null);
      if (error) throw error;
      return Object.fromEntries(((data ?? []) as CheckRow[]).map((r) => [r.id, r]));
    },
  });
}

export function QualificationCheck({ row, employeeId }: { row?: CheckRow; employeeId: string }) {
  const qc = useQueryClient();
  const tick = useMutation({
    mutationFn: async () => { const { error } = await dbRpc("verify_employee_qualification", { _qualification_id: row!.id }); if (error) throw new Error(error.message); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["qualification_checks", employeeId] }); toast.success("Details ticked off"); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!row?.ai_read) return null;
  const exp = row.ai_read.expiry_date ? new Date(`${row.ai_read.expiry_date}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : null;
  return (
    <div className="mt-1 text-[11px] text-muted-foreground">
      AI read{exp ? `: expires ${exp}` : ": no expiry found"}{row.ai_read.number ? ` · no. ${row.ai_read.number}` : ""} ·{" "}
      {row.verified_at ? <span className="font-medium text-foreground">ticked off</span>
        : <Button variant="link" size="sm" className="h-auto p-0 text-[11px]" disabled={tick.isPending} onClick={() => tick.mutate()}><Check className="mr-0.5 h-3 w-3" />Tick off</Button>}
    </div>
  );
}
