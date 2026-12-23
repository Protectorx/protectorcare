// A certificate a worker uploaded from the phone may be read for its dates; a manager ticks the
// certificate off here for audit (verify_employee_qualification). A new upload clears the check,
// so Tick off shows for any unchecked certificate that has a file, AI read or not. The tick names
// the file the row's View button opens (`documentUrl`: the list row's document_url, the same data
// View reads), never a file from another query: if the qualification names another one by then (a
// new upload since the page loaded), the database refuses it with certificate_changed and nothing
// is ticked. After a tick, or a refusal, both the list and the checks are fetched again.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";

type CheckRow = {
  id: string;
  ai_read: { expiry_date?: string | null; number?: string | null } | null;
  verified_at: string | null;
};

/** The columns the checks are read with. The file a tick names is not among them: it is the list row's. */
export const CHECK_COLUMNS = "id, ai_read, verified_at";
/** verify_employee_qualification's refusal when the qualification names another file than the tick's. */
export const CERTIFICATE_CHANGED = "certificate_changed";
export const CERTIFICATE_CHANGED_WORDS = "The certificate changed — reload to see the new file.";

export function useQualificationChecks(employeeId?: string) {
  return useQuery({
    queryKey: ["qualification_checks", employeeId],
    enabled: !!employeeId,
    queryFn: async (): Promise<Record<string, CheckRow>> => {
      const { data, error } = await dbUntyped.from("employee_qualifications").select(CHECK_COLUMNS).eq("employee_id", employeeId).is("deleted_at", null);
      if (error) throw error;
      return Object.fromEntries(((data ?? []) as CheckRow[]).map((r) => [r.id, r]));
    },
  });
}

export function QualificationCheck({ row, documentUrl, employeeId }: {
  row?: CheckRow;
  /** The file the row's View button opens (list_employee_qualifications' document_url): the file a tick is for. */
  documentUrl: string | null;
  employeeId: string;
}) {
  const qc = useQueryClient();
  const refetch = () => {
    qc.invalidateQueries({ queryKey: ["qualification_checks", employeeId] });
    qc.invalidateQueries({ queryKey: ["employee_qualifications", employeeId] });
  };
  const tick = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("verify_employee_qualification", { _qualification_id: row!.id, _document_url: documentUrl ?? null });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { refetch(); toast.success("Details ticked off"); },
    onError: (e: Error) => {
      if (e.message !== CERTIFICATE_CHANGED) { toast.error(e.message); return; }
      // a new file since this page loaded: nothing was ticked; fetch the qualification (and its file) again
      toast.error(CERTIFICATE_CHANGED_WORDS);
      refetch();
    },
  });
  if (!row || (!row.ai_read && !documentUrl)) return null;
  const read = row.ai_read;
  const exp = read?.expiry_date ? new Date(`${read.expiry_date}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : null;
  const what = read ? `AI read${exp ? `: expires ${exp}` : ": no expiry found"}${read.number ? ` · no. ${read.number}` : ""}` : "Certificate on file";
  return (
    <div className="mt-1 text-[11px] text-muted-foreground">
      {what} ·{" "}
      {row.verified_at ? <span className="font-medium text-foreground">ticked off</span>
        : <Button variant="link" size="sm" className="h-auto p-0 text-[11px]" disabled={tick.isPending} onClick={() => tick.mutate()}><Check className="mr-0.5 h-3 w-3" />Tick off</Button>}
    </div>
  );
}
