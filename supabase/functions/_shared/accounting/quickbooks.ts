// QuickBooks Online adapter. OAuth 2.0 (Intuit). Unlike Xero, QBO invoices require a CustomerRef id
// and each line an ItemRef, so we resolve/create the customer and a default "Services" income item.
// STAGED CONFIG the operator must confirm to their QBO chart of accounts: the income account used for
// the default item, and the AU tax code (QBO_TAX_CODE) — flagged, not guessed.
// deno-lint-ignore-file no-explicit-any
import { AccountingAdapter, AccountingEnv, InvoiceInput, OrgRef, PostResult, RemittanceInput, Tokens, callbackUri, isoDate, isGstFree, providerError, round2 } from "./core.ts";

const AUTH = "https://appcenter.intuit.com/connect/oauth2";
const TOKEN = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const SCOPES = "com.intuit.quickbooks.accounting";
const apiBase = () => Deno.env.get("QBO_API_BASE") ?? "https://quickbooks.api.intuit.com";
const MINOR = "70";

const basic = (e: AccountingEnv) => "Basic " + btoa(`${e.clientId}:${e.clientSecret}`);
async function tokenCall(e: AccountingEnv, body: URLSearchParams): Promise<Tokens> {
  const r = await fetch(TOKEN, { method: "POST", headers: { Authorization: basic(e), Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" }, body });
  if (!r.ok) throw new Error(`qbo token ${r.status}`);
  return await r.json();
}
async function qapi(accessToken: string, realmId: string, path: string, init: RequestInit = {}): Promise<Response> {
  const sep = path.includes("?") ? "&" : "?";
  return await fetch(`${apiBase()}/v3/company/${realmId}${path}${sep}minorversion=${MINOR}`, {
    ...init, headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
}
const esc = (s: string) => s.replace(/'/g, "\\'");

/** Resolve a customer id by display name; create if missing. */
async function resolveCustomer(accessToken: string, realmId: string, name: string): Promise<string | null> {
  const q = await qapi(accessToken, realmId, `/query?query=${encodeURIComponent(`select Id from Customer where DisplayName = '${esc(name)}'`)}`);
  if (q.ok) { const b = await q.json().catch(() => null); const id = b?.QueryResponse?.Customer?.[0]?.Id; if (id) return id; }
  const c = await qapi(accessToken, realmId, "/customer", { method: "POST", body: JSON.stringify({ DisplayName: name.slice(0, 100) }) });
  if (!c.ok) return null;
  return (await c.json().catch(() => null))?.Customer?.Id ?? null;
}

/** Resolve a default Service item id; create one against an income account if missing. */
async function resolveItem(accessToken: string, realmId: string): Promise<string | null> {
  const q = await qapi(accessToken, realmId, `/query?query=${encodeURIComponent("select Id from Item where Name = 'Services'")}`);
  if (q.ok) { const id = (await q.json().catch(() => null))?.QueryResponse?.Item?.[0]?.Id; if (id) return id; }
  const acc = await qapi(accessToken, realmId, `/query?query=${encodeURIComponent("select Id from Account where AccountType = 'Income' maxresults 1")}`);
  const incomeId = acc.ok ? (await acc.json().catch(() => null))?.QueryResponse?.Account?.[0]?.Id : null;
  if (!incomeId) return null;
  const c = await qapi(accessToken, realmId, "/item", { method: "POST", body: JSON.stringify({ Name: "Services", Type: "Service", IncomeAccountRef: { value: incomeId } }) });
  if (!c.ok) return null;
  return (await c.json().catch(() => null))?.Item?.Id ?? null;
}

/** The account's QBO Id from what the subcontractor mapped: an account number (AcctNum), a name, or the Id itself. */
async function resolveAccount(accessToken: string, realmId: string, ref: string): Promise<string | null> {
  const v = ref.trim();
  for (const field of ["AcctNum", "Name"]) {
    const q = await qapi(accessToken, realmId, `/query?query=${encodeURIComponent(`select Id from Account where ${field} = '${esc(v)}'`)}`);
    if (q.ok) { const id = (await q.json().catch(() => null))?.QueryResponse?.Account?.[0]?.Id; if (id) return id; }
  }
  if (/^\d+$/.test(v)) {
    const r = await qapi(accessToken, realmId, `/account/${v}`);
    if (r.ok) return (await r.json().catch(() => null))?.Account?.Id ?? null;
  }
  return null;
}
/** The invoice's customer (PRTCAS) as QBO recorded it. */
async function invoiceCustomer(accessToken: string, realmId: string, invoiceId: string): Promise<string | null> {
  const r = await qapi(accessToken, realmId, `/invoice/${invoiceId}`);
  if (!r.ok) return null;
  return (await r.json().catch(() => null))?.Invoice?.CustomerRef?.value ?? null;
}
/** A "PRTCAS retention" service item whose account is the mapped expense account. */
async function resolveRetentionItem(accessToken: string, realmId: string, accountId: string): Promise<{ id: string | null; error?: string }> {
  const q = await qapi(accessToken, realmId, `/query?query=${encodeURIComponent("select Id from Item where Name = 'PRTCAS retention'")}`);
  if (q.ok) { const id = (await q.json().catch(() => null))?.QueryResponse?.Item?.[0]?.Id; if (id) return { id }; }
  const c = await qapi(accessToken, realmId, "/item", { method: "POST", body: JSON.stringify({ Name: "PRTCAS retention", Type: "Service", IncomeAccountRef: { value: accountId } }) });
  if (!c.ok) return { id: null, error: await providerError(c, "QuickBooks retention item") };
  return { id: (await c.json().catch(() => null))?.Item?.Id ?? null };
}
const withRequestId = (path: string, key: string) => `${path}${path.includes("?") ? "&" : "?"}requestid=${encodeURIComponent(key.slice(0, 50))}`;

export const quickbooksAdapter: AccountingAdapter = {
  provider: "quickbooks",
  label: "QuickBooks Online",
  scopes: SCOPES,
  env() {
    const clientId = Deno.env.get("QBO_CLIENT_ID"), clientSecret = Deno.env.get("QBO_CLIENT_SECRET");
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret, redirectUri: callbackUri() };
  },
  authorizeUrl(e, state) {
    const u = new URL(AUTH);
    u.searchParams.set("client_id", e.clientId);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", SCOPES);
    u.searchParams.set("redirect_uri", e.redirectUri);
    u.searchParams.set("state", state);
    return u.toString();
  },
  exchangeCode(e, code) {
    return tokenCall(e, new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: e.redirectUri }));
  },
  refresh(e, refreshToken) {
    return tokenCall(e, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }));
  },
  async resolveOrg(accessToken, params): Promise<OrgRef | null> {
    // QBO returns the company (realm) id as a callback query param.
    const realmId = params.get("realmId");
    if (!realmId) return null;
    let name = "QuickBooks company";
    const r = await qapi(accessToken, realmId, `/companyinfo/${realmId}`);
    if (r.ok) name = (await r.json().catch(() => null))?.CompanyInfo?.CompanyName ?? name;
    return { id: realmId, name };
  },
  async pushInvoice(env, accessToken, conn, inv: InvoiceInput): Promise<string | null> {
    const realmId = conn.external_org_id;
    const customerId = await resolveCustomer(accessToken, realmId, inv.contact_name);
    const itemId = await resolveItem(accessToken, realmId);
    if (!customerId || !itemId) return null;
    const taxCode = Deno.env.get("QBO_TAX_CODE"); // operator's AU tax code, if configured
    const line = inv.lines.map((l) => {
      const qty = Number(l.quantity) || 0, unit = Number(l.unit_price) || 0;
      return {
        DetailType: "SalesItemLineDetail", Amount: Math.round(qty * unit * 100) / 100,
        Description: (l.description || "Service").slice(0, 4000),
        SalesItemLineDetail: {
          ItemRef: { value: itemId }, Qty: qty, UnitPrice: unit,
          ...(taxCode ? { TaxCodeRef: { value: taxCode } } : { TaxCodeRef: { value: isGstFree(l.gst_treatment) ? "NON" : "TAX" } }),
        },
      };
    });
    const payload: any = {
      CustomerRef: { value: customerId },
      DocNumber: (inv.invoice_number || "").slice(0, 21) || undefined,
      TxnDate: isoDate(inv.issued_date), DueDate: isoDate(inv.due_date),
      GlobalTaxCalculation: "TaxExcluded", Line: line,
    };
    const r = await qapi(accessToken, realmId, "/invoice", { method: "POST", body: JSON.stringify(payload) });
    if (!r.ok) return null;
    return (await r.json().catch(() => null))?.Invoice?.Id ?? null;
  },
  // A customer credit memo, so a local credit note is booked as a credit, not a sale (Q73). The local
  // lines are negative; a QuickBooks credit memo's amounts are positive.
  async pushCreditNote(env, accessToken, conn, inv: InvoiceInput): Promise<string | null> {
    const realmId = conn.external_org_id;
    const customerId = await resolveCustomer(accessToken, realmId, inv.contact_name);
    const itemId = await resolveItem(accessToken, realmId);
    if (!customerId || !itemId) return null;
    const taxCode = Deno.env.get("QBO_TAX_CODE"); // operator's AU tax code, if configured
    const line = inv.lines.map((l) => {
      const qty = Math.abs(Number(l.quantity) || 0), unit = Math.abs(Number(l.unit_price) || 0);
      return {
        DetailType: "SalesItemLineDetail", Amount: Math.round(qty * unit * 100) / 100,
        Description: (l.description || "Credit").slice(0, 4000),
        SalesItemLineDetail: {
          ItemRef: { value: itemId }, Qty: qty, UnitPrice: unit,
          ...(taxCode ? { TaxCodeRef: { value: taxCode } } : { TaxCodeRef: { value: isGstFree(l.gst_treatment) ? "NON" : "TAX" } }),
        },
      };
    });
    const payload: any = {
      CustomerRef: { value: customerId },
      DocNumber: (inv.invoice_number || "").slice(0, 21) || undefined,
      TxnDate: isoDate(inv.issued_date),
      GlobalTaxCalculation: "TaxExcluded", Line: line,
    };
    const r = await qapi(accessToken, realmId, "/creditmemo", { method: "POST", body: JSON.stringify(payload) });
    if (!r.ok) return null;
    return (await r.json().catch(() => null))?.CreditMemo?.Id ?? null;
  },
  async pullStatuses(_env, accessToken, conn, ids): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const realmId = conn.external_org_id;
    for (const id of ids) {
      const r = await qapi(accessToken, realmId, `/invoice/${id}`);
      if (!r.ok) continue;
      const iv = (await r.json().catch(() => null))?.Invoice;
      if (!iv) continue;
      if (Number(iv.Balance) === 0 && Number(iv.TotalAmt) > 0) out[id] = "paid";
    }
    return out;
  },
  // Payment of what PRTCAS paid, linked to the invoice, deposited to the mapped bank account.
  // `requestid` makes QuickBooks return the original result if the same request is replayed.
  async postRemittancePayment(_env, accessToken, conn, r: RemittanceInput): Promise<PostResult> {
    const realmId = conn.external_org_id;
    const [customerId, bankId] = await Promise.all([
      invoiceCustomer(accessToken, realmId, r.invoice_external_id),
      resolveAccount(accessToken, realmId, r.bank_account),
    ]);
    if (!customerId) return { ok: false, error: `QuickBooks: invoice ${r.invoice_number} not found` };
    if (!bankId) return { ok: false, error: `QuickBooks: bank account "${r.bank_account}" not found` };
    const amt = round2(r.paid_amount);
    const res = await qapi(accessToken, realmId, withRequestId("/payment", r.idempotency_key), { method: "POST", body: JSON.stringify({
      CustomerRef: { value: customerId }, TotalAmt: amt, TxnDate: isoDate(r.date), DepositToAccountRef: { value: bankId },
      PaymentRefNum: `PRTCAS ${r.invoice_number}`.slice(0, 21),
      Line: [{ Amount: amt, LinkedTxn: [{ TxnId: r.invoice_external_id, TxnType: "Invoice" }] }],
    }) });
    if (!res.ok) return { ok: false, error: await providerError(res, "QuickBooks payment") };
    const id = (await res.json().catch(() => null))?.Payment?.Id ?? null;
    return id ? { ok: true, id } : { ok: false, error: "QuickBooks payment: no Id returned" };
  },
  // The retention as a credit memo on the "PRTCAS retention" item (coded to the mapped expense
  // account), applied to the invoice by a zero-total payment linking both.
  async postRemittanceRetention(_env, accessToken, conn, r: RemittanceInput, existingCreditId): Promise<PostResult> {
    const realmId = conn.external_org_id;
    const customerId = await invoiceCustomer(accessToken, realmId, r.invoice_external_id);
    if (!customerId) return { ok: false, id: existingCreditId ?? null, error: `QuickBooks: invoice ${r.invoice_number} not found` };
    const amt = round2(r.retention_amount);
    let creditId = existingCreditId ?? null;
    if (!creditId) {
      const accountId = await resolveAccount(accessToken, realmId, r.retention_account);
      if (!accountId) return { ok: false, error: `QuickBooks: retention account "${r.retention_account}" not found` };
      const item = await resolveRetentionItem(accessToken, realmId, accountId);
      if (!item.id) return { ok: false, error: item.error ?? "QuickBooks: could not set up the retention item" };
      const cm = await qapi(accessToken, realmId, withRequestId("/creditmemo", `${r.idempotency_key}-ret`), { method: "POST", body: JSON.stringify({
        CustomerRef: { value: customerId }, TxnDate: isoDate(r.date), DocNumber: `RET-${r.invoice_number}`.slice(0, 21),
        Line: [{ DetailType: "SalesItemLineDetail", Amount: amt, Description: `PRTCAS retention (18%) — ${r.invoice_number}`,
                 SalesItemLineDetail: { ItemRef: { value: item.id }, Qty: 1, UnitPrice: amt, TaxCodeRef: { value: "NON" } } }],
      }) });
      if (!cm.ok) return { ok: false, error: await providerError(cm, "QuickBooks retention credit") };
      creditId = (await cm.json().catch(() => null))?.CreditMemo?.Id ?? null;
      if (!creditId) return { ok: false, error: "QuickBooks retention credit: no Id returned" };
    }
    const apply = await qapi(accessToken, realmId, withRequestId("/payment", `${r.idempotency_key}-apply`), { method: "POST", body: JSON.stringify({
      CustomerRef: { value: customerId }, TotalAmt: 0, TxnDate: isoDate(r.date),
      Line: [
        { Amount: amt, LinkedTxn: [{ TxnId: r.invoice_external_id, TxnType: "Invoice" }] },
        { Amount: amt, LinkedTxn: [{ TxnId: creditId, TxnType: "CreditMemo" }] },
      ],
    }) });
    if (!apply.ok) return { ok: false, id: creditId, error: await providerError(apply, "QuickBooks retention apply") };
    return { ok: true, id: creditId };
  },
};
