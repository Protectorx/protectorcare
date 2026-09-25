// Planning → Capacity: each worker's rostered hours against what they're available for this week.
// Open capacity feeds the unfilled-shift matcher (suggest_roster_fills), which offers shifts to the
// most-open compliant workers first and skips anyone the shift would take over capacity.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight, Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import { addDays, mondayOf } from "@/lib/roster";
import { capacityNote, hoursLine, STATUS_TEXT, teamTotals, type CapacityRow } from "@/lib/capacity";

export function CapacityWeek() {
  const { tenantId, hasRole } = useAuth();
  const qc = useQueryClient();
  const [week, setWeek] = useState(() => mondayOf(new Date()));
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const canEdit = hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin");

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["worker_capacity_week", tenantId, week],
    enabled: !!tenantId,
    queryFn: async () => {
      const { data, error } = await dbRpc("worker_capacity_week", { _week_start: week });
      if (error) throw new Error(error.message);
      return (data ?? []) as CapacityRow[];
    },
  });

  const save = useMutation({
    mutationFn: async ({ id, hours }: { id: string; hours: number | null }) => {
      const { error } = await dbRpc("set_worker_capacity", { _employee_id: id, _hours: hours });
      if (error) throw new Error(error.message === "invalid_hours" ? "Enter 0–80 hours." : error.message);
    },
    onSuccess: () => { toast.success("Capacity saved."); setEditing(null); qc.invalidateQueries({ queryKey: ["worker_capacity_week"] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  const t = teamTotals(rows);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="icon" variant="outline" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}><ChevronLeft className="h-4 w-4" /></Button>
        <div className="min-w-[11rem] text-center text-sm font-medium">Week of {format(new Date(`${week}T00:00:00`), "d MMM yyyy")}</div>
        <Button size="icon" variant="outline" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}><ChevronRight className="h-4 w-4" /></Button>
        <Button size="sm" variant="ghost" onClick={() => setWeek(mondayOf(new Date()))}>This week</Button>
        <p className="ml-auto text-sm text-muted-foreground">
          Team {t.pct != null ? `${t.pct}% utilised` : "—"} · {t.rostered} of {t.capacity} h · {t.open} h open{t.blocked ? ` · ${t.blocked} blocked` : ""}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">Open capacity feeds the shift matcher: unfilled shifts are offered to the most-open compliant workers first.</p>

      {isLoading ? (
        <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : rows.length === 0 ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">No active workers.</CardContent></Card>
      ) : (
        <Card>
          <CardContent className="divide-y p-0">
            {rows.map((r) => {
              const note = capacityNote(r, rows);
              const pct = r.status === "blocked" ? 0 : Math.min(100, Number(r.utilisation_pct ?? 0));
              return (
                <div key={r.employee_id} className="space-y-1.5 px-4 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="text-sm">
                      <span className="font-medium">{r.full_name}</span>
                      <span className="text-muted-foreground"> — {hoursLine(r)}</span>
                      {r.capacity_is_default && <span className="ml-1 text-xs text-muted-foreground">(default for {r.employment_type?.replace("_", "-") ?? "casual"})</span>}
                      {canEdit && editing !== r.employee_id && (
                        <button className="ml-1 inline-flex align-middle text-muted-foreground hover:text-foreground" aria-label={`Edit ${r.full_name}'s capacity`}
                          onClick={() => { setEditing(r.employee_id); setDraft(String(r.capacity_hours)); }}>
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <span className={cn("text-xs font-medium",
                      r.status === "blocked" || r.status === "over" ? "text-destructive" : r.status === "near" ? "text-amber-600" : "text-muted-foreground")}>
                      {r.status === "blocked" ? STATUS_TEXT.blocked : `${r.utilisation_pct ?? 0}% utilised`}
                    </span>
                  </div>
                  {editing === r.employee_id && (
                    <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate({ id: r.employee_id, hours: draft.trim() === "" ? null : Number(draft) }); }}>
                      <Input className="h-8 w-24" inputMode="decimal" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Hours per week" />
                      <span className="text-xs text-muted-foreground">hours a week (blank = default)</span>
                      <Button size="sm" type="submit" disabled={save.isPending}>Save</Button>
                      <Button size="sm" type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
                    </form>
                  )}
                  <Progress value={pct} className={cn("h-2", r.status === "blocked" && "opacity-40")} aria-label={`${r.full_name} utilisation`} />
                  {note && <p className="text-xs text-muted-foreground">{note}</p>}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
