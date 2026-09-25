import { describe, it, expect } from "vitest";
import {
  cantSubmit, composeDraft, countdown, distanceLabel, elapsedLabel, emptyDraft, hoursLabel, metresBetween,
  prefillFromNote, prefillSummary, range12, rangeBare, rangeKicker, t12, toCompletePayload,
} from "@/lib/worker-shift";

describe("worker shift formatting", () => {
  it("formats times like the design", () => {
    expect(t12("10:00:00")).toBe("10:00 AM");
    expect(t12("13:00")).toBe("1:00 PM");
    expect(t12("00:15")).toBe("12:15 AM");
    expect(range12("10:00", "13:00")).toBe("10:00 AM – 1:00 PM");
    expect(rangeKicker("15:30", "18:00")).toBe("3:30 – 6:00 PM");
    expect(rangeBare("09:00", "12:00")).toBe("9:00 – 12:00");
  });

  it("counts down to the shift", () => {
    const now = new Date(2026, 7, 12, 9, 35);
    expect(countdown("2026-08-12", "10:00:00", now)).toBe("in 25 min");
    expect(countdown("2026-08-12", "11:40", now)).toBe("in 2 h 5 min");
    expect(countdown("2026-08-12", "09:25", now)).toBe("started 10 min ago");
  });

  it("measures distance", () => {
    const m = metresBetween({ lat: -33.8150, lng: 151.0011 }, { lat: -33.8150, lng: 151.0037 });
    expect(Math.round(m)).toBeGreaterThan(230);
    expect(Math.round(m)).toBeLessThan(250);
    expect(distanceLabel(240.4)).toBe("240 m");
    expect(distanceLabel(3120)).toBe("3.1 km");
  });

  it("shows durations", () => {
    expect(hoursLabel(3.0333)).toBe("3h 02m");
    expect(elapsedLabel(65_000)).toBe("01:05");
    expect(elapsedLabel(3_725_000)).toBe("62:05");
  });
});

describe("completion wizard rules", () => {
  const tasks = [{ label: "Community outing — local library", done: true }, { label: "Meal preparation together", done: false }];

  it("drafts a note from the entries", () => {
    const s = composeDraft("Sarah", { tasks, mood: "Good", meals: "Ate well", mob: null, meds: "Prompted & taken" });
    expect(s).toBe("Sarah received support with community outing — local library. Not completed this shift: meal preparation together. Sarah’s mood appeared good and meals were noted as “ate well”. Medication: prompted & taken. No concerns to escalate beyond this note.");
  });

  it("prefills from the note and skips wellbeing when no incident", () => {
    const r = prefillFromNote("Sarah engaged well. We prepared lunch together. Midday medication was prompted and taken.", { meals: null })!;
    expect(r.skip).toBe(true);
    expect(r.patch).toMatchObject({ mood: "Good", meals: "Ate well", mob: "Independent", incident: "No incident to report", meds: "Prompted & taken", declared: true });
    const f = prefillFromNote("Maria had a minor fall stepping out of the shower with standby support.", { meals: null })!;
    expect(f.skip).toBe(false);
    expect(f.patch.incident).toBeUndefined();
    expect(f.patch.mob).toBe("Assisted");
    expect(prefillFromNote("   ", { meals: null })).toBeNull();
  });

  it("blocks submit until declared and missed supports explained", () => {
    expect(cantSubmit({ declared: false, tasks, missReason: "" })).toBe(true);
    expect(cantSubmit({ declared: true, tasks, missReason: "" })).toBe(true);
    expect(cantSubmit({ declared: true, tasks, missReason: "Declined today" })).toBe(false);
    expect(cantSubmit({ declared: true, tasks: [{ label: "a", done: true }], missReason: "" })).toBe(false);
  });

  it("summarises and builds the payload", () => {
    const d = { ...emptyDraft(["A", "B"]), mood: "Good" as const, meals: "Ate well" as const, incident: "No incident to report" as const, km: "6.4", declared: true };
    expect(prefillSummary(d)).toBe("Mood: Good · Meals: ate well · No incidents · 6.4 km travel · Declared");
    d.tasks[0].done = true; d.missReason = "Client declined"; d.transported = true; d.note = "A long enough progress note.";
    const p = toCompletePayload(d);
    expect(p).toMatchObject({ _km: 6.4, _declared: true, _incident: null, _missed_reason: "Client declined", _transported: true, _wellbeing: { mood: "good", meals: "ate well" } });
    expect(p._supports).toEqual([{ label: "A", done: true }, { label: "B", done: false }]);
  });
});
