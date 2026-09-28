import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import { QueryError } from "@/components/QueryError";
import { useAssignCoordinator, useAssignmentList } from "@/hooks/use-coordination";
import { coordinationErrorMessage, statusLabel, type AssignmentStatus } from "@/lib/coordination";
import { AssignCoordinatorForm } from "./AssignCoordinatorForm";
import { CoordinatorAssignmentsTable } from "./CoordinatorAssignmentsTable";

/** The client record's coordinators: current / upcoming (and optionally past), assign, edit, unassign. */
export function ClientCoordinatorsDialog({
  clientId, clientName, open, onOpenChange,
}: { clientId: string; clientName: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [showEnded, setShowEnded] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const { data: rows = [], isLoading, error, refetch, isFetching } = useAssignmentList(clientId, showEnded, open);
  const assign = useAssignCoordinator();
  const openUserIds = rows.filter((r) => r.status !== "ended").map((r) => r.user_id);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Coordinators — {clientName}</DialogTitle>
          <DialogDescription>
            Who coordinates this participant, and when. Coordinators work from their Coordination workspace.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-end gap-2">
          <Switch id="show-ended" checked={showEnded} onCheckedChange={setShowEnded} />
          <Label htmlFor="show-ended" className="text-sm">Show past assignments</Label>
        </div>
        {error ? (
          <QueryError what="this participant's coordinators" error={error} onRetry={() => void refetch()} retrying={isFetching} />
        ) : isLoading ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {showEnded ? "No coordinator has ever been assigned to this participant." : "No current or upcoming coordinator."}
          </p>
        ) : (
          <CoordinatorAssignmentsTable rows={rows} showClient={false} />
        )}

        <Separator />
        <div>
          <h3 className="mb-2 text-sm font-semibold">Assign a coordinator</h3>
          <AssignCoordinatorForm
            key={formKey}
            submitLabel="Assign coordinator"
            pending={assign.isPending}
            excludeUserIds={openUserIds}
            onSubmit={(v) => assign.mutate(
              { clientId, userId: v.userId, startDate: v.startDate, endDate: v.endDate || null, notes: v.notes.trim() || null },
              {
                onSuccess: (res) => {
                  toast.success(`Coordinator assigned — ${statusLabel((res?.status ?? "current") as AssignmentStatus).toLowerCase()}`);
                  setFormKey((k) => k + 1);
                },
                onError: (e) => toast.error(coordinationErrorMessage(e, { verb: "assign" })),
              },
            )}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
