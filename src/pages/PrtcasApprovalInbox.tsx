import { useState, type ReactNode } from "react";
import { QueryError } from "@/components/QueryError";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useAuth } from "@/contexts/AuthContext";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { updateMutation } from "@/lib/migrate-mutation";
import { actOnApproval } from "@/lib/approval-engine";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import SubcontractorReviewDialog from "@/components/entities/SubcontractorReviewDialog";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, TableEmpty } from "@/components/admin/design";

/**
 * PRTCAS Approvals (Desktop design → PRTCAS platform admin; route-guarded to PRTCAS operators).
 * One table of everything awaiting the platform owner: multi-level approvals whose current step is
 * assigned to the caller's role (purchases, leave, incidents, roster variations — the approval
 * engine), subcontractor onboarding packs, worker onboarding submissions and care plans awaiting
 * review. Nothing goes live until it is approved here or in the linked review screen.
 */
type Row = {
  key: string; request: string; raisedBy: string; level: string; status: string; tone: "accent" | "outline" | "neutral";
  action: ReactNode;
};

type QueueRow = {
  id: string; entity_type: string; subject: string | null; raised_by: string; step_no: number; step_total: number;
  step_label: string | null; approver_role: string | null; awaiting_me: boolean; created_at: string;
};

const ROLE_LABEL: Record<string, string> = {
  manager: "manager", company_admin: "compliance admin", platform_admin: "platform admin", auditor: "auditor",
};

const ENTITY_LABEL: Record<string, string> = {
  care_plan: "Care plan", incident: "Incident escalation", invoice: "Invoice", expense: "Purchase", leave: "Leave",
  restrictive_practice: "Restrictive practice", general: "Request",
};

export default function PrtcasApprovalInbox() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [reviewId, setReviewId] = useState<string | null>(null);

  const { data: entities = [], isLoading: le, error: entitiesError, refetch: refetch_entities, isFetching: entitiesFetching } = useQuery({
    queryKey: ["prtcas_entities", tenant?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("business_entities").select("id, entity_type, legal_name, trading_name, contact_email, onboarding_status, submitted_at")
        .eq("tenant_id", tenant!.id).in("onboarding_status", ["submitted", "changes_requested"]).order("submitted_at", { ascending: true, nullsFirst: false });
      if (error) throw error;
      return (data ?? []) as { id: string; entity_type: string; legal_name: string; trading_name: string | null; contact_email: string | null; onboarding_status: string }[];
    },
    enabled: !!tenant,
  });

  const { data: workers = [], isLoading: lw, error: workersError, refetch: refetch_workers, isFetching: workersFetching } = useQuery({
    queryKey: ["prtcas_workers", tenant?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("employees").select("id, full_name, email, onboarding_submitted_at")
        .eq("tenant_id", tenant!.id).eq("onboarding_status", "submitted").order("onboarding_submitted_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as { id: string; full_name: string | null; email: string | null; onboarding_submitted_at: string | null }[];
    },
    enabled: !!tenant,
  });

  const { data: plans = [], isLoading: lp, error: plansError, refetch: refetch_plans, isFetching: plansFetching } = useQuery({
    queryKey: ["prtcas_plans", tenant?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("care_plans").select("id, client:clients!care_plans_client_id_fkey(name), created_at")
        .eq("tenant_id", tenant!.id).eq("review_status", "pending_review").order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as { id: string; client?: { name: string | null } | null; created_at: string }[];
    },
    enabled: !!tenant,
  });

  // Every pending multi-level approval in the umbrella tenant — the caller's steps and those still
  // with another approver role (prtcas_approval_queue refuses non-PRTCAS callers).
  const { data: approvals = [], isLoading: la, error: approvalsError, refetch: refetch_approvals, isFetching: approvalsFetching } = useQuery({
    queryKey: ["prtcas_multilevel", user?.id],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbRpc<QueueRow[]>("prtcas_approval_queue");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!user,
  });

  const refreshBadges = () => qc.invalidateQueries({ queryKey: ["admin_nav_badges"] });

  const reviewWorker = useMutation({
    mutationFn: async ({ id, approve }: { id: string; approve: boolean }) => {
      if (!tenant || !user) throw new Error("No auth");
      await updateMutation("employees", id, approve
        ? { onboarding_status: "approved", onboarding_approved_at: new Date().toISOString(), onboarding_approved_by: user.id, is_active: true }
        : { onboarding_status: "rejected" }, { tenantId: tenant.id, userId: user.id });
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["prtcas_workers"] }); refreshBadges();
      toast.success(v.approve ? "Approved — actioned and audit-logged" : "Onboarding rejected");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const act = useMutation({
    mutationFn: async ({ id, action }: { id: string; action: "approve" | "reject" }) => actOnApproval(id, action),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["prtcas_multilevel"] }); refreshBadges();
      toast.success(v.action === "approve" ? "Approved — recorded in the request's approval history" : "Rejected — recorded in the request's approval history");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rows: Row[] = [
    ...approvals.map((a): Row => ({
      key: `a-${a.id}`,
      request: `${ENTITY_LABEL[a.entity_type] ?? a.entity_type.replace(/_/g, " ")} — ${a.subject ?? a.step_label ?? "approval"}`,
      raisedBy: a.raised_by,
      level: `${a.step_no} of ${a.step_total}${a.step_label ? ` · ${a.step_label}` : ""}`,
      status: a.awaiting_me ? "Awaiting you" : `With ${ROLE_LABEL[a.approver_role ?? ""] ?? "approver"}`,
      tone: a.awaiting_me ? "accent" : "outline",
      action: a.awaiting_me ? <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate({ id: a.id, action: "reject" })}>Reject</Button>
        <Button size="sm" disabled={act.isPending} onClick={() => act.mutate({ id: a.id, action: "approve" })}>Approve</Button>
      </div> : null,
    })),
    ...entities.map((e): Row => ({
      key: `e-${e.id}`,
      request: `Subcontractor onboarding — ${e.trading_name || e.legal_name}`,
      raisedBy: e.contact_email ?? "Applicant", level: "PRTCAS (final)",
      status: e.onboarding_status === "changes_requested" ? "Resubmitted" : "Awaiting you", tone: "accent",
      action: <Button size="sm" onClick={() => setReviewId(e.id)}>Review</Button>,
    })),
    ...workers.map((w): Row => ({
      key: `w-${w.id}`,
      request: `Worker onboarding — ${w.full_name || "—"}`,
      raisedBy: w.email ?? "Worker", level: "PRTCAS (final)", status: "Awaiting you", tone: "accent",
      action: <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" asChild><Link to="/hr/onboarding-approvals">Detail</Link></Button>
        <Button size="sm" variant="outline" disabled={reviewWorker.isPending} onClick={() => reviewWorker.mutate({ id: w.id, approve: false })}>Reject</Button>
        <Button size="sm" disabled={reviewWorker.isPending} onClick={() => reviewWorker.mutate({ id: w.id, approve: true })}>Approve</Button>
      </div>,
    })),
    ...plans.map((p): Row => ({
      key: `p-${p.id}`,
      request: `Care plan review — ${p.client?.name || "Participant"}`,
      raisedBy: "Care-plan intake", level: "Review", status: "With reviewer", tone: "outline",
      action: <Button size="sm" variant="outline" asChild><Link to="/client-management">Review</Link></Button>,
    })),
  ];
  const loading = le || lw || lp || la;
  // One failed source means the inbox is incomplete — never show "Nothing awaiting approval" then.
  const loadError = entitiesError || workersError || plansError || approvalsError;
  const loadErrorWhat = entitiesError ? "subcontractor onboarding" : workersError ? "worker onboarding" : plansError ? "care plans awaiting review" : "multi-level approvals";
  const retrying = entitiesFetching || workersFetching || plansFetching || approvalsFetching;
  const retryAll = () => { void refetch_entities(); void refetch_workers(); void refetch_plans(); void refetch_approvals(); };

  return (
    <div className="space-y-5">
      <Helmet><title>PRTCAS Approvals — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="PRTCAS Approvals"
        description="Multi-level approvals — purchases, leave, incidents and roster variations — plus every onboarding awaiting the platform owner."
      />
      {loadError ? <QueryError what={loadErrorWhat} error={loadError} onRetry={retryAll} retrying={retrying} />
      : loading ? <Loading /> : (
        <DesignTable cols={["Request", "Raised by", "Level", "Status", ""]} empty={rows.length === 0 ? <TableEmpty>Nothing awaiting approval.</TableEmpty> : null}>
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="font-semibold">{r.request}</td>
              <td>{r.raisedBy}</td>
              <td className="whitespace-nowrap">{r.level}</td>
              <td><Tag tone={r.tone}>{r.status}</Tag></td>
              <td className="text-right">{r.action}</td>
            </tr>
          ))}
        </DesignTable>
      )}

      {reviewId && <SubcontractorReviewDialog entityId={reviewId} open={!!reviewId} onOpenChange={(o) => { if (!o) { setReviewId(null); refreshBadges(); } }} />}
    </div>
  );
}
