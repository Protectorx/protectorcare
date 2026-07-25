// QuickBooks Online adapter. OAuth 2.0 (Intuit). Unlike Xero, QBO invoices require a CustomerRef id
// and each line an ItemRef, so we resolve/create the customer and a default "Services" income item.
// STAGED CONFIG the operator must confirm to their QBO chart of accounts: the income account used for
// the default item, and the AU tax code (QBO_TAX_CODE) — flagged, not guessed.
// deno-lint-ignore-file no-explicit-any
import { AccountingAdapter, AccountingEnv, InvoiceInput, OrgRef, Tokens, callbackUri, isoDate, isGstFree } from "./core.ts";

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
};
