import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tag, type TagTone } from "@/components/workspace/primitives";
import { WorkerMobileInviteButton } from "@/components/employees/WorkerMobileInviteButton";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc } from "@/integrations/supabase/db";
import { useSetFamilyAccess, useSubContext, useSubPortalUsers, type SubPortalUser } from "@/hooks/use-subcontractor-workspace";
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

interface WorkerLogin { employee_id: string; full_name: string; user_id: string | null; email: string | null; invite_pending: boolean }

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
  const { user, tenant } = useAuth();
  const ctx = useSubContext();
  const people = useSubPortalUsers();
  const setFamily = useSetFamilyAccess();

  // The subcontractor's own workers and their app-login state (legacy workspace or PRTCAS space).
  const staff = useQuery({
    queryKey: ["sub-portals", "workers", user?.id],
    enabled: !!user,
    queryFn: async (): Promise<WorkerLogin[]> => {
      const { data, error } = await dbRpc<WorkerLogin[]>("get_my_sub_worker_logins");
      if (error) throw error;
      return data ?? [];
    },
  });

  const rows = useMemo<PortalRow[]>(() => {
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
      ...(staff.data ?? []).filter((w) => w.user_id || w.invite_pending).map((w): PortalRow => ({
        key: `w-${w.employee_id}`, user: w.full_name, portal: "Worker", access: "Shifts, check-in, notes, payslips (paid by you)",
        status: w.user_id ? { label: "Active", tone: "accent" } : { label: "Invited", tone: "outline" },
        worker: w.user_id ? undefined : { id: w.employee_id, email: w.email },
      })),
    ];
  }, [people.data, staff.data]);

  return (
    <SubcontractorShell
      title="My portals"
      description={`Portal access for your own clients, their family members and your workers — scoped to ${ctx.data?.name ?? tenant?.name ?? "your organisation"} only.`}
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
