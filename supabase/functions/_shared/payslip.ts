// Shared payslip HTML builder, used by generate-payslip (view/print) and
// deliver-payslips (email on pay day). Kept dependency-free (no Deno globals) so
// the unit tests can import it directly.
//
// Fair Work Regulations 3.46 — a payslip must show: employer name and ABN, employee
// name, pay period, date of payment, gross and net pay, each loading/allowance/penalty
// and the rates and hours behind them, each deduction with who it was paid to, and
// the super contribution with the fund it goes to. Every one of those is below.

export function escapeHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface PayslipData {
  tenantName: string;
  employerLegalName?: string | null;
  employerAbn?: string | null;
  empName: string;
  empDept: string;
  schadsLevel: number | string;
  runNumber: string;
  periodStart: string;
  periodEnd: string;
  paymentDate?: string | null;
  totalHours: number;
  overtimeHours: number;
  grossPay: number;
  taxAmount: number;
  superAmount: number;
  netPay: number;
  taxRate: number;
  superRate: number;
  // deno-lint-ignore no-explicit-any
  shifts: any[];
  /** Pre-tax voluntary super (salary sacrifice), from breakdown_json. */
  salarySacrificeSuper?: number;
  salarySacrificePct?: number;
  /** Non-taxable reimbursements added to net pay (e.g. km travel). */
  reimbursements?: Record<string, number>;
  superFundName?: string | null;
  /** How PAYG was worked out, as the payroll engine recorded it (breakdown_json.taxBasis). */
  taxBasis?: string | null;
  /** The provider's logo — only passed when the provider is verified (see payslipLogo). */
  logoUrl?: string | null;
}

/**
 * The pay slip's tax line from the basis the payroll engine recorded (src/lib/payg-tax.ts basisOf /
 * calculateWithholding): residency, tax-free threshold, study loan, TFN applied for, or no TFN quoted
 * (flat rate). Null when the entry predates the engine recording it — nothing is guessed.
 */
export function payslipTaxBasis(basis: unknown): { text: string; advice: string | null } | null {
  if (typeof basis !== "string" || !basis.trim()) return null;
  const b = basis.trim();
  const text = b.charAt(0).toUpperCase() + b.slice(1);
  if (/^no TFN quoted/i.test(b)) {
    return { text, advice: "No tax file number was quoted, so tax was withheld at the flat no-TFN rate. Give your employer your TFN and normal rates apply from your next pay." };
  }
  if (/^no TFN declaration on file/i.test(b)) {
    return { text, advice: "Complete your tax file number declaration so your tax is worked out on your own details." };
  }
  if (/TFN applied for/i.test(b)) {
    return { text, advice: "You've applied for a TFN: normal rates apply for 28 days from when you applied. Give your employer your TFN before then, or the no-TFN rate applies." };
  }
  return { text, advice: null };
}

/** The logo for the header: verified providers only, https only (it is fetched by mail clients). */
export function payslipLogo(branding: { logo_url?: unknown; verified?: unknown } | null | undefined): string | null {
  if (!branding || branding.verified !== true || typeof branding.logo_url !== "string") return null;
  try {
    const u = new URL(branding.logo_url.trim());
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export interface PayslipLine { date: string; description: string; hours: number | null; rate: number | null; amount: number }

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Normalise payroll breakdown rows into printable lines. The engine writes several shapes: worked
 * shifts (date/hours/total), broken-shift allowances, paid leave (leave_pay), cancelled-shift pay
 * (amount) and the weekly 38h overtime top-up (topup_amount). Every one is money the worker is
 * owed, so every one must appear — none may be dropped or printed as NaN.
 */
// deno-lint-ignore no-explicit-any
export function payslipLines(rows: any[]): PayslipLine[] {
  const out: PayslipLine[] = [];
  for (const s of rows ?? []) {
    if (!s || typeof s !== "object") continue;
    if (s.leave) {
      const annual = num(s.annual_leave_hours) ?? 0;
      const other = num(s.other_paid_leave_hours) ?? 0;
      const parts = [
        annual ? `annual ${annual}h incl. ${num(s.annual_leave_loading_pct) ?? 17.5}% loading` : null,
        other ? `other paid leave ${other}h` : null,
      ].filter(Boolean).join("; ");
      out.push({ date: "", description: `Paid leave${parts ? ` — ${parts}` : ""}`, hours: annual + other || null, rate: num(s.base_rate), amount: num(s.leave_pay) ?? 0 });
    } else if (s.cancelled_shift_pay) {
      out.push({ date: "", description: "Cancelled-shift pay (short-notice cancellation)", hours: num(s.hours), rate: null, amount: num(s.amount) ?? 0 });
    } else if (s.adjustment === "weekly_38h_ot_topup") {
      out.push({ date: "", description: "Overtime — weekly hours over 38", hours: num(s.missing_ot_hours), rate: null, amount: num(s.topup_amount) ?? 0 });
    } else if (s.payroll_correction) {
      // A manager/admin corrected this entry after approval, before payment (correct_payroll_entry).
      out.push({ date: String(s.date ?? "").slice(0, 10), description: `Pay correction before payment${s.reason ? ` — ${s.reason}` : ""}`, hours: num(s.delta_hours), rate: null, amount: num(s.delta_gross) ?? 0 });
    } else if (s.payroll_adjustment) {
      // A correction to an already-PAID run, carried into this pay (apply_payroll_adjustments).
      out.push({ date: String(s.date ?? "").slice(0, 10), description: `Correction to pay run ${s.source_run_number ?? "(earlier run)"}${s.reason ? ` — ${s.reason}` : ""}`, hours: null, rate: null, amount: num(s.delta_gross) ?? 0 });
    } else if (s.brokenShiftTier) {
      out.push({ date: String(s.date ?? ""), description: `Broken-shift allowance (${s.brokenShiftTier} break${s.brokenShiftTier > 1 ? "s" : ""})`, hours: null, rate: null, amount: num(s.total) ?? 0 });
    } else {
      const extras = [
        s.dayType && s.dayType !== "weekday" ? String(s.dayType).replace(/_/g, " ") : null,
        num(s.overtime) ? "incl. overtime" : null,
        s.method === "flat_rate" ? "flat rate" : null,
      ].filter(Boolean).join(", ");
      out.push({
        date: String(s.date ?? ""),
        description: `Ordinary hours${extras ? ` (${extras})` : ""}`,
        hours: num(s.hours),
        rate: num(s.effectiveRate) ?? num(s.baseRate) ?? num(s.rate),
        amount: num(s.total) ?? num(s.amount) ?? 0,
      });
    }
  }
  return out;
}

const REIMBURSEMENT_LABEL: Record<string, string> = { km_travel: "Travel reimbursement (km)" };

export interface SummaryRow { label: string; amount: number; kind: "plus" | "minus" | "total" | "info"; note?: string }

/** The money story from gross to net, then super. */
export function payslipSummary(d: PayslipData): SummaryRow[] {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const sacrifice = d.salarySacrificeSuper ?? 0;
  const reimb = Object.entries(d.reimbursements ?? {}).filter(([, v]) => Number(v) > 0);
  const fund = d.superFundName || "your nominated fund (or the employer's default fund)";
  const rows: SummaryRow[] = [{ label: "Gross pay", amount: d.grossPay, kind: "total" }];
  if (sacrifice > 0) {
    rows.push({ label: `Salary sacrifice to super${d.salarySacrificePct ? ` (${d.salarySacrificePct}%)` : ""}`, amount: sacrifice, kind: "minus", note: `Paid to ${fund}` });
    rows.push({ label: "Taxable pay", amount: r2(d.grossPay - sacrifice), kind: "total" });
  }
  rows.push({ label: "PAYG tax withheld", amount: d.taxAmount, kind: "minus", note: "Paid to the ATO" });
  for (const [k, v] of reimb) rows.push({ label: REIMBURSEMENT_LABEL[k] ?? k.replace(/_/g, " "), amount: Number(v), kind: "plus", note: "Not taxed" });
  rows.push({ label: "Net pay", amount: d.netPay, kind: "total" });
  rows.push({ label: `Super guarantee (${(d.superRate * 100).toFixed(1)}%)`, amount: r2(d.superAmount - sacrifice), kind: "info", note: `Paid by your employer to ${fund}, on top of your pay` });
  if (sacrifice > 0) rows.push({ label: "Total super this pay", amount: d.superAmount, kind: "info", note: "Super guarantee + salary sacrifice" });
  return rows;
}

export function buildPayslipHtml(d: PayslipData): string {
  const fmt = (n: number) => (n < 0 ? "-$" : "$") + Math.abs(n).toFixed(2);
  const e = escapeHtml;
  const td = "padding:4px 8px;border-bottom:1px solid #eee";
  const lineRows = payslipLines(d.shifts).map((l) =>
    "<tr>" +
      `<td style="${td}">${e(l.date || "—")}</td>` +
      `<td style="${td}">${e(l.description)}</td>` +
      `<td style="${td};text-align:right">${l.hours != null ? l.hours.toFixed(2) + "h" : "—"}</td>` +
      `<td style="${td};text-align:right">${l.rate != null ? fmt(l.rate) + "/hr" : "—"}</td>` +
      `<td style="${td};text-align:right;font-weight:600">${fmt(l.amount)}</td>` +
    "</tr>").join("");
  const emptyRow = "<tr><td colspan=\"5\" style=\"padding:8px;text-align:center;color:#9ca3af\">No detailed pay lines recorded for this period</td></tr>";

  const summaryRows = payslipSummary(d).map((r) => {
    const sign = r.kind === "minus" ? "−" : r.kind === "plus" ? "+" : "";
    const weight = r.kind === "total" ? "font-weight:700" : "";
    const color = r.kind === "minus" ? "color:#b91c1c" : r.kind === "info" ? "color:#4b5563" : "";
    return "<tr>" +
      `<td style="${td};${weight}">${e(r.label)}${r.note ? `<div style="font-size:11px;color:#6b7280;font-weight:400">${e(r.note)}</div>` : ""}</td>` +
      `<td style="${td};text-align:right;${weight};${color}">${sign}${fmt(r.amount)}</td>` +
    "</tr>";
  }).join("");

  const employer = d.employerLegalName && d.employerLegalName !== d.tenantName ? `${d.employerLegalName} (trading as ${d.tenantName})` : d.tenantName;
  const tb = payslipTaxBasis(d.taxBasis);
  const taxBasisBlock = tb
    ? "    <div style=\"margin-top:8px;padding:8px;background:#f9fafb;border:1px solid #e5e7eb\"><div class=\"field-label\">Tax worked out as</div><div style=\"font-weight:600\">" + e(tb.text) + "</div>" +
      (tb.advice ? "<div style=\"font-size:11px;color:#6b7280;margin-top:2px\">" + e(tb.advice) + "</div>" : "") + "</div>"
    : "";
  const logo = d.logoUrl ? "<img src=\"" + e(d.logoUrl) + "\" alt=\"" + e(d.tenantName) + " logo\" style=\"max-height:48px;max-width:180px;display:block;margin-bottom:6px\">" : "";

  return [
    "<!DOCTYPE html>",
    "<html>",
    "<head>",
    "<meta charset=\"utf-8\">",
    "<title>Payslip " + e(d.runNumber) + " — " + e(d.empName) + "</title>",
    "<style>",
    "  body { font-family: Arial, Helvetica, sans-serif; color: #1a1a1a; margin: 0; padding: 20px; font-size: 13px; }",
    "  .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 24px; border-bottom: 3px solid #ec3013; padding-bottom: 16px; }",
    "  .company { font-size: 20px; font-weight: 700; color: #ec3013; }",
    "  .badge { background: #fde4df; color: #ec3013; padding: 3px 10px; font-size: 11px; font-weight: 600; }",
    "  .section { margin-bottom: 16px; }",
    "  .section-title { font-weight: 700; font-size: 14px; color: #374151; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; margin-bottom: 8px; }",
    "  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }",
    "  .field-label { font-size: 11px; color: #6b7280; text-transform: uppercase; letter-spacing: 0.5px; }",
    "  .field-value { font-weight: 600; font-size: 14px; }",
    "  table { width: 100%; border-collapse: collapse; }",
    "  th { background: #f3f4f6; padding: 6px 8px; text-align: left; font-size: 11px; text-transform: uppercase; color: #6b7280; }",
    "  .footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #e5e7eb; font-size: 11px; color: #9ca3af; text-align: center; }",
    "  @media print { body { padding: 0; } }",
    "</style>",
    "</head>",
    "<body>",
    "  <div class=\"header\">",
    "    <div>",
    "      " + logo + "<div class=\"company\">" + e(employer) + "</div>",
    "      <div style=\"color:#6b7280;margin-top:4px\">" + (d.employerAbn ? "ABN " + e(d.employerAbn) : "ABN not recorded") + "</div>",
    "    </div>",
    "    <div style=\"text-align:right\">",
    "      <div class=\"badge\">PAYSLIP</div>",
    "      <div style=\"margin-top:8px;font-size:12px;color:#6b7280\">" + e(d.runNumber) + "</div>",
    "    </div>",
    "  </div>",
    "  <div class=\"section\">",
    "    <div class=\"section-title\">Employee</div>",
    "    <div class=\"grid\">",
    "      <div><div class=\"field-label\">Name</div><div class=\"field-value\">" + e(d.empName) + "</div></div>",
    "      <div><div class=\"field-label\">Classification</div><div class=\"field-value\">SCHADS Level " + e(d.schadsLevel) + (d.empDept ? " · " + e(d.empDept) : "") + "</div></div>",
    "      <div><div class=\"field-label\">Pay period</div><div class=\"field-value\">" + e(d.periodStart) + " to " + e(d.periodEnd) + "</div></div>",
    "      <div><div class=\"field-label\">Payment date</div><div class=\"field-value\">" + e(d.paymentDate || "—") + "</div></div>",
    "    </div>",
    "  </div>",
    "  <div class=\"section\">",
    "    <div class=\"section-title\">Earnings</div>",
    "    <table>",
    "      <thead><tr><th>Date</th><th>Description</th><th style=\"text-align:right\">Hours</th><th style=\"text-align:right\">Rate</th><th style=\"text-align:right\">Amount</th></tr></thead>",
    "      <tbody>" + (lineRows || emptyRow) + "</tbody>",
    "    </table>",
    "    <div style=\"margin-top:6px;font-size:11px;color:#6b7280\">Total hours " + d.totalHours.toFixed(2) + "h · overtime " + d.overtimeHours.toFixed(2) + "h. Rates shown include any penalty or loading that applied.</div>",
    "  </div>",
    "  <div class=\"section\">",
    "    <div class=\"section-title\">Pay summary</div>",
    "    <table>" + summaryRows + "</table>",
    taxBasisBlock,
    "  </div>",
    "  <div class=\"footer\">",
    "    Issued by " + e(employer) + " on " + new Date().toLocaleDateString("en-AU") + ".<br>",
    "    Super guarantee is paid by your employer in addition to your pay. Your official income statement is available in myGov after 30 June.",
    "  </div>",
    "</body>",
    "</html>",
  ].join("\n");
}

/**
 * The breakdown rows plus one row per payroll correction, so the printed lines still add up to the
 * gross pay after a manager's correction (breakdown_json.corrections, in place before payment) or a
 * correction to an earlier paid run carried into this pay (breakdown_json.adjustments).
 */
// deno-lint-ignore no-explicit-any
export function payslipRows(b: any): any[] {
  const rows = Array.isArray(b?.shifts) ? [...b.shifts] : [];
  for (const c of Array.isArray(b?.corrections) ? b.corrections : []) {
    const before = num(c?.before?.gross_pay), after = num(c?.after?.gross_pay);
    const hb = num(c?.before?.total_hours), ha = num(c?.after?.total_hours);
    rows.push({ payroll_correction: true, date: c?.at ?? "", reason: c?.reason ?? null,
      delta_gross: before != null && after != null ? Math.round((after - before) * 100) / 100 : 0,
      delta_hours: hb != null && ha != null && ha !== hb ? Math.round((ha - hb) * 100) / 100 : null });
  }
  for (const a of Array.isArray(b?.adjustments) ? b.adjustments : []) {
    rows.push({ payroll_adjustment: true, date: a?.corrected_at ?? "", reason: a?.reason ?? null,
      source_run_number: a?.source_run_number ?? null, delta_gross: num(a?.delta_gross) ?? 0 });
  }
  return rows;
}

/** Build PayslipData from a payroll entry and its context (shared by both functions). */
export function payslipDataFromEntry(input: {
  // deno-lint-ignore no-explicit-any
  entry: any; run: any;
  tenant: { name?: string | null; legal_name?: string | null; abn?: string | null } | null;
  /** _tenant_branding(tenant) — the logo is used only when the provider is verified. */
  branding?: { logo_url?: unknown; verified?: unknown } | null;
  employee: { full_name?: string | null; department?: string | null; schads_level?: number | null; super_fund_name?: string | null } | null;
}): PayslipData {
  const { entry, run, tenant, employee, branding } = input;
  // deno-lint-ignore no-explicit-any
  const b = (entry?.breakdown_json as any) || {};
  // the date the pay was made (reg 3.46): the run's payment date, else (older runs) the day it was approved
  const paid = run?.payment_date ? String(run.payment_date).slice(0, 10)
    : run?.approved_at ? new Date(run.approved_at).toISOString().slice(0, 10) : null;
  return {
    tenantName: tenant?.name || "ProtectorCare",
    employerLegalName: tenant?.legal_name ?? null,
    employerAbn: tenant?.abn ?? null,
    empName: employee?.full_name || "Employee",
    empDept: employee?.department || "",
    schadsLevel: employee?.schads_level ?? b.schadsLevel ?? "-",
    runNumber: run?.run_number || "-",
    periodStart: run?.period_start || "",
    periodEnd: run?.period_end || "",
    paymentDate: paid,
    totalHours: Number(entry?.total_hours) || 0,
    overtimeHours: Number(entry?.overtime_hours) || 0,
    grossPay: Number(entry?.gross_pay) || 0,
    taxAmount: Number(entry?.tax_amount) || 0,
    superAmount: Number(entry?.super_amount) || 0,
    netPay: Number(entry?.net_pay) || 0,
    taxRate: Number(b.taxRate) || 0,
    superRate: Number(b.superRate) || 0.12,
    shifts: payslipRows(b),
    salarySacrificeSuper: Number(b.salarySacrificeSuper) || 0,
    salarySacrificePct: Number(b.salarySacrificePct) || 0,
    reimbursements: b.reimbursements && typeof b.reimbursements === "object" ? b.reimbursements : {},
    superFundName: employee?.super_fund_name ?? null,
    taxBasis: typeof b.taxBasis === "string" ? b.taxBasis : null,
    logoUrl: payslipLogo(branding),
  };
}
