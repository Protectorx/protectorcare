import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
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
import { Plus, AlertTriangle, Shield, Clock, CheckCircle, UserCheck, Printer } from "lucide-react";
import { insertMutation, updateMutation } from "@/lib/migrate-mutation";
import { format } from "date-fns";
import { dbUntyped } from "@/integrations/supabase/db";
import { usePrintDocument } from "@/hooks/use-print-document";
import { startApproval } from "@/lib/approval-engine";

// Shared across NDIS + aged care. Includes the reportable types that drive regulator routing
// (NDIS Commission / SIRS via route_incident_to_regulator) — SIRS aged-care types are the last row.
const INCIDENT_TYPES = [
  "fall", "behaviour", "medication_error", "injury", "serious_injury", "near_miss",
  "abuse", "neglect", "assault", "sexual_misconduct", "restrictive_practice",
  "unauthorised_use_of_restraint", "property_damage",
  "unexpected_death", "unexplained_absence", "psychological_abuse", "financial_abuse", "death", "other",
];
const SEVERITIES = ["low", "medium", "high", "critical"];
const STATUSES = ["open", "investigating", "resolved", "closed"];

const severityColor: Record<string, string> = {
  low: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  medium: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200",
  high: "bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200",
  critical: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
};

const statusIcon: Record<string, React.ReactNode> = {
  open: <AlertTriangle className="h-3.5 w-3.5" />,
  investigating: <Clock className="h-3.5 w-3.5" />,
  resolved: <CheckCircle className="h-3.5 w-3.5" />,
  closed: <Shield className="h-3.5 w-3.5" />,
};

export default function IncidentsTab() {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const { print, isPrinting } = usePrintDocument();
  const [open, setOpen] = useState(false);
  const [filterSeverity, setFilterSeverity] = useState("all");
  const [filterStatus, setFilterStatus] = useState("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [form, setForm] = useState({
    client_id: "",
    incident_type: "other",
    severity: "low",
    description: "",
    immediate_action_taken: "",
    reported_to: "",
    follow_up_required: false,
    follow_up_notes: "",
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

  const { data: incidents, isLoading } = useQuery({
    queryKey: ["incidents", filterSeverity, filterStatus],
    queryFn: async () => {
      let q = dbUntyped.from("incidents").select("*, clients(name), employees!incidents_assigned_to_fkey(full_name)").order("created_at", { ascending: false });
      if (filterSeverity !== "all") q = q.eq("severity", filterSeverity);
      if (filterStatus !== "all") q = q.eq("status", filterStatus);
      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    },
  });

  const createMut = useMutation({
    mutationFn: async () => {
      const inserted = await insertMutation<any>("incidents", {
        tenant_id: tenantId!,
        ...form,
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
      setForm({ client_id: "", incident_type: "other", severity: "low", description: "", immediate_action_taken: "", reported_to: "", follow_up_required: false, follow_up_notes: "" });
      toast.success("Incident reported");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const updateStatus = useMutation({
    mutationFn: async ({ id, status, extra }: { id: string; status: string; extra?: Record<string, any> }) => {
      const updates: any = { status, updated_at: new Date().toISOString(), ...extra };
      if (status === "resolved" || status === "closed") updates.resolution_date = new Date().toISOString().split("T")[0];
      await updateMutation("incidents", id, updates, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ["incidents"] });
      toast.success("Status updated");
    },
    onError: (e: any) => toast.error(e.message),
  });

  const updateField = useMutation({
    mutationFn: async ({ id, field, value }: { id: string; field: string; value: any }) => {
      await updateMutation("incidents", id, { [field]: value, updated_at: new Date().toISOString() }, { tenantId: tenantId!, userId: user?.id });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["incidents"] });
      toast.success("Updated");
    },
    onError: (e: any) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={filterSeverity} onValueChange={setFilterSeverity}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Severity" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Severity</SelectItem>
            {SEVERITIES.map(s => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={filterStatus} onValueChange={setFilterStatus}>
          <SelectTrigger className="w-[140px]"><SelectValue placeholder="Status" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            {STATUSES.map(s => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="ml-auto">
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button><Plus className="h-4 w-4 mr-1" />Report Incident</Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
              <DialogHeader><DialogTitle>Report Incident</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <div>
                  <Label>Client *</Label>
                  <Select value={form.client_id} onValueChange={v => setForm(p => ({ ...p, client_id: v }))}>
                    <SelectTrigger><SelectValue placeholder="Select client" /></SelectTrigger>
                    <SelectContent>{clients?.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Type</Label>
                    <Select value={form.incident_type} onValueChange={v => setForm(p => ({ ...p, incident_type: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{INCIDENT_TYPES.map(t => <SelectItem key={t} value={t} className="capitalize">{t.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Severity</Label>
                    <Select value={form.severity} onValueChange={v => setForm(p => ({ ...p, severity: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{SEVERITIES.map(s => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                </div>
                <div>
                  <Label>Description *</Label>
                  <Textarea value={form.description} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} rows={3} />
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
                <Button className="w-full" onClick={() => createMut.mutate()} disabled={!form.client_id || !form.description || createMut.isPending}>
                  Submit Incident Report
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      </div>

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
                      <span className="capitalize">{inc.incident_type.replace(/_/g, " ")}</span>
                      <span className="text-muted-foreground font-normal">— {inc.clients?.name || "Unknown"}</span>
                    </CardTitle>
                    <div className="flex items-center gap-2">
                      <Badge className={severityColor[inc.severity]}>{inc.severity}</Badge>
                      <Badge variant="outline" className="capitalize">{inc.status}</Badge>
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
                        <Button size="sm" variant="outline" title="Route this incident through the approval workflow" onClick={async () => {
                          const id = await startApproval("incident", inc.id, `Incident: ${inc.incident_type || "report"}${inc.description ? " — " + String(inc.description).slice(0, 60) : ""}`);
                          if (id) toast.success("Sent for approval — track it in Approvals → My approvals");
                          else toast.info("No incident approval workflow configured — set one in Approvals → Workflows");
                        }}>
                          <Shield className="h-3.5 w-3.5 mr-1" /> Send for approval
                        </Button>
                      )}
                      {inc.status === "open" && (
                        <Button size="sm" variant="outline" onClick={() => updateStatus.mutate({ id: inc.id, status: "investigating" })}>
                          Investigate
                        </Button>
                      )}
                      {inc.status === "investigating" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!inc.assigned_to || !inc.resolution_notes || (inc.resolution_notes || "").trim().length < 20}
                          onClick={() => updateStatus.mutate({
                            id: inc.id,
                            status: "resolved",
                            extra: { resolution_notes: inc.resolution_notes },
                          })}
                        >
                          Resolve
                        </Button>
                      )}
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
