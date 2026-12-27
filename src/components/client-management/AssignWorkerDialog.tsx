import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { X } from "lucide-react";
import { insertMutation, migrateMutation } from "@/lib/migrate-mutation";
import { assignWorker, checkRemoved } from "@/lib/client-assignments";
import { reportSaveError } from "@/lib/form-feedback";
import RegisterFindingNotice from "@/components/schedule/RegisterFindingNotice";
import { useRegisterFindings } from "@/hooks/use-register-findings";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  clientId: string;
}

export default function AssignWorkerDialog({ open, onOpenChange, clientId }: Props) {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [selectedEmployee, setSelectedEmployee] = useState("");

  const { data: employees = [], isPending: loadingEmployees } = useQuery({
    queryKey: ["employees_active", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("is_active", true);
      if (error) throw error;
      return data;
    },
    enabled: !!tenantId,
  });

  const { data: currentAssignments = [] } = useQuery({
    queryKey: ["client_assignments", clientId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("client_assignments")
        .select("*, employees(full_name)")
        .eq("client_id", clientId)
        .eq("is_active", true);
      if (error) throw error;
      return data;
    },
    enabled: !!clientId,
  });

  // Assigning someone who was removed before re-activates their ended assignment (one row per client and worker).
  const assign = useMutation({
    mutationFn: async () => assignWorker({
      findExisting: async () => {
        const { data, error } = await supabase.from("client_assignments").select("id, is_active")
          .eq("client_id", clientId).eq("employee_id", selectedEmployee).maybeSingle();
        if (error) throw error;
        return data;
      },
      reactivate: async (id) => {
        const rows = await migrateMutation<{ id: string }[]>("client_assignments", "update",
          { is_active: true, assigned_by: user?.id ?? null, updated_at: new Date().toISOString() },
          { id, select: "id", tenantId: tenantId!, userId: user?.id });
        return rows?.length ?? 0;
      },
      insert: async () => {
        await insertMutation("client_assignments", {
          tenant_id: tenantId!,
          client_id: clientId,
          employee_id: selectedEmployee,
          assigned_by: user?.id,
        }, { tenantId: tenantId!, userId: user?.id });
      },
    }),
    onSuccess: (outcome) => {
      if (outcome === "already_assigned") toast.info("Worker already assigned");
      else toast.success(outcome === "reassigned" ? "Worker assigned again" : "Worker assigned");
      setSelectedEmployee("");
    },
    onError: (e) => reportSaveError(e, { entity: "worker assignment", verb: "save" }),
    // the list is refreshed whatever happened, so a stale row does not linger after a refusal
    onSettled: () => qc.invalidateQueries({ queryKey: ["client_assignments"] }),
  });

  const unassign = useMutation({
    mutationFn: async (assignmentId: string) => {
      // only an active assignment is ended: 0 rows means it had already ended or the caller may not change it
      const rows = await migrateMutation<{ id: string }[]>("client_assignments", "update",
        { is_active: false, updated_at: new Date().toISOString() },
        { id: assignmentId, match: { is_active: true }, select: "id", tenantId: tenantId!, userId: user?.id });
      checkRemoved(rows?.length ?? 0);
    },
    onSuccess: () => toast.success("Worker removed"),
    onError: (e) => reportSaveError(e, { entity: "worker assignment", verb: "remove" }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["client_assignments"] }),
  });

  const assignedIds = currentAssignments.map((a: any) => a.employee_id);
  const availableEmployees = employees.filter((e: any) => !assignedIds.includes(e.id));

  // Q41: why a worker with a banning order in force is refused here too (the database refuses them,
  // 20261228033400), or a warning for any other record a register check found.
  const registerFindings = useRegisterFindings();
  const registerBlocks = !!selectedEmployee && (registerFindings.get(selectedEmployee) ?? []).some((f) => f.blocks);

  // Say why Assign is unavailable instead of a dead button (QA 2026-09-24: clicking it with
  // nothing chosen was a silent no-op). The reason also drives the tooltip on the wrapper — a
  // disabled <button> swallows hover, so the title has to sit on an enabled element around it.
  const noWorkersLeft = !loadingEmployees && availableEmployees.length === 0;
  const assignBlockedReason = loadingEmployees
    ? "Loading workers…"
    : employees.length === 0
      ? "No active workers on file — add one under Employees first."
      : availableEmployees.length === 0
        ? "Every active worker is already assigned to this client."
        : !selectedEmployee
          ? "Choose a worker from the list first."
          : registerBlocks
            ? "This worker can't be assigned: a banning order is in force. Choose another worker."
            : null;

  const handleAssign = () => {
    if (assignBlockedReason) {
      toast.error(noWorkersLeft ? "No workers available" : "Choose a worker", { description: assignBlockedReason });
      return;
    }
    assign.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Assign Workers</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex gap-2">
              <Select value={selectedEmployee} onValueChange={setSelectedEmployee} disabled={noWorkersLeft}>
                <SelectTrigger className="flex-1" aria-label="Worker to assign">
                  <SelectValue placeholder={noWorkersLeft ? "No workers available" : "Select worker"} />
                </SelectTrigger>
                <SelectContent emptyText="No active workers left to assign">
                  {availableEmployees.map((e: any) => (
                    <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span title={assignBlockedReason ?? "Assign this worker to the client"} className="inline-flex">
                <Button onClick={handleAssign} disabled={!!assignBlockedReason || assign.isPending}>
                  {assign.isPending ? "Assigning…" : "Assign"}
                </Button>
              </span>
            </div>
            {assignBlockedReason && (
              <p className="text-xs text-muted-foreground">{assignBlockedReason}</p>
            )}
            {selectedEmployee && (
              <RegisterFindingNotice findings={registerFindings.get(selectedEmployee) ?? []} past="assigned" base="assign" />
            )}
          </div>

          {currentAssignments.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium text-muted-foreground">Current Workers</p>
              {currentAssignments.map((a: any) => (
                <div key={a.id} className="flex items-center justify-between rounded-md border p-2">
                  <span className="text-sm">{(a as any).employees?.full_name}</span>
                  <Button variant="ghost" size="icon" disabled={unassign.isPending}
                    aria-label={`Remove ${a.employees?.full_name ?? "this worker"} from this client`}
                    title={`Remove ${a.employees?.full_name ?? "this worker"}`}
                    onClick={() => {
                      // R06: ending the assignment also takes them off the child's early childhood team.
                      const ec = a.is_key_worker
                        ? " They are the child's key worker: ending this also ends that role and takes them off the early childhood team."
                        : a.discipline ? " This also takes them off the child's early childhood team." : "";
                      if (ec && !window.confirm(`Remove ${a.employees?.full_name ?? "this worker"} from this client?${ec}`)) return;
                      unassign.mutate(a.id);
                    }}>
                    <X className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
