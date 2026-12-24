import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Loader2, Clock, Plus, AlertCircle, CheckCircle2 } from "lucide-react";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";

// Residential aged-care Care Minutes: log actual RN/EN/PCW minutes per resident/day and compare
// against the mandated targets. FAIL-CLOSED — if no official targets are loaded, we show a clear
// notice and never invent a target.

interface Entry {
  id: string; client_id: string; entry_date: string;
  rn_minutes: number; en_minutes: number; pcw_minutes: number;
  clients?: { name: string | null } | null;
}
interface Target { rn_minutes_target: number; total_minutes_target: number; source: string | null; effective_from: string; }

const num = (v: string) => { const n = parseFloat(v); return Number.isFinite(n) && n >= 0 ? n : 0; };

export function CareMinutesTab() {
  const { tenant, hasRole } = useAuth();
  // Mandatory care minutes are a RESIDENTIAL target (per resident, per day). Support at
  // Home has no care-minutes obligation.
  const { residentialAgedCare, isLoading: capsLoading } = useTenantCapabilities();
  const tenantId = tenant?.id;
  const isAdmin = hasRole("company_admin") || hasRole("platform_admin") || hasRole("manager");
  const qc = useQueryClient();
  const today = orgToday();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ client_id: "", entry_date: today, rn_minutes: "", en_minutes: "", pcw_minutes: "" });
  const [targetOpen, setTargetOpen] = useState(false);
  const [targetForm, setTargetForm] = useState({ effective_from: today, rn_minutes_target: "", total_minutes_target: "", source: "" });

  // Aged-care residents
  const { data: residents = [] } = useQuery({
    queryKey: ["aged_care_residents", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name")
        .eq("tenant_id", tenantId!).eq("segment", "aged_care").is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string | null }[];
    },
    enabled: !!tenantId,
  });

  // Current-effective sector-baseline target (an_acc_class IS NULL). Empty → fail-closed.
  const { data: target = null } = useQuery({
    queryKey: ["care_minute_target", tenantId, today],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("care_minute_targets")
        .select("rn_minutes_target, total_minutes_target, source, effective_from")
        .eq("tenant_id", tenantId!).is("an_acc_class", null)
        .lte("effective_from", today)
        .or(`effective_to.is.null,effective_to.gte.${today}`)
        .order("effective_from", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return (data as Target | null) ?? null;
    },
    enabled: !!tenantId,
  });

  const { data: entries = [], isLoading, isError } = useQuery({
    queryKey: ["care_minute_entries", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("care_minute_entries")
        .select("id, client_id, entry_date, rn_minutes, en_minutes, pcw_minutes, clients:client_id(name)")
        .eq("tenant_id", tenantId!).order("entry_date", { ascending: false }).limit(200);
      if (error) throw error;
      return (data ?? []) as unknown as Entry[];
    },
    enabled: !!tenantId,
  });

  const save = useMutation({
    mutationFn: async () => {
      if (!form.client_id) throw new Error("Pick a resident");
      const { error } = await dbUntyped.from("care_minute_entries").upsert({
        tenant_id: tenantId!, client_id: form.client_id, entry_date: form.entry_date,
        rn_minutes: num(form.rn_minutes), en_minutes: num(form.en_minutes), pcw_minutes: num(form.pcw_minutes),
        recorded_by: (await supabase.auth.getUser()).data.user?.id ?? null, updated_at: new Date().toISOString(),
      }, { onConflict: "client_id,entry_date" });
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["care_minute_entries"] }); setOpen(false); setForm({ client_id: "", entry_date: today, rn_minutes: "", en_minutes: "", pcw_minutes: "" }); toast.success("Care minutes recorded"); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save"),
  });

  // Admin loads the OFFICIAL sector-baseline target (an_acc_class null). Numbers come from
  // health.gov.au — the operator types them in; nothing is assumed.
  const saveTarget = useMutation({
    mutationFn: async () => {
      const rn = num(targetForm.rn_minutes_target), total = num(targetForm.total_minutes_target);
      if (!(rn > 0) || !(total > 0)) throw new Error("Enter both RN and total minute targets");
      const { error } = await dbUntyped.from("care_minute_targets").insert({
        tenant_id: tenantId!, effective_from: targetForm.effective_from, an_acc_class: null,
        rn_minutes_target: rn, total_minutes_target: total, source: targetForm.source || null,
      });
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["care_minute_target"] }); setTargetOpen(false); setTargetForm({ effective_from: today, rn_minutes_target: "", total_minutes_target: "", source: "" }); toast.success("Care-minute target saved"); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save target"),
  });

  const rows = useMemo(() => entries.map((e) => {
    const total = Number(e.rn_minutes) + Number(e.en_minutes) + Number(e.pcw_minutes);
    const rnMet = target ? Number(e.rn_minutes) >= target.rn_minutes_target : null;
    const totalMet = target ? total >= target.total_minutes_target : null;
    return { ...e, total, rnMet, totalMet };
  }), [entries, target]);

  // Placed after every hook so the guard can never change the hook order.
  if (!capsLoading && !residentialAgedCare) {
    return (
      <div className="rounded-md border border-border p-6 text-sm text-muted-foreground">
        <p className="font-medium text-foreground">Residential aged care is not enabled</p>
        <p className="mt-1">
          Mandatory care minutes are a residential aged-care target and do not apply to Support at
          Home. Switch it on in Settings → Care Services if you run a residential service.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2"><Clock className="h-5 w-5 text-primary" /> Care Minutes</h2>
          <p className="text-sm text-muted-foreground">Mandated RN + total care minutes per resident per day (residential AN-ACC).</p>
        </div>
        <div className="flex gap-2">
        {isAdmin && (
          <Dialog open={targetOpen} onOpenChange={setTargetOpen}>
            <DialogTrigger asChild><Button variant="outline"><Clock className="h-4 w-4 mr-1.5" /> Set target</Button></DialogTrigger>
            <DialogContent>
              <DialogHeader><DialogTitle>Set care-minute target</DialogTitle></DialogHeader>
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">Enter the official mandated targets (per resident/day) from health.gov.au. These are never assumed.</p>
                <div className="space-y-1.5"><Label>Effective from</Label>
                  <Input type="date" value={targetForm.effective_from} onChange={(e) => setTargetForm((f) => ({ ...f, effective_from: e.target.value }))} /></div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5"><Label className="text-xs">RN minutes target</Label><Input type="number" min="0" value={targetForm.rn_minutes_target} onChange={(e) => setTargetForm((f) => ({ ...f, rn_minutes_target: e.target.value }))} /></div>
                  <div className="space-y-1.5"><Label className="text-xs">Total minutes target</Label><Input type="number" min="0" value={targetForm.total_minutes_target} onChange={(e) => setTargetForm((f) => ({ ...f, total_minutes_target: e.target.value }))} /></div>
                </div>
                <div className="space-y-1.5"><Label className="text-xs">Source (optional)</Label><Input placeholder="e.g. health.gov.au care-minute targets 2025-26" value={targetForm.source} onChange={(e) => setTargetForm((f) => ({ ...f, source: e.target.value }))} /></div>
                <Button className="w-full" disabled={saveTarget.isPending} onClick={() => saveTarget.mutate()}>
                  {saveTarget.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Save target
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )}
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild><Button disabled={residents.length === 0}><Plus className="h-4 w-4 mr-1.5" /> Record minutes</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Record care minutes</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>Resident</Label>
                <Select value={form.client_id} onValueChange={(v) => setForm((f) => ({ ...f, client_id: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select resident" /></SelectTrigger>
                  <SelectContent>{residents.map((r) => <SelectItem key={r.id} value={r.id}>{r.name || "—"}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5"><Label>Date</Label>
                <Input type="date" value={form.entry_date} onChange={(e) => setForm((f) => ({ ...f, entry_date: e.target.value }))} /></div>
              <div className="grid grid-cols-3 gap-3">
                <div className="space-y-1.5"><Label className="text-xs">RN min</Label><Input type="number" min="0" value={form.rn_minutes} onChange={(e) => setForm((f) => ({ ...f, rn_minutes: e.target.value }))} /></div>
                <div className="space-y-1.5"><Label className="text-xs">EN min</Label><Input type="number" min="0" value={form.en_minutes} onChange={(e) => setForm((f) => ({ ...f, en_minutes: e.target.value }))} /></div>
                <div className="space-y-1.5"><Label className="text-xs">PCW min</Label><Input type="number" min="0" value={form.pcw_minutes} onChange={(e) => setForm((f) => ({ ...f, pcw_minutes: e.target.value }))} /></div>
              </div>
              <Button className="w-full" disabled={save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null} Save
              </Button>
            </div>
          </DialogContent>
        </Dialog>
        </div>
      </div>

      {!target && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning-emphasis" />
          <span>No care-minute targets loaded. Actuals are recorded, but compliance (met/short) can't be shown until an admin loads the official targets from health.gov.au. Targets are never assumed.</span>
        </div>
      )}
      {target && (
        <div className="rounded-lg border border-border bg-secondary/30 p-3 text-sm">
          <span className="text-muted-foreground">Current target /resident/day:</span>{" "}
          <span className="font-medium">RN {target.rn_minutes_target} min · Total {target.total_minutes_target} min</span>
          {target.source && <span className="text-xs text-muted-foreground"> · {target.source}</span>}
        </div>
      )}

      {residents.length === 0 && (
        <p className="text-sm text-muted-foreground">No aged-care residents yet. Add clients with the Aged Care segment to record their care minutes.</p>
      )}

      <Card><CardHeader className="pb-2"><CardTitle className="text-sm">Recent entries</CardTitle></CardHeader>
        <CardContent className="p-0">
          {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
          : isError ? <div className="p-4 text-sm text-destructive">Couldn't load entries.</div>
          : rows.length === 0 ? <div className="p-6 text-center text-sm text-muted-foreground">No care-minute entries yet.</div>
          : (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Date</TableHead><TableHead>Resident</TableHead><TableHead className="text-right">RN</TableHead>
                <TableHead className="text-right">EN</TableHead><TableHead className="text-right">PCW</TableHead>
                <TableHead className="text-right">Total</TableHead><TableHead>Target</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap">{r.entry_date}</TableCell>
                    <TableCell>{r.clients?.name || "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.rn_minutes}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.en_minutes}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.pcw_minutes}</TableCell>
                    <TableCell className="text-right tabular-nums font-medium">{r.total}</TableCell>
                    <TableCell>
                      {r.rnMet === null ? <span className="text-xs text-muted-foreground">—</span> : (
                        <div className="flex gap-1">
                          <Badge variant="secondary" className={r.rnMet ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive"}>
                            {r.rnMet ? <CheckCircle2 className="h-3 w-3 mr-0.5" /> : <AlertCircle className="h-3 w-3 mr-0.5" />}RN
                          </Badge>
                          <Badge variant="secondary" className={r.totalMet ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive"}>
                            {r.totalMet ? <CheckCircle2 className="h-3 w-3 mr-0.5" /> : <AlertCircle className="h-3 w-3 mr-0.5" />}Total
                          </Badge>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
