// @vitest-environment node
// Edge-function guards from the 2026-10-28 audit (L2, L3, L4).
//
// isServiceRoleAuth (supabase/functions/_shared/service-auth.ts) decodes the caller's JWT WITHOUT checking its
// signature: it relies on the gateway (verify_jwt = true) having verified the token first. A function that
// uses it while configured verify_jwt = false would accept a hand-made token whose payload says
// role=service_role. Every function that calls it must therefore stay behind gateway verification.
//
// maskEmail / scrubPii keep addresses, phone numbers and NDIS / Medicare numbers out of function logs and
// edge Sentry events.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { maskEmail, scrubPii } from "../../supabase/functions/_shared/log";

const root = path.resolve(__dirname, "../..");
const fnDir = path.join(root, "supabase/functions");

/** `[functions.<name>]` → its verify_jwt value, for the entries that set one. */
function verifyJwtSettings(toml: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  let current: string | null = null;
  for (const line of toml.split(/\r?\n/)) {
    const header = line.match(/^\s*\[functions\.([A-Za-z0-9_-]+)\]\s*$/);
    if (header) { current = header[1]; continue; }
    if (/^\s*\[/.test(line)) { current = null; continue; }
    const v = line.match(/^\s*verify_jwt\s*=\s*(true|false)\b/);
    if (current && v) out.set(current, v[1] === "true");
  }
  return out;
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
}

describe("isServiceRoleAuth stays behind gateway JWT verification", () => {
  const settings = verifyJwtSettings(fs.readFileSync(path.join(root, "supabase/config.toml"), "utf8"));
  const users = fs.readdirSync(fnDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== "_shared")
    .map((d) => d.name)
    .filter((name) => sourceFiles(path.join(fnDir, name))
      .some((f) => /\bisServiceRoleAuth\(/.test(fs.readFileSync(f, "utf8"))));

  it("reads config.toml as intended", () => {
    expect(settings.get("billing")).toBe(true);
    expect(settings.get("stripe-checkout")).toBe(false);
  });

  it("finds the functions that call it", () => {
    expect(users).toContain("billing");
    expect(users).toContain("send-sms");
  });

  it("none of them is configured verify_jwt = false", () => {
    const open = users.filter((name) => settings.get(name) === false);
    expect(
      open,
      "These functions trust unverified JWT claims (isServiceRoleAuth) with verify_jwt = false — a forged " +
        "service_role token would pass. Use isTrustedServiceCaller there, or keep verify_jwt = true.",
    ).toEqual([]);
  });
});

describe("maskEmail", () => {
  it("keeps the first character and the domain", () => {
    expect(maskEmail("jane.citizen@example.com")).toBe("j***@example.com");
  });
  it("never returns an unmasked value", () => {
    expect(maskEmail("not-an-email")).toBe("***");
    expect(maskEmail("@example.com")).toBe("***");
    expect(maskEmail(undefined)).toBe("");
    expect(maskEmail(42)).toBe("");
  });
});

describe("scrubPii", () => {
  it("replaces emails, phone numbers and 10-digit ids", () => {
    const s = scrubPii('duplicate key: email=jane@example.com phone 0412 345 678 ndis 4301234567');
    expect(s).not.toMatch(/jane@example\.com|0412 345 678|4301234567/);
    expect(s).toContain("[email]");
    expect(s).toContain("[phone]");
    expect(s).toContain("[id]");
  });
});
