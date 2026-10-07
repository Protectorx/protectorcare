import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { verifyTurnstile, TURNSTILE_VERIFY_URL, clientIp } from "../../supabase/functions/_shared/turnstile";

const reply = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

describe("Turnstile server-side verification (optional until configured, then fails closed)", () => {
  it("no secret configured → check skipped with a warning; any client token is ignored", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const secret of [undefined, null, ""]) {
        for (const token of [undefined, "", "client-sent-token"]) {
          const f = reply({ success: false });
          const r = await verifyTurnstile({ secret, token, fetchImpl: f as unknown as typeof fetch });
          expect(r).toEqual({ ok: true, skipped: true });
          expect(f).not.toHaveBeenCalled();
        }
      }
      expect(warn).toHaveBeenCalledWith("turnstile not configured — check skipped");
    } finally {
      warn.mockRestore();
    }
  });

  it("secret set → a missing token is still refused (enforces automatically)", async () => {
    const f = reply({ success: true });
    const r = await verifyTurnstile({ secret: "s", token: undefined, fetchImpl: f as unknown as typeof fetch });
    expect(r).toMatchObject({ ok: false, status: 400, error: "captcha_required" });
    expect(f).not.toHaveBeenCalled();
  });

  it("missing or oversized token → 400 without calling Cloudflare", async () => {
    const f = reply({ success: true });
    expect(await verifyTurnstile({ secret: "s", token: "", fetchImpl: f as unknown as typeof fetch })).toMatchObject({ ok: false, status: 400 });
    expect(await verifyTurnstile({ secret: "s", token: 42, fetchImpl: f as unknown as typeof fetch })).toMatchObject({ ok: false, status: 400 });
    expect(await verifyTurnstile({ secret: "s", token: "x".repeat(2049), fetchImpl: f as unknown as typeof fetch })).toMatchObject({ ok: false, status: 400 });
    expect(f).not.toHaveBeenCalled();
  });

  it("posts secret, token and client IP to siteverify and accepts success", async () => {
    const f = reply({ success: true, action: "demo_request", hostname: "prtcas.com.au" });
    const r = await verifyTurnstile({ secret: "sec", token: "tok", remoteIp: "1.2.3.4", expectedAction: "demo_request", fetchImpl: f as unknown as typeof fetch });
    expect(r).toEqual({ ok: true, hostname: "prtcas.com.au" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    const sent = new URLSearchParams(String(init.body));
    expect(sent.get("secret")).toBe("sec");
    expect(sent.get("response")).toBe("tok");
    expect(sent.get("remoteip")).toBe("1.2.3.4");
  });

  it("Cloudflare says no → 403; an expired token asks for a fresh check", async () => {
    const r = await verifyTurnstile({ secret: "s", token: "t", fetchImpl: reply({ success: false, "error-codes": ["timeout-or-duplicate"] }) as unknown as typeof fetch });
    expect(r).toMatchObject({ ok: false, status: 403, error: "captcha_failed" });
    expect((r as { message: string }).message).toMatch(/expired/);
  });

  it("a token minted for another form is refused", async () => {
    const r = await verifyTurnstile({ secret: "s", token: "t", expectedAction: "signup", fetchImpl: reply({ success: true, action: "demo_request" }) as unknown as typeof fetch });
    expect(r).toMatchObject({ ok: false, status: 403 });
  });

  it("Cloudflare unreachable or erroring → 503, never a pass", async () => {
    const down = vi.fn(async () => { throw new Error("network"); });
    expect(await verifyTurnstile({ secret: "s", token: "t", fetchImpl: down as unknown as typeof fetch })).toMatchObject({ ok: false, status: 503, error: "captcha_unavailable" });
    expect(await verifyTurnstile({ secret: "s", token: "t", fetchImpl: reply({}, 500) as unknown as typeof fetch })).toMatchObject({ ok: false, status: 503 });
  });

  it("client IP prefers Cloudflare's header, then the first forwarded hop", () => {
    expect(clientIp(new Request("https://x", { headers: { "cf-connecting-ip": "9.9.9.9", "x-forwarded-for": "1.1.1.1" } }))).toBe("9.9.9.9");
    expect(clientIp(new Request("https://x", { headers: { "x-forwarded-for": "1.1.1.1, 2.2.2.2" } }))).toBe("1.1.1.1");
    expect(clientIp(new Request("https://x"))).toBe("unknown");
  });
});

describe("Turnstile is allowed by BOTH content security policies", () => {
  // The browser enforces the vercel.json header AND the <meta> CSP in index.html: a source missing
  // from either one blocks the widget, and every captcha-protected form would stay closed.
  const root = path.resolve(__dirname, "../..");
  const directive = (csp: string, name: string) =>
    (csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "");
  const metaCsp = (() => {
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
    return (m?.[1] ?? "").replace(/\s+/g, " ");
  })();
  const headerCsp = (() => {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8")) as { headers?: Array<{ headers: Array<{ key: string; value: string }> }> };
    return (cfg.headers ?? []).flatMap((h) => h.headers).find((h) => h.key === "Content-Security-Policy")?.value ?? "";
  })();

  it.each([["index.html <meta>", () => metaCsp], ["vercel.json header", () => headerCsp]])("%s", (_label, get) => {
    const csp = get();
    expect(csp).not.toBe("");
    for (const d of ["script-src", "frame-src", "connect-src"]) {
      expect(directive(csp, d)).toContain("https://challenges.cloudflare.com");
    }
  });
});
