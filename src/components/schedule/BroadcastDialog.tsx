// Broadcast a vacant shift to workers (from the Vacant Shifts tab, now opened from the Schedule's Vacant
// row). Suggestions are ranked by rankCandidates; "Show all workers" offers the rest as an override.
// The server (broadcast_shift_offer) refuses filled / cancelled / completed / locked shifts and skips
// duplicates; first accept wins, and leave, double-booking and compliance are re-checked at accept, so
// an override can't bypass a hard gate. From 1 January 2027 it also holds back, and counts, platform workers
// without a current NDIS clearance (an NDIS shift only).
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { rankCandidates, type AllocationCandidate } from "@/lib/worker-allocation-engine";
import { broadcastResultMessage, type BroadcastResult } from "@/lib/platform-clearance";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useRegisterFindings } from "@/hooks/use-register-findings";
import { findingText, type RegisterFinding } from "@/lib/register-findings";

export interface BroadcastShift {
  id: string; client_id: string; shift_date: string; start_time: string | null; end_time: string | null; schads_level: number | null;
  clients?: { name: string | null; latitude: number | null; longitude: number | null } | null;
}

const fmtDate = (iso: string) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const hhmm = (t: string | null) => t?.slice(0, 5) ?? "";

export function BroadcastDialog({ shift, tenantId, onClose }: { shift: BroadcastShift; tenantId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const registerFindings = useRegisterFindings();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [note, setNote] = useState("");

  const { data: candidates = [], isLoading, error: candidatesError } = useQuery({
    queryKey: ["broadcast-candidates", shift.id],
    queryFn: async (): Promise<AllocationCandidate[]> => rankCandidates({
      tenantId, clientId: shift.client_id, shiftDate: shift.shift_date, startTime: shift.start_time ?? "", endTime: shift.end_time ?? "",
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
      return data as BroadcastResult;
    },
    onSuccess: (d) => {
      const m = broadcastResultMessage(d);
      if (m.heldBack > 0) toast.warning(m.text); else toast.success(m.text);
      qc.invalidateQueries({ queryKey: ["shift-offers-monitor"] });
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Broadcast shift — {shift.clients?.name ?? "Client"}</DialogTitle>
          <DialogDescription>{fmtDate(shift.shift_date)} · {hhmm(shift.start_time)}–{hhmm(shift.end_time)}. Suggested workers are conflict-free and skill-matched; the first to accept wins. Compliance, leave and double-booking are re-checked when they accept.</DialogDescription>
        </DialogHeader>

        <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
          {isLoading ? <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : candidatesError ? <p role="alert" className="py-4 text-center text-sm text-destructive">Couldn't rank workers: {(candidatesError as Error).message}. Use “Show all workers” to offer anyway.</p>
          : candidates.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">No conflict-free workers suggested. Use “Show all workers” to offer anyway.</p>
          : candidates.map((c) => (
            <label key={c.employeeId} className="flex cursor-pointer items-center gap-2 rounded-md p-2 hover:bg-accent">
              <Checkbox checked={selected.has(c.employeeId)} onCheckedChange={() => toggle(c.employeeId)} />
              <span className="flex-1 truncate text-sm">{c.fullName}</span>
              <span className="flex items-center gap-1">
                <Badge variant="outline" className="text-[10px]">score {c.matchScore}</Badge>
                {!c.hasRequiredSkills && <Badge variant="secondary" className="text-[10px]">skills gap</Badge>}
                {c.isExcluded && <Badge variant="destructive" className="text-[10px]">excluded</Badge>}
                <FindingBadge findings={registerFindings.get(c.employeeId)} />
              </span>
            </label>
          ))}

          {overrideWorkers.length > 0 && (
            <>
              <p className="px-2 pt-2 text-[11px] font-medium text-muted-foreground">Other workers (override — hard gates still apply at accept)</p>
              {overrideWorkers.map((w) => (
                <label key={w.id} className="flex cursor-pointer items-center gap-2 rounded-md p-2 hover:bg-accent">
                  <Checkbox checked={selected.has(w.id)} onCheckedChange={() => toggle(w.id)} />
                  <span className="flex-1 truncate text-sm">{w.full_name}</span>
                  <FindingBadge findings={registerFindings.get(w.id)} />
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
              {broadcast.isPending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Send className="mr-1 h-4 w-4" />}
              {selected.size === 0 ? "Broadcast" : `Broadcast to ${selected.size}`}
            </Button>
          </span>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Q22: a worker whose register check found a record. A banning order in force is not offered (the database holds
// them back); anything else is a warning.
function FindingBadge({ findings }: { findings: RegisterFinding[] | undefined }) {
  if (!findings || findings.length === 0) return null;
  const blocks = findings.some((f) => f.blocks);
  return (
    <Badge variant={blocks ? "destructive" : "secondary"} className="text-[10px]" title={findings.map(findingText).join("; ")}>
      {blocks ? "banning order: not offered" : "register record"}
    </Badge>
  );
}
