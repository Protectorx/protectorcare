import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";

/**
 * Compliance verified-email token suite (CSO findings #1 / #2).
 *
 * Pins the access-control invariants of the compliance-docs flow:
 *   1. OTP issuance is a SILENT no-op for an email with no entitlement
 *      (anti-enumeration) and issues for one that has an entitlement.
 *   2. OTP verify locks the code after 5 wrong attempts.
 *   3. A session token for email A can NEVER read or overwrite email B's
 *      business profile — a body-supplied email is ignored.
 *   4. compliance-business-profile / compliance-doc-download reject callers
 *      with neither a valid token nor a signed-in user JWT (401).
 *
 * Like cross-tenant-rls.test.ts this is an INTEGRATION suite. It requires the
 * migration applied AND the edge functions deployed on the target project:
 *   SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + SUPABASE_ANON_KEY
 * Point these at a *staging/test* project — never production. The suite cleans
 * up its scratch rows in afterAll.
 */

const SUPABASE_URL = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ANON_KEY = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";

const skipReason =
  !SUPABASE_URL || !SERVICE_KEY || !ANON_KEY
    ? "Skipping — SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY must all be set"
    : null;

const d = skipReason ? describe.skip : describe;

// ── crypto helpers: must match supabase/functions/_shared/compliance-identity.ts
//    and compliance-verify-email/index.ts exactly. ───────────────────────────
const subtle = globalThis.crypto.subtle;
const toHex = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256Hex(input: string): Promise<string> {
  return toHex(await subtle.digest("SHA-256", new TextEncoder().encode(input)));
}
async function hashCode(code: string, email: string): Promise<string> {
  const enc = new TextEncoder();
  const km = await subtle.importKey("raw", enc.encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(`pc-compliance-otp-v1:${email}`), iterations: 200_000, hash: "SHA-256" },
    km, 256,
  );
  return toHex(bits);
}
function genHex(bytes = 32): string {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return toHex(a.buffer);
}

async function callFn(name: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: ANON_KEY,
      Authorization: `Bearer ${ANON_KEY}`,
    },
    body: JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  return { status: res.status, json };
}

d("Compliance verified-email tokens", () => {
  // Created in beforeAll (not at body level) so describe.skip — which still
  // evaluates this callback during collection — never instantiates a supabase
  // client with empty env. Mirrors cross-tenant-rls.test.ts.
  let admin: ReturnType<typeof createClient>;

  const TS = Date.now();
  const emailNoEnt = `cmp-noent-${TS}@example.test`;
  const emailPos = `cmp-pos-${TS}@example.test`;
  const emailLock = `cmp-lock-${TS}@example.test`;
  const emailA = `cmp-a-${TS}@example.test`;
  const emailB = `cmp-b-${TS}@example.test`;
  const ALL_EMAILS = [emailNoEnt, emailPos, emailLock, emailA, emailB];

  async function seedEntitlement(email: string) {
    const { error } = await (admin as any).from("compliance_doc_entitlements").insert({
      email, scope: "bundle_both", status: "active", paddle_transaction_id: `test-${genHex(8)}`,
    });
    if (error) throw error;
  }
  async function seedOtp(email: string, code: string) {
    const { error } = await (admin as any).from("compliance_email_otps").insert({
      email, code_hash: await hashCode(code, email),
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    if (error) throw error;
  }
  async function seedSession(email: string): Promise<string> {
    const token = genHex(32);
    const { error } = await (admin as any).from("compliance_sessions").insert({
      email, token_hash: await sha256Hex(token),
      expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
    });
    if (error) throw error;
    return token;
  }

  beforeAll(async () => {
    admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
    await seedEntitlement(emailPos);
    await seedEntitlement(emailLock);
    await seedEntitlement(emailA);
    await seedEntitlement(emailB);
    // B already has a saved profile that A must never see or clobber.
    const { error } = await (admin as any).from("compliance_business_profiles").upsert(
      { email: emailB, business_name: "B Co Pty Ltd", abn: "11111111111", address_line1: "1 B St" },
      { onConflict: "email" },
    );
    if (error) throw error;
  });

  afterAll(async () => {
    for (const table of [
      "compliance_email_otps",
      "compliance_sessions",
      "compliance_access_attempts",
      "compliance_business_profiles",
      "compliance_doc_entitlements",
    ]) {
      try { await (admin as any).from(table).delete().in("email", ALL_EMAILS); } catch { /* ignore */ }
    }
  });

  // ── 1. Enumeration no-op ──────────────────────────────────────────────
  it("OTP request is a silent no-op for an email with no entitlement", async () => {
    const r = await callFn("compliance-verify-email", { action: "request", email: emailNoEnt });
    expect(r.status).toBe(200);
    expect(r.json?.ok).toBe(true); // identical response to the positive case

    const { data: rows } = await (admin as any)
      .from("compliance_email_otps").select("id").eq("email", emailNoEnt);
    expect((rows ?? []).length, "no OTP should be minted without an entitlement").toBe(0);
  });

  it("OTP request issues a code for an email WITH an active entitlement", async () => {
    const r = await callFn("compliance-verify-email", { action: "request", email: emailPos });
    expect(r.status).toBe(200);
    expect(r.json?.ok).toBe(true); // same shape — caller can't tell the two apart

    const { data: rows } = await (admin as any)
      .from("compliance_email_otps").select("id").eq("email", emailPos);
    expect((rows ?? []).length, "an OTP row should exist for an entitled email").toBeGreaterThan(0);
  });

  // ── 2. 5-attempt lockout ──────────────────────────────────────────────
  it("OTP verify locks the code after 5 wrong attempts", async () => {
    const CORRECT = "654321";
    await seedOtp(emailLock, CORRECT);

    let lastLockedUntil: string | null = null;
    for (let i = 1; i <= 5; i++) {
      const r = await callFn("compliance-verify-email", { action: "verify", email: emailLock, code: "111111" });
      expect(r.status, `attempt ${i} should be a soft 200 wrong_code`).toBe(200);
      expect(r.json?.ok).toBe(false);
      expect(r.json?.reason).toBe("wrong_code");
      expect(r.json?.remaining_attempts).toBe(5 - i);
      if (i === 5) lastLockedUntil = r.json?.locked_until ?? null;
    }
    expect(lastLockedUntil, "5th wrong attempt must set locked_until").toBeTruthy();

    // Even the CORRECT code is now rejected while locked.
    const after = await callFn("compliance-verify-email", { action: "verify", email: emailLock, code: CORRECT });
    expect(after.status).toBe(429);
    expect(after.json?.reason).toBe("locked");
  });

  // ── 3. Token for A cannot touch B ─────────────────────────────────────
  it("a session token for email A cannot read or overwrite email B's profile", async () => {
    const tokenA = await seedSession(emailA);

    // READ: ask for B's profile using A's token + a body email of B.
    const read = await callFn("compliance-business-profile", { action: "get", token: tokenA, email: emailB });
    expect(read.status).toBe(200);
    expect(read.json?.profile?.business_name ?? null, "B's profile must not be returned to A").not.toBe("B Co Pty Ltd");
    expect(read.json?.profile, "A has no profile yet → null").toBeNull();

    // WRITE: try to clobber B by passing email:B in the body.
    const write = await callFn("compliance-business-profile", {
      action: "upsert", token: tokenA, email: emailB, business_name: "HACKED BY A", abn: "99999999999",
    });
    expect(write.status).toBe(200);

    // B is untouched.
    const { data: bRow } = await (admin as any)
      .from("compliance_business_profiles").select("business_name").eq("email", emailB).maybeSingle();
    expect(bRow?.business_name, "B's profile was overwritten via A's token").toBe("B Co Pty Ltd");

    // The write landed on A (its real identity), not B.
    const { data: aRow } = await (admin as any)
      .from("compliance_business_profiles").select("business_name").eq("email", emailA).maybeSingle();
    expect(aRow?.business_name, "A's own profile should reflect the write").toBe("HACKED BY A");
  });

  // ── 4. Reject with no token and no user JWT ───────────────────────────
  it("rejects compliance-business-profile with neither token nor user JWT", async () => {
    // callFn sends only the public anon key (role 'anon') — not a signed-in user.
    const r = await callFn("compliance-business-profile", { action: "get" });
    expect(r.status).toBe(401);
    expect(r.json?.error).toBe("unauthorized");
  });

  it("rejects compliance-doc-download with neither token nor user JWT", async () => {
    const r = await callFn("compliance-doc-download", { documentId: genHex(16) });
    expect(r.status).toBe(401);
    expect(r.json?.error).toBe("unauthorized");
  });
});
