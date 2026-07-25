// DEX (DSS Data Exchange) helpers — shape the platform's service delivery into DEX's
// client / case / session model, plus a DRAFT flat export. Pure + unit-tested; the DB fetch
// lives in DexReportTab. Reuses the calendar-quarter maths from qfr.ts (reuse-first).
//
// IMPORTANT: The official DEX bulk upload is SIF XML with government-defined element names,
// service-type codes, and reference-data enums (gender, Indigenous status, country, language,
// reasons-for-assistance, exit reasons, SCORE). None of that is invented here — this produces a
// reconciled DRAFT that must be mapped to the current DSS Data Exchange bulk-upload spec before
// lodgement. The UI flags this prominently.

import type { QuarterRef } from "@/lib/qfr";
export { recentQuarters } from "@/lib/qfr";

export interface RawServiceRecord {
  id: string;
  client_id: string | null;
  service_date: string | null;   // YYYY-MM-DD
  service_type: string | null;
  hours: number | null;
}

export interface RawDexClient {
  id: string;
  date_of_birth?: string | null;
  city?: string | null;
  state?: string | null;
  zip_code?: string | null;
  primary_disability?: string | null;
}

export interface DexClientRow {
  clientId: string;
  dateOfBirth: string | null;
  suburb: string | null;
  state: string | null;
  postcode: string | null;
  hasDisability: boolean;
  sessionCount: number;
}

export interface DexSessionRow {
  sessionId: string;
  caseId: string;
  clientId: string;
  sessionDate: string;
  serviceType: string;
  quantityHours: number;
}

export interface DexServiceTypeBreakdown {
  serviceType: string;
  sessions: number;
  hours: number;
}

export interface DexSnapshot {
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
  clients: DexClientRow[];
  sessions: DexSessionRow[];
  clientCount: number;
  caseCount: number;
  sessionCount: number;
  totalHours: number;
  serviceTypeBreakdown: DexServiceTypeBreakdown[];
  notes: string[];
}

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Stable, non-identifying DEX case id derived from the provider client id (draft convention). */
export function dexCaseId(clientId: string): string {
  return `CASE-${clientId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

/** Aggregate service records + clients into a DEX client/case/session snapshot for a period.
 *  Fail-closed: records missing a client or a service date are DROPPED (DEX requires both) and
 *  counted in a note rather than silently guessed. */
export function buildDexSnapshot(
  period: Pick<QuarterRef, "label" | "start" | "end">,
  records: RawServiceRecord[],
  clients: RawDexClient[],
): DexSnapshot {
  const clientById = new Map(clients.map((c) => [c.id, c]));
  const valid = records.filter((r) => r.client_id && r.service_date);

  const sessions: DexSessionRow[] = valid.map((r) => ({
    sessionId: r.id,
    clientId: r.client_id as string,
    caseId: dexCaseId(r.client_id as string),
    sessionDate: r.service_date as string,
    serviceType: (r.service_type && r.service_type.trim()) || "Unspecified",
    quantityHours: round2(Number(r.hours)),
  }));

  const sessionsByClient = new Map<string, number>();
  for (const s of sessions) sessionsByClient.set(s.clientId, (sessionsByClient.get(s.clientId) ?? 0) + 1);

  const clientRows: DexClientRow[] = [...sessionsByClient.keys()].map((id) => {
    const c = clientById.get(id);
    return {
      clientId: id,
      dateOfBirth: c?.date_of_birth ?? null,
      suburb: c?.city ?? null,
      state: c?.state ?? null,
      postcode: c?.zip_code ?? null,
      hasDisability: !!(c?.primary_disability && String(c.primary_disability).trim()),
      sessionCount: sessionsByClient.get(id) ?? 0,
    };
  });

  const btMap = new Map<string, { sessions: number; hours: number }>();
  for (const s of sessions) {
    const e = btMap.get(s.serviceType) ?? { sessions: 0, hours: 0 };
    e.sessions += 1;
    e.hours += s.quantityHours;
    btMap.set(s.serviceType, e);
  }
  const serviceTypeBreakdown = [...btMap.entries()]
    .map(([serviceType, v]) => ({ serviceType, sessions: v.sessions, hours: round2(v.hours) }))
    .sort((a, b) => b.sessions - a.sessions || a.serviceType.localeCompare(b.serviceType));

  const skipped = records.length - valid.length;
  const missingDob = clientRows.filter((c) => !c.dateOfBirth).length;
  const notes: string[] = [];
  if (!sessions.length) notes.push("No service records in this period — DEX has nothing to report.");
  if (skipped > 0) notes.push(`${skipped} service record(s) skipped — missing client or service date (DEX requires both).`);
  if (missingDob > 0) notes.push(`${missingDob} client(s) have no date of birth on file — DEX requires DOB or a birth-date-estimate flag.`);
  notes.push("Gender, Indigenous status, country of birth and main language aren't captured on the client record yet — DEX requires these (or a 'not stated' code). Collect them before live upload.");
  notes.push("Cases are modelled one-per-client; DEX group activities (multi-client sessions) and SCORE outcomes aren't represented in this draft.");

  return {
    periodLabel: period.label,
    periodStart: period.start,
    periodEnd: period.end,
    clients: clientRows,
    sessions,
    clientCount: clientRows.length,
    caseCount: clientRows.length,
    sessionCount: sessions.length,
    totalHours: round2(sessions.reduce((s, r) => s + r.quantityHours, 0)),
    serviceTypeBreakdown,
    notes,
  };
}

const esc = (v: unknown) => {
  const str = String(v ?? "");
  return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
};

/** DRAFT DEX export — one flat row per session with the case + client fields DEX needs.
 *  Must be transformed into the official DEX bulk-upload SIF XML before lodgement. */
export function buildDexCsv(snap: DexSnapshot): string {
  const header = [
    "CaseId", "ClientId", "SessionDate", "ServiceType", "QuantityHours",
    "ClientDOB", "ClientSuburb", "ClientState", "ClientPostcode", "ClientHasDisability",
  ];
  const byId = new Map(snap.clients.map((c) => [c.clientId, c]));
  const rows = snap.sessions.map((s) => {
    const c = byId.get(s.clientId);
    return [
      s.caseId, s.clientId, s.sessionDate, s.serviceType, s.quantityHours,
      c?.dateOfBirth ?? "", c?.suburb ?? "", c?.state ?? "", c?.postcode ?? "",
      c?.hasDisability ? "Y" : "N",
    ];
  });
  return [header.join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
}
