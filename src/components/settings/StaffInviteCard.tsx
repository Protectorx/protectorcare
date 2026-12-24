import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Mail, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  INVITABLE_ROLES, INVITE_ROLE_LABEL, createStaffInvitation, invitationLink, listStaffInvitations, revokeStaffInvitation,
  type CreatedInvitation, type InvitableRole,
} from "@/lib/staff-invitations";

/** Settings → Team: invite someone to the organisation with a role (Q05). The server makes the invitation and
 *  returns its link once; no email is sent (there is no email service for it), so the admin copies the link and
 *  sends it themselves. Pending invitations are listed and can be withdrawn. */
export function StaffInviteCard() {
  const { tenant, hasRole } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<InvitableRole>("employee");
  const [inviting, setInviting] = useState(false);
  const [createdInvite, setCreatedInvite] = useState<CreatedInvitation | null>(null);

  const { data: invitations = [] } = useQuery({
    queryKey: ["staff_invitations", tenant?.id],
    queryFn: listStaffInvitations,
    enabled: !!tenant && isAdmin,
  });

  const handleInvite = async () => {
    if (!inviteEmail || !tenant) return;
    setInviting(true);
    try {
      const inv = await createStaffInvitation(inviteEmail.trim(), inviteRole);
      setCreatedInvite(inv);
      setInviteEmail("");
      queryClient.invalidateQueries({ queryKey: ["staff_invitations"] });
      toast.success(`Invitation ready for ${inv.email}`, { description: "Copy the link below and send it to them: no email is sent for you." });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setInviting(false);
    }
  };

  const copyInviteLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy the link: select it and copy it yourself.");
    }
  };

  const withdrawInvite = async (id: string) => {
    try {
      await revokeStaffInvitation(id);
      if (createdInvite?.id === id) setCreatedInvite(null);
      queryClient.invalidateQueries({ queryKey: ["staff_invitations"] });
      toast.success("Invitation withdrawn: its link no longer works");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2"><UserPlus className="h-4 w-4" /> Invite Team Member</CardTitle>
        <CardDescription>
          Invite someone by the email address they will sign in with. You get a link to send them: it works once,
          for 14 days, for a login with that address, and they join your organisation with the role you choose.
          No email is sent for you.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-col sm:flex-row gap-2">
          <Input placeholder="colleague@company.com" type="email" aria-label="Email to invite" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} className="flex-1" />
          <Select value={inviteRole} onValueChange={(v) => setInviteRole(v as InvitableRole)}>
            <SelectTrigger className="w-full sm:w-48" aria-label="Role"><SelectValue /></SelectTrigger>
            <SelectContent>
              {INVITABLE_ROLES.map((r) => <SelectItem key={r} value={r}>{INVITE_ROLE_LABEL[r]}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button onClick={handleInvite} disabled={inviting || !inviteEmail}>
            {inviting ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Mail className="h-4 w-4 mr-2" />}Invite
          </Button>
        </div>
        {createdInvite && (
          <div className="rounded-md border p-3 space-y-2 text-sm" data-testid="invite-link">
            <p>
              Send this link to <span className="font-medium">{createdInvite.email}</span> (
              {INVITE_ROLE_LABEL[createdInvite.role] ?? createdInvite.role}). It is shown only now.
            </p>
            <div className="flex gap-2">
              <Input readOnly value={invitationLink(createdInvite.token)} aria-label="Invitation link" className="font-mono text-xs" />
              <Button variant="outline" onClick={() => copyInviteLink(invitationLink(createdInvite.token))}>Copy</Button>
            </div>
          </div>
        )}
        {invitations.length > 0 && (
          <div className="divide-y rounded-md border" data-testid="invitations">
            {invitations.map((i) => (
              <div key={i.id} className="flex items-center justify-between gap-2 p-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate">{i.email}</p>
                  <p className="text-xs text-muted-foreground">
                    {INVITE_ROLE_LABEL[i.role] ?? i.role} · {i.status === "pending" ? `waiting, until ${new Date(i.expires_at).toLocaleDateString("en-AU")}` : i.status}
                  </p>
                </div>
                {i.status === "pending" && (
                  <Button variant="ghost" size="sm" onClick={() => withdrawInvite(i.id)}>Withdraw</Button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
