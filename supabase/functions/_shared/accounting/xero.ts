// Xero adapter. OAuth 2.0; invoices pushed as ACCREC DRAFT; contacts matched by name.
// deno-lint-ignore-file no-explicit-any
import { AccountingAdapter, AccountingEnv, InvoiceInput, OrgRef, Tokens, callbackUri, isoDate, normGst } from "./core.ts";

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
};
