import { useEffect } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Helmet } from "react-helmet-async";
import { Loader2, UserPlus, ShieldAlert, Check } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  INVITE_ROLE_LABEL, acceptStaffInvitation, forgetInvitation, getStaffInvitation, invitationStateMessage,
  isInvitationToken, rememberInvitation,
} from "@/lib/staff-invitations";

/** A staff invitation link (Q05). Signed out: says how to sign up or in; choosing either remembers the link, so
 *  the invitee comes back here once instead of the new-workspace wizard. Signed in: shows the organisation and role
 *  (only to the invited address), and accepts, or lets them set up their own workspace instead. */
export default function JoinTeam() {
  const { token = "" } = useParams<{ token: string }>();
  const { user, isLoading: authLoading, signOut } = useAuth();
  const navigate = useNavigate();
  const valid = isInvitationToken(token);

  // Signed in, the link is in the address: the remembered copy has done its job, so it cannot send this browser
  // back here again (ProtectedRoute).
  useEffect(() => { if (user) forgetInvitation(); }, [user]);
  const ownWorkspace = () => { forgetInvitation(); navigate("/dashboard", { replace: true }); };

  const { data: view, isLoading, error } = useQuery({
    queryKey: ["staff_invitation", token, user?.id],
    queryFn: () => getStaffInvitation(token),
    enabled: !!user && valid,
    retry: false,
  });

  const accept = useMutation({
    mutationFn: () => acceptStaffInvitation(token),
    onSuccess: (r) => {
      forgetInvitation();
      toast.success(`You joined ${r.organisation ?? "the organisation"}. Loading your workspace…`);
      // A hard reload through /login refetches the roles just granted, and Login routes them to their home.
      setTimeout(() => window.location.assign("/login"), 900);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const next = encodeURIComponent(`/join-team/${token}`);
  let body: React.ReactNode;
  if (authLoading || (user && valid && isLoading)) {
    body = <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>;
  } else if (!valid) {
    body = <Problem text="This invitation link is not valid. Check you copied the whole link." />;
  } else if (!user) {
    body = (
      <div className="space-y-4" data-testid="join-signed-out">
        <p className="text-sm">You have been invited to join an organisation on ProtectorCare.</p>
        <p className="text-xs text-muted-foreground">
          Sign up, or sign in if you already have a login, with the email address the invitation was sent to. If you
          sign up, confirm your email address from the email we send you, then sign in: you will come back to this
          invitation instead of setting up a new workspace.
        </p>
        <div className="flex gap-2">
          <Button asChild className="flex-1"><Link to="/signup?invited=1" onClick={() => rememberInvitation(token)}>Sign up</Link></Button>
          <Button asChild variant="outline" className="flex-1"><Link to={`/login?next=${next}`} onClick={() => rememberInvitation(token)}>Sign in</Link></Button>
        </div>
      </div>
    );
  } else if (error || !view) {
    body = (
      <div className="space-y-3">
        <Problem text={(error as Error | null)?.message || "The invitation could not be loaded. Try again."} />
        <div className="flex justify-center gap-2">
          <Button variant="outline" size="sm" onClick={() => { void signOut(); }}>Sign out</Button>
          <Button variant="ghost" size="sm" onClick={ownWorkspace}>Go to my workspace</Button>
        </div>
      </div>
    );
  } else if (view.state !== "ready") {
    body = (
      <div className="space-y-3">
        <Problem text={invitationStateMessage(view, user.email)} />
        <div className="flex justify-center gap-2">
          {view.state === "wrong_email" && (
            <Button variant="outline" size="sm" onClick={() => { void signOut(); }}>Sign out</Button>
          )}
          <Button variant="ghost" size="sm" onClick={ownWorkspace}>Go to my workspace</Button>
        </div>
      </div>
    );
  } else {
    body = (
      <div className="space-y-4" data-testid="join-ready">
        <p className="text-sm">
          <span className="font-medium">{view.organisation || "An organisation"}</span> has invited you to join as{" "}
          <span className="font-medium">{INVITE_ROLE_LABEL[view.role ?? ""] ?? view.role}</span>.
        </p>
        <p className="text-xs text-muted-foreground">
          Accepting adds this login ({view.email}) to that organisation, and it can see and change what the role allows.
          Accept only if you know this organisation. Nothing changes unless you accept.
        </p>
        <Button className="w-full" disabled={accept.isPending} onClick={() => accept.mutate()}>
          {accept.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Check className="h-4 w-4 mr-1" />} Accept and join
        </Button>
        <Button variant="ghost" className="w-full" onClick={ownWorkspace}>Not for me: set up my own workspace instead</Button>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Helmet><title>Invitation to join | ProtectorCare</title></Helmet>
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg"><UserPlus className="h-5 w-5 text-primary" /> Invitation to join</CardTitle>
        </CardHeader>
        <CardContent>{body}</CardContent>
      </Card>
    </div>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <div className="text-center py-4 space-y-3" role="alert">
      <ShieldAlert className="h-10 w-10 text-muted-foreground mx-auto" />
      <p className="text-sm text-muted-foreground">{text}</p>
    </div>
  );
}
