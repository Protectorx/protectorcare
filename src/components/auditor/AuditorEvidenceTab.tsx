// Evidence pack for the Tier 1 auditor (Desktop design → Audit Reports: compliance evidence pack,
// screening & qualification audit, shift-record sample n=50). Data comes from auditor_* RPCs scoped to
// the auditor's live assignment; every export is stamped and logged by the server and watermarked.
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { QueryError } from "@/components/QueryError";
import { dbRpc } from "@/integrations/supabase/db";
import { exportAuditorCsv } from "@/components/auditor/auditor-export";
import {
  lastQuarter, pctOf, chainText, packRows, PACK_HEADER, screeningRows, SCREENING_HEADER, sampleRows, SAMPLE_HEADER,
  type EvidencePack, type SampleRow, type ScreeningRow,
} from "@/lib/audit-evidence";

export function AuditorEvidenceTab({ tenantName }: { tenantName: string }) {
  const init = lastQuarter();
  const [from, setFrom] = useState(init.from);
  const [to, setTo] = useState(init.to);
  const validPeriod = !!from && !!to && to >= from;

  const pack = useQuery({
    queryKey: ["auditor-evidence-pack", from, to],
    enabled: validPeriod,
    meta: { errorInline: true },
    queryFn: async () => {
      const { data, error } = await dbRpc<EvidencePack>("auditor_evidence_pack", { _from: from, _to: to });
      if (error) throw new Error(error.message);
      return data!;
    },
  });

  const exportPack = useMutation({
    mutationFn: async () => {
      if (!pack.data) throw new Error("The pack has not loaded.");
      await exportAuditorCsv("evidence_pack", `evidence-pack_${from}_${to}`, PACK_HEADER, packRows(pack.data, tenantName));
    },
    onSuccess: () => toast.success("Evidence pack exported — watermarked and recorded in the audit log"),
    onError: (e: Error) => toast.error(e.message),
  });

  const screening = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<ScreeningRow[]>("auditor_screening_audit");
      if (error) throw new Error(error.message);
      const rows = data ?? [];
      if (rows.length === 0) throw new Error("No active workers in this organisation.");
      await exportAuditorCsv("screening_audit", "screening-audit", SCREENING_HEADER, screeningRows(rows));
      return rows.length;
    },
    onSuccess: (n) => toast.success(`Screening & qualification audit exported (${n} rows) — watermarked and logged`),
    onError: (e: Error) => toast.error(e.message),
  });

  const sample = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<SampleRow[]>("auditor_shift_sample", { _from: from, _to: to, _n: 50 });
      if (error) throw new Error(error.message);
      const rows = data ?? [];
      if (rows.length === 0) throw new Error("No completed shifts in that period.");
      await exportAuditorCsv("shift_sample", `shift-sample_${from}_${to}`, SAMPLE_HEADER, sampleRows(rows));
      return rows.length;
    },
    onSuccess: (n) => toast.success(`Random sample of ${n} shift records exported — watermarked and logged`),
    onError: (e: Error) => toast.error(e.message),
  });

  const p = pack.data;
  const notes = p ? pctOf(p.shifts_with_notes, p.shifts) : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="text-xs text-muted-foreground" htmlFor="ev-from">From</label>
          <Input id="ev-from" type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="text-xs text-muted-foreground" htmlFor="ev-to">To</label>
          <Input id="ev-to" type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        {!validPeriod && <p className="text-sm text-destructive">Choose a period whose end is on or after its start.</p>}
      </div>

      {pack.isLoading && validPeriod && <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>}
      {pack.error && <QueryError what="the evidence pack" error={pack.error} onRetry={() => void pack.refetch()} retrying={pack.isFetching} />}

      {p && (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Period · {p.from} – {p.to}</CardDescription>
              <CardTitle className="text-base">Compliance evidence pack</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p>
                {p.shifts} completed shift record{p.shifts === 1 ? "" : "s"}, {notes == null ? "no shifts to check notes on" : `${notes}% with a note filed`},{" "}
                {p.open_incidents} unresolved incident{p.open_incidents === 1 ? "" : "s"}.
              </p>
              <p>Audit chain: <Badge variant={p.chain?.verified_ok === false ? "destructive" : "outline"}>{chainText(p.chain)}</Badge></p>
              <Button size="sm" variant="outline" onClick={() => exportPack.mutate()} disabled={exportPack.isPending}>
                <Download className="h-3 w-3 mr-1" /> Export (watermarked CSV)
              </Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Rolling · worker screening</CardDescription>
              <CardTitle className="text-base">Screening & qualification audit</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p>
                {p.workers_current === p.active_workers ? `All ${p.active_workers}` : `${p.workers_current} of ${p.active_workers}`} active worker
                {p.active_workers === 1 ? "" : "s"} with no expired qualification · {p.qualifications_expiring_60d} expiring within 60 days.
              </p>
              <Button size="sm" variant="outline" onClick={() => screening.mutate()} disabled={screening.isPending}>
                <Download className="h-3 w-3 mr-1" /> Export (watermarked CSV)
              </Button>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Sample · NDIS Commission style</CardDescription>
              <CardTitle className="text-base">Shift-record sample (n=50)</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p>A random sample of completed shifts in the period, with note, check-in, geofence and billing evidence linked.</p>
              <Button size="sm" variant="outline" onClick={() => sample.mutate()} disabled={sample.isPending || p.shifts === 0}>
                {sample.isPending ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Download className="h-3 w-3 mr-1" />} Compile & export
              </Button>
            </CardContent>
          </Card>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        CSV only: PDF and spreadsheet files cannot carry the Tier 1 text watermark, so they are not offered.
      </p>
    </div>
  );
}
