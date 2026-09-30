// AI & automations — Desktop design → PRTCAS platform admin only (route-guarded; every RPC checks
// is_prtcas_operator). The human-in-the-loop policy, the three-tier training register
// (train / review / excluded) with measured confidence and supervised hours against the 5,000 h
// auto-act minimum, the +10,000 h penalty for an auto-act mistake, and what is staged for review.
import { useMemo, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tag, WorkspaceCard } from "@/components/workspace/primitives";
import { BarRow, DesignTable, Loading, PolicyCard, SectionLabel, StatCard, StatGrid, TableEmpty } from "@/components/admin/design";
import { dbRpc } from "@/integrations/supabase/db";
import { formatDate } from "@/lib/display-format";
import { registerAlert, registerRight, rpcMessage, type RegisterRow } from "@/lib/admin-design";
import { QueryError } from "@/components/QueryError";

type Staged = { kind: string; pending: number; oldest: string | null };
const STAGED: Record<string, { what: string; reviewer: string }> = {
  care_plan_review: { what: "Care-plan extractions awaiting confirmation", reviewer: "Provider manager (each tenant)" },
  invoice_extraction: { what: "Invoice extractions awaiting confirmation", reviewer: "Plan manager (each firm)" },
};

export default function AiAutomations() {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<"hours" | "mistake" | null>(null);
  const [key, setKey] = useState("");
  const [hours, setHours] = useState("");
  const [note, setNote] = useState("");

  const { data: reg = [], isLoading, error: regError, refetch: refetchReg, isFetching: regFetching } = useQuery({
    queryKey: ["prtcas_ai_register"],
    queryFn: async () => {
      const { data, error } = await dbRpc<RegisterRow[]>("prtcas_ai_register");
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
  });
  const { data: staged = [], error: stagedError, refetch: refetchStaged, isFetching: stagedFetching } = useQuery({
    queryKey: ["prtcas_ai_staged"],
    queryFn: async () => {
      const { data, error } = await dbRpc<Staged[]>("prtcas_ai_staged_overview");
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
  });

  const train = useMemo(() => reg.filter((r) => r.tier === "train"), [reg]);
  const review = reg.filter((r) => r.tier === "review");
  const excluded = reg.filter((r) => r.tier === "excluded");
  const trained = train.filter((r) => Number(r.supervised_hours) >= Number(r.required_hours));

  const act = useMutation({
    mutationFn: async () => {
      const { error } = dialog === "hours"
        ? await dbRpc("prtcas_ai_log_supervised_hours", { _key: key, _hours: Number(hours), _note: note || null })
        : await dbRpc("prtcas_ai_record_mistake", { _key: key, _note: note });
      if (error) throw new Error(rpcMessage(error.message));
    },
    onSuccess: () => {
      toast.success(dialog === "hours" ? "Supervised hours logged." : "Mistake recorded — back to act-with-approval for a further 10,000 supervised hours. Audit-logged.");
      setDialog(null); setKey(""); setHours(""); setNote("");
      qc.invalidateQueries({ queryKey: ["prtcas_ai_register"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-5">
      <Helmet><title>AI & automations — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="AI & automations"
        description="Confidence, thresholds and human-in-the-loop — the only place AI is visible."
        actions={<>
          <Button variant="outline" onClick={() => setDialog("hours")}>Log supervised hours</Button>
          <Button variant="outline" onClick={() => setDialog("mistake")}>Record auto-act mistake</Button>
        </>}
      />

      <div className="max-w-[860px] space-y-4">
        <PolicyCard kicker="Human-in-the-loop policy">
          Default posture: <b>act with approval</b> — every automated change is staged and reviewed by the next person in the flow. An automation
          may act on its own only when its confidence reaches 100% and it has passed 5,000 hours of supervised operation. If an auto-acting
          automation makes a single mistake, it drops back to act-with-approval and must complete a further 10,000 supervised hours before
          auto-acting again. AI is never surfaced on worker, participant or family portals — staged changes appear there simply as “suggested
          updates”. Platform training policy (internal, PRTCAS-only): three tiers — dedicated models on high-volume care &amp; billing flows,
          passive de-identified usage learning across the remaining operational modules, and a hard exclusion list for security, credential
          and audit paths. Subcontractor usage trains the same models. Not surfaced on any tenant-, provider- or subcontractor-facing screen.
        </PolicyCard>
        <SectionLabel>Confidence by automation · threshold for auto-act: 100%</SectionLabel>
      </div>

      {regError ? <QueryError what="the training register" error={regError} onRetry={() => void refetchReg()} retrying={regFetching} /> : isLoading ? <Loading /> : (
        <>
          <div className="max-w-[860px]">
            {train.map((r) => (
              <BarRow key={r.key} label={r.name} right={registerRight(r)} pct={r.confidence ?? 0} alert={registerAlert(r)} markPct={100} />
            ))}
          </div>

          <StatGrid>
            <StatCard k="Trained (≥5,000 h)" v={trained.length} sub="act with approval · auto-act at 100%" />
            <StatCard k="In supervised training" v={train.length - trained.length} sub="below the minimum — always staged" />
            <StatCard k="Passive learning" v={review.length} sub="modules — usage patterns only, no dedicated models" />
            <StatCard k="Excluded from training" v={excluded.length} sub="security & credential paths — never inputs" />
          </StatGrid>

          <div className="flex flex-col gap-3">
            <WorkspaceCard className="border-2 border-border" kicker="Tier 1 — dedicated models (register above)" title="High-volume care & billing flows"
              meta={`${train.map((r) => r.name).join(" · ")}. Clear ground truth, measurable payoff — each tracked against the 5,000 h supervised minimum; any auto-act mistake resets the automation to act-with-approval plus a further 10,000 supervised hours.`}
              tag={`${train.length} sections`} tone="accent" />
            <WorkspaceCard className="border-2 border-border" kicker="Tier 2 — passive learning only" title="Low-volume operational modules"
              meta={`${review.map((r) => r.name).join(" · ")}: de-identified usage patterns improve search, suggestions and defaults. No dedicated per-module models — volumes never reach the 5,000 h supervised bar and the payoff is marginal.`}
              tag="Patterns only" />
            <WorkspaceCard className="border-2 border-border" kicker="Tier 3 — excluded, no exceptions" title="Security, credential & audit paths"
              meta={`${excluded.map((r) => r.name).join(" · ")} — the audit log stays a pure immutable record, never a training input. Excluded to keep Commission and audit answers clean: “we train on operational care & billing flows, not on security or credential data.”`}
              tag={`${excluded.length} excluded`} tone="outline" />
          </div>

          {stagedError ? <QueryError what="staged changes" error={stagedError} onRetry={() => void refetchStaged()} retrying={stagedFetching} /> : <DesignTable cols={["Staged change", "Detail", "Waiting", "Reviewer"]}
            empty={staged.every((s) => Number(s.pending) === 0) ? <TableEmpty>Nothing staged for review across the network.</TableEmpty> : null}>
            {staged.filter((s) => Number(s.pending) > 0).map((s) => (
              <tr key={s.kind}>
                <td className="font-semibold">{STAGED[s.kind]?.what ?? s.kind}</td>
                <td>{s.pending} pending{s.oldest ? ` · oldest ${formatDate(s.oldest)}` : ""}</td>
                <td><Tag tone="outline">Act with approval</Tag></td>
                <td>{STAGED[s.kind]?.reviewer ?? "Tenant reviewer"}</td>
              </tr>
            ))}
          </DesignTable>}
        </>
      )}

      <Dialog open={!!dialog} onOpenChange={(o) => { if (!o) setDialog(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{dialog === "hours" ? "Log supervised hours" : "Record an auto-act mistake"}</DialogTitle>
            <DialogDescription>
              {dialog === "hours"
                ? "Hours of operation in which every output was reviewed by a person. Excluded paths can't be logged."
                : "The automation returns to act-with-approval and needs a further 10,000 supervised hours before it may auto-act again."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Automation</Label>
              <Select value={key} onValueChange={setKey}>
                <SelectTrigger><SelectValue placeholder="Choose…" /></SelectTrigger>
                <SelectContent>
                  {(dialog === "hours" ? reg.filter((r) => r.tier !== "excluded") : train).map((r) => (
                    <SelectItem key={r.key} value={r.key}>{r.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {dialog === "hours" && (
              <div><Label htmlFor="ai-hours">Hours</Label><Input id="ai-hours" type="number" min="0.1" max="1000" step="0.1" value={hours} onChange={(e) => setHours(e.target.value)} /></div>
            )}
            <div>
              <Label htmlFor="ai-note">{dialog === "hours" ? "Note (optional)" : "What went wrong"}</Label>
              <Textarea id="ai-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button disabled={act.isPending || !key || (dialog === "hours" ? !(Number(hours) > 0) : !note.trim())} onClick={() => act.mutate()}>
              {dialog === "hours" ? "Log hours" : "Record mistake"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
