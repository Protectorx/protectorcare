import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Loader2, UserPlus, Check, X } from "lucide-react";
import { toast } from "sonner";

type Invite = {
  id: string; entity_id: string; entity_name: string | null; entity_type: string;
  worker_role: string | null; invited_at: string; expires_at: string;
};

const KIND_LABEL: Record<string, string> = {
  provider: "support worker", plan_management: "plan-management worker", support_coordination: "support-coordination worker",
};

/** Shown to any logged-in user who has a pending worker invitation from a subcontractor business.
 *  Accepting provisions their access (via accept_entity_worker_invitation) — nothing changes on their
 *  account until they consent here. Renders nothing when there are no pending invites. */
export function WorkerInvitationsBanner() {
  const { user } = useAuth();
  const qc = useQueryClient();

  const { data: invites = [] } = useQuery({
    queryKey: ["my_worker_invitations", user?.id],
    queryFn: async (): Promise<Invite[]> => {
      const { data, error } = await dbRpc<Invite[]>("get_my_worker_invitations");
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!user,
  });

  const respond = useMutation({
    mutationFn: async ({ id, accept }: { id: string; accept: boolean }) => {
      const { error } = await dbRpc(accept ? "accept_entity_worker_invitation" : "decline_entity_worker_invitation", { _invitation_id: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["my_worker_invitations"] });
      if (v.accept) {
        toast.success("Invitation accepted — loading your new access…");
        // Roles/tenant just changed; hard-reload so AuthContext resolves the new workspace.
        setTimeout(() => window.location.assign("/"), 900);
      } else {
        toast.success("Invitation declined.");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!invites.length) return null;

  return (
    <div className="border-b bg-primary/5">
      {invites.map((inv) => (
        <div key={inv.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
          <UserPlus className="h-4 w-4 text-primary shrink-0" />
          <span className="min-w-0">
            <span className="font-medium">{inv.entity_name || "A business"}</span> invited you to join as a{" "}
            {inv.worker_role || KIND_LABEL[inv.entity_type] || "worker"}.
          </span>
          <span className="flex items-center gap-2 ml-auto">
            <Button size="sm" className="h-7 text-xs" disabled={respond.isPending} onClick={() => respond.mutate({ id: inv.id, accept: true })}>
              {respond.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5 mr-1" />} Accept
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={respond.isPending} onClick={() => respond.mutate({ id: inv.id, accept: false })}>
              <X className="h-3.5 w-3.5 mr-1" /> Decline
            </Button>
          </span>
        </div>
      ))}
    </div>
  );
}
