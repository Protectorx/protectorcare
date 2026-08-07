import { useParams, Navigate, useNavigate } from "react-router-dom";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc } from "@/integrations/supabase/db";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Loader2, UserPlus, Check, X, ShieldAlert } from "lucide-react";
import { toast } from "sonner";

type Invite = {
  id: string; entity_id: string; entity_name: string | null; entity_type: string;
  worker_role: string | null; invited_at: string; expires_at: string;
};

const KIND_LABEL: Record<string, string> = {
  provider: "support worker", plan_management: "plan-management worker", support_coordination: "support-coordination worker",
};

/** Standalone accept page for a worker invitation (email-link target). Works for tenant-less invitees
 *  who never see the in-app AppLayout banner. Requires the invitee to sign in with the invited email —
 *  accept_entity_worker_invitation only returns the invite to its addressed user. */
export default function AcceptInvite() {
  const { id } = useParams<{ id: string }>();
  const { user, isLoading: authLoading } = useAuth();
  const navigate = useNavigate();

  const { data: invites, isLoading } = useQuery({
    queryKey: ["my_worker_invitations", user?.id],
    queryFn: async (): Promise<Invite[]> => {
      const { data, error } = await dbRpc<Invite[]>("get_my_worker_invitations");
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!user,
  });

  const respond = useMutation({
    mutationFn: async (accept: boolean) => {
      const { error } = await dbRpc(accept ? "accept_entity_worker_invitation" : "decline_entity_worker_invitation", { _invitation_id: id });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, accept) => {
      if (accept) {
        toast.success("Invitation accepted — loading your workspace…");
        // Audit fix: "/" is the public marketing homepage — "loading your workspace" then dumped
        // the new team member outside the app. A hard reload through /login refetches the roles
        // the acceptance just granted, and Login's authed-redirect routes them to the right
        // portal (worker → /worker, partner → /entity, …).
        setTimeout(() => window.location.assign("/login"), 900);
      } else {
        toast.success("Invitation declined.");
        navigate("/", { replace: true });
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (authLoading) {
    return <div className="min-h-screen flex items-center justify-center bg-background"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }
  // Must be signed in as the invited account — bounce through login and come back here.
  if (!user) return <Navigate to={`/login?next=/accept-invite/${id}`} replace />;

  const invite = (invites ?? []).find((i) => i.id === id);

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Helmet><title>Team invitation | ProtectorCare</title></Helmet>
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <UserPlus className="h-5 w-5 text-primary" /> Team invitation
          </CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : !invite ? (
            <div className="text-center py-6 space-y-3">
              <ShieldAlert className="h-10 w-10 text-muted-foreground mx-auto" />
              <p className="text-sm text-muted-foreground">
                This invitation isn't available for your account. It may have already been accepted or declined, it
                may have expired, or it was sent to a different email. Make sure you're signed in with the email
                the invitation was sent to.
              </p>
              <Button variant="outline" size="sm" onClick={() => navigate("/login", { replace: true })}>Go to my workspace</Button>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm">
                <span className="font-medium">{invite.entity_name || "A business"}</span> has invited you to join their
                team as a <span className="font-medium">{invite.worker_role || KIND_LABEL[invite.entity_type] || "worker"}</span>.
              </p>
              <p className="text-xs text-muted-foreground">
                Accepting gives you access to their workspace and engaged participants. Nothing changes on your
                account unless you accept.
              </p>
              <div className="flex gap-2 pt-1">
                <Button className="flex-1" disabled={respond.isPending} onClick={() => respond.mutate(true)}>
                  {respond.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Check className="h-4 w-4 mr-1" />} Accept
                </Button>
                <Button variant="outline" className="flex-1" disabled={respond.isPending} onClick={() => respond.mutate(false)}>
                  <X className="h-4 w-4 mr-1" /> Decline
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
