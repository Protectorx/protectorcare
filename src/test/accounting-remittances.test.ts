// G6 — remittance + retention posting. No Xero / QuickBooks / MYOB sandbox credentials exist in this
// environment, so the adapters are exercised against a stubbed fetch that checks the request each
// provider documents and replies in that provider's response shape. Real-provider behaviour (e.g.
// whether QuickBooks accepts an expense account on a service item) still needs a sandbox run.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { xeroAdapter } from "../../supabase/functions/_shared/accounting/xero";
import { quickbooksAdapter } from "../../supabase/functions/_shared/accounting/quickbooks";
import { myobAdapter } from "../../supabase/functions/_shared/accounting/myob";
import { postRemittances, type RecordArgs, type RemittanceRow } from "../../supabase/functions/_shared/accounting/remittances";
import type { AccountingAdapter, RemittanceInput } from "../../supabase/functions/_shared/accounting/core";
import { syncOutcome } from "@/pages/subcontractor/format";

const env = { clientId: "cid", clientSecret: "sec", redirectUri: "https://x/cb" };
const input: RemittanceInput = {
  idempotency_key: "prtcas-rem-abc-xero", invoice_external_id: "INV-EXT-1", invoice_number: "INV-SC-001",
  contact_name: "PRTCAS", date: "2026-10-01", paid_amount: 139.4, retention_amount: 30.6,
  bank_account: "090", retention_account: "404",
};
type Call = { url: string; method: string; headers: Record<string, string>; body: any };
let calls: Call[] = [];
function stubFetch(handler: (c: Call) => Response) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url: String(url), method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
    return handler(c);
  }));
}
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", ...headers } });

beforeEach(() => { calls = []; vi.stubGlobal("Deno", { env: { get: () => undefined } }); });
afterEach(() => vi.unstubAllGlobals());

describe("Xero", () => {
  const conn = { external_org_id: "tenant-1" };
  it("posts the paid amount as a payment with the remittance's idempotency key", async () => {
    stubFetch(() => json({ Payments: [{ PaymentID: "pay-1" }] }));
    const r = await xeroAdapter.postRemittancePayment(env, "tok", conn, input);
    expect(r).toEqual({ ok: true, id: "pay-1" });
    expect(calls[0].url).toMatch(/\/Payments$/);
    expect(calls[0].headers["Idempotency-Key"]).toBe("prtcas-rem-abc-xero");
    expect(calls[0].body.Payments[0]).toMatchObject({ Invoice: { InvoiceID: "INV-EXT-1" }, Account: { Code: "090" }, Amount: 139.4, Date: "2026-10-01" });
  });
  it("passes Xero's validation message through (e.g. a draft invoice)", async () => {
    stubFetch(() => json({ Elements: [{ ValidationErrors: [{ Message: "Payments can only be made against Authorised documents" }] }] }, 400));
    const r = await xeroAdapter.postRemittancePayment(env, "tok", conn, input);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("Authorised documents");
  });
  it("retention: credit note coded to the expense account, then allocated to the invoice", async () => {
    stubFetch((c) => c.url.endsWith("/CreditNotes") ? json({ CreditNotes: [{ CreditNoteID: "cn-1" }] }) : json({ Allocations: [{}] }));
    const r = await xeroAdapter.postRemittanceRetention(env, "tok", conn, input);
    expect(r).toEqual({ ok: true, id: "cn-1" });
    expect(calls[0].body.CreditNotes[0]).toMatchObject({ Type: "ACCRECCREDIT", Status: "AUTHORISED" });
    expect(calls[0].body.CreditNotes[0].LineItems[0]).toMatchObject({ AccountCode: "404", UnitAmount: 30.6 });
    expect(calls[1].url).toMatch(/\/CreditNotes\/cn-1\/Allocations$/);
    expect(calls[1].body.Allocations[0]).toMatchObject({ Invoice: { InvoiceID: "INV-EXT-1" }, Amount: 30.6 });
  });
  it("a failed allocation keeps the credit id so the retry only allocates", async () => {
    stubFetch((c) => c.url.endsWith("/CreditNotes") ? json({ CreditNotes: [{ CreditNoteID: "cn-1" }] }) : json({ Message: "boom" }, 500));
    const r = await xeroAdapter.postRemittanceRetention(env, "tok", conn, input);
    expect(r).toMatchObject({ ok: false, id: "cn-1" });
    calls = [];
    stubFetch(() => json({ Allocations: [{}] }));
    const again = await xeroAdapter.postRemittanceRetention(env, "tok", conn, input, "cn-1");
    expect(again.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/Allocations$/);
  });
  it("a GUID mapping is sent as AccountID", async () => {
    stubFetch(() => json({ Payments: [{ PaymentID: "pay-1" }] }));
    await xeroAdapter.postRemittancePayment(env, "tok", conn, { ...input, bank_account: "1f0c2b6e-4d5a-4b3c-9e8f-7a6b5c4d3e2f" });
    expect(calls[0].body.Payments[0].Account).toEqual({ AccountID: "1f0c2b6e-4d5a-4b3c-9e8f-7a6b5c4d3e2f" });
  });
});

describe("QuickBooks", () => {
  const conn = { external_org_id: "realm-9" };
  const qbo = (c: Call): Response => {
    if (c.url.includes("/invoice/INV-EXT-1")) return json({ Invoice: { CustomerRef: { value: "cust-7" } } });
    if (c.url.includes("/query")) {
      const q = decodeURIComponent(c.url);
      if (q.includes("from Account where AcctNum = '090'")) return json({ QueryResponse: { Account: [{ Id: "35" }] } });
      if (q.includes("from Account where AcctNum = '404'")) return json({ QueryResponse: { Account: [{ Id: "80" }] } });
      if (q.includes("from Item where Name = 'PRTCAS retention'")) return json({ QueryResponse: {} });
      return json({ QueryResponse: {} });
    }
    if (c.url.includes("/item")) return json({ Item: { Id: "it-1" } });
    if (c.url.includes("/creditmemo")) return json({ CreditMemo: { Id: "cm-1" } });
    if (c.url.includes("/payment")) return json({ Payment: { Id: c.body.TotalAmt === 0 ? "apply-1" : "pay-1" } });
    return json({}, 404);
  };
  it("payment links the invoice, deposits to the mapped account and carries requestid", async () => {
    stubFetch(qbo);
    const r = await quickbooksAdapter.postRemittancePayment(env, "tok", conn, input);
    expect(r).toEqual({ ok: true, id: "pay-1" });
    const pay = calls.find((c) => c.url.includes("/payment"))!;
    expect(pay.url).toContain("requestid=prtcas-rem-abc-xero");
    expect(pay.body).toMatchObject({ CustomerRef: { value: "cust-7" }, TotalAmt: 139.4, DepositToAccountRef: { value: "35" } });
    expect(pay.body.Line[0].LinkedTxn[0]).toEqual({ TxnId: "INV-EXT-1", TxnType: "Invoice" });
  });
  it("an unknown bank account is an error, not a guess", async () => {
    stubFetch((c) => c.url.includes("/invoice/") ? json({ Invoice: { CustomerRef: { value: "c" } } }) : c.url.includes("/account/") ? json({}, 404) : json({ QueryResponse: {} }));
    const r = await quickbooksAdapter.postRemittancePayment(env, "tok", conn, input);
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toContain('bank account "090" not found');
    expect(calls.some((c) => c.url.includes("/payment"))).toBe(false);
  });
  it("retention: credit memo on the retention item, applied with a zero payment", async () => {
    stubFetch(qbo);
    const r = await quickbooksAdapter.postRemittanceRetention(env, "tok", conn, input);
    expect(r).toEqual({ ok: true, id: "cm-1" });
    const item = calls.find((c) => c.url.includes("/item?"))!;
    expect(item.body).toMatchObject({ Name: "PRTCAS retention", IncomeAccountRef: { value: "80" } });
    const apply = calls.filter((c) => c.url.includes("/payment")).pop()!;
    expect(apply.body.TotalAmt).toBe(0);
    expect(apply.body.Line.map((l: any) => l.LinkedTxn[0].TxnType)).toEqual(["Invoice", "CreditMemo"]);
  });
});

describe("MYOB", () => {
  const conn = { external_org_id: "cf-1", provider_meta: { uri: "https://api.myob.com/accountright/cf-1" } };
  it("reuses an earlier payment found by its memo instead of posting twice", async () => {
    stubFetch((c) => c.url.includes("/Sale/CustomerPayment?") ? json({ Items: [{ UID: "pay-old" }] }) : json({}, 500));
    const r = await myobAdapter.postRemittancePayment(env, "tok", conn, input);
    expect(r).toEqual({ ok: true, id: "pay-old" });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });
  it("posts a customer payment applied to the invoice, into the account resolved by display id", async () => {
    stubFetch((c) => {
      if (c.url.includes("/Sale/CustomerPayment?")) return json({ Items: [] });
      if (c.url.includes("/Sale/Invoice/Service/INV-EXT-1")) return json({ Customer: { UID: "cust-1" } });
      if (c.url.includes("/GeneralLedger/Account?")) return json({ Items: [{ UID: "acc-bank" }] });
      if (c.method === "POST") return new Response(null, { status: 201, headers: { Location: "https://api.myob.com/accountright/cf-1/Sale/CustomerPayment/pay-new" } });
      return json({}, 404);
    });
    const r = await myobAdapter.postRemittancePayment(env, "tok", conn, input);
    expect(r).toEqual({ ok: true, id: "pay-new" });
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.body).toMatchObject({ Account: { UID: "acc-bank" }, Customer: { UID: "cust-1" }, AmountReceived: 139.4, Memo: "prtcas-rem-abc-xero" });
    expect(post.body.Invoices[0]).toMatchObject({ UID: "INV-EXT-1", AmountApplied: 139.4 });
  });
});

describe("postRemittances orchestration", () => {
  const row: RemittanceRow = {
    remittance_id: "r1", idempotency_key: "k1", invoice_number: "INV-SC-001", invoice_external_id: "X1", contact_name: "PRTCAS",
    paid_on: "2026-10-01", gross_amount: 170, paid_amount: 139.4, retention_amount: 30.6,
    payment_external_id: null, retention_external_id: null, retention_applied: false, adjusted: false,
  };
  const stub = (pay: () => any, ret: () => any) => ({
    postRemittancePayment: vi.fn(async () => pay()), postRemittanceRetention: vi.fn(async () => ret()),
  }) as unknown as AccountingAdapter & { postRemittancePayment: ReturnType<typeof vi.fn>; postRemittanceRetention: ReturnType<typeof vi.fn> };
  const mapping = { bank_account: "090", retention_account: "404" };

  it("posts both halves and records 'posted'", async () => {
    const a = stub(() => ({ ok: true, id: "p" }), () => ({ ok: true, id: "c" }));
    const rec: RecordArgs[] = [];
    const s = await postRemittances(a, env, "t", {}, [row], mapping, async (x) => { rec.push(x); });
    expect(s.posted).toBe(1);
    expect(rec[0]).toMatchObject({ status: "posted", payment_external_id: "p", retention_external_id: "c", retention_applied: true });
  });
  it("without both accounts nothing is sent to the provider", async () => {
    const a = stub(() => ({ ok: true, id: "p" }), () => ({ ok: true, id: "c" }));
    const rec: RecordArgs[] = [];
    const s = await postRemittances(a, env, "t", {}, [row], { bank_account: "090", retention_account: null }, async (x) => { rec.push(x); });
    expect(s.needsMapping).toBe(1);
    expect(a.postRemittancePayment).not.toHaveBeenCalled();
    expect(rec[0].status).toBe("needs_mapping");
  });
  it("an adjusted visit is left for a person", async () => {
    const a = stub(() => ({ ok: true, id: "p" }), () => ({ ok: true, id: "c" }));
    const rec: RecordArgs[] = [];
    await postRemittances(a, env, "t", {}, [{ ...row, adjusted: true }], mapping, async (x) => { rec.push(x); });
    expect(rec[0].status).toBe("needs_manual");
    expect(a.postRemittancePayment).not.toHaveBeenCalled();
  });
  it("payment ok + retention failed records 'failed' with the payment id; the retry skips the payment", async () => {
    const a = stub(() => ({ ok: true, id: "p" }), () => ({ ok: false, id: "c", error: "alloc failed" }));
    const rec: RecordArgs[] = [];
    const s = await postRemittances(a, env, "t", {}, [row], mapping, async (x) => { rec.push(x); });
    expect(s.failed).toBe(1);
    expect(rec[0]).toMatchObject({ status: "failed", payment_external_id: "p", retention_external_id: "c", error: "alloc failed" });
    const b = stub(() => ({ ok: true, id: "SHOULD-NOT" }), () => ({ ok: true, id: "c" }));
    rec.length = 0;
    await postRemittances(b, env, "t", {}, [{ ...row, payment_external_id: "p", retention_external_id: "c" }], mapping, async (x) => { rec.push(x); });
    expect(b.postRemittancePayment).not.toHaveBeenCalled();
    expect(b.postRemittanceRetention).toHaveBeenCalledWith(env, "t", {}, expect.anything(), "c");
    expect(rec[0].status).toBe("posted");
  });
  it("a thrown network error is recorded as failed, never as posted", async () => {
    const a = stub(() => { throw new Error("ECONNRESET"); }, () => ({ ok: true, id: "c" }));
    const rec: RecordArgs[] = [];
    const s = await postRemittances(a, env, "t", {}, [row], mapping, async (x) => { rec.push(x); });
    expect(s.failed).toBe(1);
    expect(rec[0].status).toBe("failed");
  });
});

describe("sync toast", () => {
  it("is a success only when nothing failed or waits on the subcontractor", () => {
    expect(syncOutcome({ pushed: 1, remittancesPosted: 2 }).kind).toBe("success");
    const w = syncOutcome({ pushed: 0, remittancesPosted: 0, remittancesFailed: 1, remittancesNeedMapping: 2, pushErrors: ["x"] });
    expect(w.kind).toBe("warning");
    expect(w.text).toContain("1 remittance didn’t post");
    expect(w.text).toContain("2 waiting for you to choose accounts");
  });
});
