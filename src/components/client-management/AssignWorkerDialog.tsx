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
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  clientId: string;
}

export default function AssignWorkerDialog({ open, onOpenChange, clientId }: Props) {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [selectedEmployee, setSelectedEmployee] = useState("");

  const { data: employees = [] } = useQuery({
    queryKey: ["employees_active", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("is_active", true);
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
      return data;
    },
    enabled: !!clientId,
  });

  const assign = useMutation({
    mutationFn: async () => {
      await insertMutation("client_assignments", {
        tenant_id: tenantId!,
        client_id: clientId,
        employee_id: selectedEmployee,
        assigned_by: user?.id,
      }, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_assignments"] });
      toast.success("Worker assigned");
      setSelectedEmployee("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const unassign = useMutation({
    mutationFn: async (assignmentId: string) => {
      await updateMutation("client_assignments", assignmentId, { is_active: false }, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["client_assignments"] });
      toast.success("Worker removed");
    },
  });

  const assignedIds = currentAssignments.map((a: any) => a.employee_id);
  const availableEmployees = employees.filter((e: any) => !assignedIds.includes(e.id));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Assign Workers</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="flex gap-2">
            <Select value={selectedEmployee} onValueChange={setSelectedEmployee}>
              <SelectTrigger className="flex-1"><SelectValue placeholder="Select worker" /></SelectTrigger>
              <SelectContent>
                {availableEmployees.map((e: any) => (
                  <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button onClick={() => assign.mutate()} disabled={!selectedEmployee || assign.isPending}>Assign</Button>
          </div>

          {currentAssignments.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium text-muted-foreground">Current Workers</p>
              {currentAssignments.map((a: any) => (
                <div key={a.id} className="flex items-center justify-between rounded-md border p-2">
                  <span className="text-sm">{(a as any).employees?.full_name}</span>
                  <Button variant="ghost" size="icon" onClick={() => unassign.mutate(a.id)}>
                    <X className="h-4 w-4" />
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
