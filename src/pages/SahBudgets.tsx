import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { validateRequired, hasErrors, reportFieldErrors, reportSaveError, reportSaveSuccess, fieldA11y, errorId, type FieldErrors } from "@/lib/form-feedback";
import { Loader2, Wallet } from "lucide-react";
import { ModuleHeader } from "@/components/ModuleHeader";
import { hcpError, orgQuarterStart } from "@/lib/sah-hcp";
import { getOrgTimeZone } from "@/lib/org-date";

// Support at Home budget console. The classification dollar amounts are national + indexed each July,
// so they are OPERATOR-LOADED here (never invented in code), fail-closed until loaded — load them from
// the Dept of Health "Support at Home classifications and budgets" publication (health.gov.au). Provisioning
// creates the quarter's funding buckets (service budget + the 10% care-management reserve); carryover moves
// unspent service funds to the next quarter capped at $1,000 or 10%.

// Untyped access — sah_* tables/RPCs post-date the generated Supabase types.
const sb = supabase as unknown as {
  from: (t: string) => any;
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
};

// Quarters are keyed on their first day, from the organisation's date (orgQuarterStart). This page used to send a UTC
// date, the day before the quarter in Australia; the server reads that as the quarter, and the S02 migration moved the
// buckets made with it to their quarter's own dates. addMonths works on the date's text, never through toISOString().
function currentQuarterStart(): string {
  return orgQuarterStart();
}
function addMonths(iso: string, n: number): string {
  const [y, m] = iso.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}-01`;
}
const money = (n: number | null | undefined) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n ?? 0));

export default function SahBudgets() {
  const { tenantId, roles } = useAuth();
  // Classification budgets are national reference data shared by every tenant: platform admins only.
  const isAdmin = roles.includes("platform_admin");
  const qc = useQueryClient();

  const { data: budgets = [], error: budgetsError } = useQuery({
    queryKey: ["sah_class_budgets"],
    queryFn: async () => {
      const { data, error } = await sb.from("sah_classification_budgets").select("*").order("classification");
      if (error) throw error;
      return (data ?? []) as { classification: number; effective_from: string; quarterly_budget: number; care_management_pct: number }[];
    },
  });

  const { data: clients = [] } = useQuery({
    queryKey: ["sah_agedcare_clients", tenantId],
    queryFn: async () => {
      const { data, error } = await sb.from("clients").select("id, name").eq("segment", "aged_care").order("name");
      if (error) throw error;
      return (data ?? []) as { id: string; name: string }[];
    },
    enabled: !!tenantId,
  });

  // ── Load a classification budget ──
  const [lf, setLf] = useState({ classification: "1", effective_from: "2026-07-01", quarterly_budget: "", care_mgmt_pct: "10" });
  const [lfErrors, setLfErrors] = useState<FieldErrors>({});
  const loadBudget = useMutation({
    mutationFn: async () => {
      const { error } = await sb.rpc("load_sah_classification_budget", {
        _classification: Number(lf.classification), _effective_from: lf.effective_from,
        _quarterly_budget: Number(lf.quarterly_budget), _care_management_pct: Number(lf.care_mgmt_pct),
      });
      if (error) throw error;
    },
    onSuccess: () => { reportSaveSuccess("Classification budget", "loaded"); qc.invalidateQueries({ queryKey: ["sah_class_budgets"] }); setLf((f) => ({ ...f, quarterly_budget: "" })); setLfErrors({}); },
    onError: (e) => {
      if (/authoris/i.test(String((e as { message?: unknown })?.message ?? ""))) toast.error("Platform admin only — these are national figures shared by all organisations.");
      else reportSaveError(e, { entity: "classification budget", verb: "load" });
    },
  });

  const submitLoadBudget = () => {
    const errs = validateRequired(lf, {
      effective_from: { required: true, kind: "date", label: "Effective from" },
      quarterly_budget: { required: true, kind: "number", min: 0.01, label: "Quarterly budget" },
      care_mgmt_pct: { required: true, kind: "number", max: 100, label: "Care management %" },
    });
    setLfErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    loadBudget.mutate();
  };

  // ── HCP level budgets (transitioned Home Care Package recipients: the annual package amount / 4) ──
  const { data: hcpBudgets = [], error: hcpBudgetsError, isSuccess: hcpBudgetsRead } = useQuery({
    queryKey: ["sah_hcp_level_budgets"],
    queryFn: async () => {
      const { data, error } = await sb.from("sah_hcp_level_budgets").select("*").order("hcp_level");
      if (error) throw error;
      return (data ?? []) as { hcp_level: number; effective_from: string; quarterly_budget: number; care_management_pct: number; source: string | null }[];
    },
  });
  const [hf, setHf] = useState({ hcp_level: "1", effective_from: "2026-07-01", quarterly_budget: "", care_mgmt_pct: "10" });
  const [hfErrors, setHfErrors] = useState<FieldErrors>({});
  const loadHcpBudget = useMutation({
    mutationFn: async () => {
      const { error } = await sb.rpc("load_sah_hcp_level_budget", {
        _hcp_level: Number(hf.hcp_level), _effective_from: hf.effective_from,
        _quarterly_budget: Number(hf.quarterly_budget), _care_management_pct: Number(hf.care_mgmt_pct), _source: null,
      });
      if (error) throw new Error(hcpError(error.message));
    },
    onSuccess: () => { reportSaveSuccess("HCP level budget", "loaded"); qc.invalidateQueries({ queryKey: ["sah_hcp_level_budgets"] }); setHf((f) => ({ ...f, quarterly_budget: "" })); setHfErrors({}); },
    onError: (e) => toast.error((e as Error).message),
  });
  const submitLoadHcpBudget = () => {
    const errs = validateRequired(hf, {
      effective_from: { required: true, kind: "date", label: "Effective from" },
      quarterly_budget: { required: true, kind: "number", min: 0.01, label: "Quarterly budget" },
      care_mgmt_pct: { required: true, kind: "number", max: 100, label: "Care management %" },
    });
    setHfErrors(errs);
    if (hasErrors(errs)) { reportFieldErrors(errs); return; }
    loadHcpBudget.mutate();
  };

  // ── Per-client provisioning / view / carryover ──
  const [clientId, setClientId] = useState("");
  const [classification, setClassification] = useState("1");
  // Worked out again once the organisation's time zone is known (it loads with the tenant).
  const orgTz = getOrgTimeZone();
  const qStart = useMemo(() => currentQuarterStart(), [orgTz]); // eslint-disable-line react-hooks/exhaustive-deps
  // Provisioning can be for a past quarter too (Support at Home began in the quarter from 1 Oct 2025): shifts billed
  // into a quarter with no budget are debited when it is provisioned.
  const quarterOptions = useMemo(() => {
    const out: string[] = [];
    for (let q = qStart; q >= "2025-10-01"; q = addMonths(q, -3)) out.push(q);
    return out;
  }, [qStart]);
  const [provQuarter, setProvQuarter] = useState(qStart);
  useEffect(() => setProvQuarter(qStart), [qStart]);

  const { data: buckets = [], refetch: refetchBuckets } = useQuery({
    queryKey: ["sah_buckets", clientId],
    queryFn: async () => {
      const { data, error } = await sb.from("funding_buckets").select("category_code, category_name, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active")
        .eq("client_id", clientId).in("category_code", ["sah_service", "sah_care_management"]).eq("is_active", true);
      if (error) throw error;
      return (data ?? []) as { category_code: string; category_name: string; allocated_amount: number; spent_amount: number; committed_amount: number; effective_from: string; effective_until: string }[];
    },
    enabled: !!clientId,
  });

  // Provisioning needs a national budget for the chosen classification that is in effect for the
  // quarter. Say exactly what is missing instead of letting the server refuse with a generic error.
  const loadedClasses = useMemo(() => new Set(budgets.filter((b) => b.effective_from <= provQuarter).map((b) => b.classification)), [budgets, provQuarter]);
  const missingClasses = [1, 2, 3, 4, 5, 6, 7, 8].filter((n) => !loadedClasses.has(n));
  const selectedMissing = !budgetsError && !loadedClasses.has(Number(classification));
  // The quarter key changed with the server's Support at Home update (S02): until the server is known to have it, this
  // page's quarter dates would make the old provisioning start a client's quarter again, so provisioning and carry-over
  // are off until the HCP level budgets (part of that update) have been read.
  const serverNotReady = hcpBudgetsRead
    ? null
    : hcpBudgetsError
      ? "Provisioning and carry-over are off: the server's Support at Home update could not be confirmed (HCP level budgets could not be read)."
      : "Checking the server's Support at Home update...";
  const provisionBlockedReason = serverNotReady ?? (budgetsError
    ? "Classification budgets could not be loaded, so provisioning cannot be checked."
    : selectedMissing
      ? `No Support at Home budget is loaded for classification ${classification} effective by ${provQuarter}. ${isAdmin ? "Load it above from the Department of Health \"Support at Home classifications and budgets\" publication." : "The platform administrator must load it (national figures from health.gov.au) — contact support."}`
      : null);

  // A participant who was on a Home Care Package is funded at their HCP level (until reassessed to a classification).
  const { data: transition = null, error: transitionError } = useQuery({
    queryKey: ["sah_hcp_transition", clientId],
    queryFn: async () => {
      const { data, error } = await sb.from("sah_hcp_transitions").select("hcp_level, transitioned_on").eq("client_id", clientId).maybeSingle();
      if (error) throw error;
      return (data ?? null) as { hcp_level: number; transitioned_on: string } | null;
    },
    enabled: !!clientId,
  });
  const hcpBudgetLoaded = !!transition && hcpBudgets.some((b) => b.hcp_level === transition.hcp_level && b.effective_from <= provQuarter);
  const provisionHcp = useMutation({
    mutationFn: async () => {
      const { data, error } = await sb.rpc("provision_sah_transitioned_quarter_budget", { _client_id: clientId, _quarter_start: provQuarter });
      if (error) throw new Error(hcpError(error.message));
      return data as { already_provisioned?: boolean; quarterly_budget?: number } | null;
    },
    onSuccess: (d) => {
      toast.success(d?.already_provisioned ? "This quarter is already provisioned" : `Quarter provisioned from the HCP level (${money(d?.quarterly_budget)})`);
      refetchBuckets();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const provision = useMutation({
    mutationFn: async () => {
      const { error } = await sb.rpc("provision_sah_quarter_budget", { _client_id: clientId, _classification: Number(classification), _quarter_start: provQuarter });
      if (error) throw error;
    },
    onSuccess: () => { toast.success(`Quarter provisioned (from ${provQuarter})`); refetchBuckets(); },
    onError: (e) => reportSaveError(e, { entity: "quarter budget", verb: "provision" }),
  });

  const carryover = useMutation({
    mutationFn: async () => {
      const from = addMonths(qStart, -3);
      const { data, error } = await sb.rpc("sah_carryover", { _client_id: clientId, _from_quarter_start: from, _to_quarter_start: qStart });
      if (error) throw error;
      return data as { carried_over: number; forfeited: number } | null;
    },
    onSuccess: (d) => { toast.success(`Carried over ${money(d?.carried_over)}${d?.forfeited ? ` (${money(d.forfeited)} forfeited over the cap)` : ""}`); refetchBuckets(); },
    onError: (e) => reportSaveError(e, { entity: "carryover", verb: "apply" }),
  });

  return (
    <div className="space-y-6 max-w-4xl">
      <ModuleHeader
        icon={Wallet}
        title="Support at Home budgets"
        description="Quarterly classification budgets, the 10% care-management reserve, and $1,000/10% carryover."
      />

      {budgetsError && (
        <div className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
          Couldn't load classification budgets: {(budgetsError as Error).message}
        </div>
      )}
      {!budgetsError && budgets.length === 0 && (
        <div className="rounded-md border border-warning/15 bg-warning/15 p-3 text-sm text-warning-emphasis">
          No classification budgets loaded — provisioning is blocked until they are loaded. {isAdmin ? <>Enter the current amounts from the Dept of Health "Support at Home classifications and budgets" publication (health.gov.au).</> : <>They are national figures loaded by the platform administrator — contact support.</>}
        </div>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Classification budgets ({budgets.length}/8 loaded)</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-muted-foreground"><tr className="text-left"><th className="py-1">Class</th><th>Effective</th><th className="text-right">Quarterly budget</th><th className="text-right">Care mgmt %</th></tr></thead>
              <tbody>
                {budgets.map((b) => (
                  <tr key={`${b.classification}-${b.effective_from}`} className="border-t border-border/50">
                    <td className="py-1">{b.classification}</td><td>{b.effective_from}</td>
                    <td className="text-right tabular-nums">{money(b.quarterly_budget)}</td>
                    <td className="text-right tabular-nums">{Number(b.care_management_pct)}%</td>
                  </tr>
                ))}
                {budgets.length === 0 && <tr><td colSpan={4} className="py-2 text-center text-muted-foreground">None loaded yet.</td></tr>}
              </tbody>
            </table>
          </div>
          {isAdmin && (
            <div className="grid gap-2 sm:grid-cols-5 items-end border-t border-border pt-3">
              <div className="space-y-1"><Label className="text-xs">Class (1-8)</Label>
                <Select value={lf.classification} onValueChange={(v) => setLf((f) => ({ ...f, classification: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1"><Label htmlFor="sah-effective" className="text-xs">Effective from</Label><Input type="date" value={lf.effective_from} onChange={(e) => setLf((f) => ({ ...f, effective_from: e.target.value }))} {...fieldA11y(lfErrors, "effective_from", "sah-effective")} />{lfErrors.effective_from && <p id={errorId("sah-effective")} className="text-xs text-destructive">{lfErrors.effective_from}</p>}</div>
              <div className="space-y-1"><Label htmlFor="sah-budget" className="text-xs">Quarterly budget ($)</Label><Input type="number" min="0" step="0.01" value={lf.quarterly_budget} onChange={(e) => setLf((f) => ({ ...f, quarterly_budget: e.target.value }))} {...fieldA11y(lfErrors, "quarterly_budget", "sah-budget")} />{lfErrors.quarterly_budget && <p id={errorId("sah-budget")} className="text-xs text-destructive">{lfErrors.quarterly_budget}</p>}</div>
              <div className="space-y-1"><Label htmlFor="sah-pct" className="text-xs">Care mgmt %</Label><Input type="number" min="0" max="100" step="0.1" value={lf.care_mgmt_pct} onChange={(e) => setLf((f) => ({ ...f, care_mgmt_pct: e.target.value }))} {...fieldA11y(lfErrors, "care_mgmt_pct", "sah-pct")} />{lfErrors.care_mgmt_pct && <p id={errorId("sah-pct")} className="text-xs text-destructive">{lfErrors.care_mgmt_pct}</p>}</div>
              <Button onClick={submitLoadBudget} disabled={loadBudget.isPending}>{loadBudget.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Load</Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">HCP level budgets ({new Set(hcpBudgets.map((b) => b.hcp_level)).size}/4 levels loaded)</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <p className="text-xs text-muted-foreground">
            For participants who were on a Home Care Package: their previous annual package amount divided by four, including care
            management, from the Schedule of Subsidies and Supplements for Support at Home.
          </p>
          {hcpBudgetsError && <p className="text-sm text-destructive">Couldn't load HCP level budgets: {(hcpBudgetsError as Error).message}</p>}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-muted-foreground"><tr className="text-left"><th className="py-1">HCP level</th><th>Effective</th><th className="text-right">Quarterly budget</th><th className="text-right">Care mgmt %</th></tr></thead>
              <tbody>
                {hcpBudgets.map((b) => (
                  <tr key={`${b.hcp_level}-${b.effective_from}`} className="border-t border-border/50">
                    <td className="py-1">Level {b.hcp_level}</td><td>{b.effective_from}</td>
                    <td className="text-right tabular-nums">{money(b.quarterly_budget)}</td>
                    <td className="text-right tabular-nums">{Number(b.care_management_pct)}%</td>
                  </tr>
                ))}
                {hcpBudgets.length === 0 && <tr><td colSpan={4} className="py-2 text-center text-muted-foreground">None loaded yet.</td></tr>}
              </tbody>
            </table>
          </div>
          {isAdmin && (
            <div className="grid gap-2 sm:grid-cols-5 items-end border-t border-border pt-3">
              <div className="space-y-1"><Label className="text-xs">HCP level</Label>
                <Select value={hf.hcp_level} onValueChange={(v) => setHf((f) => ({ ...f, hcp_level: v }))}>
                  <SelectTrigger aria-label="HCP level"><SelectValue /></SelectTrigger>
                  <SelectContent>{[1, 2, 3, 4].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-1"><Label htmlFor="hcp-effective" className="text-xs">Effective from</Label><Input type="date" value={hf.effective_from} onChange={(e) => setHf((f) => ({ ...f, effective_from: e.target.value }))} {...fieldA11y(hfErrors, "effective_from", "hcp-effective")} />{hfErrors.effective_from && <p id={errorId("hcp-effective")} className="text-xs text-destructive">{hfErrors.effective_from}</p>}</div>
              <div className="space-y-1"><Label htmlFor="hcp-budget" className="text-xs">Quarterly budget ($)</Label><Input type="number" min="0" step="0.01" value={hf.quarterly_budget} onChange={(e) => setHf((f) => ({ ...f, quarterly_budget: e.target.value }))} {...fieldA11y(hfErrors, "quarterly_budget", "hcp-budget")} />{hfErrors.quarterly_budget && <p id={errorId("hcp-budget")} className="text-xs text-destructive">{hfErrors.quarterly_budget}</p>}</div>
              <div className="space-y-1"><Label htmlFor="hcp-pct" className="text-xs">Care mgmt %</Label><Input type="number" min="0" max="100" step="0.1" value={hf.care_mgmt_pct} onChange={(e) => setHf((f) => ({ ...f, care_mgmt_pct: e.target.value }))} {...fieldA11y(hfErrors, "care_mgmt_pct", "hcp-pct")} />{hfErrors.care_mgmt_pct && <p id={errorId("hcp-pct")} className="text-xs text-destructive">{hfErrors.care_mgmt_pct}</p>}</div>
              <Button onClick={submitLoadHcpBudget} disabled={loadHcpBudget.isPending}>{loadHcpBudget.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Load</Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Participant quarter budget</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-4 items-end">
            <div className="space-y-1"><Label className="text-xs">Aged-care participant</Label>
              <Select value={clientId} onValueChange={setClientId}>
                <SelectTrigger><SelectValue placeholder="Select participant" /></SelectTrigger>
                <SelectContent emptyText="No aged-care participants yet — add a client with the aged-care segment first">{clients.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label className="text-xs">Quarter</Label>
              <Select value={provQuarter} onValueChange={setProvQuarter}>
                <SelectTrigger aria-label="Quarter"><SelectValue /></SelectTrigger>
                <SelectContent>{quarterOptions.map((q) => <SelectItem key={q} value={q}>{q === qStart ? `${q} (this quarter)` : q}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1"><Label className="text-xs">Classification</Label>
              <Select value={classification} onValueChange={setClassification}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button onClick={() => provision.mutate()} disabled={!clientId || provision.isPending || !!provisionBlockedReason} title={provisionBlockedReason ?? undefined}>{provision.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Provision quarter from {provQuarter}</Button>
          </div>

          {clientId && transitionError && (
            <p className="text-sm text-destructive">Couldn't check for a Home Care Package transition: {(transitionError as Error).message}</p>
          )}
          {clientId && transition && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border border-border p-2 text-sm">
              <span>Was on a Home Care Package: Level {transition.hcp_level}, transitioned {transition.transitioned_on}.</span>
              <Button size="sm" onClick={() => provisionHcp.mutate()} disabled={provisionHcp.isPending || !hcpBudgetLoaded || !!serverNotReady}
                title={serverNotReady ?? (hcpBudgetLoaded ? undefined : `No budget is loaded for HCP level ${transition.hcp_level} effective by ${provQuarter}`)}>
                {provisionHcp.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Provision quarter from {provQuarter} at HCP level {transition.hcp_level}
              </Button>
              {!hcpBudgetLoaded && <span className="text-xs text-warning-emphasis">No budget is loaded for HCP level {transition.hcp_level} effective by {provQuarter}.</span>}
            </div>
          )}

          {provisionBlockedReason && (
            <p className="rounded-md border border-warning/30 bg-warning/10 p-2 text-xs text-warning-emphasis">
              {provisionBlockedReason}
              {!budgetsError && missingClasses.length > 0 && missingClasses.length < 8 && <> Classifications without a budget: {missingClasses.join(", ")}.</>}
            </p>
          )}
          {clientId && buckets.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-muted-foreground"><tr className="text-left"><th className="py-1">Bucket</th><th className="text-right">Allocated</th><th className="text-right">Spent</th><th className="text-right">Committed</th><th className="text-right">Available</th><th>Quarter</th></tr></thead>
                <tbody>
                  {buckets.map((b) => (
                    <tr key={b.category_code} className="border-t border-border/50">
                      <td className="py-1">{b.category_name}</td>
                      <td className="text-right tabular-nums">{money(b.allocated_amount)}</td>
                      <td className="text-right tabular-nums">{money(b.spent_amount)}</td>
                      <td className="text-right tabular-nums">{money(b.committed_amount)}</td>
                      <td className="text-right tabular-nums font-medium">{money(Number(b.allocated_amount) - Number(b.spent_amount) - Number(b.committed_amount))}</td>
                      <td className="text-xs text-muted-foreground">{b.effective_from} → {b.effective_until}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {clientId && (
            <Button variant="outline" size="sm" onClick={() => carryover.mutate()} disabled={carryover.isPending || !!serverNotReady} title={serverNotReady ?? undefined}>
              {carryover.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}Carry over last quarter's unspent into this one
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
