import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, AlertTriangle, ClipboardCheck, Eye } from "lucide-react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";

/**
 * Spot-audit review queue for support-coordination recommendations.
 *
 * Sampling flags two kinds of record: everything carrying a risk signal (reviewed exhaustively) and
 * a random baseline slice of the rest. The baseline is the part people skip and the part that makes
 * the review defensible — without it you only ever confirm suspicions and can never say how common
 * a problem is. Each row shows WHY it was sampled so a reviewer isn't guessing.
 *
 * A finding of minor_issue or breach requires a note; the server enforces it too. "Breach" with no
 * explanation is unusable in an audit.
 */

type Row = {
  recommendation_id: string;
  participant_id: string;
  participant_name: string | null;
  entity_name: string | null;
  service_type: string | null;
  options_count: number | null;
  affiliated_options_count: number | null;
  disclosure_shown: boolean | null;
  options_reasoning: string | null;
  ai_quality_verdict: string | null;
  selected_provider_name: string | null;
  selected_affiliated: boolean | null;
  selection_method: string | null;
  created_at: string;
  audit_finding: string | null;
  audit_note: string | null;
  audit_reviewed_at: string | null;
  reviewed_by_name: string | null;
  risk_reason: string | null;
};

const FINDINGS = [
  { value: "compliant", label: "Compliant" },
  { value: "minor_issue", label: "Minor issue" },
  { value: "breach", label: "Breach" },
  { value: "not_assessable", label: "Not assessable" },
];

const FINDING_STYLE: Record<string, string> = {
  compliant: "bg-success/15 text-success border-success/15",
  minor_issue: "bg-destructive/15 text-destructive border-destructive/15",
  breach: "bg-destructive/15 text-destructive border-destructive/15",
  not_assessable: "bg-muted text-muted-foreground",
};

export default function ScAuditQueuePanel() {
  const qc = useQueryClient();
  const [showReviewed, setShowReviewed] = useState(false);
  const [reviewing, setReviewing] = useState<Row | null>(null);
  const [finding, setFinding] = useState("compliant");
  const [note, setNote] = useState("");

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ["sc_audit_queue", showReviewed],
    queryFn: async () => {
      const { data, error } = await dbRpc<Row[]>("get_sc_audit_queue", {
        _include_reviewed: showReviewed,
      });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!reviewing) return;
      const { error } = await dbRpc("record_sc_audit_finding", {
        _recommendation_id: reviewing.recommendation_id,
        _finding: finding,
        _note: note.trim() || null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sc_audit_queue"] });
      setReviewing(null);
      setNote("");
      setFinding("compliant");
      toast.success("Finding recorded.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const needsNote = finding === "breach" || finding === "minor_issue";

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-destructive flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Couldn't load the audit queue: {(error as Error).message}
        </CardContent>
      </Card>
    );
  }

  const pending = rows.filter((r) => !r.audit_finding).length;

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <ClipboardCheck className="h-4 w-4" /> Recommendation spot audit
              {pending > 0 && <Badge variant="secondary">{pending} to review</Badge>}
            </CardTitle>
            <CardDescription>
              Sampled monthly: every recommendation with a risk signal, plus a random slice of the
              rest so findings can be stated as a rate.
            </CardDescription>
          </div>
          <Button variant="outline" size="sm" onClick={() => setShowReviewed((v) => !v)}>
            <Eye className="h-3.5 w-3.5 mr-1" />
            {showReviewed ? "Hide reviewed" : "Show reviewed"}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">
            {showReviewed
              ? "Nothing has been sampled yet."
              : "Nothing awaiting review. Sampling runs monthly over the previous month's recommendations."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Offered</TableHead>
                  <TableHead>Participant</TableHead>
                  <TableHead>Coordinator</TableHead>
                  <TableHead>Why sampled</TableHead>
                  <TableHead>Chose</TableHead>
                  <TableHead>Finding</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.recommendation_id}>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {format(parseISO(r.created_at), "dd MMM yy")}
                    </TableCell>
                    <TableCell className="text-sm">{r.participant_name || "Participant"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.entity_name || "—"}</TableCell>
                    <TableCell className="text-xs max-w-[220px]">
                      {r.risk_reason ? (
                        <span className="text-destructive">{r.risk_reason}</span>
                      ) : (
                        <span className="text-muted-foreground">random baseline check</span>
                      )}
                      <span className="block text-[11px] text-muted-foreground mt-0.5">
                        {r.options_count ?? 0} options
                        {(r.affiliated_options_count ?? 0) > 0
                          ? ` · ${r.affiliated_options_count} related${r.disclosure_shown ? "" : " · NOT disclosed"}`
                          : ""}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.selected_provider_name || <span className="text-muted-foreground">no choice recorded</span>}
                      {r.selected_affiliated && (
                        <Badge variant="outline" className="ml-1 text-[10px] border-destructive bg-destructive/15 text-destructive">
                          related
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.audit_finding ? (
                        <>
                          <Badge variant="outline" className={`text-[10px] ${FINDING_STYLE[r.audit_finding] ?? ""}`}>
                            {FINDINGS.find((f) => f.value === r.audit_finding)?.label ?? r.audit_finding}
                          </Badge>
                          <span className="block text-[11px] text-muted-foreground mt-0.5">
                            {r.reviewed_by_name || "—"}
                            {r.audit_reviewed_at ? ` · ${format(parseISO(r.audit_reviewed_at), "dd MMM yy")}` : ""}
                          </span>
                          {r.audit_note && (
                            <span className="block text-[11px] text-muted-foreground">{r.audit_note}</span>
                          )}
                        </>
                      ) : (
                        <span className="text-muted-foreground">not reviewed</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {!r.audit_finding && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={() => {
                            setReviewing(r);
                            setFinding("compliant");
                            setNote("");
                          }}
                        >
                          Review
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      <Dialog open={!!reviewing} onOpenChange={(o) => { if (!o) setReviewing(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record an audit finding</DialogTitle>
            <DialogDescription>
              {reviewing?.participant_name} · {reviewing?.service_type || "support"} ·{" "}
              {reviewing?.risk_reason || "random baseline check"}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {reviewing?.options_reasoning && (
              <div className="rounded-md border p-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Coordinator's reasoning
                </p>
                <p className="text-xs mt-1">{reviewing.options_reasoning}</p>
                {reviewing.ai_quality_verdict && (
                  <p className="text-[11px] text-muted-foreground mt-1">
                    AI graded this reasoning: {reviewing.ai_quality_verdict}
                  </p>
                )}
              </div>
            )}
            <div>
              <Label className="text-xs">Finding</Label>
              <Select value={finding} onValueChange={setFinding}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {FINDINGS.map((f) => (
                    <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">
                Note {needsNote ? "(required)" : "(optional)"}
              </Label>
              <Textarea
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={
                  needsNote
                    ? "What was wrong, and what should have happened instead."
                    : "Anything worth recording about this review."
                }
              />
              {needsNote && note.trim().length < 15 && (
                <p className="text-[11px] text-muted-foreground mt-1">
                  A {finding === "breach" ? "breach" : "minor issue"} needs an explanation — this is
                  the record an auditor reads.
                </p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReviewing(null)}>Cancel</Button>
            <Button
              disabled={save.isPending || (needsNote && note.trim().length < 15)}
              onClick={() => save.mutate()}
            >
              {save.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
              Record finding
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
