import { describe, it, expect } from "vitest";
import {
  blockedIpReason, checkOutboundUrl, checkWebhookUrl, UNRESOLVED_HOST,
} from "../../supabase/functions/_shared/url-safety";
import { webhookUrlError } from "@/lib/webhook-url";

describe("webhook URL safety (deliver-webhooks, execute-workflow, webhook forms)", () => {
  it("accepts public https URLs", () => {
    for (const u of [
      "https://hooks.example.com/protectorcare",
      "https://example.com:8443/x?y=1",
      "https://8.8.8.8/hook",
      "https://[2606:4700:4700::1111]/hook",
    ]) expect(checkWebhookUrl(u).ok, u).toBe(true);
    expect(webhookUrlError("https://hooks.example.com/x")).toBeNull();
  });

  it("rejects non-https, credentials, internal names and private / metadata addresses", () => {
    for (const u of [
      "http://hooks.example.com/x",
      "ftp://hooks.example.com/x",
      "https://user:pw@hooks.example.com/x",
      "https://attacker@127.0.0.1/x",
      "https://localhost/x",
      "https://api.localhost/x",
      "https://printer.local/x",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://intranet/x",
      "https://127.0.0.1/x",
      "https://2130706433/x",          // dotless decimal 127.0.0.1
      "https://0x7f.0.0.1/x",          // hex 127.0.0.1
      "https://10.1.2.3/x",
      "https://172.20.0.1/x",
      "https://192.168.1.1/x",
      "https://169.254.169.254/latest/meta-data/",
      "https://100.64.0.1/x",
      "https://0.0.0.0/x",
      "https://[::1]/x",
      "https://[::ffff:127.0.0.1]/x",
      "https://[::ffff:a9fe:a9fe]/x",  // mapped 169.254.169.254
      "https://[fe80::1]/x",
      "https://[fd00::1]/x",
      "https://[64:ff9b::a9fe:a9fe]/x",
      "not a url",
      "",
    ]) expect(checkWebhookUrl(u).ok, u).toBe(false);
    expect(webhookUrlError("http://hooks.example.com")).toMatch(/https/);
  });

  it("classifies resolved addresses", () => {
    expect(blockedIpReason("8.8.8.8")).toBeNull();
    expect(blockedIpReason("2606:4700:4700::1111")).toBeNull();
    expect(blockedIpReason("169.254.169.254")).toMatch(/link-local/);
    expect(blockedIpReason("::1")).toBe("loopback");
    expect(blockedIpReason("2002:c0a8:0101::1")).toMatch(/6to4/);
  });

  it("refuses a public name that resolves to a private address (DNS pre-flight)", async () => {
    const rebind = async (_h: string, t: "A" | "AAAA") => (t === "A" ? ["10.0.0.5"] : []);
    const r = await checkOutboundUrl("https://innocent.example.com/x", rebind);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/private/);

    const pub = async (_h: string, t: "A" | "AAAA") => (t === "A" ? ["93.184.216.34"] : []);
    const ok = await checkOutboundUrl("https://example.com/x", pub);
    expect(ok.ok).toBe(true);
    expect(ok.dnsChecked).toBe(true);

    const none = async () => [] as string[];
    const nx = await checkOutboundUrl("https://nx.example.com/x", none);
    expect(nx.ok).toBe(false);
    if (!nx.ok) expect(nx.reason).toBe(UNRESOLVED_HOST);

    const broken = async () => { throw new Error("dns unsupported"); };
    const degraded = await checkOutboundUrl("https://example.com/x", broken);
    expect(degraded.ok).toBe(true);
    expect(degraded.dnsChecked).toBe(false);
  });
});
