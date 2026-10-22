import { useState } from "react";
import { Helmet } from "react-helmet-async";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Building2, ShieldCheck, Info, LogOut } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";
import { pickReportingGroup, type GroupRow, type MembershipRow } from "@/lib/groupReporting";

type Member = {
  tenant_id: string; tenant_name: string; is_self: boolean;
  clients: number; staff: number; shifts: number; hours: number; invoiced: number;
};
type Rollup = { group_id: string; viewer_is_owner: boolean; members: Member[]; shared_metrics: string[] };

const money = (n: number) =>
  (n ?? 0).toLocaleString("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });

/**
 * Franchise & Group — aggregate reporting across organisations.
 *
 * Group membership NEVER grants access to another organisation's records. The rollup is computed
 * server-side and returns only counts and sums; there is no code path that returns a participant, a
 * worker or a shift belonging to another tenant. Membership is also consented: an invited
 * organisation contributes nothing until its own admin accepts, and withdrawal is immediate.
 */
export default function GroupReporting() {
  const { tenant, hasRole } = useAuth();
  const qc = useQueryClient();
  const canManage = hasRole("company_admin") || hasRole("platform_admin");
  const [newName, setNewName] = useState("");
  const [inviteSlug, setInviteSlug] = useState("");

  const { data, isLoading, isError, error: loadError, refetch } = useQuery({
    queryKey: ["tenant-groups", tenant?.id],
    enabled: !!tenant?.id,
    queryFn: async () => {
      const { data: groups, error } = await dbUntyped.from("tenant_groups").select("id, name, owner_tenant_id");
      if (error) throw new Error(error.message);
      const { data: memberships, error: error2 } = await dbUntyped.from("tenant_group_members")
        .select("group_id, tenant_id, status").eq("tenant_id", tenant!.id);
      if (error2) throw new Error(error2.message);
      // The group to report on is one this organisation owns or has JOINED. A group it was only
      // invited to is visible (so it can answer the invitation) but has no rollup until it accepts.
      const activeGroup = pickReportingGroup(
        (groups ?? []) as GroupRow[], (memberships ?? []) as MembershipRow[], tenant!.id);
      let rollup: Rollup | null = null;
      if (activeGroup) {
        const { data: r, error: error3 } = await dbRpc<Rollup>("group_rollup", { _group_id: activeGroup.id, _from: null, _to: null });
        if (error3) throw new Error(error3.message);
        rollup = (r ?? null) as Rollup | null;
      }
      return { groups: (groups ?? []) as GroupRow[], memberships: (memberships ?? []) as MembershipRow[], rollup, activeGroup };
    },
  });

  const mut = (fn: () => Promise<void>, msg: string) => ({
    mutationFn: fn,
    onSuccess: () => { toast.success(msg); qc.invalidateQueries({ queryKey: ["tenant-groups"] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const create = useMutation(mut(async () => {
    const { error } = await dbRpc("create_tenant_group", { _name: newName });
    if (error) throw new Error(error.message);
    setNewName("");
  }, "Group created"));

  const invite = useMutation(mut(async () => {
    const { error } = await dbRpc("invite_tenant_to_group", {
      _group_id: data!.activeGroup!.id, _tenant_slug: inviteSlug,
    });
    if (error) throw new Error(error.message);
    setInviteSlug("");
  }, "Invitation sent — they must accept before any figures are shared"));

  const respond = useMutation({
    mutationFn: async (v: { groupId: string; accept: boolean }) => {
      const { error } = await dbRpc("respond_to_group_invite", { _group_id: v.groupId, _accept: v.accept });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      toast.success(v.accept ? "Joined — your headline figures are now shared with the group owner" : "Invitation declined");
      qc.invalidateQueries({ queryKey: ["tenant-groups"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const leave = useMutation(mut(async () => {
    const { error } = await dbRpc("leave_tenant_group", { _group_id: data!.activeGroup!.id });
    if (error) throw new Error(error.message);
  }, "Left the group — you stop contributing immediately"));

  if (isLoading) {
    return <Card><CardContent className="py-10 flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" /> Loading group…
    </CardContent></Card>;
  }

  // A failed load is never shown as "no group yet" — that would invite creating a second group.
  if (isError) {
    return <Card><CardContent className="py-10 space-y-3 text-sm">
      <p className="text-destructive" role="alert">
        Couldn't load your group reporting: {(loadError as Error)?.message ?? "unknown error"}
      </p>
      <Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button>
    </CardContent></Card>;
  }

  const pending = (data?.memberships ?? []).filter((m) => m.status === "invited");
  const groupName = (id: string) => (data?.groups ?? []).find((g) => g.id === id)?.name;
  const roll = data?.rollup;
  const totals = (roll?.members ?? []).reduce(
    (a, m) => ({ clients: a.clients + m.clients, staff: a.staff + m.staff, shifts: a.shifts + m.shifts,
                 hours: a.hours + Number(m.hours), invoiced: a.invoiced + Number(m.invoiced) }),
    { clients: 0, staff: 0, shifts: 0, hours: 0, invoiced: 0 });

  return (
    <div className="space-y-4">
      <Helmet><title>Group reporting — ProtectorCare</title></Helmet>
      <ModuleHeader
        moduleId="franchise"
        title="Franchise & group reporting"
        description="Aggregate figures across organisations in a group. Records never cross the boundary."
      />

      <div className="flex gap-2 rounded-md border border-euc/30 bg-muted/40 p-3">
        <ShieldCheck className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
        <div className="text-sm">
          <p className="font-medium">What a group can and cannot see</p>
          <p className="text-muted-foreground">
            Only these figures are shared: {(roll?.shared_metrics ?? [
              "Active clients (count)", "Active staff (count)", "Shifts in period (count)",
              "Rostered hours in period", "Invoiced total in period"]).join(" · ")}. No participant,
            worker, shift or note is ever visible to another organisation. You choose whether to join,
            and you can leave at any time.
          </p>
        </div>
      </div>

      {pending.length > 0 && (
        <Card className="border-warning/40">
          <CardHeader className="pb-3"><CardTitle className="text-base font-semibold">Invitation pending</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <p className="text-sm text-muted-foreground">
              Your organisation has been invited to a group. Until you accept, <strong>nothing is
              shared</strong>.
            </p>
            {pending.map((m) => (
              <div key={m.group_id} className="flex flex-wrap items-center gap-2">
                {groupName(m.group_id) && <span className="text-sm font-medium">{groupName(m.group_id)}</span>}
                <Button size="sm" disabled={respond.isPending}
                  onClick={() => respond.mutate({ groupId: m.group_id, accept: true })}>Accept</Button>
                <Button size="sm" variant="outline" disabled={respond.isPending}
                  onClick={() => respond.mutate({ groupId: m.group_id, accept: false })}>Decline</Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {roll && data?.activeGroup && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base font-semibold flex items-center gap-2">
              <Building2 className="h-4 w-4" /> {data.activeGroup.name}
              <Badge variant="secondary">{roll.members.length} contributing</Badge>
              {roll.viewer_is_owner && <Badge variant="outline">owner</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {!roll.viewer_is_owner && (
              <p className="text-sm text-muted-foreground">
                You are a member. You see your own contribution; other members' figures are not shown
                to you.
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="border-b text-xs text-muted-foreground">
                  <th className="text-left py-1.5">Organisation</th><th className="text-right">Clients</th>
                  <th className="text-right">Staff</th><th className="text-right">Shifts</th>
                  <th className="text-right">Hours</th><th className="text-right">Invoiced</th>
                </tr></thead>
                <tbody>
                  {roll.members.map((m) => (
                    <tr key={m.tenant_id} className="border-b">
                      <td className="py-1.5">{m.tenant_name}{m.is_self && <span className="text-muted-foreground"> (you)</span>}</td>
                      <td className="text-right font-mono tabular-nums">{m.clients}</td>
                      <td className="text-right font-mono tabular-nums">{m.staff}</td>
                      <td className="text-right font-mono tabular-nums">{m.shifts}</td>
                      <td className="text-right font-mono tabular-nums">{m.hours}</td>
                      <td className="text-right font-mono tabular-nums">{money(Number(m.invoiced))}</td>
                    </tr>
                  ))}
                  {roll.viewer_is_owner && roll.members.length > 1 && (
                    <tr className="font-medium">
                      <td className="py-1.5">Group total</td>
                      <td className="text-right font-mono tabular-nums">{totals.clients}</td>
                      <td className="text-right font-mono tabular-nums">{totals.staff}</td>
                      <td className="text-right font-mono tabular-nums">{totals.shifts}</td>
                      <td className="text-right font-mono tabular-nums">{Math.round(totals.hours * 10) / 10}</td>
                      <td className="text-right font-mono tabular-nums">{money(totals.invoiced)}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {canManage && roll.viewer_is_owner && (
              <div className="flex flex-wrap items-end gap-2 pt-1">
                <div className="flex-1 min-w-[14rem]">
                  <Label className="text-xs">Invite an organisation (their workspace identifier)</Label>
                  <Input className="h-8 text-sm" value={inviteSlug}
                    onChange={(e) => setInviteSlug(e.target.value)} placeholder="their-workspace-slug" />
                </div>
                <Button size="sm" disabled={!inviteSlug.trim() || invite.isPending} onClick={() => invite.mutate()}>
                  {invite.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Invite
                </Button>
              </div>
            )}
            {canManage && !roll.viewer_is_owner && (
              <Button size="sm" variant="outline" disabled={leave.isPending} onClick={() => leave.mutate()}>
                <LogOut className="h-4 w-4 mr-2" /> Leave group
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {canManage && !data?.activeGroup && (
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base font-semibold">Create a group</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[14rem]">
              <Label className="text-xs">Group name</Label>
              <Input className="h-8 text-sm" value={newName} onChange={(e) => setNewName(e.target.value)}
                placeholder="Northern Region Franchise" />
            </div>
            <Button size="sm" disabled={!newName.trim() || create.isPending} onClick={() => create.mutate()}>
              {create.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Create
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="flex gap-2 rounded-md border bg-muted/40 p-2.5">
        <Info className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
        <p className="text-xs text-muted-foreground">
          With only two contributing organisations, each can infer the other's figures from the group
          total. That is inherent to group reporting, which is why joining is a decision each
          organisation makes for itself.
        </p>
      </div>
    </div>
  );
}
