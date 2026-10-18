// Display helpers shared by the subcontractor workspace sections.
export const AUD = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(n));

export const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });

export const hhmm = (t: string | null) => (t ? t.slice(0, 5) : "—");

// Result of the accounting/sync edge-function route (G6).
export interface SyncResult {
  authorizeUrl?: string; pushed?: number; pulled?: number; pushSkipped?: number; pushErrors?: string[];
  remittancesPosted?: number; remittancesFailed?: number; remittancesNeedMapping?: number; remittancesNeedManual?: number;
}

/** The sync toast: success only when nothing failed or is waiting on the subcontractor. */
export function syncOutcome(d: SyncResult | null): { kind: "success" | "warning"; text: string } {
  const parts = [`${d?.pushed ?? 0} invoice${d?.pushed === 1 ? "" : "s"} posted`, `${d?.remittancesPosted ?? 0} remittance${d?.remittancesPosted === 1 ? "" : "s"} posted`];
  if (d?.pulled) parts.push(`${d.pulled} updated`);
  const problems: string[] = [];
  if (d?.remittancesFailed) problems.push(`${d.remittancesFailed} remittance${d.remittancesFailed === 1 ? "" : "s"} didn’t post`);
  if (d?.remittancesNeedMapping) problems.push(`${d.remittancesNeedMapping} waiting for you to choose accounts`);
  if (d?.remittancesNeedManual) problems.push(`${d.remittancesNeedManual} to record by hand`);
  const otherErrors = (d?.pushErrors?.length ?? 0) - (d?.remittancesFailed ?? 0);
  if (otherErrors > 0) problems.push(`${otherErrors} other error${otherErrors === 1 ? "" : "s"}`);
  return problems.length
    ? { kind: "warning", text: `Synced with problems — ${parts.join(", ")}; ${problems.join(", ")}. See the list below.` }
    : { kind: "success", text: `Synced — ${parts.join(", ")}` };
}

