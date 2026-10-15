// Service-agreement register: every client's agreement with its value, what's been used, and the
// 80% flag. Drafts are edited and sent; a signed copy is uploaded to mark it signed; a signed
// agreement is varied by drafting the next version (signing it supersedes the old one).
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Loader2, FileSignature, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/display-format";
import { nomineeTypeLabel } from "@/lib/legal-nominee";
import {
  agreementActions, agreementError, lineAmount, linesTotal, STATUS_LABEL, THRESHOLD_LABEL,
  type AgreementLine, type RegisterRow,
} from "@/lib/service-agreements";

const money = (n: number | null | undefined) =>
  `$${Number(n ?? 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

type Filter = "current" | "attention" | "all";

export default function ServiceAgreementsRegister() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>("current");
  const [editing, setEditing] = useState<RegisterRow | null>(null);
  const [varying, setVarying] = useState<RegisterRow | null>(null);
  const [signing, setSigning] = useState<RegisterRow | null>(null);

  const { data: rows = [], isLoading, isError, refetch } = useQuery({
    queryKey: ["service_agreements", tenantId],
    queryFn: async () => {
      const { data, error } = await dbRpc("service_agreement_register", {});
      if (error) throw new Error(error.message);
      return (data ?? []) as RegisterRow[];
    },
    enabled: !!tenantId,
  });

  // Agreements the participant accepted in the care app (typed name + confirmation): the audit
  // trail that stands in for a signed PDF.
  const { data: acceptances, isError: acceptancesFailed } = useQuery({
    queryKey: ["service_agreement_acceptances", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("service_agreement_acceptances")
        .select("agreement_id, typed_name, accepted_at, ip, snapshot_sha256, accepted_role, nominee_type, on_behalf_of_name").limit(1000);
      if (error) throw new Error(error.message);
      return new Map(((data ?? []) as Array<{ agreement_id: string; typed_name: string; accepted_at: string; ip: string | null; snapshot_sha256: string; accepted_role: string; nominee_type: string | null; on_behalf_of_name: string | null }>).map((x) => [x.agreement_id, x]));
    },
    enabled: !!tenantId,
  });

  const shown = useMemo(() => rows.filter((r) => {
    if (filter === "all") return true;
    if (filter === "attention") return r.threshold === "over_80" || r.threshold === "exhausted" || r.threshold === "ending" || r.status === "sent";
    return ["draft", "sent", "signed"].includes(r.status);
  }), [rows, filter]);

  const counts = useMemo(() => ({
    signed: rows.filter((r) => r.status === "signed").length,
    pending: rows.filter((r) => r.status === "draft" || r.status === "sent").length,
    over80: rows.filter((r) => r.threshold === "over_80" || r.threshold === "exhausted").length,
  }), [rows]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["service_agreements"] });
  const run = useMutation({
    mutationFn: async ({ fn, args }: { fn: string; args: Record<string, unknown>; ok: string }) => {
      const { error } = await dbRpc(fn, args);
      if (error) throw new Error(agreementError(error.message));
    },
    onSuccess: (_d, v) => { toast.success(v.ok); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const openSigned = async (docId: string) => {
    const { data } = await dbUntyped.from("client_documents").select("file_path").eq("id", docId).maybeSingle();
    const path = (data as { file_path?: string } | null)?.file_path;
    if (!path) { toast.error("Signed copy not found."); return; }
    const { data: url } = await supabase.storage.from("files").createSignedUrl(path, 600);
    if (url?.signedUrl) window.open(url.signedUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Signed agreements" value={counts.signed} />
        <Stat label="Drafts and awaiting signature" value={counts.pending} />
        <Stat label="Over 80% used" value={counts.over80} tone={counts.over80 ? "warn" : undefined} />
      </div>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2">
          <div>
            <CardTitle>Service agreements</CardTitle>
            <CardDescription>
              Drafted when a care plan is approved. Managers are told when an agreement passes 80% of its value and again at 100%.
            </CardDescription>
          </div>
          <div role="tablist" className="flex gap-1 rounded-md border p-0.5 text-sm">
            {(["current", "attention", "all"] as Filter[]).map((f) => (
              <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}
                className={`rounded px-2 py-1 ${filter === f ? "bg-muted font-medium" : "text-muted-foreground"}`}>
                {f === "current" ? "Current" : f === "attention" ? "Needs attention" : "All"}
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          ) : isError ? (
            <div className="py-8 text-center text-sm text-destructive">Couldn’t load the agreements. <Button size="sm" variant="link" onClick={() => refetch()}>Try again</Button></div>
          ) : shown.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No agreements here yet. Approving a care plan drafts one.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Client</th>
                    <th className="py-2 pr-3 font-medium">Term</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium text-right">Value</th>
                    <th className="py-2 pr-3 font-medium w-48">Used</th>
                    <th className="py-2 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {shown.map((r) => {
                    const a = agreementActions(r);
                    return (
                      <tr key={r.id} className="align-top">
                        <td className="py-2 pr-3">
                          <div className="font-medium">{r.client_name}</div>
                          <div className="text-xs text-muted-foreground">
                            Version {r.version}{r.parent_id ? " · variation" : ""}{r.notes ? ` · ${r.notes}` : ""}
                          </div>
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">{formatDate(r.start_date)} – {formatDate(r.end_date)}</td>
                        <td className="py-2 pr-3">
                          <Badge variant={r.status === "signed" ? "default" : "outline"}>{STATUS_LABEL[r.status]}</Badge>
                          {r.open_variation_id && <div className="mt-1 text-xs text-muted-foreground">Variation in progress</div>}
                          {(() => {
                            const acc = acceptances?.get(r.id);
                            if (acc) return (
                              <div className="mt-1 text-xs text-muted-foreground" title={`Record hash ${acc.snapshot_sha256}`}>
                                Accepted in the app by {acc.typed_name}{acc.accepted_role === "nominee" ? ` (${nomineeTypeLabel(acc.nominee_type)}, on behalf of ${acc.on_behalf_of_name ?? "the participant"})` : ""} · {new Date(acc.accepted_at).toLocaleString()}{acc.ip ? ` · IP ${acc.ip}` : ""}
                              </div>
                            );
                            if (acceptancesFailed && r.status === "signed" && !r.signed_document_id) return <div className="mt-1 text-xs text-destructive">Couldn’t load the acceptance record.</div>;
                            return null;
                          })()}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{money(r.total_value)}</td>
                        <td className="py-2 pr-3">
                          {r.pct_used == null ? <span className="text-xs text-muted-foreground">—</span> : (
                            <div className="space-y-1">
                              <Progress value={Math.min(100, r.pct_used)} className="h-2" aria-label={`${r.pct_used}% used`} />
                              <div className={`text-xs ${r.threshold === "over_80" || r.threshold === "exhausted" ? "text-destructive font-medium" : "text-muted-foreground"}`}>
                                {r.pct_used}% · {money(r.spent)}{r.threshold && r.threshold !== "ok" ? ` · ${THRESHOLD_LABEL[r.threshold]}` : ""}
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="py-2">
                          <div className="flex flex-wrap justify-end gap-1">
                            {a.edit && <Button size="sm" variant="outline" onClick={() => setEditing(r)}>Edit</Button>}
                            {a.send && <Button size="sm" variant="outline" disabled={run.isPending}
                              onClick={() => run.mutate({ fn: "send_service_agreement", args: { _agreement_id: r.id }, ok: "Sent for signing." })}>Send</Button>}
                            {a.sign && <Button size="sm" onClick={() => setSigning(r)}><FileSignature className="mr-1 h-3.5 w-3.5" />Signed</Button>}
                            {a.vary && <Button size="sm" variant={r.threshold === "over_80" || r.threshold === "exhausted" ? "default" : "outline"} onClick={() => setVarying(r)}>Vary</Button>}
                            {r.signed_document_id && <Button size="sm" variant="ghost" onClick={() => openSigned(r.signed_document_id!)}>View signed</Button>}
                            {a.cancel && <Button size="sm" variant="ghost" disabled={run.isPending}
                              onClick={() => { if (window.confirm("Cancel this agreement?")) run.mutate({ fn: "cancel_service_agreement_draft", args: { _agreement_id: r.id }, ok: "Agreement cancelled." }); }}>Cancel</Button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {editing && <EditDraftDialog row={editing} onClose={() => { setEditing(null); refresh(); }} />}
      {varying && <VaryDialog row={varying} onClose={() => { setVarying(null); refresh(); }} />}
      {signing && tenantId && <SignedDialog row={signing} tenantId={tenantId} onClose={() => { setSigning(null); refresh(); }} />}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "warn" }) {
  return (
    <Card>
      <CardContent className="py-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className={`text-2xl font-semibold tabular-nums ${tone === "warn" ? "text-destructive" : ""}`}>{value}</div>
      </CardContent>
    </Card>
  );
}

export function EditDraftDialog({ row, onClose }: { row: RegisterRow; onClose: () => void }) {
  const [lines, setLines] = useState<AgreementLine[]>(row.lines?.length ? row.lines : [{ description: "" }]);
  const [start, setStart] = useState(row.start_date ?? "");
  const [end, setEnd] = useState(row.end_date ?? "");
  const [notes, setNotes] = useState(row.notes ?? "");
  const setLine = (i: number, patch: Partial<AgreementLine>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch, ...("hours" in patch || "unit_price" in patch ? { amount: null } : {}) } : l)));
  const num = (v: string) => (v.trim() === "" ? null : Number(v));

  const save = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("update_service_agreement_draft", {
        _agreement_id: row.id, _lines: lines.filter((l) => l.description.trim() || lineAmount(l) > 0),
        _start_date: start || null, _end_date: end || null, _notes: notes,
      });
      if (error) throw new Error(agreementError(error.message));
    },
    onSuccess: () => { toast.success("Draft saved."); onClose(); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit agreement — {row.client_name}</DialogTitle>
          <DialogDescription>Version {row.version}. Amount is hours × price unless you enter an amount.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="sa-start">Start</Label><Input id="sa-start" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></div>
          <div><Label htmlFor="sa-end">End</Label><Input id="sa-end" type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
        </div>
        <div className="space-y-2">
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-12 gap-2 items-end">
              <div className="col-span-12 sm:col-span-4"><Label className="text-xs">Support</Label>
                <Input value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></div>
              <div className="col-span-6 sm:col-span-2"><Label className="text-xs">Item code</Label>
                <Input value={l.item_code ?? ""} onChange={(e) => setLine(i, { item_code: e.target.value })} /></div>
              <div className="col-span-3 sm:col-span-1"><Label className="text-xs">Hours</Label>
                <Input inputMode="decimal" value={l.hours ?? ""} onChange={(e) => setLine(i, { hours: num(e.target.value) })} /></div>
              <div className="col-span-3 sm:col-span-2"><Label className="text-xs">Price</Label>
                <Input inputMode="decimal" value={l.unit_price ?? ""} onChange={(e) => setLine(i, { unit_price: num(e.target.value) })} /></div>
              <div className="col-span-10 sm:col-span-2"><Label className="text-xs">Amount</Label>
                <Input inputMode="decimal" value={l.amount ?? lineAmount(l)} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, amount: num(e.target.value) } : x)))} /></div>
              <Button type="button" size="icon" variant="ghost" className="col-span-2 sm:col-span-1" aria-label="Remove line"
                onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
            </div>
          ))}
          <Button type="button" size="sm" variant="outline" onClick={() => setLines((ls) => [...ls, { description: "" }])}>
            <Plus className="mr-1 h-3.5 w-3.5" />Add line
          </Button>
        </div>
        <div><Label htmlFor="sa-notes">Notes</Label><Textarea id="sa-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        <DialogFooter className="items-center gap-3">
          <span className="mr-auto text-sm">Total <span className="font-semibold tabular-nums">{money(linesTotal(lines))}</span></span>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save draft</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function VaryDialog({ row, onClose }: { row: RegisterRow; onClose: () => void }) {
  const [reason, setReason] = useState(row.threshold === "over_80" || row.threshold === "exhausted" ? "Agreement value nearly used" : "");
  const vary = useMutation({
    mutationFn: async () => {
      const { error } = await dbRpc("create_service_agreement_variation", { _agreement_id: row.id, _reason: reason });
      if (error) throw new Error(agreementError(error.message));
    },
    onSuccess: () => { toast.success("Variation drafted — edit it, then send it for signing."); onClose(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Vary agreement — {row.client_name}</DialogTitle>
          <DialogDescription>
            Drafts version {row.version + 1} as a copy of this one. The current agreement stays in force until the variation is signed.
          </DialogDescription>
        </DialogHeader>
        <div><Label htmlFor="sa-reason">Reason</Label><Textarea id="sa-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => vary.mutate()} disabled={vary.isPending || !reason.trim()}>Draft variation</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SignedDialog({ row, tenantId, onClose }: { row: RegisterRow; tenantId: string; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const sign = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Choose the signed copy.");
      const path = `client-docs/${tenantId}/${row.client_id}/${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_")}`;
      const { error: upErr } = await supabase.storage.from("files").upload(path, file);
      if (upErr) throw upErr;
      const { error } = await dbRpc("record_service_agreement_signed", { _agreement_id: row.id, _file_path: path, _file_name: file.name });
      if (error) throw new Error(agreementError(error.message));
    },
    onSuccess: () => { toast.success(row.parent_id ? "Variation signed — it replaces the previous version." : "Agreement signed."); onClose(); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Record signed agreement — {row.client_name}</DialogTitle>
          <DialogDescription>Upload the signed copy. It is filed in the client’s documents and counts for onboarding.</DialogDescription>
        </DialogHeader>
        <Input type="file" accept=".pdf,image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button onClick={() => sign.mutate()} disabled={sign.isPending || !file}>{sign.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Mark signed</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
