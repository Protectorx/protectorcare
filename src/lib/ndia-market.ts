// NDIA public market data (dataresearch.ndis.gov.au, "Datasets"; read 2026-12-23): the quarterly CSVs a provider
// downloads and uploads to the Market data panel. Four files carry what the panel shows, by service district and
// support class:
//   - Participant numbers and plan budgets   -> participants, average annualised committed budget
//   - Active providers                       -> active providers
//   - Market Concentration                   -> share of payments to the top 10 providers
//   - Utilisation of plan budgets            -> utilisation
// Each is broken down further (disability group, age band) and may carry "ALL" rows that total a breakdown. Counts
// of participants and providers are NOT additive across those breakdowns or across support classes (a provider
// serving two age bands, a participant with two support classes, is counted in each), so a district's figure comes
// from the file's own ALL row when there is one; otherwise it is marked approximate (participants summed, providers
// the largest single breakdown, rates averaged).
//
// Column names are matched by pattern, not exact text: the files use compact names (e.g. "SrvcDstrctNm",
// "PrtcpntCnt") and the Explore Data tool plain ones ("Service district", "Participant count"). Small counts the
// NDIA suppresses ("<11", "<5") and blanks are read as unknown, never as zero.
//
// Nothing here downloads anything: the panel reads files the user chooses.
import Papa from "papaparse";

export type DatasetKind = "participants" | "providers" | "concentration" | "utilisation";
export type Field = "reportDate" | "state" | "district" | "disability" | "ageBand" | "supportClass"
  | "participants" | "avgBudget" | "providers" | "top10Share" | "utilisation";

const key = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Patterns over the squashed header (lower case, letters and digits only); the first field that matches wins. */
const FIELD_PATTERNS: [Field, RegExp][] = [
  ["reportDate", /^(rprtdt|reportdate|reportingdate|date|quarter|reportperiod)$/],
  ["state", /^(statecd|state|statenm|stateterritory|statecode|jurisdiction)$/],
  ["district", /(srvcdstrct|servicedistrict|dstrctnm|^district)/],
  ["disability", /(dsblty|disability)/],
  ["ageBand", /(agebnd|ageband|^age)/],
  ["supportClass", /(suppclass|supportclass|supptclass|supportcategory)/],
  ["top10Share", /(top10|toptenprov|top10prvdr)/],
  ["avgBudget", /((avg|average).*(bdgt|budget)|(bdgt|budget).*(avg|average))/],
  ["utilisation", /(utlstn|utilisation|utilization)/],
  ["participants", /(prtcpnt|participant).*(cnt|count|number|num)?$/],
  ["providers", /(prvdr|provider).*(cnt|count|number|num)?$/],
];

export function mapHeaders(headers: string[]): Partial<Record<Field, string>> {
  const out: Partial<Record<Field, string>> = {};
  for (const h of headers) {
    const k = key(h);
    if (!k) continue;
    for (const [field, re] of FIELD_PATTERNS) {
      if (re.test(k)) { if (!out[field]) out[field] = h; break; }
    }
  }
  return out;
}

/** Which of the four files this is, from the measure it carries; null when it is none of them. */
export function detectKind(map: Partial<Record<Field, string>>): DatasetKind | null {
  if (!map.district) return null;
  if (map.top10Share) return "concentration";
  if (map.utilisation) return "utilisation";
  if (map.providers) return "providers";
  if (map.participants || map.avgBudget) return "participants";
  return null;
}

export const DATASET_LABEL: Record<DatasetKind, string> = {
  participants: "Participant numbers and plan budgets",
  providers: "Active providers",
  concentration: "Market concentration (top 10 share)",
  utilisation: "Utilisation of plan budgets",
};

/** A count or amount; null for suppressed ("<11"), blank or not a number. */
export function num(v: unknown): number | null {
  const s = String(v ?? "").trim().replace(/[$,\s]/g, "");
  if (!s || s.startsWith("<") || s.startsWith(">") || /^(n\/?a|-|\*|null)$/i.test(s)) return null;
  const n = Number(s.replace(/%$/, ""));
  return Number.isFinite(n) ? n : null;
}

/** A share or rate as a fraction (0.42), whether written 0.42, 42 or 42%. */
export function rate(v: unknown): number | null {
  const s = String(v ?? "").trim();
  const n = num(s);
  if (n == null) return null;
  return s.endsWith("%") || n > 1.5 ? n / 100 : n;
}

const isAll = (v: unknown) => /^(all|total|all\s+\w+|)$/i.test(String(v ?? "").trim());

export const ALL_CLASSES = "All support classes";

/** One measure of one district and class: the file's own ALL row, and running figures of the breakdown rows. */
export interface Acc {
  total?: number | null;
  sum: number;
  max: number | null;
  n: number;
}
const acc = (): Acc => ({ sum: 0, max: null, n: 0 });

export interface ParsedDataset {
  kind: DatasetKind;
  fileName: string;
  reportDate: string | null;
  rows: number;
  /** "state|district|class" -> measure -> accumulator */
  cells: Record<string, Partial<Record<"participants" | "avgBudget" | "providers" | "top10Share" | "utilisation", Acc>>>;
}

export type ParseResult = { ok: true; dataset: ParsedDataset } | { ok: false; fileName: string; message: string };

const MEASURES: Record<DatasetKind, ("participants" | "avgBudget" | "providers" | "top10Share" | "utilisation")[]> = {
  participants: ["participants", "avgBudget"],
  providers: ["providers"],
  concentration: ["top10Share"],
  utilisation: ["utilisation"],
};

export function parseNdiaCsv(text: string, fileName: string): ParseResult {
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: "greedy" });
  const headers = parsed.meta.fields ?? [];
  const map = mapHeaders(headers);
  const kind = detectKind(map);
  if (!kind) {
    return { ok: false, fileName, message: `Not one of the NDIA market data files this panel reads. Columns found: ${headers.join(", ") || "none"}. Expected a service district column and one of: participant count, active provider count, top 10 provider share, utilisation.` };
  }
  const ds: ParsedDataset = { kind, fileName, reportDate: null, rows: 0, cells: {} };
  const dates = new Set<string>();
  for (const r of parsed.data) {
    const district = String(r[map.district!] ?? "").trim();
    if (!district) continue;
    const state = map.state ? String(r[map.state] ?? "").trim() : "";
    const cls = map.supportClass ? String(r[map.supportClass] ?? "").trim() : "";
    const breakdownAll = (!map.disability || isAll(r[map.disability])) && (!map.ageBand || isAll(r[map.ageBand]));
    const cellKey = `${state}|${district}|${isAll(cls) ? ALL_CLASSES : cls}`;
    const cell = (ds.cells[cellKey] ??= {});
    for (const m of MEASURES[kind]) {
      const col = map[m];
      if (!col) continue;
      const v = m === "top10Share" || m === "utilisation" ? rate(r[col]) : num(r[col]);
      const a = (cell[m] ??= acc());
      if (breakdownAll) a.total = v;
      else if (v != null) { a.sum += v; a.max = a.max == null ? v : Math.max(a.max, v); a.n++; }
    }
    if (map.reportDate && r[map.reportDate]) dates.add(String(r[map.reportDate]).trim());
    ds.rows++;
  }
  if (ds.rows === 0) return { ok: false, fileName, message: "The file has the right columns but no rows with a service district." };
  ds.reportDate = [...dates].sort().pop() ?? null;
  return { ok: true, dataset: ds };
}

export interface Figure { value: number | null; approximate: boolean }
export interface DistrictSummary {
  state: string;
  district: string;
  supportClass: string;
  participants: Figure;
  providers: Figure;
  participantsPerProvider: Figure;
  top10Share: Figure;
  utilisation: Figure;
  avgBudget: Figure;
}

/** One measure of a cell: the ALL row when the file has one, else combined from the breakdown, marked approximate. */
function figure(a: Acc | undefined, combine: "sum" | "max" | "mean"): Figure {
  if (!a) return { value: null, approximate: false };
  if (a.total !== undefined) return { value: a.total ?? null, approximate: false };
  if (!a.n) return { value: null, approximate: false };
  const v = combine === "sum" ? a.sum : combine === "max" ? a.max : a.sum / a.n;
  return { value: v, approximate: true };
}

const COMBINE = { participants: "sum", providers: "max", top10Share: "mean", utilisation: "mean", avgBudget: "mean" } as const;

/** Every district and support class the uploaded files cover, with each measure from whichever file carries it. */
export function summarise(datasets: ParsedDataset[]): DistrictSummary[] {
  const byKind = new Map<DatasetKind, ParsedDataset>();
  for (const d of datasets) byKind.set(d.kind, d); // the last upload of a kind wins
  const keys = new Set<string>();
  for (const d of byKind.values()) for (const k of Object.keys(d.cells)) keys.add(k);
  const pick = (m: keyof typeof COMBINE, k: string): Figure => {
    for (const d of byKind.values()) {
      const a = d.cells[k]?.[m];
      if (a) return figure(a, COMBINE[m]);
    }
    return { value: null, approximate: false };
  };
  const out: DistrictSummary[] = [];
  for (const k of keys) {
    const [state, district, supportClass] = k.split("|");
    if (isAll(district) || /^(all|national|australia)$/i.test(district)) continue;
    const participants = pick("participants", k);
    const providers = pick("providers", k);
    const ratio: Figure = participants.value != null && providers.value
      ? { value: participants.value / providers.value, approximate: participants.approximate || providers.approximate }
      : { value: null, approximate: false };
    out.push({ state, district, supportClass, participants, providers, participantsPerProvider: ratio,
               top10Share: pick("top10Share", k), utilisation: pick("utilisation", k), avgBudget: pick("avgBudget", k) });
  }
  return out.sort((a, b) => a.state.localeCompare(b.state) || a.district.localeCompare(b.district) || a.supportClass.localeCompare(b.supportClass));
}

/** NDIS support item number -> support class, as the item's registration group sets it (01-04 Core, 05-06 Capital,
 *  07-15 Capacity Building; the same split as _shift_funding_tag). */
export function supportClassOfItem(item: string | null | undefined): string | null {
  const m = /^(\d{2})_/.exec(String(item ?? ""));
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= 4 ? "Core" : n <= 6 ? "Capital" : n <= 15 ? "Capacity Building" : null;
}

/** The support class names a file uses that match one of ours ("Core" also matches "Core Supports"). */
export function matchingClasses(available: string[], ours: string[]): string[] {
  const k = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "").replace(/supports?$/, "");
  return available.filter((a) => ours.some((o) => k(a) === k(o)));
}
