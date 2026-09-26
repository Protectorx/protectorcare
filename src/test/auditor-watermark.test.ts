import { describe, it, expect } from "vitest";
import {
  watermarkLines, watermarkTag, watermarkedCsv, watermarkedText, watermarkedFilename, formatStampTime, shortHash, seatsLabel,
  classifyDownload, downloadRowCount, watermarkDownloadText,
  type ExportStamp,
} from "@/lib/auditor-watermark";

const stamp: ExportStamp = {
  exportRef: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
  auditorName: "Jane Auditor",
  auditorEmail: "jane@auditfirm.example",
  tenantName: "Harbour Care",
  exportedAt: "2026-09-26T01:30:00.000Z",
};

describe("auditor export watermark", () => {
  it("names the auditor, the tenant, the timestamp and the reference", () => {
    const text = watermarkLines(stamp).join("\n");
    expect(text).toContain("Jane Auditor <jane@auditfirm.example>");
    expect(text).toContain("Harbour Care");
    expect(text).toContain("2026-09-26T01:30:00.000Z");
    expect(text).toContain(stamp.exportRef);
    expect(text).toContain("TIER 1 AUDITOR EXPORT");
  });

  it("omits the email bracket when the server has none", () => {
    expect(watermarkLines({ ...stamp, auditorEmail: null })[1]).toBe("Exported by: Jane Auditor");
  });

  it("stamps every CSV row and wraps the file top and bottom", () => {
    const csv = watermarkedCsv(stamp, ["Date", "Client"], [["2026-09-01", "Sarah"], ["2026-09-02", "=HYPERLINK(1)"]]);
    const lines = csv.split("\r\n");
    expect(lines[0]).toContain("TIER 1 AUDITOR EXPORT");
    expect(lines[lines.length - 1]).toContain("Export reference");
    expect(csv).toContain("Date,Client,Watermark");
    const tag = watermarkTag(stamp);
    expect(csv.split(tag).length - 1).toBe(2);
    // formula injection still neutralised inside a watermarked export
    expect(csv).toContain("'=HYPERLINK(1)");
  });

  it("wraps text reports with the watermark", () => {
    const txt = watermarkedText(stamp, ["line one"]);
    expect(txt.indexOf("Jane Auditor")).toBeLessThan(txt.indexOf("line one"));
    expect(txt.lastIndexOf("Jane Auditor")).toBeGreaterThan(txt.indexOf("line one"));
  });

  it("builds a traceable filename", () => {
    expect(watermarkedFilename("audit-log", stamp, "csv")).toBe("auditor-audit-log-harbour-care-2026-09-26-0f1e2d3c.csv");
  });

  it("keeps an unparseable timestamp verbatim", () => {
    expect(formatStampTime("not-a-date")).toBe("not-a-date");
    expect(formatStampTime(stamp.exportedAt)).toContain("2026-09-26T01:30:00.000Z");
  });

  it("shortens hashes like the design and labels seats", () => {
    expect(shortHash("9f2a0000000000000000c41d")).toBe("9f2a…c41d");
    expect(shortHash(null)).toBe("unhashed");
    expect(seatsLabel(1)).toBe("1 seat active.");
    expect(seatsLabel(2)).toBe("2 seats active.");
  });
});

describe("auditor in-app download watermark", () => {
  it("classifies text formats as watermarkable and binary ones as refused", () => {
    expect(classifyDownload("invoices.csv", "")).toBe("csv");
    expect(classifyDownload("x", "text/csv;charset=utf-8")).toBe("csv");
    expect(classifyDownload("data.json", "application/json")).toBe("text");
    expect(classifyDownload("report.txt", "")).toBe("text");
    expect(classifyDownload("report.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("blocked");
    expect(classifyDownload("plan.pdf", "application/pdf")).toBe("blocked");
    expect(classifyDownload("bundle.zip", "")).toBe("blocked");
  });

  it("counts CSV data rows without the header", () => {
    expect(downloadRowCount("a,b\r\n1,2\r\n3,4\r\n", "csv")).toBe(2);
    expect(downloadRowCount("one\ntwo", "text")).toBe(2);
  });

  it("wraps an existing CSV top and bottom and keeps its body intact", () => {
    const body = "\uFEFFDate,Client\r\n2026-09-01,Sarah";
    const out = watermarkDownloadText(stamp, body, "csv");
    const lines = out.split("\r\n");
    expect(lines[0]).toContain("TIER 1 AUDITOR EXPORT");
    expect(lines[lines.length - 1]).toContain(stamp.exportRef);
    expect(out).toContain("Date,Client\r\n2026-09-01,Sarah");
    expect(out.startsWith("\uFEFF")).toBe(false);
  });

  it("wraps text downloads with the header and footer block", () => {
    const out = watermarkDownloadText(stamp, "{\"a\":1}", "text");
    expect(out.split("Harbour Care").length - 1).toBe(2);
    expect(out).toContain("{\"a\":1}");
  });
});
