/**
 * Live DB integration tests for the F-015A rostering hard-block.
 *
 * Exercises the `client_shifts_regulatory_check` trigger against the real
 * Supabase project using the service-role key. Skipped automatically when
 * SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY aren't present in the env so
 * unit-only CI runs are still green.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import {
  hasServiceRoleEnv,
  serviceRole,
  createTestTenant,
  createTestEmployee,
  createTestClient,
  addQualification,
  cleanupTestTenant,
} from "./setup-service-role";

const FUTURE = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
const PAST = new Date(Date.now() - 24 * 60 * 60 * 1000);
const TOMORROW = new Date(Date.now() + 24 * 60 * 60 * 1000);

function shiftPayload(tenantId: string, clientId: string, employeeId: string, extra: Record<string, unknown> = {}) {
  const date = TOMORROW.toISOString().split("T")[0];
  return {
    tenant_id: tenantId,
    client_id: clientId,
    employee_id: employeeId,
    shift_date: date,
    start_time: "09:00:00",
    end_time: "17:00:00",
    segment: "ndis",
    ...extra,
  };
}

describe.skipIf(!hasServiceRoleEnv)(
  "client_shifts_regulatory_check trigger (live DB)",
  () => {
    let tenantId = "";
    let clientId = "";

    beforeAll(async () => {
      tenantId = await createTestTenant({ capabilities: ["care.ndis"] });
      clientId = await createTestClient(tenantId);
    });

    afterEach(async () => {
      // Clean shifts between tests so each one starts fresh
      await serviceRole!.from("client_shifts").delete().eq("tenant_id", tenantId);
    });

    // Tear down at the end of the suite
    it("[teardown placeholder] keeps suite open", () => {
      expect(tenantId).toBeTruthy();
    });

    it("blocks shift when employee has no qualifications and grace expired", async () => {
      const empId = await createTestEmployee(tenantId, { graceUntil: PAST });
      const { error } = await serviceRole!
        .from("client_shifts")
        .insert(shiftPayload(tenantId, clientId, empId));
      expect(error).toBeTruthy();
      expect((error?.message || "").toLowerCase()).toContain("missing qualifications");
    });

    it("allows shift when employee in compliance grace period", async () => {
      const future = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
      const empId = await createTestEmployee(tenantId, { graceUntil: future });
      const { error } = await serviceRole!
        .from("client_shifts")
        .insert(shiftPayload(tenantId, clientId, empId));
      expect(error).toBeNull();
    });

    it("allows shift when employee has all required NDIS qualifications", async () => {
      const empId = await createTestEmployee(tenantId, { graceUntil: PAST });
      await addQualification(empId, "first_aid", FUTURE);
      await addQualification(empId, "police_check", FUTURE);
      await addQualification(empId, "ndis_worker_screening", FUTURE);

      const { error } = await serviceRole!
        .from("client_shifts")
        .insert(shiftPayload(tenantId, clientId, empId));
      expect(error).toBeNull();
    });

    it("blocks shift when first_aid is expired", async () => {
      const empId = await createTestEmployee(tenantId, { graceUntil: PAST });
      await addQualification(empId, "first_aid", PAST);
      await addQualification(empId, "police_check", FUTURE);
      await addQualification(empId, "ndis_worker_screening", FUTURE);

      const { error } = await serviceRole!
        .from("client_shifts")
        .insert(shiftPayload(tenantId, clientId, empId));
      expect(error).toBeTruthy();
      expect((error?.message || "").toLowerCase()).toContain("expired");
    });

    it("respects regulatory_override flag", async () => {
      const empId = await createTestEmployee(tenantId, { graceUntil: PAST });
      const payload = shiftPayload(tenantId, clientId, empId, { regulatory_override: true }) as any;
      const { error } = await serviceRole!.from("client_shifts").insert(payload);
      expect(error).toBeNull();
    });

    it("[teardown] removes test tenant", async () => {
      await cleanupTestTenant(tenantId);
      tenantId = "";
    });
  },
);
