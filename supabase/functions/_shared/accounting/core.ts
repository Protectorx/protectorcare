// Provider-agnostic accounting integration core. Adapters (xero / quickbooks / myob) implement this
// interface; the `accounting` edge function (routes connect / sync / disconnect) and the
// accounting-callback function orchestrate the flow against whichever adapter the tenant is using.
// SECURITY: tokens live only in accounting_connections (RLS default-deny, service role only). Never
// log or return tokens. Invoices are pushed as drafts wherever the provider supports it.

// deno-lint-ignore-file no-explicit-any
export interface AccountingEnv { clientId: string; clientSecret: string; redirectUri: string; }
export interface Tokens { access_token: string; refresh_token: string; expires_in: number; scope?: string; }
export interface OrgRef { id: string; name: string; meta?: Record<string, unknown>; }

export interface InvoiceLine { description: string | null; quantity: number | null; unit_price: number | null; gst_treatment: string | null; account_code?: string | null; }
export interface InvoiceInput {
  invoice_number: string | null; reference: string | null;
  issued_date: string | null; due_date: string | null;
  contact_name: string; lines: InvoiceLine[];
}

/** A paid PRTCAS remittance to post against an invoice already in the provider (G6). */
export interface RemittanceInput {
  idempotency_key: string;           // stable per (remittance, provider) — never reused for another remittance
  invoice_external_id: string;       // the invoice to PRTCAS, as the provider knows it
  invoice_number: string;
  contact_name: string;              // PRTCAS
  date: string;                      // YYYY-MM-DD the remittance was paid
  paid_amount: number;               // what PRTCAS paid into the bank
  retention_amount: number;          // what PRTCAS kept (the flat 18%)
  bank_account: string;              // provider account code / id / display id the payment lands in
  retention_account: string;         // provider expense account the retention is coded to
}
/** Outcome of one posting call. `id` may be set on failure when the provider created something
 *  that still needs a follow-up step (e.g. a credit created but not yet applied to the invoice). */
export interface PostResult { ok: boolean; id?: string | null; error?: string }

export interface AccountingAdapter {
  provider: string;                 // xero | quickbooks | myob
  label: string;                    // human name
  scopes: string;
  /** Provider app config from env, or null when not configured (callers respond 503). */
  env(): AccountingEnv | null;
  authorizeUrl(env: AccountingEnv, state: string): string;
  /** Exchange the auth code for tokens. `params` carries the full callback query (e.g. QBO realmId). */
  exchangeCode(env: AccountingEnv, code: string, params: URLSearchParams): Promise<Tokens>;
  refresh(env: AccountingEnv, refreshToken: string): Promise<Tokens>;
  /** Resolve the connected organisation. `params` is the callback query (QBO passes realmId here). */
  resolveOrg(accessToken: string, params: URLSearchParams): Promise<OrgRef | null>;
  /** Create the invoice in the provider (as a draft where supported); return its external id or null. */
  pushInvoice(env: AccountingEnv, accessToken: string, conn: any, inv: InvoiceInput): Promise<string | null>;
  /** Create a credit note in the provider (as a draft where supported); return its external id or null.
   *  `inv.lines` carry the local credit note's negative amounts; each adapter maps them to its provider's
   *  convention (Xero ACCRECCREDIT and the QuickBooks credit memo take positive amounts, MYOB's credit is
   *  a negative service sale). */
  pushCreditNote(env: AccountingEnv, accessToken: string, conn: any, inv: InvoiceInput): Promise<string | null>;
  /** externalId -> local status ('paid'|'sent'|'cancelled') for the given ids. */
  pullStatuses(env: AccountingEnv, accessToken: string, conn: any, externalIds: string[]): Promise<Record<string, string>>;
  /** Post the remittance's paid amount as a payment against its invoice, into the mapped bank account. */
  postRemittancePayment(env: AccountingEnv, accessToken: string, conn: any, r: RemittanceInput): Promise<PostResult>;
  /** Post the retention as a credit coded to the mapped expense account and apply it to the invoice.
   *  `existingCreditId` is a credit created by an earlier attempt that still needs applying. */
  postRemittanceRetention(env: AccountingEnv, accessToken: string, conn: any, r: RemittanceInput, existingCreditId?: string | null): Promise<PostResult>;
}

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isGuid = (s: string | null | undefined) => !!s && GUID.test(s.trim());

/** First human-readable error a provider returned (Xero, QBO and MYOB shapes), trimmed. */
export async function providerError(r: Response, label: string): Promise<string> {
  const b: any = await r.json().catch(() => null);
  const msg =
    b?.Elements?.[0]?.ValidationErrors?.[0]?.Message ??              // Xero
    b?.Message ?? b?.Detail ??                                       // Xero / generic
    b?.Fault?.Error?.[0]?.Detail ?? b?.Fault?.Error?.[0]?.Message ?? // QuickBooks
    b?.Errors?.[0]?.Message ??                                       // MYOB
    null;
  return `${label} ${r.status}${msg ? `: ${String(msg).slice(0, 300)}` : ""}`;
}

/** Shared redirect URI for every provider — the accounting-callback function (stable, domain-independent). */
export function callbackUri(): string {
  return Deno.env.get("ACCOUNTING_REDIRECT_URI") ?? `${Deno.env.get("SUPABASE_URL")}/functions/v1/accounting-callback`;
}

/** Return a valid access token for a connection, refreshing + persisting rotated tokens if near expiry. */
export async function getValidAccessToken(admin: any, adapter: AccountingAdapter, env: AccountingEnv, conn: any): Promise<string> {
  const expMs = conn.token_expires_at ? new Date(conn.token_expires_at).getTime() : 0;
  if (expMs - Date.now() > 120_000 && conn.access_token) return conn.access_token as string;
  const t = await adapter.refresh(env, conn.refresh_token);
  await admin.from("accounting_connections").update({
    access_token: t.access_token,
    refresh_token: t.refresh_token ?? conn.refresh_token,
    token_expires_at: new Date(Date.now() + (t.expires_in ?? 1800) * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("id", conn.id);
  return t.access_token;
}

export const isoDate = (d: string | null | undefined) => (d ? String(d).split("T")[0] : undefined);
export const normGst = (g: string | null | undefined) => (g ? String(g).toLowerCase().replace(/[^a-z]/g, "") : "");
export const isGstFree = (g: string | null | undefined) => { const k = normGst(g); return !k || k.includes("free") || k.includes("exempt") || k.includes("excluded") || k === "none"; };
