// The NDIS Support Catalogue's price limits for the public price search and plan budget calculator.
//
// Read from the API's public endpoint `GET /functions/v1/ndis-price-catalogue`, which serves the national
// catalogue (`ndis.papl_catalogue`) only: no organisation's data. Everything here is pure except
// `fetchPriceCatalogue`.

import { capForRegion, type NdisRegion } from "./ndis-bulk-claim";

export type { NdisRegion };

export const REGIONS: { value: NdisRegion; label: string }[] = [
  { value: "national", label: "National" },
  { value: "remote", label: "Remote" },
  { value: "very_remote", label: "Very remote" },
];

export function regionLabel(region: NdisRegion): string {
  return REGIONS.find((r) => r.value === region)?.label ?? "National";
}

export interface CatalogueItem {
  itemNumber: string;
  itemName: string;
  registrationGroup: string | null;
  category: string | null;
  unit: string | null;
  quotable: boolean;
  national: number | null;
  remote: number | null;
  veryRemote: number | null;
  effectiveFrom: string; // YYYY-MM-DD
  version: string;
}

export interface PriceList {
  version: string;
  source: string;
  effectiveFrom: string;
  items: number;
}

export interface PriceCatalogue {
  asOf: string;
  priceLists: PriceList[];
  categories: Record<string, string>;
  items: CatalogueItem[];
}

const COLUMN_NAMES = [
  "item_number", "item_name", "registration_group", "category", "unit", "quotable",
  "national", "remote", "very_remote", "effective_from", "version",
] as const;

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Read the endpoint's document. Rows are lists in the order its `columns` gives; a document missing a column
 *  this page needs is refused rather than read wrongly. */
export function parseCatalogue(raw: unknown): PriceCatalogue {
  const doc = (raw ?? {}) as Record<string, unknown>;
  const columns = Array.isArray(doc.columns) ? doc.columns : [];
  const at: Record<string, number> = {};
  for (const name of COLUMN_NAMES) {
    const i = columns.indexOf(name);
    if (i < 0) throw new Error(`The price list is missing its ${name} column`);
    at[name] = i;
  }
  const items: CatalogueItem[] = [];
  for (const row of Array.isArray(doc.items) ? doc.items : []) {
    if (!Array.isArray(row)) continue;
    const itemNumber = str(row[at.item_number]);
    if (!itemNumber) continue;
    items.push({
      itemNumber,
      itemName: str(row[at.item_name]) ?? itemNumber,
      registrationGroup: str(row[at.registration_group]),
      category: str(row[at.category]),
      unit: str(row[at.unit]),
      quotable: row[at.quotable] === true,
      national: num(row[at.national]),
      remote: num(row[at.remote]),
      veryRemote: num(row[at.very_remote]),
      effectiveFrom: str(row[at.effective_from]) ?? "",
      version: str(row[at.version]) ?? "",
    });
  }
  const priceLists: PriceList[] = (Array.isArray(doc.price_lists) ? doc.price_lists : []).map((l: Record<string, unknown>) => ({
    version: str(l?.version) ?? "",
    source: str(l?.source) ?? "",
    effectiveFrom: str(l?.effective_from) ?? "",
    items: num(l?.items) ?? 0,
  }));
  const categories: Record<string, string> = {};
  if (doc.categories && typeof doc.categories === "object") {
    for (const [k, v] of Object.entries(doc.categories as Record<string, unknown>)) {
      if (typeof v === "string") categories[k] = v;
    }
  }
  return { asOf: str(doc.as_of) ?? "", priceLists, categories, items };
}

export const PRICE_CATALOGUE_PATH = "/functions/v1/ndis-price-catalogue";

/** The current price list. No sign-in and no credentials: a plain GET the browser and the API may both cache. */
export async function fetchPriceCatalogue(
  base: string = import.meta.env.VITE_SUPABASE_URL ?? "",
  fetchImpl: typeof fetch = fetch,
): Promise<PriceCatalogue> {
  const res = await fetchImpl(`${base.replace(/\/$/, "")}${PRICE_CATALOGUE_PATH}`, { credentials: "omit" });
  if (!res.ok) throw new Error(`The price list is not available right now (${res.status})`);
  return parseCatalogue(await res.json());
}

/** The price list an item comes from. */
export function priceListOf(catalogue: PriceCatalogue, item: Pick<CatalogueItem, "version">): PriceList | undefined {
  return catalogue.priceLists.find((l) => l.version === item.version);
}

// ── Units ────────────────────────────────────────────────────────────────────────────────────────────────────────

const UNITS: Record<string, { one: string; many: string }> = {
  h: { one: "hour", many: "hours" },
  hour: { one: "hour", many: "hours" },
  e: { one: "item", many: "items" },
  each: { one: "item", many: "items" },
  d: { one: "day", many: "days" },
  day: { one: "day", many: "days" },
  wk: { one: "week", many: "weeks" },
  week: { one: "week", many: "weeks" },
  mon: { one: "month", many: "months" },
  month: { one: "month", many: "months" },
  yr: { one: "year", many: "years" },
  year: { one: "year", many: "years" },
};

/** "hour", "item", "day", "week", "month" or "year" for the catalogue's unit codes (H, E, D, WK, MON, YR) and the
 *  seeded guide's words (Hour, Each, Day). */
export function unitLabel(unit: string | null | undefined, plural = false): string {
  const u = UNITS[(unit ?? "").trim().toLowerCase()];
  if (!u) return plural ? "units" : "unit";
  return plural ? u.many : u.one;
}

export function isHourly(unit: string | null | undefined): boolean {
  return unitLabel(unit) === "hour";
}

// ── Prices ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The item's price limit in a region, or null where the catalogue sets none (quotable items, and items with no
 *  limit). The same rule as claim validation (`capForRegion`). */
export function priceFor(item: Pick<CatalogueItem, "national" | "remote" | "veryRemote" | "unit">, region: NdisRegion): number | null {
  if (item.national == null) return null;
  return capForRegion(
    { priceNational: item.national, priceRemote: item.remote, priceVeryRemote: item.veryRemote, unit: item.unit ?? "" },
    region,
  );
}

// ── Day types and delivery options ───────────────────────────────────────────────────────────────────────────────
// The catalogue lists each time band (and each way a therapy is delivered) as an item of its own, named
// "<support> - <band>". Items that share the support's name, registration group and category are one support with
// a choice of band.

export const DAY_TYPES = ["Weekday Daytime", "Weekday Evening", "Weekday Night", "Saturday", "Sunday", "Public Holiday"] as const;
export const DELIVERY_OPTIONS = [
  "Direct Service", "Telehealth", "Non-Face-to-Face", "Provider Travel", "NDIA Requested Reports", "Cancellation",
] as const;

export type VariantKind = "day" | "delivery";

export interface ItemVariant {
  base: string;
  variant: string | null;
  kind: VariantKind | null;
}

export function splitVariant(itemName: string): ItemVariant {
  const at = itemName.lastIndexOf(" - ");
  if (at > 0) {
    const tail = itemName.slice(at + 3).trim();
    const day = DAY_TYPES.find((d) => d.toLowerCase() === tail.toLowerCase());
    if (day) return { base: itemName.slice(0, at).trim(), variant: day, kind: "day" };
    const delivery = DELIVERY_OPTIONS.find((d) => d.toLowerCase() === tail.toLowerCase());
    if (delivery) return { base: itemName.slice(0, at).trim(), variant: delivery, kind: "delivery" };
  }
  return { base: itemName, variant: null, kind: null };
}

const familyKey = (item: CatalogueItem, v: ItemVariant) =>
  `${v.kind}|${v.base.toLowerCase()}|${item.registrationGroup ?? ""}|${item.category ?? ""}`;

const variantOrder = (v: ItemVariant) =>
  v.kind === "day"
    ? DAY_TYPES.indexOf(v.variant as (typeof DAY_TYPES)[number])
    : DELIVERY_OPTIONS.indexOf(v.variant as (typeof DELIVERY_OPTIONS)[number]);

export interface ItemFamilies {
  /** The items an item can be swapped for by choosing another band (itself included), in band order; a lone
   *  item (no band, or the only one of its family) gets just itself. */
  variantsOf(item: CatalogueItem): CatalogueItem[];
}

export function buildFamilies(items: CatalogueItem[]): ItemFamilies {
  const families = new Map<string, CatalogueItem[]>();
  for (const item of items) {
    const v = splitVariant(item.itemName);
    if (!v.kind) continue;
    const key = familyKey(item, v);
    const list = families.get(key);
    if (list) list.push(item);
    else families.set(key, [item]);
  }
  for (const list of families.values()) {
    list.sort((a, b) => variantOrder(splitVariant(a.itemName)) - variantOrder(splitVariant(b.itemName)) || a.itemNumber.localeCompare(b.itemNumber));
  }
  return {
    variantsOf(item) {
      const v = splitVariant(item.itemName);
      if (!v.kind) return [item];
      const list = families.get(familyKey(item, v));
      return list && list.length > 1 ? list : [item];
    },
  };
}

// ── Search ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type QuickCategory = "support_workers" | "therapy" | "high_intensity" | "sta" | "sil" | "nursing" | "cleaning";

export const QUICK_CATEGORIES: { value: QuickCategory; label: string; test: (item: CatalogueItem) => boolean }[] = [
  {
    value: "support_workers",
    label: "Support workers",
    test: (i) =>
      /Self-Care Activities|Community Social|Personal Domestic|Group Activities|Daily Life Tasks/i.test(i.itemName) &&
      !/High Intensity|Sleepover|Residential Aged Care/i.test(i.itemName),
  },
  {
    value: "therapy",
    label: "Therapy",
    test: (i) => /^(Therapy\b|Therapy Assistant|ECI Professional|Employment Therapy)|Behaviour Support|Behaviour Management|Behavioural Intervention/i.test(i.itemName),
  },
  { value: "high_intensity", label: "High intensity", test: (i) => /- High Intensity( -|$)/i.test(i.itemName) },
  { value: "sta", label: "Short term accommodation", test: (i) => /Short[- ]Term Accommodation/i.test(i.itemName) },
  { value: "sil", label: "Supported independent living", test: (i) => /Supported Independent Living/i.test(i.itemName) },
  { value: "nursing", label: "Nursing", test: (i) => /\bNurs(e|ing)\b/i.test(i.itemName) },
  { value: "cleaning", label: "Cleaning and household", test: (i) => /House Cleaning|House or Yard|Personal Domestic/i.test(i.itemName) },
];

const normalise = (s: string) => s.toLowerCase().replace(/[^a-z0-9_]+/g, " ").trim();

/** A search word without a common ending, so "physiotherapy" finds "Physiotherapist", "nursing" finds "Nurse" and
 *  "psychology" finds "Psychologist"; never cut below four letters, and item numbers and short words are left as
 *  they are. */
export function stem(word: string): string {
  if (word.length < 5 || /[0-9_]/.test(word)) return word;
  const cut = word.replace(/(ists|ist|ies|ing|y|s|e)$/, "");
  return cut.length >= 4 ? cut : word;
}

/** Items matching `query` (an item number or part of one, or words from the name, category or registration group,
 *  in any order) and, if given, a quick category. Best matches first: the exact item number, item numbers that
 *  start with the query, names that start with it, then the rest; ties in item-number order. */
export function searchCatalogue(
  catalogue: Pick<PriceCatalogue, "items" | "categories">,
  query: string,
  quick: QuickCategory | null = null,
): CatalogueItem[] {
  const test = quick ? QUICK_CATEGORIES.find((q) => q.value === quick)?.test : undefined;
  const pool = test ? catalogue.items.filter(test) : catalogue.items;
  const q = query.trim().toLowerCase();
  if (!q) return [...pool].sort((a, b) => a.itemNumber.localeCompare(b.itemNumber));
  const words = normalise(q).split(" ").filter(Boolean).map(stem);
  const scored: { item: CatalogueItem; rank: number }[] = [];
  for (const item of pool) {
    const number = item.itemNumber.toLowerCase();
    const name = item.itemName.toLowerCase();
    let rank: number;
    if (number === q) rank = 0;
    else if (number.startsWith(q)) rank = 1;
    else if (name.startsWith(q)) rank = 2;
    else {
      const haystack = normalise(
        `${item.itemNumber} ${item.itemName} ${item.registrationGroup ?? ""} ${catalogue.categories[item.category ?? ""] ?? ""}`,
      );
      if (!words.length || !words.every((w) => haystack.includes(w))) continue;
      rank = number.includes(q) ? 3 : 4;
    }
    scored.push({ item, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || a.item.itemNumber.localeCompare(b.item.itemNumber));
  return scored.map((s) => s.item);
}

// ── Dates ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** "2026-07-01" as "1 July 2026" (read as a calendar date, so no time zone can move it a day). */
export function formatCalendarDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** Where the NDIA publishes the Pricing Arrangements and the Support Catalogue. */
export const NDIA_PRICING_URL = "https://www.ndis.gov.au/providers/pricing-arrangements";
