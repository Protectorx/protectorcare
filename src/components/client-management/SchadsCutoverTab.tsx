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
import { Loader2, ShieldAlert, Check, RotateCcw, Save, ArrowRightLeft } from "lucide-react";
import { toast } from "sonner";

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

type Mapping = {
  id: string; employee_id: string; stream: string; classification_level: number; pay_point: number;
  employment_type: string; status: string; basis: string | null; employees: { full_name: string } | null;
};

/** Award classification sign-off. A tenant admin reviews each worker's provisional (stream, level,
 *  pay-point, employment-type), corrects it, and confirms. Confirming validates a matching award rate
 *  exists. Only once every active worker is confirmed can the tenant be cut over to award rates. The
 *  numbers here are PROVISIONAL and carry no legal weight until the employer confirms each classification. */
export default function SchadsCutoverTab() {
  const { tenant } = useAuth();
  const qc = useQueryClient();
  const [cutoverOpen, setCutoverOpen] = useState(false);

  const { data: mappings = [], isLoading } = useQuery({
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

  const { data: rateMap = {} } = useQuery({
    queryKey: ["schads_award_rates_lookup", tenant?.id],
    queryFn: async (): Promise<Record<string, number>> => {
      const { data } = await dbUntyped.from("schads_pay_rates")
        .select("stream, employment_type, classification_level, pay_point, base_hourly_rate")
        .eq("source", "award_default");
      const m: Record<string, number> = {};
      for (const r of (data ?? []) as any[]) m[rateKey(r.stream, r.employment_type, r.classification_level, r.pay_point)] = Number(r.base_hourly_rate);
      return m;
    },
    enabled: !!tenant,
  });

  const confirmedCount = mappings.filter((m) => m.status === "confirmed").length;
  const allConfirmed = mappings.length > 0 && confirmedCount === mappings.length;

  const invalidate = () => { qc.invalidateQueries({ queryKey: ["schads_mappings"] }); };

  const save = useMutation({
    mutationFn: async (m: { id: string; stream: string; classification_level: number; pay_point: number; employment_type: string }) => {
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
      <Card className="border-destructive bg-destructive/15 dark:bg-destructive/15">
        <CardContent className="py-3 flex items-start gap-2">
          <ShieldAlert className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
          <div className="text-sm">
            <p className="font-medium text-destructive dark:text-destructive">Provisional — pending classification confirmation</p>
            <p className="text-xs text-destructive dark:text-destructive">These award classifications are a draft. Each is your responsibility as the employer to confirm. Pay is not moved to award rates until every active worker below is confirmed and the organisation is cut over.</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center justify-between gap-2">
            <span>Worker classifications</span>
            <div className="flex items-center gap-2">
              <Badge variant={allConfirmed ? "default" : "secondary"}>{confirmedCount}/{mappings.length} confirmed</Badge>
              <Button size="sm" className="h-7" disabled={!allConfirmed || cutover.isPending} onClick={() => setCutoverOpen(true)}>
                <ArrowRightLeft className="h-3.5 w-3.5 mr-1" /> Cut over to award rates
              </Button>
            </div>
          </CardTitle>
          <CardDescription>Set each worker's award stream, level, pay-point and employment type, then confirm. {allConfirmed ? "All confirmed — this organisation is ready for award cutover." : "Cutover unlocks once all are confirmed."}</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? <div className="py-10 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
          : mappings.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No active workers to classify.</p>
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
  onSave: (d: { id: string; stream: string; classification_level: number; pay_point: number; employment_type: string }) => void;
  onConfirm: (confirm: boolean) => void; busy: boolean;
}) {
  const [stream, setStream] = useState(m.stream);
  const [level, setLevel] = useState(m.classification_level);
  const [payPoint, setPayPoint] = useState(m.pay_point);
  const [empType, setEmpType] = useState(m.employment_type);

  const dirty = stream !== m.stream || level !== m.classification_level || payPoint !== m.pay_point || empType !== m.employment_type;
  const resolvedRate = useMemo(() => rateMap[rateKey(stream, empType, level, payPoint)] ?? null, [rateMap, stream, empType, level, payPoint]);
  const confirmed = m.status === "confirmed";

  return (
    <TableRow>
      <TableCell className="font-medium text-sm">{m.employees?.full_name ?? "Worker"}</TableCell>
      <TableCell>
        <Select value={stream} onValueChange={setStream} disabled={confirmed}>
          <SelectTrigger className="h-8 w-[190px] text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>{STREAMS.map((s) => <SelectItem key={s.value} value={s.value} className="text-xs">{s.label}</SelectItem>)}</SelectContent>
        </Select>
      </TableCell>
      <TableCell><Input type="number" min={1} max={8} className="h-8 w-14 text-xs" value={level} disabled={confirmed} onChange={(e) => setLevel(Number(e.target.value))} /></TableCell>
      <TableCell><Input type="number" min={1} max={4} className="h-8 w-14 text-xs" value={payPoint} disabled={confirmed} onChange={(e) => setPayPoint(Number(e.target.value))} /></TableCell>
      <TableCell>
        <Select value={empType} onValueChange={setEmpType} disabled={confirmed}>
          <SelectTrigger className="h-8 w-[90px] text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>{EMPTYPES.map((s) => <SelectItem key={s.value} value={s.value} className="text-xs">{s.label}</SelectItem>)}</SelectContent>
        </Select>
      </TableCell>
      <TableCell className="text-right text-sm tabular-nums">
        {resolvedRate == null ? <span className="text-destructive text-xs">no rate</span> : `${AUD(resolvedRate)}/h`}
      </TableCell>
      <TableCell><Badge variant={confirmed ? "default" : "secondary"}>{confirmed ? "Confirmed" : "Provisional"}</Badge></TableCell>
      <TableCell className="text-right">
        <div className="flex items-center gap-1 justify-end">
          {!confirmed && dirty && (
            <Button size="sm" variant="outline" className="h-7" disabled={busy} onClick={() => onSave({ id: m.id, stream, classification_level: level, pay_point: payPoint, employment_type: empType })}>
              <Save className="h-3.5 w-3.5 mr-1" /> Save
            </Button>
          )}
          {!confirmed ? (
            <Button size="sm" className="h-7" disabled={busy || dirty || resolvedRate == null} onClick={() => onConfirm(true)}>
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
