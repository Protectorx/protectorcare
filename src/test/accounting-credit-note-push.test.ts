// Q73 — credit note push. No Xero / QuickBooks / MYOB sandbox credentials exist in this environment, so
// the adapters are exercised against a stubbed fetch that checks the request each provider documents and
// replies in that provider's response shape (same approach as accounting-remittances.test.ts). A local
// credit note's lines carry negative amounts (the Support at Home statement generator stores the negative
// total): Xero ACCRECCREDIT and the QuickBooks credit memo take positive amounts, MYOB's credit is a
// negative service sale.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { xeroAdapter } from "../../supabase/functions/_shared/accounting/xero";
import { quickbooksAdapter } from "../../supabase/functions/_shared/accounting/quickbooks";
import { myobAdapter } from "../../supabase/functions/_shared/accounting/myob";
import type { InvoiceInput } from "../../supabase/functions/_shared/accounting/core";

const env = { clientId: "cid", clientSecret: "sec", redirectUri: "https://x/cb" };
// as the SAH statement generator stores a credit note: total and unit prices negative
const credit: InvoiceInput = {
  invoice_number: "SAHCR-0001", reference: "Support at Home contribution credit",
  issued_date: "2026-12-01", due_date: null, contact_name: "Jane Citizen",
  lines: [{ description: "Support at Home service credit", quantity: 1, unit_price: -21, gst_treatment: "gst_free" }],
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
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json", ...headers } });

beforeEach(() => { calls = []; vi.stubGlobal("Deno", { env: { get: () => undefined } }); });
afterEach(() => vi.unstubAllGlobals());

describe("Xero", () => {
  const conn = { external_org_id: "tenant-1" };
  it("pushes a credit note as an ACCRECCREDIT draft with positive amounts", async () => {
    stubFetch(() => json({ CreditNotes: [{ CreditNoteID: "cn-1" }] }));
    const id = await xeroAdapter.pushCreditNote(env, "tok", conn, credit);
    expect(id).toBe("cn-1");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/CreditNotes$/);
    expect(calls[0].method).toBe("POST");
    const cn = calls[0].body.CreditNotes[0];
    expect(cn).toMatchObject({
      Type: "ACCRECCREDIT", Status: "DRAFT", CreditNoteNumber: "SAHCR-0001",
      Reference: "Support at Home contribution credit", Contact: { Name: "Jane Citizen" }, Date: "2026-12-01",
    });
    expect(cn.LineItems[0]).toMatchObject({ Description: "Support at Home service credit", Quantity: 1, UnitAmount: 21, TaxType: "EXEMPTOUTPUT" });
  });
  it("returns null when Xero rejects the credit note", async () => {
    stubFetch(() => json({ Message: "bad" }, 400));
    expect(await xeroAdapter.pushCreditNote(env, "tok", conn, credit)).toBeNull();
  });
});

describe("QuickBooks", () => {
  const conn = { external_org_id: "realm-1" };
  it("pushes a credit note as a credit memo with positive amounts", async () => {
    stubFetch((c) => {
      if (c.url.includes("/query?")) {
        if (c.url.includes("Customer")) return json({ QueryResponse: { Customer: [{ Id: "cust-1" }] } });
        if (c.url.includes("Item")) return json({ QueryResponse: { Item: [{ Id: "item-1" }] } });
      }
      if (c.url.includes("/creditmemo")) return json({ CreditMemo: { Id: "cm-1" } });
      return json({}, 404);
    });
    const id = await quickbooksAdapter.pushCreditNote(env, "tok", conn, credit);
    expect(id).toBe("cm-1");
    const post = calls.find((c) => c.url.includes("/creditmemo"));
    expect(post?.method).toBe("POST");
    expect(post?.url).not.toContain("/invoice");
    expect(post?.body).toMatchObject({
      CustomerRef: { value: "cust-1" }, DocNumber: "SAHCR-0001", TxnDate: "2026-12-01", GlobalTaxCalculation: "TaxExcluded",
    });
    expect(post?.body.DueDate).toBeUndefined(); // QBO credit memos take no DueDate; sending one can fail validation
    expect(post?.body.Line[0]).toMatchObject({
      DetailType: "SalesItemLineDetail", Amount: 21, Description: "Support at Home service credit",
      SalesItemLineDetail: { ItemRef: { value: "item-1" }, Qty: 1, UnitPrice: 21, TaxCodeRef: { value: "NON" } },
    });
  });
  it("returns null when the customer cannot be resolved", async () => {
    stubFetch((c) => c.url.includes("/query?") && c.url.includes("from Customer")
      ? json({ QueryResponse: {} })
      : json({ Fault: { Error: [{ Message: "x" }] } }, 500));
    expect(await quickbooksAdapter.pushCreditNote(env, "tok", conn, credit)).toBeNull();
  });
});

describe("MYOB", () => {
  const conn = { external_org_id: "cf-1" };
  it("pushes a credit note as a negative service sale", async () => {
    stubFetch((c) => {
      if (c.method === "GET" && c.url.includes("/Contact/Customer")) return json({ Items: [{ UID: "cust-uid" }] });
      if (c.method === "GET" && c.url.includes("/GeneralLedger/Account")) return json({ Items: [{ UID: "acc-uid" }] });
      if (c.method === "POST") return json({}, 201, { Location: "https://api.myob.com/accountright/cf-1/Sale/Invoice/Service/credit-uid" });
      return json({}, 404);
    });
    const id = await myobAdapter.pushCreditNote(env, "tok", conn, credit);
    expect(id).toBe("credit-uid");
    const post = calls.find((c) => c.method === "POST");
    expect(post?.url).toMatch(/\/Sale\/Invoice\/Service$/);
    expect(post?.body).toMatchObject({
      Customer: { UID: "cust-uid" }, Number: "SAHCR-0001", CustomerPurchaseOrderNumber: "Support at Home contribution credit",
      Status: "Open", Date: "2026-12-01",
    });
    expect(post?.body.Lines[0]).toMatchObject({ Type: "Transaction", Description: "Support at Home service credit", Total: -21, Account: { UID: "acc-uid" } });
  });
  it("returns null when the income account cannot be resolved", async () => {
    stubFetch((c) => c.method === "GET" && c.url.includes("/Contact/Customer")
      ? json({ Items: [{ UID: "cust-uid" }] })
      : json({ Errors: [{ Message: "x" }] }, 500));
    expect(await myobAdapter.pushCreditNote(env, "tok", conn, credit)).toBeNull();
  });
});
