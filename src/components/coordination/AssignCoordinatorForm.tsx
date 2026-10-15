import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { QueryError } from "@/components/QueryError";
import { useCoordinatorCandidates } from "@/hooks/use-coordination";
import { todayIso, validateAssignmentForm } from "@/lib/coordination";

export interface AssignFormValues { userId: string; startDate: string; endDate: string; notes: string }

/**
 * Coordinator + window + notes. Only ELIGIBLE people are offered (managers, company admins, and
 * employees a manager marked as coordinators); the server re-checks eligibility on every write.
 */
export function AssignCoordinatorForm({
  submitLabel, pending, onSubmit, excludeUserIds = [],
}: {
  submitLabel: string;
  pending: boolean;
  onSubmit: (v: AssignFormValues) => void;
  excludeUserIds?: string[];
}) {
  const { data: candidates = [], isLoading, error, refetch, isFetching } = useCoordinatorCandidates();
  const [v, setV] = useState<AssignFormValues>({ userId: "", startDate: todayIso(), endDate: "", notes: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const eligible = candidates.filter((c) => c.eligible && !excludeUserIds.includes(c.user_id));
  const notMarked = candidates.filter((c) => !c.eligible && c.needs_designation).length;

  const set = (k: keyof AssignFormValues, val: string) => {
    setV((p) => ({ ...p, [k]: val }));
    setErrors((e) => { const n = { ...e }; delete n[k]; return n; });
  };
  const submit = () => {
    const errs = validateAssignmentForm(v);
    setErrors(errs);
    if (Object.keys(errs).length) return;
    onSubmit(v);
  };

  if (error) return <QueryError compact what="people who can coordinate" error={error} onRetry={() => void refetch()} retrying={isFetching} />;

  return (
    <div className="grid gap-3">
      <div>
        <Label htmlFor="assign-coordinator">Coordinator *</Label>
        <Select value={v.userId} onValueChange={(val) => set("userId", val)} disabled={isLoading}>
          <SelectTrigger id="assign-coordinator" aria-invalid={!!errors.userId || undefined}>
            <SelectValue placeholder={isLoading ? "Loading…" : "Choose a coordinator"} />
          </SelectTrigger>
          <SelectContent emptyText="No one can coordinate yet — mark an employee as a coordinator first">
            {eligible.map((c) => (
              <SelectItem key={c.user_id} value={c.user_id}>
                {c.full_name} · {c.role_label}{c.open_assignments ? ` · ${c.open_assignments} participant${c.open_assignments === 1 ? "" : "s"}` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {errors.userId && <p className="mt-1 text-xs text-destructive">{errors.userId}</p>}
        {notMarked > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">
            {notMarked} employee{notMarked === 1 ? " isn't" : "s aren't"} marked as a coordinator. Mark them under
            Client Management → Coordinators → People who can coordinate.
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label htmlFor="assign-start">Start date *</Label>
          <Input id="assign-start" type="date" value={v.startDate} onChange={(e) => set("startDate", e.target.value)} aria-invalid={!!errors.startDate || undefined} />
          {errors.startDate && <p className="mt-1 text-xs text-destructive">{errors.startDate}</p>}
        </div>
        <div>
          <Label htmlFor="assign-end">End date</Label>
          <Input id="assign-end" type="date" value={v.endDate} min={v.startDate || undefined} onChange={(e) => set("endDate", e.target.value)} aria-invalid={!!errors.endDate || undefined} />
          {errors.endDate
            ? <p className="mt-1 text-xs text-destructive">{errors.endDate}</p>
            : <p className="mt-1 text-xs text-muted-foreground">Leave blank for no end date.</p>}
        </div>
      </div>
      <div>
        <Label htmlFor="assign-notes">Notes</Label>
        <Textarea id="assign-notes" rows={2} maxLength={1000} value={v.notes} onChange={(e) => set("notes", e.target.value)}
          placeholder="e.g. Primary coordinator while Sam is on leave" />
        {errors.notes && <p className="mt-1 text-xs text-destructive">{errors.notes}</p>}
      </div>
      <p className="text-xs text-muted-foreground">
        The coordinator is notified. While the assignment is current they can amend this participant's care plan, goals,
        supports and medication chart (not delete them); funding stays with managers.
      </p>
      <Button onClick={submit} disabled={pending || isLoading}>{pending ? "Saving…" : submitLabel}</Button>
    </div>
  );
}
