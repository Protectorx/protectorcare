// Bulk edit: the shifts ticked on the calendar or list. Each action runs per shift with the same
// checks as doing it one by one, and the result lists what was done and why anything was not.
import { orgToday } from "@/lib/org-date";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, UserPlus, Tag as TagIcon, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { approveShift, moveShift, runEach, setBillingItem, summarise, type Outcome } from "@/lib/schedule-actions";
import type { ScheduleShift } from "@/lib/schedule";
import { segmentConfig, segmentOf, shiftBillingCode, toBillingItem, type BillingItem } from "@/lib/segment-config";

type Mode = null | "assign" | "billing";

export function BulkEditBar({ shifts, onClear }: { shifts: ScheduleShift[]; onClear: () => void }) {
  const { tenantId, user } = useAuth();
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>(null);
  const [workerId, setWorkerId] = useState("");
  const [itemId, setItemId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ title: string; outcomes: Outcome[] } | null>(null);
  const ctx = { tenantId: tenantId!, userId: user?.id };

  // Billing items come from ONE segment's price table, so a mixed selection can't share one.
  // The client's own program (as setBillingItem uses), not the shift's stored one.
  const segments = useMemo(() => new Set(shifts.map((s) => segmentOf(s.clients?.segment ? s.clients : s.segment))), [shifts]);
  const segment = segments.size === 1 ? [...segments][0] : null;
  const cfg = segmentConfig(segment ?? "ndis");
  const unpriced = shifts.filter((s) => !(shiftBillingCode(s) && Number(s.unit_price) > 0));

  const workers = useQuery({
    queryKey: ["employees_active", tenantId],
    enabled: mode === "assign" && !!tenantId,
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name").eq("is_active", true).order("full_name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const today = orgToday();
  const items = useQuery<BillingItem[]>({
    queryKey: ["shift-billing-items", cfg.billing.table, tenantId, today],
    enabled: mode === "billing" && !!segment && !!tenantId,
    queryFn: async () => {
      const src = cfg.billing; const f = src.filters;
      let q = dbUntyped.from(src.table).select(src.selectColumns);
      if (f.tenantScoped) q = q.eq("tenant_id", tenantId);
      if (f.activeFlagColumn) q = q.eq(f.activeFlagColumn, true);
      if (f.effectiveFromColumn) q = q.lte(f.effectiveFromColumn, today);
      if (f.effectiveToColumn) q = q.or(`${f.effectiveToColumn}.is.null,${f.effectiveToColumn}.gte.${today}`);
      q = q.order(src.idColumn);
      if (f.effectiveFromColumn) q = q.order(f.effectiveFromColumn, { ascending: false });
      const { data, error } = await q;
      if (error) throw error;
      const seen = new Set<string>(); const out: BillingItem[] = [];
      for (const row of (data || []) as Record<string, unknown>[]) {
        const it = toBillingItem(src.segment, row);
        if (it && !seen.has(it.id)) { seen.add(it.id); out.push(it); }
      }
      return out;
    },
  });

  const finish = (title: string, outcomes: Outcome[]) => {
    for (const k of ["client_shifts", "roster_week_flags", "worker_capacity_week", "roster_week_shifts", "open-shifts", "shift_cost_estimate", "shift-offers-monitor"]) {
      qc.invalidateQueries({ queryKey: [k] });
    }
    setMode(null);
    // All clean: say so and leave bulk edit (which unmounts this bar, so a dialog here would vanish).
    // Anything refused or half-done keeps the bar open with the per-shift list.
    if (outcomes.every((o) => o.ok && !o.warning)) { toast.success(title); onClear(); return; }
    setResult({ title, outcomes });
  };
  const go = async (title: string, verb: string, fn: () => Promise<Outcome[]>) => {
    setBusy(true);
    try {
      const outcomes = await fn();
      finish(`${title} — ${summarise(outcomes, verb)}`, outcomes);
    } catch (e) {
      toast.error(`${title} stopped: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 border border-info bg-info/10 px-3 py-2 text-sm" role="region" aria-label="Bulk edit">
      <span className="font-semibold">{shifts.length} selected</span>
      {mode === null && (<>
        <Button size="sm" variant="outline" disabled={busy || shifts.length === 0} onClick={() => setMode("assign")}><UserPlus className="mr-1 h-3.5 w-3.5" />Assign worker</Button>
        <span title={!segment ? "Pick shifts of one program (NDIS or aged care) — billing items come from one price list." : unpriced.length === 0 ? "Every selected shift already has a billing item." : undefined} className="inline-flex">
          <Button size="sm" variant="outline" disabled={busy || !segment || unpriced.length === 0} onClick={() => setMode("billing")}><TagIcon className="mr-1 h-3.5 w-3.5" />Set {cfg.t.billingItem}</Button>
        </span>
        <Button size="sm" variant="outline" disabled={busy || shifts.length === 0} onClick={() => go("Approve", "approved", () => runEach(shifts, (s) => approveShift(s, ctx)))}>
          {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1 h-3.5 w-3.5" />}Approve
        </Button>
      </>)}
      {mode === "assign" && (<>
        <Select value={workerId} onValueChange={setWorkerId}>
          <SelectTrigger className="h-8 w-56" aria-label="Worker to assign"><SelectValue placeholder={workers.isLoading ? "Loading workers…" : "Choose a worker"} /></SelectTrigger>
          <SelectContent>{(workers.data ?? []).map((w) => <SelectItem key={w.id} value={w.id}>{w.full_name}</SelectItem>)}</SelectContent>
        </Select>
        {workers.error && <span role="alert" className="text-xs text-destructive">Couldn't load workers: {(workers.error as Error).message}</span>}
        <Button size="sm" disabled={busy || !workerId} onClick={() => go("Assign", "assigned", () => runEach(shifts, (s) => moveShift(s, { employee_id: workerId }, ctx)))}>
          {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Assign to {shifts.length}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setMode(null)}>Back</Button>
      </>)}
      {mode === "billing" && (<>
        <Select value={itemId} onValueChange={setItemId}>
          <SelectTrigger className="h-8 w-72" aria-label={cfg.billing.label}><SelectValue placeholder={items.isLoading ? "Loading…" : cfg.billing.placeholder} /></SelectTrigger>
          <SelectContent className="max-h-[250px]">
            {(items.data ?? []).map((p) => <SelectItem key={p.id} value={p.id}><span className="mr-2 font-mono text-xs">{p.id}</span>{p.name}</SelectItem>)}
          </SelectContent>
        </Select>
        {items.error && <span role="alert" className="text-xs text-destructive">Couldn't load the price list: {(items.error as Error).message}</span>}
        <Button size="sm" disabled={busy || !itemId} onClick={() => go(`Set ${cfg.t.billingItem}`, "updated", () => runEach(shifts, (s) => setBillingItem(s, itemId, items.data ?? [], ctx)))}>
          {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}Apply to {unpriced.length}{unpriced.length < shifts.length ? ` (${shifts.length - unpriced.length} already priced)` : ""}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setMode(null)}>Back</Button>
      </>)}
      <Button size="sm" variant="ghost" className="ml-auto" onClick={onClear}><X className="mr-1 h-3.5 w-3.5" />Done</Button>

      <Dialog open={!!result} onOpenChange={(o) => { if (!o) setResult(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{result?.title}</DialogTitle>
            <DialogDescription>Each shift was checked on its own; anything not done says why.</DialogDescription>
          </DialogHeader>
          <ul className="max-h-80 divide-y overflow-y-auto text-sm">
            {(result?.outcomes ?? []).map((o) => (
              <li key={o.id} className="py-1.5">
                <span className={!o.ok ? "text-destructive" : o.warning ? "text-warning-emphasis" : "text-success"}>{!o.ok ? "Not done" : o.warning ? "Done, with a problem" : "Done"}</span> — {o.label}
                {(o.reason || o.warning) && <div className="text-xs text-muted-foreground">{o.ok ? o.warning : o.reason}</div>}
              </li>
            ))}
          </ul>
          <DialogFooter><Button onClick={() => setResult(null)}>Close</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
