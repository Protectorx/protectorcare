// Pay run scenarios for the SQL port parity suite (SEC7 part c): each is a small organisation's rows, in the shape
// the database stores them, and a pay period. src/test/payrun-parity.test.ts runs the browser pay run on them (through
// fake-postgrest.ts, which answers every query from these rows) and embeds rows and results in
// supabase/tests/payrun_parity_regression.sql, which inserts the same rows and runs the SQL pay run.
//
// Timestamps are written in the organisation's local time and stored as PostgREST renders them in UTC
// ("2026-07-07T23:00:00+00:00"), so a raw check-in the browser copies into a breakdown matches the SQL's.
// Rows carry the columns the tables require even where the pay run never reads them.
//
// Left out on purpose (the SQL pay run changes them, an owner decision; payrun_parity_regression.sql checks them on
// their own): cancellation pay held by a draft of another period, casual workers on leave only, leave of a worker
// with no SCHADS level or rate, rates that change between the shift's date and today, and sleepovers in an
// organisation outside the browser's zone (the browser bands sleepovers in its own zone). Hours at an exact
// x.x5 are avoided too: the breakdown words print them to one decimal, and the browser's binary floats round 7.55
// down ("7.5h") where the SQL rounds it up ("7.6h"); the amounts agree.

export type Row = Record<string, unknown>;

const uid = (sc: number, n: number) => `5ec7c${String(sc).padStart(3, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

function tzOffsetMs(ms: number, tz: string): number {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms));
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - ms;
}
/** "2026-07-07 09:00" in `tz` as PostgREST renders the instant. */
export function utc(local: string, tz: string): string {
  const [d, t] = local.split(" ");
  const [y, m, dd] = d.split("-").map(Number);
  const [h, mi] = (t ?? "00:00").split(":").map(Number);
  const guess = Date.UTC(y, m - 1, dd, h, mi);
  let ms = guess - tzOffsetMs(guess, tz);
  ms = guess - tzOffsetMs(ms, tz);
  return new Date(ms).toISOString().replace(".000Z", "+00:00");
}

export const DECL = {
  threshold: { tfn_status: "provided", residency: "resident", claims_tax_free_threshold: true, has_study_loan: false },
  noThreshold: { tfn_status: "provided", residency: "resident", claims_tax_free_threshold: false, has_study_loan: false },
  loan: { tfn_status: "provided", residency: "resident", claims_tax_free_threshold: true, has_study_loan: true },
  foreign: { tfn_status: "provided", residency: "foreign", claims_tax_free_threshold: false, has_study_loan: false },
  whm: { tfn_status: "provided", residency: "working_holiday", claims_tax_free_threshold: false, has_study_loan: false },
  notProvided: { tfn_status: "not_provided", residency: "resident", claims_tax_free_threshold: false, has_study_loan: false },
  appliedLongAgo: { tfn_status: "applied", residency: "resident", claims_tax_free_threshold: true, has_study_loan: false,
    tfn_applied_at: "2026-05-01T00:00:00+00:00" },
} as const;

type WorkerOpts = {
  name?: string; level?: number | null; pp?: number | null; type?: "full_time" | "part_time" | "casual" | null;
  sacrifice?: number; decl?: Row | null; sub?: boolean; capacity?: number;
  mapping?: { stream: string; level: number; pp: number; employment_type: string; status?: string };
};

export class Scenario {
  tables: Record<string, Row[]> = {};
  holidays: Row[] = [];
  config: Row = {};
  readonly tenantId: string;
  private n = 0;
  constructor(readonly index: number, readonly name: string, readonly tz: string, readonly start: string, readonly end: string) {
    this.tenantId = this.id();
    this.add("tenants", { id: this.tenantId, name: `SEC7c parity ${index}`, slug: `sec7c-parity-${index}`, timezone: tz });
  }
  id() { return uid(this.index, ++this.n); }
  add(t: string, row: Row) { (this.tables[t] ??= []).push(row); return row; }
  at(local: string) { return utc(local, this.tz); }

  rate(o: Row = {}) {
    return this.add("schads_pay_rates", {
      id: this.id(), tenant_id: this.tenantId, classification_level: 2, pay_point: 1, description: "SACS L2.1", stream: "sacs",
      employment_type: "full_time_part_time", base_hourly_rate: 36.22, saturday_multiplier: 1.5, sunday_multiplier: 2,
      public_holiday_multiplier: 2.5, evening_loading: 0.125, night_loading: 0.15, overtime_first_2h_multiplier: 1.5,
      overtime_after_2h_multiplier: 2, sleepover_allowance: 62.87, broken_shift_allowance: 21.81, broken_shift_allowance_2br: 28.87,
      is_active: true, effective_from: "2025-01-01", source: "award_default", ...o,
    });
  }
  /** The standard rows: SACS level 2.1 permanent and casual (casual loading in the base, overtime 1.4 and 1.8 of it). */
  standardRates() {
    this.rate();
    this.rate({ employment_type: "casual", base_hourly_rate: 45.28, overtime_first_2h_multiplier: 1.4, overtime_after_2h_multiplier: 1.8,
      saturday_multiplier: 1.2, sunday_multiplier: 1.6, public_holiday_multiplier: 2, description: "SACS L2.1 casual" });
    this.rate({ classification_level: 3, base_hourly_rate: 41.07, description: "SACS L3.1" });
    return this;
  }

  worker(o: WorkerOpts = {}): string {
    const id = this.id();
    this.add("employees", {
      id, tenant_id: this.tenantId, full_name: o.name ?? `Worker ${this.n}`,
      schads_level: o.level === undefined ? 2 : o.level, schads_pay_point: o.pp === undefined ? 1 : o.pp,
      schads_employment_type: o.type === undefined ? "part_time" : o.type, department: "Care",
      voluntary_super_pct: o.sacrifice ?? 0, subcontractor_entity_id: o.sub ? this.id() : null,
      weekly_capacity_hours: o.capacity ?? null,
    });
    if (o.mapping) {
      this.add("schads_worker_mapping", { id: this.id(), tenant_id: this.tenantId, employee_id: id, stream: o.mapping.stream,
        classification_level: o.mapping.level, pay_point: o.mapping.pp, employment_type: o.mapping.employment_type,
        status: o.mapping.status ?? "confirmed" });
    }
    const decl = o.decl === undefined ? DECL.threshold : o.decl;
    if (decl) {
      this.add("employee_tax_declarations", { id: this.id(), tenant_id: this.tenantId, employee_id: id, tfn_applied_at: null,
        declared_at: "2026-01-05T00:00:00+00:00", superseded_at: null, signed_name: "Fixture Worker", source: "staff_paper",
        tfn_enc: decl.tfn_status === "provided" ? "\\x01" : null, ...decl });
    }
    return id;
  }

  shift(emp: string, date: string, start: string, end: string, o: { sleepover?: boolean; broken?: boolean; status?: string } = {}): string {
    const client = this.id();
    this.add("clients", { id: client, tenant_id: this.tenantId, name: `Participant ${this.n}`, segment: "ndis" });
    const id = this.id();
    this.add("client_shifts", { id, tenant_id: this.tenantId, client_id: client, employee_id: emp, shift_date: date,
      start_time: start, end_time: end, status: o.status ?? "completed", is_sleepover: !!o.sleepover, is_broken_shift: !!o.broken });
    return id;
  }
  private clientOf(shift: string) { return this.tables.client_shifts.find((s) => s.id === shift)!.client_id as string; }

  /** A care attendance record; a new shift for it unless one is given. */
  care(emp: string, inL: string, outL: string | null, hours: number | null,
       o: { shift?: string; sleepover?: boolean; broken?: boolean; held?: boolean; recorded?: number; demo?: boolean } = {}) {
    const [d, t] = inL.split(" ");
    const shift = o.shift ?? this.shift(emp, d, t, (outL ?? inL).split(" ")[1], { sleepover: o.sleepover, broken: o.broken });
    return this.add("client_attendance", { id: this.id(), tenant_id: this.tenantId, client_id: this.clientOf(shift), employee_id: emp,
      shift_id: shift, check_in: this.at(inL), check_out: outL ? this.at(outL) : null, worked_hours: hours,
      recorded_hours: o.recorded ?? hours, clock_times_held: !!o.held, is_demo_data: !!o.demo });
  }
  hr(emp: string, inL: string, outL: string, hours: number) {
    return this.add("attendances", { id: this.id(), tenant_id: this.tenantId, employee_id: emp, check_in: this.at(inL),
      check_out: this.at(outL), worked_hours: hours });
  }
  sleepPeriod(shift: string, startL: string, endL: string | null) {
    return this.add("sleepover_periods", { id: this.id(), tenant_id: this.tenantId, shift_id: shift, start_ts: this.at(startL),
      end_ts: endL ? this.at(endL) : null });
  }
  leave(emp: string, type: string, start: string, end: string, status = "approved") {
    return this.add("leave_requests", { id: this.id(), tenant_id: this.tenantId, employee_id: emp, type, status, start_date: start, end_date: end });
  }
  cancel(emp: string, date: string, hours: number, amount: number | null, o: { status?: string; run?: string } = {}) {
    const shift = this.shift(emp, date, "09:00", "12:00", { status: "cancelled" });
    return this.add("cancellation_pay_items", { id: this.id(), tenant_id: this.tenantId, employee_id: emp, shift_id: shift, shift_date: date,
      window_start: "09:00", window_end: "12:00", hours, amount_estimate: amount, status: o.status ?? "pending", payroll_run_id: o.run ?? null });
  }
  run(start: string, end: string, status: string, o: { covered_to?: string | null } = {}): string {
    const id = this.id();
    this.add("payroll_runs", { id, tenant_id: this.tenantId, run_number: `PAY-${String(this.n).padStart(4, "0")}`, period_start: start,
      period_end: end, status, covered_to: o.covered_to ?? null });
    return id;
  }
  entry(run: string, emp: string, gross: number) {
    return this.add("payroll_entries", { id: this.id(), tenant_id: this.tenantId, payroll_run_id: run, employee_id: emp, gross_pay: gross });
  }
  holiday(date: string, jurisdiction = "NSW") { this.holidays.push({ holiday_date: date, jurisdiction, name: `Fixture holiday ${date}` }); return this; }
  /** An organisation's own change to the shared calendar ('add' or 'remove'), for this organisation or another. */
  tenantHoliday(date: string, action: "add" | "remove", tenant = this.tenantId) {
    return this.add("tenant_public_holidays", { id: this.id(), tenant_id: tenant, jurisdiction: "NSW", holiday_date: date, action, name: `Own holiday ${date}` });
  }
  /** A leave day a run has paid (server pay run only: SEC7 part d writes these). */
  leaveDay(run: string, emp: string, leave: string, date: string, hours = 8) {
    return this.add("payroll_leave_days", { id: this.id(), tenant_id: this.tenantId, payroll_run_id: run, employee_id: emp, leave_request_id: leave, leave_date: date, hours });
  }
  /** Ids the SQL checks refer to by name. */
  names: Record<string, string> = {};
  label(label: string, id: unknown) { this.names[label] = String(id); return id as string; }
}

const SYD = "Australia/Sydney";
export function buildScenarios(): Scenario[] {
  const out: Scenario[] = [];
  const sc = (name: string, start: string, end: string, build: (s: Scenario) => void, tz = SYD) => {
    const s = new Scenario(out.length + 1, name, tz, start, end);
    build(s);
    out.push(s);
  };
  const FN = ["2026-07-06", "2026-07-19"] as const; // a fortnight, Monday to Sunday

  // ── pricing and windows ──
  sc("one weekday shift, fortnightly", ...FN, (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8); });
  sc("weekly", "2026-07-06", "2026-07-12", (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2026-07-08 09:00", "2026-07-08 15:00", 6); });
  sc("monthly", "2026-07-01", "2026-07-31", (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2026-07-01 00:30", "2026-07-01 06:30", 6); s.care(w, "2026-07-31 18:00", "2026-07-31 23:30", 5.5); });
  sc("quarterly", "2026-07-01", "2026-09-30", (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2026-08-12 09:00", "2026-08-12 17:00", 8); });
  sc("a 9-day period is refused", "2026-07-06", "2026-07-14", (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8); });
  sc("minimum engagement: 1.5 hours on a Sunday", ...FN, (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2026-07-12 10:00", "2026-07-12 11:30", 1.5); });
  sc("daily overtime: a 10-hour weekday", ...FN, (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2026-07-07 07:00", "2026-07-07 17:00", 10); });
  sc("weekly top-up: two 4-hour shifts a day, Monday to Friday", "2026-07-06", "2026-07-12", (s) => {
    s.standardRates(); const w = s.worker();
    for (const d of ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]) { s.care(w, `${d} 07:00`, `${d} 11:00`, 4); s.care(w, `${d} 11:30`, `${d} 15:30`, 4); }
  });
  sc("weekly top-up after daily overtime, and a retier", "2026-07-06", "2026-07-12", (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker();
    s.care(w, "2026-07-06 07:00", "2026-07-06 17:00", 10);
    for (const d of ["2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]) { s.care(w, `${d} 07:00`, `${d} 11:00`, 4); s.care(w, `${d} 11:30`, `${d} 15:30`, 4); }
    for (const d of ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09"]) s.care(v, `${d} 07:00`, `${d} 18:00`, 11);
  });
  sc("weekly: exactly 38 hours, and two weeks with one over", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker();
    for (const d of ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]) s.care(w, `${d} 08:00`, `${d} 15:36`, 7.6);
    for (const d of ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]) s.care(v, `${d} 08:00`, `${d} 15:36`, 7.6);
    for (const d of ["2026-07-13", "2026-07-14", "2026-07-15", "2026-07-16", "2026-07-17"]) { s.care(v, `${d} 06:00`, `${d} 11:00`, 5); s.care(v, `${d} 11:30`, `${d} 15:30`, 4); }
  });
  sc("weekly top-up: a casual mapped as permanent and a casual on a casual row", "2026-07-06", "2026-07-12", (s) => {
    s.standardRates(); s.rate({ classification_level: 3, employment_type: "casual", base_hourly_rate: 51.34, overtime_first_2h_multiplier: 1.4, overtime_after_2h_multiplier: 1.8 });
    const a = s.worker({ type: "casual", mapping: { stream: "sacs", level: 3, pp: 1, employment_type: "full_time_part_time" } });
    const b = s.worker({ type: "casual" });
    for (const d of ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]) { s.care(a, `${d} 07:00`, `${d} 11:00`, 4); s.care(a, `${d} 11:30`, `${d} 15:30`, 4); s.care(b, `${d} 06:00`, `${d} 14:30`, 8.5); }
  });
  sc("weekends: Saturday afternoon and evening, Saturday overnight", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); s.care(w, "2026-07-11 14:00", "2026-07-11 22:00", 8); s.care(w, "2026-07-18 22:00", "2026-07-19 06:00", 8);
  });
  sc("public holidays: shared calendar, national and state", ...FN, (s) => {
    s.standardRates(); s.holiday("2026-07-08").holiday("2026-07-15", "NATIONAL").holiday("2026-07-16", "VIC");
    const w = s.worker(); s.care(w, "2026-07-08 09:00", "2026-07-08 17:00", 8); s.care(w, "2026-07-15 09:00", "2026-07-15 13:00", 4); s.care(w, "2026-07-16 09:00", "2026-07-16 13:00", 4);
  });
  sc("evening and night loadings on weekdays", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); s.care(w, "2026-07-07 15:00", "2026-07-07 23:00", 8); s.care(w, "2026-07-08 23:00", "2026-07-09 07:00", 8); s.care(w, "2026-07-10 05:00", "2026-07-10 08:45", 3.75);
  });
  // (the browser's additive 25% for a casual on a permanent row never applies in a pay run: the rate is looked up by the
  // worker's own employment type, so a casual always gets a casual row, with the loading in its base)
  sc("casuals: a casual mapped as permanent is priced as permanent; a casual on a casual row", ...FN, (s) => {
    s.standardRates();
    const a = s.worker({ type: "casual", mapping: { stream: "sacs", level: 3, pp: 1, employment_type: "full_time_part_time" } });
    const b = s.worker({ type: "casual" });
    s.care(a, "2026-07-07 09:00", "2026-07-07 17:00", 8); s.care(b, "2026-07-11 09:00", "2026-07-11 19:00", 10); s.care(b, "2026-07-13 18:00", "2026-07-13 23:00", 5);
  });
  sc("rates: a mapped stream with no rate, an unmapped worker on any stream, level 0", ...FN, (s) => {
    s.standardRates(); s.rate({ classification_level: 4, stream: "home_care_disability", base_hourly_rate: 44.1, description: "HCD L4.1" });
    const a = s.worker({ mapping: { stream: "home_care_disability", level: 2, pp: 1, employment_type: "full_time_part_time" } });
    const b = s.worker({ level: 4 });
    const c = s.worker({ level: null, pp: null, type: null });
    const d = s.worker({ mapping: { stream: "home_care_disability", level: 4, pp: 1, employment_type: "full_time_part_time", status: "provisional" }, level: 3 });
    for (const w of [a, b, c, d]) s.care(w, "2026-07-07 09:00", "2026-07-07 15:00", 6);
  });
  sc("rates: the newest row in force, and one not yet in force", ...FN, (s) => {
    s.standardRates(); s.rate({ base_hourly_rate: 35.5, effective_from: "2024-07-01" }); s.rate({ base_hourly_rate: 99, effective_from: "2099-07-01" });
    const w = s.worker(); s.care(w, "2026-07-07 09:00", "2026-07-07 15:00", 6);
  });

  // ── sleepovers ──
  sc("sleepovers: no active time (the allowance alone), and active time across midnight into Sunday", ...FN, (s) => {
    s.standardRates(); const w = s.worker();
    s.care(w, "2026-07-07 22:00", "2026-07-08 07:00", 9, { sleepover: true });
    const a = s.care(w, "2026-07-11 22:00", "2026-07-12 07:00", 9, { sleepover: true });
    s.sleepPeriod(a.shift_id as string, "2026-07-11 23:30", "2026-07-12 00:45"); s.sleepPeriod(a.shift_id as string, "2026-07-12 05:10", "2026-07-12 06:20");
    s.sleepPeriod(a.shift_id as string, "2026-07-12 06:30", null);
  });
  sc("sleepovers: into a public holiday, and the last night into a holiday the day after the period", ...FN, (s) => {
    s.standardRates(); s.holiday("2026-07-15").holiday("2026-07-20"); const w = s.worker({ type: "casual", mapping: { stream: "sacs", level: 2, pp: 1, employment_type: "full_time_part_time" } });
    const a = s.care(w, "2026-07-14 22:00", "2026-07-15 07:00", 9, { sleepover: true });
    s.sleepPeriod(a.shift_id as string, "2026-07-14 22:30", "2026-07-15 01:15");
    const b = s.care(w, "2026-07-19 21:00", "2026-07-20 07:00", 10, { sleepover: true });
    s.sleepPeriod(b.shift_id as string, "2026-07-19 23:00", "2026-07-20 02:00");
  });
  sc("sleepovers: two records for one night, the same check-in twice, and a 0-hour tap first", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker();
    const a = s.care(w, "2026-07-08 22:00", "2026-07-09 02:00", 4, { sleepover: true });
    s.care(w, "2026-07-09 02:30", "2026-07-09 07:00", 4.5, { shift: a.shift_id as string });
    s.sleepPeriod(a.shift_id as string, "2026-07-09 01:00", "2026-07-09 01:40");
    const b = s.care(v, "2026-07-10 22:00", "2026-07-11 07:00", 9, { sleepover: true });
    s.care(v, "2026-07-10 22:00", "2026-07-11 07:00", 9, { shift: b.shift_id as string });
    const c = s.care(v, "2026-07-13 21:55", "2026-07-13 21:56", 0, { sleepover: true });
    s.care(v, "2026-07-13 22:00", "2026-07-14 07:00", 9, { shift: c.shift_id as string });
  });
  sc("sleepovers: the night's first record in the previous period, and another worker's earlier record", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker();
    const a = s.care(w, "2026-07-05 22:00", "2026-07-05 23:50", 1.83, { sleepover: true });
    s.care(w, "2026-07-06 00:10", "2026-07-06 07:00", 6.83, { shift: a.shift_id as string });
    const b = s.care(v, "2026-07-09 21:00", "2026-07-09 23:00", 2, { sleepover: true });
    s.care(w, "2026-07-09 23:30", "2026-07-10 07:00", 7.5, { shift: b.shift_id as string });
    s.care(w, "2026-07-12 09:00", "2026-07-12 13:00", 4);
  });
  sc("sleepovers: active hours count toward the week, and a sleepover is no engagement for a broken shift", "2026-07-06", "2026-07-12", (s) => {
    s.standardRates(); const w = s.worker();
    // 35 worked hours and 4 active sleepover hours: 39 in the week
    for (const d of ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]) s.care(w, `${d} 07:00`, `${d} 14:00`, 7);
    const a = s.care(w, "2026-07-09 22:00", "2026-07-10 07:00", 9, { sleepover: true });
    s.sleepPeriod(a.shift_id as string, "2026-07-10 01:00", "2026-07-10 05:00");
  });
  sc("sleepovers: a held record, then the night's next record", ...FN, (s) => {
    s.standardRates(); const w = s.worker();
    const a = s.care(w, "2026-07-08 22:00", "2026-07-09 03:00", 0, { sleepover: true, held: true, recorded: 5 });
    s.care(w, "2026-07-09 03:30", "2026-07-09 07:00", 3.5, { shift: a.shift_id as string });
    s.sleepPeriod(a.shift_id as string, "2026-07-09 04:00", "2026-07-09 04:30");
  });

  // ── broken shifts ──
  sc("broken shifts: a 61-minute gap, a 60-minute gap, three engagements", ...FN, (s) => {
    s.standardRates(); const w = s.worker();
    s.care(w, "2026-07-07 07:00", "2026-07-07 09:00", 2); s.care(w, "2026-07-07 10:01", "2026-07-07 12:00", 1.98);
    s.care(w, "2026-07-08 07:00", "2026-07-08 09:00", 2); s.care(w, "2026-07-08 10:00", "2026-07-08 12:00", 2);
    s.care(w, "2026-07-09 06:00", "2026-07-09 08:00", 2); s.care(w, "2026-07-09 11:00", "2026-07-09 13:00", 2); s.care(w, "2026-07-09 16:00", "2026-07-09 18:00", 2);
  });
  sc("broken shifts: two breaks with no two-break amount, and the rate's own amounts", ...FN, (s) => {
    s.rate({ broken_shift_allowance_2br: null }); s.rate({ classification_level: 3, base_hourly_rate: 41.07, broken_shift_allowance: 23.5, broken_shift_allowance_2br: 31.1 });
    const a = s.worker(); const b = s.worker({ level: 3 });
    for (const w of [a, b]) { s.care(w, "2026-07-09 06:00", "2026-07-09 08:00", 2); s.care(w, "2026-07-09 11:00", "2026-07-09 13:00", 2); s.care(w, "2026-07-09 16:00", "2026-07-09 18:00", 2); }
    s.care(b, "2026-07-10 07:00", "2026-07-10 09:00", 2); s.care(b, "2026-07-10 12:00", "2026-07-10 14:00", 2);
  });
  sc("broken shifts: flagged with one engagement, flagged but unpriced, an HR row as an engagement", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker({ level: 0 });
    s.care(w, "2026-07-07 07:00", "2026-07-07 10:00", 3, { broken: true });
    s.care(v, "2026-07-07 07:00", "2026-07-07 10:00", 3, { broken: true });
    s.hr(w, "2026-07-08 06:00", "2026-07-08 08:00", 2); s.care(w, "2026-07-08 12:00", "2026-07-08 14:00", 2);
  });
  sc("days first seen out of date order: HR rows before care rows", ...FN, (s) => {
    s.standardRates(); const w = s.worker();
    s.hr(w, "2026-07-10 06:00", "2026-07-10 08:00", 2); s.hr(w, "2026-07-10 12:00", "2026-07-10 14:00", 2);
    s.care(w, "2026-07-07 06:00", "2026-07-07 08:00", 2); s.care(w, "2026-07-07 12:00", "2026-07-07 14:00", 2);
  });

  // ── leave ──
  sc("leave: annual (17.5%), sick, personal, family and domestic violence, unpaid", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker();
    s.leave(w, "annual", "2026-07-08", "2026-07-10"); s.leave(w, "sick", "2026-07-14", "2026-07-14"); s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8);
    s.leave(v, "personal", "2026-07-07", "2026-07-07"); s.leave(v, "fdv", "2026-07-13", "2026-07-14"); s.leave(v, "unpaid", "2026-07-15", "2026-07-17");
    s.care(v, "2026-07-16 09:00", "2026-07-16 13:00", 4);
  });
  sc("leave across both period edges, weekends inside, and a worker on leave only", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker({ level: 3 });
    s.leave(w, "annual", "2026-06-29", "2026-07-08"); s.leave(w, "annual", "2026-07-17", "2026-07-24"); s.care(w, "2026-07-13 09:00", "2026-07-13 17:00", 8);
    s.leave(v, "sick", "2026-07-10", "2026-07-13");
    s.leave(v, "annual", "2026-07-15", "2026-07-15", "pending");
  });
  sc("leave: a casual with attendance and leave (not paid)", ...FN, (s) => {
    s.standardRates(); const w = s.worker({ type: "casual" }); s.leave(w, "annual", "2026-07-08", "2026-07-09"); s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8);
  });

  // ── cancellation pay ──
  sc("cancellation pay: a casual owed it only, null and 0 amounts, a fractional sum", ...FN, (s) => {
    s.standardRates(); const w = s.worker({ type: "casual" }); const v = s.worker();
    s.cancel(w, "2026-07-08", 3, 135.84); s.cancel(w, "2026-06-30", 2.5, 113.2);
    s.cancel(v, "2026-07-09", 3, null); s.cancel(v, "2026-07-10", 3, 0); s.cancel(v, "2026-07-11", 1.25, 56.6); s.cancel(v, "2026-07-12", 2.75, 99.61);
    s.care(v, "2026-07-07 09:00", "2026-07-07 17:00", 8);
    s.cancel(w, "2026-07-21", 3, 135.84);
  });
  sc("cancellation pay: held by a draft of this period (taken back), by an approved run (stays), superseded", ...FN, (s) => {
    s.standardRates(); const w = s.worker();
    const prev = s.run("2026-06-22", "2026-07-05", "approved", { covered_to: s.at("2026-07-06 00:00") });
    const draft = s.run(...FN, "draft");
    s.cancel(w, "2026-07-08", 3, 135.84, { status: "paid", run: draft });
    s.cancel(w, "2026-07-01", 3, 135.84, { status: "paid", run: prev });
    s.cancel(w, "2026-07-09", 3, 135.84, { status: "superseded" });
    s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8);
  });

  // ── exclusions and refusals ──
  sc("a subcontractor's worker is left out, and their cancellation pay stays pending", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker({ sub: true });
    s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8); s.care(v, "2026-07-07 09:00", "2026-07-07 17:00", 8); s.cancel(v, "2026-07-08", 3, 135.84);
  });
  sc("only a subcontractor's worker: nothing payable", ...FN, (s) => { s.standardRates(); const v = s.worker({ sub: true }); s.care(v, "2026-07-07 09:00", "2026-07-07 17:00", 8); });
  sc("nothing payable", ...FN, (s) => { s.standardRates(); s.worker(); });
  sc("not cut over: legacy rates active", ...FN, (s) => { s.standardRates(); s.rate({ stream: "legacy_placeholder", source: "legacy", base_hourly_rate: 30 }); const w = s.worker(); s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8); });
  sc("not cut over: award rates loaded but not switched on", ...FN, (s) => { s.rate({ is_active: false }); const w = s.worker(); s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8); });
  sc("not cut over: no award rates", ...FN, (s) => { s.rate({ source: "tenant_override" }); const w = s.worker(); s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8); });
  sc("legacy rates allowed by option", ...FN, (s) => {
    s.config = { allowLegacyRates: true }; s.rate({ stream: "legacy_placeholder", source: "legacy", base_hourly_rate: 30 });
    const w = s.worker(); s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8);
  });

  // ── records ──
  sc("held records: held and a normal one, a worker whose only record is held", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker();
    s.care(w, "2026-07-07 09:00", "2026-07-07 13:00", 4); s.care(w, "2026-07-08 09:00", "2026-07-08 13:00", 0, { held: true, recorded: 4 });
    s.care(v, "2026-07-09 09:00", "2026-07-09 13:00", 0, { held: true, recorded: 4.25 });
  });
  sc("an HR row and a care row with the same check-in; a held care row still wins", ...FN, (s) => {
    s.standardRates(); const w = s.worker();
    s.hr(w, "2026-07-07 09:00", "2026-07-07 17:00", 8); s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8);
    s.hr(w, "2026-07-08 09:00", "2026-07-08 13:00", 4); s.care(w, "2026-07-08 09:00", "2026-07-08 13:00", 0, { held: true, recorded: 4 });
    s.hr(w, "2026-07-09 09:00", "2026-07-09 13:00", 4);
  });
  sc("HR rows only; a demo care row; no worked hours; not checked out", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); const v = s.worker();
    s.hr(w, "2026-07-07 09:00", "2026-07-07 17:00", 8); s.hr(w, "2026-07-08 09:00", "2026-07-08 09:30", 0);
    s.care(v, "2026-07-07 09:00", "2026-07-07 17:00", 8, { demo: true }); s.care(v, "2026-07-08 09:00", "2026-07-08 17:00", null);
    s.care(v, "2026-07-09 09:00", null, null); s.care(v, "2026-07-10 09:00", "2026-07-10 12:00", 3);
  });

  // ── the covered window ──
  sc("covered window: an earlier run with no covered_to starts at the next UTC midnight", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); s.run("2026-06-22", "2026-07-05", "approved");
    s.care(w, "2026-07-06 08:00", "2026-07-06 12:00", 4); s.care(w, "2026-07-06 11:00", "2026-07-06 13:00", 2);
  });
  sc("covered window: an earlier draft's covered_to", ...FN, (s) => {
    s.standardRates(); const w = s.worker(); s.run("2026-06-22", "2026-07-05", "draft", { covered_to: s.at("2026-07-06 03:00") });
    s.care(w, "2026-07-06 02:00", "2026-07-06 04:00", 2); s.care(w, "2026-07-06 03:00", "2026-07-06 05:00", 2);
    s.care(w, "2026-07-19 22:00", "2026-07-19 23:59", 1.98); s.care(w, "2026-07-20 00:00", "2026-07-20 02:00", 2);
  });
  sc("covered window: Sydney across the October daylight saving change", "2026-09-28", "2026-10-11", (s) => {
    s.standardRates(); const w = s.worker(); s.care(w, "2026-10-04 01:00", "2026-10-04 05:00", 3); s.care(w, "2026-10-11 23:00", "2026-10-11 23:45", 0.75);
  });
  sc("covered window: Sydney across the April daylight saving change", "2027-03-29", "2027-04-11", (s) => {
    s.standardRates(); const w = s.worker(); s.care(w, "2027-04-04 01:00", "2027-04-04 05:00", 5); s.care(w, "2027-03-29 00:15", "2027-03-29 04:00", 3.75);
  });
  sc("Perth", ...FN, (s) => { s.standardRates(); s.holiday("2026-07-08", "WA").holiday("2026-07-09", "NSW"); const w = s.worker(); s.care(w, "2026-07-06 00:30", "2026-07-06 06:30", 6); s.care(w, "2026-07-08 09:00", "2026-07-08 13:00", 4); s.care(w, "2026-07-09 09:00", "2026-07-09 13:00", 4); }, "Australia/Perth");
  sc("Adelaide", ...FN, (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2026-07-06 00:30", "2026-07-06 06:30", 6); s.care(w, "2026-07-19 20:00", "2026-07-19 23:30", 3.5); }, "Australia/Adelaide");

  // ── PAYG, salary sacrifice and super ──
  sc("PAYG: no declaration, not provided, applied long ago, foreign, study loan", ...FN, (s) => {
    s.standardRates();
    for (const decl of [null, DECL.notProvided, DECL.appliedLongAgo, DECL.foreign, DECL.loan, DECL.noThreshold]) {
      const w = s.worker({ decl }); s.care(w, "2026-07-07 07:00", "2026-07-07 17:00", 10); s.care(w, "2026-07-09 09:00", "2026-07-09 17:00", 8);
    }
  });
  sc("PAYG: a working holiday maker's earlier pay (counted runs, a draft not counted, a draft replaced)", "2026-08-03", "2026-08-16", (s) => {
    s.standardRates(); const w = s.worker({ decl: DECL.whm }); const v = s.worker({ decl: DECL.whm });
    const r1 = s.run("2026-07-06", "2026-07-19", "approved"); const r2 = s.run("2026-07-20", "2026-08-02", "processed");
    const r0 = s.run("2026-06-22", "2026-07-05", "paid"); const d1 = s.run("2026-07-20", "2026-08-02", "draft"); const d2 = s.run("2026-07-06", "2026-07-12", "draft");
    s.entry(r1, w, 30000.5); s.entry(r2, w, 15000.25); s.entry(r0, w, 999); s.entry(d1, w, 400);
    s.entry(r1, v, 44000); s.entry(d2, v, 1500);
    // last income year's pay never counts (it would move the worker two bands up)
    const last = s.run("2026-06-15", "2026-06-28", "paid"); s.entry(last, w, 90000);
    // a draft no counted run replaces: not counted, and noted
    const u = s.worker({ decl: DECL.whm }); const d3 = s.run("2026-07-27", "2026-08-02", "draft"); s.entry(d3, u, 2000); s.entry(r1, u, 1000);
    s.care(u, "2026-08-06 07:00", "2026-08-06 17:00", 10);
    s.care(w, "2026-08-04 07:00", "2026-08-04 17:00", 10); s.care(v, "2026-08-05 07:00", "2026-08-05 17:00", 10);
  });
  sc("PAYG: a period ending 30 June 2026", "2026-06-17", "2026-06-30", (s) => { s.standardRates(); const w = s.worker(); const v = s.worker({ decl: DECL.whm }); s.care(w, "2026-06-23 07:00", "2026-06-23 17:00", 10); s.care(v, "2026-06-23 07:00", "2026-06-23 17:00", 10); });
  sc("PAYG: a period ending 1 July 2026", "2026-06-18", "2026-07-01", (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2026-06-23 07:00", "2026-06-23 17:00", 10); });
  sc("PAYG: a period ending in July 2027 (the tables notice)", "2027-07-05", "2027-07-18", (s) => { s.standardRates(); const w = s.worker(); s.care(w, "2027-07-06 07:00", "2027-07-06 17:00", 10); });
  // (another percentage cannot be stored: employees.voluntary_super_pct is checked to be 0, 5, 10 or 20)
  sc("salary sacrifice at 0, 5, 10 and 20 percent", ...FN, (s) => {
    s.standardRates();
    for (const pct of [0, 5, 10, 20]) { const w = s.worker({ sacrifice: pct }); s.care(w, "2026-07-07 07:00", "2026-07-07 17:00", 10); s.care(w, "2026-07-08 09:00", "2026-07-08 16:36", 7.6); }
  });
  sc("super at 11.5 percent", ...FN, (s) => { s.config = { superRate: 0.115 }; s.standardRates(); const w = s.worker({ sacrifice: 5 }); s.care(w, "2026-07-07 07:00", "2026-07-07 16:00", 9); });

  // ── several workers ──
  sc("several workers: their order and the order of their shifts", ...FN, (s) => {
    s.standardRates(); s.holiday("2026-07-16");
    const ws = [s.worker({ name: "Zed" }), s.worker({ name: "Amy", level: 3 }), s.worker({ name: "Bo", type: "casual" })];
    s.care(ws[1], "2026-07-07 06:00", "2026-07-07 14:00", 8); s.care(ws[0], "2026-07-07 05:00", "2026-07-07 09:00", 4);
    s.hr(ws[2], "2026-07-15 09:00", "2026-07-15 17:00", 8); s.care(ws[2], "2026-07-16 09:00", "2026-07-16 21:00", 12);
    s.care(ws[0], "2026-07-11 22:00", "2026-07-12 06:00", 8); s.care(ws[1], "2026-07-13 12:00", "2026-07-13 22:30", 10.5);
    s.leave(ws[0], "annual", "2026-07-17", "2026-07-17"); s.cancel(ws[1], "2026-07-14", 2, 72.44);
  });
  return out;
}

/** Scenarios for the server's decided changes and the owner's settings: the browser does these differently (or not at
 *  all), so the SQL suite checks the server's results against the stated rule, by scenario name. */
export function buildServerScenarios(): Scenario[] {
  const out: Scenario[] = [];
  const sc = (name: string, start: string, end: string, build: (s: Scenario) => void, tz = SYD) => {
    const s = new Scenario(900 + out.length + 1, name, tz, start, end);
    build(s);
    out.push(s);
  };
  const FN = ["2026-07-06", "2026-07-19"] as const;
  sc("cancellation pay another period's draft holds stays with it", ...FN, (s) => {
    s.standardRates(); const w = s.label("worker", s.worker());
    const other = s.label("other_draft", s.run("2026-06-22", "2026-07-05", "draft", { covered_to: s.at("2026-07-06 00:00") }));
    const same = s.run(...FN, "draft");
    s.label("held_by_other", s.cancel(w, "2026-07-01", 3, 135.84, { status: "paid", run: other }).id);
    s.label("pending", s.cancel(w, "2026-07-08", 3, 135.84).id);
    s.label("held_by_same", s.cancel(w, "2026-07-09", 2, 72.44, { status: "paid", run: same }).id);
    // an approved run of this same period: what it paid stays paid
    const approvedSame = s.run(...FN, "approved");
    s.label("held_by_approved_same", s.cancel(w, "2026-07-10", 2, 72.44, { status: "paid", run: approvedSame }).id);
    s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8);
    // a worker owed only cancellation pay that the draft being replaced holds
    const c = s.label("cancel_only", s.worker());
    s.label("cancel_only_item", s.cancel(c, "2026-07-11", 2, 72.44, { status: "paid", run: same }).id);
  });
  sc("leave is paid once, one day per worker and date", ...FN, (s) => {
    s.standardRates(); const w = s.label("worker", s.worker()); const v = s.label("paid_up", s.worker());
    const approved = s.label("approved", s.run("2026-07-06", "2026-07-12", "approved")); const same = s.label("same_draft", s.run(...FN, "draft"));
    const approvedSame = s.run(...FN, "approved"); const other = s.label("other_draft", s.run("2026-07-13", "2026-07-26", "draft"));
    const l = s.label("leave", s.leave(w, "annual", "2026-07-08", "2026-07-10").id);
    s.leaveDay(approved, w, l, "2026-07-08"); s.leaveDay(same, w, l, "2026-07-09"); s.leaveDay(approvedSame, w, l, "2026-07-10");
    const m = s.leave(v, "sick", "2026-07-14", "2026-07-14").id as string; s.leaveDay(approved, v, m, "2026-07-14");
    // a day another period's draft holds (it would be lost if that draft were discarded after this run)
    const h = s.label("held_other", s.worker()); const hl = s.leave(h, "sick", "2026-07-15", "2026-07-15").id as string; s.leaveDay(other, h, hl, "2026-07-15");
    // two approved requests on one day, and a request whose end is before its start
    const o = s.label("overlap", s.worker()); const oa = s.leave(o, "annual", "2026-07-13", "2026-07-14").id as string; s.label("overlap_sick", s.leave(o, "sick", "2026-07-14", "2026-07-14").id);
    // Monday 13 July already paid under the annual leave: a later request for that day does not pay it again
    s.leaveDay(approvedSame, o, oa, "2026-07-13"); s.leave(o, "personal", "2026-07-13", "2026-07-13");
    const b = s.label("bad_dates", s.worker()); s.leave(b, "annual", "2026-07-16", "2026-07-15");
    // another organisation's run records a day for one of this organisation's workers: not this organisation's record
    const elsewhere = s.label("other_tenant", s.id()); s.add("tenants", { id: elsewhere, name: "SEC7c other organisation 2", slug: "sec7c-parity-other-2", timezone: "Australia/Sydney" });
    const oRunA = s.id(); s.add("payroll_runs", { id: oRunA, tenant_id: elsewhere, run_number: "PAY-9001", period_start: "2026-07-06", period_end: "2026-07-19", status: "approved", covered_to: null });
    const oRunD = s.id(); s.add("payroll_runs", { id: oRunD, tenant_id: elsewhere, run_number: "PAY-9002", period_start: "2026-07-13", period_end: "2026-07-26", status: "draft", covered_to: null });
    const fp = s.label("foreign_paid", s.worker()); const fpl = s.leave(fp, "annual", "2026-07-16", "2026-07-16").id as string;
    const fh = s.label("foreign_held", s.worker()); const fhl = s.leave(fh, "annual", "2026-07-17", "2026-07-17").id as string;
    s.add("payroll_leave_days", { id: s.id(), tenant_id: elsewhere, payroll_run_id: oRunA, employee_id: fp, leave_request_id: fpl, leave_date: "2026-07-16", hours: 8 });
    s.add("payroll_leave_days", { id: s.id(), tenant_id: elsewhere, payroll_run_id: oRunD, employee_id: fh, leave_request_id: fhl, leave_date: "2026-07-17", hours: 8 });
  });
  sc("leave that cannot be paid is flagged or listed", ...FN, (s) => {
    s.standardRates();
    const z = s.label("level0", s.worker({ level: 0 })); s.label("level0_leave", s.leave(z, "sick", "2026-07-08", "2026-07-08").id); s.care(z, "2026-07-07 09:00", "2026-07-07 17:00", 8);
    const c = s.label("casual", s.worker({ type: "casual" })); s.leave(c, "annual", "2026-07-08", "2026-07-09"); s.leave(c, "sick", "2026-07-15", "2026-07-14");
    const n = s.label("norate", s.worker({ mapping: { stream: "home_care_aged", level: 2, pp: 1, employment_type: "full_time_part_time" } })); s.leave(n, "fdv", "2026-07-13", "2026-07-13");
  });
  sc("rates in force on the shift's date", ...FN, (s) => {
    // a new rate from Wednesday 15 July: the second week's 40 hours straddle it; the week's top-up takes the rate of
    // its last priced day (Friday)
    s.standardRates(); s.rate({ base_hourly_rate: 40, effective_from: "2026-07-15" }); const w = s.label("worker", s.worker());
    // level 3: a new rate from Saturday 18 July, after the week's last shift: the top-up stays at the old rate
    s.rate({ classification_level: 3, base_hourly_rate: 45, effective_from: "2026-07-18", description: "SACS L3.1 new" });
    const t = s.label("level3", s.worker({ level: 3 }));
    // level 4: rates only from Wednesday 15 July: Monday and Tuesday are unpriced, and their hours are not topped up
    s.rate({ classification_level: 4, base_hourly_rate: 44.1, effective_from: "2026-07-15", description: "SACS L4.1" });
    const u = s.label("part_priced", s.worker({ level: 4 }));
    for (const d of ["2026-07-13", "2026-07-14", "2026-07-15", "2026-07-16", "2026-07-17"]) {
      s.care(t, `${d} 07:00`, `${d} 11:00`, 4); s.care(t, `${d} 11:30`, `${d} 15:30`, 4); s.care(u, `${d} 07:00`, `${d} 15:00`, 8);
    }
    s.care(w, "2026-07-07 09:00", "2026-07-07 17:00", 8);
    for (const d of ["2026-07-13", "2026-07-14", "2026-07-15", "2026-07-16", "2026-07-17"]) { s.care(w, `${d} 07:00`, `${d} 11:00`, 4); s.care(w, `${d} 11:30`, `${d} 15:30`, 4); }
    const l = s.label("leaver", s.worker()); s.leave(l, "annual", "2026-07-13", "2026-07-16");
    // level 5: 36.21, then 40.01 from Wednesday: each leave line is rounded, and the gross is their sum (716.46)
    s.rate({ classification_level: 5, base_hourly_rate: 36.21, description: "SACS L5.1" });
    s.rate({ classification_level: 5, base_hourly_rate: 40.01, effective_from: "2026-07-15", description: "SACS L5.1 new" });
    const f = s.label("leaver5", s.worker({ level: 5 })); s.leave(f, "annual", "2026-07-14", "2026-07-15");
  });
  sc("the organisation's own holidays", ...FN, (s) => {
    s.standardRates(); s.holiday("2026-07-15"); s.tenantHoliday("2026-07-15", "remove"); s.tenantHoliday("2026-07-08", "add");
    const other = s.id(); s.add("tenants", { id: other, name: "SEC7c other organisation", slug: "sec7c-parity-other", timezone: SYD });
    s.tenantHoliday("2026-07-09", "add", other);
    const w = s.label("worker", s.worker());
    for (const d of ["2026-07-08", "2026-07-09", "2026-07-15"]) s.care(w, `${d} 09:00`, `${d} 13:00`, 4);
    // an attendance record of a worker who is another organisation's employee: kept, as Unknown, for review
    const x = s.label("stranger", s.id());
    s.add("employees", { id: x, tenant_id: other, full_name: "Other organisation's worker", schads_level: 2, schads_pay_point: 1, schads_employment_type: "part_time", voluntary_super_pct: 0 });
    s.care(x, "2026-07-10 09:00", "2026-07-10 13:00", 4);
    // the same, mapped here (so priced), with a declaration in their own organisation: never read for this one's run
    const y = s.label("stranger_mapped", s.id());
    s.add("employees", { id: y, tenant_id: other, full_name: "Other organisation's worker 2", schads_level: 2, schads_pay_point: 1, schads_employment_type: "part_time", voluntary_super_pct: 0 });
    s.add("schads_worker_mapping", { id: s.id(), tenant_id: s.tenantId, employee_id: y, stream: "sacs", classification_level: 2, pay_point: 1, employment_type: "full_time_part_time", status: "confirmed" });
    s.add("employee_tax_declarations", { id: s.id(), tenant_id: other, employee_id: y, tfn_status: "provided", residency: "foreign", claims_tax_free_threshold: false,
      has_study_loan: true, declared_at: "2026-01-05T00:00:00+00:00", tfn_applied_at: null, superseded_at: null, signed_name: "Fixture Worker", source: "staff_paper", tfn_enc: "\\x01" });
    s.care(y, "2026-07-10 14:00", "2026-07-10 18:00", 4);
  });
  sc("the weekly top-up's hours are counted once", "2026-07-06", "2026-07-12", (s) => {
    s.standardRates(); const w = s.label("worker", s.worker());
    for (const d of ["2026-07-06", "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10"]) { s.care(w, `${d} 07:00`, `${d} 11:00`, 4); s.care(w, `${d} 11:30`, `${d} 15:30`, 4); }
  });
  sc("setting: leave by weekday capacity", ...FN, (s) => {
    s.standardRates(); s.holiday("2026-07-08");
    const a = s.label("capacity30", s.worker({ capacity: 30 })); s.leave(a, "annual", "2026-07-06", "2026-07-12");
    const b = s.label("no_capacity", s.worker()); s.leave(b, "sick", "2026-07-07", "2026-07-07");
    const c = s.label("weekend_only", s.worker({ capacity: 38 })); s.leave(c, "annual", "2026-07-11", "2026-07-12");
    const e = s.label("capacity50", s.worker({ capacity: 50 })); s.leave(e, "sick", "2026-07-07", "2026-07-07");
    const z = s.label("capacity0", s.worker({ capacity: 0 })); s.leave(z, "sick", "2026-07-07", "2026-07-07");
  });
  sc("setting: the payment date", "2026-06-17", "2026-06-30", (s) => {
    s.standardRates(); const w = s.label("worker", s.worker()); s.care(w, "2026-06-23 07:00", "2026-06-23 17:00", 10);
    // a working holiday maker paid $50,000 earlier in 2025-26: paid on 2 July, the run is in 2026-27 and counts none of it
    const h = s.label("whm", s.worker({ decl: DECL.whm })); s.care(h, "2026-06-24 07:00", "2026-06-24 17:00", 10);
    const r = s.run("2026-06-01", "2026-06-14", "paid"); s.entry(r, h, 50000);
  });
  sc("setting: super on ordinary-time earnings", ...FN, (s) => {
    s.standardRates(); const w = s.label("worker", s.worker({ sacrifice: 5 })); s.care(w, "2026-07-07 07:00", "2026-07-07 17:00", 10);
    for (const d of ["2026-07-13", "2026-07-14", "2026-07-15", "2026-07-16", "2026-07-17"]) { s.care(w, `${d} 07:00`, `${d} 11:00`, 4); s.care(w, `${d} 11:30`, `${d} 15:30`, 4); }
  });
  return out;
}
