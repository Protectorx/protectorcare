import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type WorkerMobileStatus = "not_set" | "invited" | "active";

export interface WorkerMobileStatusResult {
  status: WorkerMobileStatus;
  latestInvite: {
    id: string;
    expires_at: string;
    email_sent_to: string;
    created_at: string;
  } | null;
  activeSessions: number;
}

export function useWorkerMobileStatus(employeeId: string | undefined) {
  return useQuery<WorkerMobileStatusResult>({
    queryKey: ["worker-mobile-status", employeeId],
    enabled: !!employeeId,
    queryFn: async () => {
      const [{ data: invites, error: invitesError }, { data: sessions, error: sessionsError }] = await Promise.all([
        supabase
          .from("worker_mobile_invites")
          .select("id, expires_at, email_sent_to, created_at, used_at")
          .eq("employee_id", employeeId!)
          .order("created_at", { ascending: false })
          .limit(1),
        supabase
          .from("worker_mobile_sessions")
          .select("id")
          .eq("employee_id", employeeId!)
          .is("revoked_at", null)
          .gt("expires_at", new Date().toISOString()),
      ]);

      if (invitesError) throw invitesError;
      if (sessionsError) throw sessionsError;

      const activeSessions = sessions?.length ?? 0;
      const latest = invites?.[0];
      const latestUnused =
        latest && !latest.used_at && new Date(latest.expires_at) > new Date()
          ? {
              id: latest.id,
              expires_at: latest.expires_at,
              email_sent_to: latest.email_sent_to,
              created_at: latest.created_at,
            }
          : null;

      let status: WorkerMobileStatus = "not_set";
      if (activeSessions > 0) status = "active";
      else if (latestUnused) status = "invited";

      return { status, latestInvite: latestUnused, activeSessions };
    },
  });
}
