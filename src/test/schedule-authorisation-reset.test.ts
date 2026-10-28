import { describe, expect, it, vi, beforeEach } from "vitest";

const from = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({
  dbRpc: vi.fn(),
  dbUntyped: { from: (...args: unknown[]) => from(...args) },
}));

import { authorisationResetNote } from "@/lib/schedule-actions";

// The read-back the note makes: client_shifts.select(...).eq("id", ...).maybeSingle()
const readBack = (result: { data: unknown; error: unknown }) => {
  const maybeSingle = vi.fn().mockResolvedValue(result);
  from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle }) }) });
  return maybeSingle;
};
const none = { coordinator_authorized_at: null, provider_authorized_at: null };
const authorised = { id: "s1", authorization_status: "authorized", coordinator_authorized_at: "2026-10-28T01:00:00Z", provider_authorized_at: "2026-10-28T02:00:00Z" };

describe("schedule: a saved change that resets a subcontractor authorisation says so", () => {
  beforeEach(() => from.mockReset());

  it("says nothing, and reads nothing, for a shift with no authorisation given", async () => {
    expect(await authorisationResetNote({ id: "s1", authorization_status: "pending", ...none })).toBeUndefined();
    expect(await authorisationResetNote({ id: "s1", authorization_status: null, ...none })).toBeUndefined();
    expect(from).not.toHaveBeenCalled();
  });

  it("says nothing when the authorisation still holds", async () => {
    readBack({ data: { authorization_status: "authorized", coordinator_authorized_at: "x", provider_authorized_at: "y" }, error: null });
    expect(await authorisationResetNote(authorised)).toBeUndefined();
    expect(from).toHaveBeenCalledWith("client_shifts");
  });

  it("says the shift is back in the queue when the database reset it", async () => {
    readBack({ data: { authorization_status: "pending", ...none }, error: null });
    expect(await authorisationResetNote(authorised)).toMatch(/back in the shift authorisation queue/);
  });

  it("says a leg already given was cleared on a part-authorised shift", async () => {
    readBack({ data: { authorization_status: "pending", ...none }, error: null });
    expect(await authorisationResetNote({ id: "s1", authorization_status: "pending", coordinator_authorized_at: "x", provider_authorized_at: null }))
      .toMatch(/already given for it was cleared/);
  });

  it("reports a failed read-back instead of staying quiet", async () => {
    readBack({ data: null, error: { message: "network down" } });
    expect(await authorisationResetNote(authorised)).toMatch(/couldn't be checked \(network down\)/);
  });
});
