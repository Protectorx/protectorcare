import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Loader2, ShieldAlert, Check, RotateCcw, Save, ArrowRightLeft, AlertTriangle, UserPlus, Download } from "lucide-react";
import { toast } from "sonner";
import { getTenantRateReadiness } from "@/lib/schads-engine";
import { cutoverView, mappingMissingFields, parseWholeNumber } from "@/lib/schads-cutover";

const STREAMS: { value: string; label: string }[] = [
  { value: "sacs", label: "SACS (community services)" },
  { value: "home_care_disability", label: "Home care — disability" },
  { value: "home_care_aged", label: "Home care — aged" },
  { value: "crisis_accommodation", label: "Crisis accommodation" },
  { value: "family_day_care", label: "Family day care" },
];
const EMPTYPES: { value: string; label: string }[] = [
  { value: "full_time_part_time", label: "FT / PT" },
  { value: "casual", label: "Casual" },
];
const AUD = (n: number | null | undefined) => n == null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n));
const rateKey = (s: string, e: string, l: number, p: number) => `${s}|${e}|${l}|${p}`;

// stream / level / employment type are EMPTY on a provisional row until someone sets them: the award
// stream is never on the employee record and a level is never invented (E2E #15).
type Mapping = {
  id: string; employee_id: string; stream: string | null; classification_level: number | null; pay_point: number | null;
  employment_type: string | null; status: string; basis: string | null; employees: { full_name: string } | null;
};
type MappingEdit = { id: string; stream: string | null; classification_level: number | null; pay_point: number | null; employment_type: string | null };

/** Award classification sign-off. A tenant admin reviews each worker's provisional (stream, level,
 *  pay-point, employment-type), fills in what is missing, and confirms. Confirming validates a matching
 *  award rate exists. A tenant still on provisional rates can be cut over once every active worker is
 *  confirmed; a tenant already on the award just confirms. The numbers here are PROVISIONAL and carry
 *  no legal weight until the employer confirms each classification. */
export default function SchadsCutoverTab() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [cutoverOpen, setCutoverOpen] = useState(false);

  const { data: mappings = [], isLoading, error: mappingsError } = useQuery({
    queryKey: ["schads_mappings", tenant?.id],
    queryFn: async (): Promise<Mapping[]> => {
      const { data, error } = await dbUntyped.from("schads_worker_mapping")
        .select("id, employee_id, stream, classification_level, pay_point, employment_type, status, basis, employees(full_name)")
        .order("status", { ascending: true });
      if (error) throw error;
      return (data ?? []) as Mapping[];
    },
    enabled: !!tenant,
  });

  // The workforce the classification rows are created for: active, not deleted, not in a PRTCAS
  // subcontractor space (those workers are paid by their subcontractor, BR-1).
  const { data: workforce, error: workforceError } = useQuery({
    queryKey: ["schads_cutover_workforce", tenant?.id],
    queryFn: async (): Promise<number> => {
      const { count, error } = await dbUntyped.from("employees")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenant!.id).eq("is_active", true).is("deleted_at", null).is("subcontractor_entity_id", null);
      if (error) throw error;
      return count ?? 0;
    },
    enabled: !!tenant,
  });

  const { data: readiness, error: readinessError } = useQuery({
    queryKey: ["schads_rate_readiness", tenant?.id],
    queryFn: () => getTenantRateReadiness(tenant!.id),
    enabled: !!tenant,
  });

  const { data: rateMap = {}, error: rateMapError } = useQuery({
    queryKey: ["schads_award_rates_lookup", tenant?.id],
    queryFn: async (): Promise<Record<string, number>> => {
      const { data, error } = await dbUntyped.from("schads_pay_rates")
        .select("stream, employment_type, classification_level, pay_point, base_hourly_rate")
        .eq("source", "award_default");
      if (error) throw error;
      const m: Record<string, number> = {};
      for (const r of (data ?? []) as any[]) m[rateKey(r.stream, r.employment_type, r.classification_level, r.pay_point)] = Number(r.base_hourly_rate);
      return m;
    },
    enabled: !!tenant,
  });

  const confirmedCount = mappings.filter((m) => m.status === "confirmed").length;
  const view = readiness && workforce != null ? cutoverView(readiness, mappings.length, confirmedCount, workforce) : null;
  const loadError = (mappingsError || workforceError || readinessError || rateMapError) as Error | null;

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["schads_mappings"] });
    qc.invalidateQueries({ queryKey: ["schads_cutover_workforce"] });
    qc.invalidateQueries({ queryKey: ["schads_rate_readiness"] });
    qc.invalidateQueries({ queryKey: ["schads_award_rates_lookup"] });
  };

  // Repair: create the provisional rows for active workers that have none (normally created by the DB).
  const ensureRows = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<{ created: number }>("ensure_schads_worker_mappings");
      if (error) throw new Error(error.message);
      return data?.created ?? 0;
    },
    onSuccess: (created) => {
      invalidate();
      if (created > 0) toast.success(`${created} worker classification(s) added — set each one's stream and level, then confirm.`);
      else toast.info("No classifications were missing.");
    },
    onError: (e: Error) => toast.error(`Couldn't add the missing classifications: ${e.message}`),
  });

  const loadRates = useMutation({
    mutationFn: async () => {
      const { data, error } = await dbRpc<{ provisioned: number; already_loaded: boolean; active: boolean }>("provision_my_award_rates");
      if (error) throw new Error(error.message);
      if (!data) throw new Error("No response from the server");
      return data;
    },
    onSuccess: (d) => {
      invalidate();
      if (d.provisioned > 0) {
        toast.success(d.active
          ? `SCHADS award rates loaded (${d.provisioned} rates) and active — payroll can price on the award.`
          : `SCHADS award rates loaded (${d.provisioned} rates), not yet active — confirm every worker, then cut over.`);
      } else if (d.already_loaded) {
        toast.info("Award rates were already loaded for this organisation.");
      } else {
        toast.error("No award rates could be loaded — contact support.");
      }
    },
    onError: (e: Error) => toast.error(`Couldn't load award rates: ${e.message}`),
  });

  const save = useMutation({
    mutationFn: async (m: MappingEdit) => {
      const { error } = await dbUntyped.from("schads_worker_mapping")
        .update({ stream: m.stream, classification_level: m.classification_level, pay_point: m.pay_point, employment_type: m.employment_type, status: "provisional", updated_at: new Date().toISOString() })
        .eq("id", m.id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { invalidate(); toast.success("Classification updated — re-confirm to sign it off."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const confirm = useMutation({
    mutationFn: async ({ id, confirm }: { id: string; confirm: boolean }) => {
      const { error } = await dbRpc("confirm_worker_mapping", { p_id: id, p_confirm: confirm });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, v) => { invalidate(); toast.success(v.confirm ? "Classification confirmed." : "Confirmation withdrawn."); },
    onError: (e: Error) => toast.error(e.message),
  });

  const cutover = useMutation({
    mutationFn: async () => {
      if (!tenant?.id) throw new Error("No organisation");
      const { data, error } = await dbRpc("cutover_tenant_to_award", { p_tenant: tenant.id });
      if (error) throw new Error(error.message);
      return data as { award_activated: number; legacy_retired: number };
    },
    onSuccess: (d) => {
      invalidate();
      setCutoverOpen(false);
      toast.success(`Cut over to award rates — ${d?.award_activated ?? 0} rates activated, ${d?.legacy_retired ?? 0} provisional rates retired. Payroll now prices on the award.`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <Card className="border-warning bg-warning/15">
        <CardContent className="py-3 flex items-start gap-2">
          <ShieldAlert className="h-4 w-4 text-warning-emphasis shrink-0 mt-0.5" />
          <div className="text-sm">
            <p className="font-medium text-warning-emphasis">Provisional — pending classification confirmation</p>
            <p className="text-xs text-warning-emphasis">These award classifications are a draft. Each is your responsibility as the employer to confirm. Payroll uses a worker's classification only once it is confirmed; until then it uses the level on the worker's record, and hours it can't price are held for review.</p>
          </div>
        </CardContent>
      </Card>

      {loadError && (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="py-3 flex items-start gap-2 text-sm">
            <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
            <p><span className="font-medium text-destructive">Couldn't load the award classifications.</span> {loadError.message}</p>
          </CardContent>
        </Card>
      )}

      {view?.mode === "no_award_rates" && (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="py-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2 text-sm">
              <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
              <div>
                <p className="font-medium text-destructive">{view.headline}</p>
                <p className="text-xs text-muted-foreground">{view.detail}</p>
              </div>
            </div>
            <Button size="sm" className="h-7" disabled={loadRates.isPending} onClick={() => loadRates.mutate()}>
              {loadRates.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Download className="h-3.5 w-3.5 mr-1" />} Load award rates
            </Button>
          </CardContent>
        </Card>
      )}

      {view && view.missingRows > 0 && (
        <Card className="border-warning bg-warning/15">
          <CardContent className="py-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-warning-emphasis">
              {view.missingRows} active worker(s) have no classification yet ({mappings.length} of {workforce} listed).
            </p>
            <Button size="sm" variant="outline" className="h-7" disabled={ensureRows.isPending} onClick={() => ensureRows.mutate()}>
              {ensureRows.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <UserPlus className="h-3.5 w-3.5 mr-1" />} Add missing workers
            </Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex flex-wrap items-center justify-between gap-2">
            <span>Worker classifications</span>
            <div className="flex items-center gap-2">
              {view?.mode === "on_award" && <Badge variant="outline">{view.headline}</Badge>}
              <Badge variant={mappings.length > 0 && confirmedCount === mappings.length ? "default" : "secondary"}>
                {confirmedCount}/{workforce != null ? Math.max(workforce, mappings.length) : mappings.length} confirmed
              </Badge>
              {view?.showCutover && (
                <Button size="sm" className="h-7" disabled={!view.canCutover || cutover.isPending} onClick={() => setCutoverOpen(true)}>
                  <ArrowRightLeft className="h-3.5 w-3.5 mr-1" /> Cut over to award rates
                </Button>
              )}
            </div>
          </CardTitle>
          <CardDescription>
            Set each worker's award stream, level, pay-point and employment type, then confirm. Levels are never filled in for you: a worker whose record has no level shows "Set level".
            {view && view.mode !== "no_award_rates" ? ` ${view.detail}` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : mappingsError ? <p className="py-8 text-center text-sm text-destructive">The classifications couldn't be loaded — see the message above.</p>
          : mappings.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {workforce ? `None of the ${workforce} active worker(s) has a classification yet — use "Add missing workers" above.` : "No active workers to classify."}
            </p>
          )
          : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Worker</TableHead>
                    <TableHead>Stream</TableHead>
                    <TableHead className="w-16">Level</TableHead>
                    <TableHead className="w-16">Pay pt</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Award rate</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mappings.map((m) => (
                    <MappingRow key={m.id} m={m} rateMap={rateMap}
                      onSave={(d) => save.mutate(d)} onConfirm={(confirmVal) => confirm.mutate({ id: m.id, confirm: confirmVal })}
                      busy={save.isPending || confirm.isPending} />
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={cutoverOpen} onOpenChange={setCutoverOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Cut over to award rates</DialogTitle>
            <DialogDescription>
              This activates the SCHADS award rates for this organisation and retires the provisional rates. From now on, payroll prices on the award using each worker's confirmed classification. The provisional rates are kept for the record, not deleted. This can't be undone from here.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCutoverOpen(false)}>Cancel</Button>
            <Button disabled={cutover.isPending} onClick={() => cutover.mutate()}>
              {cutover.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ArrowRightLeft className="h-4 w-4 mr-1" />} Confirm cutover
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function MappingRow({ m, rateMap, onSave, onConfirm, busy }: {
  m: Mapping; rateMap: Record<string, number>;
  onSave: (d: MappingEdit) => void;
  onConfirm: (confirm: boolean) => void; busy: boolean;
}) {
  const [stream, setStream] = useState<string | null>(m.stream);
  const [level, setLevel] = useState<string>(m.classification_level == null ? "" : String(m.classification_level));
  const [payPoint, setPayPoint] = useState<string>(m.pay_point == null ? "" : String(m.pay_point));
  const [empType, setEmpType] = useState<string | null>(m.employment_type);

  const levelNum = parseWholeNumber(level);
  const payPointNum = parseWholeNumber(payPoint);
  const dirty = stream !== m.stream || levelNum !== m.classification_level || payPointNum !== m.pay_point || empType !== m.employment_type;
  const missing = mappingMissingFields({ stream, classification_level: levelNum, pay_point: payPointNum, employment_type: empType });
  const resolvedRate = useMemo(
    () => (missing.length === 0 ? rateMap[rateKey(stream!, empType!, levelNum!, payPointNum!)] ?? null : null),
    [rateMap, stream, empType, levelNum, payPointNum, missing.length],
  );
  const confirmed = m.status === "confirmed";

  return (
    <TableRow>
      <TableCell className="font-medium text-sm">{m.employees?.full_name ?? "Worker"}</TableCell>
      <TableCell>
        <Select value={stream ?? undefined} onValueChange={setStream} disabled={confirmed}>
          <SelectTrigger className="h-8 w-[190px] text-xs"><SelectValue placeholder="Set stream" /></SelectTrigger>
          <SelectContent>{STREAMS.map((s) => <SelectItem key={s.value} value={s.value} className="text-xs">{s.label}</SelectItem>)}</SelectContent>
        </Select>
      </TableCell>
      <TableCell><Input type="number" min={1} max={8} placeholder="Set" aria-label="Level" className="h-8 w-14 text-xs" value={level} disabled={confirmed} onChange={(e) => setLevel(e.target.value)} /></TableCell>
      <TableCell><Input type="number" min={1} max={4} placeholder="Set" aria-label="Pay point" className="h-8 w-14 text-xs" value={payPoint} disabled={confirmed} onChange={(e) => setPayPoint(e.target.value)} /></TableCell>
      <TableCell>
        <Select value={empType ?? undefined} onValueChange={setEmpType} disabled={confirmed}>
          <SelectTrigger className="h-8 w-[90px] text-xs"><SelectValue placeholder="Set type" /></SelectTrigger>
          <SelectContent>{EMPTYPES.map((s) => <SelectItem key={s.value} value={s.value} className="text-xs">{s.label}</SelectItem>)}</SelectContent>
        </Select>
      </TableCell>
      <TableCell className="text-right text-sm tabular-nums">
        {missing.length > 0 ? <span className="text-muted-foreground text-xs">—</span>
          : resolvedRate == null ? <span className="text-destructive text-xs">no rate</span> : `${AUD(resolvedRate)}/h`}
      </TableCell>
      <TableCell>
        {confirmed ? <Badge variant="default">Confirmed</Badge>
          : missing.length > 0 ? <Badge variant="outline" className="border-warning text-warning-emphasis" title={m.basis ?? undefined}>Set {missing.join(", ")}</Badge>
          : <Badge variant="secondary" title={m.basis ?? undefined}>Provisional — confirm level</Badge>}
      </TableCell>
      <TableCell className="text-right">
        <div className="flex items-center gap-1 justify-end">
          {!confirmed && dirty && (
            <Button size="sm" variant="outline" className="h-7" disabled={busy || (level.trim() !== "" && levelNum == null) || payPointNum == null}
              onClick={() => onSave({ id: m.id, stream, classification_level: levelNum, pay_point: payPointNum, employment_type: empType })}>
              <Save className="h-3.5 w-3.5 mr-1" /> Save
            </Button>
          )}
          {!confirmed ? (
            <Button size="sm" className="h-7" disabled={busy || dirty || missing.length > 0 || resolvedRate == null} onClick={() => onConfirm(true)}
              title={missing.length > 0 ? `Set the ${missing.join(", ")} first` : dirty ? "Save first" : undefined}>
              <Check className="h-3.5 w-3.5 mr-1" /> Confirm
            </Button>
          ) : (
            <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => onConfirm(false)}>
              <RotateCcw className="h-3.5 w-3.5 mr-1" /> Reopen
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}
