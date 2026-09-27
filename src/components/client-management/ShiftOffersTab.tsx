import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { rankCandidates, type AllocationCandidate } from "@/lib/worker-allocation-engine";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Megaphone, Loader2, Send, Info } from "lucide-react";
import { toast } from "sonner";
import { humanise } from "@/lib/display-format";

type OpenShift = { id: string; client_id: string; shift_date: string; start_time: string; end_time: string; schads_level: number | null; clients: { name: string; latitude: number | null; longitude: number | null } | null };
type Offer = { id: string; status: string; offered_at: string; responded_at: string | null; shift_id: string; client_shifts: { shift_date: string; start_time: string; end_time: string; clients: { name: string } | null } | null; employees: { full_name: string } | null };

const fmtDate = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const hhmm = (t: string) => t?.slice(0, 5);
const statusVariant: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  pending: "secondary", accepted: "default", declined: "destructive", expired: "outline",
};

export default function ShiftOffersTab() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [broadcast, setBroadcast] = useState<OpenShift | null>(null);

  const { data: openShifts = [], isLoading: loadingOpen } = useQuery({
    queryKey: ["open-shifts", tenant?.id],
    queryFn: async (): Promise<OpenShift[]> => {
      const today = new Date().toISOString().slice(0, 10);
      const { data, error } = await dbUntyped.from("client_shifts")
        .select("id, client_id, shift_date, start_time, end_time, schads_level, clients(name, latitude, longitude)")
        .is("employee_id", null).gte("shift_date", today)
        .not("status", "in", "(cancelled,completed)").order("shift_date").limit(50);
      if (error) throw error;
      return (data ?? []) as OpenShift[];
    },
    enabled: !!tenant,
  });

  const { data: offers = [], isLoading: loadingOffers } = useQuery({
    queryKey: ["shift-offers-monitor", tenant?.id],
    queryFn: async (): Promise<Offer[]> => {
      const { data, error } = await dbUntyped.from("shift_offers")
        .select("id, status, offered_at, responded_at, shift_id, client_shifts(shift_date, start_time, end_time, clients(name)), employees(full_name)")
        .order("offered_at", { ascending: false }).limit(60);
      if (error) throw error;
      return (data ?? []) as Offer[];
    },
    enabled: !!tenant,
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Megaphone className="h-5 w-5 text-muted-foreground" />
        <h3 className="font-semibold">Vacant Shift Board</h3>
      </div>
      <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-2.5 text-xs text-muted-foreground">
        <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
        <span>Broadcast an open shift to eligible workers — the first to accept gets it. Compliance, leave and double-booking are re-checked when they accept, so an override can't bypass them. To assign someone directly instead, use <strong>Rostering</strong>.</span>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Open shifts ({openShifts.length})</CardTitle>
          <CardDescription>Unassigned upcoming shifts you can broadcast.</CardDescription>
        </CardHeader>
        <CardContent className="p-0 divide-y">
          {loadingOpen ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : openShifts.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No open shifts.</p>
          : openShifts.map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{s.clients?.name ?? "Client"}</p>
                <p className="text-[11px] text-muted-foreground">{fmtDate(s.shift_date)} · {hhmm(s.start_time)}–{hhmm(s.end_time)}</p>
              </div>
              <Button size="sm" onClick={() => setBroadcast(s)}><Megaphone className="h-4 w-4 mr-1" /> Broadcast</Button>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Recent offers</CardTitle><CardDescription>Monitor of offers sent to workers.</CardDescription></CardHeader>
        <CardContent className="p-0 divide-y">
          {loadingOffers ? <div className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : offers.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No offers yet.</p>
          : offers.map((o) => (
            <div key={o.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{o.client_shifts?.clients?.name ?? "Client"} <span className="text-muted-foreground font-normal">→ {o.employees?.full_name ?? "Worker"}</span></p>
                <p className="text-[11px] text-muted-foreground">{o.client_shifts ? `${fmtDate(o.client_shifts.shift_date)} · ${hhmm(o.client_shifts.start_time)}–${hhmm(o.client_shifts.end_time)}` : "—"}</p>
              </div>
              <Badge variant={statusVariant[o.status] ?? "secondary"}>{humanise(o.status)}</Badge>
            </div>
          ))}
        </CardContent>
      </Card>

      {broadcast && (
        <BroadcastDialog shift={broadcast} tenantId={tenant?.id ?? ""} onClose={() => setBroadcast(null)}
          onDone={() => { setBroadcast(null); qc.invalidateQueries({ queryKey: ["shift-offers-monitor"] }); }} />
      )}
    </div>
  );
}

function BroadcastDialog({ shift, tenantId, onClose, onDone }: { shift: OpenShift; tenantId: string; onClose: () => void; onDone: () => void }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [note, setNote] = useState("");

  const { data: candidates = [], isLoading } = useQuery({
    queryKey: ["broadcast-candidates", shift.id],
    queryFn: async (): Promise<AllocationCandidate[]> => rankCandidates({
      tenantId, clientId: shift.client_id, shiftDate: shift.shift_date, startTime: shift.start_time, endTime: shift.end_time,
      schadsLevel: shift.schads_level ?? undefined, clientLat: shift.clients?.latitude, clientLng: shift.clients?.longitude,
    }),
    enabled: !!tenantId,
  });

  const { data: allWorkers = [] } = useQuery({
    queryKey: ["broadcast-all-workers", tenantId, showAll],
    queryFn: async (): Promise<{ id: string; full_name: string }[]> => {
      const { data, error } = await dbUntyped.from("employees").select("id, full_name").eq("tenant_id", tenantId).eq("is_active", true).is("deleted_at", null).order("full_name");
      if (error) throw error;
      return (data ?? []) as { id: string; full_name: string }[];
    },
    enabled: showAll && !!tenantId,
  });

  const suggestedIds = new Set(candidates.map((c) => c.employeeId));
  const overrideWorkers = showAll ? allWorkers.filter((w) => !suggestedIds.has(w.id)) : [];

  const toggle = (id: string) => setSelected((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const broadcast = useMutation({
    mutationFn: async () => {
      const ids = Array.from(selected);
      if (ids.length === 0) throw new Error("Select at least one worker.");
      const { data, error } = await dbRpc("broadcast_shift_offer", { p_shift_id: shift.id, p_employee_ids: ids, p_note: note.trim() || null, p_expires_at: null });
      if (error) throw new Error(error.message);
      return data as { offered: number };
    },
    onSuccess: (d) => { toast.success(`Offer sent to ${d?.offered ?? 0} worker${d?.offered === 1 ? "" : "s"}.`); onDone(); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Broadcast shift — {shift.clients?.name ?? "Client"}</DialogTitle>
          <DialogDescription>{fmtDate(shift.shift_date)} · {hhmm(shift.start_time)}–{hhmm(shift.end_time)}. Suggested workers are conflict-free and skill-matched; the first to accept wins.</DialogDescription>
        </DialogHeader>

        <div className="max-h-72 overflow-y-auto space-y-1 pr-1">
          {isLoading ? <div className="py-6 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : candidates.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">No conflict-free workers suggested. Use “Show all workers” to offer anyway.</p>
          : candidates.map((c) => (
            <label key={c.employeeId} className="flex items-center gap-2 rounded-md p-2 hover:bg-accent cursor-pointer">
              <Checkbox checked={selected.has(c.employeeId)} onCheckedChange={() => toggle(c.employeeId)} />
              <span className="text-sm flex-1 truncate">{c.fullName}</span>
              <span className="flex items-center gap-1">
                <Badge variant="outline" className="text-[10px]">score {c.matchScore}</Badge>
                {!c.hasRequiredSkills && <Badge variant="secondary" className="text-[10px]">skills gap</Badge>}
                {c.isExcluded && <Badge variant="destructive" className="text-[10px]">excluded</Badge>}
              </span>
            </label>
          ))}

          {overrideWorkers.length > 0 && (
            <>
              <p className="text-[11px] font-medium text-muted-foreground px-2 pt-2">Other workers (override — hard gates still apply at accept)</p>
              {overrideWorkers.map((w) => (
                <label key={w.id} className="flex items-center gap-2 rounded-md p-2 hover:bg-accent cursor-pointer">
                  <Checkbox checked={selected.has(w.id)} onCheckedChange={() => toggle(w.id)} />
                  <span className="text-sm flex-1 truncate">{w.full_name}</span>
                </label>
              ))}
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Checkbox id="showall" checked={showAll} onCheckedChange={(v) => setShowAll(!!v)} />
          <Label htmlFor="showall" className="text-xs text-muted-foreground">Show all workers (override)</Label>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Note (optional)</Label>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. urgent cover needed" />
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {/* A disabled button swallows hover, so the explanation lives on the wrapper. */}
          <span
            title={selected.size === 0
              ? "Tick at least one worker above — an offer with no recipients can't be sent."
              : `Send this shift to ${selected.size} worker${selected.size === 1 ? "" : "s"}; the first to accept gets it.`}
            className="inline-flex"
          >
            <Button disabled={broadcast.isPending || selected.size === 0} onClick={() => broadcast.mutate()}>
              {broadcast.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />}
              {selected.size === 0 ? "Broadcast" : `Broadcast to ${selected.size}`}
            </Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
