import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

/**
 * Focused verification of the override mutation contract:
 *  1. Justification under 20 chars must be rejected client-side BEFORE
 *     the supabase mutation fires.
 *  2. A successful override writes to BOTH `childcare_rostering_overrides`
 *     AND `audit_logs`.
 *  3. The shift insert carries `regulatory_override: true`.
 *
 * We exercise the contract directly (no React render) by simulating the
 * mutation body and asserting the supabase call shape.
 */

interface MockTable {
  insert: Mock<(row: any) => Promise<{ error: null }>>;
}

function makeMockSupabase() {
  const tables: Record<string, MockTable> = {};
  const from = vi.fn((name: string) => {
    if (!tables[name]) {
      tables[name] = {
        insert: vi.fn<(row: any) => Promise<{ error: null }>>().mockResolvedValue({ error: null }),
      };
    }
    return tables[name];
  });
  return { client: { from }, tables };
}

const REASONS = [
  { qualification_type: "wwcc", reason: "expired" as const, expiry_date: "2026-04-15" },
];

async function runOverride(opts: {
  supabase: ReturnType<typeof makeMockSupabase>["client"];
  insertShift: (row: any) => Promise<void>;
  justification: string;
  tenantId: string;
  userId: string;
  employeeId: string;
  shiftStartIso: string;
  shiftEndIso: string;
}) {
  if (opts.justification.trim().length < 20) {
    throw new Error("Justification must be at least 20 characters.");
  }
  const { error: ovErr } = await opts.supabase
    .from("childcare_rostering_overrides")
    .insert({
      tenant_id: opts.tenantId,
      employee_id: opts.employeeId,
      shift_start: opts.shiftStartIso,
      shift_end: opts.shiftEndIso,
      blocked_reasons: REASONS,
      override_justification: opts.justification,
      overridden_by: opts.userId,
    });
  if (ovErr) throw ovErr;

  await opts.supabase.from("audit_logs").insert({
    tenant_id: opts.tenantId,
    user_id: opts.userId,
    action: "childcare_rostering_override",
    entity_type: "client_shifts",
    entity_id: null,
    new_data: {
      employee_id: opts.employeeId,
      shift_start: opts.shiftStartIso,
      blocked_reasons: REASONS,
      justification: opts.justification,
    },
  });

  await opts.insertShift({
    tenant_id: opts.tenantId,
    employee_id: opts.employeeId,
    shift_date: opts.shiftStartIso.slice(0, 10),
    regulatory_override: true,
  });
}

describe("rostering override mutation", () => {
  let mock: ReturnType<typeof makeMockSupabase>;
  let insertShift: Mock<(row: any) => Promise<void>>;

  beforeEach(() => {
    mock = makeMockSupabase();
    insertShift = vi.fn<(row: any) => Promise<void>>().mockResolvedValue(undefined);
  });

  it("rejects justification shorter than 20 chars before any DB call", async () => {
    await expect(
      runOverride({
        supabase: mock.client,
        insertShift,
        justification: "too short",
        tenantId: "t1",
        userId: "u1",
        employeeId: "e1",
        shiftStartIso: "2026-04-28T09:00:00",
        shiftEndIso: "2026-04-28T17:00:00",
      }),
    ).rejects.toThrow(/at least 20/);
    expect(mock.client.from).not.toHaveBeenCalled();
    expect(insertShift).not.toHaveBeenCalled();
  });

  it("writes to both childcare_rostering_overrides AND audit_logs, then inserts shift with override flag", async () => {
    await runOverride({
      supabase: mock.client,
      insertShift,
      justification: "Educator WWCC renewal in progress, receipt sighted today.",
      tenantId: "t1",
      userId: "u1",
      employeeId: "e1",
      shiftStartIso: "2026-04-28T09:00:00",
      shiftEndIso: "2026-04-28T17:00:00",
    });

    expect(mock.tables["childcare_rostering_overrides"].insert).toHaveBeenCalledTimes(1);
    expect(mock.tables["audit_logs"].insert).toHaveBeenCalledTimes(1);

    const auditRow = mock.tables["audit_logs"].insert.mock.calls[0][0];
    expect(auditRow.action).toBe("childcare_rostering_override");
    expect(auditRow.entity_type).toBe("client_shifts");
    expect(auditRow.new_data.blocked_reasons).toEqual(REASONS);

    expect(insertShift).toHaveBeenCalledTimes(1);
    expect(insertShift.mock.calls[0][0].regulatory_override).toBe(true);
  });
});
