// Shared Xero OAuth 2.0 + Accounting API helpers for the edge functions.
// SECURITY: tokens live only in xero_connections (RLS default-deny; service role only). Never log or
// return access/refresh tokens to the browser. Invoices are always pushed as DRAFT — the operator
// reviews and approves them inside Xero; we never auto-authorise a financial document.

// deno-lint-ignore-file no-explicit-any
export const XERO_AUTHORIZE_URL = "https://login.xero.com/identity/connect/authorize";
export const XERO_TOKEN_URL = "https://identity.xero.com/connect/token";
export const XERO_CONNECTIONS_URL = "https://api.xero.com/connections";
export const XERO_API_BASE = "https://api.xero.com/api.xro/2.0";
// offline_access is required to receive a refresh_token.
export const XERO_SCOPES = "openid profile email accounting.transactions accounting.contacts offline_access";

export interface XeroEnv { clientId: string; clientSecret: string; redirectUri: string; }

/** Read Xero app config. redirectUri defaults to this project's own callback function (stable,
 *  domain-independent) so the deferred app domain never blocks the OAuth flow. Returns null (not throw)
 *  when the app isn't configured, so callers can respond with a clean "not configured". */
export function xeroEnv(): XeroEnv | null {
  const clientId = Deno.env.get("XERO_CLIENT_ID");
  const clientSecret = Deno.env.get("XERO_CLIENT_SECRET");
  if (!clientId || !clientSecret) return null;
  const redirectUri = Deno.env.get("XERO_REDIRECT_URI")
    ?? `${Deno.env.get("SUPABASE_URL")}/functions/v1/xero-callback`;
  return { clientId, clientSecret, redirectUri };
}

const basicAuth = (env: XeroEnv) => "Basic " + btoa(`${env.clientId}:${env.clientSecret}`);

export interface XeroTokens { access_token: string; refresh_token: string; expires_in: number; scope?: string; }

/** Exchange an authorization code for tokens. */
export async function exchangeCode(env: XeroEnv, code: string): Promise<XeroTokens> {
  const res = await fetch(XERO_TOKEN_URL, {
    method: "POST",
    headers: { Authorization: basicAuth(env), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: env.redirectUri }),
  });
  if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
  return await res.json();
}

/** Refresh an access token. */
export async function refreshTokens(env: XeroEnv, refreshToken: string): Promise<XeroTokens> {
  const res = await fetch(XERO_TOKEN_URL, {
    method: "POST",
    headers: { Authorization: basicAuth(env), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  if (!res.ok) throw new Error(`token refresh failed: ${res.status}`);
  return await res.json();
}

/** Return a valid access token for the connection, refreshing (and persisting the rotated tokens) if
 *  it expires within 2 minutes. `admin` is a service-role Supabase client. */
export async function getValidAccessToken(admin: any, env: XeroEnv, conn: any): Promise<string> {
  const expMs = conn.token_expires_at ? new Date(conn.token_expires_at).getTime() : 0;
  if (expMs - Date.now() > 120_000 && conn.access_token) return conn.access_token as string;
  const t = await refreshTokens(env, conn.refresh_token);
  await admin.from("xero_connections").update({
    access_token: t.access_token,
    refresh_token: t.refresh_token,       // Xero rotates the refresh token on every refresh
    token_expires_at: new Date(Date.now() + (t.expires_in ?? 1800) * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("id", conn.id);
  return t.access_token;
}

/** Authed call to the Xero Accounting API for a specific org. */
export async function xeroApi(accessToken: string, xeroTenantId: string, path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(`${XERO_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Xero-tenant-id": xeroTenantId,
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

// gst_treatment (platform, free text) -> Xero API TaxType code. NDIS supports are predominantly
// GST-free, so that's the fallback.
const TAXTYPE: Record<string, string> = {
  gstfree: "EXEMPTOUTPUT", gstfreeincome: "EXEMPTOUTPUT", free: "EXEMPTOUTPUT", exempt: "EXEMPTOUTPUT", exemptoutput: "EXEMPTOUTPUT",
  gst: "OUTPUT", gstonincome: "OUTPUT", taxable: "OUTPUT", standard: "OUTPUT", output: "OUTPUT",
  basexcluded: "BASEXCLUDED", excluded: "BASEXCLUDED", none: "BASEXCLUDED",
};
export function xeroTaxTypeCode(gst: string | null | undefined, fallback = "EXEMPTOUTPUT"): string {
  if (!gst) return fallback;
  return TAXTYPE[String(gst).toLowerCase().replace(/[^a-z]/g, "")] ?? fallback;
}

/** Build a Xero ACCREC (sales) invoice payload from a platform invoice + its line items. DRAFT status. */
export function mapInvoiceToXero(inv: any, lines: any[], defaultAccountCode: string): any {
  const iso = (d: string | null) => (d ? String(d).split("T")[0] : undefined);
  return {
    Type: "ACCREC",
    Status: "DRAFT",
    Contact: { Name: inv.contact_name || "Unknown contact" },
    InvoiceNumber: inv.invoice_number || undefined,
    Reference: inv.reference || undefined,
    Date: iso(inv.issued_date),
    DueDate: iso(inv.due_date),
    LineAmountTypes: "Exclusive",
    LineItems: (lines ?? []).map((l) => ({
      Description: (l.description || "Service").slice(0, 4000),
      Quantity: Number(l.quantity) || 0,
      UnitAmount: Number(l.unit_price) || 0,
      AccountCode: l.account_code || defaultAccountCode,
      TaxType: xeroTaxTypeCode(l.gst_treatment),
    })),
  };
}
