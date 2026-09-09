// Public-holiday loader (task #14). Cron-invoked quarterly; service-auth.
//
// Source: Nager.Date (date.nager.at) — the maintained machine-readable AU
// source with state subdivisions. (The data.gov.au dataset the handoff named
// was verified [INACTIVE] on 9 Sep 2026 — its last resource is 2025.) The rule
// this exists to honour: proclamation dates are LOADED from a source, never
// typed from memory.
//
// Behaviour: upserts currentYear-1 .. currentYear+2 into public_holidays
// (one row per jurisdiction+date, source-attributed). Rows are never deleted —
// a holiday vanishing upstream must not silently strip penalty rates from a
// payroll that already planned on it; corrections are a human decision.
// After loading, holiday_coverage_gaps() runs and thin years are reported
// loudly in the response and logs.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
import { logger } from "../_shared/log.ts";

interface NagerHoliday {
  date: string;                 // YYYY-MM-DD
  name: string;
  counties: string[] | null;    // ["AU-NSW", ...] or null
  global: boolean;
}

serveWithSentry("load-public-holidays", async (req) => {
  if (!isServiceRoleAuth(req)) {
    return new Response(JSON.stringify({ error: "service role required" }), { status: 403 });
  }
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const log = logger({ fn: "load-public-holidays" });

  const thisYear = new Date().getFullYear();
  const years = [thisYear - 1, thisYear, thisYear + 1, thisYear + 2];
  const fetchedAt = new Date().toISOString().slice(0, 10);
  const source = `nager.date (fetched ${fetchedAt})`;

  let upserted = 0;
  const yearErrors: Record<number, string> = {};

  for (const year of years) {
    let holidays: NagerHoliday[];
    try {
      const res = await fetch(`https://date.nager.at/api/v3/PublicHolidays/${year}/AU`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      holidays = await res.json();
    } catch (e) {
      // A missing FUTURE year is normal (proclamations not published yet);
      // record it and keep going — never fail the whole load over one year.
      yearErrors[year] = e instanceof Error ? e.message : String(e);
      log.warn("year_fetch_failed", { year, error: yearErrors[year] });
      continue;
    }

    const rows: Array<{ jurisdiction: string; holiday_date: string; name: string; source: string }> = [];
    for (const h of holidays) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(h.date) || !h.name) continue; // parse, don't trust
      if (h.global) {
        rows.push({ jurisdiction: "NATIONAL", holiday_date: h.date, name: h.name.slice(0, 200), source });
      } else {
        for (const c of h.counties ?? []) {
          const jur = c.replace(/^AU-/, "");
          if (["NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"].includes(jur)) {
            rows.push({ jurisdiction: jur, holiday_date: h.date, name: h.name.slice(0, 200), source });
          }
        }
      }
    }
    if (rows.length === 0) continue;
    // Dedupe within the batch: two source rows on the same (jurisdiction,
    // date) would make the whole upsert fail with "cannot affect row a
    // second time". Last name wins — the dates are what payroll consumes.
    const unique = [...new Map(rows.map((r) => [`${r.jurisdiction}|${r.holiday_date}`, r])).values()];
    const { error, count } = await db.from("public_holidays")
      .upsert(unique, { onConflict: "jurisdiction,holiday_date", count: "exact" });
    if (error) {
      yearErrors[year] = error.message;
      log.error("year_upsert_failed", { year, error: error.message });
      continue;
    }
    upserted += count ?? rows.length;
  }

  // Coverage after the load: a thin CURRENT or NEXT year is a payroll problem.
  const { data: gaps } = await db.rpc("holiday_coverage_gaps", { _year: null });
  const seriousGaps = (gaps ?? []).filter((g: { yr: number }) => g.yr <= thisYear + 1);
  if (seriousGaps.length > 0) {
    log.error("coverage_gaps", { gaps: seriousGaps });
  }

  return new Response(JSON.stringify({
    upserted,
    years_attempted: years,
    year_errors: yearErrors,
    coverage_gaps: gaps ?? [],
    source,
  }), { headers: { "Content-Type": "application/json" } });
});
