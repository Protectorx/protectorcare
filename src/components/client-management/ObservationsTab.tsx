import { useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { supabase } from "@/integrations/supabase/client";
import { dbRpc, dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { toast } from "sonner";
import { AlertTriangle, Loader2, Plus, Settings2 } from "lucide-react";
import { reportSaveError } from "@/lib/form-feedback";
import {
  BGL_TIMINGS, BGL_TIMING_LABEL, FIELDS, KIND_FIELDS, KIND_LABEL, OBSERVATION_KINDS, THRESHOLDS, breachLabel,
  emptyKindDraft, kindPayload, kindProblems, summarise, thresholdsPayload,
  type KindDraft, type NumericField, type Observation, type ObservationKind, type ObservationSettings,
} from "@/lib/observations";

/**
 * Clinical observation charts (parity A09).
 *
 * The rules live in the database (20261224000400_client_observations.sql): who reads, who records, that only staff
 * mark a reading entered in error, the ranges, and the threshold alerts. This screen offers what the caller may do and
 * shows the trends; a refused action comes back as the database's sentence.
 */

// Series colours: the first two slots of the validated reference palette (blue, orange), light and dark. The light
// orange is under 3:1 on the card, so every chart has the readings table below it.
const SERIES_A = { light: "#257de0", dark: "#338ced" };
const SERIES_B = { light: "#f47230", dark: "#e76624" };

/** The charts drawn for each kind: one axis each, so measures with different units get their own chart. */
const CHARTS: Record<ObservationKind, { title: string; fields: NumericField[] }[]> = {
  vitals: [
    { title: "Blood pressure (mmHg)", fields: ["systolic", "diastolic"] },
    { title: "Pulse (bpm)", fields: ["pulse"] },
    { title: "Oxygen saturation (%)", fields: ["spo2"] },
    { title: "Temperature (°C)", fields: ["temperature"] },
    { title: "Respiratory rate (/min)", fields: ["resp_rate"] },
  ],
  glucose: [{ title: "Blood glucose (mmol/L)", fields: ["bgl"] }],
  bowel: [{ title: "Bristol stool type", fields: ["bristol_type"] }],
  fluid: [{ title: "Fluid balance (ml)", fields: ["fluid_in_ml", "fluid_out_ml"] }],
  weight: [{ title: "Weight (kg)", fields: ["weight_kg"] }],
};

const RANGES = { "30": "Last 30 days", "90": "Last 90 days", "365": "Last 12 months" } as const;
type RangeKey = keyof typeof RANGES;

const fmtWhen = (ts: string) =>
  new Date(ts).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
const fmtTick = (ms: number) => new Date(ms).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
/** a moment as a datetime-local value in the viewer's own time */
const toLocalInput = (d: Date) => {
  const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return x.toISOString().slice(0, 16);
};
const localNow = () => toLocalInput(new Date());
/** the database takes readings up to a year back */
const localYearAgo = () => { const d = new Date(); d.setFullYear(d.getFullYear() - 1); d.setDate(d.getDate() + 1); return toLocalInput(d); };

interface Props {
  /** Fixed client (the coordination workspace): no client picker. */
  clientId?: string;
}

export default function ObservationsTab({ clientId: fixedClientId }: Props = {}) {
  const { tenantId, user, hasRole } = useAuth();
  const qc = useQueryClient();
  const location = useLocation();
  const isStaff = (hasRole("manager") || hasRole("company_admin") || hasRole("platform_admin")) && !hasRole("auditor");

  const [pickedClientId, setClientId] = useState(() => new URLSearchParams(location.search).get("client") ?? "");
  // follow ?client= on every navigation (an alert's link while this tab is already open does not remount it)
  useEffect(() => {
    const c = new URLSearchParams(location.search).get("client");
    if (c && !fixedClientId) setClientId(c);
  }, [location.key, location.search, fixedClientId]);
  const clientId = fixedClientId ?? pickedClientId;
  const [kind, setKind] = useState<ObservationKind>("vitals");
  const [range, setRange] = useState<RangeKey>("90");
  const [recording, setRecording] = useState<{ kind: ObservationKind; d: KindDraft; at: string } | null>(null);
  const [voiding, setVoiding] = useState<{ o: Observation; reason: string } | null>(null);
  const [editing, setEditing] = useState<{ charts: ObservationKind[]; text: Record<string, string> } | null>(null);

  const { data: clients = [] } = useQuery({
    queryKey: ["obs-clients", tenantId],
    // the coordination workspace passes its client: no list needed
    enabled: !!tenantId && !fixedClientId,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients")
        .select("id, name").eq("tenant_id", tenantId!).is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
  });

  const { data: isCoordinator = false } = useQuery({
    queryKey: ["obs-coordinator", clientId, user?.id],
    enabled: !!clientId && !!user?.id && !isStaff && !hasRole("auditor"),
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("coordinator_assignments").select("id")
        .eq("client_id", clientId).eq("user_id", user!.id).eq("is_active", true).limit(1);
      if (error) throw error;
      return (data ?? []).length > 0;
    },
  });
  // a soft-deleted client (a stale link) is not in the list: its readings are history, so nothing is offered
  const clientActive = !!fixedClientId || clients.some((c) => c.id === clientId);
  const canWrite = clientActive && (isStaff || (isCoordinator && !hasRole("auditor")));
  const canVoid = clientActive && isStaff;

  const { data: settings } = useQuery({
    queryKey: ["obs-settings", clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_observation_settings").select("*").eq("client_id", clientId).maybeSingle();
      if (error) throw error;
      return (data ?? null) as ObservationSettings | null;
    },
  });

  const since = useMemo(() => {
    const d = new Date(); d.setDate(d.getDate() - Number(range));
    return d.toISOString();
  }, [range]);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["obs-rows", clientId, kind, since],
    enabled: !!clientId,
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("client_observations").select("*")
        .eq("client_id", clientId).eq("kind", kind).gte("observed_at", since)
        .order("observed_at", { ascending: false }).limit(500);
      if (error) throw error;
      return (data ?? []) as Observation[];
    },
  });

  // who recorded each reading: a worker on the phone (employees) or a login on the web (profiles)
  const { data: names = {} } = useQuery({
    queryKey: ["obs-names", rows.map((r) => r.id).join(",")],
    enabled: rows.length > 0,
    queryFn: async () => {
      const emp = [...new Set(rows.map((r) => r.employee_id).filter(Boolean))] as string[];
      const usr = [...new Set(rows.flatMap((r) => [r.recorded_by, r.voided_by]).filter(Boolean))] as string[];
      const out: Record<string, string> = {};
      if (emp.length) {
        const { data, error } = await supabase.from("employees").select("id, full_name").in("id", emp);
        if (error) throw error;
        for (const e of data ?? []) out[e.id] = e.full_name ?? "Worker";
      }
      if (usr.length) {
        const { data, error } = await supabase.from("profiles").select("id, full_name").in("id", usr);
        if (error) throw error;
        for (const p of data ?? []) out[p.id] = p.full_name ?? "Staff";
      }
      return out;
    },
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["obs-rows", clientId] });
    qc.invalidateQueries({ queryKey: ["obs-settings", clientId] });
  };

  const record = useMutation({
    mutationFn: async (r: { kind: ObservationKind; d: KindDraft; at: string }) => {
      // an empty "When" is now; the browser's own time otherwise
      const at = r.at ? new Date(r.at) : new Date();
      if (Number.isNaN(at.getTime())) throw new Error("Choose when the reading was taken.");
      const payload = { ...kindPayload(r.kind, r.d), observed_at: at.toISOString() };
      const { error } = await dbRpc("observation_record", { _client_id: clientId, _values: payload });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Observation recorded"); setRecording(null); invalidate(); },
    onError: (e) => reportSaveError(e, { entity: "observation", verb: "record" }),
  });

  const voidIt = useMutation({
    mutationFn: async (v: { o: Observation; reason: string }) => {
      const { error } = await dbRpc("observation_void", { _observation_id: v.o.id, _reason: v.reason });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Marked entered in error"); setVoiding(null); invalidate(); },
    onError: (e) => reportSaveError(e, { entity: "observation", verb: "mark" }),
  });

  const saveSettings = useMutation({
    mutationFn: async (v: { charts: ObservationKind[]; payload: Record<string, number | null> }) => {
      const { error } = await dbRpc("observation_settings_save", { _client_id: clientId, _charts: v.charts, _thresholds: v.payload });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Charts and thresholds saved"); setEditing(null); invalidate(); },
    onError: (e) => reportSaveError(e, { entity: "observation charts", verb: "save" }),
  });

  const active = settings?.charts ?? [];
  const recorded = rows.filter((r) => r.status === "recorded");
  const breachedCount = recorded.filter((r) => r.breaches.length > 0).length;

  const openSettings = () => {
    const text: Record<string, string> = {};
    for (const t of THRESHOLDS) for (const k of [t.min, t.max]) {
      if (k) { const v = settings?.[k]; text[k] = v == null ? "" : String(v); }
    }
    setEditing({ charts: [...active], text });
  };

  const recordProblems = recording ? kindProblems(recording.kind, recording.d) : [];
  const settingsCheck = editing ? thresholdsPayload(editing.text) : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        {!fixedClientId && (
          <div className="space-y-1">
            <Label htmlFor="obs-client">Client</Label>
            <Select value={clientId} onValueChange={setClientId}>
              <SelectTrigger id="obs-client" className="w-72"><SelectValue placeholder="Choose a client" /></SelectTrigger>
              <SelectContent>{clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        )}
        {clientId && canWrite && (
          <>
            <Button onClick={() => setRecording({ kind, d: emptyKindDraft(), at: localNow() })}><Plus className="mr-2 h-4 w-4" />Record observation</Button>
            <Button variant="outline" onClick={openSettings}><Settings2 className="mr-2 h-4 w-4" />Charts and thresholds</Button>
          </>
        )}
      </div>

      {!clientId && <p className="text-sm text-muted-foreground">Choose a client to see their observation charts.</p>}

      {clientId && (
        <>
          <p className="text-sm text-muted-foreground">
            {active.length
              ? <>Workers record {active.map((k) => KIND_LABEL[k].toLowerCase()).join(", ")} on the phone when they complete a shift.</>
              : <>No charts are kept for this client yet, so workers are not asked for observations.{canWrite ? " Choose them under Charts and thresholds." : ""}</>}
          </p>

          {/* filters: one row above the charts */}
          <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Chart filters">
            {OBSERVATION_KINDS.map((k) => (
              <Button key={k} size="sm" variant={k === kind ? "default" : "outline"} onClick={() => setKind(k)} aria-pressed={k === kind}>
                {KIND_LABEL[k]}{active.includes(k) ? "" : " (not kept)"}
              </Button>
            ))}
            <div className="ml-auto">
              <Select value={range} onValueChange={(v) => setRange(v as RangeKey)}>
                <SelectTrigger className="w-44" aria-label="Time range"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(RANGES) as RangeKey[]).map((r) => <SelectItem key={r} value={r}>{RANGES[r]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>

          {isLoading ? (
            <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : (
            <>
              <div className="grid gap-4 md:grid-cols-2">
                {CHARTS[kind].map((c) => (
                  <TrendChart key={c.title} title={c.title} fields={c.fields} rows={recorded} settings={settings ?? null} dotsOnly={kind === "bowel"} />
                ))}
              </div>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">
                    {KIND_LABEL[kind]} readings
                    {breachedCount > 0 && <span className="ml-2 text-sm font-normal text-muted-foreground">{breachedCount} outside the client's thresholds</span>}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {rows.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No {KIND_LABEL[kind].toLowerCase()} readings in this period.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>When</TableHead>
                          <TableHead>Reading</TableHead>
                          <TableHead>Recorded by</TableHead>
                          <TableHead>Thresholds</TableHead>
                          {canVoid && <TableHead className="w-0" />}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {rows.map((o) => {
                          const voided = o.status === "entered_in_error";
                          const who = o.employee_id ? names[o.employee_id] ?? "Worker" : o.recorded_by ? names[o.recorded_by] ?? "Staff" : "-";
                          return (
                            <TableRow key={o.id} className={voided ? "text-muted-foreground" : undefined}>
                              <TableCell className="whitespace-nowrap">{fmtWhen(o.observed_at)}</TableCell>
                              <TableCell>
                                <span className={voided ? "line-through" : undefined}>{summarise(o)}</span>
                                {o.note && <div className="text-xs text-muted-foreground">{o.note}</div>}
                                {voided && (
                                  <div className="text-xs">Entered in error: {o.void_reason} ({o.voided_by ? names[o.voided_by] ?? "Staff"
                                    : o.employee_id ? `${names[o.employee_id] ?? "the worker"}, on the phone` : "Staff"}, {o.voided_at ? fmtWhen(o.voided_at) : ""})</div>
                                )}
                              </TableCell>
                              <TableCell>{who}<div className="text-xs text-muted-foreground">{o.source === "worker_mobile" ? "Phone, at shift completion" : "Web"}</div></TableCell>
                              <TableCell>
                                {o.breaches.length > 0 && !voided ? (
                                  <span className="inline-flex flex-wrap items-center gap-1">
                                    <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden />
                                    {o.breaches.map((b) => <Badge key={b} variant="destructive">{breachLabel(b)}</Badge>)}
                                  </span>
                                ) : <span className="text-xs text-muted-foreground">{voided ? "-" : "Within range"}</span>}
                              </TableCell>
                              {canVoid && (
                                <TableCell>
                                  {!voided && <Button size="sm" variant="ghost" onClick={() => setVoiding({ o, reason: "" })}>Entered in error</Button>}
                                </TableCell>
                              )}
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </>
      )}

      {/* record one observation */}
      <Dialog open={!!recording} onOpenChange={(o) => !o && setRecording(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Record observation</DialogTitle>
            <DialogDescription>A reading outside the client's thresholds alerts the managers and the client's coordinator.</DialogDescription>
          </DialogHeader>
          {recording && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="obs-kind">Chart</Label>
                  <Select value={recording.kind} onValueChange={(v) => setRecording({ ...recording, kind: v as ObservationKind, d: emptyKindDraft() })}>
                    <SelectTrigger id="obs-kind"><SelectValue /></SelectTrigger>
                    <SelectContent>{OBSERVATION_KINDS.map((k) => <SelectItem key={k} value={k}>{KIND_LABEL[k]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="obs-at">When</Label>
                  <Input id="obs-at" type="datetime-local" value={recording.at} min={localYearAgo()} max={localNow()} onChange={(e) => setRecording({ ...recording, at: e.target.value })} />
                </div>
              </div>
              {recording.kind === "bowel" && (
                <div className="flex gap-4">
                  {[true, false].map((v) => (
                    <label key={String(v)} className="flex items-center gap-2 text-sm">
                      <input type="radio" name="obs-bowel" checked={recording.d.bowel_opened === v}
                        onChange={() => setRecording({ ...recording, d: { ...recording.d, bowel_opened: v, values: v ? recording.d.values : {} } })} />
                      {v ? "Bowels opened" : "Not opened"}
                    </label>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                {KIND_FIELDS[recording.kind]
                  .filter((f) => recording.kind !== "bowel" || recording.d.bowel_opened === true)
                  .map((f) => {
                    const def = FIELDS[f];
                    return (
                      <div key={f} className="space-y-1">
                        <Label htmlFor={`obs-${f}`}>{def.label}{def.unit ? ` (${def.unit})` : ""}</Label>
                        <Input id={`obs-${f}`} inputMode={def.dp ? "decimal" : "numeric"} value={recording.d.values[f] ?? ""}
                          onChange={(e) => setRecording({ ...recording, d: { ...recording.d, values: { ...recording.d.values, [f]: e.target.value } } })} />
                      </div>
                    );
                  })}
              </div>
              {recording.kind === "glucose" && (
                <div className="space-y-1">
                  <Label htmlFor="obs-timing">When in the day</Label>
                  <Select value={recording.d.bgl_timing || "unset"} onValueChange={(v) => setRecording({ ...recording, d: { ...recording.d, bgl_timing: v === "unset" ? "" : (v as KindDraft["bgl_timing"]) } })}>
                    <SelectTrigger id="obs-timing"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unset">Not given</SelectItem>
                      {BGL_TIMINGS.map((t) => <SelectItem key={t} value={t}>{BGL_TIMING_LABEL[t]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="space-y-1">
                <Label htmlFor="obs-note">Note (optional)</Label>
                <Textarea id="obs-note" value={recording.d.note ?? ""} maxLength={1000} onChange={(e) => setRecording({ ...recording, d: { ...recording.d, note: e.target.value } })} />
              </div>
              {recordProblems.length > 0 && <p role="alert" className="text-sm text-destructive">{recordProblems.join(" ")}</p>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setRecording(null)}>Cancel</Button>
            <Button disabled={!recording || recordProblems.length > 0 || record.isPending} onClick={() => recording && record.mutate(recording)}>
              {record.isPending ? "Saving..." : "Record"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* entered in error */}
      <Dialog open={!!voiding} onOpenChange={(o) => !o && setVoiding(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark entered in error</DialogTitle>
            <DialogDescription>The reading stays on record, crossed out, and leaves the charts. Say why it is wrong.</DialogDescription>
          </DialogHeader>
          {voiding && (
            <div className="space-y-2">
              <p className="text-sm">{fmtWhen(voiding.o.observed_at)}: {summarise(voiding.o)}</p>
              <Label htmlFor="obs-void">Reason</Label>
              <Textarea id="obs-void" value={voiding.reason} onChange={(e) => setVoiding({ ...voiding, reason: e.target.value })} placeholder="e.g. Recorded on the wrong client" />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setVoiding(null)}>Cancel</Button>
            <Button variant="destructive" disabled={!voiding || voiding.reason.trim().length < 5 || voidIt.isPending} onClick={() => voiding && voidIt.mutate(voiding)}>
              Mark entered in error
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* charts and thresholds */}
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Charts and thresholds</DialogTitle>
            <DialogDescription>
              The charts kept are what workers are asked for on the phone. Set thresholds from the client's health plan; a
              reading outside one alerts the managers and the client's coordinator. Leave a box empty for no threshold.
            </DialogDescription>
          </DialogHeader>
          {editing && settingsCheck && (
            <div className="space-y-5">
              <div className="flex flex-wrap gap-4">
                {OBSERVATION_KINDS.map((k) => (
                  <label key={k} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={editing.charts.includes(k)}
                      onCheckedChange={(c) => setEditing({ ...editing, charts: c ? [...editing.charts, k] : editing.charts.filter((x) => x !== k) })} />
                    {KIND_LABEL[k]}
                  </label>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {THRESHOLDS.map((t) => {
                  const def = FIELDS[t.field];
                  return (
                    <div key={t.field} className="space-y-1">
                      <Label>{def.label}{def.unit ? ` (${def.unit})` : ""}</Label>
                      <div className="flex gap-2">
                        {t.min && <Input aria-label={`${def.label} minimum`} placeholder="min" inputMode="decimal" value={editing.text[t.min] ?? ""}
                          onChange={(e) => setEditing({ ...editing, text: { ...editing.text, [t.min!]: e.target.value } })} />}
                        {t.max && <Input aria-label={`${def.label} maximum`} placeholder="max" inputMode="decimal" value={editing.text[t.max] ?? ""}
                          onChange={(e) => setEditing({ ...editing, text: { ...editing.text, [t.max!]: e.target.value } })} />}
                      </div>
                    </div>
                  );
                })}
              </div>
              {settingsCheck.problems.length > 0 && <p role="alert" className="text-sm text-destructive">{settingsCheck.problems.join(" ")}</p>}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button disabled={!editing || !!settingsCheck?.problems.length || saveSettings.isPending}
              onClick={() => editing && settingsCheck && saveSettings.mutate({ charts: editing.charts, payload: settingsCheck.payload })}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** One measure (or two of the same unit) over time, with the client's thresholds as dashed lines. */
function TrendChart({ title, fields, rows, settings, dotsOnly }: {
  title: string; fields: NumericField[]; rows: Observation[]; settings: ObservationSettings | null;
  /** categories, not a level (Bristol types): points only, no joining line */
  dotsOnly?: boolean;
}) {
  const points = rows
    .filter((r) => fields.some((f) => r[f] != null))
    .map((r) => ({ t: new Date(r.observed_at).getTime(), ...Object.fromEntries(fields.map((f) => [f, r[f] == null ? null : Number(r[f])])), breaches: r.breaches }))
    .sort((a, b) => a.t - b.t);
  const config: ChartConfig = Object.fromEntries(fields.map((f, i) => [f, { label: FIELDS[f].short, theme: i === 0 ? SERIES_A : SERIES_B }]));
  const lines = THRESHOLDS.filter((t) => fields.includes(t.field)).flatMap((t) =>
    [t.min, t.max].filter((k): k is string => !!k && settings?.[k] != null)
      .map((k) => ({ key: k, value: Number(settings![k]), label: `${FIELDS[t.field].short} ${k.endsWith("_min") ? "min" : "max"} ${settings![k]}` })));

  return (
    <Card>
      <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">{title}</CardTitle></CardHeader>
      <CardContent>
        {points.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No readings in this period.</p>
        ) : (
          <ChartContainer config={config} className="h-48 w-full">
            <LineChart data={points} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid vertical={false} strokeOpacity={0.4} />
              <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={fmtTick} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis width={40} tickLine={false} axisLine={false} domain={["auto", "auto"]} />
              {lines.map((l) => (
                <ReferenceLine key={l.key} y={l.value} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4"
                  label={{ value: l.label, position: "insideTopRight", fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
              ))}
              <ChartTooltip cursor={{ strokeDasharray: "3 3" }}
                content={<ChartTooltipContent labelFormatter={(_, p) => (p?.[0]?.payload?.t ? fmtWhen(new Date(p[0].payload.t).toISOString()) : "")} />} />
              {fields.length > 1 && <ChartLegend content={<ChartLegendContent />} />}
              {fields.map((f) => (
                <Line key={f} dataKey={f} type="monotone" stroke={dotsOnly ? "none" : `var(--color-${f})`} strokeWidth={2} connectNulls={!dotsOnly}
                  dot={{ r: 4, strokeWidth: 2, stroke: `var(--color-${f})`, fill: "hsl(var(--card))" }} activeDot={{ r: 6 }} isAnimationActive={false} />
              ))}
            </LineChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
