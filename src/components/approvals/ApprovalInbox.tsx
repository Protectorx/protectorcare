import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Inbox, Check, X, Clock, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { getMyPendingApprovals, actOnApproval, type PendingApproval } from "@/lib/approval-engine";
import { finaliseApproval } from "@/lib/approval-completions";

const fmtWhen = (d: string | null) => d ? new Date(d).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;

/** Generic approvals inbox — every multi-step approval assigned to the current user's role,
 *  across all entity types, in one place. Approve advances the workflow; reject ends it. */
export default function ApprovalInbox() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [rejectFor, setRejectFor] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const { data: items = [], isLoading } = useQuery({
    queryKey: ["my_pending_approvals", tenant?.id],
    queryFn: getMyPendingApprovals,
    enabled: !!tenant,
  });

  const act = useMutation({
    mutationFn: async ({ item, action, note }: { item: PendingApproval; action: "approve" | "reject"; note?: string }) => {
      const status = await actOnApproval(item.id, action, note);
      // On a FINAL decision, run the entity's real cascade (care plan activation + learning, etc.).
      let warning: string | undefined;
      if (status === "approved" || status === "rejected") {
        warning = (await finaliseApproval(item.entity_type, item.entity_id, status, note, { tenantId: tenant?.id, userId: user?.id })) || undefined;
      }
      return { status, warning };
    },
    onSuccess: ({ status, warning }) => {
      qc.invalidateQueries({ queryKey: ["my_pending_approvals"] });
      setRejectFor(null); setNotes("");
      toast.success(status === "approved" ? "Approved — workflow complete" : status === "pending" ? "Approved — advanced to the next step" : "Rejected");
      if (warning) toast.warning("Approved — shifts can’t be invoiced yet", { description: warning, duration: 20000 });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (isLoading) return <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  if (items.length === 0) {
    return <Card><CardContent className="py-12 flex flex-col items-center gap-2 text-muted-foreground">
      <Inbox className="h-10 w-10" /><p className="text-sm">Nothing awaiting your approval.</p>
    </CardContent></Card>;
  }

  const overdue = (i: PendingApproval) => i.sla_deadline && new Date(i.sla_deadline) < new Date();

  return (
    <div className="grid gap-2">
      {items.map((i) => (
        <Card key={i.id}>
          <CardContent className="p-3 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-medium text-sm truncate">{i.subject || i.entity_type}</p>
                <p className="text-xs text-muted-foreground">
                  <Badge variant="outline" className="mr-1 capitalize text-[10px]">{i.entity_type.replace(/_/g, " ")}</Badge>
                  Step: {i.step_label || `#${i.current_step + 1}`}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {(() => {
                  const reminders = (i.history ?? []).filter((h) => (h as { event?: string }).event === "reminder_sent");
                  if (!reminders.length) return null;
                  const escalated = reminders.some((h) => (h as { escalated?: boolean }).escalated);
                  return <Badge variant={escalated ? "destructive" : "outline"} className="text-[10px]">{escalated ? "Escalated" : `Reminded ${reminders.length}×`}</Badge>;
                })()}
                {i.sla_deadline && (
                  <span className={`text-xs flex items-center gap-1 ${overdue(i) ? "text-destructive font-medium" : "text-muted-foreground"}`}>
                    <Clock className="h-3 w-3" /> {overdue(i) ? "Overdue" : `Due ${fmtWhen(i.sla_deadline)}`}
                  </span>
                )}
              </div>
            </div>

            {i.entity_type === "care_plan" && (
              <p className="text-[11px] text-muted-foreground">Review the extracted plan in Client Management → Review Queue before approving.</p>
            )}

            <div className="flex items-center gap-2">
              <Button size="sm" className="h-7 text-xs" onClick={() => act.mutate({ item: i, action: "approve" })} disabled={act.isPending}>
                <Check className="h-3.5 w-3.5 mr-1" /> Approve
              </Button>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => { setRejectFor(rejectFor === i.id ? null : i.id); setNotes(""); }} disabled={act.isPending}>
                <X className="h-3.5 w-3.5 mr-1" /> Reject
              </Button>
              <button className="ml-auto text-xs text-muted-foreground flex items-center gap-1" onClick={() => setOpen((o) => ({ ...o, [i.id]: !o[i.id] }))}>
                {open[i.id] ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} history
              </button>
            </div>

            {rejectFor === i.id && (
              <div className="space-y-2">
                <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Reason for rejection (recorded in the audit trail)" />
                <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => act.mutate({ item: i, action: "reject", note: notes.trim() || "Rejected" })} disabled={act.isPending}>
                  Confirm reject
                </Button>
              </div>
            )}

            {open[i.id] && (
              <div className="rounded border border-border/60 p-2 text-[11px] text-muted-foreground space-y-0.5">
                {(i.history ?? []).map((h, idx) => (
                  <div key={idx}>
                    <span className="capitalize font-medium">{String(h.event)}</span>
                    {h.notes ? ` — ${String(h.notes)}` : ""} · {fmtWhen(String(h.at))}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
