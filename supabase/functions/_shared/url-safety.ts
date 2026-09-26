// Outbound-URL safety for tenant-configured webhooks (SSRF guard).
//
// Pure module (no Deno globals at import time) so the web app and vitest can use the same rules:
//   - checkWebhookUrl(): syntactic check — https only, no credentials, no localhost / internal names,
//     no private, loopback, link-local, CGNAT, multicast or cloud-metadata IP literals (IPv4 and IPv6,
//     including IPv4-mapped / NAT64 / 6to4 forms). The WHATWG URL parser already canonicalises
//     dotless / hex / octal IPv4 forms (2130706433, 0x7f.1) to dotted quads, so those are caught too.
//   - checkResolvedAddresses(): run AFTER DNS resolution, so a public name that points at a private
//     address is refused as well.
// Callers must also fetch with redirect: "manual" and treat any 3xx as a failure — a safe URL can
// redirect to an unsafe one.

export type UrlCheck =
  | { ok: true; url: URL; reason?: undefined }
  | { ok: false; reason: string; url?: undefined };

const V4_BLOCKS: Array<[string, number, string]> = [
  ["0.0.0.0", 8, "this-network"],
  ["10.0.0.0", 8, "private"],
  ["100.64.0.0", 10, "carrier-grade NAT"],
  ["127.0.0.0", 8, "loopback"],
  ["169.254.0.0", 16, "link-local / cloud metadata"],
  ["172.16.0.0", 12, "private"],
  ["192.0.0.0", 24, "IETF protocol assignments"],
  ["192.0.2.0", 24, "documentation"],
  ["192.168.0.0", 16, "private"],
  ["198.18.0.0", 15, "benchmarking"],
  ["198.51.100.0", 24, "documentation"],
  ["203.0.113.0", 24, "documentation"],
  ["224.0.0.0", 4, "multicast"],
  ["240.0.0.0", 4, "reserved"],
];

function v4ToInt(ip: string): number | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

/** Reason the IPv4 address is not publicly routable, or null when it is public. */
export function blockedIpv4Reason(ip: string): string | null {
  const n = v4ToInt(ip);
  if (n === null) return "malformed IPv4 address";
  for (const [base, bits, label] of V4_BLOCKS) {
    const b = v4ToInt(base)!;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    if (((n & mask) >>> 0) === ((b & mask) >>> 0)) return label;
  }
  return null;
}

/** Expand an IPv6 address (no brackets, optional embedded IPv4 tail) to 8 hextets, or null. */
export function parseIpv6(input: string): number[] | null {
  let s = input.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!/^[0-9a-f:.]+$/.test(s)) return null;
  let tail: number[] = [];
  const lastColon = s.lastIndexOf(":");
  if (s.slice(lastColon + 1).includes(".")) {
    const n = v4ToInt(s.slice(lastColon + 1));
    if (n === null) return null;
    tail = [(n >>> 16) & 0xffff, n & 0xffff];
    s = s.slice(0, lastColon + 1) + "0:0";
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && fill < 1) return null;
  const all = [...head, ...(halves.length === 2 ? Array(fill).fill("0") : []), ...rest];
  const out: number[] = [];
  for (const h of all) {
    if (!/^[0-9a-f]{1,4}$/.test(h)) return null;
    out.push(parseInt(h, 16));
  }
  if (out.length !== 8) return null;
  if (tail.length) { out[6] = tail[0]; out[7] = tail[1]; }
  return out;
}

/** Reason the IPv6 address is not publicly routable, or null when it is public. */
export function blockedIpv6Reason(ip: string): string | null {
  const h = parseIpv6(ip.replace(/^\[|\]$/g, ""));
  if (!h) return "malformed IPv6 address";
  const embeddedV4 = (a: number, b: number) => `${a >>> 8}.${a & 0xff}.${b >>> 8}.${b & 0xff}`;
  if (h.every((x) => x === 0)) return "unspecified";
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return "loopback";
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0)) {
    return blockedIpv4Reason(embeddedV4(h[6], h[7])) ?? (h[5] === 0 ? "IPv4-compatible" : null);
  }
  // NAT64 64:ff9b::/96
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) {
    return blockedIpv4Reason(embeddedV4(h[6], h[7]));
  }
  // 6to4 2002::/16 embeds an IPv4 address in hextets 1-2.
  if (h[0] === 0x2002) {
    const r = blockedIpv4Reason(embeddedV4(h[1], h[2]));
    if (r) return `6to4 ${r}`;
  }
  if ((h[0] & 0xfe00) === 0xfc00) return "unique-local";
  if ((h[0] & 0xffc0) === 0xfe80) return "link-local";
  if ((h[0] & 0xffc0) === 0xfec0) return "site-local";
  if ((h[0] & 0xff00) === 0xff00) return "multicast";
  if (h[0] === 0x2001 && h[1] === 0x0db8) return "documentation";
  if (h[0] === 0x0100 && h.slice(1, 4).every((x) => x === 0)) return "discard-only";
  return null;
}

/** Reason an IP literal (v4 or v6) is blocked, or null when it is a public address. */
export function blockedIpReason(ip: string): string | null {
  return ip.includes(":") ? blockedIpv6Reason(ip) : blockedIpv4Reason(ip);
}

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet", ".corp"];

export function checkWebhookUrl(raw: string): UrlCheck {
  const input = (raw ?? "").trim();
  if (!input) return { ok: false, reason: "URL is required" };
  if (input.length > 2048) return { ok: false, reason: "URL is too long" };
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { ok: false, reason: "not a valid URL" };
  }
  if (u.protocol !== "https:") return { ok: false, reason: "webhook URLs must use https://" };
  if (u.username || u.password) return { ok: false, reason: "URLs with embedded credentials are not allowed" };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, reason: "URL has no host" };

  if (host.startsWith("[")) {
    const r = blockedIpv6Reason(host);
    return r ? { ok: false, reason: `address is ${r}` } : { ok: true, url: u };
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const r = blockedIpv4Reason(host);
    return r ? { ok: false, reason: `address is ${r}` } : { ok: true, url: u };
  }
  if (host === "localhost" || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: "internal host names are not allowed" };
  }
  if (host === "metadata" || host.startsWith("metadata.")) {
    return { ok: false, reason: "cloud metadata hosts are not allowed" };
  }
  if (!host.includes(".")) return { ok: false, reason: "host must be a fully-qualified domain name" };
  return { ok: true, url: u };
}

/** Reason used when a host has no A/AAAA records — retryable, unlike a blocked address. */
export const UNRESOLVED_HOST = "host did not resolve";

/** Every resolved address must be public; returns the first blocked one's reason, or null. */
export function checkResolvedAddresses(addresses: string[]): string | null {
  if (addresses.length === 0) return UNRESOLVED_HOST;
  for (const a of addresses) {
    const r = blockedIpReason(a);
    if (r) return `host resolves to a ${r} address (${a})`;
  }
  return null;
}

export type Resolver = (host: string, type: "A" | "AAAA") => Promise<string[]>;

/**
 * Full pre-flight for an outbound delivery: syntactic check, then DNS resolution through `resolve`
 * (Deno.resolveDns in the edge runtime). `resolve` must return [] for "no such record" and THROW when
 * it cannot resolve at all; if both lookups throw, only the syntactic check applied and the result
 * says so (dnsChecked=false) so the caller can record it ran degraded.
 */
export async function checkOutboundUrl(
  raw: string,
  resolve?: Resolver,
): Promise<(UrlCheck & { dnsChecked: boolean; resolved?: string[] })> {
  const syntactic = checkWebhookUrl(raw);
  if (!syntactic.ok) return { ...syntactic, dnsChecked: false };
  const host = syntactic.url.hostname.replace(/^\[|\]$/g, "");
  if (host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return { ...syntactic, dnsChecked: true };
  if (!resolve) return { ...syntactic, dnsChecked: false };
  const results = await Promise.allSettled([resolve(host, "A"), resolve(host, "AAAA")]);
  if (results.every((r) => r.status === "rejected")) return { ...syntactic, dnsChecked: false };
  const addresses = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const reason = checkResolvedAddresses(addresses);
  if (reason) return { ok: false, reason, dnsChecked: true };
  return { ...syntactic, dnsChecked: true, resolved: addresses };
}
