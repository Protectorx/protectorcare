// G1 / G3 / G12 pure rules: enquiry moves, payment validation and truthful toasts, SEO score,
// organic referrer detection and Knowledge Hub article attribution.
import { describe, expect, it } from "vitest";
import {
  attributedArticle, checkAttachment, enquiryActions, enquirySourceLabel, isOrganicReferrer, paidToast,
  parseAmountToCents, paymentErrorMessage, rememberArticle, seoScore, validatePayment,
} from "@/lib/public-sales";
import { PUBLIC_PAGES } from "@/content/publicPages";

function memStore() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
}

describe("sales enquiries", () => {
  it("offers the next move for each status and reopen for closed ones", () => {
    expect(enquiryActions("new").map((a) => a.status)).toEqual(["contacted", "lost"]);
    expect(enquiryActions("contacted").map((a) => a.status)).toEqual(["qualified", "lost"]);
    expect(enquiryActions("qualified").map((a) => a.status)).toEqual(["converted", "lost"]);
    expect(enquiryActions("lost").map((a) => a.status)).toEqual(["contacted"]);
  });
  it("labels the source and plan", () => {
    expect(enquirySourceLabel("website_contact_sales", "enterprise")).toBe("Contact sales · Enterprise");
    expect(enquirySourceLabel("website_demo", null)).toBe("Demo request");
  });
});

describe("payment step", () => {
  it("parses dollar amounts to cents and refuses bad ones", () => {
    expect(parseAmountToCents("$1,234.50")).toBe(123450);
    expect(parseAmountToCents("265.68")).toBe(26568);
    expect(parseAmountToCents("0")).toBeNull();
    expect(parseAmountToCents("12.345")).toBeNull();
    expect(parseAmountToCents("abc")).toBeNull();
    expect(parseAmountToCents("-5")).toBeNull();
  });
  it("validates amount, date and reference before calling the server", () => {
    const ok = { amount: "100", paidOn: "2026-10-01", reference: "EFT 123" };
    expect(validatePayment(ok, "2026-10-02", "2026-09-30")).toBeNull();
    expect(validatePayment({ ...ok, amount: "" }, "2026-10-02")).toMatch(/amount/);
    expect(validatePayment({ ...ok, paidOn: "2026-10-03" }, "2026-10-02")).toMatch(/future/);
    expect(validatePayment({ ...ok, paidOn: "2026-09-29" }, "2026-10-02", "2026-09-30")).toMatch(/before the submission/);
    expect(validatePayment({ ...ok, reference: "  " }, "2026-10-02")).toMatch(/reference/);
  });
  it("says exactly which notification went", () => {
    expect(paidToast({ notify_email: "queued", email_to: "a@b.co" })).toEqual({ tone: "success", text: expect.stringContaining("queued to a@b.co") });
    expect(paidToast({ notify_email: "failed" }).tone).toBe("warning");
    expect(paidToast({ notify_email: "no_email", notify_in_app: false }).text).toMatch(/weren't notified/);
    expect(paidToast({ notify_email: "no_email", notify_in_app: true }).tone).toBe("success");
  });
  it("maps server errors and never claims success on an unknown one", () => {
    expect(paymentErrorMessage("finance_only")).toMatch(/company admin/);
    expect(paymentErrorMessage("weird")).toMatch(/Nothing was changed/);
  });
  it("checks attachments client-side", () => {
    expect(checkAttachment({ name: "inv.pdf", size: 1000 })).toBeNull();
    expect(checkAttachment({ name: "inv.exe", size: 1000 })).toMatch(/PDF/);
    expect(checkAttachment({ name: "inv.pdf", size: 11 * 1024 * 1024 })).toMatch(/10MB/);
  });
  it("the public provider-invoice form asks for the file and no longer says upload is coming soon", () => {
    const form = PUBLIC_PAGES["provider-invoice"].form!;
    const file = form.fields.find((f) => f.type === "file");
    expect(file?.required).toBe(true);
    expect(JSON.stringify(form)).not.toMatch(/coming soon/i);
    expect(form.attachmentFailedMessage).toBeTruthy();
  });
});

describe("SEO score", () => {
  const good = {
    title: "What does an NDIS support coordinator do?",
    seo_title: "What Does an NDIS Support Coordinator Do? | Guide",
    meta_description: "Learn what an NDIS support coordinator does, how they help you use your plan, and how to choose one — a plain-language guide for participants.",
    content_html: `<p>An NDIS support coordinator helps you ${"use your plan well ".repeat(10)}</p><h2>Role</h2><p>${"word ".repeat(400)}</p><h2>Choosing</h2><p>${"word ".repeat(300)}</p>`,
    focus_keyword: "NDIS support coordinator",
  };
  it("scores a well-formed article 100 with no hints", () => {
    expect(seoScore(good)).toEqual({ score: 100, hints: [] });
  });
  it("gives fix hints for short meta, missing headings and thin copy", () => {
    const r = seoScore({ title: "SCHADS", meta_description: "Short", content_html: "<h1>x</h1><p>few words here</p>", focus_keyword: null });
    expect(r.score).toBeLessThan(40);
    expect(r.hints.join(" ")).toMatch(/meta description/i);
    expect(r.hints.join(" ")).toMatch(/H2/);
    expect(r.hints.join(" ")).toMatch(/Remove the H1/);
    expect(r.hints.join(" ")).toMatch(/600\+/);
    expect(r.hints.join(" ")).toMatch(/focus keyword/);
  });
});

describe("Knowledge Hub attribution", () => {
  it("detects search-engine referrers only", () => {
    expect(isOrganicReferrer("https://www.google.com.au/")).toBe(true);
    expect(isOrganicReferrer("https://duckduckgo.com/?q=ndis")).toBe(true);
    expect(isOrganicReferrer("https://facebook.com/")).toBe(false);
    expect(isOrganicReferrer("")).toBe(false);
    expect(isOrganicReferrer("not a url")).toBe(false);
  });
  it("remembers the last article for 30 days and ignores bad slugs", () => {
    const s = memStore();
    rememberArticle("plan-management-explained", 1000, s);
    expect(attributedArticle(1000 + 29 * 86400_000, s)).toBe("plan-management-explained");
    expect(attributedArticle(1000 + 31 * 86400_000, s)).toBeNull();
    rememberArticle("../../etc", 2000, s);
    expect(attributedArticle(2000, s)).toBe("plan-management-explained");
    expect(attributedArticle(0, null)).toBeNull();
  });
  it("never throws when storage is blocked", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(() => rememberArticle("a-b", 1, broken)).not.toThrow();
    expect(attributedArticle(1, broken)).toBeNull();
  });
});
