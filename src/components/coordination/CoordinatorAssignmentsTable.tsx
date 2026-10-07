import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "sonner";
import { useEndAssignment, useUpdateAssignment } from "@/hooks/use-coordination";
import {
  coordinationErrorMessage, formatDate, formatWindow, statusLabel, validateAssignmentForm, type AssignmentRow,
} from "@/lib/coordination";

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline"> = { current: "default", upcoming: "outline", ended: "secondary" };

/** Assignment rows with edit-dates and end actions. `showClient` for the tenant-wide board. */
export function CoordinatorAssignmentsTable({ rows, showClient }: { rows: AssignmentRow[]; showClient: boolean }) {
  const [editing, setEditing] = useState<AssignmentRow | null>(null);
  const [ending, setEnding] = useState<AssignmentRow | null>(null);

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            {showClient && <TableHead>Participant</TableHead>}
            <TableHead>Coordinator</TableHead>
            <TableHead>Period</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="hidden md:table-cell">Notes</TableHead>
            <TableHead className="w-[170px] text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id}>
              {showClient && <TableCell className="font-medium">{r.client_name}</TableCell>}
              <TableCell>
                <div className={showClient ? "" : "font-medium"}>{r.coordinator_name}</div>
                {!r.coordinator_eligible && r.status !== "ended" && (
                  <div className="text-xs text-destructive">No longer eligible to coordinate — end or reassign</div>
                )}
                <div className="text-xs text-muted-foreground">
                  {r.program_type === "aged_care" ? "Aged care" : "NDIS"}
                  {r.assigned_by_name ? ` · assigned by ${r.assigned_by_name}` : ""}
                </div>
              </TableCell>
              <TableCell className="text-sm">{formatWindow(r.start_date, r.end_date)}</TableCell>
              <TableCell>
                <Badge variant={STATUS_VARIANT[r.status] ?? "secondary"}>{statusLabel(r.status)}</Badge>
                {r.status === "ended" && (r.ended_at || r.end_reason) && (
                  <div className="mt-1 text-xs text-muted-foreground">
                    {r.ended_at ? `Ended ${formatDate(r.ended_at)}` : ""}{r.ended_by_name ? ` by ${r.ended_by_name}` : ""}
                    {r.end_reason ? ` — ${r.end_reason}` : ""}
                  </div>
                )}
              </TableCell>
              <TableCell className="hidden max-w-[240px] truncate text-sm text-muted-foreground md:table-cell" title={r.notes ?? undefined}>
                {r.notes || "—"}
              </TableCell>
              <TableCell className="text-right">
                {r.status !== "ended" ? (
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>Edit dates</Button>
                    <Button size="sm" variant="outline" onClick={() => setEnding(r)}>Unassign</Button>
                  </div>
                ) : <span className="text-xs text-muted-foreground">History</span>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {editing && <EditAssignmentDialog row={editing} onClose={() => setEditing(null)} />}
      {ending && <EndAssignmentDialog row={ending} onClose={() => setEnding(null)} />}
    </>
  );
}

function EditAssignmentDialog({ row, onClose }: { row: AssignmentRow; onClose: () => void }) {
  const update = useUpdateAssignment();
  const [startDate, setStart] = useState(row.start_date);
  const [endDate, setEnd] = useState(row.end_date ?? "");
  const [notes, setNotes] = useState(row.notes ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = () => {
    const errs = validateAssignmentForm({ userId: row.user_id, startDate, endDate, notes });
    setErrors(errs);
    if (Object.keys(errs).length) return;
    update.mutate({ id: row.id, startDate, endDate: endDate || null, notes: notes.trim() || null }, {
      onSuccess: (res) => {
        toast.success(`Assignment updated — ${statusLabel((res?.status ?? "current") as AssignmentRow["status"]).toLowerCase()}`);
        onClose();
      },
      onError: (e) => toast.error(coordinationErrorMessage(e, { verb: "update" })),
    });
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Edit coordination dates</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">{row.coordinator_name} for {row.client_name}</p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="edit-start">Start date *</Label>
            <Input id="edit-start" type="date" value={startDate} onChange={(e) => setStart(e.target.value)} />
            {errors.startDate && <p className="mt-1 text-xs text-destructive">{errors.startDate}</p>}
          </div>
          <div>
            <Label htmlFor="edit-end">End date</Label>
            <Input id="edit-end" type="date" value={endDate} min={startDate || undefined} onChange={(e) => setEnd(e.target.value)} />
            {errors.endDate && <p className="mt-1 text-xs text-destructive">{errors.endDate}</p>}
          </div>
        </div>
        <div>
          <Label htmlFor="edit-notes">Notes</Label>
          <Textarea id="edit-notes" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        <Button onClick={save} disabled={update.isPending}>{update.isPending ? "Saving…" : "Save dates"}</Button>
      </DialogContent>
    </Dialog>
  );
}

function EndAssignmentDialog({ row, onClose }: { row: AssignmentRow; onClose: () => void }) {
  const end = useEndAssignment();
  const [reason, setReason] = useState("");
  const confirm = () => {
    end.mutate({ id: row.id, reason: reason.trim() || null }, {
      onSuccess: () => { toast.success(`${row.coordinator_name} unassigned from ${row.client_name}`); onClose(); },
      onError: (e) => toast.error(coordinationErrorMessage(e, { verb: "end" })),
    });
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Unassign coordinator</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">
          {row.coordinator_name} stops coordinating {row.client_name} now and loses access to amend their plan. The
          assignment stays in the history and they are notified.
        </p>
        <div>
          <Label htmlFor="end-reason">Reason</Label>
          <Textarea id="end-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Participant moved to another coordinator" />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" onClick={confirm} disabled={end.isPending}>{end.isPending ? "Ending…" : "Unassign"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
