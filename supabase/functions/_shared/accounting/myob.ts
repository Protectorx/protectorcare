// MYOB AccountRight Live adapter. OAuth 2.0; company files are addressed by GUID URI with version
// headers. Uses Service invoices (description-based) to avoid item refs; resolves the customer + a
// default income account. STAGED CONFIG the operator confirms: MYOB_CF_TOKEN (base64 file
// user:pass) if the company file is credentialed, and the income account allocation.
// deno-lint-ignore-file no-explicit-any
import { AccountingAdapter, AccountingEnv, InvoiceInput, OrgRef, PostResult, RemittanceInput, Tokens, callbackUri, isGuid, isoDate, providerError, round2 } from "./core.ts";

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

/** Account UID from what the subcontractor mapped: a UID, or the account's display id (e.g. 1-1110). */
async function resolveAccount(e: AccountingEnv, accessToken: string, uri: string, ref: string): Promise<string | null> {
  const v = ref.trim();
  if (isGuid(v)) return v;
  const r = await fetch(`${uri}/GeneralLedger/Account?$filter=${encodeURIComponent(`DisplayID eq '${esc(v)}'`)}`, { headers: headers(e, accessToken) });
  if (!r.ok) return null;
  return (await r.json().catch(() => null))?.Items?.[0]?.UID ?? null;
}
async function invoiceCustomer(e: AccountingEnv, accessToken: string, uri: string, invoiceUid: string): Promise<string | null> {
  const r = await fetch(`${uri}/Sale/Invoice/Service/${invoiceUid}`, { headers: headers(e, accessToken) });
  if (!r.ok) return null;
  return (await r.json().catch(() => null))?.Customer?.UID ?? null;
}
/** MYOB has no idempotency header: an earlier attempt is found by the key we wrote into its memo. */
async function findByMemo(e: AccountingEnv, accessToken: string, uri: string, path: string, memoField: string, key: string): Promise<string | null> {
  const r = await fetch(`${uri}${path}?$filter=${encodeURIComponent(`${memoField} eq '${esc(key)}'`)}&$top=1`, { headers: headers(e, accessToken) });
  if (!r.ok) return null;
  return (await r.json().catch(() => null))?.Items?.[0]?.UID ?? null;
}
const uidFromLocation = (r: Response) => { const loc = r.headers.get("Location"); return loc ? loc.split("/").pop() ?? null : null; };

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
  // A customer credit: MYOB has no credit-note document here, so the credit is a negative service sale
  // (as for the retention), and the local credit note's negative lines pass through as-is (Q73).
  async pushCreditNote(e, accessToken, conn, inv: InvoiceInput): Promise<string | null> {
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
        Description: (l.description || "Credit").slice(0, 255),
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
  // Customer payment of what PRTCAS paid, applied to the invoice, into the mapped bank account.
  async postRemittancePayment(e, accessToken, conn, r: RemittanceInput): Promise<PostResult> {
    const uri = cfUri(conn);
    const prior = await findByMemo(e, accessToken, uri, "/Sale/CustomerPayment", "Memo", r.idempotency_key);
    if (prior) return { ok: true, id: prior };
    const [customerUID, bankUID] = await Promise.all([
      invoiceCustomer(e, accessToken, uri, r.invoice_external_id),
      resolveAccount(e, accessToken, uri, r.bank_account),
    ]);
    if (!customerUID) return { ok: false, error: `MYOB: invoice ${r.invoice_number} not found` };
    if (!bankUID) return { ok: false, error: `MYOB: bank account "${r.bank_account}" not found` };
    const amt = round2(r.paid_amount);
    const res = await fetch(`${uri}/Sale/CustomerPayment`, { method: "POST", headers: headers(e, accessToken), body: JSON.stringify({
      DepositTo: "Account", Account: { UID: bankUID }, Customer: { UID: customerUID }, Date: isoDate(r.date),
      AmountReceived: amt, Memo: r.idempotency_key,
      Invoices: [{ UID: r.invoice_external_id, AmountApplied: amt, Type: "Invoice" }],
    }) });
    if (!res.ok && res.status !== 201) return { ok: false, error: await providerError(res, "MYOB payment") };
    const id = uidFromLocation(res);
    return id ? { ok: true, id } : { ok: false, error: "MYOB payment: no UID returned" };
  },
  // The retention as a negative service sale (a credit) coded to the mapped expense account,
  // settled against the invoice.
  async postRemittanceRetention(e, accessToken, conn, r: RemittanceInput, existingCreditId): Promise<PostResult> {
    const uri = cfUri(conn);
    const customerUID = await invoiceCustomer(e, accessToken, uri, r.invoice_external_id);
    if (!customerUID) return { ok: false, id: existingCreditId ?? null, error: `MYOB: invoice ${r.invoice_number} not found` };
    const amt = round2(r.retention_amount);
    const memo = `${r.idempotency_key}-ret`;
    let creditId = existingCreditId ?? await findByMemo(e, accessToken, uri, "/Sale/Invoice/Service", "JournalMemo", memo);
    if (!creditId) {
      const accUID = await resolveAccount(e, accessToken, uri, r.retention_account);
      if (!accUID) return { ok: false, error: `MYOB: retention account "${r.retention_account}" not found` };
      const c = await fetch(`${uri}/Sale/Invoice/Service`, { method: "POST", headers: headers(e, accessToken), body: JSON.stringify({
        Customer: { UID: customerUID }, Date: isoDate(r.date), JournalMemo: memo, Status: "Open",
        Lines: [{ Type: "Transaction", Description: `PRTCAS retention (18%) — ${r.invoice_number}`, Total: -amt, Account: { UID: accUID } }],
      }) });
      if (!c.ok && c.status !== 201) return { ok: false, error: await providerError(c, "MYOB retention credit") };
      creditId = uidFromLocation(c);
      if (!creditId) return { ok: false, error: "MYOB retention credit: no UID returned" };
    }
    const settle = await fetch(`${uri}/Sale/CreditSettlement`, { method: "POST", headers: headers(e, accessToken), body: JSON.stringify({
      Customer: { UID: customerUID }, CreditFromInvoice: { UID: creditId }, Date: isoDate(r.date), Memo: `${r.idempotency_key}-settle`,
      Lines: [{ Sale: { UID: r.invoice_external_id }, AmountApplied: amt, Type: "Invoice" }],
    }) });
    if (!settle.ok && settle.status !== 201) return { ok: false, id: creditId, error: await providerError(settle, "MYOB retention settlement") };
    return { ok: true, id: creditId };
  },
};
