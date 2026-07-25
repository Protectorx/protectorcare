import { describe, it, expect } from "vitest";
import { dexCaseId, buildDexSnapshot, buildDexCsv, type RawServiceRecord, type RawDexClient } from "@/lib/dex";

const period = { label: "Jul–Sep 2026", start: "2026-07-01", end: "2026-09-30" };

const clients: RawDexClient[] = [
  { id: "aaaaaaaa-1111-2222-3333-444444444444", date_of_birth: "1948-03-02", city: "Perth", state: "WA", zip_code: "6000", primary_disability: "Dementia" },
  { id: "bbbbbbbb-1111-2222-3333-444444444444", date_of_birth: null, city: "Fremantle", state: "WA", zip_code: "6160", primary_disability: null },
];

const records: RawServiceRecord[] = [
  { id: "s1", client_id: clients[0].id, service_date: "2026-07-04", service_type: "Domestic Assistance", hours: 1.5 },
  { id: "s2", client_id: clients[0].id, service_date: "2026-07-11", service_type: "Domestic Assistance", hours: 2 },
  { id: "s3", client_id: clients[1].id, service_date: "2026-08-01", service_type: "Personal Care", hours: 0.75 },
  { id: "s4", client_id: null, service_date: "2026-08-02", service_type: "Personal Care", hours: 1 },   // no client → dropped
  { id: "s5", client_id: clients[1].id, service_date: null, service_type: "Social Support", hours: 1 },  // no date → dropped
];

describe("dexCaseId", () => {
  it("is stable, uppercase, and strips dashes", () => {
    expect(dexCaseId(clients[0].id)).toBe("CASE-AAAAAAAA");
    expect(dexCaseId(clients[0].id)).toBe(dexCaseId(clients[0].id));
  });
});

describe("buildDexSnapshot", () => {
  const snap = buildDexSnapshot(period, records, clients);

  it("drops records missing a client or a service date (fail-closed)", () => {
    expect(snap.sessionCount).toBe(3);
    expect(snap.sessions.map((s) => s.sessionId).sort()).toEqual(["s1", "s2", "s3"]);
    expect(snap.notes.some((n) => n.includes("2 service record(s) skipped"))).toBe(true);
  });

  it("counts distinct clients + one case per client, and sums hours", () => {
    expect(snap.clientCount).toBe(2);
    expect(snap.caseCount).toBe(2);
    expect(snap.totalHours).toBe(4.25);
    const perth = snap.clients.find((c) => c.clientId === clients[0].id)!;
    expect(perth.sessionCount).toBe(2);
    expect(perth.hasDisability).toBe(true);
  });

  it("breaks down sessions by service type, most-frequent first", () => {
    expect(snap.serviceTypeBreakdown[0]).toMatchObject({ serviceType: "Domestic Assistance", sessions: 2, hours: 3.5 });
    expect(snap.serviceTypeBreakdown.find((b) => b.serviceType === "Personal Care")).toMatchObject({ sessions: 1, hours: 0.75 });
  });

  it("flags a client with no DOB and always warns about uncaptured DEX demographics", () => {
    expect(snap.notes.some((n) => n.includes("1 client(s) have no date of birth"))).toBe(true);
    expect(snap.notes.some((n) => n.includes("Gender, Indigenous status"))).toBe(true);
  });

  it("reports nothing to submit for an empty period", () => {
    const empty = buildDexSnapshot(period, [], clients);
    expect(empty.sessionCount).toBe(0);
    expect(empty.notes[0]).toContain("nothing to report");
  });
});

describe("buildDexCsv", () => {
  const snap = buildDexSnapshot(period, records, clients);
  const csv = buildDexCsv(snap);
  const lines = csv.split("\n");

  it("emits a header + one row per session", () => {
    expect(lines[0]).toBe("CaseId,ClientId,SessionDate,ServiceType,QuantityHours,ClientDOB,ClientSuburb,ClientState,ClientPostcode,ClientHasDisability");
    expect(lines).toHaveLength(1 + snap.sessionCount);
  });

  it("carries client demographics + disability flag onto each session row", () => {
    const s3row = lines.find((l) => l.startsWith("CASE-BBBBBBBB"))!;
    expect(s3row).toContain("Personal Care");
    expect(s3row).toContain("Fremantle");
    expect(s3row.trim().endsWith(",N")).toBe(true); // client bbbb has no disability
  });

  it("escapes a service type containing a comma", () => {
    const snap2 = buildDexSnapshot(period, [{ id: "x", client_id: clients[0].id, service_date: "2026-07-01", service_type: "Meals, delivered", hours: 1 }], clients);
    expect(buildDexCsv(snap2)).toContain('"Meals, delivered"');
  });
});
