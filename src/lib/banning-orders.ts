// Banning orders under three Acts, shown wherever a participant, their family or coordinator sees a worker, from
// 1 January 2027 (Provider Registration Rules 2018 s 13D(5)-(6)). The database records the checks and blocks a worker
// with an order in force: supabase/migrations/20261224112800_platform_banning_order_checks.sql.

export type BanningRegister = "ndis_act" | "aged_care_act_2024" | "acqsc_act_2018";
export type BanningStatus = "no_order_in_force" | "in_force" | "check_overdue" | "not_checked";

export interface BanningCheckRow {
  register: BanningRegister;
  label: string;
  status: BanningStatus;
  checked_on: string | null;
  next_check_due: string | null;
}

export const BANNING_REGISTERS: { key: BanningRegister; act: string; source: string }[] = [
  { key: "ndis_act", act: "NDIS Act 2013", source: "NDIS Commission compliance and enforcement actions" },
  { key: "aged_care_act_2024", act: "Aged Care Act 2024", source: "aged care Register of banning orders" },
  { key: "acqsc_act_2018", act: "ACQSC Act 2018", source: "aged care banning orders made before the Aged Care Act 2024" },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function day(iso: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

export function registerAct(register: BanningRegister): string {
  return BANNING_REGISTERS.find((r) => r.key === register)?.act ?? register;
}

/** "NDIS Act 2013: no banning order in force (checked 12 Dec 2026)". */
export function banningCheckLine(r: BanningCheckRow): string {
  const act = registerAct(r.register);
  switch (r.status) {
    case "no_order_in_force": return `${act}: no banning order in force (checked ${day(r.checked_on)})`;
    case "in_force": return `${act}: a banning order is in force (checked ${day(r.checked_on)})`;
    case "check_overdue": return `${act}: no banning order in force when last checked (${day(r.checked_on)}); a recheck is due`;
    case "not_checked": return `${act}: not checked yet`;
  }
}

/** One line for all three: the worst result first. */
export function banningSummary(rows: BanningCheckRow[]): { text: string; tone: "ok" | "warn" | "bad" } {
  if (rows.some((r) => r.status === "in_force")) return { text: "A banning order is in force", tone: "bad" };
  if (rows.length === 0 || rows.some((r) => r.status === "not_checked" || r.status === "check_overdue")) {
    return { text: "Banning order checks are not all current", tone: "warn" };
  }
  return { text: "No banning order in force under the NDIS or aged care Acts", tone: "ok" };
}
