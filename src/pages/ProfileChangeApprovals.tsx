import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Helmet } from "react-helmet-async";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Loader2, Wallet, Shield, Heart } from "lucide-react";
import { Tag } from "@/components/workspace/primitives";
import { DesignTable, Loading, SectionLabel, TableEmpty } from "@/components/admin/design";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { QueryError } from "@/components/QueryError";
import { Tier2StepUp, useTier2Policy } from "@/components/admin/Tier2StepUp";
import { profileChangeStep, rpcMessage } from "@/lib/admin-design";

type Row = {
  id: string; employee_id: string; field_section: string; requested_changes: Record<string, string>;
  created_at: string; status: string; effective_at: string | null;
  first_approved_by: string | null; first_approved_by_name: string | null; first_approved_at: string | null;
};

const SECTION: Record<string, { label: string; icon: typeof Wallet }> = {
  bank: { label: "Bank details", icon: Wallet },
  super: { label: "Superannuation", icon: Shield },
  emergency_contact: { label: "Emergency contact", icon: Heart },
};
const FIELD_LABEL: Record<string, string> = {
  bank_bsb: "BSB", bank_account_number: "Account number", bank_account_name: "Account name",
  super_fund_name: "Fund name", super_member_number: "Member number", super_usi: "USI",
  emergency_contact_name: "Name", emergency_contact_phone: "Phone", emergency_contact_relationship: "Relationship",
};
const fmt = (iso: string) => new Date(iso).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const countdown = (iso: string) => {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "applying now";
  const h = Math.floor(ms / 3.6e6), m = Math.round((ms % 3.6e6) / 6e4);
  return h > 0 ? `${h}h ${m}m left` : `${m}m left`;
};

/** Admin review of worker bank/super/emergency change requests. Approve/reject via review_profile_change
 *  (staff-gated, no self-review). Approved bank/super changes queue for a 24h cooling-off before applying;
 *  either side can cancel during it. Approving bank or super always needs MFA (20261002050200); with the
 *  Tier 2 dual-factor override on (20261002050000) it also needs two distinct approvers before the
 *  cooling-off starts. The RPCs — not this UI — are the security boundary. */
export default function ProfileChangeApprovals() {
  const { tenant, user } = useAuth();
  const policy = useTier2Policy();
  const dual = policy.data?.dual_factor === true;
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState<Row | null>(null);
  const [note, setNote] = useState("");

  const { data: rows = [], isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["profile_change_approvals", tenant?.id],
    queryFn: async (): Promise<Row[]> => {
      const { data, error } = await dbUntyped.from("profile_change_requests")
        .select("id, employee_id, field_section, requested_changes, created_at, status, effective_at, first_approved_by, first_approved_by_name, first_approved_at")
        .in("status", ["pending", "approved"]).order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Row[];
    },
    enabled: !!tenant,
  });

  const pending = rows.filter((r) => r.status === "pending");
  const queued = rows.filter((r) => r.status === "approved" && !!r.effective_at && new Date(r.effective_at).getTime() > Date.now());

  const empIds = useMemo(() => Array.from(new Set(rows.map((r) => r.employee_id))), [rows]);
  const { data: empMap = {}, error: empError } = useQuery({
    queryKey: ["pcr_emp_names", empIds],
    queryFn: async (): Promise<Record<string, string>> => {
      const { data, error } = await dbUntyped.from("employees").select("id, full_name").in("id", empIds);
      if (error) throw error;
      return Object.fromEntries((data ?? []).map((e: any) => [e.id, e.full_name]));
    },
    enabled: empIds.length > 0,
  });

  const review = useMutation({
    mutationFn: async ({ id, approve, reviewNote }: { id: string; approve: boolean; reviewNote?: string | null }) => {
      const { data, error } = await dbRpc<{ status: string }>("review_profile_change", { p_id: id, p_approve: approve, p_note: reviewNote || null });
      if (error) throw new Error(rpcMessage(error.message));
      return data?.status ?? null;
    },
    onSuccess: (status) => {
      qc.invalidateQueries({ queryKey: ["profile_change_approvals"] });
      qc.invalidateQueries({ queryKey: ["admin_nav_badges"] });
      toast.success(
        status === "pending_second_approval" ? "First approval recorded — a second Tier 2 approver with MFA must approve before the 24 h cooling-off starts."
        : status === "approved" ? "Approved — the change applies after the 24 h cooling-off."
        : status === "applied" ? "Approved and applied."
        : status === "rejected" ? "Request rejected."
        : `Done (${status ?? "no status returned"}).`);
      setRejecting(null); setNote("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancel = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("cancel_profile_change", { p_id: id, p_reason: "cancelled by administrator" });
      if (error) throw new Error(rpcMessage(error.message));
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["profile_change_approvals"] }); toast.success("Queued change cancelled."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const Changes = ({ r }: { r: Row }) => (
    <p className="text-[11px] text-muted-foreground truncate">
      {Object.entries(r.requested_changes || {}).map(([k, v]) => `${FIELD_LABEL[k] ?? k}: ${v}`).join(" · ")}
    </p>
  );

  return (
    <div className="space-y-4">
      <Helmet><title>Profile change approvals — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Profile Change Approvals"
        description="Worker-submitted changes to sensitive details. Bank and super changes apply only after a 24-hour cooling-off window; either side can cancel during it."
      />
      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">
          {dual
            ? "Tier 2 dual approval is on: bank and super changes need MFA and two different Tier 2 approvers before the cooling-off starts."
            : "Bank and super changes need MFA to approve. Tier 2 dual approval is off, so one approver is enough."}
        </p>
        <Tier2StepUp action="Approving a bank or super change" />
      </div>
      {empError && <QueryError compact what="worker names" error={empError} />}

      {error ? <QueryError what="change requests" error={error} onRetry={() => void refetch()} retrying={isFetching} />
        : policy.error ? <QueryError what="the approval policy (reviews are unavailable until it loads)" error={policy.error} onRetry={() => void policy.refetch()} retrying={policy.isFetching} />
        : isLoading || policy.isLoading ? <Loading /> : (
        <DesignTable cols={["Worker", "Change", "Risk", ""]} empty={pending.length === 0 ? <TableEmpty>Nothing awaiting review.</TableEmpty> : null}>
          {pending.map((r) => {
            const s = SECTION[r.field_section] ?? { label: r.field_section, icon: Wallet };
            const sensitive = r.field_section === "bank" || r.field_section === "super";
            const step = profileChangeStep({ section: r.field_section, dual, firstApprovedBy: r.first_approved_by, me: user?.id });
            return (
              <tr key={r.id}>
                <td className="font-semibold">{empMap[r.employee_id] ?? "Worker"}</td>
                <td>
                  <div>{s.label}</div><Changes r={r} />
                  {r.first_approved_by && (
                    <p className="text-[11px] text-primary">
                      First approved by {step === "awaiting_other" ? "you" : (r.first_approved_by_name ?? "a Tier 2 approver")}
                      {r.first_approved_at ? ` · ${fmt(r.first_approved_at)}` : ""} — awaiting second approver
                    </p>
                  )}
                </td>
                <td><Tag tone={sensitive ? "accent" : "neutral"}>{sensitive ? (dual ? "High — MFA + 2nd approver, 24 h cooling-off" : "High — MFA, 24 h cooling-off") : "Low"}</Tag></td>
                <td className="text-right">
                  <div className="flex justify-end gap-1.5">
                    <Button size="sm" variant="outline" disabled={review.isPending} onClick={() => { setRejecting(r); setNote(""); }}>Reject</Button>
                    {step === "awaiting_other" ? (
                      <Button size="sm" disabled title="A different Tier 2 approver must give the second approval">Waiting for 2nd approver</Button>
                    ) : (
                      <Button size="sm" disabled={review.isPending} onClick={() => review.mutate({ id: r.id, approve: true })}>
                        {step === "first_approval" ? "Approve (1 of 2)" : step === "second_approval" ? "Approve (2 of 2)" : "Approve"}
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </DesignTable>
      )}

      {queued.length > 0 && (
        <section>
          <SectionLabel>In cooling-off ({queued.length}) — cancel to stop a change before it applies</SectionLabel>
          <DesignTable cols={["Worker", "Change", "Takes effect", ""]}>
            {queued.map((r) => {
              const s = SECTION[r.field_section] ?? { label: r.field_section, icon: Wallet };
              return (
                <tr key={r.id}>
                  <td className="font-semibold">{empMap[r.employee_id] ?? "Worker"}</td>
                  <td>{s.label}</td>
                  <td>{r.effective_at ? fmt(r.effective_at) : "—"} · <span className="text-primary">{r.effective_at ? countdown(r.effective_at) : ""}</span></td>
                  <td className="text-right"><Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>Cancel</Button></td>
                </tr>
              );
            })}
          </DesignTable>
        </section>
      )}

      <Dialog open={!!rejecting} onOpenChange={(o) => { if (!o) setRejecting(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Reject change — {rejecting ? (empMap[rejecting.employee_id] ?? "Worker") : ""}</DialogTitle></DialogHeader>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Reason (shown to the worker)…" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>Cancel</Button>
            <Button variant="destructive" disabled={review.isPending} onClick={() => rejecting && review.mutate({ id: rejecting.id, approve: false, reviewNote: note })}>
              {review.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
