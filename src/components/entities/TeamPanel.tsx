import { useState } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Loader2, Users2, UserPlus } from "lucide-react";
import { toast } from "sonner";

type Worker = { worker_kind: string; ref_id: string; entity_id: string; entity_type: string; name: string | null; email: string | null; role: string; active: boolean; onboarding: string | null };

const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", support_worker: "Support worker", pm_worker: "Plan-management worker", sc_worker: "Support-coordination worker", member: "Member" };

/** Delegated team management for an approved subcontractor owner. Invites workers (provider →
 *  support workers; PM/SC → scoped portal workers) with no PRTCAS approval, and can deactivate them. */
export default function TeamPanel({ entityId, entityType }: { entityId: string; entityType: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ email: "", full_name: "" });
  const isProvider = entityType === "provider";

  const { data: team = [], isLoading, error: teamError, refetch: refetchTeam } = useQuery({
    queryKey: ["my_team", entityId],
    queryFn: async () => {
      const { data, error } = await dbRpc<Worker[]>("get_my_team");
      if (error) throw new Error(error.message);
      return (data ?? []).filter((w) => w.entity_id === entityId);
    },
  });

  const invite = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.functions.invoke("invite-entity-worker", { body: { entity_id: entityId, email: form.email.trim(), full_name: form.full_name.trim() || undefined } });
      if (error || (data as { error?: string })?.error) throw new Error((data as { error?: string })?.error || error?.message || "Invite failed");
      return data as { pending?: boolean; email_queued?: boolean };
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["my_team", entityId] });
      qc.invalidateQueries({ queryKey: ["entity_invitations", entityId] });
      setOpen(false); setForm({ email: "", full_name: "" });
      if (data?.pending && data.email_queued === false) {
        toast.warning("Invitation recorded, but the email could not be sent. They can accept it from the banner when they next sign in.");
      } else {
        toast.success(data?.pending
          ? "Invitation sent — they'll accept it from their own account before joining."
          : "Worker added — they'll get a set-password email.");
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  type Inv = { id: string; email: string; full_name: string | null; worker_role: string | null; status: string; invited_at: string; expires_at: string };
  const { data: invites = [], error: invitesError } = useQuery({
    queryKey: ["entity_invitations", entityId],
    queryFn: async () => { const { data, error } = await dbRpc<Inv[]>("get_entity_worker_invitations", { _entity_id: entityId }); if (error) throw new Error(error.message); return data ?? []; },
  });
  const pending = invites.filter((i) => i.status === "pending");
  const revoke = useMutation({
    mutationFn: async (id: string) => { const { error } = await dbRpc("revoke_entity_worker_invitation", { _invitation_id: id }); if (error) throw new Error(error.message); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["entity_invitations", entityId] }); toast.success("Invitation revoked"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const setActive = useMutation({
    mutationFn: async ({ w, active }: { w: Worker; active: boolean }) => {
      const { error } = await dbRpc("set_my_worker_active", { _worker_kind: w.worker_kind, _ref_id: w.ref_id, _active: active });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["my_team", entityId] }); toast.success("Updated"); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Card>
      <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base flex items-center gap-2"><Users2 className="h-4 w-4" /> Your team <Badge variant="secondary">{team.length}</Badge></CardTitle>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button size="sm" className="h-7 text-xs"><UserPlus className="h-3.5 w-3.5 mr-1" /> Invite {isProvider ? "support worker" : "worker"}</Button></DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>Invite a {isProvider ? "support worker" : "worker"}</DialogTitle></DialogHeader>
            <p className="text-xs text-muted-foreground">{isProvider ? "They'll join your team and set up a worker account — no Protector & Care approval needed. You're responsible for their compliance." : "They'll get scoped portal access to your engaged participants. No Protector & Care approval needed."}</p>
            <div className="space-y-3">
              <div className="space-y-1"><Label className="text-xs">Email *</Label><Input type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} /></div>
              <div className="space-y-1"><Label className="text-xs">Full name</Label><Input value={form.full_name} onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))} /></div>
            </div>
            <DialogFooter><Button onClick={() => invite.mutate()} disabled={invite.isPending || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)}>{invite.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Send invite</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </CardHeader>
      <CardContent className="p-0 divide-y">
        {isLoading ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        : teamError ? <div className="p-3"><QueryError compact what="your team" error={teamError} onRetry={() => refetchTeam()} /></div>
        : team.length === 0 ? <p className="px-4 py-6 text-center text-sm text-muted-foreground">No team members yet. Invite your first worker.</p>
        : team.map((w) => (
          <div key={w.ref_id} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-medium truncate">{w.name || w.email} {!w.active && <Badge variant="outline" className="text-[10px]">inactive</Badge>}{w.onboarding && w.onboarding !== "approved" && <Badge variant="secondary" className="text-[10px] ml-1">{w.onboarding}</Badge>}</p>
              <p className="text-[11px] text-muted-foreground truncate">{w.email} · {ROLE_LABEL[w.role] || w.role}</p>
            </div>
            {w.role !== "owner" && (
              <Button size="sm" variant="ghost" className="h-7 text-xs shrink-0" onClick={() => setActive.mutate({ w, active: !w.active })}>{w.active ? "Deactivate" : "Reactivate"}</Button>
            )}
          </div>
        ))}
        {invitesError && <div className="p-3"><QueryError compact what="pending invitations" error={invitesError} /></div>}
        {pending.length > 0 && (
          <div className="px-4 py-2.5 bg-muted/30">
            <p className="text-[11px] font-medium text-muted-foreground mb-1.5">Awaiting acceptance ({pending.length})</p>
            {pending.map((i) => (
              <div key={i.id} className="flex items-center justify-between gap-2 py-1">
                <span className="text-xs truncate text-muted-foreground">{i.email}{i.full_name ? ` · ${i.full_name}` : ""}</span>
                <Button size="sm" variant="ghost" className="h-6 text-[11px] shrink-0" disabled={revoke.isPending} onClick={() => revoke.mutate(i.id)}>Revoke</Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
