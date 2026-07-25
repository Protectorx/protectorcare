// Provider-agnostic accounting integration core. Adapters (xero / quickbooks / myob) implement this
// interface; the accounting-* edge functions orchestrate connect / callback / sync / disconnect
// against whichever adapter the tenant is using.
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
  /** externalId -> local status ('paid'|'sent'|'cancelled') for the given ids. */
  pullStatuses(env: AccountingEnv, accessToken: string, conn: any, externalIds: string[]): Promise<Record<string, string>>;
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
