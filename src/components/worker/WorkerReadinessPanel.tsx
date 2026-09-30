// Web worker portal: "Before your first shift" — the same readiness checklist the phone shows, the
// manager's requested changes, and sending onboarding for approval (which notifies the managers).
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Circle, Clock, Send } from "lucide-react";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { dbRpc } from "@/integrations/supabase/db";
import { useMyReadiness } from "@/hooks/use-worker-readiness";
import { canSubmit, readinessError, readinessStatusLine } from "@/lib/worker-readiness";

const WHERE: Record<string, string> = {
  details: "Profile tab", emergency: "Profile tab", bank: "Profile tab → Bank", super: "Profile tab → Super",
  tax: "Profile tab → Tax declaration", screening: "Documents tab",
};

export function WorkerReadinessPanel({ onOpenTab }: { onOpenTab?: (tab: string) => void }) {
  const qc = useQueryClient();
  const { data: r, isError, refetch, isFetching } = useMyReadiness();
  const submit = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<{ status: string; changed: boolean }>("submit_my_onboarding", {});
      if (error) throw new Error(error.message);
      return data!;
    },
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ["my-readiness"] });
      qc.invalidateQueries({ queryKey: ["my_employee_record"] });
      toast.success(d.changed ? "Submitted — your manager has been notified" : "Already with your manager");
    },
    onError: (e) => toast.error(readinessError(e)),
  });

  if (isError) {
    return (
      <Card className="border-destructive/30">
        <CardContent className="py-3 flex items-center justify-between gap-3">
          <p className="text-sm">Couldn’t check your onboarding status.</p>
          <Button size="sm" variant="outline" disabled={isFetching} onClick={() => refetch()}>{isFetching ? "Trying…" : "Try again"}</Button>
        </CardContent>
      </Card>
    );
  }
  if (!r) return null;
  const items = r.items.filter((i) => i.key !== "app");
  const todo = items.filter((i) => i.required && !i.done && i.key !== "approval");
  if (r.onboarding_status === "approved" && todo.length === 0) return null;

  return (
    <Card className="border-primary/30 bg-primary/5">
      <CardContent className="py-4 space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-medium text-sm">Before your first shift</p>
          {r.next_shift && <Badge variant="outline">First shift {format(parseISO(r.next_shift.date), "EEE d MMM")}</Badge>}
        </div>
        <p className="text-sm">{readinessStatusLine(r)}</p>
        {r.changes_requested && <p className="text-sm text-destructive">Manager feedback: {r.changes_requested}</p>}
        <ul className="grid gap-1.5 sm:grid-cols-2">
          {items.map((i) => (
            <li key={i.key} className="flex items-start gap-2 text-sm">
              {i.done ? <CheckCircle2 className="h-4 w-4 text-success mt-0.5 shrink-0" /> : i.pending ? <Clock className="h-4 w-4 text-warning-emphasis mt-0.5 shrink-0" /> : <Circle className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />}
              <span>
                {i.label}{!i.required && !i.done ? " (optional)" : ""}
                {!i.done && (i.pending ? <span className="block text-xs text-muted-foreground">Sent — waiting for your manager</span>
                  : i.key !== "approval" && WHERE[i.key] ? <button type="button" className="block text-xs text-primary underline" onClick={() => onOpenTab?.(i.key === "screening" ? "documents" : "profile")}>{WHERE[i.key]}{i.key === "details" && i.detail ? ` — missing ${i.detail}` : i.key === "screening" && i.detail ? ` — ${i.detail}` : ""}</button> : null)}
              </span>
            </li>
          ))}
        </ul>
        {canSubmit(r) && (
          <Button size="sm" onClick={() => submit.mutate()} disabled={submit.isPending}>
            <Send className="h-3.5 w-3.5 mr-1" /> {submit.isPending ? "Submitting…" : r.onboarding_status === "rejected" ? "Resubmit for approval" : "Submit for approval"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
