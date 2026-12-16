//! The printed documents of `print-document`: an invoice, a care plan, an incident report, a shift report and a
//! client profile, as A4 HTML.
//!
//! Ported from `supabase/functions/print-document/index.ts` (the builders) and `branding.ts` (the organisation's
//! name and logo), line for line: the same HTML for the same rows, pinned by golden files the TypeScript builders
//! produced (`tests/fixtures/print_document_golden.json`, made by running them unchanged with
//! `tests/fixtures/print_document/generate.mjs`). Values are written as JavaScript wrote them (`String(v)`,
//! `toFixed`, `toUpperCase`, `x ?? fallback`, `x || fallback`), and every value from the database is escaped.
//!
//! Each builder takes the record as the JSON the function's own query gives (`functions/print_document.rs`): the
//! fields the edge function read, the related rows under the names PostgREST embedded them under, and each moment
//! already written in the organisation's time zone (`*_local`, made by the database in the format
//! `toLocaleString("en-AU")` gives). The participant's NDIS and aged-care numbers come separately ([`Numbers`]),
//! decrypted or masked according to who is asking.

use crate::payslip::{escape_html, js_text, js_to_number, to_fixed, truthy};
use serde_json::Value;

const PRINT_CSS: &str = r#"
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
"#;

/// The kinds of record printed as HTML.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Invoice,
    CarePlan,
    Incident,
    Shift,
    ClientProfile,
}

impl Kind {
    pub(crate) fn from_type(t: &str) -> Option<Self> {
        Some(match t {
            "invoice" => Self::Invoice,
            "care_plan" => Self::CarePlan,
            "incident_report" => Self::Incident,
            "shift_report" => Self::Shift,
            "client_profile" => Self::ClientProfile,
            _ => return None,
        })
    }
}

/// Who the document is from: the organisation's name and, once it is verified, its logo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Brand {
    pub name: String,
    pub logo_url: Option<String>,
}

/// What surrounds every document: who it is from and the day it is printed (the organisation's own date, written
/// as `toLocaleDateString("en-AU", { day: "2-digit", month: "long", year: "numeric" })` writes it).
pub(crate) struct Page<'a> {
    pub brand: &'a Brand,
    pub printed: &'a str,
}

/// A participant's numbers as they are to be printed: decrypted for staff who may see them, otherwise masked as
/// the rest of the app shows them; `None` prints as a dash.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Numbers {
    pub ndis: Option<String>,
    pub aged_care: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Printed {
    pub html: String,
    pub title: String,
}

// ---- JavaScript's way with values -----------------------------------------------------------------------------

/// What JavaScript's `\s` and `trim()` take as white space.
pub(crate) fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// The value, unless it is missing or null (`v ?? ...`).
fn present(v: Option<&Value>) -> Option<&Value> {
    v.filter(|v| !v.is_null())
}

/// `esc(v)`: `String(v ?? "")`, escaped.
fn esc(v: Option<&Value>) -> String {
    present(v).map(|v| escape_html(&js_text(v))).unwrap_or_default()
}

/// `esc(v ?? fallback)`.
fn esc_or(v: Option<&Value>, fallback: &str) -> String {
    escape_html(&present(v).map(js_text).unwrap_or_else(|| fallback.to_string()))
}

/// `String(v ?? fallback).toUpperCase()`.
fn upper_or(v: Option<&Value>, fallback: &str) -> String {
    present(v)
        .map(js_text)
        .unwrap_or_else(|| fallback.to_string())
        .to_uppercase()
}

/// The edge function's `fmt`: `$${Number(n || 0).toFixed(2)}`.
fn money(v: Option<&Value>) -> String {
    let n = if truthy(v) {
        js_to_number(v).unwrap_or(f64::NAN)
    } else {
        0.0
    };
    format!("${}", to_fixed(n, 2))
}

/// `fmt` of a number the builder worked out (`NaN || 0` is 0).
fn money_of(n: f64) -> String {
    let n = if n == 0.0 || n.is_nan() { 0.0 } else { n };
    format!("${}", to_fixed(n, 2))
}

/// A value put into a template literal: `${v}` (so null is "null").
fn interpolated(v: Option<&Value>) -> String {
    v.map(js_text).unwrap_or_else(|| "undefined".into())
}

/// `v ?? fallback` put into a template literal.
fn interpolated_or(v: Option<&Value>, fallback: &str) -> String {
    present(v).map(js_text).unwrap_or_else(|| fallback.to_string())
}

/// `[a, b, ...].filter(Boolean).join(sep)`.
fn joined(values: &[Option<&Value>], sep: &str) -> String {
    values
        .iter()
        .filter(|v| truthy(**v))
        .map(|v| js_text(v.unwrap()))
        .collect::<Vec<_>>()
        .join(sep)
}

/// `(rows || [])`.
fn rows(v: Option<&Value>) -> &[Value] {
    v.and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[])
}

/// `(x || {})`: a related row, or nothing (whose every field is missing).
fn related(v: Option<&Value>) -> &Value {
    const NOTHING: &Value = &Value::Null;
    v.filter(|v| truthy(Some(v))).unwrap_or(NOTHING)
}

fn is(v: Option<&Value>, text: &str) -> bool {
    v.and_then(Value::as_str) == Some(text)
}

/// A moment the query already wrote in the organisation's time zone, or a dash.
fn local(v: Option<&Value>) -> String {
    match present(v) {
        Some(v) if truthy(Some(v)) => escape_html(&js_text(v)),
        _ => "—".into(),
    }
}

/// `rows.map(row).join("") || empty`.
fn table_rows(rows: &[Value], row: impl Fn(&Value) -> String, empty: &str) -> String {
    let out: String = rows.iter().map(row).collect();
    if out.is_empty() { empty.to_string() } else { out }
}

// ---- the page ---------------------------------------------------------------------------------------------------

/// `docBrand`: the logo is printed only when `get_document_branding` offers it (`show_logo`, true once the
/// organisation is verified) and it is a plain `https` address.
pub(crate) fn doc_brand(tenant_name: &str, branding: Option<&Value>) -> Brand {
    let b = branding.filter(|b| b.is_object());
    let url = b
        .and_then(|b| b.get("logo_url"))
        .and_then(Value::as_str)
        .map(|u| u.trim_matches(js_space))
        .unwrap_or("");
    let show = b.and_then(|b| b.get("show_logo")) == Some(&Value::Bool(true))
        && url.strip_prefix("https://").is_some_and(|rest| {
            !rest.is_empty() && !rest.chars().any(|c| js_space(c) || matches!(c, '"' | '\'' | '<' | '>'))
        });
    Brand {
        name: tenant_name.to_string(),
        logo_url: show.then(|| url.to_string()),
    }
}

fn brand_header_html(brand: &Brand) -> String {
    let logo = brand
        .logo_url
        .as_ref()
        .map(|url| {
            format!(
                r#"<img class="brand-logo" src="{}" alt="{} logo" style="max-height:44px;max-width:160px;object-fit:contain;display:block;margin-bottom:6px">"#,
                escape_html(url),
                escape_html(&brand.name)
            )
        })
        .unwrap_or_default();
    format!(r#"{logo}<div class="company">{}</div>"#, escape_html(&brand.name))
}

fn wrap(title: &str, page: &Page, body: &str) -> String {
    let title = escape_html(title);
    let now = escape_html(page.printed);
    format!(
        r#"<!DOCTYPE html>
<html lang="en-AU">
<head><meta charset="utf-8"><title>{title}</title>
<style>{PRINT_CSS}</style>
</head>
<body>
<div class="header">
  <div>{header}<div class="doc-type">{title}</div></div>
  <div style="text-align:right"><div class="badge">PROTECTORCARE</div><div style="font-size:10px;color:#6b7280;margin-top:6px">Printed: {now}</div></div>
</div>
{body}
<div class="footer">
  Generated by {tenant} via ProtectorCare on {now}.<br>
  This document is confidential. Unauthorised disclosure or copying is prohibited.
</div>
</body></html>"#,
        header = brand_header_html(page.brand),
        tenant = escape_html(&page.brand.name),
    )
}

/// A Tier 1 auditor's print is an export, and auditor exports are watermarked: a banner at the top and bottom and a
/// repeated diagonal mark carry the auditor, the audited organisation, the time and the audit-log reference.
pub(crate) fn auditor_watermark(html: &str, lines: &[String], tag: &str) -> String {
    let banner = format!(
        r#"<div style="border:2px solid #991b1b;color:#991b1b;padding:6px 10px;margin:0 0 12px;font-size:10px;line-height:1.5">{}</div>"#,
        lines.iter().map(|l| escape_html(l)).collect::<Vec<_>>().join("<br>")
    );
    let mark = format!(
        r#"<div aria-hidden="true" style="position:fixed;inset:0;pointer-events:none;display:flex;align-items:center;justify-content:center;z-index:9999"><div style="transform:rotate(-30deg);font-size:28px;font-weight:700;color:rgba(153,27,27,0.12);text-align:center;white-space:pre-line">{}</div></div>"#,
        escape_html(tag)
    );
    html.replacen("<body>", &format!("<body>\n{mark}\n{banner}"), 1)
        .replacen("</body>", &format!("{banner}\n</body>"), 1)
}

/// The document for a record of this kind.
pub(crate) fn render(kind: Kind, doc: &Value, numbers: &Numbers, page: &Page) -> Printed {
    match kind {
        Kind::Invoice => invoice(doc, page),
        Kind::CarePlan => care_plan(doc, numbers, page),
        Kind::Incident => incident(doc, numbers, page),
        Kind::Shift => shift_report(doc, numbers, page),
        Kind::ClientProfile => client_profile(doc, numbers, page),
    }
}

fn number_or_dash(n: &Option<String>) -> String {
    escape_html(n.as_deref().unwrap_or("—"))
}

// ---- the builders -----------------------------------------------------------------------------------------------

fn invoice(inv: &Value, page: &Page) -> Printed {
    let f = |k: &str| inv.get(k);
    let status = f("status");
    let st_css = if is(status, "paid") {
        "s-green"
    } else if is(status, "overdue") {
        "s-red"
    } else if is(status, "sent") {
        "s-blue"
    } else {
        "s-yellow"
    };
    let line_rows = table_rows(
        rows(f("items")),
        |it| {
            format!(
                r#"<tr><td>{}</td><td style="text-align:right">{}</td><td style="text-align:right">{}</td><td style="text-align:right;font-weight:700">{}</td></tr>"#,
                esc_or(it.get("description"), "—"),
                escape_html(&present(it.get("quantity")).map(js_text).unwrap_or_else(|| "1".into())),
                money(it.get("unit_price")),
                money(it.get("subtotal")),
            )
        },
        r#"<tr><td colspan="4" style="color:#9ca3af;text-align:center">No line items recorded</td></tr>"#,
    );
    let partner = related(f("partners"));
    let p = |k: &str| partner.get(k);
    let city_state = joined(&[p("city"), p("state")], ", ");
    let partner_block = [
        p("email").filter(|v| truthy(Some(v))).map(js_text),
        p("phone").filter(|v| truthy(Some(v))).map(js_text),
        Some(city_state).filter(|s| !s.is_empty()),
    ]
    .into_iter()
    .flatten()
    .map(|s| escape_html(&s))
    .collect::<Vec<_>>()
    .join("<br>");
    let notes = if truthy(f("notes")) {
        format!(
            r#"<div class="section"><div class="section-title">Notes</div><p style="color:#4b5563;line-height:1.6">{}</p></div>"#,
            esc(f("notes"))
        )
    } else {
        String::new()
    };
    let body = format!(
        r#"
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Invoice Details</div>
    <div class="field"><div class="field-label">Invoice Number</div><div class="field-value">{number}</div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status {st_css}">{status}</span></div></div>
    <div class="field"><div class="field-label">Issue Date</div><div class="field-value">{issued}</div></div>
    <div class="field"><div class="field-label">Due Date</div><div class="field-value">{due}</div></div>
    <div class="field"><div class="field-label">Funding Source</div><div class="field-value">{funding}</div></div>
  </div>
  <div>
    <div class="section-title">Bill To</div>
    <div class="field-value" style="font-size:13px">{partner_name}</div>
    <div style="color:#6b7280;margin-top:4px;line-height:1.8;font-size:11px">{partner_block}</div>
  </div>
</div></div>
<div class="section">
  <div class="section-title">Line Items</div>
  <table><thead><tr><th>Description</th><th style="text-align:right">Qty</th><th style="text-align:right">Unit Price</th><th style="text-align:right">Amount</th></tr></thead>
  <tbody>{line_rows}</tbody></table>
  <div class="highlight">
    <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span>Subtotal</span><span>{subtotal}</span></div>
    <div style="display:flex;justify-content:space-between;margin-bottom:6px"><span>GST (10%)</span><span>{tax}</span></div>
    <div style="display:flex;justify-content:space-between;font-size:16px;font-weight:700"><span>TOTAL</span><span style="color:#ec3013">{total}</span></div>
  </div>
</div>
{notes}
<div class="sign-row">
  <div><div class="sign-label">Authorised by</div><div class="sign-box"></div><div class="sign-label">Name &amp; Signature / Date</div></div>
  <div><div class="sign-label">Received by</div><div class="sign-box"></div><div class="sign-label">Name &amp; Signature / Date</div></div>
</div>"#,
        number = esc_or(f("invoice_number"), "—"),
        status = esc(status),
        issued = esc_or(f("issued_date"), "—"),
        due = esc_or(f("due_date"), "—"),
        funding = escape_html(&upper_or(f("funding_source"), "—")),
        partner_name = esc_or(p("name"), "—"),
        subtotal = money(f("subtotal")),
        tax = money(f("tax_amount")),
        total = money(f("total")),
    );
    let title = format!("Invoice {}", interpolated(f("invoice_number")));
    Printed {
        html: wrap(&title, page, &body),
        title,
    }
}

fn care_plan(plan: &Value, numbers: &Numbers, page: &Page) -> Printed {
    let f = |k: &str| plan.get(k);
    let c = related(f("clients"));
    let goals = rows(f("care_plan_goals"));
    let supports = rows(f("care_plan_supports"));
    let total_budget = supports.iter().fold(0.0, |sum, x| {
        let amount = x.get("allocated_amount");
        sum + if truthy(amount) {
            js_to_number(amount).unwrap_or(f64::NAN)
        } else {
            0.0
        }
    });
    let goal_rows = table_rows(
        goals,
        |g| {
            format!(
                r#"<tr><td>{}</td><td>{}</td><td><span class="status s-green">{}</span></td><td>{}</td></tr>"#,
                esc_or(g.get("goal_text"), "—"),
                esc_or(g.get("category"), "—"),
                esc(g.get("status")),
                esc_or(g.get("target_date"), "—"),
            )
        },
        r#"<tr><td colspan="4" style="color:#9ca3af;text-align:center">No goals recorded</td></tr>"#,
    );
    let support_rows = table_rows(
        supports,
        |s| {
            format!(
                r#"<tr><td>{}</td><td style="font-size:10px;color:#6b7280">{}</td><td>{}</td><td>{}</td><td>{}h</td></tr>"#,
                esc_or(s.get("support_category"), "—"),
                esc_or(s.get("item_code"), "—"),
                esc_or(s.get("description"), "—"),
                money(s.get("allocated_amount")),
                esc_or(s.get("allocated_hours"), "—"),
            )
        },
        r#"<tr><td colspan="5" style="color:#9ca3af;text-align:center">No supports recorded</td></tr>"#,
    );
    let address = joined(&[c.get("address"), c.get("city"), c.get("state")], ", ");
    let body = format!(
        r#"
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Participant</div>
    <div class="field"><div class="field-label">Full Name</div><div class="field-value">{name}</div></div>
    <div class="field"><div class="field-label">NDIS Number</div><div class="field-value">{ndis}</div></div>
    <div class="field"><div class="field-label">Date of Birth</div><div class="field-value">{dob}</div></div>
    <div class="field"><div class="field-label">Phone</div><div class="field-value">{phone}</div></div>
    <div class="field"><div class="field-label">Address</div><div class="field-value">{address}</div></div>
  </div>
  <div>
    <div class="section-title">Plan Details</div>
    <div class="field"><div class="field-label">Plan Type</div><div class="field-value">{plan_type}</div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status s-green">{status}</span></div></div>
    <div class="field"><div class="field-label">Plan Period</div><div class="field-value">{start} to {end}</div></div>
    <div class="field"><div class="field-label">Total Budget</div><div class="field-value" style="color:#ec3013;font-size:14px">{budget}</div></div>
    <div class="field"><div class="field-label">Plan Manager</div><div class="field-value">{manager}</div></div>
  </div>
</div></div>
<div class="section">
  <div class="section-title">Goals</div>
  <table><thead><tr><th>Goal</th><th>Category</th><th>Status</th><th>Target Date</th></tr></thead>
  <tbody>{goal_rows}</tbody></table>
</div>
<div class="section">
  <div class="section-title">Funded Supports — Total Budget: {supports_total}</div>
  <table><thead><tr><th>Category</th><th>Item Code</th><th>Description</th><th>Budget</th><th>Hours</th></tr></thead>
  <tbody>{support_rows}</tbody></table>
</div>
<div class="grid-2" style="margin-top:20px">
  <div><div class="sign-label">Participant / Guardian Signature</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
  <div><div class="sign-label">Provider Representative</div><div class="sign-box"></div><div class="sign-label">Name, Role &amp; Date</div></div>
</div>"#,
        name = esc_or(c.get("name"), "—"),
        ndis = number_or_dash(&numbers.ndis),
        dob = esc_or(c.get("date_of_birth"), "—"),
        phone = esc_or(c.get("phone"), "—"),
        address = escape_html(if address.is_empty() { "—" } else { &address }),
        plan_type = escape_html(&upper_or(f("plan_type"), "NDIS")),
        status = esc(f("status")),
        start = esc_or(f("plan_start_date"), "—"),
        end = esc_or(f("plan_end_date"), "—"),
        budget = money(f("total_budget")),
        manager = esc_or(f("plan_manager"), "—"),
        supports_total = money_of(total_budget),
    );
    let name = interpolated_or(c.get("name"), "");
    Printed {
        html: wrap(&format!("NDIS Care Plan — {name}"), page, &body),
        title: format!("Care Plan — {name}"),
    }
}

fn incident(inc: &Value, numbers: &Numbers, page: &Page) -> Printed {
    let f = |k: &str| inc.get(k);
    let c = related(f("clients"));
    let severity = f("severity");
    let critical = is(severity, "high") || is(severity, "critical");
    let sev_css = if critical {
        "s-red"
    } else if is(severity, "medium") {
        "s-yellow"
    } else {
        "s-green"
    };
    let st_css = if is(f("status"), "resolved") {
        "s-green"
    } else {
        "s-yellow"
    };
    let warning = if critical {
        r#"<div class="warn-box"><strong>&#9888; Reportable Incident</strong> &mdash; This severity level may require notification to the NDIS Quality and Safeguards Commission within 24 hours of the event. Verify with your Compliance Officer before filing.</div>"#
    } else {
        ""
    };
    let resolution = if truthy(f("resolution_notes")) {
        format!(
            r#"<div class="section"><div class="section-title">Resolution Notes</div><p style="color:#374151;line-height:1.7">{}</p></div>"#,
            esc(f("resolution_notes"))
        )
    } else {
        String::new()
    };
    let body = format!(
        r#"
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Incident Details</div>
    <div class="field"><div class="field-label">Type</div><div class="field-value">{kind}</div></div>
    <div class="field"><div class="field-label">Severity</div><div class="field-value"><span class="status {sev_css}">{severity}</span></div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status {st_css}">{status}</span></div></div>
    <div class="field"><div class="field-label">Date Reported</div><div class="field-value">{reported}</div></div>
  </div>
  <div>
    <div class="section-title">Participant</div>
    <div class="field"><div class="field-label">Name</div><div class="field-value">{name}</div></div>
    <div class="field"><div class="field-label">NDIS Number</div><div class="field-value">{ndis}</div></div>
    <div class="field"><div class="field-label">Date of Birth</div><div class="field-value">{dob}</div></div>
  </div>
</div></div>
{warning}
<div class="section"><div class="section-title">Description of Incident</div><p style="color:#374151;line-height:1.7">{description}</p></div>
<div class="section"><div class="section-title">Immediate Actions Taken</div><p style="color:#374151;line-height:1.7">{action}</p></div>
{resolution}
<div class="grid-3" style="margin-top:20px">
  <div><div class="sign-label">Reported By</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
  <div><div class="sign-label">Manager Review</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
  <div><div class="sign-label">NDIS Commission Notified</div><div class="sign-box"></div><div class="sign-label">Reference &amp; Date</div></div>
</div>"#,
        kind = escape_html(
            &interpolated_or(f("incident_type"), "—")
                .replace('_', " ")
                .to_uppercase()
        ),
        severity = esc_or(severity, "—"),
        status = esc_or(f("status"), "—"),
        reported = local(f("reported_at_local")),
        name = esc_or(c.get("name"), "—"),
        ndis = number_or_dash(&numbers.ndis),
        dob = esc_or(c.get("date_of_birth"), "—"),
        description = esc_or(f("description"), "—"),
        action = esc_or(f("immediate_action_taken"), "—"),
    );
    Printed {
        html: wrap(
            &format!("Incident Report — {}", interpolated_or(c.get("name"), "Unknown")),
            page,
            &body,
        ),
        title: "Incident Report".into(),
    }
}

fn shift_report(shift: &Value, numbers: &Numbers, page: &Page) -> Printed {
    let f = |k: &str| shift.get(k);
    let c = related(f("clients"));
    let emp = related(f("employees"));
    let status = f("status");
    let st_css = if is(status, "completed") {
        "s-green"
    } else if is(status, "in_progress") {
        "s-blue"
    } else {
        "s-yellow"
    };
    let step_rows = table_rows(
        rows(f("steps")),
        |s| {
            let done = truthy(s.get("completed"));
            format!(
                r#"<tr><td>{}. {}</td><td><span class="status {}">{}</span></td><td style="font-size:10px;color:#6b7280">{}</td></tr>"#,
                esc(s.get("step_number")),
                esc(s.get("step_name")),
                if done { "s-green" } else { "s-yellow" },
                if done { "&#10003; Complete" } else { "Pending" },
                local(s.get("completed_at_local")),
            )
        },
        r#"<tr><td colspan="3" style="color:#9ca3af;text-align:center">No steps recorded</td></tr>"#,
    );
    let rate = if truthy(f("unit_price")) {
        format!(
            r#"<div class="field"><div class="field-label">Rate</div><div class="field-value">${}/hr</div></div>"#,
            to_fixed(js_to_number(f("unit_price")).unwrap_or(f64::NAN), 2)
        )
    } else {
        String::new()
    };
    let attendance = match f("attendance").filter(|a| truthy(Some(a))) {
        Some(att) => format!(
            r#"<div class="section"><div class="section-title">Attendance Record</div><div class="grid-2">
  <div class="field"><div class="field-label">Check-in</div><div class="field-value">{}</div></div>
  <div class="field"><div class="field-label">Check-out</div><div class="field-value">{}</div></div>
  <div class="field"><div class="field-label">Hours Worked</div><div class="field-value">{}h</div></div>
  <div class="field"><div class="field-label">Geofence Compliance</div><div class="field-value">{}</div></div>
</div></div>"#,
            local(att.get("check_in_local")),
            local(att.get("check_out_local")),
            esc_or(att.get("worked_hours"), "—"),
            if truthy(att.get("is_within_geofence")) {
                "&#10003; Within radius"
            } else {
                "&#9888; Outside radius"
            },
        ),
        None => String::new(),
    };
    let note = match f("note").filter(|n| truthy(Some(n))) {
        Some(note) => format!(
            r#"<div class="section"><div class="section-title">Progress Note</div><p style="color:#374151;line-height:1.7">{}</p></div>"#,
            esc_or(note.get("content"), "—")
        ),
        None => String::new(),
    };
    let body = format!(
        r#"
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Shift Details</div>
    <div class="field"><div class="field-label">Title</div><div class="field-value">{title}</div></div>
    <div class="field"><div class="field-label">Date</div><div class="field-value">{date}</div></div>
    <div class="field"><div class="field-label">Time</div><div class="field-value">{start} – {end}</div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status {st_css}">{status}</span></div></div>
    <div class="field"><div class="field-label">Funding</div><div class="field-value">{funding}</div></div>
    {rate}
  </div>
  <div>
    <div class="section-title">People</div>
    <div class="field"><div class="field-label">Participant</div><div class="field-value">{name}</div></div>
    <div class="field"><div class="field-label">NDIS Number</div><div class="field-value">{ndis}</div></div>
    <div class="field"><div class="field-label">Support Worker</div><div class="field-value">{worker}</div></div>
    <div class="field"><div class="field-label">Position</div><div class="field-value">{position}</div></div>
    <div class="field"><div class="field-label">SCHADS Level</div><div class="field-value">Level {level}</div></div>
  </div>
</div></div>
{attendance}
<div class="section"><div class="section-title">7-Step Completion Checklist</div>
  <table><thead><tr><th>Step</th><th>Status</th><th>Completed At</th></tr></thead>
  <tbody>{step_rows}</tbody></table>
</div>
{note}
<div class="grid-2" style="margin-top:20px">
  <div><div class="sign-label">Support Worker Signature</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
  <div><div class="sign-label">Participant / Guardian Signature</div><div class="sign-box"></div><div class="sign-label">Name &amp; Date</div></div>
</div>"#,
        title = esc_or(f("title"), "—"),
        date = esc_or(f("shift_date"), "—"),
        start = esc_or(f("start_time"), "—"),
        end = esc_or(f("end_time"), "—"),
        status = esc(status),
        funding = escape_html(&upper_or(f("segment"), "NDIS")),
        name = esc_or(c.get("name"), "—"),
        ndis = number_or_dash(&numbers.ndis),
        worker = esc_or(emp.get("full_name"), "Unassigned"),
        position = esc_or(emp.get("position"), "—"),
        level = esc_or(emp.get("schads_level"), "—"),
    );
    Printed {
        html: wrap(
            &format!("Shift Report — {}", interpolated_or(c.get("name"), "Unknown")),
            page,
            &body,
        ),
        title: "Shift Report".into(),
    }
}

fn client_profile(client: &Value, numbers: &Numbers, page: &Page) -> Printed {
    let f = |k: &str| client.get(k);
    let status = f("status");
    let st_css = if is(status, "active") {
        "s-green"
    } else if is(status, "pending") {
        "s-yellow"
    } else {
        "s-red"
    };
    let contact_rows = table_rows(
        rows(f("client_contacts")),
        |cc| {
            format!(
                r#"<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td style="text-align:center">{}</td></tr>"#,
                esc_or(cc.get("name"), "—"),
                esc_or(cc.get("relationship"), "—"),
                esc_or(cc.get("phone"), "—"),
                esc_or(cc.get("email"), "—"),
                if truthy(cc.get("is_emergency")) { "&#10003;" } else { "" },
            )
        },
        r#"<tr><td colspan="5" style="color:#9ca3af;text-align:center">No contacts recorded</td></tr>"#,
    );
    let plan_rows = table_rows(
        rows(f("care_plans")),
        |p| {
            format!(
                r#"<tr><td>{}</td><td><span class="status s-green">{}</span></td><td>{}</td><td>{}</td><td style="font-weight:700">{}</td></tr>"#,
                escape_html(&upper_or(p.get("plan_type"), "—")),
                esc(p.get("status")),
                esc_or(p.get("plan_start_date"), "—"),
                esc_or(p.get("plan_end_date"), "—"),
                money(p.get("total_budget")),
            )
        },
        r#"<tr><td colspan="5" style="color:#9ca3af;text-align:center">No care plans on file</td></tr>"#,
    );
    let address = joined(&[f("address"), f("city"), f("state"), f("zip_code")], ", ");
    let body = format!(
        r#"
<div class="section"><div class="grid-2">
  <div>
    <div class="section-title">Personal Details</div>
    <div class="field"><div class="field-label">Full Name</div><div class="field-value" style="font-size:14px">{name}</div></div>
    <div class="field"><div class="field-label">Date of Birth</div><div class="field-value">{dob}</div></div>
    <div class="field"><div class="field-label">NDIS Number</div><div class="field-value">{ndis}</div></div>
    <div class="field"><div class="field-label">Aged Care Number</div><div class="field-value">{aged_care}</div></div>
    <div class="field"><div class="field-label">Status</div><div class="field-value"><span class="status {st_css}">{status}</span></div></div>
    <div class="field"><div class="field-label">Segment</div><div class="field-value">{segment}</div></div>
  </div>
  <div>
    <div class="section-title">Contact &amp; Location</div>
    <div class="field"><div class="field-label">Email</div><div class="field-value">{email}</div></div>
    <div class="field"><div class="field-label">Phone</div><div class="field-value">{phone}</div></div>
    <div class="field"><div class="field-label">Address</div><div class="field-value">{address}</div></div>
    <div class="field"><div class="field-label">Primary Disability</div><div class="field-value">{disability}</div></div>
    <div class="field"><div class="field-label">Support Level</div><div class="field-value">{support}</div></div>
  </div>
</div></div>
<div class="section"><div class="section-title">Emergency Contacts</div>
  <table><thead><tr><th>Name</th><th>Relationship</th><th>Phone</th><th>Email</th><th>Emergency</th></tr></thead>
  <tbody>{contact_rows}</tbody></table>
</div>
<div class="section"><div class="section-title">Care Plans</div>
  <table><thead><tr><th>Type</th><th>Status</th><th>Start</th><th>End</th><th>Budget</th></tr></thead>
  <tbody>{plan_rows}</tbody></table>
</div>"#,
        name = esc_or(f("name"), "—"),
        dob = esc_or(f("date_of_birth"), "—"),
        ndis = number_or_dash(&numbers.ndis),
        aged_care = number_or_dash(&numbers.aged_care),
        status = esc(status),
        segment = escape_html(&upper_or(f("segment"), "—")),
        email = esc_or(f("email"), "—"),
        phone = esc_or(f("phone"), "—"),
        address = escape_html(if address.is_empty() { "—" } else { &address }),
        disability = esc_or(f("primary_disability"), "—"),
        support = escape_html(&upper_or(f("support_level"), "—")),
    );
    let title = format!("Client Profile — {}", interpolated(f("name")));
    Printed {
        html: wrap(&title, page, &body),
        title,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The edge function's own builders' output for the same records (`supabase/functions/print-document`), run
    /// with "now" fixed and in Sydney time.
    #[test]
    fn the_same_documents_as_the_typescript_builders() {
        let golden: Value = serde_json::from_str(include_str!("../tests/fixtures/print_document_golden.json")).unwrap();
        let cases = golden["cases"].as_array().unwrap();
        assert!(cases.len() >= 15, "{}", cases.len());
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let kind = Kind::from_type(case["type"].as_str().unwrap()).unwrap();
            let brand = doc_brand(
                case["tenant_name"].as_str().unwrap(),
                Some(&case["branding"]).filter(|b| !b.is_null()),
            );
            let page = Page {
                brand: &brand,
                printed: case["printed"].as_str().unwrap(),
            };
            let text = |v: &Value| v.as_str().map(str::to_string);
            let numbers = Numbers {
                ndis: text(&case["numbers"]["ndis_number"]),
                aged_care: text(&case["numbers"]["aged_care_number"]),
            };
            let mut printed = render(kind, &case["doc"], &numbers, &page);
            if let Some(mark) = case["watermark"].as_object() {
                let lines: Vec<String> = mark["lines"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|l| l.as_str().unwrap().to_string())
                    .collect();
                printed.html = auditor_watermark(&printed.html, &lines, mark["tag"].as_str().unwrap());
            }
            assert_eq!(printed.title, case["title"].as_str().unwrap(), "{name}");
            let expected = case["html"].as_str().unwrap();
            if printed.html != expected {
                let (html, at) = (
                    &printed.html,
                    printed.html.bytes().zip(expected.bytes()).position(|(a, b)| a != b),
                );
                let at = at.unwrap_or(html.len().min(expected.len()));
                let from = html.floor_char_boundary(at.saturating_sub(160));
                let window = |s: &str| s[from.min(s.len())..s.ceil_char_boundary((at + 160).min(s.len()))].to_string();
                panic!(
                    "{name}: differs at byte {at}\n rust: {}\n   ts: {}",
                    window(html),
                    window(expected)
                );
            }
        }
    }

    #[test]
    fn the_logo_only_when_offered_and_a_plain_https_address() {
        let brand = |b: Value| doc_brand("Acme", Some(&b)).logo_url;
        assert_eq!(
            brand(serde_json::json!({ "logo_url": "\u{feff} https://x.test/l.png\n", "show_logo": true })),
            Some("https://x.test/l.png".into())
        );
        for refused in [
            serde_json::json!({ "logo_url": "https://x.test/l.png", "show_logo": false }),
            serde_json::json!({ "logo_url": "https://x.test/l.png", "show_logo": "true" }),
            serde_json::json!({ "logo_url": "https://x.test/l.png" }),
            serde_json::json!({ "logo_url": "http://x.test/l.png", "show_logo": true }),
            serde_json::json!({ "logo_url": "https://", "show_logo": true }),
            serde_json::json!({ "logo_url": "https://x.test/a\u{a0}b.png", "show_logo": true }),
            serde_json::json!({ "logo_url": "https://x.test/a'b.png", "show_logo": true }),
            serde_json::json!({ "logo_url": "https://x.test/<b>", "show_logo": true }),
            serde_json::json!({ "logo_url": "javascript:alert(1)", "show_logo": true }),
            serde_json::json!(["https://x.test/l.png"]),
            serde_json::json!(null),
        ] {
            assert_eq!(brand(refused.clone()), None, "{refused}");
        }
        assert_eq!(doc_brand("Acme", None).logo_url, None);
    }

    #[test]
    fn values_as_the_edge_function_wrote_them() {
        assert_eq!(money(Some(&serde_json::json!(0.125))), "$0.13");
        assert_eq!(money(Some(&serde_json::json!("12.5"))), "$12.50");
        assert_eq!(money(Some(&serde_json::json!("lots"))), "$NaN");
        assert_eq!(money(None), "$0.00");
        assert_eq!(money(Some(&Value::Null)), "$0.00");
        assert_eq!(money(Some(&serde_json::json!(-12.345))), "$-12.35");
        assert_eq!(money_of(f64::NAN), "$0.00", "NaN || 0 is 0");
        assert_eq!(interpolated(Some(&Value::Null)), "null");
        assert_eq!(interpolated(None), "undefined");
        assert_eq!(upper_or(Some(&serde_json::json!("straße")), "—"), "STRASSE");
        assert_eq!(esc(Some(&serde_json::json!(2.50))), "2.5");
        assert_eq!(esc(Some(&serde_json::json!(true))), "true");
        assert_eq!(local(Some(&Value::Null)), "—");
    }
}
