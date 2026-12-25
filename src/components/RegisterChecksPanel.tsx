// Banned-worker checks: each worker and provider the organisation works with, when they were last checked against
// the NDIS Commission's compliance and enforcement actions, what was found, and when to check again. The register has
// no API: staff open the Commission's search, look the person or business up, and record the result here. Records are
// append-only (record_register_check; no write policy on the table); a correction supersedes one earlier check.
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ExternalLink, Loader2, SearchCheck } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/display-format";
import { todayIso } from "@/lib/coordination";
import {
  ACTION_TYPES, CHECK_STATE_LABEL, DEFAULT_RECHECK_DAYS, REGISTER, actionTypeLabel, addDays, checkState, currentChecks,
  validateCheckForm, type CheckForm, type CheckState, type RegisterCheck,
} from "@/lib/register-checks";
import { BANNING_REGISTERS, registerAct } from "@/lib/banning-orders";
// The aged care Commission's banning orders page, which links the Register (read 24 December 2026).
const AGED_CARE_BANNING_REGISTER = "https://www.agedcarequality.gov.au/providers/compliance-enforcement/banning-orders";

interface Subject { kind: "worker" | "provider"; id: string; name: string; self?: boolean }

const PAGE = 1000;
async function fetchAllPages<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
}

const tone: Record<CheckState, string> = {
  never: "bg-warning/10 text-warning-emphasis border-warning/20",
  record_found: "bg-destructive/10 text-destructive border-destructive/20",
  overdue: "bg-destructive/10 text-destructive border-destructive/20",
  due_soon: "bg-warning/10 text-warning-emphasis border-warning/20",
  ok: "bg-success/10 text-success border-success/20",
};
const order: Record<CheckState, number> = { record_found: 0, overdue: 1, never: 2, due_soon: 3, ok: 4 };

// Nothing pre-ticked: ticking the infringement list is the staff member saying they searched it too.
const blankForm = (name: string, today: string): CheckForm => ({
  searched_name: name, checked_on: today, result: "", action_types: [], infringements_checked: false, details: "",
  next_check_due: addDays(today, DEFAULT_RECHECK_DAYS), register: "ndis_act", in_force: true,
});

export default function RegisterChecksPanel() {
  const { tenant, user, hasRole } = useAuth();
  const canRecord = hasRole("company_admin") || hasRole("manager") || hasRole("platform_admin");
  const qc = useQueryClient();
  const today = todayIso();
  const [subject, setSubject] = useState<Subject | null>(null);
  const [history, setHistory] = useState<Subject | null>(null);
  const [form, setForm] = useState<CheckForm>(() => blankForm("", today));
  const [supersedes, setSupersedes] = useState("");

  const workersQ = useQuery({
    queryKey: ["register_check_workers", tenant?.id],
    enabled: !!tenant,
    queryFn: () => fetchAllPages<{ id: string; full_name: string; user_id: string | null }>((f, t) => dbUntyped.from("employees").select("id, full_name, user_id")
      .eq("tenant_id", tenant!.id).eq("is_active", true).is("deleted_at", null).order("full_name").order("id").range(f, t)),
  });
  const providersQ = useQuery({
    queryKey: ["register_check_providers", tenant?.id],
    enabled: !!tenant,
    // Subcontractor providers all sit with Protector & Care (the platform organisation), so for any other organisation
    // this list is empty. Every provider still engaged is listed, suspended ones included; exited ones are not.
    queryFn: () => fetchAllPages<{ id: string; legal_name: string; trading_name: string | null; status: string }>((f, t) => dbUntyped.from("business_entities")
      .select("id, legal_name, trading_name, status").eq("tenant_id", tenant!.id).eq("entity_type", "provider")
      .not("status", "in", "(exited,declined,removed)").order("legal_name").order("id").range(f, t)),
  });
  const checksQ = useQuery({
    queryKey: ["register_checks", tenant?.id],
    enabled: !!tenant,
    queryFn: () => fetchAllPages<RegisterCheck>((f, t) => dbUntyped.from("register_checks")
      .select("id, subject_kind, employee_id, business_entity_id, searched_name, checked_on, result, action_types, infringements_checked, details, next_check_due, supersedes, recorded_at, register, banning_order_in_force")
      .order("checked_on", { ascending: false }).order("id").range(f, t)),
  });

  const bySubject = useMemo(() => {
    const m = new Map<string, RegisterCheck[]>();
    for (const c of checksQ.data ?? []) {
      const k = `${c.subject_kind}:${c.employee_id ?? c.business_entity_id}`;
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return m;
  }, [checksQ.data]);

  const rows = useMemo(() => {
    const subjects: Subject[] = [
      ...(workersQ.data ?? []).map((w) => ({ kind: "worker" as const, id: w.id, name: w.full_name, self: !!user?.id && w.user_id === user.id })),
      ...(providersQ.data ?? []).map((p) => ({ kind: "provider" as const, id: p.id, name: p.trading_name?.trim() || p.legal_name })),
    ];
    return subjects.map((s) => {
      const all = currentChecks(bySubject.get(`${s.kind}:${s.id}`) ?? []);
      const latest = all.filter((c) => (c.register ?? "ndis_act") === "ndis_act")[0];
      const aged = BANNING_REGISTERS.filter((r) => r.key !== "ndis_act").map((r) => ({ r, c: all.find((c) => c.register === r.key) }));
      // An aged care banning order in force ranks with a record found on the NDIS register.
      const state: CheckState = aged.some((a) => a.c?.banning_order_in_force) ? "record_found" : checkState(latest, today);
      return { s, latest, aged, state };
    }).sort((a, b) => order[a.state] - order[b.state] || a.s.name.localeCompare(b.s.name));
  }, [workersQ.data, providersQ.data, bySubject, today]);

  const record = useMutation({
    mutationFn: async ({ s, f, sup }: { s: Subject; f: CheckForm; sup: string }) => {
      const { error } = await dbRpc("record_register_check", {
        _subject_kind: s.kind, _subject_id: s.id, _searched_name: f.searched_name.trim(), _checked_on: f.checked_on,
        _result: f.result, _next_check_due: f.next_check_due,
        _action_types: f.result === "record_found" ? f.action_types : [],
        // The details box shows only for a record found; what was typed before switching to "No record" is not sent.
        _infringements_checked: f.infringements_checked, _details: f.result === "record_found" ? f.details.trim() || null : null,
        _supersedes: sup || null,
        _register: f.register,
        _banning_order_in_force: f.result === "record_found" && f.action_types.includes("banning_order") ? f.in_force : null,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      toast.success(v.f.result === "record_found" ? "Check recorded. Your managers have been told a record was found." : "Check recorded");
      qc.invalidateQueries({ queryKey: ["register_checks"] });
      setSubject(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const open = (s: Subject) => { setForm(blankForm(s.name, todayIso())); setSupersedes(""); setSubject(s); };
  const submit = () => {
    if (!subject) return;
    const err = validateCheckForm(form, todayIso());
    if (err) { toast.error(err); return; }
    record.mutate({ s: subject, f: form, sup: supersedes });
  };
  const set = <K extends keyof CheckForm>(k: K, v: CheckForm[K]) => setForm((p) => ({ ...p, [k]: v }));
  // A correction is of the latest check against the same register.
  const subjectChecks = subject ? currentChecks(bySubject.get(`${subject.kind}:${subject.id}`) ?? []).filter((c) => (c.register ?? "ndis_act") === form.register) : [];
  const historyRows = history ? [...(bySubject.get(`${history.kind}:${history.id}`) ?? [])].sort((a, b) => b.recorded_at.localeCompare(a.recorded_at)) : [];
  const replaced = new Set((checksQ.data ?? []).map((c) => c.supersedes).filter(Boolean));
  const loading = workersQ.isLoading || providersQ.isLoading || checksQ.isLoading;
  const failed = workersQ.isError || providersQ.isError || checksQ.isError;
  const counts = {
    found: rows.filter((r) => r.state === "record_found").length,
    overdue: rows.filter((r) => r.state === "overdue" || r.state === "never").length,
    soon: rows.filter((r) => r.state === "due_soon").length,
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2"><SearchCheck className="h-4 w-4" /> NDIS Commission register checks</CardTitle>
        <p className="text-sm text-muted-foreground">
          Check each worker (and, for Protector &amp; Care, each subcontractor provider) against the NDIS Commission's
          compliance and enforcement actions (banning orders, compliance notices, enforceable undertakings, suspensions
          and revocations) and its infringement notice list, then record what you found. The register has no live link,
          so this is a manual check. Managers and admins are told when a recheck falls due.
        </p>
        <div className="flex flex-wrap gap-3 text-xs">
          <a href={REGISTER.search} target="_blank" rel="noreferrer" className="underline inline-flex items-center gap-1">Open the compliance actions search <ExternalLink className="h-3 w-3" /></a>
          <a href={REGISTER.infringements} target="_blank" rel="noreferrer" className="underline inline-flex items-center gap-1">Open the infringement notice list <ExternalLink className="h-3 w-3" /></a>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline" className={tone.record_found}>Record found: {counts.found}</Badge>
          <Badge variant="outline" className={tone.overdue}>Overdue or never checked: {counts.overdue}</Badge>
          <Badge variant="outline" className={tone.due_soon}>Due within 14 days: {counts.soon}</Badge>
        </div>
        {failed ? <p className="text-sm text-destructive">Couldn't load the register checks. Refresh to retry.</p>
          : loading ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          : rows.length === 0 ? <p className="text-sm text-muted-foreground">No active workers or providers yet.</p>
          : (
            <ul className="divide-y rounded-md border">
              {rows.map(({ s, latest, aged, state }) => (
                <li key={`${s.kind}:${s.id}`} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="font-medium">{s.name}</span>
                  <span className="text-xs text-muted-foreground">{s.kind === "worker" ? "Worker" : "Provider"}</span>
                  <Badge variant="outline" className={tone[state]}>{CHECK_STATE_LABEL[state]}</Badge>
                  {latest?.banning_order_in_force && <Badge variant="outline" className={tone.record_found}>NDIS Act 2013: banning order in force</Badge>}
                  {latest && <span className="text-xs text-muted-foreground">Checked {formatDate(latest.checked_on)} · next {formatDate(latest.next_check_due)}</span>}
                  {s.kind === "worker" && aged.map(({ r, c }) => (
                    <Badge key={r.key} variant="outline"
                      className={!c ? tone.never : c.banning_order_in_force ? tone.record_found : c.next_check_due < today ? tone.overdue : tone.ok}>
                      {registerAct(r.key)}: {!c ? "not checked" : c.banning_order_in_force ? "banning order in force" : `checked ${formatDate(c.checked_on)}`}
                    </Badge>
                  ))}
                  <span className="ml-auto flex gap-1">
                    {canRecord && !s.self && <Button size="sm" variant="outline" onClick={() => open(s)} aria-label={`Record a register check for ${s.name}`}>Record check</Button>}
                    {canRecord && s.self && <span className="text-xs text-muted-foreground self-center">Another staff member checks you</span>}
                    <Button size="sm" variant="ghost" disabled={!bySubject.get(`${s.kind}:${s.id}`)?.length} onClick={() => setHistory(s)} aria-label={`Register check history for ${s.name}`}>History</Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
      </CardContent>

      <Dialog open={!!subject} onOpenChange={(o) => { if (!o) setSubject(null); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Record a register check</DialogTitle>
            <DialogDescription>
              {subject?.name}: search the NDIS Commission's compliance actions{subject?.kind === "provider" ? " for the business and its ABN" : " by full name"}, then record what you found.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {subject?.kind === "worker" && (
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium">Register searched</legend>
                {BANNING_REGISTERS.map((r) => (
                  <label key={r.key} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="rc-register" checked={form.register === r.key}
                      onChange={() => { setSupersedes(""); setForm((p) => ({ ...p, register: r.key, action_types: r.key === "ndis_act" ? p.action_types : p.action_types.filter((t) => t === "banning_order"), infringements_checked: r.key === "ndis_act" ? p.infringements_checked : false })); }} />
                    {r.act}: {r.source}
                  </label>
                ))}
              </fieldset>
            )}
            {form.register === "ndis_act"
              ? <a href={REGISTER.search} target="_blank" rel="noreferrer" className="text-sm underline inline-flex items-center gap-1">Open the compliance actions search <ExternalLink className="h-3 w-3" /></a>
              : <a href={AGED_CARE_BANNING_REGISTER} target="_blank" rel="noreferrer" className="text-sm underline inline-flex items-center gap-1">Open the aged care Register of banning orders <ExternalLink className="h-3 w-3" /></a>}
            <div className="space-y-1">
              <Label htmlFor="rc-name">Name searched</Label>
              <Input id="rc-name" value={form.searched_name} maxLength={200} onChange={(e) => set("searched_name", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="rc-date">Date of the check</Label>
              <Input id="rc-date" type="date" max={today} value={form.checked_on}
                onChange={(e) => { const v = e.target.value; setForm((p) => ({ ...p, checked_on: v, next_check_due: v ? addDays(v, DEFAULT_RECHECK_DAYS) : p.next_check_due })); }} />
            </div>
            <fieldset className="space-y-1">
              <legend className="text-sm font-medium">What the search found</legend>
              <label className="flex items-center gap-2 text-sm">
                <input type="radio" name="rc-result" checked={form.result === "no_record"} onChange={() => setForm((p) => ({ ...p, result: "no_record", action_types: [] }))} />
                No record
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="radio" name="rc-result" checked={form.result === "record_found"} onChange={() => set("result", "record_found")} />
                A record was found
              </label>
            </fieldset>
            {form.result === "record_found" && (
              <div className="space-y-2 rounded-md border p-2">
                {ACTION_TYPES.filter((t) => form.register === "ndis_act" || t.value === "banning_order").map((t) => (
                  <label key={t.value} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={form.action_types.includes(t.value)} aria-label={t.label}
                      onCheckedChange={(v) => set("action_types", v === true ? [...new Set([...form.action_types, t.value])] : form.action_types.filter((x) => x !== t.value))} />
                    {t.label}
                  </label>
                ))}
                {form.action_types.includes("banning_order") && (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={form.in_force} onCheckedChange={(v) => set("in_force", v === true)} aria-label="The banning order is in force" />
                    The banning order is in force (they will not be offered or rostered)
                  </label>
                )}
                <Textarea aria-label="What was found" rows={3} maxLength={2000} value={form.details} onChange={(e) => set("details", e.target.value)}
                  placeholder="The action, its date, and any conditions or end date shown" />
              </div>
            )}
            {form.register === "ndis_act" && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={form.infringements_checked} onCheckedChange={(v) => set("infringements_checked", v === true)} aria-label="The infringement notice list was checked too" />
                The infringement notice list was checked too
              </label>
            )}
            <div className="space-y-1">
              <Label htmlFor="rc-next">Check again by</Label>
              <Input id="rc-next" type="date" value={form.next_check_due} onChange={(e) => set("next_check_due", e.target.value)} />
              <p className="text-xs text-muted-foreground">Suggested: {DEFAULT_RECHECK_DAYS} days. No rule sets how often; choose what your policy says.</p>
            </div>
            {subjectChecks.length > 0 && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={!!supersedes} onCheckedChange={(v) => setSupersedes(v === true ? subjectChecks[0].id : "")} aria-label="This corrects the latest check" />
                This corrects the check of {formatDate(subjectChecks[0].checked_on)}
              </label>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSubject(null)}>Cancel</Button>
            <Button onClick={submit} disabled={record.isPending}>{record.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save check</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!history} onOpenChange={(o) => { if (!o) setHistory(null); }}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{history?.name}: register checks</DialogTitle></DialogHeader>
          <ul className="space-y-2">
            {historyRows.map((c) => (
              <li key={c.id} className="rounded-md border p-2 text-sm">
                <div className="flex flex-wrap gap-2 items-center">
                  <span className="font-medium">{formatDate(c.checked_on)}</span>
                  <span className="text-xs text-muted-foreground">{registerAct(c.register ?? "ndis_act")}</span>
                  {c.banning_order_in_force != null && <Badge variant="outline" className={c.banning_order_in_force ? tone.record_found : tone.ok}>{c.banning_order_in_force ? "Banning order in force" : "Banning order not in force"}</Badge>}
                  <Badge variant="outline" className={c.result === "record_found" ? tone.record_found : tone.ok}>{c.result === "record_found" ? "Record found" : "No record"}</Badge>
                  {replaced.has(c.id) && <Badge variant="outline" className="text-muted-foreground">Corrected by a later check</Badge>}
                </div>
                <p className="text-xs text-muted-foreground">Searched "{c.searched_name}"{c.infringements_checked ? "; infringement list checked" : ""}. Next check {formatDate(c.next_check_due)}.</p>
                {c.action_types.length > 0 && <p className="text-xs">{c.action_types.map(actionTypeLabel).join(", ")}</p>}
                {c.details && <p className="text-xs whitespace-pre-wrap">{c.details}</p>}
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
