// @vitest-environment node
// (node, not jsdom: JSZip inside the bundle rejects an ArrayBuffer created in another realm,
// which is what jsdom hands it here; real browsers have a single realm.)
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// DOCX care plans (CarePlanUpload) and HCP price lists (HcpPriceUploader) are read in the browser
// with mammoth's prebuilt browser bundle. Keep this test when mammoth is upgraded or its
// transitive dependencies are overridden for the dependency audit.
const root = process.cwd();
const fixture = path.join(root, "src/test/fixtures/care-plan-sample.docx");

describe("DOCX text extraction (mammoth browser bundle)", () => {
  it("extracts the raw text of a DOCX the way CarePlanUpload does", async () => {
    const mammoth = await import("mammoth/mammoth.browser");
    const buf = fs.readFileSync(fixture);
    const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await (mammoth as any).extractRawText({ arrayBuffer });
    const text = String(result?.value || "");
    expect(text).toContain("Care Plan: Sample Participant");
    expect(text).toContain("Goal 1: Build independence with daily living");
    expect(text).toContain("Support: 2 hours per week community access");
  });

  it("both uploaders still load the browser bundle", () => {
    // CarePlanUpload reads DOCX through the shared src/lib/plan-extraction.ts (#49), which loads the bundle.
    expect(fs.readFileSync(path.join(root, "src/components/client-management/CarePlanUpload.tsx"), "utf8")).toContain('from "@/lib/plan-extraction"');
    for (const f of ["src/lib/plan-extraction.ts", "src/components/finance/HcpPriceUploader.tsx"]) {
      expect(fs.readFileSync(path.join(root, f), "utf8")).toContain('import("mammoth/mammoth.browser")');
    }
  });

  it("the shipped bundle does not contain mammoth's CLI argument parser (argparse/sprintf-js)", () => {
    // GHSA-hp3w-g68c-fv3c (sprintf-js, moderate, no fixed release) reaches mammoth only through
    // argparse, which only its command-line entry point (bin/mammoth) uses.
    const bundle = fs.readFileSync(path.join(root, "node_modules/mammoth/mammoth.browser.js"), "utf8");
    expect(bundle).not.toMatch(/argparse|sprintf/);
  });
});
