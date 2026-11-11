import { useState, useMemo } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  Shield, AlertTriangle, CheckCircle2, XCircle, FileText, Clock, Eye,
  BarChart3, ClipboardCheck, Loader2, Search, Filter, Download, Users, LogOut, ListChecks, Gavel, ScrollText,
} from "lucide-react";
import { AuditorEmployeesTab } from "@/components/auditor/AuditorEmployeesTab";
import { AuditorSectionsTab, AuditorResultPanel, AuditNoteButton } from "@/components/auditor/AuditorNotes";
import { AuditorAuditLogTab } from "@/components/auditor/AuditorAuditLogTab";
import { AuditorParticipantsTab } from "@/components/auditor/AuditorParticipantsTab";
import { exportAuditorCsv, exportAuditorText } from "@/components/auditor/auditor-export";
import { AuditorEvidenceTab } from "@/components/auditor/AuditorEvidenceTab";
import { auditorComplianceScore } from "@/lib/audit-evidence";
import { AuditorIncidentsTab } from "@/components/auditor/AuditorIncidentsTab";
import { QueryError } from "@/components/QueryError";
import { dbRpc } from "@/integrations/supabase/db";

// Whole-tenant figures computed by the server (auditor_dashboard_summary) — never from the
// Shifts tab's filtered, 200-row page.
type DashboardSummary = {
  total_shifts: number; completed_shifts: number; compliant_shifts: number; non_compliant_completed: number;
  late_records: number; failed_syncs: number; first_shift: string | null; last_shift: string | null;
  incidents: { open: number; resolved: number; reportable: number; notification_overdue: number };
  overrides: number; open_escalations: number; computed_at: string; tenant_name: string | null;
};

function auditHistoryLines(audits: any[], assignment: any): string[] {
  return [
    "PROTECTORCARE COMPLIANCE AUDIT REPORT",
    `Assignment date: ${new Date(assignment.assigned_at).toLocaleDateString("en-AU")}`,
    `Total audits: ${audits.length}`,
    `Pass: ${audits.filter(a => a.result === "pass").length}  |  Fail: ${audits.filter(a => a.result !== "pass").length}`,
    "",
    ...audits.flatMap((a, i) => [
      `--- Audit #${i + 1} ---`,
      `Result: ${a.result?.toUpperCase()}`,
      `Date: ${new Date(a.completed_at).toLocaleDateString("en-AU")}`,
      `Follow-up: ${a.follow_up_required ? "YES" + (a.follow_up_date ? " — " + a.follow_up_date : "") : "No"}`,
      `Notes: ${a.notes || "—"}`,
      "",
    ]),
  ];
}
import { logAuditAction } from "@/lib/audit-log";
import { AuditorShiftReview } from "@/components/auditor/AuditorShiftReview";
import { ModuleHeader } from "@/components/ModuleHeader";

const VAGUE_REGEX = /^(ok|fine|all good|no issue|good|all fine|nothing|no issues|went well|n\/a|na|nil|none)$/i;

/** auditor_begin_session's refusal for a login that holds another role (code before any ":"). */
function isNotDedicatedAuditorLogin(err: unknown): boolean {
  const m = (err as { message?: unknown } | null)?.message;
  return typeof m === "string" && m.split(":")[0].trim() === "auditor_login_not_dedicated";
}

export default function AuditorPortal() {
  const { user, signOut, isLoading: authLoading } = useAuth();
  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!user) {
    return <AuditorRedirect />;
  }
  return <AuditorPortalAuthed user={user} signOut={signOut} />;
}

function AuditorRedirect() {
  return <Navigate to="/login?next=/auditor" replace />;
}

function AuditorPortalAuthed({ user, signOut }: { user: any; signOut: () => Promise<void> }) {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("dashboard");
  const [selectedShiftId, setSelectedShiftId] = useState<string | null>(null);
  const [dateFilter, setDateFilter] = useState("");
  const [clientFilter, setClientFilter] = useState("");
  const [workerFilter, setWorkerFilter] = useState("");

  // Fetch active auditor assignment. auditor_begin_session() stamps first sign-in
  // and enforces the 48h-from-first-signin window (auto-expiring past it). A refusal is rendered by this
  // page (never as the "No Active Audit Assignment" empty state), so it skips the app-wide toast.
  const {
    data: assignment, isLoading: assignmentLoading, isError: assignmentFailed, error: assignmentErr,
    refetch: refetchAssignment, isFetching: assignmentFetching,
  } = useQuery({
    queryKey: ["auditor-assignment", user?.id],
    queryFn: async () => {
      const { data: sess, error } = await supabase.rpc("auditor_begin_session" as any);
      if (error) throw error;
      const s: any = Array.isArray(sess) ? sess[0] : sess;
      // A finished audit (completed/revoked) returns expired=true with a null assignment_id — show the
      // "access ended" screen. Check expired BEFORE the null-id guard so it isn't misread as "no assignment".
      if (s?.expired) return { __expired: true } as any;
      if (!s?.assignment_id) return null;                    // never an auditor / no assignment
      // The tenant switched the Auditor Portal module (or Compliance Docs) off: the server has not
      // stamped the tenant, so nothing is readable until it is switched back on.
      if (s.module_enabled === false) return { __moduleDisabled: true } as any;
      const { data, error: error2 } = await supabase
        .from("auditor_assignments").select("*").eq("id", s.assignment_id).maybeSingle();
      if (error2) throw error2;
      if (!data) return { __expired: true } as any;
      return { ...data, effective_expires_at: s.effective_expires_at };
    },
    enabled: !!user?.id,
    refetchInterval: 60_000, // re-check the window each minute
    meta: { errorInline: true },
  });

  const tenantId = assignment?.tenant_id;

  // Dashboard stats
  const { data: shifts, isError: shiftsError, error: shiftsErr, refetch: refetchShifts, isFetching: shiftsFetching } = useQuery({
    queryKey: ["auditor-shifts", tenantId, dateFilter, clientFilter, workerFilter],
    queryFn: async () => {
      let q = supabase
        .from("client_shifts")
        .select("*, clients(name), employees(full_name)")
        .eq("tenant_id", tenantId!)
        .order("shift_date", { ascending: false })
        .limit(200);
      if (dateFilter) q = q.gte("shift_date", dateFilter);
      const { data, error } = await q;
      if (error) throw error;
      // Filter by client/worker name client-side. A PostgREST .ilike on an
      // embedded resource (clients.name) does NOT filter the parent shift rows
      // (it only nulls the embed), so the client filter never worked server-side.
      return (data || []).filter((s: any) => {
        if (clientFilter && !(s as any).clients?.name?.toLowerCase().includes(clientFilter.toLowerCase())) return false;
        if (workerFilter && !(s as any).employees?.full_name?.toLowerCase().includes(workerFilter.toLowerCase())) return false;
        return true;
      });
    },
    enabled: !!tenantId,
  });

  const { data: overrides, isError: overridesError } = useQuery({
    queryKey: ["auditor-overrides", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("compliance_overrides")
        .select("*")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  const { data: escalations, isError: escalationsError } = useQuery({
    queryKey: ["auditor-escalations", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("system_escalations")
        .select("*")
        .eq("tenant_id", tenantId!)
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId,
  });

  const { data: existingAudits, isError: auditsError, error: auditsErr, refetch: refetchAudits, isFetching: auditsFetching } = useQuery({
    queryKey: ["auditor-existing-results", tenantId, user?.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("audit_results")
        .select("*")
        .eq("tenant_id", tenantId!)
        .eq("auditor_user_id", user!.id)
        .order("completed_at", { ascending: false });
      if (error) throw error;
      return data || [];
    },
    enabled: !!tenantId && !!user?.id,
  });


  // Log view actions
  const logView = (entityType: string, entityId: string) => {
    if (tenantId && user?.id) {
      logAuditAction(tenantId, user.id, "auditor_viewed", entityType, entityId, null, {
        source: "auditor_portal",
      });
    }
  };

  const { data: summary, error: summaryErr, refetch: refetchSummary, isFetching: summaryFetching } = useQuery({
    queryKey: ["auditor-dashboard-summary", tenantId],
    queryFn: async () => {
      const { data, error } = await dbRpc<DashboardSummary>("auditor_dashboard_summary");
      if (error) throw new Error(error.message);
      return data!;
    },
    enabled: !!tenantId,
    meta: { errorInline: true },
  });
  const stats = useMemo(() => {
    if (!summary) return null;
    return { ...summary, complianceScore: auditorComplianceScore(summary) };
  }, [summary]);

  // assignmentFailed counts here for a failed background re-check while an assignment is already on screen.
  const hasLoadError = assignmentFailed || shiftsError || overridesError || escalationsError || auditsError || !!summaryErr;

  if (assignmentLoading) {
    return (
      <div className="flex items-center justify-center h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  // An auditor login is a dedicated, read-only account (20261029130000_two_person_identity):
  // auditor_begin_session refuses a login that also holds another role. Say so plainly.
  if (assignmentFailed && isNotDedicatedAuditorLogin(assignmentErr)) {
    return (
      <div role="alert" className="flex flex-col items-center justify-center h-[60vh] text-center p-8">
        <AlertTriangle className="h-16 w-16 text-destructive mb-4" />
        <h2 className="text-xl font-bold mb-2">This login can&apos;t be used for auditing</h2>
        <p className="text-muted-foreground max-w-md mb-4">
          This login also holds another role (staff or admin access), so it can&apos;t open the Auditor Portal.
          Auditor logins are dedicated, read-only accounts. Sign out and sign in with your dedicated auditor
          login, or ask Protector &amp; Care to issue one.
        </p>
        <Button variant="outline" onClick={() => signOut()}>
          <LogOut className="h-4 w-4 mr-1" />Sign out
        </Button>
      </div>
    );
  }

  // Any other failure to start the session (a server refusal, the network, the assignment read) is an
  // error, never "No Active Audit Assignment". A failed background re-check with an assignment already
  // on screen keeps the page and shows the load-error banner instead.
  if (assignmentFailed && !assignment) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 h-[60vh] p-8">
        <div className="w-full max-w-md">
          <QueryError
            what="your audit assignment"
            error={assignmentErr}
            onRetry={() => void refetchAssignment()}
            retrying={assignmentFetching}
          />
        </div>
        <Button variant="outline" onClick={() => signOut()}>
          <LogOut className="h-4 w-4 mr-1" />Sign out
        </Button>
      </div>
    );
  }

  if ((assignment as any)?.__expired) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] text-center p-8">
        <CheckCircle2 className="h-16 w-16 text-muted-foreground mb-4" />
        <h2 className="text-xl font-bold mb-2">Audit access ended</h2>
        <p className="text-muted-foreground max-w-md mb-4">
          This audit has been completed and confirmed by Protector & Care (or access was revoked). Your
          read-only access has ended. If you need to conduct another audit, Protector & Care will issue a
          new login.
        </p>
        <Button variant="outline" onClick={() => signOut()}>
          <LogOut className="h-4 w-4 mr-1" />Sign out
        </Button>
      </div>
    );
  }

  if ((assignment as any)?.__moduleDisabled) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] text-center p-8">
        <Shield className="h-16 w-16 text-muted-foreground mb-4" />
        <h2 className="text-xl font-bold mb-2">Auditor Portal is switched off</h2>
        <p className="text-muted-foreground max-w-md mb-4">
          The organisation you are auditing has not enabled the Auditor Portal module (it requires Compliance
          Docs). Your assignment is still open, but no records can be viewed until their admin switches it on.
        </p>
        <Button variant="outline" onClick={() => signOut()}>
          <LogOut className="h-4 w-4 mr-1" />Sign out
        </Button>
      </div>
    );
  }

  const locked = (assignment as any)?.status === "result_submitted";

  const exportShifts = async () => {
    const rows = (shifts || []).map((s: any) => [
      s.shift_date, s.start_time ?? "", s.end_time ?? "", s.clients?.name ?? "", s.employees?.full_name ?? "",
      s.status ?? "", s.compliance_status ?? "draft", s.sync_status ?? "pending",
    ]);
    try {
      await exportAuditorCsv("shifts", "shift-review", ["Date", "Start", "End", "Client", "Worker", "Status", "Compliance", "Sync"], rows);
      toast.success("Export prepared — watermarked and recorded in the audit log");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    }
  };

  const exportHistory = async () => {
    try {
      await exportAuditorText("audit_history", "audit-report", auditHistoryLines(existingAudits || [], assignment), existingAudits?.length ?? 0);
      toast.success("Export prepared — watermarked and recorded in the audit log");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    }
  };

  if (!assignment) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] text-center p-8">
        <Shield className="h-16 w-16 text-muted-foreground mb-4" />
        <h2 className="text-xl font-bold mb-2">No Active Audit Assignment</h2>
        <p className="text-muted-foreground max-w-md mb-4">
          You do not have an active audit assignment. Contact a platform administrator to be assigned.
        </p>
        <Button variant="outline" onClick={() => signOut()}>
          <LogOut className="h-4 w-4 mr-1" />Sign out
        </Button>
      </div>
    );
  }

  if (selectedShiftId) {
    return (
      <>
        <Helmet><title>Shift Audit Review | ProtectorCare</title></Helmet>
        {/* READ-ONLY banner */}
        <div className="bg-destructive/10 border-b border-destructive/30 px-4 py-2 flex items-center gap-2 text-sm font-semibold text-destructive">
          <Eye className="h-4 w-4" /> TIER 1 — AUDITOR · Read-only everything, exports watermarked. Cannot alter records, approve payments or edit rosters.
        </div>
        <div className="p-4">
          <Button variant="outline" onClick={() => setSelectedShiftId(null)} className="mb-4">
            ← Back to Dashboard
          </Button>
          <AuditorShiftReview
            shiftId={selectedShiftId}
            tenantId={tenantId!}
            auditorUserId={user!.id}
            assignmentId={assignment.id}
            onComplete={() => {
              setSelectedShiftId(null);
              queryClient.invalidateQueries({ queryKey: ["auditor-existing-results"] });
            }}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <Helmet><title>Auditor Portal | ProtectorCare</title></Helmet>
      {/* READ-ONLY banner */}
      <div className="bg-destructive/10 border-b border-destructive/30 px-4 py-2 flex items-center gap-2 text-sm font-semibold text-destructive">
        <Eye className="h-4 w-4" /> TIER 1 — AUDITOR · Read-only everything, exports watermarked. Cannot alter records, approve payments or edit rosters.
      </div>

      <div className="p-4 md:p-6 space-y-6">
        <ModuleHeader
          icon={Shield}
          title="Auditor Portal"
          description={<>
            Assignment active since {new Date(assignment.assigned_at).toLocaleDateString()}
            {locked
              ? " • Result submitted — awaiting Protector & Care confirmation"
              : " • Access ends when your result is confirmed"}
          </>}
          actions={
            <Button variant="outline" size="sm" onClick={() => signOut()}>
              <LogOut className="h-4 w-4 mr-1" />Sign out
            </Button>
          }
        />

        {hasLoadError && (
          <Card className="border-destructive bg-destructive/10">
            <CardContent className="pt-4 pb-3 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
              <p className="text-sm font-medium text-destructive">Some audit data failed to load. The figures below may be incomplete — do not treat this tenant as compliant based on this view. Refresh to retry.</p>
            </CardContent>
          </Card>
        )}

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          {/* Ten tabs: wrap on narrow screens instead of pushing the page sideways. */}
          <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
            <TabsTrigger value="dashboard"><BarChart3 className="h-4 w-4 mr-1" /> Dashboard</TabsTrigger>
            <TabsTrigger value="sections"><ListChecks className="h-4 w-4 mr-1" /> Sections</TabsTrigger>
            <TabsTrigger value="shifts"><ClipboardCheck className="h-4 w-4 mr-1" /> Shifts</TabsTrigger>
            <TabsTrigger value="participants"><Users className="h-4 w-4 mr-1" /> Participants</TabsTrigger>
            <TabsTrigger value="employees"><Users className="h-4 w-4 mr-1" /> Employees</TabsTrigger>
            <TabsTrigger value="incidents"><AlertTriangle className="h-4 w-4 mr-1" /> Incidents</TabsTrigger>
            <TabsTrigger value="auditlog"><ScrollText className="h-4 w-4 mr-1" /> Audit log</TabsTrigger>
            <TabsTrigger value="evidence"><FileText className="h-4 w-4 mr-1" /> Evidence pack</TabsTrigger>
            <TabsTrigger value="result"><Gavel className="h-4 w-4 mr-1" /> Result</TabsTrigger>
            <TabsTrigger value="history"><FileText className="h-4 w-4 mr-1" /> History</TabsTrigger>
          </TabsList>

          {/* SECTIONS TAB — the section-by-section note checklist */}
          <TabsContent value="sections" className="space-y-4">
            <AuditorSectionsTab assignmentId={assignment.id} locked={locked} />
          </TabsContent>

          {/* RESULT TAB — submit the overall pass/fail */}
          <TabsContent value="result" className="space-y-4">
            <AuditorResultPanel
              status={(assignment as any).status}
              result={(assignment as any).result ?? null}
              resultNotes={(assignment as any).result_notes ?? null}
            />
          </TabsContent>

          <TabsContent value="participants" className="space-y-4">
            <AuditorParticipantsTab tenantId={tenantId!} />
          </TabsContent>

          <TabsContent value="incidents" className="space-y-4">
            <AuditorIncidentsTab />
          </TabsContent>

          <TabsContent value="evidence" className="space-y-4">
            <AuditorEvidenceTab tenantName={summary?.tenant_name ?? "Audited organisation"} />
          </TabsContent>

          <TabsContent value="auditlog" className="space-y-4">
            <AuditorAuditLogTab />
          </TabsContent>

          <TabsContent value="employees" className="space-y-4">
            <AuditorEmployeesTab tenantId={tenantId!} accessToken={null} />
          </TabsContent>

          {/* DASHBOARD TAB */}
          <TabsContent value="dashboard" className="space-y-4">
            {summaryErr && <QueryError what="the dashboard figures" error={summaryErr} onRetry={() => void refetchSummary()} retrying={summaryFetching} />}
            {!summaryErr && !stats && <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>}
            {stats && (
              <>
              <p className="text-xs text-muted-foreground">
                Every shift of {stats.tenant_name ?? "this organisation"}{stats.first_shift ? ` (${stats.first_shift} – ${stats.last_shift})` : ""}, computed {new Date(stats.computed_at).toLocaleString("en-AU")}.
              </p>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <StatCard label="Compliance score (completed shifts with a complete compliance record)" value={stats.complianceScore == null ? "—" : `${stats.complianceScore}%`} icon={<Shield className="h-5 w-5" />}
                  variant={stats.complianceScore == null ? "neutral" : stats.complianceScore >= 90 ? "success" : stats.complianceScore >= 70 ? "warning" : "danger"} />
                <StatCard label="Records changed >2 h after shift end" value={stats.late_records} icon={<Clock className="h-5 w-5" />}
                  variant={stats.late_records === 0 ? "success" : "danger"} />
                <StatCard label="Completed shifts not compliance-complete" value={stats.non_compliant_completed} icon={<XCircle className="h-5 w-5" />}
                  variant={stats.non_compliant_completed === 0 ? "success" : "danger"} />
                <StatCard label="Open incidents" value={stats.incidents.open} icon={<AlertTriangle className="h-5 w-5" />}
                  variant={stats.incidents.open === 0 ? "success" : "warning"} />
                <StatCard label="Notifications overdue" value={stats.incidents.notification_overdue} icon={<AlertTriangle className="h-5 w-5" />}
                  variant={stats.incidents.notification_overdue === 0 ? "success" : "danger"} />
                <StatCard label="Resolved incidents" value={stats.incidents.resolved} icon={<CheckCircle2 className="h-5 w-5" />} variant="neutral" />
                <StatCard label="Compliance overrides" value={stats.overrides} icon={<Shield className="h-5 w-5" />}
                  variant={stats.overrides === 0 ? "success" : "warning"} />
                <StatCard label="Failed syncs" value={stats.failed_syncs} icon={<AlertTriangle className="h-5 w-5" />}
                  variant={stats.failed_syncs === 0 ? "success" : "danger"} />
                <StatCard label="Total shifts" value={stats.total_shifts} icon={<ClipboardCheck className="h-5 w-5" />} variant="neutral" />
                <StatCard label="Open escalations" value={stats.open_escalations} icon={<AlertTriangle className="h-5 w-5" />}
                  variant={stats.open_escalations === 0 ? "success" : "warning"} />
              </div>
              </>
            )}

            {/* Overrides list */}
            {overrides && overrides.length > 0 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Compliance Overrides</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2 max-h-60 overflow-y-auto">
                    {overrides.map((o: any) => (
                      <div key={o.id} className="text-xs p-2 border rounded-md bg-muted/50">
                        <span className="font-medium">{o.override_type}</span> — {o.reason?.slice(0, 80)}…
                        <span className="text-muted-foreground ml-2">{new Date(o.created_at).toLocaleDateString()}</span>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Escalations — was fetched but never shown; central to an auditor's job. */}
            {escalations && escalations.length > 0 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-destructive" /> System Escalations ({escalations.length})</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {escalations.map((e: any) => (
                      <div key={e.id} className="text-xs p-2 border rounded-md bg-muted/50">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium">{e.escalation_type || e.type || "Escalation"}</span>
                          <span className="text-muted-foreground">{new Date(e.created_at).toLocaleDateString()}</span>
                        </div>
                        {(e.reason || e.description || e.message) && (
                          <p className="text-muted-foreground mt-0.5">{String(e.reason || e.description || e.message).slice(0, 140)}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* SHIFTS TAB */}
          <TabsContent value="shifts" className="space-y-4">
            {/* Filters */}
            <div className="flex flex-wrap gap-3">
              <Input type="date" value={dateFilter} onChange={e => setDateFilter(e.target.value)} placeholder="From date" className="w-40" />
              <Input value={clientFilter} onChange={e => setClientFilter(e.target.value)} placeholder="Filter by client" className="w-40" />
              <Input value={workerFilter} onChange={e => setWorkerFilter(e.target.value)} placeholder="Filter by worker" className="w-40" />
              <Button variant="ghost" size="sm" onClick={() => { setDateFilter(""); setClientFilter(""); setWorkerFilter(""); }}>Clear</Button>
              <Button variant="outline" size="sm" className="ml-auto" onClick={exportShifts} disabled={!shifts || shifts.length === 0}>
                <Download className="h-3 w-3 mr-1" /> Export (watermarked CSV)
              </Button>
            </div>

            {summary && summary.total_shifts > 200 && (
              <p className="text-xs text-muted-foreground">
                Showing the latest 200 shifts{dateFilter ? ` from ${dateFilter}` : ""} of {summary.total_shifts} — narrow with the date filter to reach older records. The dashboard and evidence pack cover every shift.
              </p>
            )}
            <Card>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="border-b bg-muted/50">
                      <tr>
                        <th className="text-left p-3">Date</th>
                        <th className="text-left p-3">Client</th>
                        <th className="text-left p-3">Worker</th>
                        <th className="text-left p-3">Status</th>
                        <th className="text-left p-3">Compliance</th>
                        <th className="text-left p-3">Sync</th>
                        <th className="text-left p-3">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(shifts || []).map((shift: any) => (
                        <tr key={shift.id} className="border-b hover:bg-muted/30">
                          <td className="p-3">{shift.shift_date}</td>
                          <td className="p-3">{shift.clients?.name || "—"}</td>
                          <td className="p-3">{shift.employees?.full_name || "—"}</td>
                          <td className="p-3"><Badge variant={shift.status === "completed" ? "default" : "secondary"}>{shift.status}</Badge></td>
                          <td className="p-3">
                            <Badge variant={shift.compliance_status === "completed" ? "default" : shift.compliance_status === "error" ? "destructive" : "secondary"}>
                              {shift.compliance_status || "draft"}
                            </Badge>
                          </td>
                          <td className="p-3">
                            <Badge variant={shift.sync_status === "success" ? "default" : shift.sync_status === "failed" ? "destructive" : "secondary"}>
                              {shift.sync_status || "pending"}
                            </Badge>
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-1.5">
                              <Button size="sm" variant="outline" onClick={() => {
                                logView("client_shift", shift.id);
                                setSelectedShiftId(shift.id);
                              }}>
                                <Eye className="h-3 w-3 mr-1" /> Audit
                              </Button>
                              <AuditNoteButton assignmentId={assignment.id} targetType="shift" targetId={shift.id} disabled={locked} />
                            </div>
                          </td>
                        </tr>
                      ))}
                      {shiftsError && (
                        <tr><td colSpan={7} className="p-4"><QueryError compact what="shifts" error={shiftsErr} onRetry={() => void refetchShifts()} retrying={shiftsFetching} /></td></tr>
                      )}
                      {!shiftsError && shifts && shifts.length === 0 && (
                        <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">No shifts match these filters</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* HISTORY TAB */}
          <TabsContent value="history" className="space-y-4">
            <Card>
              <CardHeader className="pb-2 flex flex-row items-center justify-between">
                <CardTitle className="text-sm">Completed Audits</CardTitle>
                {existingAudits && existingAudits.length > 0 && (
                  <Button size="sm" variant="outline" onClick={exportHistory}>
                    <Download className="h-3 w-3 mr-1" /> Export (watermarked .txt)
                  </Button>
                )}
              </CardHeader>
              <CardContent>
                {auditsError ? (
                  <QueryError compact what="your audit history" error={auditsErr} onRetry={() => void refetchAudits()} retrying={auditsFetching} />
                ) : existingAudits && existingAudits.length > 0 ? (
                  <div className="space-y-3">
                    {existingAudits.map((a: any) => (
                      <div key={a.id} className="p-3 border rounded-md flex items-center justify-between">
                        <div>
                          <Badge variant={a.result === "pass" ? "default" : "destructive"} className="mr-2">
                            {a.result === "pass" ? "✓ PASS" : "✗ FAIL"}
                          </Badge>
                          <span className="text-sm text-muted-foreground">
                            {new Date(a.completed_at).toLocaleDateString()} • {a.follow_up_required ? "Follow-up required" : "No follow-up"}
                          </span>
                        </div>
                        <span className="text-xs text-muted-foreground">{a.notes?.slice(0, 60)}…</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">No completed audits yet</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </>
  );
}

function StatCard({ label, value, icon, variant }: { label: string; value: string | number; icon: React.ReactNode; variant: "success" | "warning" | "danger" | "neutral" }) {
  const colors = {
    success: "border-primary/30 bg-primary/5 text-primary",
    warning: "border-warning/15 bg-warning/15 text-warning-emphasis",
    danger: "border-destructive/30 bg-destructive/5 text-destructive",
    neutral: "border-border bg-muted/30 text-foreground",
  };
  return (
    <Card className={`${colors[variant]} border`}>
      <CardContent className="p-4 flex items-center gap-3">
        {icon}
        <div>
          <p className="text-2xl font-bold">{value}</p>
          <p className="text-xs opacity-80">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}
