import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { QueryError } from "@/components/QueryError";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Loader2, Plus, ShieldAlert, FileDown, Send, FileText } from "lucide-react";
import { toast } from "sonner";
import { startApproval } from "@/lib/approval-engine";
import { getClientPii } from "@/lib/client-pii";
import { printRpAuthorisationForm, printRpUseRecord, practiceLabel } from "@/lib/sil-forms";
import RpComplianceSection from "@/components/client-management/RpComplianceSection";
import { segmentOf, terminologyFor } from "@/lib/segment-config";

const PRACTICE_TYPES = ["seclusion", "chemical", "mechanical", "physical", "environmental", "psychosocial"];
const statusColor: Record<string, string> = { draft: "bg-muted text-muted-foreground", pending: "bg-warning/15 text-warning-emphasis", authorised: "bg-success/15 text-success", rejected: "bg-destructive/10 text-destructive", expired: "bg-muted text-muted-foreground" };

interface Rpa { id: string; client_id: string | null; practice_type: string; description: string; bsp_reference: string | null; risk_level: string | null; frequency: string | null; authoriser: string | null; review_date: string | null; status: string; clients?: { name: string | null; ndis_number?: string | null } | null; }

/** Restrictive practice authorisations (SIL). Create → submit through the approval engine
 *  (BSP → clinical → guardian → filed) → download the authorisation form + use-record log. */
export default function RestrictivePracticeTab({ segment }: { segment?: string } = {}) {
  const { tenant, user } = useAuth();
  // "SIL" (Supported Independent Living) is an NDIS accommodation type — it means
  // nothing in aged care, where restrictive practices sit under the Aged Care Quality
  // Standards. Label follows the segment; the records and forms are unchanged.
  const seg = segmentOf(segment ?? null);
  const t = terminologyFor(seg);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ client_id: "", practice_type: "physical", description: "", bsp_reference: "", risk_level: "medium", frequency: "", authoriser: "", review_date: "" });

  const { data: clients = [] } = useQuery({
    queryKey: ["rp_clients", tenant?.id],
    queryFn: async () => { const { data, error } = await dbUntyped.from("clients").select("id, name").eq("tenant_id", tenant!.id).is("deleted_at", null).order("name");
    if (error) throw error; return (data ?? []) as { id: string; name: string }[]; },
    enabled: !!tenant,
  });

  const { data: rows = [], isLoading, error: rowsError, refetch: refetchRows, isFetching: rowsFetching } = useQuery({
    queryKey: ["restrictive_practices", tenant?.id],
    meta: { errorInline: true },
    queryFn: async (): Promise<Rpa[]> => {
      const { data, error } = await dbUntyped.from("restrictive_practice_authorisations")
        .select("id, client_id, practice_type, description, bsp_reference, risk_level, frequency, authoriser, review_date, status")
        .eq("tenant_id", tenant!.id).order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []) as Rpa[];
    },
    enabled: !!tenant,
  });

  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const cinfo = (id: string | null) => (id ? clientMap.get(id) : undefined);

  const create = useMutation({
    mutationFn: async () => {
      if (!tenant) throw new Error("No tenant");
      if (!form.description.trim()) throw new Error("Describe the restrictive practice");
      await dbUntyped.from("restrictive_practice_authorisations").insert({
        tenant_id: tenant.id, client_id: form.client_id || null, practice_type: form.practice_type,
        description: form.description.trim(), bsp_reference: form.bsp_reference || null, risk_level: form.risk_level || null,
        frequency: form.frequency || null, authoriser: form.authoriser || null, review_date: form.review_date || null,
        status: "draft", created_by: user?.id ?? null,
      });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["restrictive_practices"] }); setOpen(false); setForm({ client_id: "", practice_type: "physical", description: "", bsp_reference: "", risk_level: "medium", frequency: "", authoriser: "", review_date: "" }); toast.success("Restrictive practice recorded (draft)"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const submit = useMutation({
    mutationFn: async (r: Rpa) => {
      const id = await startApproval("restrictive_practice", r.id, `Restrictive practice: ${practiceLabel(r.practice_type)} — ${cinfo(r.client_id)?.name || t.person}`);
      await dbUntyped.from("restrictive_practice_authorisations").update({ status: "pending", updated_at: new Date().toISOString() }).eq("id", r.id);
      return id;
    },
    onSuccess: (id) => { qc.invalidateQueries({ queryKey: ["restrictive_practices"] }); toast.success(id ? "Submitted for authorisation — track in Approvals → My approvals" : "Marked pending — configure a 'restrictive_practice' workflow in Approvals → Workflows to route it"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const formData = (r: Rpa) => ({ clientName: cinfo(r.client_id)?.name ?? undefined, practiceType: r.practice_type, description: r.description, bspReference: r.bsp_reference ?? undefined, riskLevel: r.risk_level ?? undefined, frequency: r.frequency ?? undefined, authoriser: r.authoriser ?? undefined, reviewDate: r.review_date ?? undefined, tenantName: tenant?.name });

  // NDIS number is encrypted at rest — decrypt (staff-gated, audit-logged) at print time so the
  // official SIL authorisation form carries the real value.
  const printForm = async (r: Rpa) => {
    const pii = r.client_id ? await getClientPii(r.client_id) : { ndis_number: null };
    printRpAuthorisationForm({ ...formData(r), ndisNumber: pii.ndis_number ?? undefined });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><ShieldAlert className="h-5 w-5" /> Restrictive practices</h2>
          <p className="text-sm text-muted-foreground">
            Record and authorise regulated restrictive practices{" "}
            {seg === "aged_care" ? "under the Aged Care Quality Standards" : "(SIL)"}. Submit routes
            through the approval engine; download the forms for sign-off and daily use records.
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => printRpUseRecord(undefined, tenant?.name)}><FileText className="h-4 w-4 mr-1" /> Blank use record</Button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4 mr-1" /> Record RP</Button></DialogTrigger>
            <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
              <DialogHeader><DialogTitle>Record a restrictive practice</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1"><Label className="text-xs">{t.personTitle}</Label>
                    <Select value={form.client_id} onValueChange={(v) => setForm((f) => ({ ...f, client_id: v }))}>
                      <SelectTrigger><SelectValue placeholder="Select" /></SelectTrigger>
                      <SelectContent>{clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1"><Label className="text-xs">Practice type</Label>
                    <Select value={form.practice_type} onValueChange={(v) => setForm((f) => ({ ...f, practice_type: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{PRACTICE_TYPES.map((t) => <SelectItem key={t} value={t}>{practiceLabel(t)}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-1"><Label className="text-xs">Description (use, triggers, least-restrictive alternatives)</Label>
                  <Textarea rows={3} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} /></div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1"><Label className="text-xs">BSP reference</Label><Input value={form.bsp_reference} onChange={(e) => setForm((f) => ({ ...f, bsp_reference: e.target.value }))} /></div>
                  <div className="space-y-1"><Label className="text-xs">Risk level</Label>
                    <Select value={form.risk_level} onValueChange={(v) => setForm((f) => ({ ...f, risk_level: v }))}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>{["low", "medium", "high"].map((r) => <SelectItem key={r} value={r} className="capitalize">{r}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1"><Label className="text-xs">Expected frequency</Label><Input value={form.frequency} onChange={(e) => setForm((f) => ({ ...f, frequency: e.target.value }))} placeholder="e.g. as needed" /></div>
                  <div className="space-y-1"><Label className="text-xs">Review date</Label><Input type="date" value={form.review_date} onChange={(e) => setForm((f) => ({ ...f, review_date: e.target.value }))} /></div>
                </div>
                <div className="space-y-1"><Label className="text-xs">Authoriser (guardian)</Label><Input value={form.authoriser} onChange={(e) => setForm((f) => ({ ...f, authoriser: e.target.value }))} /></div>
              </div>
              <DialogFooter><Button onClick={() => create.mutate()} disabled={create.isPending}>{create.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Save draft</Button></DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {rowsError ? <QueryError what="restrictive practice authorisations" error={rowsError} onRetry={() => void refetchRows()} retrying={rowsFetching} />
      : isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      : rows.length === 0 ? <Card><CardContent className="py-10 text-center text-muted-foreground text-sm">No restrictive practices recorded.</CardContent></Card>
      : <div className="grid gap-2">{rows.map((r) => (
          <Card key={r.id}><CardContent className="p-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium text-sm">{practiceLabel(r.practice_type)} <span className="text-muted-foreground font-normal">· {cinfo(r.client_id)?.name || "—"}</span></p>
              <p className="text-xs text-muted-foreground line-clamp-2">{r.description}</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">{r.bsp_reference ? `BSP ${r.bsp_reference} · ` : ""}{r.risk_level ? `${r.risk_level} risk · ` : ""}{r.review_date ? `review ${r.review_date}` : ""}</p>
            </div>
            <div className="flex flex-col items-end gap-1.5 shrink-0">
              <Badge className={statusColor[r.status] || ""}>{r.status}</Badge>
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" className="h-7 text-xs" title="Download authorisation form" onClick={() => printForm(r)}><FileDown className="h-3.5 w-3.5 mr-1" /> Form</Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs" title={`Download blank use record for this ${t.person}`} onClick={() => printRpUseRecord(cinfo(r.client_id)?.name ?? undefined, tenant?.name)}><FileText className="h-3.5 w-3.5" /></Button>
                {r.status === "draft" && <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => submit.mutate(r)} disabled={submit.isPending}><Send className="h-3.5 w-3.5 mr-1" /> Submit</Button>}
              </div>
            </div>
          </CardContent></Card>
        ))}</div>}

      {/* Statutory cycles: the use log, the monthly report to the Commissioner
          (nil months included), and BSP interim/comprehensive clocks. */}
      <RpComplianceSection practiceTypes={PRACTICE_TYPES} />
    </div>
  );
}
