import { describe, it, expect } from "vitest";
import {
  normalizeRole,
  requiredDocCodesForWorker,
  workerComplianceStatus,
  reminderBucket,
  ROLE_TEMPLATES,
} from "@/lib/compliance-docs";

describe("normalizeRole", () => {
  it("maps free-text positions to role templates", () => {
    expect(normalizeRole("Disability Support Worker")).toBe("support_worker");
    expect(normalizeRole("Registered Nurse")).toBe("registered_nurse");
    expect(normalizeRole("RN")).toBe("registered_nurse");
    expect(normalizeRole("Support Coordinator")).toBe("coordinator");
    expect(normalizeRole("Team Leader")).toBe("team_leader");
    expect(normalizeRole("Chef")).toBe("default");
    expect(normalizeRole(null)).toBe("default");
  });
});

describe("requiredDocCodesForWorker", () => {
  it("uses the role template", () => {
    const codes = requiredDocCodesForWorker({ position: "Support Worker" });
    expect(codes).toEqual(expect.arrayContaining(ROLE_TEMPLATES.support_worker.required));
  });
  it("adds subcontractor insurances", () => {
    const codes = requiredDocCodesForWorker({ position: "Support Worker", isSubcontractor: true });
    expect(codes).toEqual(expect.arrayContaining(["public_liability", "professional_indemnity", "workcover"]));
  });
  it("adds transport + WWCC conditionals without duplicating", () => {
    const codes = requiredDocCodesForWorker({ position: "Support Worker", transportsParticipants: true, worksWithChildren: true });
    expect(codes).toContain("drivers_licence");
    expect(codes).toContain("car_insurance");
    expect(codes).toContain("working_with_children");
    expect(new Set(codes).size).toBe(codes.length); // no dupes
  });
  it("RN requires AHPRA registration", () => {
    expect(requiredDocCodesForWorker({ position: "Registered Nurse" })).toContain("ahpra_registration");
  });
  it("tenant overrides replace a role's required set", () => {
    const codes = requiredDocCodesForWorker(
      { position: "Support Worker" },
      { support_worker: ["worker_screening", "vaccination"] },
    );
    expect(codes).toContain("vaccination");
    expect(codes).not.toContain("manual_handling"); // no longer required for this tenant
  });
  it("ignores invalid doc codes in an override and keeps other roles on defaults", () => {
    const codes = requiredDocCodesForWorker(
      { position: "Coordinator" },
      { support_worker: ["not_a_real_code"] }, // override for a different role + invalid code
    );
    expect(codes).toEqual(expect.arrayContaining(["worker_screening", "police_check", "cert_iv"]));
  });
});

describe("workerComplianceStatus", () => {
  const today = "2026-07-19";
  const required = ["worker_screening", "police_check", "first_aid_cpr"];

  it("flags missing required docs and marks the worker non-compliant", () => {
    const r = workerComplianceStatus(required, [
      { document_type: "worker_screening", expiry_date: "2027-01-01" },
    ], { todayISO: today });
    expect(r.missing).toBe(2);
    expect(r.compliant).toBe(false);
    expect(r.docs.find((d) => d.code === "police_check")?.state).toBe("missing");
  });

  it("classifies valid / expiring(90) / expired", () => {
    const r = workerComplianceStatus(required, [
      { document_type: "worker_screening", expiry_date: "2027-07-19" }, // ~1yr → valid
      { document_type: "police_check", expiry_date: "2026-08-30" },     // ~42d → expiring
      { document_type: "first_aid_cpr", expiry_date: "2026-07-01" },    // past → expired
    ], { todayISO: today });
    expect(r.docs.find((d) => d.code === "worker_screening")?.state).toBe("valid");
    expect(r.docs.find((d) => d.code === "police_check")?.state).toBe("expiring");
    expect(r.docs.find((d) => d.code === "first_aid_cpr")?.state).toBe("expired");
    expect(r.expired).toBe(1);
    expect(r.expiring).toBe(1);
    expect(r.compliant).toBe(false);
  });

  it("is compliant when everything present and valid", () => {
    const r = workerComplianceStatus(required, required.map((c) => ({ document_type: c, expiry_date: "2028-01-01" })), { todayISO: today });
    expect(r.compliant).toBe(true);
    expect(r.missing).toBe(0);
  });

  it("uses the latest-expiry doc when a cert was renewed", () => {
    const r = workerComplianceStatus(["first_aid_cpr"], [
      { document_type: "first_aid_cpr", expiry_date: "2026-07-01" }, // old expired
      { document_type: "first_aid_cpr", expiry_date: "2028-07-01" }, // renewed
    ], { todayISO: today });
    expect(r.docs[0].state).toBe("valid");
  });

  it("treats a no-expiry present doc as valid", () => {
    const r = workerComplianceStatus(["police_check"], [{ document_type: "police_check", expiry_date: null }], { todayISO: today });
    expect(r.docs[0].state).toBe("valid");
  });
});

describe("reminderBucket", () => {
  it("buckets days-until-expiry into 90/60/30/expired urgency bands", () => {
    expect(reminderBucket(120)).toBeNull();
    expect(reminderBucket(90)).toBe(90);
    expect(reminderBucket(75)).toBe(90); // 61-90 band
    expect(reminderBucket(60)).toBe(60);
    expect(reminderBucket(45)).toBe(60); // 31-60 band
    expect(reminderBucket(30)).toBe(30);
    expect(reminderBucket(10)).toBe(30); // 1-30 band
    expect(reminderBucket(-1)).toBe(0);  // expired
  });
});
