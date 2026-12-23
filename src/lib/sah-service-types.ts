// Support at Home service types (public.sah_service_types) and the contribution category each is in,
// by date (public.sah_service_type_categories). The rule that prices a claim lives in SQL
// (sah_contribution_category / _sah_line_quote); this file only helps the price guide screen show
// and pre-fill a category. Personal care is Independence for services delivered to 30 Sep 2026 and
// Clinical supports from 1 Oct 2026 (health.gov.au, "Personal care contribution change").

export interface SahServiceType {
  code: string;
  name: string;
  sort_order: number;
}

export interface SahServiceTypePeriod {
  service_type: string;
  contribution_category: string;
  effective_from: string;        // YYYY-MM-DD
  effective_to: string | null;   // YYYY-MM-DD, inclusive
}

/** The category a service type is in on `onDate` (YYYY-MM-DD), or null when no period covers it. */
export function categoryForTypeOn(periods: SahServiceTypePeriod[], type: string | null | undefined, onDate: string): string | null {
  if (!type) return null;
  const hit = periods
    .filter((p) => p.service_type === type && p.effective_from <= onDate && (p.effective_to == null || p.effective_to >= onDate))
    .sort((a, b) => (a.effective_from < b.effective_from ? 1 : -1))[0];
  return hit?.contribution_category ?? null;
}

/** Every change of category a service type has had after the first period, e.g. personal care on
 *  2026-10-01, so the screen can say when it moved. */
export function categoryChanges(periods: SahServiceTypePeriod[], type: string): Array<{ from: string; category: string }> {
  const mine = periods.filter((p) => p.service_type === type).sort((a, b) => (a.effective_from < b.effective_from ? -1 : 1));
  return mine.slice(1).map((p) => ({ from: p.effective_from, category: p.contribution_category }));
}
