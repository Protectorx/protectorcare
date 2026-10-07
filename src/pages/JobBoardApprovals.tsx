import { useQuery } from "@tanstack/react-query";
import { QueryError } from "@/components/QueryError";
import { Helmet } from "react-helmet-async";
import { ModuleHeader } from "@/components/ModuleHeader";
import { JobBoardApprovalsPanel } from "@/components/job-board/JobBoardApprovalsPanel";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";

/** Job board approvals for in-house support coordinators (coordinator_assignments). Coordinators at
 *  a support-coordination firm use the same panel in their /entity portal. */
export default function JobBoardApprovals() {
  const { user, tenant } = useAuth();
  const { data: participants = [], error, refetch } = useQuery({
    queryKey: ["my-coordinated-participants", user?.id, tenant?.id],
    enabled: !!user && !!tenant,
    queryFn: async (): Promise<Array<{ id: string; name: string }>> => {
      const { data: rows, error } = await dbUntyped.from("coordinator_assignments")
        .select("client_id").eq("user_id", user!.id).eq("tenant_id", tenant!.id).eq("is_active", true);
      if (error) throw error;
      const ids = (rows ?? []).map((r: { client_id: string }) => r.client_id);
      if (ids.length === 0) return [];
      const { data: clients, error: cErr } = await dbUntyped.from("clients").select("id, name").in("id", ids).order("name");
      if (cErr) throw cErr;
      return clients ?? [];
    },
  });

  return (
    <>
      <Helmet><title>Job board approvals | ProtectorCare</title></Helmet>
      <div className="space-y-5">
        <ModuleHeader
          title="Job board approvals"
          description="Listings for participants you coordinate. Approve with the participant’s consent and the listing is offered to every eligible subcontractor."
        />
        {error && <QueryError compact what="the participants you coordinate" error={error} onRetry={() => refetch()} />}
        <JobBoardApprovalsPanel participants={participants} />
      </div>
    </>
  );
}
