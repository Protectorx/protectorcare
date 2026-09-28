// Claim gate configuration (phase E5) — the admin surface for claim_gate_config,
// which previously was changeable only by direct SQL (gap report 3/4 §3).
//
// The statutory claim window (730/90 by delivery date, Act No. 66 of 2026)
// ALWAYS applies — the tenant setting can only narrow it. Price cap default is
// 'warn' per the 2026-27 recommended-max posture.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Settings2 } from "lucide-react";
import { toast } from "sonner";

const CAP_MODES = [
  { value: "off", label: "Off — no cap checking" },
  { value: "warn", label: "Warn (default) — record breaches, never block" },
  { value: "enforce", label: "Enforce — refuse claims above the cap" },
  { value: "strict", label: "Strict — also refuse when no cap is published" },
];

export default function ClaimGateSettings() {
  const { tenant, user } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ price_cap_mode: "warn", claim_window_days: "0", require_attendance: false });

  const { data: cfg } = useQuery({
    queryKey: ["claim-gate-config", tenant?.id],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("claim_gate_config")
        .select("price_cap_mode, claim_window_days, require_attendance")
        .eq("tenant_id", tenant!.id).maybeSingle();
      if (error) throw error;
      return data ?? null;
    },
    enabled: !!tenant,
  });

  const openDialog = () => {
    setForm({
      price_cap_mode: cfg?.price_cap_mode ?? "warn",
      claim_window_days: String(cfg?.claim_window_days ?? 0),
      require_attendance: Boolean(cfg?.require_attendance),
    });
    setOpen(true);
  };

  const save = useMutation({
    mutationFn: async () => {
      const days = Math.max(0, Number(form.claim_window_days) || 0);
      const { error } = await dbUntyped.from("claim_gate_config").upsert({
        tenant_id: tenant!.id,
        price_cap_mode: form.price_cap_mode,
        claim_window_days: days,
        require_attendance: form.require_attendance,
        updated_by: user?.id ?? null,
      }, { onConflict: "tenant_id" });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["claim-gate-config"] });
      setOpen(false);
      toast.success("Claim gates updated");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <>
      <Button size="sm" variant="ghost" onClick={openDialog}>
        <Settings2 className="h-4 w-4 mr-1" /> Claim gates
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Claim gates</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Price cap mode</Label>
              <Select value={form.price_cap_mode} onValueChange={(v) => setForm((p) => ({ ...p, price_cap_mode: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{CAP_MODES.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">
                2026-27 prices are a recommended maximum — 'warn' records breaches loudly without
                blocking a lawful claim. Flip to 'enforce' if ministerial determinations arrive.
              </p>
            </div>
            <div>
              <Label>Claim window narrowing (days)</Label>
              <Input type="number" min={0} value={form.claim_window_days}
                onChange={(e) => setForm((p) => ({ ...p, claim_window_days: e.target.value }))} />
              <p className="text-xs text-muted-foreground mt-1">
                0 = statutory window only (730 days; 90 for supports delivered from 1 Dec 2026).
                A positive value NARROWS the window for this organisation — it can never widen it.
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.require_attendance}
                onChange={(e) => setForm((p) => ({ ...p, require_attendance: e.target.checked }))} />
              Require an attendance record before a shift-linked claim
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => save.mutate()} disabled={save.isPending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
