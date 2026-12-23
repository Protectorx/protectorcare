// @vitest-environment node
// R07: reading the NDIA public market data files. Every CSV below is SYNTHETIC: made-up districts' numbers in the
// shape of the NDIA quarterly files (column names in the files' compact style, and in plain words as the Explore Data
// tool writes them). No real NDIA data is used here.
import { describe, expect, it } from "vitest";
import {
  ALL_CLASSES, detectKind, mapHeaders, matchingClasses, num, parseNdiaCsv, rate, summarise, supportClassOfItem,
  type ParsedDataset,
} from "@/lib/ndia-market";
import { CONCENTRATION, PARTICIPANTS, PROVIDERS, UTILISATION } from "./fixtures/ndia-synthetic";

const ok = (text: string, name = "f.csv"): ParsedDataset => {
  const r = parseNdiaCsv(text, name);
  if (!("dataset" in r)) throw new Error(r.message);
  return r.dataset;
};

describe("columns", () => {
  it("are recognised in the files' compact names", () => {
    expect(mapHeaders(["RprtDt", "StateCd", "SrvcDstrctNm", "DsbltyGrpNm", "AgeBnd", "SuppClass", "AvgAnlsdCmtdSupptBdgt", "PrtcpntCnt"])).toEqual({
      reportDate: "RprtDt", state: "StateCd", district: "SrvcDstrctNm", disability: "DsbltyGrpNm", ageBand: "AgeBnd",
      supportClass: "SuppClass", avgBudget: "AvgAnlsdCmtdSupptBdgt", participants: "PrtcpntCnt",
    });
    expect(mapHeaders(["SrvcDstrctNm", "PrvdrCnt"]).providers).toBe("PrvdrCnt");
    expect(mapHeaders(["SrvcDstrctNm", "Utlstn"]).utilisation).toBe("Utlstn");
    expect(mapHeaders(["SrvcDstrctNm", "Top10PrvdrShr"]).top10Share).toBe("Top10PrvdrShr");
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
    expect([num("<11"), num(""), num("n/a"), num("-"), num("1,234"), num("$52,000"), num("0")]).toEqual([null, null, null, null, 1234, 52000, 0]);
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
    expect([a.participants, a.providers, a.avgBudget]).toEqual([
      { value: 1200, approximate: false }, { value: 300, approximate: false }, { value: 52000, approximate: false },
    ]);
    expect(a.participantsPerProvider).toEqual({ value: 4, approximate: false });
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
    expect(b.top10Share).toEqual({ value: 0.72, approximate: false });
  });

  it("keeps the all-classes row apart, and leaves the national row out", () => {
    expect(row("Alpha Valley", ALL_CLASSES).participants.value).toBe(1600);
    expect(row("Alpha Valley", ALL_CLASSES).providers.value).toBe(400);
    expect(all.some((r) => r.district === "ALL")).toBe(false);
  });

  it("shows a suppressed count as unknown, with no ratio", () => {
    const c = row("Alpha Valley", "Capacity Building");
    expect(c.providers).toEqual({ value: null, approximate: false });
    expect(c.participantsPerProvider.value).toBeNull();
    expect(c.participants.value).toBe(1500);
  });

  it("uses the latest upload of each kind", () => {
    const newer = ok(PROVIDERS.replace("NSW,Alpha Valley,ALL,ALL,Core,300", "NSW,Alpha Valley,ALL,ALL,Core,600"), "v2.csv");
    const s = summarise([ok(PARTICIPANTS), ok(PROVIDERS), newer]);
    expect(s.find((r) => r.district === "Alpha Valley" && r.supportClass === "Core")!.providers.value).toBe(600);
  });

  it("records the file's latest report date and how many rows it read", () => {
    const p = ok(PARTICIPANTS);
    expect(p.reportDate).toBe("30SEP2026");
    expect(p.rows).toBe(8);
    expect(ok(CONCENTRATION).reportDate).toBe("30/06/2026");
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
