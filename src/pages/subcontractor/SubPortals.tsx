import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag, type TagTone } from "@/components/workspace/primitives";
import { WorkerMobileInviteButton } from "@/components/employees/WorkerMobileInviteButton";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { useSetFamilyAccess, useSubPortalUsers, type SubPortalUser } from "@/hooks/use-subcontractor-workspace";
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
  /** An invited worker: the mobile invite can be re-sent. */
  worker?: { id: string; email: string | null };
}

interface WorkerData {
  workers: Array<{ id: string; full_name: string; user_id: string | null; email: string | null }>;
  invites: Array<{ employee_id: string; expires_at: string; used_at: string | null }>;
}

const PEOPLE_STATUS: Record<SubPortalUser["status"], { label: string; tone: TagTone }> = {
  active: { label: "Active", tone: "accent" },
  invited: { label: "Invited", tone: "outline" },
  pending: { label: "Awaiting approval", tone: "outline" },
  suspended: { label: "Suspended", tone: "neutral" },
  none: { label: "No access", tone: "neutral" },
};

// Client and family portal accounts belong to the participant PRTCAS holds (read through
// get_my_subcontractor_portal_users); worker logins are the subcontractor's own.
export default function SubPortals() {
  const { tenant } = useAuth();
  const people = useSubPortalUsers();
  const setFamily = useSetFamilyAccess();

  const staff = useQuery({
    queryKey: ["sub-portals", "workers", tenant?.id],
    enabled: !!tenant,
    queryFn: async (): Promise<WorkerData> => {
      const t = tenant!.id;
      const [emp, inv] = await Promise.all([
        dbUntyped.from("employees").select("id, full_name, user_id, email").eq("tenant_id", t).eq("is_active", true).is("deleted_at", null),
        // Admin-only under RLS; a manager simply sees no pending worker invites.
        dbUntyped.from("worker_mobile_invites").select("employee_id, expires_at, used_at").eq("tenant_id", t).is("used_at", null),
      ]);
      for (const r of [emp, inv]) if (r.error) throw r.error;
      return { workers: emp.data ?? [], invites: inv.data ?? [] };
    },
  });

  const rows = useMemo<PortalRow[]>(() => {
    const d = staff.data;
    const now = new Date().toISOString();
    const invited = new Set((d?.invites ?? []).filter((i) => i.expires_at > now).map((i) => i.employee_id));
    return [
      ...(people.data ?? []).filter((p) => p.kind === "client").map((c): PortalRow => ({
        key: `c-${c.ref_id}`, user: c.user_name, portal: "Client",
        access: c.status === "none" ? "Not invited — PRTCAS sends the invite on activation" : "Schedule, statements, requests",
        status: PEOPLE_STATUS[c.status],
      })),
      ...(people.data ?? []).filter((p) => p.kind === "family").map((f): PortalRow => ({
        key: `f-${f.ref_id}`,
        user: `${f.user_name}${f.relationship ? ` (${f.relationship})` : ""}`,
        portal: "Family",
        access: `Schedule & statements — ${f.client_name} consented`,
        status: PEOPLE_STATUS[f.status],
        familyId: f.status === "pending" || f.status === "invited" ? undefined : f.ref_id,
        active: f.status !== "suspended",
      })),
      ...(d?.workers ?? []).filter((w) => w.user_id || invited.has(w.id)).map((w): PortalRow => ({
        key: `w-${w.id}`, user: w.full_name, portal: "Worker", access: "Shifts, check-in, notes, payslips (paid by you)",
        status: w.user_id ? { label: "Active", tone: "accent" } : { label: "Invited", tone: "outline" },
        worker: w.user_id ? undefined : { id: w.id, email: w.email },
      })),
    ];
  }, [people.data, staff.data]);

  return (
    <SubcontractorShell
      title="My portals"
      description={`Portal access for your own clients, their family members and your workers — scoped to ${tenant?.name ?? "your organisation"} only.`}
    >
      <SectionState
        loading={people.isLoading || staff.isLoading}
        error={people.error || staff.error}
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
                  {r.worker && <WorkerMobileInviteButton employeeId={r.worker.id} employeeEmail={r.worker.email} size="sm" />}
                  {r.familyId && (
                    <Button variant="outline" className="h-[34px] px-2.5 text-xs" disabled={setFamily.isPending} onClick={() => setFamily.mutate({ id: r.familyId!, active: !r.active })}>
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
