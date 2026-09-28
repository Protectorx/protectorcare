// Twilio helpers shared by send-sms and twilio-sms-webhook. Pure (Web Crypto only) so vitest can
// exercise the signature algorithm.

/** Australian numbers to E.164 (+61…); other input only has separators stripped. Mirrors public.normalize_au_phone. */
export function normalizeAuPhone(raw: string): string {
  const d = String(raw ?? "").replace(/[^0-9+]/g, "");
  if (!d) return "";
  if (d.startsWith("+")) return d;
  if (/^0\d{9}$/.test(d)) return `+61${d.slice(1)}`;
  if (/^61\d{9}$/.test(d)) return `+${d}`;
  return d;
}

/**
 * X-Twilio-Signature: base64(HMAC-SHA1(authToken, url + concat(sorted(key + value)))).
 * `url` must be the exact public URL Twilio requested (scheme, host, path and query string).
 * Repeated keys are included once per value, in value order, as Twilio does.
 */
export async function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Array<[string, string]>,
): Promise<string> {
  const sorted = [...params].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const data = url + sorted.map(([k, v]) => k + v).join("");
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(authToken), { name: "HMAC", hash: "SHA-1" }, false, ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  let bin = "";
  for (const b of sig) bin += String.fromCharCode(b);
  return btoa(bin);
}

function timingSafeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyTwilioSignature(
  authToken: string,
  url: string,
  params: Array<[string, string]>,
  signature: string | null,
): Promise<boolean> {
  if (!authToken || !signature) return false;
  const expected = await computeTwilioSignature(authToken, url, params);
  return timingSafeEqual(expected, signature.trim());
}

const OPT_OUT = new Set(["STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT"]);
const OPT_IN = new Set(["START", "UNSTOP", "YES"]);

/** Classify an inbound SMS body as an opt-out / opt-in keyword (whole message, case-insensitive). */
export function classifyOptKeyword(body: string): "opt_out" | "opt_in" | null {
  const w = String(body ?? "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (OPT_OUT.has(w)) return "opt_out";
  if (OPT_IN.has(w)) return "opt_in";
  return null;
}
