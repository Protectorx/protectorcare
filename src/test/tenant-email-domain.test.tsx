// Tenant sending domains: domain rules, the DNS records shown to the tenant, From-header formatting,
// the SES v2 identity client, SES feedback tags, and the Settings → Email domain page (truthful
// states: SES not configured, load failure, paused).
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import {
  describeSender, dnsRecordsFor, domainRejection, formatFromHeader, fromNameRejection, localPartRejection,
  normaliseDomain, parseSesIdentity, platformFromHeader, relativeRecordName, replyToRejection, tenantConfigurationSetName,
  FREE_MAIL_DOMAINS, PLATFORM_DOMAINS, PLATFORM_SENDER_ADDRESS, PUBLIC_SUFFIXES,
} from "@/lib/email-domain";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SesApiError, sesIdentityApi } from "../../supabase/functions/_shared/ses-identity";
import { parseSesFeedback } from "../../supabase/functions/_shared/sns";
import DnsRecordsTable from "@/components/email-domain/DnsRecordsTable";

describe("adversarial sender rules", () => {
  it("refuses registry suffixes, which would block every domain under them", () => {
    for (const d of ["com.au", "net.au", "org.au", "co.uk", "co.nz"]) expect(domainRejection(d)).toMatch(/domain ending/);
    expect(domainRejection("yourcare.org.au")).toBeNull();
  });
  it("platform mail can never go out from another organisation's domain", () => {
    // SES sends from any identity verified in the account, so a non-platform From is replaced.
    const other = platformFromHeader('"Sunrise Care" <hello@sunrise-care.com.au>');
    expect(other.rewritten).toBe(true);
    expect(other.from).toBe(`"Sunrise Care" <${PLATFORM_SENDER_ADDRESS}>`);
    expect(platformFromHeader("billing@evil.example.com").from).toBe(PLATFORM_SENDER_ADDRESS);
    expect(platformFromHeader(undefined).from).toBe(PLATFORM_SENDER_ADDRESS);
    // Look-alike of the platform domain is not the platform's.
    expect(platformFromHeader("Care <noreply@notprtcas.com.au>").rewritten).toBe(true);
    // A display name that itself contains an address does not fool the check.
    expect(platformFromHeader('"x@notify.prtcas.com.au" <hello@sunrise-care.com.au>').rewritten).toBe(true);
    // The platform's own senders pass through unchanged.
    const ok = platformFromHeader("Sunrise Care <noreply@notify.prtcas.com.au>");
    expect(ok).toEqual({ from: "Sunrise Care <noreply@notify.prtcas.com.au>", rewritten: false });
  });
  it("process-email-queue's inline guard and the database list stay in step with the shared rules", () => {
    const root = resolve(__dirname, "../..");
    const queue = readFileSync(resolve(root, "supabase/functions/process-email-queue/index.ts"), "utf8");
    expect(queue).toContain(`const PLATFORM_SENDER_ADDRESS = '${PLATFORM_SENDER_ADDRESS}'`);
    expect(queue).toContain("const PLATFORM_FROM_DOMAINS = ['prtcas.com.au', 'protectorcare.com.au']");
    expect(queue).toMatch(/if \(senderKind === 'platform'\) \{\s+const guarded = platformFromHeader\(fromHeader\)/);
    const sql = readFileSync(resolve(root, "supabase/migrations/20261001030000_tenant_email_domains.sql"), "utf8");
    for (const d of [...FREE_MAIL_DOMAINS, ...PLATFORM_DOMAINS, ...PUBLIC_SUFFIXES]) expect(sql).toContain(`'${d}'`);
  });
});

describe("domain validation", () => {
  it("accepts an organisation's own domain, normalised", () => {
    expect(domainRejection("yourcare.com.au")).toBeNull();
    expect(domainRejection("  Mail.YourCare.COM.AU. ")).toBeNull();
    expect(normaliseDomain("  Mail.YourCare.COM.AU. ")).toBe("mail.yourcare.com.au");
  });
  it("blocks free-mail providers", () => {
    for (const d of ["gmail.com", "outlook.com", "hotmail.com", "hotmail.com.au", "yahoo.com.au", "icloud.com", "bigpond.com"]) {
      expect(domainRejection(d)).toMatch(/Free email providers/);
    }
  });
  it("blocks the platform's own domains and their subdomains", () => {
    expect(domainRejection("prtcas.com.au")).toMatch(/belongs to the platform/);
    expect(domainRejection("notify.prtcas.com.au")).toMatch(/belongs to the platform/);
    expect(domainRejection("protectorcare.com.au")).toMatch(/belongs to the platform/);
    // A look-alike that merely ends with the same letters is not the platform's.
    expect(domainRejection("notprtcas.com.au")).toBeNull();
  });
  it("rejects URLs, addresses, single labels and non-public names", () => {
    expect(domainRejection("https://yourcare.com.au")).toMatch(/no http/);
    expect(domainRejection("hello@yourcare.com.au")).toMatch(/no http/);
    expect(domainRejection("localhost")).not.toBeNull();
    expect(domainRejection("yourcare")).not.toBeNull();
    expect(domainRejection("your care.com.au")).not.toBeNull();
    expect(domainRejection("-bad.com.au")).not.toBeNull();
    expect(domainRejection("clinic.test")).toMatch(/not a public domain/);
    expect(domainRejection("")).toBe("Enter a domain.");
  });
  it("validates the sender parts", () => {
    expect(localPartRejection("hello")).toBeNull();
    expect(localPartRejection("care.team")).toBeNull();
    expect(localPartRejection("care..team")).not.toBeNull();
    expect(localPartRejection("a b")).not.toBeNull();
    expect(localPartRejection("")).not.toBeNull();
    expect(fromNameRejection("")).toBeNull();
    expect(fromNameRejection('Care "Team"')).not.toBeNull();
    expect(fromNameRejection("x".repeat(81))).not.toBeNull();
    expect(replyToRejection("")).toBeNull();
    expect(replyToRejection("office@yourcare.com.au")).toBeNull();
    expect(replyToRejection("not-an-address")).not.toBeNull();
  });
  it("names the per-tenant configuration set within SES limits", () => {
    const n = tenantConfigurationSetName("0b9e6f0e-1c1e-4b7a-9a52-7d1f6c1e2a3b");
    expect(n).toBe("pc-tenant-0b9e6f0e1c1e4b7a9a527d1f6c1e2a3b");
    expect(n.length).toBeLessThanOrEqual(64);
  });
});

describe("DNS records", () => {
  const recs = dnsRecordsFor({
    domain: "yourcare.com.au", mailFromDomain: "mail.yourcare.com.au",
    dkimTokens: ["tok1", "tok2", "tok3"], region: "ap-southeast-2",
  });
  it("lists three DKIM CNAMEs pointing at Amazon SES", () => {
    const dkim = recs.filter((r) => r.purpose === "dkim");
    expect(dkim).toHaveLength(3);
    expect(dkim[0]).toMatchObject({ type: "CNAME", name: "tok1._domainkey.yourcare.com.au", value: "tok1.dkim.amazonses.com", required: true });
  });
  it("gives the MAIL FROM MX (priority 10, region feedback host) and SPF TXT", () => {
    expect(recs.find((r) => r.purpose === "mail_from_mx")).toMatchObject({
      type: "MX", name: "mail.yourcare.com.au", value: "feedback-smtp.ap-southeast-2.amazonses.com", priority: 10,
    });
    expect(recs.find((r) => r.purpose === "mail_from_spf")).toMatchObject({
      type: "TXT", name: "mail.yourcare.com.au", value: "v=spf1 include:amazonses.com ~all",
    });
  });
  it("recommends (not requires) a DMARC record", () => {
    expect(recs.find((r) => r.purpose === "dmarc")).toMatchObject({
      type: "TXT", name: "_dmarc.yourcare.com.au", value: "v=DMARC1; p=none;", required: false,
    });
    expect(recs).toHaveLength(6);
  });
  it("gives the short host form DNS providers ask for", () => {
    expect(relativeRecordName("tok1._domainkey.yourcare.com.au", "yourcare.com.au")).toBe("tok1._domainkey");
    expect(relativeRecordName("mail.yourcare.com.au", "yourcare.com.au")).toBe("mail");
    expect(relativeRecordName("yourcare.com.au", "yourcare.com.au")).toBe("@");
  });

  it("renders every record with copy buttons that copy the exact value", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<DnsRecordsTable domain="yourcare.com.au" mailFromDomain="mail.yourcare.com.au" dkimTokens={["tok1", "tok2", "tok3"]}
                            region="ap-southeast-2" dkimStatus="PENDING" mailFromStatus="PENDING" />);
    expect(screen.getAllByTestId("dns-dkim")).toHaveLength(3);
    expect(screen.getByTestId("dns-mail_from_mx")).toBeTruthy();
    expect(screen.getByTestId("dns-mail_from_spf")).toBeTruthy();
    expect(screen.getByTestId("dns-dmarc")).toBeTruthy();
    expect(screen.getByText("tok2.dkim.amazonses.com")).toBeTruthy();
    expect(screen.getByText("10 feedback-smtp.ap-southeast-2.amazonses.com")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy MAIL FROM value" }));
    expect(writeText).toHaveBeenCalledWith("feedback-smtp.ap-southeast-2.amazonses.com");
    fireEvent.click(screen.getAllByRole("button", { name: "Copy DKIM name" })[0]);
    expect(writeText).toHaveBeenCalledWith("tok1._domainkey.yourcare.com.au");
  });

  it("says the DKIM records are not available yet instead of inventing them", () => {
    render(<DnsRecordsTable domain="yourcare.com.au" mailFromDomain="mail.yourcare.com.au" dkimTokens={[]} region="ap-southeast-2" />);
    expect(screen.getByRole("status").textContent).toMatch(/has not returned the DKIM records/);
    expect(screen.queryByTestId("dns-dkim")).toBeNull();
  });
});

describe("From header", () => {
  it("quotes ASCII names and keeps the address", () => {
    expect(formatFromHeader("Care Team", "hello@yourcare.com.au")).toBe('"Care Team" <hello@yourcare.com.au>');
    expect(formatFromHeader(null, "hello@yourcare.com.au")).toBe("hello@yourcare.com.au");
  });
  it("encodes non-ASCII names as RFC 2047 encoded-words", () => {
    const h = formatFromHeader("Équipe Soins", "hello@yourcare.com.au");
    expect(h).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <hello@yourcare\.com\.au>$/);
    const b64 = h.slice("=?UTF-8?B?".length, h.indexOf("?= "));
    expect(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))).toBe("Équipe Soins");
  });
  it("cannot be used to inject headers", () => {
    const h = formatFromHeader("Care\r\nBcc: victim@example.com", "hello@yourcare.com.au");
    expect(h).not.toMatch(/[\r\n]/);
  });
  it("describes which address will be used", () => {
    expect(describeSender({ mode: "tenant", reason: "verified", from_name: "Care Team", from_address: "hello@yourcare.com.au" }, "P"))
      .toBe("Care Team <hello@yourcare.com.au>");
    expect(describeSender({ mode: "platform", reason: "domain_not_verified" }, "Org <noreply@notify.prtcas.com.au>"))
      .toBe("Org <noreply@notify.prtcas.com.au>");
    expect(describeSender({ mode: "hold", reason: "domain_paused" }, "P")).toMatch(/Held/);
  });
});

describe("SES v2 identity client", () => {
  type Call = { url: string; init: RequestInit };
  const make = (responses: Response[]) => {
    const calls: Call[] = [];
    const api = sesIdentityApi(async (url, init) => { calls.push({ url, init }); return responses.shift()!; }, "ap-southeast-2");
    return { api, calls };
  };
  it("creates an Easy DKIM identity with a 2048-bit key and the tenant's configuration set", async () => {
    const { api, calls } = make([new Response(JSON.stringify({
      IdentityType: "DOMAIN", VerifiedForSendingStatus: false,
      DkimAttributes: { SigningEnabled: true, Status: "PENDING", Tokens: ["a", "b", "c"] },
    }), { status: 200 })]);
    const out = parseSesIdentity(await api.createEmailIdentity("yourcare.com.au", "pc-tenant-x"));
    expect(calls[0].url).toBe("https://email.ap-southeast-2.amazonaws.com/v2/email/identities");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      EmailIdentity: "yourcare.com.au",
      DkimSigningAttributes: { NextSigningKeyLength: "RSA_2048_BIT" },
      ConfigurationSetName: "pc-tenant-x",
    });
    expect(out).toEqual({ dkimStatus: "PENDING", dkimTokens: ["a", "b", "c"], mailFromStatus: "NOT_STARTED", mailFromDomain: null, verifiedForSending: false });
  });
  it("sets the custom MAIL FROM with a safe MX-failure fallback", async () => {
    const { api, calls } = make([new Response("{}", { status: 200 })]);
    await api.putMailFrom("yourcare.com.au", "mail.yourcare.com.au");
    expect(calls[0].url).toMatch(/\/v2\/email\/identities\/yourcare\.com\.au\/mail-from$/);
    expect(calls[0].init.method).toBe("PUT");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ MailFromDomain: "mail.yourcare.com.au", BehaviorOnMxFailure: "USE_DEFAULT_VALUE" });
  });
  it("treats an existing configuration set / destination as reusable and a missing identity on delete as gone", async () => {
    const exists = () => new Response(JSON.stringify({ message: "exists" }), { status: 400, headers: { "x-amzn-ErrorType": "AlreadyExistsException:http://internal" } });
    const { api } = make([exists(), exists(), new Response(JSON.stringify({ message: "nope" }), { status: 404, headers: { "x-amzn-ErrorType": "NotFoundException" } })]);
    await expect(api.createConfigurationSet("pc-tenant-x")).resolves.toBe("exists");
    await expect(api.createSnsEventDestination("pc-tenant-x", "arn:aws:sns:ap-southeast-2:1:t")).resolves.toBe("exists");
    await expect(api.deleteEmailIdentity("yourcare.com.au")).resolves.toBe("absent");
  });
  it("surfaces SES errors with their type and message (never swallowed)", async () => {
    const { api } = make([new Response(JSON.stringify({ message: "User is not authorized to perform ses:CreateEmailIdentity" }), {
      status: 403, headers: { "x-amzn-ErrorType": "AccessDeniedException" },
    })]);
    const err = (await api.createEmailIdentity("yourcare.com.au", null).catch((e: unknown) => e)) as SesApiError;
    expect(err).toBeInstanceOf(SesApiError);
    expect(err.status).toBe(403);
    expect(err.type).toBe("AccessDeniedException");
    expect(err.message).toMatch(/not authorized/);
  });
  it("reads verification status from GetEmailIdentity", () => {
    expect(parseSesIdentity({
      VerifiedForSendingStatus: true,
      DkimAttributes: { Status: "SUCCESS", Tokens: ["a", "b", "c"] },
      MailFromAttributes: { MailFromDomain: "mail.yourcare.com.au", MailFromDomainStatus: "SUCCESS", BehaviorOnMxFailure: "USE_DEFAULT_VALUE" },
    })).toEqual({ dkimStatus: "SUCCESS", dkimTokens: ["a", "b", "c"], mailFromStatus: "SUCCESS", mailFromDomain: "mail.yourcare.com.au", verifiedForSending: true });
  });
});

describe("SES feedback attribution", () => {
  it("reads the tenant_id message tag from SES event publishing", () => {
    const fb = parseSesFeedback(JSON.stringify({
      eventType: "Bounce",
      mail: { messageId: "ses-9", tags: { tenant_id: ["0b9e6f0e-1c1e-4b7a-9a52-7d1f6c1e2a3b"], "ses:configuration-set": ["pc-tenant-x"] } },
      bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: "Gone@Example.com" }] },
    }));
    expect(fb).toMatchObject({ kind: "bounce", sesMessageId: "ses-9", tenantTag: "0b9e6f0e-1c1e-4b7a-9a52-7d1f6c1e2a3b", suppress: ["gone@example.com"] });
    expect(parseSesFeedback(JSON.stringify({ notificationType: "Complaint", mail: { messageId: "m" }, complaint: { complainedRecipients: [] } })).tenantTag).toBeNull();
  });
});

// ─── the page ───
type Q<T> = { data: T | undefined; isLoading: boolean; error: unknown; refetch: () => void };
const q = <T,>(data: T | undefined, extra: Partial<Q<T>> = {}): Q<T> => ({ data, isLoading: false, error: null, refetch: vi.fn(), ...extra });
const idle = { mutate: vi.fn(), isPending: false };
let config: Q<{ ses_configured: boolean; region: string; feedback_configured: boolean }>;
let state: Q<Record<string, unknown>>;
vi.mock("@/hooks/use-email-domain", () => ({
  useEmailDomainConfig: () => config,
  useTenantEmailDomain: () => state,
  useAddEmailDomain: () => idle,
  useCheckEmailDomain: () => idle,
  useRemoveEmailDomain: () => idle,
  useSetEmailSender: () => idle,
}));
import EmailDomain from "@/pages/EmailDomain";

const stats = { window_days: 7, sent: 12, hard_bounces: 0, complaints: 0, bounce_rate: 0, complaint_rate: 0, min_sends: 200,
  bounce_rate_threshold: 0.05, complaint_rate_threshold: 0.001, over_threshold: false };
const platform = (reason: string, category: string) => ({ mode: "platform", reason, category });
const baseState = (over: Record<string, unknown> = {}) => ({
  domain: null, tenant_name: "Sunrise Care", held_count: 0, stats, history: [],
  sender_transactional: platform("no_custom_domain", "transactional"),
  sender_crm: platform("no_custom_domain", "crm"),
  ...over,
});
const domainRow = (over: Record<string, unknown> = {}) => ({
  id: "d1", tenant_id: "t1", domain: "sunrisecare.com.au", mail_from_domain: "mail.sunrisecare.com.au", from_name: "Care Team",
  from_local_part: "hello", reply_to: null, configuration_set: "pc-tenant-t1", dkim_tokens: ["k1", "k2", "k3"],
  dkim_status: "PENDING", mail_from_status: "PENDING", verified_for_sending: false, status: "pending", setup_error: null,
  last_checked_at: null, verified_at: null, paused_at: null, paused_auto: null, paused_reason: null, resumed_at: null,
  resume_note: null, created_at: "2026-10-01T00:00:00Z", ...over,
});
const page = () => render(<HelmetProvider><MemoryRouter><EmailDomain /></MemoryRouter></HelmetProvider>);

describe("Settings → Email domain page", () => {
  beforeEach(() => {
    config = q({ ses_configured: true, region: "ap-southeast-2", feedback_configured: true });
    state = q(baseState());
  });

  it("says plainly when SES is not configured and does not offer to add a domain", () => {
    config = q({ ses_configured: false, region: "ap-southeast-2", feedback_configured: false });
    page();
    expect(screen.getByTestId("ses-not-configured").textContent).toMatch(/Amazon SES is not configured/);
    expect((screen.getByRole("button", { name: "Add domain" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows a load failure as an error — not as 'no domain'", () => {
    state = q(undefined, { error: new Error("permission denied") });
    page();
    expect(screen.getByTestId("domain-load-error").textContent).toMatch(/permission denied/);
    expect(screen.queryByRole("button", { name: "Add domain" })).toBeNull();
  });

  it("shows which From each kind of email uses, from the server's decision", () => {
    page();
    expect(screen.getByTestId("sender-transactional").textContent).toMatch(/Sunrise Care <noreply@notify\.prtcas\.com\.au>/);
    expect(screen.getByTestId("sender-transactional").textContent).toMatch(/No email domain is set up/);
  });

  it("shows the verified tenant sender and the DNS records for an active domain", () => {
    state = q(baseState({
      domain: domainRow({ status: "verified", dkim_status: "SUCCESS", mail_from_status: "SUCCESS" }),
      sender_transactional: { mode: "tenant", reason: "verified", category: "transactional", from_name: "Care Team", from_address: "hello@sunrisecare.com.au" },
      sender_crm: { mode: "tenant", reason: "verified", category: "crm", from_name: "Care Team", from_address: "hello@sunrisecare.com.au" },
    }));
    page();
    expect(screen.getByTestId("domain-status").textContent).toBe("Verified");
    expect(screen.getByTestId("sender-crm").textContent).toMatch(/Care Team <hello@sunrisecare\.com\.au>/);
    expect(screen.getAllByTestId("dns-dkim")).toHaveLength(3);
  });

  it("explains a pause: CRM held, transactional from the platform", () => {
    state = q(baseState({
      domain: domainRow({ status: "verified", dkim_status: "SUCCESS", paused_at: "2026-10-01T01:00:00Z", paused_auto: true,
                          paused_reason: "Automatic pause: hard-bounce rate 7.50% (limit 5.00%)." }),
      held_count: 4,
      sender_transactional: { mode: "platform", reason: "domain_paused", category: "transactional" },
      sender_crm: { mode: "hold", reason: "domain_paused", category: "crm" },
    }));
    page();
    const banner = screen.getByTestId("domain-paused").textContent ?? "";
    expect(banner).toMatch(/7\.50%/);
    expect(banner).toMatch(/held/);
    expect(banner).toMatch(/4 held so far/);
    expect(screen.getByTestId("sender-crm").textContent).toMatch(/Held — not sent/);
  });
});
