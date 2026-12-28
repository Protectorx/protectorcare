// Xero adapter. OAuth 2.0; invoices pushed as ACCREC DRAFT; contacts matched by name.
// deno-lint-ignore-file no-explicit-any
import { AccountingAdapter, AccountingEnv, InvoiceInput, OrgRef, PostResult, RemittanceInput, Tokens, callbackUri, isGuid, isoDate, normGst, providerError, round2 } from "./core.ts";

const AUTH = "https://login.xero.com/identity/connect/authorize";
const TOKEN = "https://identity.xero.com/connect/token";
const CONNECTIONS = "https://api.xero.com/connections";
const API = "https://api.xero.com/api.xro/2.0";
const SCOPES = "openid profile email accounting.transactions accounting.contacts offline_access";

const basic = (e: AccountingEnv) => "Basic " + btoa(`${e.clientId}:${e.clientSecret}`);
const TAXTYPE: Record<string, string> = { gstfree: "EXEMPTOUTPUT", free: "EXEMPTOUTPUT", exempt: "EXEMPTOUTPUT", gst: "OUTPUT", taxable: "OUTPUT", output: "OUTPUT", basexcluded: "BASEXCLUDED", excluded: "BASEXCLUDED", none: "BASEXCLUDED" };

async function tokenCall(e: AccountingEnv, body: URLSearchParams): Promise<Tokens> {
  const r = await fetch(TOKEN, { method: "POST", headers: { Authorization: basic(e), "Content-Type": "application/x-www-form-urlencoded" }, body });
  if (!r.ok) throw new Error(`xero token ${r.status}`);
  return await r.json();
}

const xh = (accessToken: string, conn: any, idempotencyKey?: string): Record<string, string> => ({
  Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": conn.external_org_id, Accept: "application/json", "Content-Type": "application/json",
  ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
});
// An account in the mapping is a Xero AccountID (GUID) or an account Code.
const accountRef = (a: string) => (isGuid(a) ? { AccountID: a.trim() } : { Code: a.trim() });

export const xeroAdapter: AccountingAdapter = {
  provider: "xero",
  label: "Xero",
  scopes: SCOPES,
  env() {
    const clientId = Deno.env.get("XERO_CLIENT_ID"), clientSecret = Deno.env.get("XERO_CLIENT_SECRET");
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret, redirectUri: callbackUri() };
  },
  authorizeUrl(e, state) {
    const u = new URL(AUTH);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("client_id", e.clientId);
    u.searchParams.set("redirect_uri", e.redirectUri);
    u.searchParams.set("scope", SCOPES);
    u.searchParams.set("state", state);
    return u.toString();
  },
  exchangeCode(e, code) {
    return tokenCall(e, new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: e.redirectUri }));
  },
  refresh(e, refreshToken) {
    return tokenCall(e, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }));
  },
  async resolveOrg(accessToken): Promise<OrgRef | null> {
    const r = await fetch(CONNECTIONS, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
    if (!r.ok) return null;
    const list = await r.json();
    const org = Array.isArray(list) && list.length ? list[0] : null;
    return org ? { id: org.tenantId, name: org.tenantName } : null;
  },
  async pushInvoice(_e, accessToken, conn, inv: InvoiceInput): Promise<string | null> {
    const payload = {
      Type: "ACCREC", Status: "DRAFT", LineAmountTypes: "Exclusive",
      Contact: { Name: inv.contact_name },
      InvoiceNumber: inv.invoice_number || undefined, Reference: inv.reference || undefined,
      Date: isoDate(inv.issued_date), DueDate: isoDate(inv.due_date),
      LineItems: inv.lines.map((l) => ({
        Description: (l.description || "Service").slice(0, 4000),
        Quantity: Number(l.quantity) || 0, UnitAmount: Number(l.unit_price) || 0,
        AccountCode: l.account_code || "200",
        TaxType: TAXTYPE[normGst(l.gst_treatment)] ?? "EXEMPTOUTPUT",
      })),
    };
    const r = await fetch(`${API}/Invoices`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": conn.external_org_id, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ Invoices: [payload] }),
    });
    if (!r.ok) return null;
    const b = await r.json().catch(() => null);
    return b?.Invoices?.[0]?.InvoiceID ?? null;
  },
  // A customer credit (ACCRECCREDIT) as a draft, so a local credit note is booked as a credit, not a sale
  // (Q73). The local lines are negative; a Xero credit note's amounts are positive.
  async pushCreditNote(_e, accessToken, conn, inv: InvoiceInput): Promise<string | null> {
    const payload = {
      Type: "ACCRECCREDIT", Status: "DRAFT", LineAmountTypes: "Exclusive",
      Contact: { Name: inv.contact_name },
      CreditNoteNumber: inv.invoice_number || undefined, Reference: inv.reference || undefined,
      Date: isoDate(inv.issued_date), DueDate: isoDate(inv.due_date),
      LineItems: inv.lines.map((l) => ({
        Description: (l.description || "Credit").slice(0, 4000),
        Quantity: Math.abs(Number(l.quantity) || 0), UnitAmount: Math.abs(Number(l.unit_price) || 0),
        AccountCode: l.account_code || "200",
        TaxType: TAXTYPE[normGst(l.gst_treatment)] ?? "EXEMPTOUTPUT",
      })),
    };
    const r = await fetch(`${API}/CreditNotes`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": conn.external_org_id, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ CreditNotes: [payload] }),
    });
    if (!r.ok) return null;
    const b = await r.json().catch(() => null);
    return b?.CreditNotes?.[0]?.CreditNoteID ?? null;
  },
  async pullStatuses(_e, accessToken, conn, ids): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const map: Record<string, string> = { PAID: "paid", AUTHORISED: "sent", VOIDED: "cancelled", DELETED: "cancelled" };
    const r = await fetch(`${API}/Invoices?IDs=${encodeURIComponent(ids.join(","))}`, {
      headers: { Authorization: `Bearer ${accessToken}`, "Xero-tenant-id": conn.external_org_id, Accept: "application/json" },
    });
    if (!r.ok) return out;
    const b = await r.json().catch(() => null);
    for (const xi of (b?.Invoices ?? [])) if (map[xi.Status]) out[xi.InvoiceID] = map[xi.Status];
    return out;
  },
  // Payment of what PRTCAS paid, against the (approved) invoice, into the mapped bank account.
  // Xero refuses payments on DRAFT invoices; its error is passed through so the page can say so.
  async postRemittancePayment(_e, accessToken, conn, r: RemittanceInput): Promise<PostResult> {
    const res = await fetch(`${API}/Payments`, {
      method: "PUT", headers: xh(accessToken, conn, r.idempotency_key),
      body: JSON.stringify({ Payments: [{
        Invoice: { InvoiceID: r.invoice_external_id }, Account: accountRef(r.bank_account),
        Date: isoDate(r.date), Amount: round2(r.paid_amount), Reference: `PRTCAS remittance ${r.invoice_number}`.slice(0, 255),
      }] }),
    });
    if (!res.ok) return { ok: false, error: await providerError(res, "Xero payment") };
    const b = await res.json().catch(() => null);
    const id = b?.Payments?.[0]?.PaymentID ?? null;
    return id ? { ok: true, id } : { ok: false, error: "Xero payment: no PaymentID returned" };
  },
  // The retention as an authorised sales credit note coded to the mapped expense account, then
  // allocated to the invoice so it closes at its full value.
  async postRemittanceRetention(_e, accessToken, conn, r: RemittanceInput, existingCreditId): Promise<PostResult> {
    let creditId = existingCreditId ?? null;
    if (!creditId) {
      const res = await fetch(`${API}/CreditNotes`, {
        method: "PUT", headers: xh(accessToken, conn, `${r.idempotency_key}-ret`),
        body: JSON.stringify({ CreditNotes: [{
          Type: "ACCRECCREDIT", Status: "AUTHORISED", LineAmountTypes: "NoTax",
          Contact: { Name: r.contact_name }, Date: isoDate(r.date), Reference: `PRTCAS retention ${r.invoice_number}`.slice(0, 255),
          LineItems: [{ Description: `PRTCAS retention (18%) — ${r.invoice_number}`, Quantity: 1, UnitAmount: round2(r.retention_amount),
                        ...(isGuid(r.retention_account) ? { AccountID: r.retention_account.trim() } : { AccountCode: r.retention_account.trim() }) }],
        }] }),
      });
      if (!res.ok) return { ok: false, error: await providerError(res, "Xero retention credit") };
      creditId = (await res.json().catch(() => null))?.CreditNotes?.[0]?.CreditNoteID ?? null;
      if (!creditId) return { ok: false, error: "Xero retention credit: no CreditNoteID returned" };
    }
    const alloc = await fetch(`${API}/CreditNotes/${creditId}/Allocations`, {
      method: "PUT", headers: xh(accessToken, conn, `${r.idempotency_key}-alloc`),
      body: JSON.stringify({ Allocations: [{ Invoice: { InvoiceID: r.invoice_external_id }, Amount: round2(r.retention_amount), Date: isoDate(r.date) }] }),
    });
    if (!alloc.ok) return { ok: false, id: creditId, error: await providerError(alloc, "Xero retention allocation") };
    return { ok: true, id: creditId };
  },
};
