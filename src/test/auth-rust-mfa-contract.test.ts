// The real auth-js client against a deterministic Rust-shaped HTTP facade. This pins the browser contract
// without claiming to be the live Rust/database integration suite in backend/tests/api/mfa.rs.
import { describe, expect, it, beforeEach } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type Recorded = { method: string; path: string; body: Record<string, unknown> | null; authorization: string | null };
type Reply = { status?: number; body: unknown };

const USER_ID = "00000000-0000-4000-8000-000000000001";
const SESSION_ID = "00000000-0000-4000-8000-000000000002";
const FACTOR_ID = "00000000-0000-4000-8000-000000000003";
const CHALLENGE_ID = "00000000-0000-4000-8000-000000000004";
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

function accessToken(aal: "aal1" | "aal2", methods: string[]): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256", typ: "JWT" })}.${part({
    sub: USER_ID,
    session_id: SESSION_ID,
    aud: "authenticated",
    role: "authenticated",
    aal,
    amr: methods.map((method) => ({ method, timestamp: 1_800_000_000 })),
    exp: 4_000_000_000,
  })}.c2lnbmF0dXJl`;
}

function user(factors: Array<Record<string, unknown>>) {
  return {
    id: USER_ID,
    aud: "authenticated",
    role: "authenticated",
    email: "ada@example.test",
    app_metadata: {},
    user_metadata: {},
    identities: [],
    factors,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
}

const verifiedFactor = {
  id: FACTOR_ID,
  friendly_name: "Phone",
  factor_type: "totp",
  status: "verified",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:01:00Z",
};

function session(aal: "aal1" | "aal2", methods: string[], factors: Array<Record<string, unknown>>, refresh = "refresh-one") {
  return {
    access_token: accessToken(aal, methods),
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 4_000_000_000,
    refresh_token: refresh,
    user: user(factors),
  };
}

function json(reply: Reply): Response {
  return new Response(JSON.stringify(reply.body), {
    status: reply.status ?? 200,
    headers: { "content-type": "application/json" },
  });
}

describe("auth-js against the Rust MFA contract", () => {
  let client: SupabaseClient;
  let requests: Recorded[];
  let currentUser: ReturnType<typeof user>;
  let route: (request: Recorded) => Reply;

  beforeEach(async () => {
    requests = [];
    currentUser = user([]);
    const values = new Map<string, string>();
    const storage = {
      getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => { values.set(key, value); },
      removeItem: async (key: string) => { values.delete(key); },
    };
    const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const bodyText = await request.text();
      const recorded = {
        method: request.method,
        path: `${url.pathname}${url.search}`,
        body: bodyText ? JSON.parse(bodyText) as Record<string, unknown> : null,
        authorization: request.headers.get("Authorization"),
      };
      requests.push(recorded);
      return json(route(recorded));
    };
    client = createClient("http://rust.local", "anon-key", {
      auth: {
        storage,
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: `mfa-contract-${crypto.randomUUID()}`,
      },
      global: { fetch: fetcher },
    });
    route = (request) => {
      if (request.method === "POST" && request.path === "/auth/v1/token?grant_type=password") {
        return { body: session("aal1", ["password"], currentUser.factors) };
      }
      if (request.method === "GET" && request.path === "/auth/v1/user") return { body: currentUser };
      return { status: 404, body: { code: 404, error_code: "not_found", msg: request.path } };
    };
  });

  async function signIn() {
    const { error } = await client.auth.signInWithPassword({ email: "ada@example.test", password: "Correct-horse-9" });
    expect(error).toBeNull();
  }

  it("discovers AAL from the JWT and groups only verified factors for listFactors", async () => {
    const abandoned = { ...verifiedFactor, id: "00000000-0000-4000-8000-000000000005", status: "unverified" };
    currentUser = user([verifiedFactor, abandoned]);
    await signIn();

    const aal = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(aal.error).toBeNull();
    expect(aal.data).toEqual({
      currentLevel: "aal1",
      nextLevel: "aal2",
      currentAuthenticationMethods: [{ method: "password", timestamp: 1_800_000_000 }],
    });

    const listed = await client.auth.mfa.listFactors();
    expect(listed.error).toBeNull();
    expect(listed.data?.all.map((factor) => factor.id)).toEqual([FACTOR_ID, abandoned.id]);
    expect(listed.data?.totp.map((factor) => factor.id)).toEqual([FACTOR_ID]);
    expect(listed.data?.phone).toEqual([]);
    expect(listed.data?.webauthn).toEqual([]);
    expect(requests.at(-1)).toMatchObject({ method: "GET", path: "/auth/v1/user" });
    expect(requests.at(-1)?.authorization).toBe(`Bearer ${accessToken("aal1", ["password"])}`);
    expect(JSON.stringify(listed.data)).not.toContain(SECRET);
  });

  it("enrols, challenges, verifies, replaces the session, and unenrols with exact HTTP shapes", async () => {
    await signIn();
    route = (request) => {
      if (request.method === "POST" && request.path === "/auth/v1/factors") {
        return { body: {
          id: FACTOR_ID,
          type: "totp",
          friendly_name: request.body?.friendly_name,
          totp: {
            qr_code: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
            secret: SECRET,
            uri: `otpauth://totp/ProtectorCare%3Aada%40example.test?secret=${SECRET}&issuer=ProtectorCare&algorithm=SHA1&digits=6&period=30`,
          },
        } };
      }
      if (request.method === "POST" && request.path === `/auth/v1/factors/${FACTOR_ID}/challenge`) {
        return { body: { id: CHALLENGE_ID, type: "totp", expires_at: 4_000_000_000 } };
      }
      if (request.method === "POST" && request.path === `/auth/v1/factors/${FACTOR_ID}/verify`) {
        return { body: session("aal2", ["password", "totp"], [verifiedFactor], "refresh-two") };
      }
      if (request.method === "DELETE" && request.path === `/auth/v1/factors/${FACTOR_ID}`) {
        return { body: { id: FACTOR_ID } };
      }
      return { status: 404, body: { code: 404, error_code: "not_found", msg: request.path } };
    };

    const events: string[] = [];
    client.auth.onAuthStateChange((event) => { events.push(event); });
    const enrolled = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Phone" });
    expect(enrolled.error).toBeNull();
    expect(enrolled.data?.totp.secret).toBe(SECRET);
    expect(enrolled.data?.totp.qr_code).toBe("data:image/svg+xml;utf-8,<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
    expect(enrolled.data?.totp.uri).toContain("algorithm=SHA1");

    const proved = await client.auth.mfa.challengeAndVerify({ factorId: FACTOR_ID, code: "123456" });
    expect(proved.error).toBeNull();
    expect(proved.data?.refresh_token).toBe("refresh-two");
    expect(proved.data?.user.factors?.[0].status).toBe("verified");
    expect(events).toContain("MFA_CHALLENGE_VERIFIED");
    const stored = await client.auth.getSession();
    expect(stored.data.session?.refresh_token).toBe("refresh-two");
    expect(stored.data.session?.access_token).toBe(accessToken("aal2", ["password", "totp"]));

    const removed = await client.auth.mfa.unenroll({ factorId: FACTOR_ID });
    expect(removed).toEqual({ data: { id: FACTOR_ID }, error: null });
    expect(requests.map((request) => [request.method, request.path])).toEqual([
      ["POST", "/auth/v1/token?grant_type=password"],
      ["POST", "/auth/v1/factors"],
      ["POST", `/auth/v1/factors/${FACTOR_ID}/challenge`],
      ["POST", `/auth/v1/factors/${FACTOR_ID}/verify`],
      ["DELETE", `/auth/v1/factors/${FACTOR_ID}`],
    ]);
    expect(requests[1].body).toEqual({ friendly_name: "Phone", factor_type: "totp" });
    expect(requests[2].body).toEqual({ factorId: FACTOR_ID });
    expect(requests[3].body).toEqual({ challenge_id: CHALLENGE_ID, code: "123456" });
  });
});
