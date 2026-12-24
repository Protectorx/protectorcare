// Market data from the NDIA's public quarterly files: by service district, how many participants there are against
// active providers, how concentrated payments are (top 10 share) and how much of plans is used. The provider
// downloads the files from dataresearch.ndis.gov.au and chooses them here; they are read in the browser and the
// summary is kept in this browser for the organisation. Nothing is sent to the server.
import { orgDateOf } from "@/lib/org-date";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, FileUp, Trash2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { dbUntyped } from "@/integrations/supabase/db";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  ALL_CLASSES, DATASET_LABEL, matchingClasses, parseNdiaCsv, summarise, supportClassOfItem,
  type DistrictSummary, type Figure, type ParsedDataset,
} from "@/lib/ndia-market";

// 2: datasets carry district names, keyed by their letters (v1 summaries are dropped)
const STORE_VERSION = 2;
export const storeKey = (tenantId: string) => `ndia-market:v${STORE_VERSION}:${tenantId}`;

function load(tenantId: string | undefined): ParsedDataset[] {
  if (!tenantId) return [];
  try {
    const raw = localStorage.getItem(storeKey(tenantId));
    const v = raw ? JSON.parse(raw) : null;
    return Array.isArray(v?.datasets) ? (v.datasets as ParsedDataset[]) : [];
  } catch {
    return [];
  }
}
function save(tenantId: string | undefined, datasets: ParsedDataset[]) {
  if (!tenantId) return;
  try {
    if (datasets.length) localStorage.setItem(storeKey(tenantId), JSON.stringify({ datasets }));
    else localStorage.removeItem(storeKey(tenantId));
  } catch {
    /* storage full or blocked: the panel still works for this visit */
  }
}

const readText = (f: File): Promise<string> =>
  typeof f.text === "function"
    ? f.text()
    : new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result ?? "")); r.onerror = () => rej(r.error); r.readAsText(f); });

type SortKey = "district" | "participants" | "providers" | "participantsPerProvider" | "top10Share" | "utilisation" | "avgBudget";
const COLUMNS: { key: SortKey; label: string; hint?: string }[] = [
  { key: "district", label: "Service district" },
  { key: "participants", label: "Participants" },
  { key: "providers", label: "Active providers" },
  { key: "participantsPerProvider", label: "Participants per provider", hint: "Higher means fewer providers for each participant." },
  { key: "top10Share", label: "Top 10 share", hint: "Share of payments that went to the 10 largest providers. Lower means a less concentrated market." },
  { key: "utilisation", label: "Plan use", hint: "How much of participants' plan budgets was used." },
  { key: "avgBudget", label: "Average budget", hint: "Average annualised committed support budget." },
];

const whole = new Intl.NumberFormat("en-AU", { maximumFractionDigits: 0 });
const oneDp = new Intl.NumberFormat("en-AU", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
function show(key: SortKey, f: Figure): string {
  if (f.value == null) return f.below != null ? `<${key === "avgBudget" ? money.format(f.below) : whole.format(f.below)}` : "—";
  const s = key === "participantsPerProvider" ? oneDp.format(f.value)
    : key === "top10Share" || key === "utilisation" ? `${Math.round(f.value * 100)}%`
    : key === "avgBudget" ? money.format(f.value)
    : whole.format(f.value);
  return f.approximate ? `~${s}` : s;
}

export function NdiaMarketPanel() {
  const { tenant } = useAuth();
  const tenantId = tenant?.id;
  const [datasets, setDatasets] = useState<ParsedDataset[]>(() => load(tenantId));
  const [errors, setErrors] = useState<{ fileName: string; message: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<string | null>(null);
  const [cls, setCls] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "participantsPerProvider", desc: true });
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setDatasets(load(tenantId)); }, [tenantId]);

  // Defaults from the provider's own work: the states its clients live in, the support classes of its shifts.
  const { data: ours } = useQuery({
    queryKey: ["ndia-market-defaults", tenantId],
    enabled: !!tenantId,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const since = orgDateOf(Date.now() - 180 * 86_400_000);
      const [c, s] = await Promise.all([
        dbUntyped.from("clients").select("state").eq("tenant_id", tenantId).is("deleted_at", null).limit(2000),
        dbUntyped.from("client_shifts").select("ndis_support_item_number").eq("tenant_id", tenantId).gte("shift_date", since).limit(2000),
      ]);
      const count = new Map<string, number>();
      for (const r of (c.data ?? []) as { state: string | null }[]) {
        const st = (r.state ?? "").trim().toUpperCase();
        if (st) count.set(st, (count.get(st) ?? 0) + 1);
      }
      const classes = new Set<string>();
      for (const r of (s.data ?? []) as { ndis_support_item_number: string | null }[]) {
        const k = supportClassOfItem(r.ndis_support_item_number);
        if (k) classes.add(k);
      }
      return { states: [...count.entries()].sort((a, b) => b[1] - a[1]).map(([st]) => st), classes: [...classes] };
    },
  });

  const summary = useMemo(() => summarise(datasets), [datasets]);
  const states = useMemo(() => [...new Set(summary.map((r) => r.state).filter(Boolean))].sort(), [summary]);
  const classes = useMemo(() => {
    const all = [...new Set(summary.map((r) => r.supportClass))];
    return all.sort((a, b) => (a === ALL_CLASSES ? -1 : b === ALL_CLASSES ? 1 : a.localeCompare(b)));
  }, [summary]);
  const ourClasses = useMemo(() => matchingClasses(classes, ours?.classes ?? []), [classes, ours]);

  const shownState = state ?? (ours?.states.find((s) => states.includes(s)) ?? "");
  const shownClass = cls ?? (ourClasses[0] ?? (classes.includes(ALL_CLASSES) ? ALL_CLASSES : classes[0] ?? ""));

  const rows = useMemo(() => {
    const r = summary.filter((x) => (!shownState || x.state === shownState) && x.supportClass === shownClass);
    const dir = sort.desc ? -1 : 1;
    return r.sort((a, b) => {
      if (sort.key === "district") return dir * a.district.localeCompare(b.district);
      const av = (a[sort.key] as Figure).value, bv = (b[sort.key] as Figure).value;
      if (av == null && bv == null) return a.district.localeCompare(b.district);
      if (av == null) return 1;
      if (bv == null) return -1;
      return dir * (av - bv) || a.district.localeCompare(b.district);
    });
  }, [summary, shownState, shownClass, sort]);

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    const next = [...datasets];
    const errs: { fileName: string; message: string }[] = [];
    for (const f of Array.from(files)) {
      try {
        const r = parseNdiaCsv(await readText(f), f.name);
        if ("dataset" in r) {
          const i = next.findIndex((d) => d.kind === r.dataset.kind);
          if (i >= 0) next[i] = r.dataset; else next.push(r.dataset);
        } else errs.push({ fileName: r.fileName, message: r.message });
      } catch (e) {
        errs.push({ fileName: f.name, message: e instanceof Error ? e.message : "The file could not be read." });
      }
    }
    setDatasets(next);
    save(tenantId, next);
    setErrors(errs);
    setBusy(false);
    if (inputRef.current) inputRef.current.value = "";
  };

  const clear = () => { setDatasets([]); save(tenantId, []); setErrors([]); setState(null); setCls(null); };
  const toggleSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "district" }));
  const anyApprox = rows.some((r) => [r.participants, r.providers, r.participantsPerProvider, r.top10Share, r.utilisation, r.avgBudget].some((f) => f.approximate));

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Market data (NDIA)</CardTitle>
        <p className="text-sm text-muted-foreground">
          Participants against active providers, top 10 share and plan use by service district, from the NDIA's public
          quarterly data. Download the files from dataresearch.ndis.gov.au (Datasets): Participant numbers and plan
          budgets, Active providers, Market Concentration and Utilisation of plan budgets. Then choose them here. They
          are read in this browser and kept here for your organisation; nothing is sent to ProtectorCare.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <input ref={inputRef} id="ndia-files" type="file" accept=".csv,text/csv" multiple className="sr-only"
            aria-label="Choose NDIA data files" onChange={(e) => void onFiles(e.target.files)} />
          <Button size="sm" onClick={() => inputRef.current?.click()} disabled={busy}>
            <FileUp className="h-4 w-4 mr-1.5" /> {busy ? "Reading…" : "Choose NDIA files"}
          </Button>
          {datasets.length > 0 && (
            <Button size="sm" variant="ghost" onClick={clear}><Trash2 className="h-4 w-4 mr-1.5" /> Clear</Button>
          )}
        </div>

        {datasets.length > 0 && (
          <ul className="flex flex-wrap gap-2 text-xs" data-testid="ndia-files">
            {datasets.map((d) => (
              <li key={d.kind}>
                <Badge variant="secondary" title={`${d.fileName}: ${d.rows} rows`}>
                  {DATASET_LABEL[d.kind]}{d.reportDate ? ` · ${d.reportDate}` : ""}
                </Badge>
              </li>
            ))}
          </ul>
        )}
        {errors.map((e) => (
          <p key={e.fileName} role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs">
            <b>{e.fileName}</b>: {e.message}
          </p>
        ))}

        {summary.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No NDIA data loaded yet.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs">
                <span className="mb-1 block text-muted-foreground">State</span>
                <select className="h-9 rounded-md border bg-background px-2 text-sm" value={shownState} onChange={(e) => setState(e.target.value)}>
                  <option value="">All states</option>
                  {states.map((s) => <option key={s} value={s}>{s}{ours?.states.includes(s) ? " (your clients)" : ""}</option>)}
                </select>
              </label>
              <label className="text-xs">
                <span className="mb-1 block text-muted-foreground">Support class</span>
                <select className="h-9 rounded-md border bg-background px-2 text-sm" value={shownClass} onChange={(e) => setCls(e.target.value)}>
                  {classes.map((c) => <option key={c} value={c}>{c}{ourClasses.includes(c) ? " (you deliver)" : ""}</option>)}
                </select>
              </label>
            </div>

            <Table data-testid="ndia-market-table">
              <TableHeader>
                <TableRow>
                  {COLUMNS.map((c) => (
                    <TableHead key={c.key} title={c.hint} aria-sort={sort.key === c.key ? (sort.desc ? "descending" : "ascending") : "none"}>
                      <button type="button" className="inline-flex items-center gap-1" onClick={() => toggleSort(c.key)}>
                        {c.label}
                        {sort.key === c.key && (sort.desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
                      </button>
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r: DistrictSummary) => (
                  <TableRow key={`${r.state}|${r.district}`}>
                    <TableCell className="font-medium">{r.district}{!shownState && r.state ? <span className="text-muted-foreground"> · {r.state}</span> : null}</TableCell>
                    {COLUMNS.slice(1).map((c) => (
                      <TableCell key={c.key} className="tabular-nums">{show(c.key, r[c.key] as Figure)}</TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {rows.length === 0 && <p className="text-sm text-muted-foreground">No districts for this state and support class.</p>}
            <p className="text-xs text-muted-foreground">
              Source: NDIA public data. "&lt;11" (and other "&lt;" figures) is a count the NDIA gives only as an upper bound,
              to protect participants' privacy. "—" is a figure that is blank or from a file you have not loaded.
              {anyApprox && " \"~\" is combined from the file's breakdown because it has no total row for that district: participants added up, providers the largest group, rates averaged."}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
