import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: {} }));

import { describeHolidayError, fetchEffectiveHolidays, fetchHolidayDates } from "@/lib/holidays";

function fakeClient(result: { data: unknown; error: { message: string } | null }) {
  const rpc = vi.fn().mockResolvedValue(result);
  return { client: { rpc }, rpc };
}

describe("fetchEffectiveHolidays", () => {
  it("reads the caller organisation's effective calendar through the tenant-scoped RPC", async () => {
    const { client, rpc } = fakeClient({
      data: [
        { holiday_date: "2026-10-05", name: "Labour Day", jurisdiction: "NSW", origin: "shared", holiday_id: "a" },
        { holiday_date: "2026-10-09T00:00:00", name: "Show Day", jurisdiction: "NSW", origin: "organisation", holiday_id: "b" },
      ],
      error: null,
    });
    const rows = await fetchEffectiveHolidays("NSW", "2026-10-01", "2026-10-31", client);
    expect(rpc).toHaveBeenCalledWith("effective_public_holidays", { _jurisdiction: "NSW", _from: "2026-10-01", _to: "2026-10-31" });
    expect(rows.map((r) => r.holiday_date)).toEqual(["2026-10-05", "2026-10-09"]);
    expect(rows[1].origin).toBe("organisation");
  });

  it("passes null jurisdiction so the server uses the organisation's own state", async () => {
    const { client, rpc } = fakeClient({ data: [], error: null });
    await fetchEffectiveHolidays(null, undefined, undefined, client);
    expect(rpc).toHaveBeenCalledWith("effective_public_holidays", { _jurisdiction: null, _from: null, _to: null });
  });

  it("throws instead of returning an empty calendar when the read fails", async () => {
    const { client } = fakeClient({ data: null, error: { message: "boom" } });
    await expect(fetchEffectiveHolidays("VIC", undefined, undefined, client)).rejects.toThrow(/Couldn't load public holidays: boom/);
  });
});

describe("fetchHolidayDates", () => {
  it("returns de-duplicated date strings", async () => {
    const { client } = fakeClient({
      data: [
        { holiday_date: "2026-12-25", name: "Christmas", jurisdiction: "NATIONAL", origin: "shared", holiday_id: "x" },
        { holiday_date: "2026-12-25", name: "Christmas (state)", jurisdiction: "NSW", origin: "shared", holiday_id: "y" },
      ],
      error: null,
    });
    expect(await fetchHolidayDates("NSW", undefined, undefined, client)).toEqual(["2026-12-25"]);
  });

  it("propagates a failed read (never prices a holiday shift at ordinary rates silently)", async () => {
    const { client } = fakeClient({ data: null, error: { message: "permission denied" } });
    await expect(fetchHolidayDates("NSW", undefined, undefined, client)).rejects.toThrow(/permission denied/);
  });
});

describe("describeHolidayError", () => {
  it("maps server refusal codes to actionable messages", () => {
    expect(describeHolidayError(new Error("company_admin_required"))).toMatch(/company admin/);
    expect(describeHolidayError(new Error("organisation_state_unknown"))).toMatch(/timezone/);
    expect(describeHolidayError(new Error("national_holiday_not_editable"))).toMatch(/National/);
    expect(describeHolidayError({ message: "not_a_state_holiday" })).toMatch(/isn't a public holiday/);
    expect(describeHolidayError(new Error("something else"))).toBe("something else");
  });
});
