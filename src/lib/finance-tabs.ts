// The tab is in the URL (?tab=shifts) so other pages can send people straight to it — Billing Ops
// says "raise invoices on the From Shifts tab" and links here.
export const FINANCE_TABS = ["invoices", "billing", "shifts", "payments", "banking", "super"] as const;
export type FinanceTab = (typeof FINANCE_TABS)[number];
export function financeTab(param: string | null): FinanceTab {
  return (FINANCE_TABS as readonly string[]).includes(param ?? "") ? (param as FinanceTab) : "invoices";
}
