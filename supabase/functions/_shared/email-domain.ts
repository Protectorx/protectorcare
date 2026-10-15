// Tenant sending domains: validation, the DNS records a tenant must publish, and From-header
// formatting. Pure (no Deno / network) so the edge functions, the web app (src/lib/email-domain.ts)
// and vitest share one copy. The database applies the same domain rules in
// public.email_domain_rejection() (migration 20261001030000) — keep the two lists in step.

export const FREE_MAIL_DOMAINS: readonly string[] = [
  "gmail.com", "googlemail.com", "outlook.com", "outlook.com.au", "hotmail.com", "hotmail.com.au",
  "hotmail.co.uk", "live.com", "live.com.au", "msn.com", "yahoo.com", "yahoo.com.au", "yahoo.co.uk",
  "ymail.com", "rocketmail.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me",
  "protonmail.com", "gmx.com", "gmx.net", "mail.com", "zoho.com", "yandex.com", "bigpond.com",
  "bigpond.net.au", "optusnet.com.au", "iinet.net.au", "tpg.com.au", "internode.on.net", "fastmail.com",
];

/** The platform's own domains (and the provider's): never claimable by a tenant, nor any subdomain. */
export const PLATFORM_DOMAINS: readonly string[] = [
  "prtcas.com.au", "protectorcare.com.au", "amazonses.com", "amazonaws.com", "supabase.co",
];

/**
 * Registry suffixes (a short list of the ones customers here are likely to type, not the full Public
 * Suffix List). Claiming one is never the organisation's own domain.
 */
export const PUBLIC_SUFFIXES: readonly string[] = [
  "com.au", "net.au", "org.au", "edu.au", "gov.au", "asn.au", "id.au", "csiro.au", "nsw.gov.au", "vic.gov.au", "qld.gov.au", "wa.gov.au", "sa.gov.au", "tas.gov.au", "act.gov.au", "nt.gov.au", "co.nz", "org.nz", "net.nz", "govt.nz", "ac.nz", "school.nz", "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk", "ac.uk", "gov.uk", "nhs.uk", "com.sg", "com.my", "com.ph", "com.hk", "co.in", "co.za", "com.br", "co.jp", "com.cn",
];

const DOMAIN_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const NON_PUBLIC_RE = /\.(test|example|invalid|localhost|local|internal)$/;

/** Lower-case, trim and drop one trailing dot. Does not repair URLs or addresses — those are rejected. */
export function normaliseDomain(input: string): string {
  return String(input ?? "").trim().toLowerCase().replace(/\.$/, "");
}

/** Why this domain cannot be used, or null when it can. Same wording as the database check. */
export function domainRejection(input: string): string | null {
  const d = normaliseDomain(input);
  if (!d) return "Enter a domain.";
  if (d.length > 253) return "That domain is too long.";
  if (!DOMAIN_RE.test(d)) return "Enter a domain like example.com.au — no http://, @ or spaces.";
  if (NON_PUBLIC_RE.test(d)) return "That is not a public domain.";
  if (PUBLIC_SUFFIXES.includes(d)) return "That is a domain ending (like com.au), not your organisation's domain.";
  if (FREE_MAIL_DOMAINS.includes(d)) {
    return "Free email providers (Gmail, Outlook, Yahoo, iCloud…) cannot be used. Use a domain your organisation owns.";
  }
  if (PLATFORM_DOMAINS.some((p) => d === p || d.endsWith(`.${p}`))) {
    return "That domain belongs to the platform and cannot be used.";
  }
  return null;
}

const LOCAL_RE = /^[a-z0-9]([a-z0-9._+-]{0,62}[a-z0-9])?$/;
export function localPartRejection(input: string): string | null {
  const v = String(input ?? "").trim().toLowerCase();
  if (!v) return "Enter the part before the @, e.g. hello.";
  if (!LOCAL_RE.test(v) || v.includes("..")) return "Use letters, numbers, dots, dashes, + or _ (e.g. hello, care.team).";
  return null;
}

export function fromNameRejection(input: string): string | null {
  const v = String(input ?? "").trim();
  if (!v) return null; // falls back to the organisation name
  if (v.length > 80) return "Keep the name to 80 characters.";
  if (/[\r\n<>"]/.test(v)) return "The name cannot contain quotes, < or >.";
  return null;
}

export function replyToRejection(input: string): string | null {
  const v = String(input ?? "").trim();
  if (!v) return null;
  if (v.length > 254 || !/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(v)) return "Enter a valid email address.";
  return null;
}

export interface DnsRecord {
  purpose: "dkim" | "mail_from_mx" | "mail_from_spf" | "dmarc";
  type: "CNAME" | "MX" | "TXT";
  name: string;
  value: string;
  priority?: number;
  required: boolean;
  note: string;
}

/**
 * The records a tenant publishes for SES Easy DKIM + a custom MAIL FROM, plus a recommended DMARC
 * record. Names are fully qualified; most DNS hosts want only the part before the domain, which the
 * UI shows alongside.
 */
export function dnsRecordsFor(input: {
  domain: string; mailFromDomain: string; dkimTokens: readonly string[]; region: string;
}): DnsRecord[] {
  const domain = normaliseDomain(input.domain);
  const mailFrom = normaliseDomain(input.mailFromDomain);
  const out: DnsRecord[] = input.dkimTokens.map((t) => ({
    purpose: "dkim" as const,
    type: "CNAME" as const,
    name: `${t}._domainkey.${domain}`,
    value: `${t}.dkim.amazonses.com`,
    required: true,
    note: "DKIM signing key (Amazon SES Easy DKIM, 2048-bit).",
  }));
  out.push({
    purpose: "mail_from_mx",
    type: "MX",
    name: mailFrom,
    value: `feedback-smtp.${input.region}.amazonses.com`,
    priority: 10,
    required: true,
    note: "Custom MAIL FROM: bounces come back through Amazon SES.",
  });
  out.push({
    purpose: "mail_from_spf",
    type: "TXT",
    name: mailFrom,
    value: "v=spf1 include:amazonses.com ~all",
    required: true,
    note: "SPF for the MAIL FROM subdomain (your main domain's SPF is not changed).",
  });
  out.push({
    purpose: "dmarc",
    type: "TXT",
    name: `_dmarc.${domain}`,
    value: "v=DMARC1; p=none;",
    required: false,
    note: "Recommended. Skip it if the domain already has a DMARC record — a domain may have only one. Start at p=none and tighten once mail is passing.",
  });
  return out;
}

/** The record name relative to the zone (what most DNS hosts' "Name/Host" field expects). */
export function relativeRecordName(fqdn: string, domain: string): string {
  const n = normaliseDomain(fqdn);
  const d = normaliseDomain(domain);
  if (n === d) return "@";
  return n.endsWith(`.${d}`) ? n.slice(0, -(d.length + 1)) : n;
}

function utf8Base64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * "Display Name <addr>" for SES FromEmailAddress. ASCII names are quoted (RFC 5322); non-ASCII
 * names are RFC 2047 encoded-words, which SES requires. Line breaks and angle brackets are dropped.
 */
export function formatFromHeader(name: string | null | undefined, address: string): string {
  const clean = String(name ?? "").replace(/[\r\n<>]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return address;
  // deno-lint-ignore no-control-regex
  if (/^[\x20-\x7e]*$/.test(clean)) {
    return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}" <${address}>`;
  }
  return `=?UTF-8?B?${utf8Base64(clean)}?= <${address}>`;
}

export type SenderMode = "tenant" | "platform" | "hold";
export interface ResolvedSender {
  mode: SenderMode;
  reason: "verified" | "platform_email" | "no_custom_domain" | "domain_paused" | "domain_not_verified" | string;
  category?: string;
  domain?: string;
  from_name?: string;
  from_address?: string;
  reply_to?: string | null;
  configuration_set?: string | null;
}

/** Plain-English line for the UI: which From a category of mail will use, and why. */
export function describeSender(s: ResolvedSender | null | undefined, platformFrom: string): string {
  if (!s) return "Unknown";
  if (s.mode === "tenant" && s.from_address) {
    const n = String(s.from_name ?? "").trim();
    return n ? `${n} <${s.from_address}>` : s.from_address;
  }
  if (s.mode === "hold") return "Held — not sent while the domain is paused";
  return platformFrom;
}

export const SENDER_REASON_TEXT: Record<string, string> = {
  verified: "Your domain is verified.",
  platform_email: "Platform email (sign-in, account) always uses the platform address.",
  no_custom_domain: "No email domain is set up, so the platform address is used.",
  domain_paused: "Your domain is paused for a deliverability review.",
  domain_not_verified: "Your domain is not verified yet, so the platform address is used.",
};

export interface SesIdentityStatus {
  dkimStatus: string;
  dkimTokens: string[];
  mailFromStatus: string;
  mailFromDomain: string | null;
  verifiedForSending: boolean;
}

/** Read the parts we keep from a SES v2 CreateEmailIdentity / GetEmailIdentity response. */
export function parseSesIdentity(json: unknown): SesIdentityStatus {
  const j = (json ?? {}) as Record<string, any>;
  const dk = (j.DkimAttributes ?? {}) as Record<string, any>;
  const mf = (j.MailFromAttributes ?? {}) as Record<string, any>;
  return {
    dkimStatus: String(dk.Status ?? "NOT_STARTED").toUpperCase(),
    dkimTokens: Array.isArray(dk.Tokens) ? dk.Tokens.map(String) : [],
    mailFromStatus: mf.MailFromDomain ? String(mf.MailFromDomainStatus ?? "PENDING").toUpperCase() : "NOT_STARTED",
    mailFromDomain: mf.MailFromDomain ? String(mf.MailFromDomain) : null,
    verifiedForSending: j.VerifiedForSendingStatus === true,
  };
}

/** SES configuration-set name for a tenant (letters, numbers, dashes; ≤ 64 chars). */
export function tenantConfigurationSetName(tenantId: string): string {
  return `pc-tenant-${tenantId.replace(/-/g, "").toLowerCase()}`;
}

/** The platform's sending address, used whenever a tenant's own domain is not. */
export const PLATFORM_SENDER_ADDRESS = "noreply@notify.prtcas.com.au";
const PLATFORM_FROM_DOMAINS = ["prtcas.com.au", "protectorcare.com.au"];

/**
 * Platform-sender guard (process-email-queue inlines a copy — keep in sync). SES sends from ANY
 * identity verified in the account, including every tenant's domain, so a From that is not on the
 * platform's own domain is only used when resolve_email_sender picked the tenant's verified domain.
 * Any other From address is replaced with the platform sender, keeping the display name.
 */
export function platformFromHeader(from: unknown): { from: string; rewritten: boolean } {
  const raw = String(from ?? "").trim();
  const m = raw.match(/<([^<>\s@]+@[^<>\s@]+)>$/) ?? raw.match(/^([^<>\s@"]+@[^<>\s@"]+)$/);
  const domain = m ? m[1].split("@")[1].toLowerCase() : "";
  if (domain && PLATFORM_FROM_DOMAINS.some((p) => domain === p || domain.endsWith(`.${p}`))) {
    return { from: raw, rewritten: false };
  }
  const name = raw.includes("<")
    ? raw.slice(0, raw.lastIndexOf("<")).trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1")
    : "";
  return { from: formatFromHeader(name, PLATFORM_SENDER_ADDRESS), rewritten: true };
}
