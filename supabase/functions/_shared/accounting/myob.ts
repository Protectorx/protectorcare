// MYOB AccountRight Live adapter. OAuth 2.0; company files are addressed by GUID URI with version
// headers. Uses Service invoices (description-based) to avoid item refs; resolves the customer + a
// default income account. STAGED CONFIG the operator confirms: MYOB_CF_TOKEN (base64 file
// user:pass) if the company file is credentialed, and the income account allocation.
// deno-lint-ignore-file no-explicit-any
import { AccountingAdapter, AccountingEnv, InvoiceInput, OrgRef, Tokens, callbackUri, isoDate } from "./core.ts";

const AUTH = "https://secure.myob.com/oauth2/account/authorize";
const TOKEN = "https://secure.myob.com/oauth2/v1/authorize";
const BASE = "https://api.myob.com/accountright";
const SCOPES = "CompanyFile offline_access";

function headers(e: AccountingEnv, accessToken: string): Record<string, string> {
  const h: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "x-myobapi-key": e.clientId,
    "x-myobapi-version": "v2",
    Accept: "application/json", "Content-Type": "application/json",
  };
  const cf = Deno.env.get("MYOB_CF_TOKEN");
  if (cf) h["x-myobapi-cftoken"] = cf;
  return h;
}
async function tokenCall(e: AccountingEnv, extra: Record<string, string>): Promise<Tokens> {
  const body = new URLSearchParams({ client_id: e.clientId, client_secret: e.clientSecret, ...extra });
  const r = await fetch(TOKEN, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  if (!r.ok) throw new Error(`myob token ${r.status}`);
  return await r.json();
}
const cfUri = (conn: any) => (conn.provider_meta?.uri as string) || `${BASE}/${conn.external_org_id}`;
const esc = (s: string) => s.replace(/'/g, "''");

async function resolveCustomer(e: AccountingEnv, accessToken: string, uri: string, name: string): Promise<string | null> {
  const q = await fetch(`${uri}/Contact/Customer?$filter=${encodeURIComponent(`CompanyName eq '${esc(name)}'`)}`, { headers: headers(e, accessToken) });
  if (q.ok) { const uid = (await q.json().catch(() => null))?.Items?.[0]?.UID; if (uid) return uid; }
  const c = await fetch(`${uri}/Contact/Customer`, { method: "POST", headers: headers(e, accessToken), body: JSON.stringify({ CompanyName: name.slice(0, 100), IsIndividual: false, IsActive: true }) });
  if (!c.ok && c.status !== 201) return null;
  // MYOB returns the new resource URI in the Location header (…/<UID>).
  const loc = c.headers.get("Location");
  return loc ? loc.split("/").pop() ?? null : null;
}
async function resolveIncomeAccount(e: AccountingEnv, accessToken: string, uri: string): Promise<string | null> {
  const r = await fetch(`${uri}/GeneralLedger/Account?$filter=${encodeURIComponent("Classification eq 'Income'")}&$top=1`, { headers: headers(e, accessToken) });
  if (!r.ok) return null;
  return (await r.json().catch(() => null))?.Items?.[0]?.UID ?? null;
}

export const myobAdapter: AccountingAdapter = {
  provider: "myob",
  label: "MYOB",
  scopes: SCOPES,
  env() {
    const clientId = Deno.env.get("MYOB_CLIENT_ID"), clientSecret = Deno.env.get("MYOB_CLIENT_SECRET");
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret, redirectUri: callbackUri() };
  },
  authorizeUrl(e, state) {
    const u = new URL(AUTH);
    u.searchParams.set("client_id", e.clientId);
    u.searchParams.set("redirect_uri", e.redirectUri);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("scope", SCOPES);
    u.searchParams.set("state", state);
    return u.toString();
  },
  exchangeCode(e, code) {
    return tokenCall(e, { grant_type: "authorization_code", code, redirect_uri: e.redirectUri });
  },
  refresh(e, refreshToken) {
    return tokenCall(e, { grant_type: "refresh_token", refresh_token: refreshToken });
  },
  async resolveOrg(accessToken, _params): Promise<OrgRef | null> {
    const r = await fetch(`${BASE}/`, { headers: { Authorization: `Bearer ${accessToken}`, "x-myobapi-key": Deno.env.get("MYOB_CLIENT_ID") ?? "", "x-myobapi-version": "v2", Accept: "application/json" } });
    if (!r.ok) return null;
    const files = await r.json().catch(() => null);
    const f = Array.isArray(files) && files.length ? files[0] : null;
    return f ? { id: f.Id, name: f.Name, meta: { uri: f.Uri } } : null;
  },
  async pushInvoice(e, accessToken, conn, inv: InvoiceInput): Promise<string | null> {
    const uri = cfUri(conn);
    const [customerUID, incomeUID] = await Promise.all([
      resolveCustomer(e, accessToken, uri, inv.contact_name),
      resolveIncomeAccount(e, accessToken, uri),
    ]);
    if (!customerUID || !incomeUID) return null;
    const payload = {
      Customer: { UID: customerUID },
      Number: inv.invoice_number || undefined,
      Date: isoDate(inv.issued_date),
      CustomerPurchaseOrderNumber: inv.reference || undefined,
      Status: "Open",
      Lines: inv.lines.map((l) => ({
        Type: "Transaction",
        Description: (l.description || "Service").slice(0, 255),
        Total: Math.round((Number(l.quantity) || 0) * (Number(l.unit_price) || 0) * 100) / 100,
        Account: { UID: incomeUID },
      })),
    };
    const r = await fetch(`${uri}/Sale/Invoice/Service`, { method: "POST", headers: headers(e, accessToken), body: JSON.stringify(payload) });
    if (!r.ok && r.status !== 201) return null;
    const loc = r.headers.get("Location");
    return loc ? loc.split("/").pop() ?? null : null;
  },
  async pullStatuses(e, accessToken, conn, ids): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const uri = cfUri(conn);
    for (const id of ids) {
      const r = await fetch(`${uri}/Sale/Invoice/Service/${id}`, { headers: headers(e, accessToken) });
      if (!r.ok) continue;
      const iv = await r.json().catch(() => null);
      if (iv && (iv.Status === "Closed" || Number(iv.BalanceDueAmount) === 0)) out[id] = "paid";
    }
    return out;
  },
};
