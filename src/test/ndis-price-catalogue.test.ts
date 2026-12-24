import { describe, expect, it, vi } from "vitest";
import {
  buildFamilies,
  fetchPriceCatalogue,
  isHourly,
  parseCatalogue,
  priceFor,
  priceListOf,
  QUICK_CATEGORIES,
  searchCatalogue,
  splitVariant,
  stem,
  unitLabel,
  type PriceCatalogue,
} from "@/lib/ndis-price-catalogue";
import { COLUMNS, DOC, ROWS } from "./ndis-price-catalogue.fixture";

const catalogue: PriceCatalogue = parseCatalogue(DOC);
const item = (n: string) => catalogue.items.find((i) => i.itemNumber === n)!;
const numbers = (xs: { itemNumber: string }[]) => xs.map((x) => x.itemNumber);

describe("parseCatalogue", () => {
  it("reads rows by the document's column names", () => {
    expect(catalogue.asOf).toBe("2026-12-20");
    expect(catalogue.items).toHaveLength(ROWS.length);
    expect(item("01_011_0107_1_1")).toEqual({
      itemNumber: "01_011_0107_1_1",
      itemName: "Assistance With Self-Care Activities - Standard - Weekday Daytime",
      registrationGroup: "0107",
      category: "1",
      unit: "H",
      quotable: false,
      national: 73.58,
      remote: 103.01,
      veryRemote: 110.37,
      effectiveFrom: "2026-07-01",
      version: "2026-27",
    });
    expect(item("01_003_0107_1_1")).toMatchObject({ quotable: true, national: null, remote: null, veryRemote: null });
    expect(priceListOf(catalogue, item("01_011_0107_1_1"))).toEqual({
      version: "2026-27", source: "NDIS support catalogue 2026-27 (media/8038)", effectiveFrom: "2026-07-01", items: ROWS.length,
    });
  });

  it("follows the columns wherever they are", () => {
    const reordered = [...COLUMNS].reverse();
    const doc = { ...DOC, columns: reordered, items: ROWS.map((r) => [...r].reverse()) };
    expect(parseCatalogue(doc).items).toEqual(catalogue.items);
  });

  it("refuses a document missing a column rather than misreading it", () => {
    expect(() => parseCatalogue({ ...DOC, columns: COLUMNS.filter((c) => c !== "very_remote") })).toThrow(/very_remote/);
    expect(() => parseCatalogue(null)).toThrow();
  });

  it("skips rows with no item number and treats odd values as missing", () => {
    const doc = { ...DOC, items: [[null, "x"], "junk", ["A_1", 7, null, null, null, "yes", "73.58", Infinity, null, null, null]] };
    expect(parseCatalogue(doc).items).toEqual([
      { itemNumber: "A_1", itemName: "A_1", registrationGroup: null, category: null, unit: null, quotable: false, national: null, remote: null, veryRemote: null, effectiveFrom: "", version: "" },
    ]);
  });
});

describe("fetchPriceCatalogue", () => {
  it("asks the public endpoint, with no credentials", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(DOC), { status: 200 }));
    const got = await fetchPriceCatalogue("https://example.test/", fetchImpl as unknown as typeof fetch);
    expect(fetchImpl).toHaveBeenCalledWith("https://example.test/functions/v1/ndis-price-catalogue", { credentials: "omit" });
    expect(got.items).toHaveLength(ROWS.length);
  });

  it("fails clearly when the price list is unavailable", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 503 }));
    await expect(fetchPriceCatalogue("", fetchImpl as unknown as typeof fetch)).rejects.toThrow(/not available.*503/);
  });
});

describe("prices by region", () => {
  it("gives the national, remote and very remote limits", () => {
    const i = item("01_011_0107_1_1");
    expect(priceFor(i, "national")).toBe(73.58);
    expect(priceFor(i, "remote")).toBe(103.01);
    expect(priceFor(i, "very_remote")).toBe(110.37);
  });
  it("gives none for quotable items or items with no limit", () => {
    expect(priceFor(item("01_003_0107_1_1"), "national")).toBeNull();
    expect(priceFor(item("01_821_0115_1_1"), "remote")).toBeNull();
  });
});

describe("units", () => {
  it("names the catalogue's unit codes and the seeded guide's words", () => {
    expect(unitLabel("H")).toBe("hour");
    expect(unitLabel("H", true)).toBe("hours");
    expect(unitLabel("E")).toBe("item");
    expect(unitLabel("Each")).toBe("item");
    expect(unitLabel("WK")).toBe("week");
    expect(unitLabel("MON")).toBe("month");
    expect(unitLabel("YR", true)).toBe("years");
    expect(unitLabel("D")).toBe("day");
    expect(unitLabel(null)).toBe("unit");
    expect(isHourly("H")).toBe(true);
    expect(isHourly("Hour")).toBe(true);
    expect(isHourly("E")).toBe(false);
  });
});

describe("day types and delivery options", () => {
  it("splits the band off an item's name", () => {
    expect(splitVariant("Assistance With Self-Care Activities - Standard - Saturday")).toEqual({
      base: "Assistance With Self-Care Activities - Standard", variant: "Saturday", kind: "day",
    });
    expect(splitVariant("Therapy - Occupational Therapist - Telehealth")).toEqual({
      base: "Therapy - Occupational Therapist", variant: "Telehealth", kind: "delivery",
    });
    expect(splitVariant("Assistance in Supported Independent Living - Weekly")).toEqual({
      base: "Assistance in Supported Independent Living - Weekly", variant: null, kind: null,
    });
    expect(splitVariant("House Cleaning And Other Household Activities").kind).toBeNull();
  });

  it("groups the bands of one support, in weekday-to-holiday order", () => {
    const families = buildFamilies(catalogue.items);
    expect(numbers(families.variantsOf(item("01_013_0107_1_1")))).toEqual([
      "01_011_0107_1_1", "01_015_0107_1_1", "01_002_0107_1_1", "01_013_0107_1_1", "01_014_0107_1_1", "01_012_0107_1_1",
    ]);
    expect(numbers(families.variantsOf(item("15_617_0128_1_3_TH")))).toEqual(["15_617_0128_1_3", "15_617_0128_1_3_TH", "15_617_0128_1_3_PT"]);
  });

  it("keeps supports of different registration groups or levels apart", () => {
    const families = buildFamilies(catalogue.items);
    expect(numbers(families.variantsOf(item("01_450_0107_1_1")))).toEqual(["01_450_0107_1_1", "01_451_0107_1_1"]);
    expect(numbers(families.variantsOf(item("01_450_0115_1_1")))).toEqual(["01_450_0115_1_1"]);
    // high intensity is not a band of the standard support
    expect(numbers(families.variantsOf(item("01_400_0104_1_1")))).toEqual(["01_400_0104_1_1"]);
    // a support with one band, and an item with none, stand alone
    expect(numbers(families.variantsOf(item("15_622_0128_1_3")))).toEqual(["15_622_0128_1_3"]);
    expect(numbers(families.variantsOf(item("01_020_0120_1_1")))).toEqual(["01_020_0120_1_1"]);
  });
});

describe("searchCatalogue", () => {
  it("finds an item by its number, exact match first", () => {
    expect(numbers(searchCatalogue(catalogue, "01_011_0107_1_1"))[0]).toBe("01_011_0107_1_1");
    expect(numbers(searchCatalogue(catalogue, "15_617"))).toEqual(["15_617_0128_1_3", "15_617_0128_1_3_PT", "15_617_0128_1_3_TH"]);
  });

  it("finds items by words in any order, case aside", () => {
    expect(numbers(searchCatalogue(catalogue, "saturday self-care"))).toEqual(["01_013_0107_1_1"]);
    expect(numbers(searchCatalogue(catalogue, "OCCUPATIONAL telehealth"))).toEqual(["15_617_0128_1_3_TH"]);
    expect(numbers(searchCatalogue(catalogue, "house cleaning"))).toEqual(["01_020_0120_1_1"]);
  });

  it("finds items by the word people use, not only the catalogue's form of it", () => {
    expect(numbers(searchCatalogue(catalogue, "occupational therapy"))).toEqual(["15_617_0128_1_3", "15_617_0128_1_3_PT", "15_617_0128_1_3_TH"]);
    expect(numbers(searchCatalogue(catalogue, "nursing"))).toEqual(["01_606_0114_1_1"]);
    expect(numbers(searchCatalogue(catalogue, "cleaning"))).toEqual(["01_020_0120_1_1"]);
    expect(numbers(searchCatalogue(catalogue, "speech pathology"))).toEqual(["15_622_0128_1_3"]);
    expect(stem("physiotherapy")).toBe("physiotherap");
    expect(stem("psychologists")).toBe("psycholog");
    expect(stem("care")).toBe("care");
    expect(stem("01_011")).toBe("01_011");
  });

  it("finds items by category name and registration group", () => {
    expect(numbers(searchCatalogue(catalogue, "life choices"))).toEqual(["14_034_0127_8_3"]);
    expect(numbers(searchCatalogue(catalogue, "0114"))).toEqual(["01_606_0114_1_1"]);
  });

  it("ranks names that start with the query ahead of other matches", () => {
    const got = numbers(searchCatalogue(catalogue, "short term"));
    expect(got).toEqual(["01_200_0115_1_1"]);
    const therapy = numbers(searchCatalogue(catalogue, "therapy"));
    expect(therapy.slice(0, 4)).toEqual(["15_617_0128_1_3", "15_617_0128_1_3_PT", "15_617_0128_1_3_TH", "15_622_0128_1_3"]);
  });

  it("finds nothing for words no item has, and everything for an empty query", () => {
    expect(searchCatalogue(catalogue, "zzz")).toEqual([]);
    expect(searchCatalogue(catalogue, "  ")).toHaveLength(ROWS.length);
  });

  it("narrows to a quick category", () => {
    const quick = (q: Parameters<typeof searchCatalogue>[2], query = "") => numbers(searchCatalogue(catalogue, query, q));
    expect(quick("support_workers")).toEqual([
      "01_002_0107_1_1", "01_004_0107_1_1", "01_011_0107_1_1", "01_012_0107_1_1", "01_013_0107_1_1", "01_014_0107_1_1", "01_015_0107_1_1",
    ]);
    expect(quick("therapy")).toEqual([
      "01_450_0107_1_1", "01_450_0115_1_1", "01_451_0107_1_1", "15_617_0128_1_3", "15_617_0128_1_3_PT", "15_617_0128_1_3_TH", "15_622_0128_1_3",
    ]);
    // not the shower commode for "high intensity need"
    expect(quick("high_intensity")).toEqual(["01_400_0104_1_1"]);
    expect(quick("sta")).toEqual(["01_200_0115_1_1"]);
    expect(quick("sil")).toEqual(["01_801_0115_1_1", "01_821_0115_1_1"]);
    expect(quick("nursing")).toEqual(["01_606_0114_1_1"]);
    expect(quick("cleaning")).toEqual(["01_004_0107_1_1", "01_020_0120_1_1"]);
    expect(quick("support_workers", "sunday")).toEqual(["01_014_0107_1_1"]);
  });

  it("has the seven quick categories the page offers", () => {
    expect(QUICK_CATEGORIES.map((q) => q.value)).toEqual(["support_workers", "therapy", "high_intensity", "sta", "sil", "nursing", "cleaning"]);
  });
});
