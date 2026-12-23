// @vitest-environment node
// compliance-doc-download and compliance-business-profile (edge functions) know a signed-in buyer by the email in
// their token (resolveComplianceEmail, supabase/functions/_shared/compliance-identity.ts), and read that buyer's
// purchases and business profile as the service. An auditor login is never such a buyer: create-auditor makes those
// already confirmed, for any address a company administrator types, so an auditor login made for a buyer's address
// was served the buyer's personalised PDFs, their business details and logo stamped in (the same rule as the Rust
// service's compliance_identity and migration 20261217130000).
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buyerEmailFromClaims, type AuditorCheck } from "../../supabase/functions/_shared/compliance-buyer-claims";

const UID = "6f1f4f8e-2b7a-4c55-9a51-1f1c0e3d9a01";

/** A service-role client whose `_is_auditor_login` answers as given, recording what it was asked. */
function admin(answer: { data: unknown; error: unknown } | "throws") {
  const asked: Array<[string, Record<string, unknown>]> = [];
  const client: AuditorCheck = {
    rpc(fn, args) {
      asked.push([fn, args]);
      if (answer === "throws") return Promise.reject(new Error("unreachable"));
      return Promise.resolve(answer);
    },
  };
  return { client, asked };
}

const buyer = { sub: UID, role: "authenticated", email: "  Buyer@Example.COM ", user_metadata: { full_name: "B" } };

describe("a signed-in compliance buyer", () => {
  it("is known by the email on a login that is no auditor's, as the database says", async () => {
    const { client, asked } = admin({ data: false, error: null });
    expect(await buyerEmailFromClaims(client, buyer)).toBe("buyer@example.com");
    expect(asked).toEqual([["_is_auditor_login", { _uid: UID }]]);
  });

  it("is never an auditor login: the role, an assignment or the mark (the database says so)", async () => {
    const { client } = admin({ data: true, error: null });
    expect(await buyerEmailFromClaims(client, buyer)).toBeNull();
  });

  it("is never a login create-auditor made (account_type external_auditor), whatever the database says", async () => {
    const { client } = admin({ data: false, error: null });
    const made = { ...buyer, user_metadata: { full_name: "A", account_type: "external_auditor" } };
    expect(await buyerEmailFromClaims(client, made)).toBeNull();
  });

  it("is refused when the database cannot say (fail closed)", async () => {
    for (const answer of [
      { data: null, error: { message: "permission denied" } },
      { data: null, error: null },
      { data: "false", error: null },
      "throws" as const,
    ]) {
      const { client } = admin(answer);
      expect(await buyerEmailFromClaims(client, buyer), JSON.stringify(answer)).toBeNull();
    }
  });

  it("is not the anon key, a token with no email or no subject, or nothing", async () => {
    const { client } = admin({ data: false, error: null });
    for (const claims of [
      { ...buyer, role: "anon" },
      { ...buyer, role: "service_role" },
      { ...buyer, email: "" },
      { ...buyer, email: undefined },
      { ...buyer, sub: undefined },
      { ...buyer, sub: "" },
      null,
      undefined,
      "authenticated",
    ]) {
      expect(await buyerEmailFromClaims(client, claims), JSON.stringify(claims)).toBeNull();
    }
  });

  it("is what resolveComplianceEmail's sign-in path answers, and nothing else is", () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, "../../supabase/functions/_shared/compliance-identity.ts"),
      "utf8",
    );
    expect(source).toMatch(/import \{ buyerEmailFromClaims \} from '\.\/compliance-buyer-claims\.ts';/);
    expect(source).toMatch(/return await buyerEmailFromClaims\(admin, data\?\.claims\);/);
    // the claims' email is returned only through the rule above
    expect(source).not.toMatch(/claims\.email/);
    // and both functions that serve buyers resolve them through it
    for (const fn of ["compliance-doc-download", "compliance-business-profile"]) {
      const index = fs.readFileSync(path.resolve(__dirname, `../../supabase/functions/${fn}/index.ts`), "utf8");
      expect(index, fn).toMatch(/resolveComplianceEmail\(sb, req, body\)/);
    }
  });
});
