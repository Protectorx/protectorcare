import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { QueryError } from "@/components/QueryError";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2, UserCheck, Check, X } from "lucide-react";
import { toast } from "sonner";

type Req = { id: string; client_id: string; participant_name: string | null; family_name: string | null; relationship: string | null; requested_at: string };

/** Family portal access requests for participants this subcontractor is ACTIVELY engaged to. Approving
 *  enables the family member's read-only portal. This is the ONLY approval a subcontractor can make;
 *  the list is scoped to active engagement, so a disengaged participant's requests disappear. */
export default function FamilyRequestsPanel() {
  const qc = useQueryClient();

  const { data: reqs = [], isLoading, error, refetch } = useQuery({
    queryKey: ["entity_family_requests"],
    queryFn: async (): Promise<Req[]> => { const { data, error } = await dbRpc<Req[]>("get_entity_family_requests"); if (error) throw error; return data ?? []; },
  });

  const decide = useMutation({
    mutationFn: async ({ id, approve }: { id: string; approve: boolean }) => {
      const { error } = await dbRpc("approve_family_request", { _request_id: id, _approve: approve });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => { qc.invalidateQueries({ queryKey: ["entity_family_requests"] }); toast.success(v.approve ? "Family access approved." : "Request declined."); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2"><UserCheck className="h-4 w-4" /> Family access requests</CardTitle>
        <CardDescription>Family members who've requested access to a participant you support. Approve to enable their read-only portal.</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : error ? (
          <QueryError compact what="family access requests" error={error} onRetry={() => refetch()} />
        ) : reqs.length === 0 ? (
          <p className="text-sm text-muted-foreground py-1">No pending family access requests.</p>
        ) : (
          <div className="space-y-2">
            {reqs.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 text-sm border-b border-border/50 pb-2 last:border-0">
                <div className="min-w-0">
                  <p className="font-medium truncate">{r.family_name || "Family member"} <span className="text-muted-foreground font-normal">· {r.relationship || "family"}</span></p>
                  <p className="text-[11px] text-muted-foreground">for {r.participant_name || "participant"}</p>
                </div>
                <div className="flex gap-1 shrink-0">
                  <Button size="sm" variant="outline" className="h-7 text-xs text-success" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: true })}>
                    <Check className="h-3.5 w-3.5 mr-0.5" /> Approve
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 text-xs text-destructive" disabled={decide.isPending} onClick={() => decide.mutate({ id: r.id, approve: false })}>
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
