import { useState, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { Shield, CheckCircle2, XCircle, MinusCircle, Eye, Loader2, AlertTriangle } from "lucide-react";
import { logAuditAction } from "@/lib/audit-log";
import { dbUntyped } from "@/integrations/supabase/db";
import { fetchShiftInvoiceMap, invoiceDisplayNumber, WEEKLY_SOURCE } from "@/lib/billing-week";

const VAGUE_REGEX = /^(ok|fine|all good|no issue|good|all fine|nothing|no issues|went well|n\/a|na|nil|none|no problems)$/i;

const AUDIT_SECTIONS = [
  { key: "arrival_baseline", label: "Arrival & Baseline", description: "Check-in, client condition assessment, risk identification" },
  { key: "service_delivery", label: "Service Delivery", description: "Tasks completed, service types, duration accuracy" },
  { key: "progress_notes", label: "Progress Notes", description: "Quality, specificity, objectivity, minimum length" },
  { key: "compliance_checklist", label: "Compliance Checklist", description: "All mandatory items completed with evidence" },
  { key: "incident_reporting", label: "Incident Reporting", description: "Incidents logged, categorized, descriptions adequate" },
  { key: "exit_handover", label: "Exit & Handover", description: "End condition, handover notes, tasks summary" },
  { key: "digital_signoff", label: "Digital Sign-Off", description: "Worker signature, attestation, timestamp" },
  { key: "attendance", label: "Attendance (Check-in/out)", description: "GPS verification, time accuracy, duration variance" },
  { key: "sla_compliance", label: "SLA Compliance", description: "Shift notes submitted within 2-hour SLA window" },
  { key: "invoicing_linkage", label: "Invoicing Linkage", description: "Invoice generated, amounts correct, linked to shift" },
] as const;

type ComplianceStatus = "compliant" | "non_compliant" | "not_applicable";

interface SectionReview {
  compliance_status: ComplianceStatus | "";
  auditor_notes: string;
}

interface Props {
  shiftId: string;
  tenantId: string;
  auditorUserId: string;
  assignmentId: string;
  onComplete: () => void;
}

export function AuditorShiftReview({ shiftId, tenantId, auditorUserId, assignmentId, onComplete }: Props) {
  const [sections, setSections] = useState<Record<string, SectionReview>>(
    Object.fromEntries(AUDIT_SECTIONS.map(s => [s.key, { compliance_status: "", auditor_notes: "" }]))
  );
  const [globalNotes, setGlobalNotes] = useState("");
  const [followUpRequired, setFollowUpRequired] = useState(false);
  const [followUpDate, setFollowUpDate] = useState("");

  // Fetch shift data (read-only)
  const { data: shift, isLoading: shiftLoading } = useQuery({
    queryKey: ["auditor-shift-detail", shiftId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("client_shifts")
        .select("*, clients(name, email, phone), employees(full_name, email)")
        .eq("id", shiftId)
        .single();
      if (error) throw error;
      return data;
    },
  });

  // Fetch attendance for the shift
  const { data: attendance } = useQuery({
    queryKey: ["auditor-shift-attendance", shiftId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("client_attendance")
        .select("*")
        .eq("shift_id", shiftId)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  // Fetch incidents for the shift
  const { data: shiftIncidents } = useQuery({
    queryKey: ["auditor-shift-incidents", shiftId, tenantId],
    queryFn: async () => {
      const { data, error } = await (dbUntyped
        .from("incidents"))
        .select("*")
        .eq("tenant_id", tenantId)
        .eq("shift_id", shiftId);
      if (error) throw error;
      return data || [];
    },
  });

  // The invoice this shift is billed on (its participant's weekly invoice, or a legacy per-shift one)
  const { data: linkedInvoices, error: linkedInvoicesError } = useQuery({
    queryKey: ["auditor-shift-invoices", shiftId, tenantId],
    queryFn: async () => {
      const map = await fetchShiftInvoiceMap(tenantId, [shiftId]);
      return [...map.values()].map((r) => ({
        id: r.invoice_id, invoice_number: invoiceDisplayNumber(r), total: r.total, status: r.status,
        weekly: r.source_type === WEEKLY_SOURCE,
      }));
    },
  });

  const updateSection = (key: string, field: keyof SectionReview, value: string) => {
    setSections(prev => ({ ...prev, [key]: { ...prev[key], [field]: value } }));
  };

  // Validation
  const allSectionsMarked = AUDIT_SECTIONS.every(s => sections[s.key].compliance_status !== "");
  const nonCompliantMissingNotes = AUDIT_SECTIONS.some(s => {
    const sec = sections[s.key];
    return sec.compliance_status === "non_compliant" && (!sec.auditor_notes || sec.auditor_notes.trim().length < 20);
  });
  const vagueNotes = AUDIT_SECTIONS.some(s => {
    const sec = sections[s.key];
    return sec.compliance_status === "non_compliant" && VAGUE_REGEX.test(sec.auditor_notes.trim());
  });
  const globalNotesValid = globalNotes.trim().length >= 100;
  const canSubmit = allSectionsMarked && !nonCompliantMissingNotes && !vagueNotes && globalNotesValid;

  // Compute result
  const hasNonCompliant = AUDIT_SECTIONS.some(s => sections[s.key].compliance_status === "non_compliant");
  const computedResult = hasNonCompliant ? "fail" : "pass";

  // Build section summary
  const sectionSummary = Object.fromEntries(
    AUDIT_SECTIONS.map(s => [s.key, {
      status: sections[s.key].compliance_status,
      notes: sections[s.key].auditor_notes || null,
    }])
  );

  const submitAudit = useMutation({
    mutationFn: async () => {
      // 1. Insert audit result
      const { data: result, error: resultErr } = await supabase
        .from("audit_results")
        .insert({
          tenant_id: tenantId,
          auditor_user_id: auditorUserId,
          shift_id: shiftId,
          result: computedResult,
          notes: globalNotes.trim(),
          follow_up_required: followUpRequired,
          follow_up_date: followUpDate || null,
          section_summary: sectionSummary,
        } as any)
        .select("id")
        .single();
      if (resultErr) throw resultErr;
      // 2. Insert section reviews
      const sectionInserts = AUDIT_SECTIONS.map(s => ({
        audit_result_id: result.id,
        section_name: s.key,
        compliance_status: sections[s.key].compliance_status,
        auditor_notes: sections[s.key].auditor_notes || null,
        created_by: auditorUserId,
      }));

      const { error: secErr } = await supabase
        .from("audit_section_reviews")
        .insert(sectionInserts as any);
      if (secErr) throw secErr;
      // NOTE: We intentionally do NOT complete the auditor_assignments row here.
      // The assignment covers the whole engagement (many shifts); the portal
      // only loads status='active' assignments, so completing it per-shift would
      // lock the auditor out after auditing a single shift. Completing the
      // engagement is a separate, explicit action.

      // 3. Notify managers + admins immediately (auditor is read-only, so this
      //    goes through a SECURITY DEFINER RPC that pushes an in-app notification
      //    to every manager/admin in the tenant). Best-effort.
      try {
        await supabase.rpc("notify_managers_of_audit" as any, { _audit_result_id: result.id });
      } catch (e) {
        console.warn("audit completion notify failed", e);
      }

      // 4. Audit log
      logAuditAction(tenantId, auditorUserId, "audit_completed", "audit_result", result.id, null, {
        result: computedResult,
        shift_id: shiftId,
        follow_up_required: followUpRequired,
      });

      return result;
    },
    onSuccess: () => {
      toast.success(`Shift audit recorded — ${computedResult === "pass" ? "PASSED" : "FAILED"} — manager & admin notified`);
      onComplete();
    },
    onError: (err: any) => {
      toast.error(`Audit submission failed: ${err.message}`);
    },
  });

  if (shiftLoading) {
    return <div className="flex justify-center p-8"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  }

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Shift overview (read-only) */}
      <Card className="border-primary/30">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2"><Eye className="h-4 w-4" /> Shift Overview (Read-Only)</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-2 md:grid-cols-3 gap-4 text-sm">
          <div><span className="text-muted-foreground">Date:</span> {(shift as any)?.shift_date}</div>
          <div><span className="text-muted-foreground">Time:</span> {(shift as any)?.start_time} – {(shift as any)?.end_time}</div>
          <div><span className="text-muted-foreground">Client:</span> {(shift as any)?.clients?.name || "—"}</div>
          <div><span className="text-muted-foreground">Worker:</span> {(shift as any)?.employees?.full_name || "—"}</div>
          <div><span className="text-muted-foreground">Status:</span> <Badge variant="secondary">{(shift as any)?.status}</Badge></div>
          <div><span className="text-muted-foreground">Compliance:</span> <Badge variant={(shift as any)?.compliance_status === "completed" ? "default" : "destructive"}>{(shift as any)?.compliance_status || "draft"}</Badge></div>
          {attendance && (
            <>
              <div><span className="text-muted-foreground">Check-in:</span> {new Date(attendance.check_in).toLocaleString()}</div>
              <div><span className="text-muted-foreground">Check-out:</span> {attendance.check_out ? new Date(attendance.check_out).toLocaleString() : "—"}</div>
              <div><span className="text-muted-foreground">Worked:</span> {attendance.worked_hours || "—"}h</div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Incidents */}
      {shiftIncidents && shiftIncidents.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-destructive" /> Incidents ({shiftIncidents.length})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {shiftIncidents.map((inc: any) => (
              <div key={inc.id} className="p-2 border rounded-md text-xs">
                <span className="font-medium">{inc.title}</span> — <Badge variant={inc.status === "resolved" ? "default" : "destructive"}>{inc.status}</Badge>
                <p className="text-muted-foreground mt-1">{inc.description?.slice(0, 150)}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Invoices */}
      {linkedInvoicesError && (
        <p className="text-xs text-destructive">Couldn't load the invoice for this shift: {(linkedInvoicesError as Error).message}</p>
      )}
      {linkedInvoices && linkedInvoices.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Linked Invoices</CardTitle>
          </CardHeader>
          <CardContent>
            {linkedInvoices.map((inv: any) => (
              <div key={inv.id} className="text-xs p-2 border rounded-md flex justify-between">
                <span>{inv.invoice_number}{inv.weekly ? " (weekly invoice)" : ""}</span>
                <span>${inv.total}</span>
                <Badge variant={inv.status === "paid" ? "default" : "secondary"}>{inv.status}</Badge>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Section-by-section review */}
      <h2 className="text-lg font-bold flex items-center gap-2 pt-4">
        <ClipboardCheck className="h-5 w-5 text-primary" /> Section-by-Section Review
      </h2>

      {AUDIT_SECTIONS.map(section => {
        const sec = sections[section.key];
        const isNonCompliant = sec.compliance_status === "non_compliant";
        const notesMissing = isNonCompliant && (!sec.auditor_notes || sec.auditor_notes.trim().length < 20);
        const isVague = isNonCompliant && VAGUE_REGEX.test(sec.auditor_notes.trim());

        return (
          <Card key={section.key} className={
            sec.compliance_status === "compliant" ? "border-primary/30" :
            sec.compliance_status === "non_compliant" ? "border-destructive/30" :
            sec.compliance_status === "not_applicable" ? "border-muted" : ""
          }>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">{section.label}</CardTitle>
              <CardDescription className="text-xs">{section.description}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant={sec.compliance_status === "compliant" ? "default" : "outline"}
                  className={sec.compliance_status === "compliant" ? "bg-primary" : ""}
                  onClick={() => updateSection(section.key, "compliance_status", "compliant")}
                >
                  <CheckCircle2 className="h-3 w-3 mr-1" /> Compliant
                </Button>
                <Button
                  size="sm"
                  variant={sec.compliance_status === "non_compliant" ? "destructive" : "outline"}
                  onClick={() => updateSection(section.key, "compliance_status", "non_compliant")}
                >
                  <XCircle className="h-3 w-3 mr-1" /> Non-Compliant
                </Button>
                <Button
                  size="sm"
                  variant={sec.compliance_status === "not_applicable" ? "secondary" : "outline"}
                  onClick={() => updateSection(section.key, "compliance_status", "not_applicable")}
                >
                  <MinusCircle className="h-3 w-3 mr-1" /> N/A
                </Button>
              </div>

              {isNonCompliant && (
                <div className="space-y-1">
                  <Label className="text-xs font-medium text-destructive">Auditor Notes (required, min 20 chars)</Label>
                  <Textarea
                    value={sec.auditor_notes}
                    onChange={e => updateSection(section.key, "auditor_notes", e.target.value)}
                    placeholder="Describe the non-compliance finding in detail…"
                    rows={3}
                    className="border-destructive/50"
                  />
                  {notesMissing && <p className="text-xs text-destructive">Notes must be at least 20 characters</p>}
                  {isVague && <p className="text-xs text-destructive">Notes are too vague — provide specific findings</p>}
                </div>
              )}

              {sec.compliance_status === "compliant" && (
                <Textarea
                  value={sec.auditor_notes}
                  onChange={e => updateSection(section.key, "auditor_notes", e.target.value)}
                  placeholder="Optional notes…"
                  rows={2}
                  className="border-primary/20"
                />
              )}
            </CardContent>
          </Card>
        );
      })}

      {/* Global notes & submission */}
      <Card className="border-2 border-primary/50">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Audit Summary & Result</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label className="text-sm font-medium">Overall Audit Notes (min 100 characters) *</Label>
            <Textarea
              value={globalNotes}
              onChange={e => setGlobalNotes(e.target.value)}
              placeholder="Comprehensive summary of audit findings, observations, and recommendations…"
              rows={5}
            />
            <p className="text-xs text-muted-foreground mt-1">{globalNotes.trim().length}/100 characters</p>
          </div>

          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={followUpRequired} onCheckedChange={v => setFollowUpRequired(!!v)} />
            Follow-up audit required
          </label>

          {followUpRequired && (
            <div>
              <Label className="text-sm">Follow-up Date</Label>
              <Input type="date" value={followUpDate} onChange={e => setFollowUpDate(e.target.value)} className="w-48" />
            </div>
          )}

          {/* Result preview */}
          <div className={`p-4 rounded-md border ${computedResult === "pass" ? "bg-primary/5 border-primary/30" : "bg-destructive/5 border-destructive/30"}`}>
            <p className="text-sm font-bold flex items-center gap-2">
              {computedResult === "pass"
                ? <><CheckCircle2 className="h-5 w-5 text-primary" /> Audit Result: PASS</>
                : <><XCircle className="h-5 w-5 text-destructive" /> Audit Result: FAIL</>}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {computedResult === "fail"
                ? "One or more sections are non-compliant."
                : "All reviewed sections are compliant."}
            </p>
          </div>

          {!canSubmit && (
            <div className="bg-destructive/10 border border-destructive/30 rounded-md p-3 space-y-1">
              {!allSectionsMarked && <p className="text-xs text-destructive">• All sections must be reviewed</p>}
              {nonCompliantMissingNotes && <p className="text-xs text-destructive">• Non-compliant sections require notes (min 20 chars)</p>}
              {vagueNotes && <p className="text-xs text-destructive">• Remove vague notes (e.g. "ok", "fine", "all good")</p>}
              {!globalNotesValid && <p className="text-xs text-destructive">• Overall notes must be at least 100 characters</p>}
            </div>
          )}

          <Button
            onClick={() => submitAudit.mutate()}
            disabled={!canSubmit || submitAudit.isPending}
            className="w-full"
            variant={computedResult === "pass" ? "default" : "destructive"}
          >
            {submitAudit.isPending ? "Submitting…" : `Submit Audit — ${computedResult.toUpperCase()}`}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

function ClipboardCheck(props: any) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>
    </svg>
  );
}
