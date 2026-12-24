import { orgToday } from "@/lib/org-date";
import { useState } from "react";
import { RowCapNotice } from "@/components/RowCapNotice";
import { fetchAllRows, LIST_MAX_ROWS } from "@/lib/paged-query";
import { Link } from "react-router-dom";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useTenantModules } from "@/hooks/use-tenant-modules";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess, fieldA11y, errorId, type FieldErrors } from "@/lib/form-feedback";
import { Plus, AlertTriangle, Shield, Clock, CheckCircle, UserCheck, Printer } from "lucide-react";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { format } from "date-fns";
import { dbUntyped } from "@/integrations/supabase/db";
import { usePrintDocument } from "@/hooks/use-print-document";
import { startApproval } from "@/lib/approval-engine";
import { humanise } from "@/lib/display-format";

// Shared across NDIS + aged care. Includes the reportable types that drive regulator routing
// (NDIS Commission / SIRS via route_incident_to_regulator) — SIRS aged-care types are the last row.
// Non-reportable, programme-neutral types. The REPORTABLE taxonomy is not hardcoded here — it is
// loaded from public.incident_categories so SIRS and NDIS categories stay in one place and can be
// corrected without a redeploy (spec §7). A previous hardcoded copy in a test had already drifted
// from production, so the list below deliberately excludes anything that drives regulator routing.
const LOCAL_INCIDENT_TYPES = ["fall", "behaviour", "injury", "near_miss", "property_damage", "other"];
const SEVERITIES = ["low", "medium", "high", "critical"];
const STATUSES = ["open", "investigating", "resolved", "closed"];

const severityColor: Record<string, string> = {
  low: "bg-info/15 text-info",
  medium: "bg-warning/15 text-warning-emphasis",
  high: "bg-warning/15 text-warning-emphasis",
  critical: "bg-destructive/15 text-destructive",
};

const triageBadge: Record<string, { label: string; cls: string }> = {
  needs_triage: { label: "Needs triage — NOT reported", cls: "bg-destructive/15 text-destructive" },
  routed: { label: "Routed to regulator", cls: "bg-success/15 text-success" },
};

const statusIcon: Record<string, React.ReactNode> = {
  open: <AlertTriangle className="h-3.5 w-3.5" />,
  investigating: <Clock className="h-3.5 w-3.5" />,
  resolved: <CheckCircle className="h-3.5 w-3.5" />,
  closed: <Shield className="h-3.5 w-3.5" />,
};

export default function IncidentsTab() {
  const { tenantId, user } = useAuth();
  const { isModuleEnabled } = useTenantModules();
  const qc = useQueryClient();
  const { print, isPrinting } = usePrintDocument();
  const [open, setOpen] = useState(false);
  const [filterSeverity, setFilterSeverity] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [triageOnly, setTriageOnly] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const clearError = (key: string) => setErrors((e) => { if (!e[key]) return e; const next = { ...e }; delete next[key]; return next; });
  const [form, setForm] = useState({
    client_id: "",
    program: "",            // "" = let the server resolve it from the participant's engagement
    incident_type: "other",
    severity: "low",
    description: "",
    immediate_action_taken: "",
    reported_to: "",
    follow_up_required: false,
    follow_up_notes: "",
    // THE statutory clock anchor (NDIS Rules: 24h runs from key-personnel
    // awareness, not record creation). Defaults to now; correct it when the
    // record is being made after the fact.
    became_aware_at: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16),
  });

  const { data: clients } = useQuery({
    queryKey: ["clients-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name").order("name");
      if (error) throw error;
      return data || [];
    },
  });

  const { data: employees } = useQuery({
    queryKey: ["employees-list"],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("is_active", true).order("full_name");
      if (error) throw error;
      return data || [];
    },
  });

  // Reportable categories come from the config table, not a hardcoded list.
  const { data: categories = [] } = useQuery({
    queryKey: ["incident-categories"],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("incident_categories")
        .select("program, code, label, priority").eq("is_active", true).order("program").order("label");
      if (error) throw error;
      return (data || []) as { program: string; code: string; label: string; priority: number | null }[];
    },
  });

  const { data: listed, isLoading } = useQuery({
    queryKey: ["incidents", "list", filterSeverity, filterStatus, triageOnly],
    queryFn: () =>
      // the newest LIST_MAX_ROWS, a page at a time: the data API returns at most 1,000 rows a request (SEC4)
      fetchAllRows<any>((from, to) => {
        let q = dbUntyped.from("incidents").select("*, clients(name), employees!incidents_assigned_to_fkey(full_name)").order("created_at", { ascending: false }).order("id");
        if (filterSeverity !== "all") q = q.eq("severity", filterSeverity);
        if (filterStatus !== "all") q = q.eq("status", filterStatus);
        if (triageOnly) q = q.eq("triage_status", "needs_triage");
        return q.range(from, to);
      }, { max: LIST_MAX_ROWS, overMax: "truncate" }),
  });
  const incidents = listed?.rows;

  const createMut = useMutation({
    mutationFn: async () => {
      const { became_aware_at, ...rest } = form;
      const inserted = await insertMutation<any>("incidents", {
        tenant_id: tenantId!,
        ...rest,
        // "Detect from the participant's plan" is program NULL in the database (the check
        // constraint allows NULL or a known programme); sending "" violated it with a raw
        // Postgres error in the UI (QA 2026-09-24).
        program: rest.program || null,
        became_aware_at: became_aware_at ? new Date(became_aware_at).toISOString() : new Date().toISOString(),
      }, { tenantId: tenantId!, userId: user?.id, single: true });
      // Fire the app-level incident escalation chain directly. The mutation
      // pipeline only emits `client_management.created`, which never matched the
      // `incident_logged` automation — so escalation (system_escalations,
      // follow-up, manager notify) was dead code. Best-effort: a failed
      // escalation must not roll back the recorded incident.
      if (inserted?.id) {
        try {
          const { onIncidentLogged } = await import("@/lib/automations/incident-lifecycle");
          await onIncidentLogged(tenantId!, user?.id || "", {
            id: inserted.id,
            title: inserted.title || form.description || form.incident_type || "Incident",
            severity: inserted.severity || form.severity || "medium",
            client_id: inserted.client_id || form.client_id || "",
            shift_id: inserted.shift_id,
          });
        } catch (e) {
          console.error("[IncidentsTab] incident escalation failed", e);
        }
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incidents"] });
      setOpen(false);
      setForm({ client_id: "", program: "", incident_type: "other", severity: "low", description: "", immediate_action_taken: "", reported_to: "", follow_up_required: false, follow_up_notes: "", became_aware_at: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) });
      setErrors({});
      reportSaveSuccess("Incident", "reported");
    },
    onError: (e) => reportSaveError(e, { entity: "incident", verb: "report" }),
  });

  const submitIncident = () => {
    const errs = validateRequired(form, {
      client_id: { required: true, label: "Client" },
      became_aware_at: { required: true, kind: "datetime", label: "Awareness time", past: true },
      description: { required: true, minLength: 10 },
    });
    setErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    createMut.mutate();
  };

  const updateStatus = useMutation({
    mutationFn: async ({ id, status, extra }: { id: string; status: string; extra?: Record<string, any> }) => {
      const updates: any = { status, updated_at: new Date().toISOString(), ...extra };
      if (status === "resolved" || status === "closed") updates.resolution_date = orgToday();
      await updateMutation("incidents", id, updates, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["incidents"] });
      toast.success("Status updated");
    },
    onError: (e) => reportSaveError(e, { entity: "incident", verb: "update" }),
  });

  const updateField = useMutation({
    mutationFn: async ({ id, field, value }: { id: string; field: string; value: any }) => {
      await updateMutation("incidents", id, { [field]: value, updated_at: new Date().toISOString() }, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incidents"] });
      toast.success("Updated");
    },
    onError: (e) => reportSaveError(e, { entity: "incident", verb: "update" }),
  });

  // Resolving triage = telling the system which programme the incident belongs to. The database
  // router re-runs on update and computes the regulator + deadline, so this is the whole fix.
  const classifyMut = useMutation({
    mutationFn: async ({ id, program }: { id: string; program: string }) => {
      await updateMutation("incidents", id, { program }, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incidents"] });
      toast.success("Programme confirmed — the incident has been routed and its deadline calculated.");
    },
    onError: (e) => reportSaveError(e, { entity: "incident", verb: "classify", fallback: "Could not classify the incident" }),
  });

  const triageCount = (incidents ?? []).filter((i: any) => i.triage_status === "needs_triage").length;

  // "Send for approval" used to fail AFTER the click with a toast ("no workflow configured").
  // Work out up front whether it can do anything: the Approvals module has to be on, and an
  // ACTIVE workflow for entity_type 'incident' has to exist (QA 2026-09-24).
  const approvalsEnabled = isModuleEnabled("approvals");
  const { data: incidentWorkflows = 0 } = useQuery({
    queryKey: ["approval_workflows_count", "incident", tenantId],
    enabled: !!tenantId && approvalsEnabled,
    queryFn: async () => {
      const { count, error } = await dbUntyped.from("approval_workflows")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId!).eq("entity_type", "incident").eq("active", true);
      if (error) throw error;
      return count ?? 0;
    },
  });
  const approvalBlockedReason = !approvalsEnabled
    ? "the Approvals module isn't switched on for your organisation"
    : incidentWorkflows === 0
      ? "no active incident approval workflow has been set up yet"
      : null;

  return (
    <div className="space-y-4">
      {triageCount > 0 && !triageOnly && (
        <div className="rounded-md border border-destructive bg-destructive/15 p-3 text-sm">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
            <div>
              <span className="font-medium">
                {triageCount} reportable incident{triageCount === 1 ? "" : "s"} awaiting triage.
              </span>{" "}
              These have <strong>not</strong> been reported to any regulator and no deadline is running.
              Confirm the programme on each to route it.
              <Button variant="link" className="h-auto p-0 ml-1 align-baseline" onClick={() => setTriageOnly(true)}>
                Show them
              </Button>
            </div>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Select value={filterSeverity} onValueChange={setFilterSeverity}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Severity" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Severity</SelectItem>
            {SEVERITIES.map(s => <SelectItem key={s} value={s}>{humanise(s)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filterStatus} onValueChange={setFilterStatus}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            {STATUSES.map(s => <SelectItem key={s} value={s}>{humanise(s)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant={triageOnly ? "default" : "outline"}
          onClick={() => setTriageOnly(v => !v)}
          title="Reportable incidents that could not be tied to a programme. These are NOT reported to any regulator until classified."
        >
          <AlertTriangle className="h-4 w-4 mr-1" />
          Needs triage{triageCount > 0 ? ` (${triageCount})` : ""}
        </Button>
        <div className="ml-auto">
          <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setErrors({}); }}>
            <DialogTrigger asChild>
              <Button><Plus className="h-4 w-4 mr-1" />Report Incident</Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
              <DialogHeader><DialogTitle>Report Incident</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <div>
                  <Label htmlFor="incident-client">Client *</Label>
                  <Select value={form.client_id} onValueChange={v => { setForm(p => ({ ...p, client_id: v })); clearError("client_id"); }}>
                    <SelectTrigger {...fieldA11y(errors, "client_id", "incident-client")}><SelectValue placeholder="Select client" /></SelectTrigger>
                    <SelectContent emptyText="No clients yet — add a client first">{clients?.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                  </Select>
                  {errors.client_id && <p id={errorId("incident-client")} className="text-xs text-destructive mt-1">{errors.client_id}</p>}
                </div>
                <div>
                  <Label>Programme</Label>
                  <Select value={form.program || "auto"} onValueChange={v => setForm(p => ({ ...p, program: v === "auto" ? "" : v }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="auto">Detect from the participant's plan</SelectItem>
                      <SelectItem value="ndis">NDIS</SelectItem>
                      <SelectItem value="aged_care">Aged care</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground mt-1">
                    Leave on detect unless you know which programme this incident belongs to. If the participant
                    holds both an NDIS plan and an aged-care package, the incident is held for triage rather than
                    reported to the wrong regulator.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Type</Label>
                    <Select value={form.incident_type} onValueChange={v => setForm(p => ({ ...p, incident_type: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {LOCAL_INCIDENT_TYPES.map(t => (
                          <SelectItem key={t} value={t}>{humanise(t)}</SelectItem>
                        ))}
                        {categories
                          .filter(c => !form.program || c.program === form.program)
                          .map(c => (
                            <SelectItem key={`${c.program}:${c.code}`} value={c.code}>
                              {c.label} · reportable ({c.program === "aged_care" ? "SIRS" : "NDIS"})
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Severity</Label>
                    <Select value={form.severity} onValueChange={v => setForm(p => ({ ...p, severity: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{SEVERITIES.map(s => <SelectItem key={s} value={s}>{humanise(s)}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                </div>
                <div>
                  <Label htmlFor="incident-aware">When did key personnel become aware? *</Label>
                  <Input
                    type="datetime-local"
                    value={form.became_aware_at}
                    onChange={e => { setForm(p => ({ ...p, became_aware_at: e.target.value })); clearError("became_aware_at"); }}
                    {...fieldA11y(errors, "became_aware_at", "incident-aware")}
                  />
                  {errors.became_aware_at && <p id={errorId("incident-aware")} className="text-xs text-destructive mt-1">{errors.became_aware_at}</p>}
                  <p className="text-xs text-muted-foreground mt-1">
                    The statutory notification clock runs from this moment — not from when this
                    record is saved. Correct it if you're recording after the fact.
                  </p>
                </div>
                <div>
                  <Label htmlFor="incident-description">Description *</Label>
                  <Textarea value={form.description} onChange={e => { setForm(p => ({ ...p, description: e.target.value })); clearError("description"); }} rows={3} {...fieldA11y(errors, "description", "incident-description")} />
                  {errors.description && <p id={errorId("incident-description")} className="text-xs text-destructive mt-1">{errors.description}</p>}
                </div>
                <div>
                  <Label>Immediate Action Taken</Label>
                  <Textarea value={form.immediate_action_taken} onChange={e => setForm(p => ({ ...p, immediate_action_taken: e.target.value }))} rows={2} />
                </div>
                <div>
                  <Label>Reported To</Label>
                  <Input value={form.reported_to} onChange={e => setForm(p => ({ ...p, reported_to: e.target.value }))} />
                </div>
                <div className="flex items-center gap-2">
                  <Switch checked={form.follow_up_required} onCheckedChange={v => setForm(p => ({ ...p, follow_up_required: v }))} />
                  <Label>Follow-up Required</Label>
                </div>
                {form.follow_up_required && (
                  <div>
                    <Label>Follow-up Notes</Label>
                    <Textarea value={form.follow_up_notes} onChange={e => setForm(p => ({ ...p, follow_up_notes: e.target.value }))} rows={2} />
                  </div>
                )}
                <Button className="w-full" onClick={submitIncident} disabled={createMut.isPending}>
                  Submit Incident Report
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {approvalBlockedReason && (
        <p className="text-xs text-muted-foreground">
          <strong className="font-medium text-foreground">“Send for approval” is unavailable</strong> — {approvalBlockedReason}.{" "}
          {approvalsEnabled ? (
            <>Set one up under <Link to="/approvals" className="underline underline-offset-2">Approvals</Link> → Workflows.</>
          ) : (
            <>Turn it on in the <Link to="/app-store" className="underline underline-offset-2">App Store</Link>, or check your plan under <Link to="/settings/subscription" className="underline underline-offset-2">Settings → Subscription</Link>.</>
          )}{" "}
          Recording, investigating and closing incidents are unaffected.
        </p>
      )}

      {listed?.truncated && (
        <RowCapNotice>Showing the newest {LIST_MAX_ROWS.toLocaleString("en-AU")} incidents only: filter by severity or status to see older ones.</RowCapNotice>
      )}
      {isLoading ? (
        <p className="text-muted-foreground text-sm">Loading…</p>
      ) : !incidents?.length ? (
        <Card><CardContent className="py-8 text-center text-muted-foreground">No incidents reported</CardContent></Card>
      ) : (
        <div className="space-y-3">
          {incidents.map((inc: any) => {
            const isExpanded = expandedId === inc.id;
            return (
              <Card key={inc.id} className="cursor-pointer" onClick={() => setExpandedId(isExpanded ? null : inc.id)}>
                <CardHeader className="pb-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <CardTitle className="text-base flex items-center gap-2">
                      {statusIcon[inc.status]}
                      <span>{humanise(inc.incident_type)}</span>
                      <span className="text-muted-foreground font-normal">— {inc.clients?.name || "Unknown"}</span>
                    </CardTitle>
                    <div className="flex items-center gap-2">
                      <Badge className={severityColor[inc.severity]}>{humanise(inc.severity)}</Badge>
                      {inc.triage_status && triageBadge[inc.triage_status] && (
                        <Badge className={triageBadge[inc.triage_status].cls}>
                          {triageBadge[inc.triage_status].label}
                        </Badge>
                      )}
                      {inc.triage_status === "needs_triage" && (
                        <span
                          className="inline-flex items-center gap-1"
                          onClick={e => e.stopPropagation()}
                          role="presentation"
                        >
                          <Select
                            onValueChange={v => classifyMut.mutate({ id: inc.id, program: v })}
                            disabled={classifyMut.isPending}
                          >
                            <SelectTrigger className="h-7 w-[190px] text-xs">
                              <SelectValue placeholder="Confirm programme…" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="ndis">NDIS — NDIS Commission</SelectItem>
                              <SelectItem value="aged_care">Aged care — ACQSC (SIRS)</SelectItem>
                            </SelectContent>
                          </Select>
                        </span>
                      )}
                      <Badge variant="outline">{humanise(inc.status)}</Badge>
                      {inc.assigned_to && <Badge variant="secondary" className="text-xs"><UserCheck className="h-3 w-3 mr-1" />Assigned</Badge>}
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2" onClick={e => e.stopPropagation()}>
                  <p className="text-sm">{inc.description}</p>
                  {inc.immediate_action_taken && <p className="text-sm text-muted-foreground"><strong>Action:</strong> {inc.immediate_action_taken}</p>}
                  {inc.reported_to && <p className="text-xs text-muted-foreground">Reported to: {inc.reported_to}</p>}
                  {inc.follow_up_required && (
                    <div className="p-2 rounded bg-muted text-sm">
                      <strong>Follow-up needed:</strong> {inc.follow_up_notes || "No details"}
                    </div>
                  )}

                  {isExpanded && (
                    <div className="border-t pt-3 mt-3 space-y-3">
                      <div>
                        <Label className="text-xs">Assign To Manager</Label>
                        <Select
                          value={inc.assigned_to || ""}
                          onValueChange={v => updateField.mutate({ id: inc.id, field: "assigned_to", value: v })}
                        >
                          <SelectTrigger className="mt-1"><SelectValue placeholder="Select manager…" /></SelectTrigger>
                          <SelectContent>
                            {employees?.map(e => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>

                      {(inc.status === "investigating" || inc.status === "open") && (
                        <div>
                          <Label className="text-xs">Investigation Notes</Label>
                          <Textarea
                            defaultValue={inc.investigation_notes || ""}
                            rows={2}
                            onBlur={e => {
                              if (e.target.value !== (inc.investigation_notes || "")) {
                                updateField.mutate({ id: inc.id, field: "investigation_notes", value: e.target.value });
                              }
                            }}
                          />
                        </div>
                      )}

                      {inc.status === "investigating" && (
                        <div>
                          <Label className="text-xs">Resolution Notes * <span className="text-muted-foreground">(min 20 chars to resolve)</span></Label>
                          <Textarea
                            defaultValue={inc.resolution_notes || ""}
                            rows={2}
                            placeholder="Describe what was done to resolve the incident…"
                            onBlur={e => {
                              if (e.target.value !== (inc.resolution_notes || "")) {
                                updateField.mutate({ id: inc.id, field: "resolution_notes", value: e.target.value });
                              }
                            }}
                          />
                        </div>
                      )}

                      {inc.resolution_notes && inc.status === "resolved" && (
                        <div className="p-2 rounded bg-muted text-sm">
                          <strong>Resolution:</strong> {inc.resolution_notes}
                        </div>
                      )}

                      {inc.employees?.full_name && (
                        <p className="text-xs text-muted-foreground">Assigned to: {inc.employees.full_name}</p>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2">
                    <span className="text-xs text-muted-foreground">{format(new Date(inc.created_at), "dd MMM yyyy HH:mm")}</span>
                    <div className="flex gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={isPrinting}
                        title="Print incident report (signed copy, logs to print_jobs)"
                        onClick={() => print("incident_report", inc.id)}
                      >
                        <Printer className="h-3.5 w-3.5 mr-1" />
                        Print
                      </Button>
                      {(inc.status === "open" || inc.status === "investigating") && (
                        <span
                          title={approvalBlockedReason
                            ? `Unavailable — ${approvalBlockedReason}. See the note above the list.`
                            : "Route this incident through the approval workflow"}
                          className="inline-flex"
                        >
                          <Button size="sm" variant="outline" disabled={!!approvalBlockedReason} onClick={async () => {
                            const id = await startApproval("incident", inc.id, `Incident: ${humanise(inc.incident_type, "report")}${inc.description ? " — " + String(inc.description).slice(0, 60) : ""}`);
                            if (id) toast.success("Sent for approval — track it in Approvals → My approvals");
                            // The pre-flight check above normally prevents this; it can still fire if
                            // the workflow was switched off in another tab.
                            else toast.info("No incident approval workflow configured — set one in Approvals → Workflows");
                          }}>
                            <Shield className="h-3.5 w-3.5 mr-1" /> Send for approval
                          </Button>
                        </span>
                      )}
                      {inc.status === "open" && (
                        <Button size="sm" variant="outline" onClick={() => updateStatus.mutate({ id: inc.id, status: "investigating" })}>
                          Investigate
                        </Button>
                      )}
                      {inc.status === "investigating" && (() => {
                        // Say WHY resolve is not available instead of a silently disabled button.
                        const missing = [
                          !inc.assigned_to ? "assign an investigator" : null,
                          (inc.resolution_notes || "").trim().length < 20 ? "add resolution notes (20+ characters, saved when you leave the field)" : null,
                        ].filter(Boolean);
                        const reason = missing.length ? `To resolve: ${missing.join(" and ")}.` : "";
                        return (
                          <span className="inline-flex flex-col items-start gap-1">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={missing.length > 0}
                              title={reason || "Mark this incident resolved"}
                              onClick={() => updateStatus.mutate({
                                id: inc.id,
                                status: "resolved",
                                extra: { resolution_notes: inc.resolution_notes },
                              })}
                            >
                              Resolve
                            </Button>
                            {reason && <span className="text-[11px] text-muted-foreground max-w-[220px]">{reason}</span>}
                          </span>
                        );
                      })()}
                      {inc.status === "resolved" && (
                        <Button size="sm" variant="outline" onClick={() => updateStatus.mutate({ id: inc.id, status: "closed" })}>
                          Close
                        </Button>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
