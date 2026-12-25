// EDGE1: the provider-portal edge function answers with the portal RPC's remittances (scoped to the caller's own
// provider, with no client_id; pinned in supabase/tests/provider_portal_data_regression.sql) in every answer, and
// does not read provider_remittances itself. usign-provision-once is a retired stub that only answers 410.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
/** The code without its // comments (the comments explain what the code no longer does). */
const code = (src: string) => src.split(/\r?\n/).filter((l) => !l.trim().startsWith("//")).join("\n");

describe("provider-portal edge function", () => {
  const src = code(read("supabase/functions/provider-portal/index.ts"));

  it("takes the remittances from the RPC, and never reads provider_remittances with the service role itself", () => {
    expect(src).toContain('supabase.rpc("ndis_provider_portal_data", { _user_id: uid })');
    expect(src).not.toMatch(/from\(\s*["']provider_remittances["']\s*\)/);
    expect(src).not.toMatch(/client_id/);
  });

  it("always answers with a remittances list, empty for a login that is no provider's", () => {
    expect(src).toContain("return json({ provider: null, participants: [], remittances: [] }, 200);");
    expect(src).toMatch(/remittances: Array\.isArray\(data\.remittances\) \? data\.remittances : \[\]/);
  });

  it("refuses a call without a user JWT", () => {
    expect(src).toMatch(/if \(!jwt \|\| jwt === anonKey\) return json\(\{ error: "unauthenticated" \}, 401\);/);
  });
});

describe("usign-provision-once is retired", () => {
  const src = code(read("supabase/functions/usign-provision-once/index.ts"));
  it("answers 410 and does nothing else: no client, no secret, no key", () => {
    expect(src).toMatch(/status: 410/);
    expect(src).not.toMatch(/createClient|Deno\.env|crypto\.subtle|usign_set_signing_key/);
  });
  it("is in config.toml behind gateway JWT verification", () => {
    expect(read("supabase/config.toml")).toMatch(/\[functions\.usign-provision-once\]\s*\n\s*verify_jwt = true/);
  });
});
