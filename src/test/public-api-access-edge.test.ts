// Q57 (SEC6): the public-api edge function serves nothing for a closed organisation and takes no booking unless the
// organisation is open. Its database side (issue_api_token, tenant_access_state) is pinned in
// closed_org_api_and_feeds_regression.sql, and the Rust route's in backend/tests/api/public_api.rs.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const s = readFileSync("supabase/functions/public-api/index.ts", "utf8").replace(/\r\n/g, "\n");
const at = (needle: string) => {
  const i = s.indexOf(needle);
  expect(i, needle).toBeGreaterThan(-1);
  return i;
};

describe("the public-api edge function and an organisation whose subscription has ended", () => {
  it("asks the organisation's access right after the token, and fails closed", () => {
    const resolve = at('db.rpc("resolve_api_token"');
    const ask = at('db.rpc("tenant_access_state", { _tenant_id: ctx.tenant_id })');
    expect(ask).toBeGreaterThan(resolve);
    expect(s.slice(ask, ask + 300)).toContain('if (accessErr) return problem(500, "server_error"');
  });

  it("refuses every route while closed (anything but open or read_only), before any route is served", () => {
    const closed = at('if (access !== "open" && access !== "read_only") {');
    expect(s.slice(closed, closed + 160)).toContain('return problem(403, "organisation_closed", CLOSED_DETAIL);');
    for (const route of ['path === "/v1/provider"', 'path === "/v1/shifts"', 'path === "/v1/claims"',
                         'path === "/v1/participants"', 'path === "/v1/bookings"']) {
      expect(at(route)).toBeGreaterThan(closed);
    }
  });

  it("gives a closed organisation no token, and says so only after the secret is accepted", () => {
    const issued = at('db.rpc("issue_api_token"');
    const closed = at('?.error === "organisation_closed") {');
    expect(closed).toBeGreaterThan(issued);
    expect(closed).toBeLessThan(at('return problem(401, "invalid_client"'));
  });

  it("takes a booking only while open: after the replay, before anything is written", () => {
    const replay = at('{ "Idempotent-Replay": "true" });\n    }\n');
    const check = at('    if (access !== "open") {');
    expect(check).toBeGreaterThan(replay);
    expect(s.slice(check, check + 200)).toContain('return problem(403, "organisation_read_only", READ_ONLY_DETAIL);');
    expect(check).toBeLessThan(at('.from("clinical_appointments")'));
    expect(check).toBeLessThan(at('.from("api_idempotency_keys").insert('));
  });
});
