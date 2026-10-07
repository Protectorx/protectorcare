// Restricted payments — Desktop design → Tenant Admin (tenant-visible: it is the tenant's own
// payment guardrail). Payees under restriction; plan-manager payment runs refuse them. A release
// takes a request and, while the dual-factor override is on, a second Tier 2 approver — both at
// MFA level. Every step is audit-logged by the RPCs.
import { QueryError } from "@/components/QueryError";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { DesignTable, Loading, TableEmpty } from "@/components/admin/design";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { formatDate } from "@/lib/display-format";
import { formatAbn, rpcMessage } from "@/lib/admin-design";

type Restriction = {
  id: string; payee_name: string; payee_abn: string | null; reason: string; status: "restricted" | "release_requested" | "cleared";
  restricted_at: string; restricted_by_name: string | null;
  release_requested_at: string | null; release_requested_by: string | null; release_requested_by_name: string | null; release_note: string | null;
  cleared_at: string | null; cleared_by_name: string | null;
  held_count: number; held_value: number; dual_factor: boolean;
};

type HeldInvoice = { intake_id: string; invoice_number: string | null; invoice_date: string | null; participant_name: string | null; total: number | null; status: string };

const money = (n: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n) || 0);

export default function RestrictedPayments() {
  const { tenantId, user, aal } = useAuth();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: "", abn: "", reason: "" });
  const [releasing, setReleasing] = useState<Restriction | null>(null);
  const [note, setNote] = useState("");
  const [viewing, setViewing] = useState<Restriction | null>(null);

  // The invoices a restriction is holding — the evidence behind the held value on each card.
  const { data: held = [], isLoading: heldLoading, error: heldError } = useQuery({
    queryKey: ["restricted_held_invoices", viewing?.id],
    queryFn: async () => {
      const { data, error } = await dbRpc<HeldInvoice[]>("list_restricted_held_invoices", { _restriction_id: viewing!.id });
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
    enabled: !!viewing,
  });

  const { data: rows = [], isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["payment_restrictions", tenantId],
    queryFn: async () => {
      const { data, error } = await dbRpc<Restriction[]>("list_payment_restrictions");
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
    enabled: !!tenantId,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["payment_restrictions"] });

  const restrict = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("restrict_payee", { _payee_name: form.name, _payee_abn: form.abn || null, _reason: form.reason });
      if (error) throw new Error(rpcMessage(error.message));
    },
    onSuccess: () => { toast.success("Payee restricted — payment runs will hold them. Audit-logged."); setAdding(false); setForm({ name: "", abn: "", reason: "" }); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const request = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<string>("request_payment_release", { _id: releasing!.id, _note: note || null });
      if (error) throw new Error(rpcMessage(error.message));
      return data;
    },
    onSuccess: (st) => {
      toast.success(st === "cleared" ? "Released — normal payment terms restored. Audit-logged." : "Release requested — awaiting a second Tier 2 approver with MFA.");
      setReleasing(null); setNote(""); refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const approve = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await dbRpc("approve_payment_release", { _id: id });
      if (error) throw new Error(rpcMessage(error.message));
    },
    onSuccess: () => { toast.success("Release approved — payments can go out on the next run. Audit-logged."); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const needsMfa = aal?.current !== "aal2";

  return (
    <div className="space-y-5">
      <Helmet><title>Restricted payments — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Restricted payments"
        description="Entities under payment restriction — nothing releases without Tier 2 dual-approval."
        actions={<Button className="min-h-[42px]" onClick={() => setAdding(true)}>+ Restrict a payee</Button>}
      />
      {needsMfa && (
        <p className="border-l-2 border-primary pl-3 text-xs text-foreground/70">
          Releasing a payment needs a session verified with two-factor authentication. <Link to="/settings?tab=security" className="underline">Turn MFA on in Settings → Security</Link> (or sign in again with your code) before you request or approve a release.
        </p>
      )}

      {error ? <QueryError what="payment restrictions" error={error} onRetry={() => void refetch()} retrying={isFetching} /> : isLoading ? <Loading /> : rows.length === 0 ? (
        <p className="border-2 border-dashed border-border p-8 text-center text-sm text-muted-foreground">No payees are under payment restriction.</p>
      ) : (
        <div className="flex max-w-4xl flex-col gap-3">
          {rows.map((r) => {
            const mine = r.release_requested_by === user?.id;
            const held = r.status === "cleared" ? null
              : r.payee_abn ? (r.held_count > 0 ? `${money(r.held_value)} across ${r.held_count} invoice${r.held_count === 1 ? "" : "s"} held` : "No invoices from this payee waiting")
              : "No ABN recorded — payment runs match payees by ABN";
            return (
              <WorkspaceCard
                key={r.id}
                className="border-2 border-border"
                kicker={r.status === "cleared"
                  ? `Cleared ${r.cleared_at ? formatDate(r.cleared_at) : ""}`
                  : `Restricted since ${formatDate(r.restricted_at)} · ${r.reason}`}
                title={`${r.payee_name}${r.status === "cleared" ? "" : " — payments held"}`}
                meta={<>
                  {r.payee_abn && <>ABN {formatAbn(r.payee_abn)} · </>}
                  {r.status === "cleared"
                    ? `Normal payment terms restored${r.cleared_by_name ? ` · approved by ${r.cleared_by_name}` : ""}`
                    : held}
                  {r.status === "release_requested" && <> · release requested by {r.release_requested_by_name ?? "a manager"}{r.release_note ? ` — “${r.release_note}”` : ""}</>}
                </>}
                tag={r.status === "cleared" ? "Cleared" : r.status === "release_requested" ? "Awaiting 2nd approver" : "Restricted"}
                tone={r.status === "cleared" ? "neutral" : r.status === "release_requested" ? "outline" : "accent"}
                actions={r.status === "cleared" ? undefined : <>
                  {r.status === "restricted" ? (
                    <Button className="min-h-[42px]" onClick={() => { setReleasing(r); setNote(""); }}>
                      {r.dual_factor ? "Release (needs 2nd approver)" : "Release"}
                    </Button>
                  ) : (
                    <Button className="min-h-[42px]" disabled={mine || approve.isPending} onClick={() => approve.mutate(r.id)}
                      title={mine ? "A different Tier 2 approver must approve" : undefined}>
                      {mine ? "Waiting for a second approver" : "Approve release"}
                    </Button>
                  )}
                  {r.held_count > 0 && <Button variant="outline" className="min-h-[42px]" onClick={() => setViewing(r)}>View held invoices</Button>}
                </>}
              />
            );
          })}
        </div>
      )}

      <Dialog open={!!viewing} onOpenChange={(o) => { if (!o) setViewing(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Held — {viewing?.payee_name}</DialogTitle>
            <DialogDescription>Invoices from this ABN received and not yet in a payment run. They go out on the next run once the restriction is released.</DialogDescription>
          </DialogHeader>
          {heldError ? <QueryError compact what="held invoices" error={heldError} /> : heldLoading ? <Loading /> : (
            <DesignTable cols={["Invoice", "Date", "Participant", "Amount", "Status"]} empty={held.length === 0 ? <TableEmpty>Nothing held.</TableEmpty> : null}>
              {held.map((h) => (
                <tr key={h.intake_id}>
                  <td className="font-semibold">{h.invoice_number ?? "—"}</td>
                  <td>{h.invoice_date ? formatDate(h.invoice_date) : "—"}</td>
                  <td>{h.participant_name ?? "—"}</td>
                  <td className="tabular-nums">{money(Number(h.total ?? 0))}</td>
                  <td>{h.status.replace(/_/g, " ")}</td>
                </tr>
              ))}
            </DesignTable>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restrict a payee</DialogTitle>
            <DialogDescription>Payment runs will refuse invoices from this ABN until the restriction is released.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div><Label htmlFor="rp-name">Payee</Label><Input id="rp-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div><Label htmlFor="rp-abn">ABN</Label><Input id="rp-abn" inputMode="numeric" value={form.abn} onChange={(e) => setForm({ ...form, abn: e.target.value })} placeholder="11 digits" /></div>
            <div><Label htmlFor="rp-reason">Reason</Label><Textarea id="rp-reason" rows={2} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. risk review — evidence requested" /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdding(false)}>Cancel</Button>
            <Button disabled={restrict.isPending || !form.name.trim() || !form.reason.trim()} onClick={() => restrict.mutate()}>Restrict</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!releasing} onOpenChange={(o) => { if (!o) setReleasing(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Release {releasing?.payee_name}</DialogTitle>
            <DialogDescription>
              {releasing?.dual_factor
                ? "Your request goes to a second Tier 2 approver; payments stay held until they approve with MFA."
                : "Dual-factor override is off for the platform — this releases the payee now."}
            </DialogDescription>
          </DialogHeader>
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was resolved (shown to the second approver)…" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setReleasing(null)}>Cancel</Button>
            <Button disabled={request.isPending} onClick={() => request.mutate()}>{releasing?.dual_factor ? "Request release" : "Release"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
