// Clinical observation charts (P03): the kinds, their fields and ranges, and the client thresholds. The database
// (supabase/migrations/20261224000400_client_observations.sql) is the source of truth; src/test/observations.test.ts
// pins these lists and ranges to it.

export type ObservationKind = "vitals" | "glucose" | "bowel" | "fluid" | "weight";

export const OBSERVATION_KINDS: ObservationKind[] = ["vitals", "glucose", "bowel", "fluid", "weight"];

export const KIND_LABEL: Record<ObservationKind, string> = {
  vitals: "Vital signs",
  glucose: "Blood glucose",
  bowel: "Bowel",
  fluid: "Fluid balance",
  weight: "Weight",
};

export type NumericField =
  | "systolic" | "diastolic" | "pulse" | "resp_rate" | "temperature" | "spo2"
  | "bgl" | "bristol_type" | "fluid_in_ml" | "fluid_out_ml" | "weight_kg";

export interface FieldDef {
  key: NumericField;
  label: string;
  short: string;
  unit: string;
  min: number;
  max: number;
  /** decimal places the database keeps (0: whole numbers) */
  dp: 0 | 1;
}

export const FIELDS: Record<NumericField, FieldDef> = {
  systolic: { key: "systolic", label: "Systolic blood pressure", short: "Systolic", unit: "mmHg", min: 40, max: 300, dp: 0 },
  diastolic: { key: "diastolic", label: "Diastolic blood pressure", short: "Diastolic", unit: "mmHg", min: 20, max: 200, dp: 0 },
  pulse: { key: "pulse", label: "Pulse", short: "Pulse", unit: "bpm", min: 20, max: 250, dp: 0 },
  resp_rate: { key: "resp_rate", label: "Respiratory rate", short: "Resp", unit: "/min", min: 4, max: 80, dp: 0 },
  temperature: { key: "temperature", label: "Temperature", short: "Temp", unit: "°C", min: 30, max: 45, dp: 1 },
  spo2: { key: "spo2", label: "Oxygen saturation", short: "SpO2", unit: "%", min: 50, max: 100, dp: 0 },
  bgl: { key: "bgl", label: "Blood glucose", short: "BGL", unit: "mmol/L", min: 0.5, max: 40, dp: 1 },
  bristol_type: { key: "bristol_type", label: "Bristol stool type", short: "Bristol", unit: "", min: 1, max: 7, dp: 0 },
  fluid_in_ml: { key: "fluid_in_ml", label: "Fluid in", short: "In", unit: "ml", min: 0, max: 10000, dp: 0 },
  fluid_out_ml: { key: "fluid_out_ml", label: "Fluid out", short: "Out", unit: "ml", min: 0, max: 10000, dp: 0 },
  weight_kg: { key: "weight_kg", label: "Weight", short: "Weight", unit: "kg", min: 1, max: 400, dp: 1 },
};

/** The numeric fields each kind records, in the order they are asked. */
export const KIND_FIELDS: Record<ObservationKind, NumericField[]> = {
  vitals: ["systolic", "diastolic", "pulse", "resp_rate", "temperature", "spo2"],
  glucose: ["bgl"],
  bowel: ["bristol_type"],
  fluid: ["fluid_in_ml", "fluid_out_ml"],
  weight: ["weight_kg"],
};

export const BGL_TIMINGS = ["fasting", "before_meal", "after_meal", "bedtime", "other"] as const;
export type BglTiming = (typeof BGL_TIMINGS)[number];
export const BGL_TIMING_LABEL: Record<BglTiming, string> = {
  fasting: "Fasting", before_meal: "Before a meal", after_meal: "After a meal", bedtime: "Bedtime", other: "Other",
};

/** Thresholds a client can have: [field the threshold reads, key in client_observation_settings]. */
export const THRESHOLDS: { field: NumericField; min?: string; max?: string }[] = [
  { field: "systolic", min: "systolic_min", max: "systolic_max" },
  { field: "diastolic", min: "diastolic_min", max: "diastolic_max" },
  { field: "pulse", min: "pulse_min", max: "pulse_max" },
  { field: "resp_rate", min: "resp_rate_min", max: "resp_rate_max" },
  { field: "temperature", min: "temperature_min", max: "temperature_max" },
  { field: "spo2", min: "spo2_min" },
  { field: "bgl", min: "bgl_min", max: "bgl_max" },
  { field: "weight_kg", min: "weight_min", max: "weight_max" },
];
export const THRESHOLD_KEYS: string[] = THRESHOLDS.flatMap((t) => [t.min, t.max].filter((k): k is string => !!k));

export interface Observation {
  id: string;
  client_id: string;
  kind: ObservationKind;
  observed_at: string;
  source: "worker_mobile" | "web";
  shift_id: string | null;
  employee_id: string | null;
  recorded_by: string | null;
  systolic: number | null; diastolic: number | null; pulse: number | null; resp_rate: number | null;
  temperature: number | null; spo2: number | null; bgl: number | null; bgl_timing: BglTiming | null;
  bowel_opened: boolean | null; bristol_type: number | null; fluid_in_ml: number | null; fluid_out_ml: number | null;
  weight_kg: number | null; note: string | null;
  breaches: string[];
  status: "recorded" | "entered_in_error";
  voided_by: string | null; voided_at: string | null; void_reason: string | null;
}

export interface ObservationSettings {
  client_id: string;
  charts: ObservationKind[];
  [threshold: string]: unknown;
}

/** The form's text for one kind: field -> what was typed; plus bowel's yes/no and glucose's timing. */
export interface KindDraft {
  values: Partial<Record<NumericField, string>>;
  bowel_opened?: boolean | null;
  bgl_timing?: BglTiming | "";
  note?: string;
}

export const emptyKindDraft = (): KindDraft => ({ values: {}, bowel_opened: null, bgl_timing: "", note: "" });

/** Whether anything was entered for this kind (an untouched kind is not sent). */
export function kindTouched(kind: ObservationKind, d: KindDraft | undefined): boolean {
  if (!d) return false;
  if (kind === "bowel") return d.bowel_opened === true || d.bowel_opened === false;
  // a glucose timing chosen without a reading still counts, so it is not dropped silently
  if (kind === "glucose" && d.bgl_timing) return true;
  return KIND_FIELDS[kind].some((f) => (d.values[f] ?? "").trim() !== "");
}

/** What is wrong with the entered values, in words the worker can act on; empty when it can be sent. */
export function kindProblems(kind: ObservationKind, d: KindDraft): string[] {
  const out: string[] = [];
  const num: Partial<Record<NumericField, number>> = {};
  for (const f of KIND_FIELDS[kind]) {
    const raw = (d.values[f] ?? "").trim();
    if (!raw) continue;
    const n = Number(raw);
    const def = FIELDS[f];
    if (!Number.isFinite(n)) { out.push(`${def.label} is not a number.`); continue; }
    if (def.dp === 0 && !Number.isInteger(n)) { out.push(`${def.label} is a whole number.`); continue; }
    if (def.dp === 1 && Math.abs(n * 10 - Math.round(n * 10)) > 1e-9) { out.push(`${def.label} has at most one decimal place.`); continue; }
    if (n < def.min || n > def.max) { out.push(`${def.label} must be between ${def.min} and ${def.max}.`); continue; }
    num[f] = n;
  }
  if (kind === "vitals" && num.systolic != null && num.diastolic != null && num.diastolic >= num.systolic) {
    out.push("Diastolic must be lower than systolic.");
  }
  if (kind === "bowel") {
    if (d.bowel_opened !== true && d.bowel_opened !== false) out.push("Say whether the bowels were opened.");
    if (d.bowel_opened === false && (d.values.bristol_type ?? "").trim()) out.push("A Bristol type goes with a bowel motion.");
  } else if (kind === "glucose") {
    if (!(d.values.bgl ?? "").trim()) out.push("Enter the blood glucose reading.");
  } else if (!KIND_FIELDS[kind].some((f) => (d.values[f] ?? "").trim())) {
    out.push(`Enter at least one ${KIND_LABEL[kind].toLowerCase()} value.`);
  }
  if ((d.note ?? "").length > 1000) out.push("The note is at most 1000 characters.");
  return out;
}

/** The JSON the observation functions take for one kind. */
export function kindPayload(kind: ObservationKind, d: KindDraft): Record<string, unknown> {
  const p: Record<string, unknown> = { kind };
  for (const f of KIND_FIELDS[kind]) {
    const raw = (d.values[f] ?? "").trim();
    if (raw) p[f] = Number(raw);
  }
  if (kind === "bowel") p.bowel_opened = d.bowel_opened;
  if (kind === "glucose" && d.bgl_timing) p.bgl_timing = d.bgl_timing;
  if ((d.note ?? "").trim()) p.note = d.note!.trim();
  return p;
}

const BREACH_FIELD: Record<string, string> = {
  systolic: "Systolic", diastolic: "Diastolic", pulse: "Pulse", resp_rate: "Respiratory rate",
  temperature: "Temperature", spo2: "SpO2", bgl: "Blood glucose", weight: "Weight",
};

/** "systolic_high" -> "Systolic high". */
export function breachLabel(b: string): string {
  const m = /^(.*)_(low|high)$/.exec(b);
  if (!m) return b;
  return `${BREACH_FIELD[m[1]] ?? m[1]} ${m[2]}`;
}

/** A reading in one line: "BP 128/82 · pulse 72 · SpO2 97%". */
export function summarise(o: Pick<Observation, "kind" | NumericField | "bgl_timing" | "bowel_opened">): string {
  const parts: string[] = [];
  switch (o.kind) {
    case "vitals":
      if (o.systolic != null || o.diastolic != null) parts.push(`BP ${o.systolic ?? "?"}/${o.diastolic ?? "?"}`);
      if (o.pulse != null) parts.push(`pulse ${o.pulse}`);
      if (o.resp_rate != null) parts.push(`resp ${o.resp_rate}`);
      if (o.temperature != null) parts.push(`${Number(o.temperature).toFixed(1)} °C`);
      if (o.spo2 != null) parts.push(`SpO2 ${o.spo2}%`);
      break;
    case "glucose":
      if (o.bgl != null) parts.push(`${Number(o.bgl).toFixed(1)} mmol/L`);
      if (o.bgl_timing) parts.push(BGL_TIMING_LABEL[o.bgl_timing].toLowerCase());
      break;
    case "bowel":
      parts.push(o.bowel_opened ? `opened${o.bristol_type != null ? `, Bristol type ${o.bristol_type}` : ""}` : "not opened");
      break;
    case "fluid":
      if (o.fluid_in_ml != null) parts.push(`in ${o.fluid_in_ml} ml`);
      if (o.fluid_out_ml != null) parts.push(`out ${o.fluid_out_ml} ml`);
      break;
    case "weight":
      if (o.weight_kg != null) parts.push(`${Number(o.weight_kg).toFixed(1)} kg`);
      break;
  }
  return parts.join(" · ");
}

/** The settings form's text -> the thresholds JSON (an empty box clears that threshold). */
export function thresholdsPayload(text: Record<string, string>): { payload: Record<string, number | null>; problems: string[] } {
  const payload: Record<string, number | null> = {};
  const problems: string[] = [];
  for (const t of THRESHOLDS) {
    const def = FIELDS[t.field];
    const read = (k?: string): number | null | undefined => {
      if (!k) return undefined;
      const raw = (text[k] ?? "").trim();
      if (!raw) { payload[k] = null; return null; }
      const typed = Number(raw);
      if (!Number.isFinite(typed)) { problems.push(`${def.label} thresholds are numbers.`); return undefined; }
      if (def.dp === 0 && !Number.isInteger(typed)) { problems.push(`${def.label} thresholds are whole numbers.`); return undefined; }
      // checked as the database stores it (one decimal place)
      const n = Math.round(typed * 10 ** def.dp) / 10 ** def.dp;
      if (n < def.min || n > def.max) {
        problems.push(`${def.label} thresholds must be between ${def.min} and ${def.max}.`);
        return undefined;
      }
      payload[k] = n;
      return n;
    };
    const lo = read(t.min);
    const hi = read(t.max);
    if (lo != null && hi != null && lo >= hi) problems.push(`${def.label}: the minimum must be below the maximum.`);
  }
  return { payload, problems: [...new Set(problems)] };
}

/** What was entered for the active charts, in words, for the progress note when the worker completes without them. */
export function unrecordedSummary(charts: ObservationKind[] | undefined, obs: Partial<Record<ObservationKind, KindDraft>>): string | null {
  const blank = { systolic: null, diastolic: null, pulse: null, resp_rate: null, temperature: null, spo2: null, bgl: null,
    bristol_type: null, fluid_in_ml: null, fluid_out_ml: null, weight_kg: null, bgl_timing: null, bowel_opened: null };
  const parts: string[] = [];
  for (const kind of charts ?? []) {
    const d = obs[kind];
    if (!d || !kindTouched(kind, d)) continue;
    const p = kindPayload(kind, d) as Record<string, unknown>;
    const line = summarise({ ...blank, ...p, kind } as Parameters<typeof summarise>[0]);
    parts.push(`${KIND_LABEL[kind]}: ${line || "entered, not complete"}`);
  }
  return parts.length ? `Observations taken but not recorded in the charts: ${parts.join("; ")}.` : null;
}

/** The kinds entered for the active charts, ready to send, or the first problem to fix (the phone's submit). */
export function observationsToSend(charts: ObservationKind[] | undefined, obs: Partial<Record<ObservationKind, KindDraft>>):
  { payload: Record<string, unknown>[]; problem: string | null } {
  const payload: Record<string, unknown>[] = [];
  for (const kind of charts ?? []) {
    const d = obs[kind];
    if (!d || !kindTouched(kind, d)) continue;
    const problems = kindProblems(kind, d);
    if (problems.length) return { payload: [], problem: `${KIND_LABEL[kind]}: ${problems[0]}` };
    payload.push(kindPayload(kind, d));
  }
  return { payload, problem: null };
}
