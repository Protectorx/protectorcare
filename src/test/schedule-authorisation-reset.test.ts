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

  // FIXES5 D16: every note points to where the two sign-offs are given, in the words billing uses.
  const POINTER = "(Subcontractor Claims → Shift authorisations)";

  it("says the shift is back on the list when the database reset it, and where that list is", async () => {
    readBack({ data: { authorization_status: "pending", ...none }, error: null });
    expect(await authorisationResetNote(authorised)).toBe(
      `Its subcontractor authorisation no longer covers it — it's back on the list for the support coordinator and PRTCAS to authorise ${POINTER}.`);
  });

  it("says a leg already given was cleared on a part-authorised shift", async () => {
    readBack({ data: { authorization_status: "pending", ...none }, error: null });
    expect(await authorisationResetNote({ id: "s1", authorization_status: "pending", coordinator_authorized_at: "x", provider_authorized_at: null }))
      .toBe(`The authorisation already given for it was cleared by this change — the support coordinator and PRTCAS give it again ${POINTER}.`);
  });

  it("reports a failed read-back instead of staying quiet", async () => {
    readBack({ data: null, error: { message: "network down" } });
    expect(await authorisationResetNote(authorised)).toBe(
      `Saved, but whether its subcontractor authorisation still holds couldn't be checked (network down) — look for it ${POINTER}.`);
    readBack({ data: null, error: null });
    expect(await authorisationResetNote(authorised)).toBe(
      `Saved, but whether its subcontractor authorisation still holds couldn't be checked — look for it ${POINTER}.`);
  });

  it("billing's awaiting-re-authorisation words use the same pointer", async () => {
    const { BILL_REFUSAL_REASONS, SHIFT_AUTH_POINTER } = await import("@/lib/billing-week");
    expect(SHIFT_AUTH_POINTER).toBe(POINTER);
    expect(BILL_REFUSAL_REASONS.awaiting_reauthorisation.endsWith(` ${POINTER}`)).toBe(true);
  });
});
