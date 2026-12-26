// Print-document edge function — renders A4 HTML for 5 document types.
//
// Returns `{ html, title }` to the caller. Browser opens in a new
// window and triggers print preview via `usePrintDocument` hook in
// src/hooks/use-print-document.ts.
//
// Hardening deltas vs. the original deployed version:
//   * serveWithSentry wrap (joins the 51-function Sentry coverage)
//   * Structured _shared/log.ts logger (request_id flows everywhere)
//   * `esc()` on every HTML interpolation (XSS via tenant data closed)
//   * CORS allowlist via PUBLIC_SITE_ORIGIN (was `*`)
//   * Scrubbed catch returns `internal_error` (no err.message leak)
//   * Audit-write failure surfaces via structured logger, not silent
//
// Tenant scope: every fetch carries .eq("tenant_id", profile.tenant_id).
// Auth: rejects without Bearer + getUser. No admin-role gate — print
// is a normal operational action; audit trail is in print_jobs.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { logger, getOrCreateRequestId } from "../_shared/log.ts";
import { callerIsAuditor } from "../_shared/auditor-guard.ts";
import { canOpenWorkerUpload, documentComplianceBucket, WORKER_DOCUMENT_BUCKET } from "../_shared/worker-document.ts";
import { storedDocumentPathOk } from "../_shared/storage-path.ts";
import { brandHeaderHtml, docBrand, type DocBrand } from "./branding.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const PRINT_CSS = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: Arial, Helvetica, sans-serif; color: #1a1a1a; font-size: 12px; padding: 24px; }
@media print {
  body { padding: 0; }
  @page { size: A4; margin: 15mm; }
  .no-print { display: none !important; }
  tr { page-break-inside: avoid; }
}
.header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 20px; border-bottom: 3px solid #ec3013; padding-bottom: 12px; }
.company { font-size: 18px; font-weight: 700; color: #ec3013; }
.doc-type { font-size: 12px; color: #6b7280; margin-top: 3px; }
.badge { background: #fde4df; color: #ec3013; padding: 3px 10px; border-radius: 0; font-size: 10px; font-weight: 700; letter-spacing: 0.5px; }
.section { margin-bottom: 16px; }
.section-title { font-weight: 700; font-size: 12px; color: #374151; border-bottom: 1px solid #e5e7eb; padding-bottom: 3px; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.5px; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.grid-3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 16px; }
.field { margin-bottom: 5px; }
.field-label { font-size: 10px; color: #9ca3af; text-transform: uppercase; letter-spacing: 0.4px; }
.field-value { font-weight: 600; font-size: 12px; color: #111827; }
table { width: 100%; border-collapse: collapse; margin-top: 4px; }
th { background: #f9fafb; padding: 5px 8px; text-align: left; font-size: 10px; text-transform: uppercase; color: #6b7280; font-weight: 600; }
td { padding: 5px 8px; border-bottom: 1px solid #f3f4f6; font-size: 11px; }
.status { display: inline-block; padding: 2px 7px; border-radius: 9px; font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; }
.s-green { background: #dcfce7; color: #166534; }
.s-yellow { background: #fef9c3; color: #854d0e; }
.s-red { background: #fee2e2; color: #991b1b; }
.s-blue { background: #fde4df; color: #1d4ed8; }
.highlight { background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 6px; padding: 12px; margin-top: 12px; }
.warn-box { background: #fef2f2; border: 1px solid #fca5a5; border-radius: 6px; padding: 10px 12px; margin: 12px 0; font-size: 11px; }
.sign-row { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 20px; }
.sign-box { border: 1px solid #d1d5db; border-radius: 4px; height: 56px; margin-top: 6px; }
.sign-label { font-size: 10px; color: #6b7280; margin-top: 4px; }
.footer { margin-top: 24px; padding-top: 10px; border-top: 1px solid #e5e7eb; font-size: 9px; color: #9ca3af; text-align: center; line-height: 1.5; }
`;

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const fmt = (n: number) => `$${Number(n || 0).toFixed(2)}`;

// Resolve decrypted client PII via the service-role decrypt seam. The plaintext
// clients.ndis_number / aged_care_number columns are nulled at rest post-cutover
// (docs/PII_CUTOVER_RUNBOOK.md), so official documents must decrypt on render.
async function clientPii(
  db: any,
  clientId: string | null | undefined,
): Promise<{ ndis_number: string | null; aged_care_number: string | null }> {
  if (!clientId) return { ndis_number: null, aged_care_number: null };
  const { data } = await db.rpc("svc_client_pii", { _client_id: clientId });
  const row = Array.isArray(data) ? data[0] : data;
  return { ndis_number: row?.ndis_number ?? null, aged_care_number: row?.aged_care_number ?? null };
}

function wrap(title: string, brand: DocBrand, body: string): string {
  const tenantName = brand.name;
  const now = new Date().toLocaleDateString("en-AU", { day: "2-digit", month: "long", year: "numeric" });
  return `<!DOCTYPE html>
<html lang="en-AU">
<head><meta charset="utf-8"><title>${esc(title)}</title>
<style>${PRINT_CSS}</style>
</head>
<body>
<div class="header">
  <div>${brandHeaderHtml(brand)}<div class="doc-type">${esc(title)}</div></div>
  <div style="text-align:right"><div class="badge">PROTECTORCARE</div><div style="font-size:10px;color:#6b7280;margin-top:6px">Printed: ${esc(now)}</div></div>
</div>
${body}
<div class="footer">
  Generated by ${esc(tenantName)} via ProtectorCare on ${esc(now)}.<br>
  This document is confidential. Unauthorised disclosure or copying is prohibited.
</div>
</body></html>`;
}

// Tier 1 auditor prints are exports, and auditor exports are watermarked (Access & roles: "Read-only
// everything, exports watermarked"). A banner at the top and bottom plus a repeated diagonal mark
// carry the auditor, the audited organisation, the server time and the audit-log reference.
function auditorWatermark(html: string, lines: string[], tag: string): string {
  const banner = `<div style="border:2px solid #991b1b;color:#991b1b;padding:6px 10px;margin:0 0 12px;font-size:10px;line-height:1.5">${lines.map(esc).join("<br>")}</div>`;
  const mark = `<div aria-hidden="true" style="position:fixed;inset:0;pointer-events:none;display:flex;align-items:center;justify-content:center;z-index:9999"><div style="transform:rotate(-30deg);font-size:28px;font-weight:700;color:rgba(153,27,27,0.12);text-align:center;white-space:pre-line">${esc(tag)}</div></div>`;
  return html.replace("<body>", `<body>\n${mark}\n${banner}`).replace("</body>", `${banner}\n</body>`);
}

// ─── Builders ────────────────────────────────────────────────────────

async function invoiceHtml(db: any, id: string, tenantId: string, brand: DocBrand, userClient: any) {
  const { data: inv, error } = await db.from("invoices")
    .select("*, partners(name, email, phone, city, state)")
    .eq("id", id).eq("tenant_id", tenantId).single();
  if (error || !inv) throw new Error("Invoice not found or access denied");
  // Q58: a pay run's wage, PAYG and super bills carry its totals: only the organisation's owner and managers (and
  // platform admins) print them. Asked as the caller, so it is their own roles in their active organisation.
  if (["payroll", "payroll_tax", "payroll_super"].includes(inv.source_type ?? "")) {
    const { data: mayRead } = await userClient.rpc("can_read_payroll_totals");
    if (mayRead !== true) throw new Error("Invoice not found or access denied");
  }

  const { data: items } = await db.from("invoice_line_items").select("*").eq("invoice_id", id);
  const stCss = inv.status === "paid" ? "s-green" : inv.status === "overdue" ? "s-red" : inv.status === "sent" ? "s-blue" : "s-yellow";

  const lineRows = (items || []).map((it: any) =>
    `<tr><td>${esc(it.description ?? "—")}</td><td style="text-align:right">${esc(it.quantity ?? 1)}</td><td style="text-align:right">${fmt(it.unit_price)}</td><td style="text-align:right;font-weight:700">${fmt(it.subtotal)}</td></tr>`
  ).join("") || `<tr><td colspan="4" style="color:#9ca3af;text-align:center">No line items recorded</td></tr>`;

  const partnerBlock = [inv.partners?.email, inv.partners?.phone, [inv.partners?.city, inv.partners?.state].filter(Boolean).join(", ")]
    .filter(Boolean).map(esc).join("<br>");

  const body = `
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Invoice Details</div>
    <div class="field"><div class="field-label">Invoice Number</div><div class="field-value">${esc(inv.invoice_number ?? "—")}</div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status ${stCss}">${esc(inv.status)}</span></div></div>
    <div class="field"><div class="field-label">Issue Date</div><div class="field-value">${esc(inv.issued_date ?? "—")}</div></div>
    <div class="field"><div class="field-label">Due Date</div><div class="field-value">${esc(inv.due_date ?? "—")}</div></div>
    <div class="field"><div class="field-label">Funding Source</div><div class="field-value">${esc(String(inv.funding_source ?? "—").toUpperCase())}</div></div>
  </div>
  <div>
    <div class="section-title">Bill To</div>
    <div class="field-value" style="font-size:13px">${esc(inv.partners?.name ?? "—")}</div>
    <div style="color:#6b7280;margin-top:4px;line-height:1.8;font-size:11px">${partnerBlock}</div>
  </div>
</div></div>
<div class="section">
  <div class="section-title">Line Items</div>
  <table><thead><tr><th>Description</th><th style="text-align:right">Qty</th><th style="text-align:right">Unit Price</th><th style="text-align:right">Amount</th></tr></thead>
  <tbody>${lineRows}</tbody></table>
  <div class="highlight">
    <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span>Subtotal</span><span>${fmt(inv.subtotal)}</span></div>
    <div style="display:flex;justify-content:space-between;margin-bottom:6px"><span>GST (10%)</span><span>${fmt(inv.tax_amount)}</span></div>
    <div style="display:flex;justify-content:space-between;font-size:16px;font-weight:700"><span>TOTAL</span><span style="color:#ec3013">${fmt(inv.total)}</span></div>
  </div>
</div>
${inv.notes ? `<div class="section"><div class="section-title">Notes</div><p style="color:#4b5563;line-height:1.6">${esc(inv.notes)}</p></div>` : ""}
<div class="sign-row">
  <div><div class="sign-label">Authorised by</div><div class="sign-box"></div><div class="sign-label">Name &amp; Signature / Date</div></div>
  <div><div class="sign-label">Received by</div><div class="sign-box"></div><div class="sign-label">Name &amp; Signature / Date</div></div>
</div>`;
  return { html: wrap(`Invoice ${inv.invoice_number}`, brand, body), title: `Invoice ${inv.invoice_number}` };
}

// Q23: whether the caller may read a participant (clients_select's rule, public._can_read_client), asked with the
// caller's own token. A record of a participant they may not read prints without the participant: no name, no
// details, no numbers, no note; the participant's own profile is not printed at all.
type MayReadClient = (clientId: string | null | undefined) => Promise<boolean>;
const NO_PII = { ndis_number: null, aged_care_number: null };

async function carePlanHtml(db: any, id: string, tenantId: string, brand: DocBrand, mayRead: MayReadClient) {
  const { data: plan, error } = await db.from("care_plans")
    .select("*, clients(name, date_of_birth, segment, address, city, state, phone, email), care_plan_goals(*), care_plan_supports(*)")
    .eq("id", id).eq("tenant_id", tenantId).single();
  if (error || !plan) throw new Error("Care plan not found or access denied");

  // Q72: a care plan is read only by whoever may read its participant (care_plans_select), so one the caller may not
  // read is refused like one that does not exist, not printed without the participant
  const shown = await mayRead(plan.client_id);
  if (!shown) throw new Error("Care plan not found or access denied");
  const c = shown ? (plan.clients || {}) : {};
  const pii = shown ? await clientPii(db, plan.client_id) : NO_PII; // ndis_number decrypted at render
  const goals = plan.care_plan_goals || [];
  const supports = plan.care_plan_supports || [];
  const totalBudget = supports.reduce((s: number, x: any) => s + Number(x.allocated_amount || 0), 0);

  const goalRows = goals.map((g: any) =>
    `<tr><td>${esc(g.goal_text ?? "—")}</td><td>${esc(g.category ?? "—")}</td><td><span class="status s-green">${esc(g.status)}</span></td><td>${esc(g.target_date ?? "—")}</td></tr>`
  ).join("") || `<tr><td colspan="4" style="color:#9ca3af;text-align:center">No goals recorded</td></tr>`;

  const suppRows = supports.map((s: any) =>
    `<tr><td>${esc(s.support_category ?? "—")}</td><td style="font-size:10px;color:#6b7280">${esc(s.item_code ?? "—")}</td><td>${esc(s.description ?? "—")}</td><td>${fmt(s.allocated_amount)}</td><td>${esc(s.allocated_hours ?? "—")}h</td></tr>`
  ).join("") || `<tr><td colspan="5" style="color:#9ca3af;text-align:center">No supports recorded</td></tr>`;

  const body = `
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Participant</div>
    <div class="field"><div class="field-label">Full Name</div><div class="field-value">${esc(c.name ?? "—")}</div></div>
    <div class="field"><div class="field-label">NDIS Number</div><div class="field-value">${esc(pii.ndis_number ?? "—")}</div></div>
    <div class="field"><div class="field-label">Date of Birth</div><div class="field-value">${esc(c.date_of_birth ?? "—")}</div></div>
    <div class="field"><div class="field-label">Phone</div><div class="field-value">${esc(c.phone ?? "—")}</div></div>
    <div class="field"><div class="field-label">Address</div><div class="field-value">${esc([c.address, c.city, c.state].filter(Boolean).join(", ") || "—")}</div></div>
  </div>
  <div>
    <div class="section-title">Plan Details</div>
    <div class="field"><div class="field-label">Plan Type</div><div class="field-value">${esc(String(plan.plan_type ?? "NDIS").toUpperCase())}</div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status s-green">${esc(plan.status)}</span></div></div>
    <div class="field"><div class="field-label">Plan Period</div><div class="field-value">${esc(plan.plan_start_date ?? "—")} to ${esc(plan.plan_end_date ?? "—")}</div></div>
    <div class="field"><div class="field-label">Total Budget</div><div class="field-value" style="color:#ec3013;font-size:14px">${fmt(plan.total_budget)}</div></div>
    <div class="field"><div class="field-label">Plan Manager</div><div class="field-value">${esc(plan.plan_manager ?? "—")}</div></div>
  </div>
</div></div>
<div class="section">
  <div class="section-title">Goals</div>
  <table><thead><tr><th>Goal</th><th>Category</th><th>Status</th><th>Target Date</th></tr></thead>
  <tbody>${goalRows}</tbody></table>
</div>
<div class="section">
  <div class="section-title">Funded Supports — Total Budget: ${fmt(totalBudget)}</div>
  <table><thead><tr><th>Category</th><th>Item Code</th><th>Description</th><th>Budget</th><th>Hours</th></tr></thead>
  <tbody>${suppRows}</tbody></table>
</div>
<div class="grid-2" style="margin-top:20px">
  <div><div class="sign-label">Participant / Guardian Signature</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
  <div><div class="sign-label">Provider Representative</div><div class="sign-box"></div><div class="sign-label">Name, Role &amp; Date</div></div>
</div>`;
  return { html: wrap(`NDIS Care Plan — ${c.name ?? ""}`, brand, body), title: `Care Plan — ${c.name ?? ""}` };
}

async function incidentHtml(db: any, id: string, tenantId: string, brand: DocBrand, mayRead: MayReadClient) {
  const { data: inc, error } = await db.from("incidents")
    .select("*, clients(name, date_of_birth)")
    .eq("id", id).eq("tenant_id", tenantId).single();
  if (error || !inc) throw new Error("Incident not found or access denied");

  const shown = await mayRead(inc.client_id);
  const c = shown ? (inc.clients || {}) : {};
  const pii = shown ? await clientPii(db, inc.client_id) : NO_PII; // ndis_number decrypted at render
  const sevCss = (inc.severity === "high" || inc.severity === "critical") ? "s-red" : inc.severity === "medium" ? "s-yellow" : "s-green";
  const stCss = inc.status === "resolved" ? "s-green" : "s-yellow";
  const isCritical = inc.severity === "high" || inc.severity === "critical";

  const body = `
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Incident Details</div>
    <div class="field"><div class="field-label">Type</div><div class="field-value">${esc(String(inc.incident_type ?? "—").replace(/_/g," ").toUpperCase())}</div></div>
    <div class="field"><div class="field-label">Severity</div><div class="field-value"><span class="status ${sevCss}">${esc(inc.severity ?? "—")}</span></div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status ${stCss}">${esc(inc.status ?? "—")}</span></div></div>
    <div class="field"><div class="field-label">Date Reported</div><div class="field-value">${esc(inc.reported_at ? new Date(inc.reported_at).toLocaleString("en-AU") : "—")}</div></div>
  </div>
  <div>
    <div class="section-title">Participant</div>
    <div class="field"><div class="field-label">Name</div><div class="field-value">${esc(c.name ?? "—")}</div></div>
    <div class="field"><div class="field-label">NDIS Number</div><div class="field-value">${esc(pii.ndis_number ?? "—")}</div></div>
    <div class="field"><div class="field-label">Date of Birth</div><div class="field-value">${esc(c.date_of_birth ?? "—")}</div></div>
  </div>
</div></div>
${isCritical ? `<div class="warn-box"><strong>&#9888; Reportable Incident</strong> &mdash; This severity level may require notification to the NDIS Quality and Safeguards Commission within 24 hours of the event. Verify with your Compliance Officer before filing.</div>` : ""}
<div class="section"><div class="section-title">Description of Incident</div><p style="color:#374151;line-height:1.7">${esc(inc.description ?? "—")}</p></div>
<div class="section"><div class="section-title">Immediate Actions Taken</div><p style="color:#374151;line-height:1.7">${esc(inc.immediate_action_taken ?? "—")}</p></div>
${inc.resolution_notes ? `<div class="section"><div class="section-title">Resolution Notes</div><p style="color:#374151;line-height:1.7">${esc(inc.resolution_notes)}</p></div>` : ""}
<div class="grid-3" style="margin-top:20px">
  <div><div class="sign-label">Reported By</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
  <div><div class="sign-label">Manager Review</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
  <div><div class="sign-label">NDIS Commission Notified</div><div class="sign-box"></div><div class="sign-label">Reference &amp; Date</div></div>
</div>`;
  return { html: wrap(`Incident Report — ${c.name ?? "Unknown"}`, brand, body), title: `Incident Report` };
}

async function shiftReportHtml(db: any, id: string, tenantId: string, brand: DocBrand, mayRead: MayReadClient) {
  const { data: shift, error } = await db.from("client_shifts")
    .select("*, clients(name), employees(full_name, position, schads_level)")
    .eq("id", id).eq("tenant_id", tenantId).single();
  if (error || !shift) throw new Error("Shift not found or access denied");
  const shown = await mayRead(shift.client_id);
  const pii = shown ? await clientPii(db, shift.client_id) : NO_PII; // ndis_number decrypted at render

  const [{ data: steps }, { data: att }, { data: note }] = await Promise.all([
    db.from("shift_completion_steps").select("*").eq("shift_id", id).order("step_number"),
    db.from("client_attendance").select("*").eq("shift_id", id).maybeSingle(),
    shown
      ? db.from("client_notes").select("content").eq("tenant_id", tenantId).eq("client_id", shift.client_id).order("created_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const c = shown ? (shift.clients || {}) : {};
  const emp = shift.employees || {};
  const stCss = shift.status === "completed" ? "s-green" : shift.status === "in_progress" ? "s-blue" : "s-yellow";

  const stepRows = (steps || []).map((s: any) =>
    `<tr><td>${esc(s.step_number)}. ${esc(s.step_name)}</td><td><span class="status ${s.completed ? "s-green" : "s-yellow"}">${s.completed ? "&#10003; Complete" : "Pending"}</span></td><td style="font-size:10px;color:#6b7280">${esc(s.completed_at ? new Date(s.completed_at).toLocaleString("en-AU") : "—")}</td></tr>`
  ).join("") || `<tr><td colspan="3" style="color:#9ca3af;text-align:center">No steps recorded</td></tr>`;

  const body = `
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Shift Details</div>
    <div class="field"><div class="field-label">Title</div><div class="field-value">${esc(shift.title ?? "—")}</div></div>
    <div class="field"><div class="field-label">Date</div><div class="field-value">${esc(shift.shift_date ?? "—")}</div></div>
    <div class="field"><div class="field-label">Time</div><div class="field-value">${esc(shift.start_time ?? "—")} – ${esc(shift.end_time ?? "—")}</div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status ${stCss}">${esc(shift.status)}</span></div></div>
    <div class="field"><div class="field-label">Funding</div><div class="field-value">${esc(String(shift.segment ?? "NDIS").toUpperCase())}</div></div>
    ${shift.unit_price ? `<div class="field"><div class="field-label">Rate</div><div class="field-value">$${Number(shift.unit_price).toFixed(2)}/hr</div></div>` : ""}
  </div>
  <div>
    <div class="section-title">People</div>
    <div class="field"><div class="field-label">Participant</div><div class="field-value">${esc(c.name ?? "—")}</div></div>
    <div class="field"><div class="field-label">NDIS Number</div><div class="field-value">${esc(pii.ndis_number ?? "—")}</div></div>
    <div class="field"><div class="field-label">Support Worker</div><div class="field-value">${esc(emp.full_name ?? "Unassigned")}</div></div>
    <div class="field"><div class="field-label">Position</div><div class="field-value">${esc(emp.position ?? "—")}</div></div>
    <div class="field"><div class="field-label">SCHADS Level</div><div class="field-value">Level ${esc(emp.schads_level ?? "—")}</div></div>
  </div>
</div></div>
${att ? `<div class="section"><div class="section-title">Attendance Record</div><div class="grid-2">
  <div class="field"><div class="field-label">Check-in</div><div class="field-value">${esc(att.check_in ? new Date(att.check_in).toLocaleString("en-AU") : "—")}</div></div>
  <div class="field"><div class="field-label">Check-out</div><div class="field-value">${esc(att.check_out ? new Date(att.check_out).toLocaleString("en-AU") : "—")}</div></div>
  <div class="field"><div class="field-label">Hours Worked</div><div class="field-value">${esc(att.worked_hours ?? "—")}h</div></div>
  <div class="field"><div class="field-label">Geofence Compliance</div><div class="field-value">${att.is_within_geofence ? "&#10003; Within radius" : "&#9888; Outside radius"}</div></div>
</div></div>` : ""}
<div class="section"><div class="section-title">7-Step Completion Checklist</div>
  <table><thead><tr><th>Step</th><th>Status</th><th>Completed At</th></tr></thead>
  <tbody>${stepRows}</tbody></table>
</div>
${note ? `<div class="section"><div class="section-title">Progress Note</div><p style="color:#374151;line-height:1.7">${esc(note.content ?? "—")}</p></div>` : ""}
<div class="grid-2" style="margin-top:20px">
  <div><div class="sign-label">Support Worker Signature</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
  <div><div class="sign-label">Participant / Guardian Signature</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
</div>`;
  return { html: wrap(`Shift Report — ${c.name ?? "Unknown"}`, brand, body), title: `Shift Report` };
}

// ── Stored-PDF flow ───────────────────────────────────────────────
// For documents already in storage (PDF uploads — client_documents,
// document_compliance), we don't re-render; we return a signed URL
// pointing at the stored file. Caller opens it in a new tab where
// the browser's native PDF viewer handles the actual print preview.
//
// Same tenant-guard + audit-row contract as the HTML builders. The
// signed URL has a short TTL so even a leaked log line goes stale.
// document_compliance rows say which bucket their file is in (file_bucket): staff uploads stay in
// compliance-docs, a worker's phone uploads are in worker-documents (20261002040300). A worker upload
// opens only for staff of the tenant or the worker it belongs to — the bucket's own storage rule — or,
// read-only, for a Tier 1 auditor with a live assignment on that tenant (owner decision on PR #44,
// 20261002040500): auditor_open_worker_document, called with the auditor's own JWT, checks the
// assignment the auditor portal uses and logs every open to audit_logs before anything is signed.
const STORED_TABLES: Record<string, { bucket: string; bucketCol?: string; tenantCol: string; pathCol: string; titleCol: string }> = {
  client_document:     { bucket: "files",            tenantCol: "tenant_id", pathCol: "file_path", titleCol: "file_name" },
  document_compliance: { bucket: "compliance-docs",  bucketCol: "file_bucket", tenantCol: "tenant_id", pathCol: "file_path", titleCol: "document_name" },
};

async function callerMayOpenWorkerUpload(
  db: any, userId: string, tenantId: string, rowEmployeeId: string | null, isLiveAuditor: boolean,
): Promise<boolean> {
  const { data: roles, error: rErr } = await db.from("user_roles").select("role").eq("user_id", userId)
    .in("role", ["manager", "company_admin", "platform_admin"]);
  if (rErr) throw new Error("role_lookup_failed");
  const { data: emps, error: eErr } = await db.from("employees").select("id").eq("user_id", userId).eq("tenant_id", tenantId);
  if (eErr) throw new Error("employee_lookup_failed");
  return canOpenWorkerUpload({
    isStaff: (roles ?? []).length > 0,
    isLiveAuditor,
    callerEmployeeIds: (emps ?? []).map((e: { id: string }) => e.id),
    rowEmployeeId,
  });
}

/** Tier 1 auditor opening a document_compliance file: the database checks the live assignment
 *  (tenant, module) with the auditor's own JWT and logs the open. Any refusal is a plain "denied". */
async function auditorMayOpenDocument(userClient: any, id: string, tenantId: string): Promise<boolean> {
  const { data, error } = await userClient.rpc("auditor_open_worker_document", { _document_id: id });
  if (error || !data) return false;
  return (data as { tenant_id?: string }).tenant_id === tenantId;
}

async function storedDocumentUrl(
  db: any,
  table: string,
  id: string,
  tenantId: string,
  userId: string,
  auditor: { isAuditor: boolean; userClient: any },
): Promise<{ url: string; title: string }> {
  const spec = STORED_TABLES[table];
  if (!spec) throw new Error("unsupported_stored_table");

  const extra = spec.bucketCol ? `, ${spec.bucketCol}, employee_id` : "";
  const { data: row, error } = await db
    .from(table)
    .select(`id, ${spec.tenantCol}, ${spec.pathCol}, ${spec.titleCol}${extra}`)
    .eq("id", id)
    .eq(spec.tenantCol, tenantId)
    .maybeSingle();
  if (error || !row) throw new Error("document_not_found_or_denied");

  const rec = row as unknown as Record<string, string | null>;
  const bucket = spec.bucketCol ? documentComplianceBucket(rec[spec.bucketCol]) : spec.bucket;
  if (!bucket) throw new Error("document_not_found_or_denied");
  // A Tier 1 auditor opens worker documents only through their live assignment, and every open is
  // logged (read-only: nothing here writes the document).
  let isLiveAuditor = false;
  if (auditor.isAuditor && table === "document_compliance") {
    isLiveAuditor = await auditorMayOpenDocument(auditor.userClient, id, tenantId);
    if (!isLiveAuditor) throw new Error("document_not_found_or_denied");
  }
  if (bucket === WORKER_DOCUMENT_BUCKET
      && !(await callerMayOpenWorkerUpload(db, userId, tenantId, rec.employee_id ?? null, isLiveAuditor))) {
    throw new Error("document_not_found_or_denied");
  }

  const path = rec[spec.pathCol];
  if (!path) throw new Error("document_has_no_file");

  // Defense in depth: confirm the storage path is in the tenant's own namespace of its bucket (task #12 round 4: a
  // client document in {tenant}/..., client-docs/{tenant}/... or compliance/{tenant}/...; a document_compliance file
  // under {tenant}/...). The old test also accepted the tenant id as ANY later folder, so a path like
  // {other tenant}/{tenant}/x.pdf in the other tenant's namespace passed.
  if (!storedDocumentPathOk(table, path, tenantId)) {
    throw new Error("path_not_in_tenant");
  }

  const { data: signed, error: signErr } = await db.storage
    .from(bucket)
    .createSignedUrl(path, 600); // 10 min
  if (signErr || !signed?.signedUrl) throw new Error("could_not_sign_url");

  return {
    url: signed.signedUrl,
    title: rec[spec.titleCol] || "Document",
  };
}

async function clientProfileHtml(db: any, id: string, tenantId: string, brand: DocBrand) {
  const { data: client, error } = await db.from("clients")
    .select("*, client_contacts(*), care_plans(id, plan_type, status, plan_start_date, plan_end_date, total_budget)")
    .eq("id", id).eq("tenant_id", tenantId).single();
  if (error || !client) throw new Error("Client not found or access denied");

  const pii = await clientPii(db, id); // ndis_number / aged_care_number decrypted at render
  const contacts = client.client_contacts || [];
  const plans = client.care_plans || [];
  const stCss = client.status === "active" ? "s-green" : client.status === "pending" ? "s-yellow" : "s-red";

  const ctRows = contacts.map((cc: any) =>
    `<tr><td>${esc(cc.name ?? "—")}</td><td>${esc(cc.relationship ?? "—")}</td><td>${esc(cc.phone ?? "—")}</td><td>${esc(cc.email ?? "—")}</td><td style="text-align:center">${cc.is_emergency ? "&#10003;" : ""}</td></tr>`
  ).join("") || `<tr><td colspan="5" style="color:#9ca3af;text-align:center">No contacts recorded</td></tr>`;

  const planRows = plans.map((p: any) =>
    `<tr><td>${esc(String(p.plan_type ?? "—").toUpperCase())}</td><td><span class="status s-green">${esc(p.status)}</span></td><td>${esc(p.plan_start_date ?? "—")}</td><td>${esc(p.plan_end_date ?? "—")}</td><td style="font-weight:700">${fmt(p.total_budget)}</td></tr>`
  ).join("") || `<tr><td colspan="5" style="color:#9ca3af;text-align:center">No care plans on file</td></tr>`;

  const body = `
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Personal Details</div>
    <div class="field"><div class="field-label">Full Name</div><div class="field-value" style="font-size:14px">${esc(client.name ?? "—")}</div></div>
    <div class="field"><div class="field-label">Date of Birth</div><div class="field-value">${esc(client.date_of_birth ?? "—")}</div></div>
    <div class="field"><div class="field-label">NDIS Number</div><div class="field-value">${esc(pii.ndis_number ?? "—")}</div></div>
    <div class="field"><div class="field-label">Aged Care Number</div><div class="field-value">${esc(pii.aged_care_number ?? "—")}</div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status ${stCss}">${esc(client.status)}</span></div></div>
    <div class="field"><div class="field-label">Segment</div><div class="field-value">${esc(String(client.segment ?? "—").toUpperCase())}</div></div>
  </div>
  <div>
    <div class="section-title">Contact &amp; Location</div>
    <div class="field"><div class="field-label">Email</div><div class="field-value">${esc(client.email ?? "—")}</div></div>
    <div class="field"><div class="field-label">Phone</div><div class="field-value">${esc(client.phone ?? "—")}</div></div>
    <div class="field"><div class="field-label">Address</div><div class="field-value">${esc([client.address, client.city, client.state, client.zip_code].filter(Boolean).join(", ") || "—")}</div></div>
    <div class="field"><div class="field-label">Primary Disability</div><div class="field-value">${esc(client.primary_disability ?? "—")}</div></div>
    <div class="field"><div class="field-label">Support Level</div><div class="field-value">${esc(String(client.support_level ?? "—").toUpperCase())}</div></div>
  </div>
</div></div>
<div class="section"><div class="section-title">Emergency Contacts</div>
  <table><thead><tr><th>Name</th><th>Relationship</th><th>Phone</th><th>Email</th><th>Emergency</th></tr></thead>
  <tbody>${ctRows}</tbody></table>
</div>
<div class="section"><div class="section-title">Care Plans</div>
  <table><thead><tr><th>Type</th><th>Status</th><th>Start</th><th>End</th><th>Budget</th></tr></thead>
  <tbody>${planRows}</tbody></table>
</div>`;
  return { html: wrap(`Client Profile — ${client.name}`, brand, body), title: `Client Profile — ${client.name}` };
}

// ─── Handler ─────────────────────────────────────────────────────────

serveWithSentry("print-document", async (req: Request) => {
  const requestId = getOrCreateRequestId(req);
  const log = logger({ fn: "print-document", requestId });

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json(401, { error: "unauthorized" });

    const anon = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );
    const { data: { user }, error: userErr } = await anon.auth.getUser();
    if (userErr || !user) return json(401, { error: "unauthorized" });

    const db = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    let body: { type?: string; id?: string };
    try { body = await req.json(); } catch { return json(400, { error: "invalid_json" }); }
    const { type, id } = body;
    if (!type || !id || typeof type !== "string" || typeof id !== "string") {
      return json(400, { error: "type and id are required" });
    }

    const { data: profile } = await db.from("profiles").select("tenant_id").eq("id", user.id).maybeSingle();
    if (!profile?.tenant_id) return json(403, { error: "no_tenant" });

    const { data: tenant } = await db.from("tenants").select("name").eq("id", profile.tenant_id).maybeSingle();
    const tenantName = tenant?.name || "ProtectorCare";
    // White-label (G14): the organisation's logo goes on the document once it is verified. Read with the
    // caller's own token so the server resolves their organisation. If it can't be read the document
    // still prints under the organisation's name (never another organisation's logo) and it is logged.
    const { data: branding, error: brandErr } = await anon.rpc("get_document_branding", {});
    if (brandErr) log.warn("branding unavailable — printing name only", { msg: brandErr.message });
    const brand = docBrand(tenantName, brandErr ? null : branding);

    // Stored-PDF flow returns a signed URL; HTML flows return rendered html.
    // The hook on the client side branches on which key is present.
    let result:
      | { html: string; title: string }
      | { url: string; title: string };

    // Q23: asked as the caller; an error withholds the participant rather than showing them
    const mayReadClient: MayReadClient = async (clientId) => {
      if (!clientId) return false;
      const { data: may, error: mayErr } = await anon.rpc("_can_read_client", { _client_id: clientId });
      if (mayErr) log.warn("_can_read_client failed: participant withheld", { msg: mayErr.message });
      return !mayErr && may === true;
    };

    switch (type) {
      case "invoice":         result = await invoiceHtml(db, id, profile.tenant_id, brand, anon); break;
      case "care_plan":       result = await carePlanHtml(db, id, profile.tenant_id, brand, mayReadClient); break;
      case "incident_report": result = await incidentHtml(db, id, profile.tenant_id, brand, mayReadClient); break;
      case "shift_report":    result = await shiftReportHtml(db, id, profile.tenant_id, brand, mayReadClient); break;
      case "client_profile":
        if (!(await mayReadClient(id))) {
          return json(404, { error: "not_found", detail: "That record could not be found, or you do not have access to it." });
        }
        result = await clientProfileHtml(db, id, profile.tenant_id, brand);
        break;
      case "client_document":
      case "document_compliance":
        result = await storedDocumentUrl(db, type, id, profile.tenant_id, user.id,
          { isAuditor: await callerIsAuditor(db, user.id), userClient: anon });
        break;
      default:
        return json(400, { error: `unknown document type: ${type}` });
    }

    // Tier 1 auditor: the print is an export — log it first (no log, no export) and watermark it.
    if (await callerIsAuditor(db, user.id)) {
      const exportRef = crypto.randomUUID();
      const exportedAt = new Date().toISOString();
      const { data: who } = await db.from("profiles").select("full_name").eq("id", user.id).maybeSingle();
      const name = (who?.full_name as string | undefined)?.trim() || (user.email ?? "").split("@")[0] || "Auditor";
      const { error: logErr } = await db.from("audit_logs").insert({
        tenant_id: profile.tenant_id,
        user_id: user.id,
        action: "auditor_export",
        entity_type: "auditor_export",
        entity_id: exportRef,
        new_data: { kind: `print_${type}`, document_id: id, watermarked: "html" in result },
      });
      if (logErr) return json(500, { error: "export_not_recorded" });
      if ("html" in result) {
        const lines = [
          "CONFIDENTIAL — TIER 1 AUDITOR EXPORT (READ-ONLY)",
          `Exported by: ${name}${user.email ? ` <${user.email}>` : ""}`,
          `Organisation audited: ${tenantName}`,
          `Exported at: ${exportedAt}`,
          `Export reference: ${exportRef} (recorded in the audit log)`,
        ];
        result = { ...result, html: auditorWatermark(result.html, lines, `${name}\n${tenantName}\n${exportedAt}`) };
      }
    }

    // Best-effort audit — record EVERY print regardless of branch.
    try {
      await db.from("print_jobs").insert({
        tenant_id: profile.tenant_id,
        user_id: user.id,
        document_type: type,
        document_id: id,
        document_title: result.title,
        status: "sent",
      });
    } catch (auditErr) {
      log.warn("print_jobs insert failed", { msg: auditErr instanceof Error ? auditErr.message : String(auditErr) });
    }

    return json(200, result);
  } catch (err: unknown) {
    log.error("fatal", { msg: err instanceof Error ? err.message : String(err) });
    return json(500, { error: "internal_error" });
  }
});
