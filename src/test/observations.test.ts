import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BGL_TIMINGS, FIELDS, KIND_FIELDS, OBSERVATION_KINDS, THRESHOLD_KEYS, breachLabel, emptyKindDraft, kindPayload,
  kindProblems, kindTouched, observationsToSend, summarise, thresholdsPayload, unrecordedSummary,
} from "@/lib/observations";

const sql = readFileSync(join(__dirname, "../../supabase/migrations/20261224000400_client_observations.sql"), "utf8");

describe("observation lists match the migration", () => {
  it("kinds", () => {
    expect(sql).toContain(`check (kind in (${OBSERVATION_KINDS.map((k) => `'${k}'`).join(", ")}))`);
  });
  it("every field's range is the column's check", () => {
    for (const f of Object.values(FIELDS)) {
      const lo = f.dp === 1 ? f.min.toFixed(1) : String(f.min);
      const hi = f.dp === 1 ? f.max.toFixed(1) : String(f.max);
      expect(sql, f.key).toContain(`constraint client_observations_${f.key}_ck check (${f.key} between ${lo} and ${hi})`);
    }
  });
  it("every field's range is the input check's", () => {
    for (const f of Object.values(FIELDS)) {
      const lo = f.dp === 1 ? f.min.toFixed(1) : String(f.min);
      const hi = f.dp === 1 ? f.max.toFixed(1) : String(f.max);
      const re = new RegExp(`\\('${f.key}', '[^']+', r\\.${f.key}(::numeric)?, ${lo.replace(".", "\\.")}(::numeric)?, ${hi.replace(".", "\\.")}(::numeric)?\\)`);
      expect(sql, f.key).toMatch(re);
    }
  });
  it("each kind's fields are the input's", () => {
    for (const k of ["vitals", "glucose", "fluid"] as const) {
      expect(sql).toContain(`when '${k}' then array[${KIND_FIELDS[k].map((f) => `'${f}'`).join(", ")}`);
    }
    expect(sql).toContain("when 'bowel' then array['bowel_opened', 'bristol_type']");
    expect(sql).toContain("when 'weight' then array['weight_kg']");
  });
  it("glucose timings", () => {
    expect(sql).toContain(`check (bgl_timing in (${BGL_TIMINGS.map((t) => `'${t}'`).join(", ")}))`);
  });
  it("threshold keys", () => {
    const m = /v_keys text\[\] := array\[([\s\S]*?)\];/.exec(sql);
    expect(m).not.toBeNull();
    const keys = [...m![1].matchAll(/'([a-z_0-9]+)'/g)].map((x) => x[1]);
    expect(keys.sort()).toEqual([...THRESHOLD_KEYS].sort());
  });
});

describe("kind drafts", () => {
  it("an untouched kind is not sent", () => {
    expect(kindTouched("vitals", emptyKindDraft())).toBe(false);
    expect(kindTouched("vitals", { values: { pulse: "72" } })).toBe(true);
    expect(kindTouched("bowel", { values: {}, bowel_opened: false })).toBe(true);
  });
  it("refuses what the database refuses", () => {
    expect(kindProblems("vitals", { values: { pulse: "400" } })).toEqual(["Pulse must be between 20 and 250."]);
    expect(kindProblems("vitals", { values: { pulse: "72.5" } })).toEqual(["Pulse is a whole number."]);
    expect(kindProblems("vitals", { values: { systolic: "120", diastolic: "120" } })).toEqual(["Diastolic must be lower than systolic."]);
    expect(kindProblems("vitals", { values: {} })).toEqual(["Enter at least one vital signs value."]);
    expect(kindProblems("glucose", { values: {} })).toEqual(["Enter the blood glucose reading."]);
    expect(kindProblems("bowel", { values: {} , bowel_opened: null })).toEqual(["Say whether the bowels were opened."]);
    expect(kindProblems("bowel", { values: { bristol_type: "4" }, bowel_opened: false })).toEqual(["A Bristol type goes with a bowel motion."]);
    expect(kindProblems("vitals", { values: { temperature: "37.2", spo2: "97" } })).toEqual([]);
  });
  it("builds the payload", () => {
    expect(kindPayload("vitals", { values: { systolic: "128", diastolic: "82", pulse: "" } })).toEqual({ kind: "vitals", systolic: 128, diastolic: 82 });
    expect(kindPayload("glucose", { values: { bgl: "6.2" }, bgl_timing: "fasting", note: " ok " })).toEqual({ kind: "glucose", bgl: 6.2, bgl_timing: "fasting", note: "ok" });
    expect(kindPayload("bowel", { values: { bristol_type: "4" }, bowel_opened: true })).toEqual({ kind: "bowel", bristol_type: 4, bowel_opened: true });
  });
});

describe("display", () => {
  it("breach labels", () => {
    expect(breachLabel("systolic_high")).toBe("Systolic high");
    expect(breachLabel("spo2_low")).toBe("SpO2 low");
    expect(breachLabel("resp_rate_high")).toBe("Respiratory rate high");
  });
  it("summaries", () => {
    const base = { systolic: null, diastolic: null, pulse: null, resp_rate: null, temperature: null, spo2: null, bgl: null, bristol_type: null, fluid_in_ml: null, fluid_out_ml: null, weight_kg: null, bgl_timing: null, bowel_opened: null };
    expect(summarise({ ...base, kind: "vitals", systolic: 128, diastolic: 82, spo2: 97 })).toBe("BP 128/82 · SpO2 97%");
    expect(summarise({ ...base, kind: "bowel", bowel_opened: true, bristol_type: 4 })).toBe("opened, Bristol type 4");
    expect(summarise({ ...base, kind: "glucose", bgl: 6, bgl_timing: "fasting" })).toBe("6.0 mmol/L · fasting");
  });
});

describe("thresholds", () => {
  it("empty boxes clear, bad values and order are refused", () => {
    const ok = thresholdsPayload({ systolic_min: "90", systolic_max: "160", spo2_min: "" });
    expect(ok.problems).toEqual([]);
    expect(ok.payload.systolic_min).toBe(90);
    expect(ok.payload.spo2_min).toBeNull();
    expect(thresholdsPayload({ pulse_min: "100", pulse_max: "100" }).problems).toEqual(["Pulse: the minimum must be below the maximum."]);
    expect(thresholdsPayload({ temperature_max: "50" }).problems).toEqual(["Temperature thresholds must be between 30 and 45."]);
  });
});

describe("the phone's submit", () => {
  it("sends only touched active charts, and stops at the first problem", () => {
    expect(observationsToSend(["vitals", "glucose"], { vitals: { values: { pulse: "70" } }, weight: { values: { weight_kg: "80" } } }))
      .toEqual({ payload: [{ kind: "vitals", pulse: 70 }], problem: null });
    expect(observationsToSend(["vitals"], {})).toEqual({ payload: [], problem: null });
    expect(observationsToSend(["vitals"], { vitals: { values: { pulse: "400" } } }).problem).toBe("Vital signs: Pulse must be between 20 and 250.");
  });
});

describe("round 2 rules", () => {
  it("a glucose timing alone counts as entered", () => {
    expect(kindTouched("glucose", { values: {}, bgl_timing: "fasting" })).toBe(true);
    expect(kindProblems("glucose", { values: {}, bgl_timing: "fasting" })).toEqual(["Enter the blood glucose reading."]);
  });
  it("one decimal place where the database keeps one", () => {
    expect(kindProblems("vitals", { values: { temperature: "36.05" } })).toEqual(["Temperature has at most one decimal place."]);
    expect(kindProblems("vitals", { values: { temperature: "36.5" } })).toEqual([]);
  });
  it("whole-number thresholds", () => {
    expect(thresholdsPayload({ pulse_min: "99.6", pulse_max: "120" }).problems).toEqual(["Pulse thresholds are whole numbers."]);
    expect(thresholdsPayload({ temperature_min: "44.96", temperature_max: "45" }).problems).toEqual(["Temperature: the minimum must be below the maximum."]);
  });
  it("what goes into the note when completing without them", () => {
    expect(unrecordedSummary(["vitals", "weight"], { vitals: { values: { systolic: "200", diastolic: "110" } } }))
      .toBe("Observations taken but not recorded in the charts: Vital signs: BP 200/110.");
    expect(unrecordedSummary(["vitals"], {})).toBeNull();
  });
});
