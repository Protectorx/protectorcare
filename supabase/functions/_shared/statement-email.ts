// The monthly statement as an email (statement re-send from the care app). Pure — no imports — so
// vitest covers it. Mirrors the in-app statement page (src/lib/portal-plan.ts statementHtml):
// plan-managed statements carry no dollar figures; aged care reads "charges", never "invoices".

export interface StatementEmailRow { date: string; service: string; worker: string | null; hours: number; amount: number | null }
export interface StatementEmailInput {
  rows: StatementEmailRow[]; funding: string; label: string; monthLabel: string; provider: string; person: string;
}

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money2 = (n: number) => "$" + n.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function statementEmail(i: StatementEmailInput): { subject: string; html: string; text: string } {
  const withAmounts = i.funding !== "plan_managed";
  const aged = i.funding === "aged_care";
  const pending = aged ? "not yet charged" : "not yet invoiced";
  const totalLabel = aged ? "Total charged" : "Total invoiced";
  const total = i.rows.reduce((a, r) => a + Number(r.amount ?? 0), 0);
  const cell = "padding:6px 8px;border-bottom:1px solid #ccc;text-align:left";
  const num = cell + ";text-align:right";
  const head = `<tr><th style="${cell}">Date</th><th style="${cell}">Service</th><th style="${cell}">Worker</th><th style="${num}">Hours</th>${withAmounts ? `<th style="${num}">Amount</th>` : ""}</tr>`;
  const body = i.rows.map((r) => `<tr><td style="${cell}">${esc(r.date)}</td><td style="${cell}">${esc(r.service)}</td><td style="${cell}">${esc(r.worker ?? "")}</td><td style="${num}">${Number(r.hours).toFixed(2)}</td>${withAmounts ? `<td style="${num}">${r.amount == null ? pending : money2(Number(r.amount))}</td>` : ""}</tr>`).join("");
  const foot = withAmounts && i.rows.length > 0 ? `<tr><td colspan="4" style="${cell};font-weight:700">${totalLabel}</td><td style="${num};font-weight:700">${money2(total)}</td></tr>` : "";
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#201e1d;max-width:640px;margin:auto">
<h2 style="margin:0 0 4px">${esc(i.monthLabel)} statement</h2>
<p style="margin:0 0 16px;color:#555;font-size:13px">${esc(i.person)} · ${esc(i.provider)}</p>
<table style="width:100%;border-collapse:collapse;font-size:12px">${head}${body}${foot}</table>
${withAmounts ? "" : `<p style="margin-top:16px;font-size:13px">Invoices for these services go to your plan manager.</p>`}
<p style="margin-top:16px;font-size:12px;color:#777">You asked for this statement in the ${esc(i.provider)} app. If you didn’t, tell ${esc(i.provider)}.</p>
</div>`;
  const text = [
    `${i.monthLabel} statement — ${i.person} · ${i.provider}`, "",
    ...i.rows.map((r) => `${r.date}  ${r.service}${r.worker ? ` (${r.worker})` : ""}  ${Number(r.hours).toFixed(2)} h${withAmounts ? `  ${r.amount == null ? pending : money2(Number(r.amount))}` : ""}`),
    ...(withAmounts && i.rows.length > 0 ? ["", `${totalLabel}: ${money2(total)}`] : []),
    ...(withAmounts ? [] : ["", "Invoices for these services go to your plan manager."]),
  ].join("\n");
  return { subject: `${i.provider} — ${i.monthLabel} statement`, html, text };
}
