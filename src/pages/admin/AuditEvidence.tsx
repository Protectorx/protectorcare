// Audit Reports — Desktop design → PRTCAS platform admin only. Evidence packs compiled from records
// for internal and external audit: the quarterly compliance pack (shift records, notes filed, open
// incidents, audit-chain verification), the screening & qualification audit and a random
// shift-record sample in the Commission's sampling style. Each exports as CSV.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import { useQuery } from "@tanstack/react-query";
import { ModuleHeader } from "@/components/ModuleHeader";
import { Input } from "@/components/ui/input";
import { WorkspaceCard } from "@/components/workspace/primitives";
import { Loading, SectionLabel } from "@/components/admin/design";
import { TenantPicker, usePrtcasTenantList } from "@/components/admin/TenantPicker";
import { AuditExportApprovals, AuditExportButton, AuditExportStepUp } from "@/components/admin/AuditExportGate";
import { QueryError } from "@/components/QueryError";
import { dbRpc } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { downloadCsv, toCsv } from "@/lib/csv";
import { formatDate } from "@/lib/display-format";
import { pct, rpcMessage } from "@/lib/admin-design";
import {
  lastQuarter, packRows, PACK_HEADER, sampleRows, SAMPLE_HEADER, screeningRows, SCREENING_HEADER,
  type EvidencePack as Pack, type SampleRow as Sample, type ScreeningRow as Screening,
} from "@/lib/audit-evidence";

const iso = (d: Date) => d.toISOString().slice(0, 10);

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

  const { data: pack, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["prtcas_audit_pack", tenant, from, to],
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbRpc<Pack>("prtcas_audit_pack", { _tenant: tenant, _from: from, _to: to });
      if (error) throw new Error(rpcMessage(error.message));
      return data!;
    },
    enabled: !!tenant && !!from && !!to,
  });

  // Each export below runs a server function that consumes an approved request (see AuditExportGate).
  const runPack = async (stamp: unknown[][]) => {
    const { data, error } = await dbRpc<Pack>("prtcas_export_audit_pack", { _tenant: tenant, _from: from, _to: to });
    if (error) throw new Error(error.message);
    downloadCsv(`compliance-evidence_${slug}_${from}_${to}.csv`, toCsv([...stamp, PACK_HEADER, ...packRows(data!, tenantName)]));
  };
  const runSample = async (stamp: unknown[][]) => {
    const { data, error } = await dbRpc<Sample[]>("prtcas_shift_sample", { _tenant: tenant, _from: from, _to: to, _n: 50 });
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error("No completed shifts in that period.");
    downloadCsv(`shift-sample_${slug}_${from}_${to}.csv`, toCsv([...stamp, SAMPLE_HEADER, ...sampleRows(data)]));
  };
  const runScreening = async (stamp: unknown[][]) => {
    const { data, error } = await dbRpc<Screening[]>("prtcas_screening_audit", { _tenant: tenant });
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error("No active workers in this tenant.");
    downloadCsv(`screening-audit_${slug}_${iso(new Date())}.csv`, toCsv([...stamp, SCREENING_HEADER, ...screeningRows(data)]));
  };

  const notesPct = pack ? pct(pack.shifts_with_notes, pack.shifts) : null;
  return (
    <div className="space-y-5">
      <Helmet><title>Audit Reports — ProtectorCare</title></Helmet>
      <ModuleHeader
        title="Audit Reports"
        description="Compiled evidence packs for internal and external audit. Exports always need MFA, and a second Tier 2 approver while dual-factor is on."
        actions={<>
          <TenantPicker value={tenant} onChange={setTenant} />
          <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
          <Input type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        </>}
      />
      <AuditExportStepUp />
      {error ? <QueryError what="the evidence pack" error={error} onRetry={() => void refetch()} retrying={isFetching} />
        : isLoading || !pack ? <Loading /> : (
        <div className="flex max-w-4xl flex-col gap-3">
          <WorkspaceCard
            className="border-2 border-border"
            kicker={`Period · ${formatDate(from)} – ${formatDate(to)}`}
            title="Compliance evidence pack"
            meta={`${pack.shifts} shift records, ${notesPct == null ? "no shifts" : `${notesPct}% notes filed`}, ${pack.open_incidents} unresolved incident${pack.open_incidents === 1 ? "" : "s"} · ${pack.chain == null ? "audit chain not yet anchored" : pack.chain.verified_ok ? `hash chain verified ${formatDate(pack.chain.anchored_at)}` : "hash chain BREAK detected"}`}
            tag="Ready"
            actions={<AuditExportButton tenant={tenant} kind="evidence_pack" from={from} to={to} label="Export (CSV)" run={runPack} />}
          />
          <WorkspaceCard
            className="border-2 border-border"
            kicker="Rolling · worker screening"
            title="Screening & qualification audit"
            meta={`${pack.workers_current === pack.active_workers ? `All ${pack.active_workers}` : `${pack.workers_current} of ${pack.active_workers}`} active worker${pack.active_workers === 1 ? "" : "s"} current · ${pack.qualifications_expiring_60d} qualification${pack.qualifications_expiring_60d === 1 ? "" : "s"} expiring within 60 days`}
            tag="Ready"
            actions={<AuditExportButton tenant={tenant} kind="screening_audit" from={null} to={null} label="Export" run={runScreening} />}
          />
          <WorkspaceCard
            className="border-2 border-border"
            kicker="Sample · NDIS Commission format"
            title="Shift-record sample (n=50)"
            meta="Random sample with notes, check-ins, geofence and billing linked."
            tag="On demand"
            tone="outline"
            actions={<AuditExportButton tenant={tenant} kind="shift_sample" from={from} to={to} label="Compile & export" run={runSample} disabled={pack.shifts === 0} />}
          />
          <p className="text-xs text-foreground/60">
            CSV only — no PDF export is built. Each file starts with the exporter, the approval reference and the approver. External auditors’ findings for your own organisation are under <Link to="/audit-reports" className="underline">auditor results</Link>.
          </p>
        </div>
      )}
      <div className="max-w-5xl">
        <SectionLabel>Audit export approvals</SectionLabel>
        <AuditExportApprovals />
      </div>
    </div>
  );
}
