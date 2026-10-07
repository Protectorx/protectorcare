// G9b: plan extraction is parsed conservatively and only ticked values reach the onboarding draft.
// G4: the PRTCAS email-intake card's helpers and the edge function's setup check.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { matchSupportCategory, parsePlanReply, canExtractPlan, type ExtractedPlan } from "@/lib/plan-extraction";
import { applyExtraction, stagedExtractionFields, type OnboardingDraft } from "@/lib/pm-workspace";
import { inboundEmailError, normaliseInboundDomain } from "@/lib/pm-inbound-email";
import { inboundStatus, isSesInboundMx } from "../../supabase/functions/_shared/pm-inbound-status";
import { PlanExtractionReview } from "@/components/entities/pm/PlanExtractionReview";

// plan-extraction.ts statically imports the pdf.js worker URL (shared with #49's extraction); stub it like plan-extraction.test.tsx.
vi.mock("pdfjs-dist/build/pdf.worker.mjs?url", () => ({ default: "worker.js" }));

const BLANK: OnboardingDraft = { name: "", email: "", phone: "", dob: "", planStart: "", planEnd: "", notes: "", budgets: [] };

const reply = JSON.stringify({
  participant_name: "Jordan Lee", ndis_number: "431 234 567", date_of_birth: "1990-04-02",
  plan_start: "2026-07-01", plan_end: "2027-06-30", plan_management: "plan_managed",
  budgets: [
    { category: "Assistance with Daily Life", amount: "$42,500.00" },
    { category: "Improved Daily Living", amount: 8000 },
    { category: "Something unusual", amount: 1200 },
    { category: "Support Coordination", amount: 0 },
  ],
  total_funding: 51700, confidence: 0.82, low_confidence_fields: ["date_of_birth"],
});

describe("plan extraction parsing", () => {
  it("reads the plan's details and never invents values", () => {
    const p = parsePlanReply("```json\n" + reply + "\n```")!;
    expect(p.participant_name).toBe("Jordan Lee");
    expect(p.ndis_number).toBe("431234567");
    expect(p.plan_start).toBe("2026-07-01");
    expect(p.budgets).toEqual([
      { category: "core_daily_activities", label: "Assistance with Daily Life", amount: 42500 },
      { category: "cb_improved_daily_living", label: "Improved Daily Living", amount: 8000 },
      { category: null, label: "Something unusual", amount: 1200 },
      { category: "cb_support_coordination", label: "Support Coordination", amount: null },
    ]);
    expect(p.confidence).toBe(0.82);
  });
  it("drops malformed values instead of guessing", () => {
    const p = parsePlanReply(JSON.stringify({ ndis_number: "12345", plan_start: "1 July 2026", confidence: 7, plan_management: "x" }))!;
    expect(p.ndis_number).toBeNull();
    expect(p.plan_start).toBeNull();
    expect(p.confidence).toBeNull();
    expect(p.plan_management).toBeNull();
    expect(parsePlanReply("I could not read it")).toBeNull();
    expect(parsePlanReply("[1,2]")).toBeNull();
  });
  it("matches category wording only when unambiguous", () => {
    expect(matchSupportCategory("Consumables")).toBe("core_consumables");
    expect(matchSupportCategory("Transport")).toBe("core_transport");
    expect(matchSupportCategory("Improved")).toBeNull();
    expect(matchSupportCategory("")).toBeNull();
  });
  it("only PDFs and DOCX are read automatically", () => {
    expect(canExtractPlan({ name: "plan.PDF" })).toBe(true);
    expect(canExtractPlan({ name: "plan.docx" })).toBe(true);
    expect(canExtractPlan({ name: "photo.jpg" })).toBe(false);
  });
});

describe("staged confirmation", () => {
  const plan = parsePlanReply(reply) as ExtractedPlan;
  it("applies only the ticked values", () => {
    expect(stagedExtractionFields(plan)).toEqual(["name", "dob", "planStart", "planEnd", "budgets"]);
    const d = applyExtraction({ ...BLANK, email: "keep@example.test" }, plan, new Set(["name", "planEnd"]));
    expect(d).toMatchObject({ name: "Jordan Lee", planEnd: "2027-06-30", dob: "", planStart: "", email: "keep@example.test", budgets: [] });
  });
  it("adds budgets with amounts, leaves unmatched ones for a person, and never duplicates a category", () => {
    const d = applyExtraction({ ...BLANK, budgets: [{ category: "core_daily_activities", amount: "100" }] }, plan, new Set(["budgets"]));
    expect(d.budgets).toEqual([
      { category: "core_daily_activities", amount: "100" },
      { category: "cb_improved_daily_living", amount: "8000.00" },
      { category: "", amount: "1200.00" },
    ]);
  });
  it("the review applies nothing until 'Use ticked values' and flags unsure fields", () => {
    const onApply = vi.fn();
    render(<PlanExtractionReview plan={plan} onApply={onApply} onDiscard={vi.fn()} />);
    expect(screen.getByText(/unsure — check it/)).toBeTruthy();
    expect(screen.getByText(/“Something unusual” — choose its category/)).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Use Date of birth"));
    fireEvent.click(screen.getByRole("button", { name: /use ticked values/i }));
    const used = onApply.mock.calls[0][0] as Set<string>;
    expect(used.has("dob")).toBe(false);
    expect(used.has("name")).toBe(true);
  });
});

describe("PRTCAS email intake", () => {
  beforeEach(() => vi.restoreAllMocks());
  it("validates the inbound domain", () => {
    expect(normaliseInboundDomain(" Invoices.Example.COM.au. ")).toEqual({ ok: true, domain: "invoices.example.com.au" });
    expect(normaliseInboundDomain("https://x.com").ok).toBe(false);
    expect(normaliseInboundDomain("a@b.com").ok).toBe(false);
    expect(normaliseInboundDomain("localhost").ok).toBe(false);
    expect(normaliseInboundDomain("").ok).toBe(false);
  });
  it("maps server errors", () => {
    expect(inboundEmailError("not_authorised")).toMatch(/PRTCAS platform admins/);
    expect(inboundEmailError("domain_required")).toMatch(/Save an inbound domain/);
  });
  it("reports which secrets are set (never values) and whether MX points at SES", () => {
    const env = (k: string) => ({ PM_INBOUND_SNS_TOPIC_ARN: "arn:x", PM_INBOUND_S3_BUCKET: "b", SES_AWS_REGION: "ap-southeast-2" } as Record<string, string>)[k];
    const st = inboundStatus(env, "in.example.com", { records: ["inbound-smtp.ap-southeast-2.amazonaws.com."] });
    expect(st.secrets_ok).toBe(false);
    expect(st.secrets.find((s) => s.name === "SES_AWS_ACCESS_KEY_ID")?.set).toBe(false);
    expect(JSON.stringify(st)).not.toContain("arn:x");
    expect(st.mx).toMatchObject({ checked: true, points_to_ses: true });
    expect(inboundStatus(env, "in.example.com", { records: ["mx.google.com"] }).mx?.points_to_ses).toBe(false);
    expect(inboundStatus(env, "in.example.com", { error: "MX lookup failed" }).mx).toMatchObject({ checked: false, points_to_ses: null });
    expect(inboundStatus(env, null, null).mx).toBeNull();
    expect(isSesInboundMx("inbound-smtp.us-east-1.amazonaws.com")).toBe(true);
    expect(isSesInboundMx("inbound-smtp.evil.com")).toBe(false);
  });
});
