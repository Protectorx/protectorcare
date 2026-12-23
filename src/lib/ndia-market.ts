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
// Column names are matched by pattern, not exact text: the files use compact names and the Explore Data tool plain
// ones ("Service district", "Participant count"). Checked on 2026-12-23 against the September 2026 files and their
// data rules (owner-approved download; nothing from them is committed):
//   Participant numbers and plan budgets: RprtDt, StateCd, SrvcDstrctNm, DsbltyGrpNm, AgeBnd, SuppClass,
//     AvgAnlsdCmtdSuppBdgt, ActvPrtcpnt
//   Active providers: RprtDt, StateCd, SrvcDstrctNm, DsbltyGrpNm, AgeBnd, SuppClass, PrvdrCnt
//   Market Concentration: RprtDt, StateCd, SrvcDstrctNm, SuppClass, PymntShareOfTop10, PymntBnd
//   Utilisation of plan budgets: RprtDt, StateCd, SrvcDstrctNm, DsbltyGrpNm, AgeBnd, SILorSDA, suppclass, Utlstn
// What the files do that matters here:
//   - each named district appears twice, under its state and again under StateCd "ALL": the "ALL" copy is skipped;
//   - "ALL" marks a total in every breakdown column (SILorSDA too); low counts in a breakdown are altered or shown
//     as "<11", "<21" and so on, while totals are not (the data rules), so a total row is used where there is one;
//   - Market Concentration holds every quarter since 2019 and names districts "District~STATE": only its latest
//     quarter is read, and the suffix is dropped;
//   - support classes are spelt "CapacityBuilding" in one file and "Capacity Building" in others;
//   - "Missing", "MIS", "State_Missing", "SuppClass_Missing" rows are left out.
// Suppressed counts and blanks are read as unknown, never as zero.
//
// Nothing here downloads anything: the panel reads files the user chooses.
import Papa from "papaparse";

export type DatasetKind = "participants" | "providers" | "concentration" | "utilisation";
export const ALL_CLASSES = "All support classes";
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

/** The bound in a value written "<N" (a suppressed or privacy-modified count: "<11", or "<12729" for a total), or null. */
export function below(v: unknown): number | null {
  const m = /^<\s*([\d,.]+)$/.exec(String(v ?? "").trim());
  return m ? num(m[1]) : null;
}

/** A share or rate as a fraction (0.42), whether written 0.42, 42 or 42%. */
export function rate(v: unknown): number | null {
  const s = String(v ?? "").trim();
  const n = num(s);
  if (n == null) return null;
  return s.endsWith("%") || n > 1.5 ? n / 100 : n;
}

const isAll = (v: unknown) => /^(all|total|all\s+\w+|)$/i.test(String(v ?? "").trim());
const isMissing = (v: unknown) => /(^|_)(missing|mis)$/i.test(String(v ?? "").trim());

const MONTHS: Record<string, string> = { JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06", JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12" };
/** A report date as YYYY-MM-DD for comparing ("30SEP2026", "30/09/2026", "2026-09-30"); the text itself otherwise. */
export function dateKey(v: string): string {
  const s = v.trim().toUpperCase();
  let m = /^(\d{1,2})([A-Z]{3})(\d{4})$/.exec(s);
  if (m && MONTHS[m[2]]) return `${m[3]}-${MONTHS[m[2]]}-${m[1].padStart(2, "0")}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return s;
}

/** One spelling per support class ("CapacityBuilding" and "Capacity Building" are the same class). */
export function canonicalClass(v: string): string {
  const k = v.toLowerCase().replace(/[^a-z]/g, "");
  if (isAll(v)) return ALL_CLASSES;
  if (k === "core" || k === "coresupports") return "Core";
  if (k === "capital" || k === "capitalsupports") return "Capital";
  if (k === "capacitybuilding" || k === "capacitybuildingsupports") return "Capacity Building";
  return v.trim();
}

/** "Central Coast~NSW" -> "Central Coast". */
const districtName = (v: string) => v.split("~")[0].trim();
export const districtKey = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");


/** One measure of one district and class: the file's own ALL row, and running figures of the breakdown rows. */
export interface Acc {
  total?: number | null;
  /** the total row read "<N": fewer than N */
  totalBelow?: number;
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
  /** district key (letters and digits) -> the name as this file writes it */
  names: Record<string, string>;
  /** "state|district key|class" -> measure -> accumulator */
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
  const ds: ParsedDataset = { kind, fileName, reportDate: null, rows: 0, names: {}, cells: {} };
  // only the latest quarter in the file (Market Concentration carries every quarter since 2019)
  let latest: string | null = null;
  if (map.reportDate) {
    for (const r of parsed.data) {
      const d = String(r[map.reportDate] ?? "").trim();
      if (d && (latest == null || dateKey(d) > dateKey(latest))) latest = d;
    }
  }
  // breakdown columns: disability and age, and any other column with "ALL" totals (SILorSDA); not an attribute
  // such as PymntBnd, which has no "ALL"
  const known = new Set(Object.values(map));
  const breakdowns = [map.disability, map.ageBand, ...headers.filter((h) => !known.has(h) && parsed.data.some((r) => isAll(r[h]) && String(r[h] ?? "").trim() !== ""))]
    .filter((h): h is string => !!h);
  for (const r of parsed.data) {
    if (latest && map.reportDate && String(r[map.reportDate] ?? "").trim() !== latest) continue;
    const district = districtName(String(r[map.district!] ?? ""));
    if (!district || isMissing(district)) continue;
    const state = map.state ? String(r[map.state] ?? "").trim() : "";
    // a named district repeated under state "ALL" is a copy of its own state's row
    if (map.state && (isMissing(state) || (/^all$/i.test(state) && !isAll(district)))) continue;
    const rawCls = map.supportClass ? String(r[map.supportClass] ?? "").trim() : "";
    if (isMissing(rawCls)) continue;
    const breakdownAll = breakdowns.every((h) => isAll(r[h]));
    // the files spell some districts differently ("Caboolture/Strathpine", "Caboolture-Strathpine"): match on letters
    const dKey = districtKey(district);
    ds.names[dKey] ??= district;
    const cellKey = `${state}|${dKey}|${canonicalClass(rawCls)}`;
    const cell = (ds.cells[cellKey] ??= {});
    for (const m of MEASURES[kind]) {
      const col = map[m];
      if (!col) continue;
      const v = m === "top10Share" || m === "utilisation" ? rate(r[col]) : num(r[col]);
      const a = (cell[m] ??= acc());
      if (breakdownAll) {
        a.total = v;
        const b = v == null ? below(r[col]) : null;
        if (b != null) a.totalBelow = b; else delete a.totalBelow;
      }
      else if (v != null) { a.sum += v; a.max = a.max == null ? v : Math.max(a.max, v); a.n++; }
    }
    ds.rows++;
  }
  if (ds.rows === 0) return { ok: false, fileName, message: "The file has the right columns but no rows with a service district." };
  ds.reportDate = latest;
  return { ok: true, dataset: ds };
}

/** A figure; when the NDIA wrote it as "<N", value is null and below is N. */
export interface Figure { value: number | null; approximate: boolean; below?: number }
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
  if (a.total !== undefined) {
    return a.total == null && a.totalBelow != null
      ? { value: null, approximate: false, below: a.totalBelow }
      : { value: a.total ?? null, approximate: false };
  }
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
  // a district's name as the participants file writes it, else the providers file, and so on
  const ORDER: DatasetKind[] = ["participants", "providers", "utilisation", "concentration"];
  const nameOf = (dk: string) => {
    for (const kind of ORDER) { const n = byKind.get(kind)?.names?.[dk]; if (n) return n; }
    return dk;
  };
  const out: DistrictSummary[] = [];
  for (const k of keys) {
    const [state, dk, supportClass] = k.split("|");
    const district = nameOf(dk);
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
  return available.filter((a) => a !== ALL_CLASSES && ours.some((o) => canonicalClass(a) === canonicalClass(o)));
}
