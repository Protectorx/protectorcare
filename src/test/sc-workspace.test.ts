import { describe, expect, it } from "vitest";
import {
  boardColumns, compileReport, goalTag, goalTimeline, inboxRows, instrumentTone, nextStage, prevStage, reportPeriod,
  scError, sortInstruments, stageEvidence, stageWarning, type Instrument, type ScGoal, type ScRequest,
} from "@/lib/sc-workspace";

const req = (o: Partial<ScRequest>): ScRequest => ({
  id: "r", entity_id: "e", entity_name: "SC", participant_id: "p", participant_name: "Sarah", source: "tenant_referral",
  reference: null, plan_start: null, plan_end: null, region: null, details: null, status: "accepted", stage: "referral",
  decision_notes: null, decided_at: null, created_at: "2026-09-01T00:00:00Z", referred_by: "Harbour Care",
  has_consent: false, has_agreement: false, has_booking: false, ...o,
});
const goal = (o: Partial<ScGoal>): ScGoal => ({
  goal_id: "g", goal_text: "Catch the bus", category: "daily_living", status: "active", target_date: null,
  progress_notes: null, plan_start: null, plan_end: null, notes: [], ...o,
});

describe("sc onboarding board", () => {
  it("steps through the stages in order", () => {
    expect(nextStage("referral")).toBe("consent");
    expect(nextStage("active")).toBeNull();
    expect(prevStage("referral")).toBeNull();
    expect(prevStage("booking")).toBe("agreement");
  });

  it("only shows accepted requests, in their column", () => {
    const cols = boardColumns([req({ id: "a", stage: "consent" }), req({ id: "b", status: "new" }), req({ id: "c", status: "declined" })]);
    expect(cols.map((c) => c.items.map((i) => i.id))).toEqual([[], ["a"], [], [], []]);
  });

  it("warns when moving past a stage with no evidence on record", () => {
    expect(stageWarning(req({}), "consent")).toBeNull();
    expect(stageWarning(req({}), "agreement")).toMatch(/consent/);
    expect(stageWarning(req({ has_consent: true }), "booking")).toMatch(/agreement/);
    expect(stageWarning(req({ has_consent: true, has_agreement: true, has_booking: true }), "active")).toBeNull();
    // external RFS: no participant record yet, so nothing to check
    expect(stageWarning(req({ participant_id: null }), "active")).toBeNull();
    expect(stageEvidence(req({ participant_id: null }))).toEqual([]);
  });

  it("splits the inbox into new and decided", () => {
    const { open, decided } = inboxRows([req({ id: "n", status: "new" }), req({ id: "d", status: "declined" })]);
    expect(open.map((r) => r.id)).toEqual(["n"]);
    expect(decided.map((r) => r.id)).toEqual(["d"]);
  });
});

describe("sc goals", () => {
  it("maps statuses to design tags, defaulting to progressing", () => {
    expect(goalTag("achieved").label).toBe("Achieved");
    expect(goalTag("at_risk").tone).toBe("accent");
    expect(goalTag("something_new").label).toBe("Progressing");
    expect(goalTag(null).label).toBe("Progressing");
  });

  it("builds a newest-first timeline across goals", () => {
    const t = goalTimeline([
      goal({ goal_text: "A", notes: [{ id: "1", content: "old", note_type: null, created_at: "2026-08-01T00:00:00Z" }] }),
      goal({ goal_text: "B", notes: [{ id: "2", content: "new", note_type: null, created_at: "2026-09-01T00:00:00Z" }] }),
    ]);
    expect(t.map((n) => `${n.goal}:${n.content}`)).toEqual(["B:new", "A:old"]);
  });
});

describe("sc report builder", () => {
  it("covers 8 weeks for a progress report, plan-to-date otherwise", () => {
    expect(reportPeriod("8-week progress", "2026-09-25", "2026-03-01")).toEqual({ from: "2026-07-31", to: "2026-09-25" });
    expect(reportPeriod("Mid-term review", "2026-09-25", "2026-03-01")).toEqual({ from: "2026-03-01", to: "2026-09-25" });
    expect(reportPeriod("Reassessment", "2026-09-25", null).from).toBe("2026-07-31");
  });

  it("compiles only the chosen sections from records and leaves recommendations to the coordinator", () => {
    const out = compileReport(["Goals & progress", "Supports delivered", "Recommendations", "Risks & incidents"], {
      goals: [goal({ notes: [{ id: "1", content: "Bus with one prompt.", note_type: null, created_at: "2026-09-01T00:00:00Z" }] })],
      delivery: { shifts: 14, hours: 42.2, cancelled: 1, workers: 1, incidents: 0, first_shift: null, last_shift: null },
      budget: [], elapsedPct: 46,
    });
    expect(out.map((b) => b.h)).toEqual(["Goals & progress", "Supports delivered", "Recommendations", "Risks & incidents"]);
    expect(out[0].body).toContain("Bus with one prompt.");
    expect(out[1].body).toBe("14 shifts delivered (42.2 h) by 1 worker; 1 cancelled.");
    expect(out[2].body).toBe("");
    expect(out[3].body).toMatch(/No incidents/);
  });
});

describe("sc agreements", () => {
  it("puts gaps and pending instruments first", () => {
    const i = (participant_name: string, status: string): Instrument => ({ participant_id: participant_name, participant_name, kind: "consent", instrument: "x", status, expires_at: null, granted_at: null });
    expect(sortInstruments([i("Ann", "Granted"), i("Zed", "Not yet given"), i("Bob", "Expiring")]).map((r) => r.participant_name)).toEqual(["Bob", "Zed", "Ann"]);
    expect(instrumentTone("Signature awaited")).toBe("accent");
    expect(instrumentTone("Active")).toBe("neutral");
  });

  it("translates server errors", () => {
    expect(scError(new Error("reason_required"))).toMatch(/reason/);
    expect(scError(new Error("boom"))).toBe("boom");
  });
});
