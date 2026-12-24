import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { AlertTriangle, History, Loader2, Plus } from "lucide-react";
import { reportSaveError } from "@/lib/form-feedback";
import {
  RISK_CATEGORIES, RISK_CATEGORY_LABEL, RISK_SEVERITIES, RISK_SEVERITY_LABEL, RISK_STATUS_LABEL, RISK_UPDATE_LABEL, sortRisks,
  type CoordinationRisk, type RiskCategory, type RiskSeverity,
} from "@/lib/waitlist";

/**
 * Crisis and risk register for coordination clients (parity G06).
 *
 * The rules live in the database (20261224105400_waitlist_and_coordination_risks.sql): staff and the client's assigned
 * coordinator keep it, workers do not see it, a critical risk is escalated to the managers as it is raised, the
 * history only grows, and the daily job reminds the coordinators when a review falls due.
 *
 * With clientId (the coordination workspace) it shows that client's register; without, the organisation's open
 * register across clients (staff and office readers), filtered by ?client= when an alert links to one.
 */

const localToday = () => new Date().toLocaleDateString("en-CA");
const fmtDate = (d: string | null | undefined) =>
  d ? new Date(`${d}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "-";
const fmtStamp = (ts: string) => new Date(ts).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

const SEVERITY_CLASS: Record<RiskSeverity, string> = {
  critical: "bg-red-100 text-red-900 border-red-300", high: "bg-amber-100 text-amber-900 border-amber-300",
  medium: "", low: "text-muted-foreground",
};

interface RaiseForm { category: RiskCategory | ""; severity: RiskSeverity; title: string; description: string; actions: string; review_on: string }
interface UpdateForm { r: CoordinationRisk; severity: RiskSeverity; status: "open" | "monitoring" | "keep"; actions: string; review_on: string; note: string }

interface Props { clientId?: string }

export default function CoordinationRisksTab({ clientId: fixedClientId }: Props = {}) {
  const { tenantId, user, hasRole } = useAuth();
  const qc = useQueryClient();
  const location = useLocation();
  const today = localToday();
  const isStaff = (hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin")) && !hasRole("auditor");

  const [clientFilter, setClientFilter] = useState(() => new URLSearchParams(location.search).get("client") ?? "");
  useEffect(() => {
    const c = new URLSearchParams(location.search).get("client");
    if (c && !fixedClientId) setClientFilter(c);
  }, [location.key, location.search, fixedClientId]);
  const [showResolved, setShowResolved] = useState(false);
  const [raising, setRaising] = useState<RaiseForm | null>(null);
  const [updating, setUpdating] = useState<UpdateForm | null>(null);
  const [acting, setActing] = useState<{ r: CoordinationRisk; action: "escalate" | "resolve" | "reopen"; text: string } | null>(null);
  const [historyOf, setHistoryOf] = useState<CoordinationRisk | null>(null);
  // the register across clients: staff choose the client a new risk is for (any client, coordinator or not)
  const [raiseFor, setRaiseFor] = useState(() => new URLSearchParams(location.search).get("client") ?? "");
  const clientId = fixedClientId ?? clientFilter;
  const raiseClientId = fixedClientId ?? raiseFor;

  const { data: clientList = [] } = useQuery({
    queryKey: ["crisis-clients", tenantId],
    enabled: !!tenantId && !fixedClientId && isStaff,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name").eq("tenant_id", tenantId!).is("deleted_at", null).order("name").limit(2000);
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
  });

  const { data: isCoordinator = false } = useQuery({
    queryKey: ["crisis-coordinator", fixedClientId, user?.id],
    enabled: !!fixedClientId && !!user?.id && !isStaff && !hasRole("auditor"),
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("coordinator_assignments").select("id")
        .eq("client_id", fixedClientId).eq("user_id", user!.id).eq("is_active", true).limit(1);
      if (error) throw error;
      return (data ?? []).length > 0;
    },
  });
  const canWrite = isStaff || (!!fixedClientId && isCoordinator && !hasRole("auditor"));

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["crisis-register", tenantId, clientId, showResolved],
    enabled: !!tenantId,
    queryFn: async () => {
      let q = dbUntyped.from("coordination_client_risks").select("*, clients(name)").order("raised_at", { ascending: false }).limit(500);
      if (clientId) q = q.eq("client_id", clientId);
      if (!showResolved) q = q.neq("status", "resolved");
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as (CoordinationRisk & { clients: { name: string } | null })[];
    },
  });
  const shown = useMemo(() => sortRisks(rows), [rows]);

  const { data: history = [] } = useQuery({
    queryKey: ["crisis-history", historyOf?.id],
    enabled: !!historyOf,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("coordination_client_risk_updates").select("*").eq("risk_id", historyOf!.id).order("created_at");
      if (error) throw error;
      const list = (data ?? []) as { id: string; kind: string; severity: RiskSeverity; status: string; note: string | null; actions: string | null; review_on: string | null; created_by: string | null; created_at: string }[];
      const ids = [...new Set(list.map((x) => x.created_by).filter(Boolean))] as string[];
      const names: Record<string, string> = {};
      if (ids.length) {
        const { data: ps, error: pe } = await supabase.from("profiles").select("id, full_name").in("id", ids);
        if (pe) throw pe;
        for (const p of ps ?? []) names[p.id] = p.full_name ?? "Staff";
      }
      return list.map((x) => ({ ...x, who: x.created_by ? names[x.created_by] ?? "Staff" : "Unknown" }));
    },
  });

  const invalidate = () => { qc.invalidateQueries({ queryKey: ["crisis-register"] }); qc.invalidateQueries({ queryKey: ["crisis-history"] }); };

  const raise = useMutation({
    mutationFn: async (f: RaiseForm) => {
      const { error } = await dbRpc("coordination_risk_raise", {
        _client_id: raiseClientId, _category: f.category, _severity: f.severity, _title: f.title,
        _description: f.description || null, _actions: f.actions || null, _review_on: f.review_on || null,
      });
      if (error) throw error;
    },
    onSuccess: (_d, f) => {
      toast.success(f.severity === "critical" ? "Raised and escalated to the managers" : "Risk raised");
      setRaising(null); invalidate();
    },
    onError: (e) => reportSaveError(e, { entity: "risk", verb: "raise" }),
  });
  const update = useMutation({
    mutationFn: async (f: UpdateForm) => {
      const { error } = await dbRpc("coordination_risk_update", {
        // an emptied "What is being done" clears it (the function keeps the text only when it is not sent)
        _id: f.r.id, _severity: f.severity, _status: f.status === "keep" ? null : f.status, _actions: f.actions,
        _review_on: f.review_on || null, _note: f.note || null,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Risk updated"); setUpdating(null); invalidate(); },
    onError: (e) => reportSaveError(e, { entity: "risk", verb: "update" }),
  });
  const act = useMutation({
    mutationFn: async (a: { r: CoordinationRisk; action: "escalate" | "resolve" | "reopen"; text: string }) => {
      const fn = a.action === "escalate" ? "coordination_risk_escalate" : a.action === "resolve" ? "coordination_risk_resolve" : "coordination_risk_reopen";
      const args = a.action === "resolve" ? { _id: a.r.id, _resolution: a.text } : { _id: a.r.id, _note: a.text };
      const { error } = await dbRpc(fn, args);
      if (error) throw error;
    },
    onSuccess: (_d, a) => {
      toast.success(a.action === "escalate" ? "Escalated to the managers" : a.action === "resolve" ? "Resolved"
        : a.r.severity === "critical" ? "Reopened and escalated to the managers" : "Reopened");
      setActing(null); invalidate();
    },
    onError: (e) => reportSaveError(e, { entity: "risk", verb: "update" }),
  });

  // staff act anywhere; the client's coordinator only in their client's record (the database checks either way)
  const mayAct = (r: CoordinationRisk) => isStaff || (!!fixedClientId && r.client_id === fixedClientId && canWrite);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        {!fixedClientId && isStaff && (
          <div className="flex items-center gap-2">
            <Select value={raiseFor} onValueChange={setRaiseFor}>
              <SelectTrigger className="w-64" aria-label="Client for a new risk"><SelectValue placeholder="Client for a new risk" /></SelectTrigger>
              <SelectContent>{clientList.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
        {((fixedClientId && canWrite) || (!fixedClientId && isStaff)) && (
          <Button disabled={!raiseClientId} onClick={() => setRaising({ category: "", severity: "medium", title: "", description: "", actions: "", review_on: "" })}>
            <Plus className="mr-2 h-4 w-4" />Raise a risk
          </Button>
        )}
        {!fixedClientId && clientFilter && (
          <Button variant="outline" size="sm" onClick={() => setClientFilter("")}>Show every client</Button>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Include resolved
        </label>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{fixedClientId ? "Crisis and risk register" : "Crisis register, every client"} ({shown.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            : shown.length === 0 ? <p className="text-sm text-muted-foreground">Nothing on the register{showResolved ? "" : " that is still open"}.</p> : (
            <ul className="divide-y">
              {shown.map((r) => {
                const reviewDue = r.status !== "resolved" && r.review_on && r.review_on <= today;
                return (
                  <li key={r.id} className="space-y-1 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className={SEVERITY_CLASS[r.severity]}>{RISK_SEVERITY_LABEL[r.severity]}</Badge>
                      {r.status === "escalated" && (
                        <span className="inline-flex items-center gap-1 text-sm font-medium text-destructive"><AlertTriangle className="h-4 w-4" aria-hidden />Escalated</span>
                      )}
                      {r.status !== "escalated" && <span className="text-sm text-muted-foreground">{RISK_STATUS_LABEL[r.status]}</span>}
                      <span className="font-medium">{r.title}</span>
                      <span className="text-sm text-muted-foreground">· {RISK_CATEGORY_LABEL[r.category]}</span>
                      {!fixedClientId && <span className="text-sm">· {(r as { clients?: { name: string } | null }).clients?.name ?? "Client"}</span>}
                      {reviewDue && <Badge variant="destructive">Review due {fmtDate(r.review_on)}</Badge>}
                      {!reviewDue && r.review_on && r.status !== "resolved" && <span className="text-xs text-muted-foreground">Review {fmtDate(r.review_on)}</span>}
                    </div>
                    {r.description && <p className="text-sm">{r.description}</p>}
                    {r.actions && <p className="text-sm"><span className="text-muted-foreground">Doing: </span>{r.actions}</p>}
                    {r.status === "escalated" && r.escalation_note && <p className="text-sm"><span className="text-muted-foreground">Escalated: </span>{r.escalation_note}</p>}
                    {r.status === "resolved" && r.resolution && <p className="text-sm"><span className="text-muted-foreground">Outcome: </span>{r.resolution}</p>}
                    <div className="flex flex-wrap gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setHistoryOf(r)}><History className="mr-1 h-4 w-4" />History</Button>
                      {mayAct(r) && r.status !== "resolved" && <>
                        <Button size="sm" variant="ghost" onClick={() => setUpdating({ r, severity: r.severity, status: "keep", actions: r.actions ?? "", review_on: r.review_on ?? "", note: "" })}>Update</Button>
                        {r.status !== "escalated" && <Button size="sm" variant="ghost" onClick={() => setActing({ r, action: "escalate", text: "" })}>Escalate</Button>}
                        <Button size="sm" variant="ghost" onClick={() => setActing({ r, action: "resolve", text: "" })}>Resolve</Button>
                      </>}
                      {mayAct(r) && r.status === "resolved" && <Button size="sm" variant="ghost" onClick={() => setActing({ r, action: "reopen", text: "" })}>Reopen</Button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {/* raise */}
      <Dialog open={!!raising} onOpenChange={(o) => !o && setRaising(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Raise a risk</DialogTitle>
            <DialogDescription>
              {!fixedClientId && raiseFor ? `For ${clientList.find((c) => c.id === raiseFor)?.name ?? "the chosen client"}. ` : ""}
              A critical risk is escalated to the managers straight away.
            </DialogDescription></DialogHeader>
          {raising && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label htmlFor="cr-cat">Kind</Label>
                  <Select value={raising.category} onValueChange={(v) => setRaising({ ...raising, category: v as RiskCategory })}>
                    <SelectTrigger id="cr-cat"><SelectValue placeholder="Choose" /></SelectTrigger>
                    <SelectContent>{RISK_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{RISK_CATEGORY_LABEL[c]}</SelectItem>)}</SelectContent>
                  </Select></div>
                <div className="space-y-1"><Label htmlFor="cr-sev">Severity</Label>
                  <Select value={raising.severity} onValueChange={(v) => setRaising({ ...raising, severity: v as RiskSeverity })}>
                    <SelectTrigger id="cr-sev"><SelectValue /></SelectTrigger>
                    <SelectContent>{RISK_SEVERITIES.map((s) => <SelectItem key={s} value={s}>{RISK_SEVERITY_LABEL[s]}</SelectItem>)}</SelectContent>
                  </Select></div>
              </div>
              <div className="space-y-1"><Label htmlFor="cr-title">Title</Label>
                <Input id="cr-title" value={raising.title} maxLength={200} onChange={(e) => setRaising({ ...raising, title: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="cr-desc">What is happening</Label>
                <Textarea id="cr-desc" value={raising.description} maxLength={4000} onChange={(e) => setRaising({ ...raising, description: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="cr-act">What is being done</Label>
                <Textarea id="cr-act" value={raising.actions} maxLength={4000} onChange={(e) => setRaising({ ...raising, actions: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="cr-review">Review on (optional)</Label>
                <Input id="cr-review" type="date" min={today} value={raising.review_on} onChange={(e) => setRaising({ ...raising, review_on: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setRaising(null)}>Cancel</Button>
            <Button disabled={!raising || !raising.category || raising.title.trim().length < 3 || raise.isPending} onClick={() => raising && raise.mutate(raising)}>Raise</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* update */}
      <Dialog open={!!updating} onOpenChange={(o) => !o && setUpdating(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Update the risk</DialogTitle>
            <DialogDescription>{updating?.r.title}. Raising it to critical escalates it to the managers.</DialogDescription></DialogHeader>
          {updating && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label htmlFor="cu-sev">Severity</Label>
                  <Select value={updating.severity} onValueChange={(v) => setUpdating({ ...updating, severity: v as RiskSeverity })}>
                    <SelectTrigger id="cu-sev"><SelectValue /></SelectTrigger>
                    <SelectContent>{RISK_SEVERITIES.map((s) => <SelectItem key={s} value={s}>{RISK_SEVERITY_LABEL[s]}</SelectItem>)}</SelectContent>
                  </Select></div>
                {updating.r.status !== "escalated" && (
                  <div className="space-y-1"><Label htmlFor="cu-status">Status</Label>
                    <Select value={updating.status} onValueChange={(v) => setUpdating({ ...updating, status: v as UpdateForm["status"] })}>
                      <SelectTrigger id="cu-status"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="keep">Keep ({RISK_STATUS_LABEL[updating.r.status]})</SelectItem>
                        <SelectItem value="open">Open</SelectItem>
                        <SelectItem value="monitoring">Monitoring</SelectItem>
                      </SelectContent>
                    </Select></div>
                )}
              </div>
              <div className="space-y-1"><Label htmlFor="cu-act">What is being done</Label>
                <Textarea id="cu-act" value={updating.actions} maxLength={4000} onChange={(e) => setUpdating({ ...updating, actions: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="cu-review">Review on (empty: none)</Label>
                <Input id="cu-review" type="date" min={today} value={updating.review_on} onChange={(e) => setUpdating({ ...updating, review_on: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="cu-note">Note</Label>
                <Textarea id="cu-note" value={updating.note} maxLength={4000} onChange={(e) => setUpdating({ ...updating, note: e.target.value })} /></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setUpdating(null)}>Cancel</Button>
            <Button disabled={!updating || update.isPending} onClick={() => updating && update.mutate(updating)}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* escalate / resolve / reopen */}
      <Dialog open={!!acting} onOpenChange={(o) => !o && setActing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{acting?.action === "escalate" ? "Escalate to the managers" : acting?.action === "resolve" ? "Resolve" : "Reopen"}</DialogTitle>
            <DialogDescription>{acting?.r.title}</DialogDescription>
          </DialogHeader>
          {acting && (
            <div className="space-y-1">
              <Label htmlFor="ca-text">{acting.action === "escalate" ? "Why it needs the managers" : acting.action === "resolve" ? "How it was resolved" : "Why it is reopened"}</Label>
              <Textarea id="ca-text" value={acting.text} maxLength={4000} onChange={(e) => setActing({ ...acting, text: e.target.value })} />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setActing(null)}>Cancel</Button>
            <Button disabled={!acting || acting.text.trim().length < 5 || act.isPending} variant={acting?.action === "escalate" ? "destructive" : "default"}
              onClick={() => acting && act.mutate(acting)}>
              {acting?.action === "escalate" ? "Escalate" : acting?.action === "resolve" ? "Resolve" : "Reopen"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* history */}
      <Dialog open={!!historyOf} onOpenChange={(o) => !o && setHistoryOf(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{historyOf?.title}</DialogTitle>
            <DialogDescription>{historyOf && `${RISK_CATEGORY_LABEL[historyOf.category]} · raised ${fmtStamp(historyOf.raised_at)}`}</DialogDescription></DialogHeader>
          <ul className="space-y-2 text-sm">
            {history.map((x) => (
              <li key={x.id}>
                <span className="font-medium">{RISK_UPDATE_LABEL[x.kind] ?? x.kind}</span>
                <span className="text-muted-foreground"> · {RISK_SEVERITY_LABEL[x.severity]}, {RISK_STATUS_LABEL[x.status as CoordinationRisk["status"]] ?? x.status} · {x.who} · {fmtStamp(x.created_at)}</span>
                {x.note && <div>{x.note}</div>}
                {x.actions && <div className="text-muted-foreground">Doing: {x.actions}</div>}
                {x.review_on && x.kind !== "resolved" && <div className="text-muted-foreground">Review {fmtDate(x.review_on)}</div>}
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}
