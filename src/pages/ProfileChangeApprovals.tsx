import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Helmet } from "react-helmet-async";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Loader2, ShieldCheck, Check, X, Clock, Wallet, Shield, Heart } from "lucide-react";
import { toast } from "sonner";

type Row = {
  id: string; employee_id: string; field_section: string; requested_changes: Record<string, string>;
  created_at: string; status: string; effective_at: string | null;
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
 *  either side can cancel during it. The RPCs — not this UI — are the security boundary. */
export default function ProfileChangeApprovals() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState<Row | null>(null);
  const [note, setNote] = useState("");

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["profile_change_approvals", tenant?.id],
    queryFn: async (): Promise<Row[]> => {
      const { data, error } = await dbUntyped.from("profile_change_requests")
        .select("id, employee_id, field_section, requested_changes, created_at, status, effective_at")
        .in("status", ["pending", "approved"]).order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Row[];
    },
    enabled: !!tenant,
  });

  const pending = rows.filter((r) => r.status === "pending");
  const queued = rows.filter((r) => r.status === "approved" && !!r.effective_at && new Date(r.effective_at).getTime() > Date.now());

  const empIds = useMemo(() => Array.from(new Set(rows.map((r) => r.employee_id))), [rows]);
  const { data: empMap = {} } = useQuery({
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
      const { error } = await dbRpc("review_profile_change", { p_id: id, p_approve: approve, p_note: reviewNote || null });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["profile_change_approvals"] });
      toast.success(v.approve ? "Approved — bank/super changes apply after a 24h safety window." : "Request rejected.");
      setRejecting(null); setNote("");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancel = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("cancel_profile_change", { p_id: id, p_reason: "cancelled by administrator" });
      if (error) throw new Error(error.message);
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
      <div>
        <h1 className="text-lg font-semibold flex items-center gap-2"><ShieldCheck className="h-5 w-5" /> Profile change approvals</h1>
        <p className="text-sm text-muted-foreground">Worker bank, super and emergency-contact changes awaiting review. Bank &amp; super changes apply only after a 24-hour cooling-off window.</p>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Awaiting review ({pending.length})</CardTitle>
          <CardDescription>Approving a bank/super change starts a 24h window before it takes effect. Emergency-contact changes apply immediately.</CardDescription>
        </CardHeader>
        <CardContent className="p-0 divide-y">
          {isLoading ? <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : pending.length === 0 ? <div className="py-10 text-center text-sm text-muted-foreground">Nothing awaiting review.</div>
          : pending.map((r) => {
            const s = SECTION[r.field_section] ?? { label: r.field_section, icon: Wallet }; const Icon = s.icon;
            return (
              <div key={r.id} className="flex items-center justify-between gap-3 p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium truncate flex items-center gap-1.5"><Icon className="h-3.5 w-3.5 text-muted-foreground" /> {empMap[r.employee_id] ?? "Worker"} <span className="text-muted-foreground font-normal">· {s.label}</span></p>
                  <Changes r={r} />
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Button size="sm" variant="outline" className="text-destructive" disabled={review.isPending} onClick={() => { setRejecting(r); setNote(""); }}><X className="h-4 w-4 mr-1" /> Reject</Button>
                  <Button size="sm" disabled={review.isPending} onClick={() => review.mutate({ id: r.id, approve: true })}><Check className="h-4 w-4 mr-1" /> Approve</Button>
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      {queued.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2"><Clock className="h-4 w-4" /> In cooling-off ({queued.length})</CardTitle>
            <CardDescription>Approved and waiting out the 24h window. Cancel to stop a change before it applies.</CardDescription>
          </CardHeader>
          <CardContent className="p-0 divide-y">
            {queued.map((r) => {
              const s = SECTION[r.field_section] ?? { label: r.field_section, icon: Wallet };
              return (
                <div key={r.id} className="flex items-center justify-between gap-3 p-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{empMap[r.employee_id] ?? "Worker"} <span className="text-muted-foreground font-normal">· {s.label}</span></p>
                    <p className="text-[11px] text-muted-foreground">Takes effect {r.effective_at ? fmt(r.effective_at) : "—"} · <span className="text-warning-emphasis">{r.effective_at ? countdown(r.effective_at) : ""}</span></p>
                  </div>
                  <Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}><X className="h-4 w-4 mr-1" /> Cancel</Button>
                </div>
              );
            })}
          </CardContent>
        </Card>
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
