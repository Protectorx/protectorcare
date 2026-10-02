// Tier 2 control on audit exports (Access & roles: "audit exports require a second factor + a second
// Tier 2 approver"). Requesting and running an export always needs an MFA-verified session (aal2),
// whatever the dual-factor policy says (20261002050300). While the policy is on, an export button
// first raises a request; a different PRTCAS operator approves it at MFA level; the requester then
// has 24 hours to run exactly that export. With the policy off a request is approved on creation.
// The database enforces all of it (prtcas_request_audit_export / _consume_audit_export); this is
// the UI for it.
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Tier2StepUp } from "@/components/admin/Tier2StepUp";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, TableEmpty } from "@/components/admin/design";
import { QueryError } from "@/components/QueryError";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { formatDate } from "@/lib/display-format";
import { prtcasExportStamp } from "@/lib/audit-evidence";
import {
  EXPORT_KIND_LABEL, matchingExportRequest, rpcMessage, type AuditExportKind, type AuditExportRequest,
} from "@/lib/admin-design";

export function useAuditExportRequests() {
  return useQuery({
    queryKey: ["prtcas_audit_exports"],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbRpc<AuditExportRequest[]>("prtcas_audit_exports", { _limit: 100 });
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
    refetchInterval: 30_000,
  });
}

export function useDualFactorPolicy() {
  return useQuery({
    queryKey: ["prtcas_access_overview"],
    queryFn: async () => {
      const { data, error } = await dbRpc<{ dual_factor: boolean }>("prtcas_access_overview");
      if (error) throw new Error(rpcMessage(error.message));
      return data!;
    },
  });
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

/**
 * The export button for one audit export. `run` performs the gated export (it calls the server
 * function that consumes the approval) and downloads the file.
 */
export function AuditExportButton({ tenant, kind, from, to, label, run, disabled }: {
  tenant: string; kind: AuditExportKind; from: string | null; to: string | null; label: ReactNode;
  /** Runs the gated export; `stamp` goes at the top of the file (exporter, approval reference). */
  run: (stamp: unknown[][]) => Promise<void>; disabled?: boolean;
}) {
  const qc = useQueryClient();
  const { aal, profile, user } = useAuth();
  const reqs = useAuditExportRequests();
  const policy = useDualFactorPolicy();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const f = kind === "screening_audit" ? null : from;
  const t = kind === "screening_audit" ? null : to;
  const match = reqs.data ? matchingExportRequest(reqs.data, tenant, kind, f, t) : undefined;
  const dual = policy.data?.dual_factor !== false;
  const mfaOk = aal?.current === "aal2";

  const request = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc<string>("prtcas_request_audit_export", { _tenant: tenant, _kind: kind, _from: f, _to: t, _reason: reason });
      if (error) throw new Error(rpcMessage(error.message));
    },
    onSuccess: () => {
      toast.success(dual ? "Export requested — a second PRTCAS operator has been notified to approve it." : "Export approved (dual-factor is off) — you can export now.");
      setOpen(false); setReason("");
      void qc.invalidateQueries({ queryKey: ["prtcas_audit_exports"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const exec = useMutation({
    mutationFn: async () => {
      if (!match) throw new Error(rpcMessage("export_needs_approval"));
      await run(prtcasExportStamp(match, profile?.full_name || user?.email || "PRTCAS operator"));
    },
    onSuccess: () => { toast.success("Exported — recorded in the tenant's audit log."); void qc.invalidateQueries({ queryKey: ["prtcas_audit_exports"] }); },
    onError: (e: Error) => toast.error(rpcMessage(e.message)),
  });

  if (reqs.error || policy.error) return <span className="text-xs text-destructive">Export approvals couldn't load — export unavailable.</span>;
  if (reqs.isLoading || policy.isLoading) return <Button variant="outline" className="min-h-[42px]" disabled>Checking approval…</Button>;

  if (match?.usable) {
    return (
      <div className="flex flex-col items-start gap-1">
        <Button variant="outline" className="min-h-[42px]" disabled={disabled || exec.isPending || !mfaOk} onClick={() => exec.mutate()}>
          {exec.isPending ? "Exporting…" : label}
        </Button>
        <span className="text-[11px] text-foreground/60">
          {match.auto_approved ? "Approved (dual-factor off)" : `Approved by ${match.decided_by_name ?? "second approver"}`} · until {when(match.expires_at)}
          {!mfaOk && <> · <Link to="/mfa" className="underline">verify MFA to export</Link></>}
        </span>
      </div>
    );
  }
  if (match?.status === "pending") {
    return <Tag tone="outline">Awaiting second approver</Tag>;
  }
  return (
    <>
      <div className="flex flex-col items-start gap-1">
        <Button variant="outline" className="min-h-[42px]" disabled={disabled || !mfaOk} onClick={() => setOpen(true)}>
          Request export
        </Button>
        {!mfaOk && <Link to="/mfa" className="text-[11px] underline">Audit exports need MFA — verify first</Link>}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request export — {EXPORT_KIND_LABEL[kind]}</DialogTitle>
            <DialogDescription>
              {dual
                ? "Dual-factor override is on: a different PRTCAS operator must approve this at MFA level before it can be exported. The approval covers this tenant, this export and this period only, for 24 hours."
                : "Dual-factor override is off: the request is approved on creation (you have verified MFA). It is still recorded in the audit log."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="export-reason">Reason</Label>
            <Textarea id="export-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. NDIS Commission quarterly audit request" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={request.isPending || reason.trim().length < 3} onClick={() => request.mutate()}>{dual ? "Request approval" : "Approve & continue"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Page-level step-up prompt for audit exports: MFA is required in both dual-factor modes. */
export function AuditExportStepUp() {
  return <Tier2StepUp action="Requesting, approving or running an audit export" />;
}

/** Every audit export request: approve / decline for the second operator, status for everyone. */
export function AuditExportApprovals() {
  const qc = useQueryClient();
  const { aal } = useAuth();
  const reqs = useAuditExportRequests();
  const [declineId, setDeclineId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const decide = useMutation({
    mutationFn: async ({ id, approve, n }: { id: string; approve: boolean; n?: string }) => {
      const { data, error } = await dbRpc<string>("prtcas_decide_audit_export", { _id: id, _approve: approve, _note: n ?? null });
      if (error) throw new Error(rpcMessage(error.message));
      // A request older than 7 days lapses instead of being decided.
      if (data === "expired") {
        void qc.invalidateQueries({ queryKey: ["prtcas_audit_exports"] });
        throw new Error(rpcMessage("request_expired"));
      }
      return approve;
    },
    onSuccess: (approve) => {
      toast.success(approve ? "Approved — the requester has 24 hours to export." : "Declined — the requester has been told why.");
      setDeclineId(null); setNote("");
      void qc.invalidateQueries({ queryKey: ["prtcas_audit_exports"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const mfaOk = aal?.current === "aal2";

  if (reqs.error) return <QueryError what="audit export requests" error={reqs.error} onRetry={() => void reqs.refetch()} retrying={reqs.isFetching} />;
  const rows = reqs.data ?? [];
  return (
    <>
      <DesignTable cols={["Export", "Tenant", "Requested", "Reason", "Status", ""]}
        empty={!reqs.isLoading && rows.length === 0 ? <TableEmpty>No audit exports have been requested.</TableEmpty> : null}>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="font-semibold">{EXPORT_KIND_LABEL[r.kind]}{r.period_from ? <span className="block text-xs font-normal text-foreground/60">{formatDate(r.period_from)} – {formatDate(r.period_to!)}</span> : null}</td>
            <td>{r.tenant_name}</td>
            <td>{r.mine ? "You" : r.requested_by_name}<span className="block text-xs text-foreground/60">{when(r.requested_at)}</span></td>
            <td className="max-w-[260px] text-xs">{r.reason}</td>
            <td>
              <Tag tone={r.status === "approved" && r.usable ? "accent" : r.status === "pending" ? "outline" : "neutral"}>
                {r.status === "approved" ? (r.auto_approved ? "Approved (dual-factor off)" : `Approved by ${r.decided_by_name ?? "—"}`) : r.status === "declined" ? `Declined by ${r.decided_by_name ?? "—"}` : r.status === "pending" ? "Awaiting approval" : "Expired"}
              </Tag>
              {r.decision_note && r.status === "declined" && <span className="block text-xs text-foreground/60">{r.decision_note}</span>}
              {r.export_count > 0 && <span className="block text-xs text-foreground/60">Exported {r.export_count}× · last {when(r.last_export_at)}</span>}
            </td>
            <td className="whitespace-nowrap text-right">
              {r.can_decide && (
                <div className="flex justify-end gap-1.5">
                  <Button size="sm" disabled={decide.isPending || !mfaOk} onClick={() => decide.mutate({ id: r.id, approve: true })}>Approve</Button>
                  <Button size="sm" variant="outline" disabled={decide.isPending || !mfaOk} onClick={() => setDeclineId(r.id)}>Decline</Button>
                </div>
              )}
              {r.can_decide && !mfaOk && <Link to="/mfa" className="text-[11px] underline">Verify MFA to decide</Link>}
            </td>
          </tr>
        ))}
      </DesignTable>
      <Dialog open={!!declineId} onOpenChange={(o) => { if (!o) setDeclineId(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Decline audit export</DialogTitle>
            <DialogDescription>The requester sees this reason.</DialogDescription>
          </DialogHeader>
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Reason for declining" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeclineId(null)}>Cancel</Button>
            <Button disabled={decide.isPending || note.trim().length < 3} onClick={() => declineId && decide.mutate({ id: declineId, approve: false, n: note })}>Decline</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
