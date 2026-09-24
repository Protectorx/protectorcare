/**
 * Segment-aware worker screening.
 *
 * The live defect: every role template required `worker_screening` — an NDIS Worker
 * Screening Check — so an AGED-CARE worker was permanently "shift-blocked" against a
 * check their scheme never asks for. Under the Aged Care Quality and Safety Commission
 * the requirement is a National Police Certificate, and an NDIS Worker Screening
 * clearance is ACCEPTED in its place.
 *
 * These tests pin: NDIS defaults unchanged, aged-care defaults ask for the police check,
 * the clearance substitutes ONE WAY only, and a stale substitute never masks a gap.
 */
import { describe, it, expect } from "vitest";
import {
  ROLE_TEMPLATES,
  ROLE_TEMPLATES_AGED_CARE,
  ROLE_TEMPLATES_BY_SEGMENT,
  SEGMENT_DOC_ALTERNATIVES,
  docLabel,
  docLabelFor,
  effectiveRoleTemplates,
  requiredDocCodesForWorker,
  workerComplianceStatus,
  type RoleKey,
} from "@/lib/compliance-docs";

const ROLES: RoleKey[] = ["support_worker", "coordinator", "registered_nurse", "team_leader", "default"];

describe("role defaults per segment", () => {
  it("NDIS defaults are unchanged — every role still holds the NDIS Worker Screening Check", () => {
    for (const role of ROLES) {
      expect(ROLE_TEMPLATES[role].required).toContain("worker_screening");
    }
    expect(ROLE_TEMPLATES_BY_SEGMENT.ndis).toBe(ROLE_TEMPLATES);
  });

  it("aged-care defaults require the police check and NOT the NDIS screening check", () => {
    for (const role of ROLES) {
      const required = ROLE_TEMPLATES_AGED_CARE[role].required;
      expect(required).toContain("police_check");
      expect(required).not.toContain("worker_screening");
    }
  });

  it("aged care keeps every non-screening requirement of the matching NDIS role", () => {
    for (const role of ROLES) {
      const ndisOther = ROLE_TEMPLATES[role].required.filter((c) => c !== "worker_screening");
      expect(ROLE_TEMPLATES_AGED_CARE[role].required).toEqual(expect.arrayContaining(ndisOther));
    }
  });

  it("requiredDocCodesForWorker follows the segment, defaulting to NDIS when omitted", () => {
    expect(requiredDocCodesForWorker({ position: "Support Worker" })).toContain("worker_screening");
    expect(requiredDocCodesForWorker({ position: "Support Worker", segment: "ndis" })).toContain("worker_screening");

    const aged = requiredDocCodesForWorker({ position: "Support Worker", segment: "aged_care" });
    expect(aged).not.toContain("worker_screening");
    expect(aged).toContain("police_check");
  });

  it("conditionals still stack on the aged-care defaults", () => {
    const codes = requiredDocCodesForWorker({
      position: "Care Worker", segment: "aged_care",
      isSubcontractor: true, transportsParticipants: true,
    });
    expect(codes).toEqual(expect.arrayContaining([
      "police_check", "public_liability", "professional_indemnity", "workcover",
      "drivers_licence", "car_insurance",
    ]));
    expect(codes).not.toContain("worker_screening");
    expect(new Set(codes).size).toBe(codes.length); // no dupes
  });

  it("a tenant override still replaces the role's set, per segment", () => {
    const codes = requiredDocCodesForWorker(
      { position: "Support Worker", segment: "aged_care" },
      { support_worker: ["police_check", "vaccination"] },
    );
    expect(codes).toEqual(expect.arrayContaining(["police_check", "vaccination"]));
    expect(codes).not.toContain("manual_handling");
  });

  it("effectiveRoleTemplates starts from the segment's defaults", () => {
    expect(effectiveRoleTemplates(null, "ndis").support_worker.required).toContain("worker_screening");
    expect(effectiveRoleTemplates(null, "aged_care").support_worker.required).not.toContain("worker_screening");
    // No segment argument keeps the historical NDIS behaviour.
    expect(effectiveRoleTemplates(null).support_worker.required).toContain("worker_screening");
  });
});

describe("docLabelFor", () => {
  it("keeps the NDIS labels", () => {
    expect(docLabelFor("worker_screening", "ndis")).toBe("NDIS Worker Screening Check");
    expect(docLabelFor("police_check", "ndis")).toBe("National Police Check");
    expect(docLabelFor("worker_screening")).toBe(docLabel("worker_screening"));
  });

  it("names both acceptable evidences on the aged-care police check", () => {
    expect(docLabelFor("police_check", "aged_care")).toBe("Police check or NDIS Worker Screening clearance");
    expect(docLabelFor("worker_screening", "aged_care")).toBe("NDIS Worker Screening clearance");
  });

  it("falls through to the shared catalogue for everything else", () => {
    expect(docLabelFor("first_aid_cpr", "aged_care")).toBe("First Aid & CPR");
    expect(docLabelFor("first_aid_cpr", "ndis")).toBe("First Aid & CPR");
  });
});

describe("screening equivalence in workerComplianceStatus", () => {
  const today = "2026-09-24";
  const future = "2027-09-24";
  const past = "2026-01-01";

  it("aged care: an NDIS Worker Screening clearance satisfies the police-check requirement", () => {
    const r = workerComplianceStatus(
      ["police_check"],
      [{ document_type: "worker_screening", expiry_date: future }],
      { todayISO: today, segment: "aged_care" },
    );
    expect(r.docs[0].state).toBe("valid");
    expect(r.compliant).toBe(true);
  });

  it("NDIS: a police check does NOT satisfy the NDIS Worker Screening requirement", () => {
    const r = workerComplianceStatus(
      ["worker_screening"],
      [{ document_type: "police_check", expiry_date: future }],
      { todayISO: today, segment: "ndis" },
    );
    expect(r.docs[0].state).toBe("missing");
    expect(r.compliant).toBe(false);
  });

  it("omitting the segment applies no substitution at all", () => {
    const r = workerComplianceStatus(
      ["police_check"],
      [{ document_type: "worker_screening", expiry_date: future }],
      { todayISO: today },
    );
    expect(r.docs[0].state).toBe("missing");
  });

  it("an EXPIRED substitute is reported expired — it never masks the gap", () => {
    const r = workerComplianceStatus(
      ["police_check"],
      [{ document_type: "worker_screening", expiry_date: past }],
      { todayISO: today, segment: "aged_care" },
    );
    expect(r.docs[0].state).toBe("expired");
    expect(r.compliant).toBe(false);
  });

  it("the required doc itself wins over the substitute when both are held", () => {
    const r = workerComplianceStatus(
      ["police_check"],
      [
        { document_type: "police_check", expiry_date: past },        // the real one, expired
        { document_type: "worker_screening", expiry_date: future },  // substitute, valid
      ],
      { todayISO: today, segment: "aged_care" },
    );
    // The primary is on file and expired — that is the honest state.
    expect(r.docs[0].state).toBe("expired");
  });

  it("aged-care labels reach the per-doc rows", () => {
    const r = workerComplianceStatus(["police_check"], [], { todayISO: today, segment: "aged_care" });
    expect(r.docs[0].label).toBe("Police check or NDIS Worker Screening clearance");
  });

  it("the substitution table is one-directional by construction", () => {
    expect(SEGMENT_DOC_ALTERNATIVES.ndis).toEqual({});
    expect(SEGMENT_DOC_ALTERNATIVES.aged_care.police_check).toEqual(["worker_screening"]);
    expect(SEGMENT_DOC_ALTERNATIVES.aged_care.worker_screening).toBeUndefined();
  });
});
