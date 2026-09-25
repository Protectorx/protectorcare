import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag, type TagTone } from "@/components/workspace/primitives";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useMirrorClients } from "@/hooks/use-subcontractor-workspace";
import { SectionState, SubcontractorShell } from "./SubcontractorShell";

type PortalKind = "Client" | "Family" | "Worker";
interface PortalRow {
  key: string;
  user: string;
  portal: PortalKind;
  access: string;
  status: { label: string; tone: TagTone };
  familyId?: string;
  active?: boolean;
}

interface PortalData {
  clientUsers: Array<{ id: string; name: string; user_id: string | null }>;
  family: Array<{ id: string; client_id: string; name: string | null; relationship: string | null; is_active: boolean; approval_status: string | null; verified_at: string | null }>;
  workers: Array<{ id: string; full_name: string; user_id: string | null }>;
  invites: Array<{ employee_id: string; expires_at: string; used_at: string | null }>;
}

export default function SubPortals() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const clients = useMirrorClients();
  const ids = useMemo(() => (clients.data ?? []).map((c) => c.id), [clients.data]);

  const data = useQuery({
    queryKey: ["sub-portals", tenant?.id, ids],
    enabled: !!tenant && !clients.isLoading,
    queryFn: async (): Promise<PortalData> => {
      const t = tenant!.id;
      const none = { data: [], error: null };
      const [cu, fam, emp, inv] = await Promise.all([
        ids.length ? dbUntyped.from("clients").select("id, name, user_id").eq("tenant_id", t).in("id", ids) : none,
        ids.length ? dbUntyped.from("family_portal_users").select("id, client_id, name, relationship, is_active, approval_status, verified_at").eq("tenant_id", t).in("client_id", ids) : none,
        dbUntyped.from("employees").select("id, full_name, user_id").eq("tenant_id", t).eq("is_active", true).is("deleted_at", null),
        // Admin-only under RLS; a manager simply sees no pending worker invites.
        dbUntyped.from("worker_mobile_invites").select("employee_id, expires_at, used_at").eq("tenant_id", t).is("used_at", null),
      ]);
      for (const r of [cu, fam, emp, inv]) if (r.error) throw r.error;
      return { clientUsers: cu.data ?? [], family: fam.data ?? [], workers: emp.data ?? [], invites: inv.data ?? [] };
    },
  });

  const rows = useMemo<PortalRow[]>(() => {
    const d = data.data;
    if (!d) return [];
    const clientName = new Map((clients.data ?? []).map((c) => [c.id, c.name]));
    const now = new Date().toISOString();
    const invited = new Set(d.invites.filter((i) => i.expires_at > now).map((i) => i.employee_id));
    return [
      ...d.clientUsers.filter((c) => c.user_id).map((c): PortalRow => ({
        key: `c-${c.id}`, user: c.name, portal: "Client", access: "Schedule, statements, requests",
        status: { label: "Active", tone: "accent" },
      })),
      ...d.family.map((f): PortalRow => {
        const pending = f.approval_status === "pending";
        return {
          key: `f-${f.id}`,
          user: `${f.name ?? "Family member"}${f.relationship ? ` (${f.relationship})` : ""}`,
          portal: "Family",
          access: `Schedule & statements — ${clientName.get(f.client_id) ?? "client"} consented`,
          status: !f.is_active ? { label: "Suspended", tone: "neutral" }
            : pending ? { label: "Awaiting approval", tone: "outline" }
            : !f.verified_at ? { label: "Invited", tone: "outline" }
            : { label: "Active", tone: "accent" },
          familyId: f.id,
          active: f.is_active,
        };
      }),
      ...d.workers.filter((w) => w.user_id || invited.has(w.id)).map((w): PortalRow => ({
        key: `w-${w.id}`, user: w.full_name, portal: "Worker", access: "Shifts, check-in, notes, payslips (paid by you)",
        status: w.user_id ? { label: "Active", tone: "accent" } : { label: "Invited", tone: "outline" },
      })),
    ];
  }, [data.data, clients.data]);

  const toggle = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await dbUntyped.from("family_portal_users")
        .update({ is_active: active, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: (_, v) => {
      qc.invalidateQueries({ queryKey: ["sub-portals"] });
      toast.success(v.active ? "Reactivated" : "Suspended — portal access stopped");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const resend = useMutation({
    mutationFn: async (id: string) => {
      const { data: res, error } = await supabase.functions.invoke("send-family-access", { body: { family_user_id: id } });
      const msg = (res as { error?: string } | null)?.error;
      if (error || msg) throw new Error(msg || error?.message || "Could not resend");
    },
    onSuccess: () => toast.success("Invite re-sent — email and text link"),
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <SubcontractorShell
      title="My portals"
      description={`Portal access for your own clients, their family members and your workers — scoped to ${tenant?.name ?? "your organisation"} only.`}
    >
      <SectionState
        loading={clients.isLoading || data.isLoading}
        error={clients.error || data.error}
        empty={rows.length === 0 ? "No portal users yet. Client and family invites go out when a client is activated." : null}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>User</TableHead>
              <TableHead>Portal</TableHead>
              <TableHead>Access</TableHead>
              <TableHead>Status</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.key}>
                <TableCell className="text-[13px] font-semibold">{r.user}</TableCell>
                <TableCell className="text-[13px]">{r.portal}</TableCell>
                <TableCell className="text-[13px]">{r.access}</TableCell>
                <TableCell><Tag tone={r.status.tone}>{r.status.label}</Tag></TableCell>
                <TableCell className="text-right">
                  {r.familyId && r.status.label === "Invited" && (
                    <Button variant="outline" className="h-[34px] px-2.5 text-xs" disabled={resend.isPending} onClick={() => resend.mutate(r.familyId!)}>Resend invite</Button>
                  )}
                  {r.familyId && r.status.label !== "Invited" && (
                    <Button variant="outline" className="h-[34px] px-2.5 text-xs" disabled={toggle.isPending} onClick={() => toggle.mutate({ id: r.familyId!, active: !r.active })}>
                      {r.active ? "Suspend" : "Reactivate"}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SectionState>
    </SubcontractorShell>
  );
}
