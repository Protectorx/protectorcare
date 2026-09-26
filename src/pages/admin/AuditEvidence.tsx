// Audit Reports — Desktop design → PRTCAS platform admin only. Evidence packs compiled from records
// for internal and external audit: the quarterly compliance pack (shift records, notes filed, open
// incidents, audit-chain verification), the screening & qualification audit and a random
// shift-record sample in the Commission's sampling style. Each exports as CSV.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { Loading } from "@/components/admin/design";
import { TenantPicker, usePrtcasTenantList } from "@/components/admin/TenantPicker";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { downloadCsv, toCsv } from "@/lib/csv";
import { formatDate } from "@/lib/display-format";
import { pct, rpcMessage } from "@/lib/admin-design";

type Pack = {
  shifts: number; shifts_with_notes: number; open_incidents: number; active_workers: number; workers_current: number; qualifications_expiring_60d: number;
  chain: { verified_ok: boolean | null; anchored_at: string; hashed_entries: number } | null; from: string; to: string;
};
type Screening = { worker_name: string | null; qualification_type: string | null; qualification_number: string | null; expiry_date: string | null; verified: boolean; standing: string };
type Sample = { shift_id: string; shift_date: string; client_name: string | null; worker_name: string | null; has_note: boolean; checked_in: boolean; in_geofence: boolean; billed: boolean };

const iso = (d: Date) => d.toISOString().slice(0, 10);
function lastQuarter(today = new Date()): { from: string; to: string } {
  const q = Math.floor(today.getMonth() / 3);
  const start = new Date(Date.UTC(today.getFullYear(), (q - 1) * 3, 1));
  const end = new Date(Date.UTC(today.getFullYear(), q * 3, 0));
  return { from: iso(start), to: iso(end) };
}

export default function AuditEvidence() {
  const { tenantId } = useAuth();
  const { data: tenants = [] } = usePrtcasTenantList();
  const [tenant, setTenant] = useState("");
  const init = lastQuarter();
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  useEffect(() => { if (!tenant && tenantId) setTenant(tenantId); }, [tenant, tenantId]);
  const tenantName = tenants.find((t) => t.id === tenant)?.name ?? "tenant";
  const slug = tenantName.toLowerCase().replace(/[^a-z0-9]+/g, "-");

  const { data: pack, isLoading } = useQuery({
    queryKey: ["prtcas_audit_pack", tenant, from, to],
    queryFn: async () => {
      const { data, error } = await dbRpc<Pack>("prtcas_audit_pack", { _tenant: tenant, _from: from, _to: to });
      if (error) throw new Error(rpcMessage(error.message));
      return data!;
    },
    enabled: !!tenant && !!from && !!to,
  });

  const sample = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<Sample[]>("prtcas_shift_sample", { _tenant: tenant, _from: from, _to: to, _n: 50 });
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
    onSuccess: (rows) => {
      if (rows.length === 0) { toast.error("No completed shifts in that period."); return; }
      const yn = (b: boolean) => (b ? "yes" : "no");
      downloadCsv(`shift-sample_${slug}_${from}_${to}.csv`, toCsv([
        ["Shift", "Date", "Participant", "Worker", "Note filed", "Checked in", "Within geofence", "Billed"],
        ...rows.map((r) => [r.shift_id, r.shift_date, r.client_name ?? "", r.worker_name ?? "", yn(r.has_note), yn(r.checked_in), yn(r.in_geofence), yn(r.billed)]),
      ]));
      toast.success(`Sample of ${rows.length} shift records exported.`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const screening = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<Screening[]>("prtcas_screening_audit", { _tenant: tenant });
      if (error) throw new Error(rpcMessage(error.message));
      return data ?? [];
    },
    onSuccess: (rows) => {
      if (rows.length === 0) { toast.error("No active workers in this tenant."); return; }
      downloadCsv(`screening-audit_${slug}_${iso(new Date())}.csv`, toCsv([
        ["Worker", "Qualification", "Number", "Expires", "Verified", "Standing"],
        ...rows.map((r) => [r.worker_name ?? "", r.qualification_type ?? "", r.qualification_number ?? "", r.expiry_date ?? "", r.verified ? "yes" : "no", r.standing]),
      ]));
      toast.success("Screening & qualification audit exported.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const exportPack = () => {
    if (!pack) return;
    downloadCsv(`compliance-evidence_${slug}_${from}_${to}.csv`, toCsv([
      ["Measure", "Value"],
      ["Tenant", tenantName], ["Period", `${from} to ${to}`],
      ["Completed shift records", pack.shifts],
      ["Shift records with a note filed", pack.shifts_with_notes],
      ["Open incidents at period end", pack.open_incidents],
      ["Active workers", pack.active_workers],
      ["Qualifications expiring within 60 days", pack.qualifications_expiring_60d],
      ["Audit chain last verified", pack.chain?.anchored_at ?? "never"],
      ["Audit chain intact", pack.chain == null ? "not yet anchored" : pack.chain.verified_ok ? "yes" : "NO"],
    ]));
  };

  const notesPct = pack ? pct(pack.shifts_with_notes, pack.shifts) : null;
  return (
    <div className="space-y-5">
      <Helmet><title>Audit Reports — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Audit Reports"
        description="Compiled evidence packs for internal and external audit."
        actions={<>
          <TenantPicker value={tenant} onChange={setTenant} />
          <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
          <Input type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        </>}
      />
      {isLoading || !pack ? <Loading /> : (
        <div className="flex max-w-4xl flex-col gap-3">
          <WorkspaceCard
            className="border-2 border-border"
            kicker={`Period · ${formatDate(from)} – ${formatDate(to)}`}
            title="Compliance evidence pack"
            meta={`${pack.shifts} shift records, ${notesPct == null ? "no shifts" : `${notesPct}% notes filed`}, ${pack.open_incidents} unresolved incident${pack.open_incidents === 1 ? "" : "s"} · ${pack.chain == null ? "audit chain not yet anchored" : pack.chain.verified_ok ? `hash chain verified ${formatDate(pack.chain.anchored_at)}` : "hash chain BREAK detected"}`}
            tag="Ready"
            actions={<Button variant="outline" className="min-h-[42px]" onClick={exportPack}>Export (CSV)</Button>}
          />
          <WorkspaceCard
            className="border-2 border-border"
            kicker="Rolling · worker screening"
            title="Screening & qualification audit"
            meta={`${pack.workers_current === pack.active_workers ? `All ${pack.active_workers}` : `${pack.workers_current} of ${pack.active_workers}`} active worker${pack.active_workers === 1 ? "" : "s"} current · ${pack.qualifications_expiring_60d} qualification${pack.qualifications_expiring_60d === 1 ? "" : "s"} expiring within 60 days`}
            tag="Ready"
            actions={<Button variant="outline" className="min-h-[42px]" disabled={screening.isPending} onClick={() => screening.mutate()}>Export</Button>}
          />
          <WorkspaceCard
            className="border-2 border-border"
            kicker="Sample · NDIS Commission format"
            title="Shift-record sample (n=50)"
            meta="Random sample with notes, check-ins, geofence and billing linked."
            tag={sample.isPending ? "Compiling" : "On demand"}
            tone="outline"
            actions={<Button variant="outline" className="min-h-[42px]" disabled={sample.isPending} onClick={() => sample.mutate()}>Compile & export</Button>}
          />
          <p className="text-xs text-foreground/60">
            External auditors’ findings for your own organisation are under <Link to="/audit-reports" className="underline">auditor results</Link>.
          </p>
        </div>
      )}
    </div>
  );
}
