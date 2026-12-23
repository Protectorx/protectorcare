// @vitest-environment node
// R07: reading the NDIA public market data files. Every CSV here is SYNTHETIC (fixtures/ndia-synthetic.ts): made-up
// numbers in the exact shape of the NDIA's September 2026 files. No real NDIA data is used.
import { describe, expect, it } from "vitest";
import {
  ALL_CLASSES, below, canonicalClass, dateKey, detectKind, mapHeaders, matchingClasses, num, parseNdiaCsv, rate,
  summarise, supportClassOfItem, type ParsedDataset,
} from "@/lib/ndia-market";
import { CONCENTRATION, CONCENTRATION_PLAIN, PARTICIPANTS, PROVIDERS, UTILISATION } from "./fixtures/ndia-synthetic";

const ok = (text: string, name = "f.csv"): ParsedDataset => {
  const r = parseNdiaCsv(text, name);
  if (!("dataset" in r)) throw new Error(r.message);
  return r.dataset;
};

describe("columns", () => {
  it("are recognised in the NDIA files' own names (September 2026 files)", () => {
    expect(mapHeaders(["RprtDt", "StateCd", "SrvcDstrctNm", "DsbltyGrpNm", "AgeBnd", "SuppClass", "AvgAnlsdCmtdSuppBdgt", "ActvPrtcpnt"])).toEqual({
      reportDate: "RprtDt", state: "StateCd", district: "SrvcDstrctNm", disability: "DsbltyGrpNm", ageBand: "AgeBnd",
      supportClass: "SuppClass", avgBudget: "AvgAnlsdCmtdSuppBdgt", participants: "ActvPrtcpnt",
    });
    expect(mapHeaders(["RprtDt", "StateCd", "SrvcDstrctNm", "DsbltyGrpNm", "AgeBnd", "SuppClass", "PrvdrCnt"]).providers).toBe("PrvdrCnt");
    const util = mapHeaders(["RprtDt", "StateCd", "SrvcDstrctNm", "DsbltyGrpNm", "AgeBnd", "SILorSDA", "suppclass", "Utlstn"]);
    expect([util.utilisation, util.supportClass]).toEqual(["Utlstn", "suppclass"]);
    const conc = mapHeaders(["RprtDt", "StateCd", "SrvcDstrctNm", "SuppClass", "PymntShareOfTop10", "PymntBnd"]);
    expect(conc.top10Share).toBe("PymntShareOfTop10");
    expect(Object.values(conc)).not.toContain("PymntBnd");
  });

  it("and in plain words", () => {
    expect(mapHeaders(["Report date", "State", "Service district", "Disability group", "Age band", "Support class",
                       "Average annualised committed support budget", "Participant count"])).toEqual({
      reportDate: "Report date", state: "State", district: "Service district", disability: "Disability group",
      ageBand: "Age band", supportClass: "Support class", avgBudget: "Average annualised committed support budget",
      participants: "Participant count",
    });
    expect(mapHeaders(["Service district", "Active provider count"]).providers).toBe("Active provider count");
    expect(mapHeaders(["Service district", "Share of payments to top 10 providers"]).top10Share).toBe("Share of payments to top 10 providers");
  });

  it("say which file it is, from the measure it carries", () => {
    expect(detectKind(mapHeaders(["SrvcDstrctNm", "PrtcpntCnt"]))).toBe("participants");
    expect(detectKind(mapHeaders(["SrvcDstrctNm", "PrvdrCnt"]))).toBe("providers");
    expect(detectKind(mapHeaders(["SrvcDstrctNm", "Utlstn"]))).toBe("utilisation");
    expect(detectKind(mapHeaders(["SrvcDstrctNm", "Top10PrvdrShr"]))).toBe("concentration");
    expect(detectKind(mapHeaders(["StateCd", "PrtcpntCnt"]))).toBeNull(); // no district
  });

  it("refuse any other file, naming what they found", () => {
    const r = parseNdiaCsv("Invoice,Total\nINV-1,100\n", "invoices.csv");
    expect(r.ok).toBe(false);
    expect("message" in r && r.message).toMatch(/Columns found: Invoice, Total/);
  });
});

describe("values", () => {
  it("read suppressed and blank counts as unknown, never zero", () => {
    expect([num("<11"), num(""), num("n/a"), num("-"), num("1,234"), num("$52,000"), num("21,000.00"), num("0")]).toEqual([null, null, null, null, 1234, 52000, 21000, 0]);
  });
  it("keep the bound of a count written \"<N\"", () => {
    expect([below("<11"), below("<12729"), below("1200"), below("< 1m"), below("")]).toEqual([11, 12729, null, null, null]);
  });
  it("compare report dates as dates, not text", () => {
    expect(["31DEC2025", "30SEP2026", "30JUN2026"].map(dateKey).sort()).toEqual(["2025-12-31", "2026-06-30", "2026-09-30"]);
    expect([dateKey("30/09/2026"), dateKey("2026-09-30")]).toEqual(["2026-09-30", "2026-09-30"]);
  });
  it("spell each support class one way", () => {
    expect(["CapacityBuilding", "Capacity Building", "core", "Capital", "ALL"].map(canonicalClass))
      .toEqual(["Capacity Building", "Capacity Building", "Core", "Capital", ALL_CLASSES]);
  });
  it("read shares as fractions, however written", () => {
    expect([rate("45%"), rate("0.45"), rate("45"), rate("1.2"), rate("<11")]).toEqual([0.45, 0.45, 0.45, 1.2, null]);
  });
});

describe("summary by district and support class", () => {
  const all = summarise([ok(PARTICIPANTS, "p.csv"), ok(PROVIDERS, "v.csv"), ok(CONCENTRATION, "c.csv"), ok(UTILISATION, "u.csv")]);
  const row = (district: string, cls: string) => all.find((r) => r.district === district && r.supportClass === cls)!;

  it("takes a district's figures from the file's ALL rows when it has them", () => {
    const a = row("Alpha Valley", "Core");
    // 1200, not 2400: the copy under state "ALL" is skipped
    expect([a.participants, a.providers, a.avgBudget]).toEqual([
      { value: 1200, approximate: false }, { value: 300, approximate: false }, { value: 52000, approximate: false },
    ]);
    expect(a.participantsPerProvider).toEqual({ value: 4, approximate: false });
    // the latest quarter (30 Sep 2026: 45%, not June's 51%), and the SIL/SDA total row (74%, not the SIL-only 90%)
    expect(a.top10Share).toEqual({ value: 0.45, approximate: false });
    expect(a.utilisation).toEqual({ value: 0.74, approximate: false });
  });

  it("otherwise combines the breakdown, marked approximate: participants summed, providers the largest, rates averaged", () => {
    const b = row("Beta Plains", "Core");
    expect(b.participants).toEqual({ value: 150, approximate: true });
    expect(b.providers).toEqual({ value: 35, approximate: true });
    expect(b.utilisation.approximate).toBe(true);
    expect(b.utilisation.value).toBeCloseTo(0.7);
    expect(b.participantsPerProvider.approximate).toBe(true);
    expect(b.participantsPerProvider.value).toBeCloseTo(150 / 35);
    // "Beta-Plains~VIC" in the concentration file is Beta Plains; its 30 Sep 2026 figure, not the older December one
    expect(b.top10Share).toEqual({ value: 0.72, approximate: false });
  });

  it("merges a class spelt two ways, and keeps a count written as a bound", () => {
    const c = row("Alpha Valley", "Capacity Building");
    expect(c.participants.value).toBe(1500); // "CapacityBuilding" in the participants file
    expect(c.providers).toEqual({ value: null, approximate: false, below: 11 });
    const g = row("Gamma Territory", ALL_CLASSES);
    expect(g.participants).toEqual({ value: null, approximate: false, below: 4321 });
    expect(g.providers.value).toBe(120);
    expect(g.participantsPerProvider.value).toBeNull();
  });

  it("leaves out the state ALL copies, the national row and missing states", () => {
    expect([...new Set(all.map((r) => r.state))].sort()).toEqual(["ACT", "NSW", "VIC"]);
    expect(all.some((r) => /^(ALL|Other|Delta)$/.test(r.district))).toBe(false);
  });

  it("keeps the all-classes row apart", () => {
    expect(row("Alpha Valley", ALL_CLASSES).participants.value).toBe(1600);
    expect(row("Alpha Valley", ALL_CLASSES).providers.value).toBe(400);
  });

  it("uses the latest upload of each kind", () => {
    const newer = ok(PROVIDERS.replace("NSW,Alpha Valley,ALL,ALL,Core,300", "NSW,Alpha Valley,ALL,ALL,Core,600"), "v2.csv");
    const s = summarise([ok(PARTICIPANTS), ok(PROVIDERS), newer]);
    expect(s.find((r) => r.district === "Alpha Valley" && r.supportClass === "Core")!.providers.value).toBe(600);
  });

  it("records the file's latest report date and how many rows it read", () => {
    const p = ok(PARTICIPANTS);
    expect(p.reportDate).toBe("30SEP2026");
    expect(p.rows).toBe(9); // the state ALL copy and the missing-state row are not read
    const c = ok(CONCENTRATION);
    expect([c.reportDate, c.rows]).toEqual(["30SEP2026", 2]); // older quarters and the MIS row are not read
  });

  it("reads plain-word columns too", () => {
    const p = ok(CONCENTRATION_PLAIN);
    expect(p.kind).toBe("concentration");
    expect(p.reportDate).toBe("30/09/2026");
    expect(summarise([p]).map((r) => `${r.district}:${r.top10Share.value}`)).toEqual(["Alpha Valley:0.45"]);
  });
});

describe("the provider's own support classes", () => {
  it("follow the support item's registration group", () => {
    expect(["01_011_0107_1_1", "04_104_0125_6_1", "05_121", "07_002_0106_8_3", "15_056_0128_1_3", "16_x", null].map(supportClassOfItem))
      .toEqual(["Core", "Core", "Capital", "Capacity Building", "Capacity Building", null, null]);
  });
  it("match the file's class names loosely", () => {
    expect(matchingClasses(["Core Supports", "Capacity Building", "Capital", ALL_CLASSES], ["Core", "Capacity Building"]))
      .toEqual(["Core Supports", "Capacity Building"]);
  });
});
