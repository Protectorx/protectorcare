// G9 — shared plan extraction (src/lib/plan-extraction.ts) and the staging panel used by the SC and
// subcontractor "Onboard client" dialogs: extraction only stages values; failures are shown, never
// swallowed into an empty form.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke: (...a: unknown[]) => invoke(...a) } } }));
vi.mock("pdfjs-dist/build/pdf.worker.mjs?url", () => ({ default: "worker.js" }));
vi.mock("mammoth/mammoth.browser", () => ({ extractRawText: async () => ({ value: "NDIS plan for Sarah Mitchell. NDIS number 431234567." }) }));

import { extractPlanFromFile, managementTypeOf, parseExtractedData, planExtractionPrompt, supportsSummary } from "@/lib/plan-extraction";
import { PlanExtractPanel } from "@/components/plan-extraction/PlanExtractPanel";

const docx = (name = "plan.docx") => new File(["x"], name, { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
const reply = JSON.stringify({
  client_name: "Sarah Mitchell", ndis_number: "431234567", plan_start_date: "2026-07-01", plan_end_date: "2027-06-30",
  plan_manager: "Precision PM", detected_segment: "ndis", segment_signal: "NDIS number 431234567", segment_confidence: 0.95,
  support_categories: [{ category: "Core", support_item_name: "Community access", support_item_number: "04_104_0125_6_1", allocated_hours: 120, allocated_amount: 8107.2 }],
  goals: ["Join a walking group"], confidence: 0.82, low_confidence_fields: ["plan_end_date"],
});

// jsdom's File has no arrayBuffer(); the extractor reads the file with it.
if (!(File.prototype as { arrayBuffer?: unknown }).arrayBuffer) {
  (File.prototype as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer = async () => new ArrayBuffer(1);
}

beforeEach(() => invoke.mockReset());

describe("plan-extraction lib", () => {
  it("parses a fenced JSON reply and keeps only stated values", () => {
    const p = parseExtractedData("```json\n" + reply + "\n```")!;
    expect(p.client_name).toBe("Sarah Mitchell");
    expect(p.support_categories?.[0]).toMatchObject({ support_item_number: "04_104_0125_6_1", allocated_hours: 120 });
    expect(p.low_confidence_fields).toEqual(["plan_end_date"]);
    expect(parseExtractedData("not json")).toBeNull();
  });
  it("derives management type and a readable supports summary", () => {
    const p = parseExtractedData(reply)!;
    expect(managementTypeOf(p)).toBe("plan_managed");
    expect(managementTypeOf({ notes: "This plan is self-managed" })).toBe("self_managed");
    expect(managementTypeOf({})).toBeNull();
    expect(supportsSummary(p)).toContain("Community access · 04_104_0125_6_1 · 120 h");
    expect(supportsSummary(p)).toContain("Goals: Join a walking group");
  });
  it("calls ai-assistant in plan_extraction mode with the document as untrusted context", async () => {
    invoke.mockResolvedValue({ data: { reply }, error: null });
    const r = await extractPlanFromFile(docx(), { segmentHint: "ndis" });
    expect(r.data.ndis_number).toBe("431234567");
    const [fn, opts] = invoke.mock.calls[0] as [string, { body: { mode: string; message: string; context: string } }];
    expect(fn).toBe("ai-assistant");
    expect(opts.body.mode).toBe("plan_extraction");
    expect(opts.body.message).toBe(planExtractionPrompt(""));
    expect(opts.body.context).toContain("Sarah Mitchell");
  });
  it("surfaces the function's own error instead of an empty result", async () => {
    invoke.mockResolvedValue({ data: null, error: { context: new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again later." }), { status: 429 }) } });
    await expect(extractPlanFromFile(docx(), { segmentHint: "ndis" })).rejects.toThrow("Rate limit exceeded");
  });
  it("refuses unsupported files before calling the AI", async () => {
    await expect(extractPlanFromFile(new File(["x"], "plan.png", { type: "image/png" }), { segmentHint: "ndis" })).rejects.toThrow("PDF and DOCX only");
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("PlanExtractPanel", () => {
  it("stages the extraction for review and says nothing is saved yet", async () => {
    invoke.mockResolvedValue({ data: { reply }, error: null });
    const onExtracted = vi.fn();
    render(<PlanExtractPanel id="t" segmentHint="ndis" label="NDIS plan" onExtracted={onExtracted} />);
    fireEvent.change(screen.getByLabelText("NDIS plan"), { target: { files: [docx()] } });
    await waitFor(() => expect(onExtracted).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status").textContent).toContain("Nothing is saved until you confirm");
    expect(screen.getByRole("status").textContent).toContain("Extraction confidence 82%");
    expect(screen.getByRole("status").textContent).toContain("Unsure about: plan_end_date");
  });
  it("shows the failure inline and passes nothing to the form", async () => {
    invoke.mockResolvedValue({ data: null, error: { context: new Response(JSON.stringify({ error: "AI credits exhausted. Please add credits in Settings." }), { status: 402 }) } });
    const onExtracted = vi.fn();
    render(<PlanExtractPanel id="t" segmentHint="ndis" label="NDIS plan" onExtracted={onExtracted} />);
    fireEvent.change(screen.getByLabelText("NDIS plan"), { target: { files: [docx()] } });
    expect((await screen.findByRole("alert")).textContent).toContain("AI credits exhausted");
    expect(onExtracted).not.toHaveBeenCalled();
  });
  it("a photo is attached but not sent for extraction", async () => {
    const onFile = vi.fn(); const onExtracted = vi.fn();
    render(<PlanExtractPanel id="t" segmentHint="ndis" label="NDIS plan" onFile={onFile} onExtracted={onExtracted} />);
    fireEvent.change(screen.getByLabelText("NDIS plan"), { target: { files: [new File(["x"], "scan.jpg", { type: "image/jpeg" })] } });
    expect((await screen.findByRole("alert")).textContent).toContain("enter the details below by hand");
    expect(onFile).toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });
});
