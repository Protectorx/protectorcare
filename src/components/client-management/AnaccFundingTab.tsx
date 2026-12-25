import { orgToday } from "@/lib/org-date";
import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Loader2, Calculator, AlertCircle, Save, Info } from "lucide-react";
import { calculateDailySubsidy, type AnaccRates } from "@/lib/anacc-funding";
import { reseedWeightDraft, seedResidentClass } from "@/lib/anacc-funding-draft";
import { useTenantCapabilities } from "@/hooks/use-tenant-capabilities";

// Residential aged-care AN-ACC funding surface. Two jobs:
//   (1) a DATA-ENTRY surface for the official AN-ACC class NWAU weights (classes 1-13) — the
//       numbers come from the operator / AN-ACC Funding Guide, we never invent them.
//   (2) each aged-care resident's estimated daily AN-ACC subsidy, computed by the shared engine
//       (src/lib/anacc-funding.ts) — never re-implemented here.
// FAIL-CLOSED: an_acc_rates / an_acc_class_nwau are NOT tenant-scoped (national reference data).
// If the price or a class weight isn't loaded, the engine returns { valid:false }, and we surface
// that honestly — no fabricated dollar figure ever reaches the screen.

const CLASSES = Array.from({ length: 13 }, (_, i) => i + 1); // 1..13

interface AnaccRateRow {
  id: string;
  effective_from: string;
  effective_to: string | null;
  an_acc_price_per_nwau: number;
  base_care_tariff_nwau: number | null;
  source: string | null;
}
interface ClassWeightRow {
  id: string;
  rate_id: string;
  classification: number;
  nwau_weight: number;
}
interface Resident {
  id: string;
  name: string | null;
}
interface ResidentDetailRow {
  client_id: string;
  an_acc_classification: number | null;
}

// Stable empty defaults for the queries below. `data` is undefined while a query is loading or
// disabled (e.g. no current AN-ACC rate → the weights query never runs); an inline `= []` there
// allocates a NEW array every render, which re-fires any effect keyed on it. That was the render
// loop QA hit on this tab — see the seed effects below.
const NO_RESIDENTS: Resident[] = [];
const NO_DETAILS: ResidentDetailRow[] = [];
const NO_WEIGHTS: ClassWeightRow[] = [];

const audFmt = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", minimumFractionDigits: 2 });
const fmtAud = (n: number) => audFmt.format(n);
const parsePos = (v: string) => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function AnaccFundingTab() {
  const { tenantId, hasRole } = useAuth();
  // AN-ACC subsidises RESIDENTIAL care. Support at Home is funded by quarterly
  // budgets through Services Australia, not AN-ACC.
  const { residentialAgedCare, isLoading: capsLoading } = useTenantCapabilities();
  const qc = useQueryClient();
  const today = orgToday();

  // AN-ACC price per NWAU and class weights are NATIONAL reference rates (no tenant column) and
  // only platform_admin holds a write policy on them. Offering the editor to tenant admins
  // produced a "saved" toast while RLS silently updated zero rows (QA 2026-09-24).
  const canEdit = hasRole("platform_admin");

  // Per-resident AN-ACC class picks. Seeded from + saved to resident_details.an_acc_classification.
  const [residentClass, setResidentClass] = useState<Record<string, string>>({});
  // Editable drafts, seeded from the server on load / after save.
  const [weightDraft, setWeightDraft] = useState<Record<number, string>>({});
  const [bctDraft, setBctDraft] = useState("");

  // Aged-care residents (tenant-scoped).
  const { data: residents = NO_RESIDENTS } = useQuery({
    queryKey: ["anacc_residents", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("id, name")
        .eq("tenant_id", tenantId!).eq("segment", "aged_care").is("deleted_at", null).order("name");
      if (error) throw error;
      return (data ?? []) as Resident[];
    },
    enabled: !!tenantId,
  });

  // Persisted per-resident AN-ACC classification (resident_details) — seeds the picker.
  const { data: residentDetails = NO_DETAILS } = useQuery({
    queryKey: ["resident_details", tenantId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("resident_details")
        .select("client_id, an_acc_classification").eq("tenant_id", tenantId!);
      if (error) throw error;
      return (data ?? []) as ResidentDetailRow[];
    },
    enabled: !!tenantId,
  });
  // Seed picks from persisted classes. The reducer returns `prev` itself when nothing new arrives,
  // so React bails out — this effect can never schedule a render by itself.
  useEffect(() => {
    setResidentClass((prev) => seedResidentClass(prev, residentDetails));
  }, [residentDetails]);

  // Persist a resident's class so it survives reloads (admins only).
  const saveResidentClass = useMutation({
    mutationFn: async ({ clientId, cls }: { clientId: string; cls: number }) => {
      const { error } = await dbUntyped.from("resident_details").upsert(
        { tenant_id: tenantId!, client_id: clientId, an_acc_classification: cls, updated_at: new Date().toISOString() },
        { onConflict: "client_id" });
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["resident_details"] }),
  });

  // Current-effective national AN-ACC rate (not tenant-scoped).
  const { data: rate = null, isLoading: rateLoading } = useQuery({
    queryKey: ["anacc_rate", today],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("an_acc_rates")
        .select("id, effective_from, effective_to, an_acc_price_per_nwau, base_care_tariff_nwau, source")
        .lte("effective_from", today)
        .or(`effective_to.is.null,effective_to.gte.${today}`)
        .order("effective_from", { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      return (data as AnaccRateRow | null) ?? null;
    },
  });
  const rateId = rate?.id ?? null;

  // Class NWAU weights for the current rate.
  const { data: weights = NO_WEIGHTS, isLoading: weightsLoading } = useQuery({
    queryKey: ["anacc_class_nwau", rateId],
    queryFn: async () => {
      const { data, error } = await dbUntyped.from("an_acc_class_nwau")
        .select("id, rate_id, classification, nwau_weight")
        .eq("rate_id", rateId!).order("classification");
      if (error) throw error;
      return (data ?? []) as ClassWeightRow[];
    },
    enabled: !!rateId,
  });

  // Seed editable drafts from the server truth (re-seeds after a successful save). Compare-before-set:
  // reseedWeightDraft returns `prev` when the seed is unchanged, so a no-op seed is a no-op render.
  // (Previously this set a fresh `{}` on every run while `weights` was a fresh `[]` on every render:
  // setState → render → effect → setState … and the page hung.)
  useEffect(() => {
    setWeightDraft((prev) => reseedWeightDraft(prev, weights));
  }, [weights]);
  useEffect(() => {
    setBctDraft(rate?.base_care_tariff_nwau == null ? "" : String(rate.base_care_tariff_nwau));
  }, [rate?.base_care_tariff_nwau]);

  // Server-truth rate object for the engine. Only SAVED weights count (fail-closed).
  const engineRates: AnaccRates | null = useMemo(() => {
    if (!rate) return null;
    const classNwau: Record<number, number> = {};
    for (const w of weights) classNwau[w.classification] = Number(w.nwau_weight);
    return {
      pricePerNwauPerDay: Number(rate.an_acc_price_per_nwau),
      classNwau,
      baseCareTariffNwau: rate.base_care_tariff_nwau == null ? null : Number(rate.base_care_tariff_nwau),
    };
  }, [rate, weights]);

  const loadedClassCount = weights.length;

  const saveWeights = useMutation({
    mutationFn: async () => {
      if (!canEdit) throw new Error("You don't have permission to edit AN-ACC weights");
      if (!rateId) throw new Error("No current AN-ACC rate to attach weights to");
      const rows = CLASSES
        .map((c) => ({ classification: c, nwau_weight: parsePos(weightDraft[c] ?? "") }))
        .filter((r) => r.nwau_weight != null)
        .map((r) => ({ rate_id: rateId, classification: r.classification, nwau_weight: r.nwau_weight }));
      if (rows.length === 0) throw new Error("Enter at least one class weight (must be a positive number)");
      const { error } = await dbUntyped.from("an_acc_class_nwau").upsert(rows, { onConflict: "rate_id,classification" });
      if (error) throw error;
      return rows.length;
    },
    onSuccess: (n) => { qc.invalidateQueries({ queryKey: ["anacc_class_nwau", rateId] }); toast.success(`Saved ${n} class weight${n === 1 ? "" : "s"}`); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save weights"),
  });

  const saveBct = useMutation({
    mutationFn: async () => {
      if (!canEdit) throw new Error("You don't have permission to edit the AN-ACC rate");
      if (!rateId) throw new Error("No current AN-ACC rate");
      const val = parsePos(bctDraft);
      if (val == null) throw new Error("Base Care Tariff NWAU must be a positive number");
      const { error } = await dbUntyped.from("an_acc_rates").update({ base_care_tariff_nwau: val }).eq("id", rateId);
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["anacc_rate", today] }); toast.success("Base Care Tariff NWAU saved"); },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save Base Care Tariff"),
  });

  // Placed after every hook so the guard can never change the hook order.
  if (!capsLoading && !residentialAgedCare) {
    return (
      <div className="rounded-md border border-border p-6 text-sm text-muted-foreground">
        <p className="font-medium text-foreground">Residential aged care is not enabled</p>
        <p className="mt-1">
          AN-ACC subsidises residential aged care. Support at Home is funded through quarterly
          budgets, not AN-ACC. Switch it on in Settings → Care Services if you run a residential
          service.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2"><Calculator className="h-5 w-5 text-primary" /> AN-ACC Funding</h2>
        <p className="text-sm text-muted-foreground">
          Residential aged-care AN-ACC subsidy. Enter the official class NWAU weights from the AN-ACC Funding Guide,
          then each resident's estimated daily subsidy is computed from the current AN-ACC price. Nothing is assumed —
          if a weight or the price isn't loaded, the estimate is withheld.
        </p>
      </div>

      {!canEdit && (
        <div className="flex items-start gap-2 rounded-lg border border-border bg-secondary/30 p-3 text-sm">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
          <span>AN-ACC price and class weights are national reference rates maintained by ProtectorCare from the published schedule. Your residents' classifications below are editable; the rates are read-only.</span>
        </div>
      )}

      {/* ---- AN-ACC rate ---- */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">AN-ACC rate</CardTitle></CardHeader>
        <CardContent>
          {rateLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
          ) : !rate ? (
            <div className="flex items-start gap-2 rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning-emphasis" />
              <span>No current-effective AN-ACC price loaded. Subsidy estimates can't be shown until the official AN-ACC price per NWAU is loaded into <code>an_acc_rates</code>.</span>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-border bg-secondary/30 p-3">
                  <div className="text-xs text-muted-foreground">Price per NWAU / day</div>
                  <div className="text-lg font-semibold tabular-nums">{fmtAud(Number(rate.an_acc_price_per_nwau))}</div>
                </div>
                <div className="rounded-lg border border-border bg-secondary/30 p-3">
                  <div className="text-xs text-muted-foreground">Effective from</div>
                  <div className="text-lg font-semibold tabular-nums">{rate.effective_from}</div>
                </div>
                <div className="rounded-lg border border-border bg-secondary/30 p-3">
                  <div className="text-xs text-muted-foreground">Base Care Tariff (NWAU)</div>
                  <div className="text-lg font-semibold tabular-nums">
                    {rate.base_care_tariff_nwau == null ? <span className="text-warning-emphasis text-sm font-medium">not set</span> : Number(rate.base_care_tariff_nwau)}
                  </div>
                </div>
              </div>
              {rate.source && <p className="text-xs text-muted-foreground">Source: {rate.source}</p>}

              {/* Inline BCT editor — the BCT NWAU is a per-resident/day fixed component. */}
              {canEdit && (
                <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Base Care Tariff NWAU {rate.base_care_tariff_nwau == null && <span className="text-warning-emphasis">(set the official BCT NWAU)</span>}</Label>
                    <Input type="number" min="0" step="0.0001" className="w-40" placeholder="e.g. 0.7854"
                      value={bctDraft} onChange={(e) => setBctDraft(e.target.value)} />
                  </div>
                  <Button size="sm" variant="outline" disabled={saveBct.isPending || parsePos(bctDraft) == null} onClick={() => saveBct.mutate()}>
                    {saveBct.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <Save className="h-4 w-4 mr-1.5" />} Save BCT
                  </Button>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ---- Class NWAU weights ---- */}
      <Card>
        <CardHeader className="pb-2 flex flex-row items-center justify-between">
          <CardTitle className="text-sm">Class NWAU weights (1-13)</CardTitle>
          {rate && <Badge variant="outline" className="text-xs">{loadedClassCount}/13 loaded</Badge>}
        </CardHeader>
        <CardContent className="space-y-3">
          {!rate ? (
            <p className="text-sm text-muted-foreground">Load an AN-ACC price first — class weights attach to the current rate.</p>
          ) : weightsLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
          ) : (
            <>
              {loadedClassCount === 0 && (
                <div className="flex items-start gap-2 rounded-lg border border-warning/15 bg-warning/15 p-3 text-sm">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning-emphasis" />
                  <span>Weights not loaded — enter the official AN-ACC class weights to enable subsidy estimates. Until then, no resident subsidy can be calculated.</span>
                </div>
              )}
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-24">Class</TableHead>
                      <TableHead>NWAU weight</TableHead>
                      <TableHead className="text-right">Variable / day (weight x price)</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {CLASSES.map((c) => {
                      const draft = weightDraft[c] ?? "";
                      const w = parsePos(draft);
                      const price = rate ? Number(rate.an_acc_price_per_nwau) : 0;
                      return (
                        <TableRow key={c}>
                          <TableCell className="font-medium">Class {c}</TableCell>
                          <TableCell>
                            {canEdit ? (
                              <Input type="number" min="0" step="0.0001" className="w-40" placeholder="not loaded"
                                value={draft} onChange={(e) => setWeightDraft((d) => ({ ...d, [c]: e.target.value }))} />
                            ) : (
                              <span className="tabular-nums">{w != null ? w : <span className="text-muted-foreground">not loaded</span>}</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right tabular-nums text-muted-foreground">
                            {w != null && price > 0 ? fmtAud(Math.round(w * price * 100) / 100) : "—"}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
              {canEdit && (
                <div className="flex justify-end">
                  <Button size="sm" disabled={saveWeights.isPending} onClick={() => saveWeights.mutate()}>
                    {saveWeights.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <Save className="h-4 w-4 mr-1.5" />} Save weights
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* ---- Resident daily subsidy ---- */}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Resident daily subsidy</CardTitle></CardHeader>
        <CardContent className="p-0">
          {residents.length === 0 ? (
            <div className="p-6 text-center text-sm text-muted-foreground">No aged-care residents yet. Add clients with the Aged Care segment to estimate their AN-ACC subsidy.</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Resident</TableHead>
                  <TableHead className="w-40">AN-ACC class</TableHead>
                  <TableHead className="text-right">Daily subsidy</TableHead>
                  <TableHead>Breakdown</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {residents.map((r) => {
                  const picked = residentClass[r.id];
                  const classNum = picked ? parseInt(picked, 10) : null;
                  const result = classNum != null && engineRates ? calculateDailySubsidy(classNum, engineRates) : null;
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="font-medium">{r.name || "—"}</TableCell>
                      <TableCell>
                        <Select value={picked ?? ""} onValueChange={(v) => { setResidentClass((m) => ({ ...m, [r.id]: v })); if (canEdit && v) saveResidentClass.mutate({ clientId: r.id, cls: Number(v) }); }} disabled={!engineRates}>
                          <SelectTrigger className="h-9"><SelectValue placeholder="Select class" /></SelectTrigger>
                          <SelectContent>
                            {CLASSES.map((c) => <SelectItem key={c} value={String(c)}>Class {c}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell className="text-right">
                        {!result ? (
                          <span className="text-xs text-muted-foreground">{engineRates ? "—" : "rate not loaded"}</span>
                        ) : result.valid ? (
                          <span className="font-semibold tabular-nums">{fmtAud(result.dailySubsidy)}</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-warning-emphasis">
                            <AlertCircle className="h-3.5 w-3.5" /> {result.error}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {result?.valid ? (
                          <span className="tabular-nums">
                            variable {fmtAud(result.breakdown.variable)}
                            {" + "}BCT {fmtAud(result.breakdown.baseCareTariff)}
                            {result.breakdown.supplements > 0 ? ` + suppl ${fmtAud(result.breakdown.supplements)}` : ""}
                            {" "}(NWAU {result.breakdown.classNwau})
                          </span>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default AnaccFundingTab;
