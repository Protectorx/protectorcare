// "Talk to a person" when nobody can receive it (src/lib/help/handover.ts): help_handover_route's {to: null}
// says why (round 4, O2) — "no_route", this login can't ask here, or "no_operators", nobody can take questions
// right now — and help_handover's no_support_contacts (the last operator went between the route and Send)
// reads like "no_operators". Neither promises a retry.
import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));

import {
  HANDOVER_NOBODY, HANDOVER_NO_OPERATORS, handOver, handoverNobodyText, handoverRefusal, handoverRoute,
} from "@/lib/help/handover";

describe("hand-over words when nobody can receive it (O2)", () => {
  it("two different sentences, neither a retry promise", () => {
    expect(HANDOVER_NOBODY).toBe("This login can't ask for help here.");
    expect(HANDOVER_NO_OPERATORS).toBe("Nobody is available to take questions right now.");
    for (const t of [HANDOVER_NOBODY, HANDOVER_NO_OPERATORS]) expect(t).not.toMatch(/try again|later|in a minute/i);
  });

  it("reads the route's reason; no reason (an older server) or one it doesn't know is 'this login can't ask here'", () => {
    expect(handoverNobodyText({ reason: "no_operators" })).toBe(HANDOVER_NO_OPERATORS);
    expect(handoverNobodyText({ reason: "no_route" })).toBe(HANDOVER_NOBODY);
    expect(handoverNobodyText({})).toBe(HANDOVER_NOBODY);
    expect(handoverNobodyText({ reason: "No_Operators" as never })).toBe(HANDOVER_NOBODY);
  });

  it("help_handover's no_support_contacts says the same as a 'no_operators' route", async () => {
    expect(handoverRefusal("no_support_contacts")).toBe(HANDOVER_NO_OPERATORS);
    rpc.mockResolvedValueOnce({ data: null, error: { message: "no_support_contacts" } });
    await expect(handOver("c-1", "")).rejects.toThrow(/^Nobody is available to take questions right now\.$/);
  });

  it("hands back the route as the server sent it, reason included", async () => {
    rpc.mockResolvedValueOnce({ data: { to: null, reason: "no_operators" }, error: null });
    await expect(handoverRoute()).resolves.toEqual({ to: null, reason: "no_operators" });
    expect(rpc).toHaveBeenLastCalledWith("help_handover_route", {});
  });
});
