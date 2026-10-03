import { beforeEach, describe, expect, it } from "vitest";
import {
  EMPTY_DRAFT, checkInMessage, clearDraft, completionProblems, groupByDay, loadDraft, saveDraft, toCompletionPayload, workerMobileError,
} from "@/lib/worker-mobile";

describe("worker mobile completion wizard", () => {
  const ok = { ...EMPTY_DRAFT, note: "Went to the library and chose two books.", declared: true };

  it("gates each step", () => {
    expect(completionProblems(EMPTY_DRAFT)[0]).toHaveLength(1);
    expect(completionProblems(ok).every((p) => p.length === 0)).toBe(true);
    expect(completionProblems({ ...ok, incident: true, incidentDescription: "short" })[1]).toHaveLength(1);
    expect(completionProblems({ ...ok, km: "-3" })[2][0]).toMatch(/Kilometres/);
    expect(completionProblems({ ...ok, declared: false })[2][0]).toMatch(/declaration/);
  });

  it("builds the server payload, dropping empty wellbeing and a cleared incident", () => {
    expect(toCompletionPayload({ ...ok, mood: "good", km: "6.4" })).toEqual({
      _note: ok.note, _wellbeing: { mood: "good" }, _km: 6.4, _declared: true, _incident: null,
    });
    const p = toCompletionPayload({ ...ok, incident: true, incidentSeverity: "moderate", incidentType: "behavioural", incidentDescription: " Distressed by noise at the library. " });
    expect(p._incident).toEqual({ severity: "moderate", type: "behavioural", description: "Distressed by noise at the library." });
    expect(p._km).toBeNull();
  });

  describe("draft persistence", () => {
    beforeEach(() => {
      if (typeof localStorage !== 'undefined' && localStorage.clear) {
        localStorage.clear();
      } else if (typeof localStorage !== 'undefined') {
        Object.keys(localStorage).forEach(key => localStorage.removeItem(key));
      }
    });
    it("survives a reload until cleared", () => {
      saveDraft("s1", { ...EMPTY_DRAFT, note: "half written" });
      expect(loadDraft("s1").note).toBe("half written");
      expect(loadDraft("s2")).toEqual(EMPTY_DRAFT);
      clearDraft("s1");
      expect(loadDraft("s1")).toEqual(EMPTY_DRAFT);
    });
  });
});

describe("worker mobile messages", () => {
  it("explains geofence and compliance refusals without jargon", () => {
    expect(checkInMessage({ ok: true })).toBeNull();
    expect(checkInMessage({ ok: false, reason: "outside_geofence", distance: 1700, radius: 100 })).toMatch(/1700 m .* 100 m/);
    expect(workerMobileError(new Error("compliance_blocked:a required screening/compliance document is missing, invalid or expired"))).toMatch(/^You can't start shifts/);
    expect(workerMobileError(new Error("location_required"))).toMatch(/Turn on location/);
    expect(workerMobileError({ message: "declaration_required" })).toMatch(/declaration/);
  });

  it("never mentions AI in worker-facing copy", () => {
    const all = [
      checkInMessage({ ok: false, reason: "outside_geofence", distance: 1, radius: 1 }),
      ...["compliance_blocked:x", "location_required", "declaration_required", "note_too_short"].map((m) => workerMobileError(new Error(m))),
    ].join(" ");
    expect(all).not.toMatch(/\bAI\b/);
  });

  it("groups the roster by day", () => {
    expect(groupByDay([{ shift_date: "2026-09-26", id: "a" }, { shift_date: "2026-09-26", id: "b" }, { shift_date: "2026-09-27", id: "c" }]).map(([d, r]) => [d, r.length]))
      .toEqual([["2026-09-26", 2], ["2026-09-27", 1]]);
  });
});

import { withinShiftWindow } from "@/lib/worker-mobile";
describe("shift check-in window", () => {
  const at = (iso: string) => new Date(iso);
  it("opens 2h before start and closes 2h after end", () => {
    expect(withinShiftWindow("2026-09-26", "09:00", "11:00", at("2026-09-26T07:00:00"))).toBe(true);
    expect(withinShiftWindow("2026-09-26", "09:00", "11:00", at("2026-09-26T06:59:00"))).toBe(false);
    expect(withinShiftWindow("2026-09-26", "09:00", "11:00", at("2026-09-26T13:00:00"))).toBe(true);
    expect(withinShiftWindow("2026-09-26", "09:00", "11:00", at("2026-09-26T13:01:00"))).toBe(false);
    expect(withinShiftWindow("2026-09-27", "09:00", "11:00", at("2026-09-26T10:00:00"))).toBe(false);
  });
  it("handles overnight shifts and missing times", () => {
    expect(withinShiftWindow("2026-09-26", "22:00", "06:00", at("2026-09-27T05:30:00"))).toBe(true);
    expect(withinShiftWindow("2026-09-26", null, null, at("2030-01-01T00:00:00"))).toBe(true);
  });
});
