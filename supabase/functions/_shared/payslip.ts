// Shared payslip HTML builder, used by generate-payslip (view/print) and
// deliver-payslips (email on pay day). Kept dependency-free.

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
  empName: string;
  empDept: string;
  schadsLevel: number | string;
  runNumber: string;
  periodStart: string;
  periodEnd: string;
  totalHours: number;
  overtimeHours: number;
  grossPay: number;
  taxAmount: number;
  superAmount: number;
  netPay: number;
  taxRate: number;
  superRate: number;
  shifts: any[];
}

export function buildPayslipHtml(d: PayslipData): string {
  const fmt = (n: number) => "$" + n.toFixed(2);
  const e = escapeHtml;
  const shiftRows = d.shifts.slice(0, 20).map((s: any) =>
    "<tr>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee\">" + e(s.date || "-") + "</td>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee\">" + Number(s.hours).toFixed(1) + "h</td>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee\">" + e(s.dayType || "weekday") + "</td>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee\">" + (s.baseRate ? fmt(s.baseRate) : s.rate ? fmt(s.rate) : "-") + "/hr</td>" +
      "<td style=\"padding:4px 8px;border-bottom:1px solid #eee;text-align:right;font-weight:600\">" + fmt(s.total) + "</td>" +
    "</tr>"
  ).join("");

  const emptyShiftRow = "<tr><td colspan=\"5\" style=\"padding:8px;text-align:center;color:#9ca3af\">No detailed shift data available</td></tr>";

  return [
    "<!DOCTYPE html>",
    "<html>",
    "<head>",
    "<meta charset=\"utf-8\">",
    "<style>",
    "  body { font-family: Arial, Helvetica, sans-serif; color: #1a1a1a; margin: 0; padding: 20px; font-size: 13px; }",
    "  .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 24px; border-bottom: 3px solid #2563eb; padding-bottom: 16px; }",
    "  .company { font-size: 20px; font-weight: 700; color: #2563eb; }",
    "  .badge { background: #dbeafe; color: #2563eb; padding: 3px 10px; border-radius: 12px; font-size: 11px; font-weight: 600; }",
    "  .section { margin-bottom: 16px; }",
    "  .section-title { font-weight: 700; font-size: 14px; color: #374151; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; margin-bottom: 8px; }",
    "  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }",
    "  .field-label { font-size: 11px; color: #6b7280; text-transform: uppercase; letter-spacing: 0.5px; }",
    "  .field-value { font-weight: 600; font-size: 14px; }",
    "  table { width: 100%; border-collapse: collapse; }",
    "  th { background: #f3f4f6; padding: 6px 8px; text-align: left; font-size: 11px; text-transform: uppercase; color: #6b7280; }",
    "  .summary { background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 8px; padding: 16px; margin-top: 16px; }",
    "  .summary-grid { display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 12px; text-align: center; }",
    "  .summary-value { font-size: 18px; font-weight: 700; }",
    "  .net-pay { color: #059669; font-size: 22px; }",
    "  .footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #e5e7eb; font-size: 11px; color: #9ca3af; text-align: center; }",
    "</style>",
    "</head>",
    "<body>",
    "  <div class=\"header\">",
    "    <div>",
    "      <div class=\"company\">" + e(d.tenantName) + "</div>",
    "      <div style=\"color:#6b7280;margin-top:4px\">Pay Statement</div>",
    "    </div>",
    "    <div style=\"text-align:right\">",
    "      <div class=\"badge\">PAYSLIP</div>",
    "      <div style=\"margin-top:8px;font-size:12px;color:#6b7280\">" + e(d.runNumber) + "</div>",
    "    </div>",
    "  </div>",
    "  <div class=\"section\">",
    "    <div class=\"section-title\">Employee Details</div>",
    "    <div class=\"grid\">",
    "      <div class=\"field\"><div class=\"field-label\">Name</div><div class=\"field-value\">" + e(d.empName) + "</div></div>",
    "      <div class=\"field\"><div class=\"field-label\">Department</div><div class=\"field-value\">" + e(d.empDept || "-") + "</div></div>",
    "      <div class=\"field\"><div class=\"field-label\">SCHADS Level</div><div class=\"field-value\">Level " + e(d.schadsLevel) + "</div></div>",
    "      <div class=\"field\"><div class=\"field-label\">Pay Period</div><div class=\"field-value\">" + e(d.periodStart) + " to " + e(d.periodEnd) + "</div></div>",
    "    </div>",
    "  </div>",
    "  <div class=\"section\">",
    "    <div class=\"section-title\">Shift Breakdown</div>",
    "    <table>",
    "      <thead><tr><th>Date</th><th>Hours</th><th>Day Type</th><th>Rate</th><th style=\"text-align:right\">Amount</th></tr></thead>",
    "      <tbody>" + (shiftRows || emptyShiftRow) + "</tbody>",
    "    </table>",
    "  </div>",
    "  <div class=\"section\">",
    "    <div class=\"section-title\">Hours Summary</div>",
    "    <div class=\"grid\">",
    "      <div class=\"field\"><div class=\"field-label\">Total Hours</div><div class=\"field-value\">" + d.totalHours.toFixed(1) + "h</div></div>",
    "      <div class=\"field\"><div class=\"field-label\">Overtime Hours</div><div class=\"field-value\">" + d.overtimeHours.toFixed(1) + "h</div></div>",
    "    </div>",
    "  </div>",
    "  <div class=\"summary\">",
    "    <div class=\"section-title\" style=\"border:none;margin:0 0 12px 0\">Pay Summary</div>",
    "    <div class=\"summary-grid\">",
    "      <div>",
    "        <div class=\"field-label\">Gross Pay</div>",
    "        <div class=\"summary-value\">" + fmt(d.grossPay) + "</div>",
    "      </div>",
    "      <div>",
    "        <div class=\"field-label\">Tax (PAYG " + (d.taxRate * 100).toFixed(0) + "%)</div>",
    "        <div class=\"summary-value\" style=\"color:#dc2626\">-" + fmt(d.taxAmount) + "</div>",
    "      </div>",
    "      <div>",
    "        <div class=\"field-label\">Super (SG " + (d.superRate * 100).toFixed(1) + "%)</div>",
    "        <div class=\"summary-value\" style=\"color:#6b7280\">" + fmt(d.superAmount) + "</div>",
    "      </div>",
    "      <div>",
    "        <div class=\"field-label\">Net Pay</div>",
    "        <div class=\"summary-value net-pay\">" + fmt(d.netPay) + "</div>",
    "      </div>",
    "    </div>",
    "  </div>",
    "  <div class=\"footer\">",
    "    This payslip was generated by " + e(d.tenantName) + " on " + new Date().toLocaleDateString("en-AU") + ".<br>",
    "    Superannuation is paid in addition to net pay. Tax amounts are indicative - refer to your annual PAYG summary for final figures.",
    "  </div>",
    "</body>",
    "</html>",
  ].join("\n");
}
