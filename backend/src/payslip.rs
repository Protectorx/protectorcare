//! The payslip as HTML, for viewing and printing (`generate-payslip`) and for email (`deliver-payslips`).
//!
//! Ported from `supabase/functions/_shared/payslip.ts`, line for line: the same HTML for the same entry, pinned by
//! golden files the TypeScript builder produced (`tests/fixtures/payslip/`). Numbers are written as JavaScript
//! wrote them (`toFixed`, `Math.round`, number-to-text), so a slip reads the same on both.
//!
//! Fair Work Regulations 3.46: a payslip must show the employer's name and ABN, the employee's name, the pay
//! period, the date of payment, gross and net pay, each loading, allowance and penalty with the rates and hours
//! behind it, each deduction with who it was paid to, and the super contribution with its fund. Every one of
//! those is here.

use chrono::NaiveDate;
use serde_json::{Map, Value};

pub(crate) fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

// ---- JavaScript's way with numbers ----------------------------------------------------------------------------

/// `Number.prototype.toFixed`: a tie rounds away from zero, judged on the exact value of the double (as the
/// specification says), where Rust's formatting rounds a tie to even.
pub(crate) fn to_fixed(x: f64, digits: usize) -> String {
    let x = if x == 0.0 { 0.0 } else { x }; // no "-0.00" for negative zero
    let exact = format!("{:.80}", x.abs());
    if let Some(dot) = exact.find('.') {
        let rest = &exact[dot + 1 + digits..];
        if rest.starts_with('5') && rest[1..].bytes().all(|b| b == b'0') {
            // an exact tie: step the last kept digit up, away from zero
            let step = 10f64.powi(-(digits as i32));
            let up = format!("{:.digits$}", x.abs() + step / 2.0);
            return if x < 0.0 { format!("-{up}") } else { up };
        }
    }
    format!("{x:.digits$}")
}

/// `Math.round`: to the nearest integer, a tie towards +infinity.
pub(crate) fn js_round(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 { floor + 1.0 } else { floor }
}

/// A number as JavaScript writes it into text (`String(n)`): integers without a decimal point, others in their
/// shortest form.
pub(crate) fn js_number(n: f64) -> String {
    if n.is_nan() {
        return "NaN".into();
    }
    if n == n.trunc() && n.abs() < 1e21 {
        return format!("{}", n as i128);
    }
    format!("{n}")
}

/// A JSON value as JavaScript's `String(v)` writes it, for the kinds a breakdown holds.
pub(crate) fn js_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => js_number(n.as_f64().unwrap_or(f64::NAN)),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".into(),
        Value::Array(items) => items
            .iter()
            .map(|i| if i.is_null() { String::new() } else { js_text(i) })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// Whether JavaScript would read the value as true.
pub(crate) fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `Number(v)` for the kinds a breakdown holds: `None` where JavaScript gives `NaN`.
pub(crate) fn js_to_number(v: Option<&Value>) -> Option<f64> {
    match v {
        None => None, // undefined
        Some(Value::Null) => Some(0.0),
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => {
            let t = s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
            if t.is_empty() {
                Some(0.0)
            } else {
                t.parse::<f64>()
                    .ok()
                    .filter(|f| f.is_finite() || t.contains("Infinity"))
            }
        }
        Some(Value::Array(items)) => match items.as_slice() {
            [] => Some(0.0),
            [one] => js_to_number(Some(one)),
            _ => None,
        },
        Some(Value::Object(_)) => None,
    }
}

/// `Number(v) || 0`.
fn number_or_zero(v: Option<&Value>) -> f64 {
    js_to_number(v).filter(|f| *f != 0.0 && f.is_finite()).unwrap_or(0.0)
}

/// The TypeScript `num`: missing, null and "" are nothing; otherwise the number, if it is a finite one.
fn num(v: Option<&Value>) -> Option<f64> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        other => js_to_number(other).filter(|f| f.is_finite()),
    }
}

/// `String(v ?? "")`, cut to its first ten characters.
fn date_text(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(v) => {
            let units: Vec<u16> = js_text(v).encode_utf16().take(10).collect();
            String::from_utf16_lossy(&units)
        }
    }
}

// ---- the data on a slip ---------------------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub(crate) struct PayslipData {
    pub tenant_name: String,
    pub employer_legal_name: Option<String>,
    pub employer_abn: Option<String>,
    pub emp_name: String,
    pub emp_dept: String,
    pub schads_level: String,
    pub run_number: String,
    pub period_start: String,
    pub period_end: String,
    pub payment_date: Option<String>,
    pub total_hours: f64,
    pub overtime_hours: f64,
    pub gross_pay: f64,
    pub tax_amount: f64,
    pub super_amount: f64,
    pub net_pay: f64,
    pub super_rate: f64,
    pub shifts: Vec<Value>,
    pub salary_sacrifice_super: f64,
    pub salary_sacrifice_pct: f64,
    /// In the order the database keeps a JSON object's keys (shorter first, then by bytes).
    pub reimbursements: Vec<(String, Value)>,
    pub super_fund_name: Option<String>,
    pub tax_basis: Option<String>,
    pub logo_url: Option<String>,
    /// "Issued ... on": the day the slip is made, `dd/mm/yyyy`.
    pub issued_on: NaiveDate,
}

/// The tax line from the basis the payroll engine recorded, with advice where the worker can do something about
/// it. Nothing when the entry predates the engine recording it.
pub(crate) fn tax_basis(basis: Option<&str>) -> Option<(String, Option<&'static str>)> {
    let b = basis?.trim();
    if b.is_empty() {
        return None;
    }
    let mut chars = b.chars();
    let first = chars.next()?;
    let text = first.to_uppercase().collect::<String>() + chars.as_str();
    let lower = b.to_lowercase();
    let advice = if lower.starts_with("no tfn quoted") {
        Some(
            "No tax file number was quoted, so tax was withheld at the flat no-TFN rate. Give your employer your TFN and normal rates apply from your next pay.",
        )
    } else if lower.starts_with("no tfn declaration on file") {
        Some("Complete your tax file number declaration so your tax is worked out on your own details.")
    } else if lower.contains("tfn applied for") {
        Some(
            "You've applied for a TFN: normal rates apply for 28 days from when you applied. Give your employer your TFN before then, or the no-TFN rate applies.",
        )
    } else {
        None
    };
    Some((text, advice))
}

/// The logo for the header: verified providers only, and only an `https` address (mail clients fetch it).
pub(crate) fn logo(branding: Option<&Value>) -> Option<String> {
    let branding = branding?;
    if branding.get("verified") != Some(&Value::Bool(true)) {
        return None;
    }
    let raw = branding.get("logo_url")?.as_str()?;
    let url = url::Url::parse(raw.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')).ok()?;
    (url.scheme() == "https").then(|| url.to_string())
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Line {
    pub date: String,
    pub description: String,
    pub hours: Option<f64>,
    pub rate: Option<f64>,
    pub amount: f64,
}

/// Every row shape the payroll engine writes into a breakdown, as printable lines. Each is money the worker is
/// owed, so none is dropped and none prints as NaN.
pub(crate) fn lines(rows: &[Value]) -> Vec<Line> {
    let mut out = Vec::new();
    for s in rows {
        let Some(s) = s.as_object() else { continue };
        let get = |k: &str| s.get(k);
        let line = if truthy(get("leave")) {
            let annual = num(get("annual_leave_hours")).unwrap_or(0.0);
            let other = num(get("other_paid_leave_hours")).unwrap_or(0.0);
            let mut parts = Vec::new();
            if annual != 0.0 {
                let loading = num(get("annual_leave_loading_pct")).unwrap_or(17.5);
                parts.push(format!(
                    "annual {}h incl. {}% loading",
                    js_number(annual),
                    js_number(loading)
                ));
            }
            if other != 0.0 {
                parts.push(format!("other paid leave {}h", js_number(other)));
            }
            let parts = parts.join("; ");
            Line {
                date: String::new(),
                description: if parts.is_empty() {
                    "Paid leave".into()
                } else {
                    format!("Paid leave — {parts}")
                },
                hours: Some(annual + other).filter(|h| *h != 0.0 && !h.is_nan()),
                rate: num(get("base_rate")),
                amount: num(get("leave_pay")).unwrap_or(0.0),
            }
        } else if truthy(get("cancelled_shift_pay")) {
            Line {
                date: String::new(),
                description: "Cancelled-shift pay (short-notice cancellation)".into(),
                hours: num(get("hours")),
                rate: None,
                amount: num(get("amount")).unwrap_or(0.0),
            }
        } else if get("adjustment").and_then(Value::as_str) == Some("weekly_38h_ot_topup") {
            Line {
                date: String::new(),
                description: "Overtime — weekly hours over 38".into(),
                hours: num(get("missing_ot_hours")),
                rate: None,
                amount: num(get("topup_amount")).unwrap_or(0.0),
            }
        } else if truthy(get("payroll_correction")) {
            // a manager or administrator corrected this entry after approval, before payment
            Line {
                date: date_text(get("date")),
                description: format!("Pay correction before payment{}", reason(get("reason"))),
                hours: num(get("delta_hours")),
                rate: None,
                amount: num(get("delta_gross")).unwrap_or(0.0),
            }
        } else if truthy(get("payroll_adjustment")) {
            // a correction to a run already paid, carried into this pay
            let source = match get("source_run_number") {
                None | Some(Value::Null) => "(earlier run)".to_string(),
                Some(v) => js_text(v),
            };
            Line {
                date: date_text(get("date")),
                description: format!("Correction to pay run {source}{}", reason(get("reason"))),
                hours: None,
                rate: None,
                amount: num(get("delta_gross")).unwrap_or(0.0),
            }
        } else if truthy(get("brokenShiftTier")) {
            let tier = get("brokenShiftTier").unwrap();
            let plural = js_to_number(Some(tier)).is_some_and(|t| t > 1.0);
            Line {
                date: plain_text(get("date")),
                description: format!(
                    "Broken-shift allowance ({} break{})",
                    js_text(tier),
                    if plural { "s" } else { "" }
                ),
                hours: None,
                rate: None,
                amount: num(get("total")).unwrap_or(0.0),
            }
        } else {
            let mut extras = Vec::new();
            if truthy(get("dayType")) && get("dayType").and_then(Value::as_str) != Some("weekday") {
                extras.push(js_text(get("dayType").unwrap()).replace('_', " "));
            }
            if num(get("overtime")).is_some_and(|o| o != 0.0) {
                extras.push("incl. overtime".into());
            }
            if get("method").and_then(Value::as_str) == Some("flat_rate") {
                extras.push("flat rate".into());
            }
            let extras = extras.join(", ");
            Line {
                date: plain_text(get("date")),
                description: if extras.is_empty() {
                    "Ordinary hours".into()
                } else {
                    format!("Ordinary hours ({extras})")
                },
                hours: num(get("hours")),
                rate: num(get("effectiveRate"))
                    .or_else(|| num(get("baseRate")))
                    .or_else(|| num(get("rate"))),
                amount: num(get("total")).or_else(|| num(get("amount"))).unwrap_or(0.0),
            }
        };
        out.push(line);
    }
    out
}

/// ` — <reason>` when there is one (anything JavaScript reads as true).
fn reason(v: Option<&Value>) -> String {
    if truthy(v) {
        format!(" — {}", js_text(v.unwrap()))
    } else {
        String::new()
    }
}

/// `String(v ?? "")`.
fn plain_text(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(v) => js_text(v),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Plus,
    Minus,
    Total,
    Info,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SummaryRow {
    pub label: String,
    pub amount: f64,
    pub kind: Kind,
    pub note: Option<String>,
}

fn r2(n: f64) -> f64 {
    js_round(n * 100.0) / 100.0
}

/// From gross to net, then super.
pub(crate) fn summary(d: &PayslipData) -> Vec<SummaryRow> {
    let sacrifice = d.salary_sacrifice_super;
    let fund = d
        .super_fund_name
        .clone()
        .filter(|f| !f.is_empty())
        .unwrap_or_else(|| "your nominated fund (or the employer's default fund)".into());
    let row = |label: String, amount: f64, kind: Kind, note: Option<String>| SummaryRow {
        label,
        amount,
        kind,
        note,
    };
    let mut rows = vec![row("Gross pay".into(), d.gross_pay, Kind::Total, None)];
    if sacrifice > 0.0 {
        let pct = if d.salary_sacrifice_pct != 0.0 {
            format!(" ({}%)", js_number(d.salary_sacrifice_pct))
        } else {
            String::new()
        };
        rows.push(row(
            format!("Salary sacrifice to super{pct}"),
            sacrifice,
            Kind::Minus,
            Some(format!("Paid to {fund}")),
        ));
        rows.push(row(
            "Taxable pay".into(),
            r2(d.gross_pay - sacrifice),
            Kind::Total,
            None,
        ));
    }
    rows.push(row(
        "PAYG tax withheld".into(),
        d.tax_amount,
        Kind::Minus,
        Some("Paid to the ATO".into()),
    ));
    for (key, value) in &d.reimbursements {
        let amount = js_to_number(Some(value)).unwrap_or(f64::NAN);
        if amount.is_nan() || amount <= 0.0 {
            continue;
        }
        let label = match key.as_str() {
            "km_travel" => "Travel reimbursement (km)".to_string(),
            other => other.replace('_', " "),
        };
        rows.push(row(label, amount, Kind::Plus, Some("Not taxed".into())));
    }
    rows.push(row("Net pay".into(), d.net_pay, Kind::Total, None));
    rows.push(row(
        format!("Super guarantee ({}%)", to_fixed(d.super_rate * 100.0, 1)),
        r2(d.super_amount - sacrifice),
        Kind::Info,
        Some(format!("Paid by your employer to {fund}, on top of your pay")),
    ));
    if sacrifice > 0.0 {
        rows.push(row(
            "Total super this pay".into(),
            d.super_amount,
            Kind::Info,
            Some("Super guarantee + salary sacrifice".into()),
        ));
    }
    rows
}

fn money(n: f64) -> String {
    format!("{}{}", if n < 0.0 { "-$" } else { "$" }, to_fixed(n.abs(), 2))
}

pub(crate) fn build_html(d: &PayslipData) -> String {
    let e = |s: &str| escape_html(s);
    let td = "padding:4px 8px;border-bottom:1px solid #eee";
    let line_rows: String = lines(&d.shifts)
        .iter()
        .map(|l| {
            format!(
                "<tr><td style=\"{td}\">{}</td><td style=\"{td}\">{}</td><td style=\"{td};text-align:right\">{}</td><td style=\"{td};text-align:right\">{}</td><td style=\"{td};text-align:right;font-weight:600\">{}</td></tr>",
                e(if l.date.is_empty() { "—" } else { &l.date }),
                e(&l.description),
                l.hours.map(|h| format!("{}h", to_fixed(h, 2))).unwrap_or_else(|| "—".into()),
                l.rate.map(|r| format!("{}/hr", money(r))).unwrap_or_else(|| "—".into()),
                money(l.amount),
            )
        })
        .collect();
    let empty_row = "<tr><td colspan=\"5\" style=\"padding:8px;text-align:center;color:#9ca3af\">No detailed pay lines recorded for this period</td></tr>";
    let summary_rows: String = summary(d)
        .iter()
        .map(|r| {
            let sign = match r.kind {
                Kind::Minus => "−",
                Kind::Plus => "+",
                _ => "",
            };
            let weight = if r.kind == Kind::Total { "font-weight:700" } else { "" };
            let color = match r.kind {
                Kind::Minus => "color:#b91c1c",
                Kind::Info => "color:#4b5563",
                _ => "",
            };
            let note = r
                .note
                .as_ref()
                .map(|n| format!("<div style=\"font-size:11px;color:#6b7280;font-weight:400\">{}</div>", e(n)))
                .unwrap_or_default();
            format!(
                "<tr><td style=\"{td};{weight}\">{}{note}</td><td style=\"{td};text-align:right;{weight};{color}\">{sign}{}</td></tr>",
                e(&r.label),
                money(r.amount)
            )
        })
        .collect();
    let employer = match &d.employer_legal_name {
        Some(legal) if !legal.is_empty() && *legal != d.tenant_name => {
            format!("{legal} (trading as {})", d.tenant_name)
        }
        _ => d.tenant_name.clone(),
    };
    let tax_basis_block = match tax_basis(d.tax_basis.as_deref()) {
        Some((text, advice)) => format!(
            "    <div style=\"margin-top:8px;padding:8px;background:#f9fafb;border:1px solid #e5e7eb\"><div class=\"field-label\">Tax worked out as</div><div style=\"font-weight:600\">{}</div>{}</div>",
            e(&text),
            advice
                .map(|a| format!(
                    "<div style=\"font-size:11px;color:#6b7280;margin-top:2px\">{}</div>",
                    e(a)
                ))
                .unwrap_or_default()
        ),
        None => String::new(),
    };
    let logo = d
        .logo_url
        .as_ref()
        .map(|u| {
            format!(
                "<img src=\"{}\" alt=\"{} logo\" style=\"max-height:48px;max-width:180px;display:block;margin-bottom:6px\">",
                e(u),
                e(&d.tenant_name)
            )
        })
        .unwrap_or_default();
    let abn = match &d.employer_abn {
        Some(abn) if !abn.is_empty() => format!("ABN {}", e(abn)),
        _ => "ABN not recorded".into(),
    };
    let classification = format!(
        "SCHADS Level {}{}",
        e(&d.schads_level),
        if d.emp_dept.is_empty() {
            String::new()
        } else {
            format!(" · {}", e(&d.emp_dept))
        }
    );
    let payment_date = d.payment_date.as_deref().filter(|p| !p.is_empty()).unwrap_or("—");
    [
        "<!DOCTYPE html>".to_string(),
        "<html>".into(),
        "<head>".into(),
        "<meta charset=\"utf-8\">".into(),
        format!("<title>Payslip {} — {}</title>", e(&d.run_number), e(&d.emp_name)),
        "<style>".into(),
        "  body { font-family: Arial, Helvetica, sans-serif; color: #1a1a1a; margin: 0; padding: 20px; font-size: 13px; }".into(),
        "  .header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 24px; border-bottom: 3px solid #ec3013; padding-bottom: 16px; }".into(),
        "  .company { font-size: 20px; font-weight: 700; color: #ec3013; }".into(),
        "  .badge { background: #fde4df; color: #ec3013; padding: 3px 10px; font-size: 11px; font-weight: 600; }".into(),
        "  .section { margin-bottom: 16px; }".into(),
        "  .section-title { font-weight: 700; font-size: 14px; color: #374151; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; margin-bottom: 8px; }".into(),
        "  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }".into(),
        "  .field-label { font-size: 11px; color: #6b7280; text-transform: uppercase; letter-spacing: 0.5px; }".into(),
        "  .field-value { font-weight: 600; font-size: 14px; }".into(),
        "  table { width: 100%; border-collapse: collapse; }".into(),
        "  th { background: #f3f4f6; padding: 6px 8px; text-align: left; font-size: 11px; text-transform: uppercase; color: #6b7280; }".into(),
        "  .footer { margin-top: 24px; padding-top: 12px; border-top: 1px solid #e5e7eb; font-size: 11px; color: #9ca3af; text-align: center; }".into(),
        "  @media print { body { padding: 0; } }".into(),
        "</style>".into(),
        "</head>".into(),
        "<body>".into(),
        "  <div class=\"header\">".into(),
        "    <div>".into(),
        format!("      {logo}<div class=\"company\">{}</div>", e(&employer)),
        format!("      <div style=\"color:#6b7280;margin-top:4px\">{abn}</div>"),
        "    </div>".into(),
        "    <div style=\"text-align:right\">".into(),
        "      <div class=\"badge\">PAYSLIP</div>".into(),
        format!("      <div style=\"margin-top:8px;font-size:12px;color:#6b7280\">{}</div>", e(&d.run_number)),
        "    </div>".into(),
        "  </div>".into(),
        "  <div class=\"section\">".into(),
        "    <div class=\"section-title\">Employee</div>".into(),
        "    <div class=\"grid\">".into(),
        format!("      <div><div class=\"field-label\">Name</div><div class=\"field-value\">{}</div></div>", e(&d.emp_name)),
        format!("      <div><div class=\"field-label\">Classification</div><div class=\"field-value\">{classification}</div></div>"),
        format!(
            "      <div><div class=\"field-label\">Pay period</div><div class=\"field-value\">{} to {}</div></div>",
            e(&d.period_start),
            e(&d.period_end)
        ),
        format!("      <div><div class=\"field-label\">Payment date</div><div class=\"field-value\">{}</div></div>", e(payment_date)),
        "    </div>".into(),
        "  </div>".into(),
        "  <div class=\"section\">".into(),
        "    <div class=\"section-title\">Earnings</div>".into(),
        "    <table>".into(),
        "      <thead><tr><th>Date</th><th>Description</th><th style=\"text-align:right\">Hours</th><th style=\"text-align:right\">Rate</th><th style=\"text-align:right\">Amount</th></tr></thead>".into(),
        format!("      <tbody>{}</tbody>", if line_rows.is_empty() { empty_row } else { &line_rows }),
        "    </table>".into(),
        format!(
            "    <div style=\"margin-top:6px;font-size:11px;color:#6b7280\">Total hours {}h · overtime {}h. Rates shown include any penalty or loading that applied.</div>",
            to_fixed(d.total_hours, 2),
            to_fixed(d.overtime_hours, 2)
        ),
        "  </div>".into(),
        "  <div class=\"section\">".into(),
        "    <div class=\"section-title\">Pay summary</div>".into(),
        format!("    <table>{summary_rows}</table>"),
        tax_basis_block,
        "  </div>".into(),
        "  <div class=\"footer\">".into(),
        format!("    Issued by {} on {}.<br>", e(&employer), d.issued_on.format("%d/%m/%Y")),
        "    Super guarantee is paid by your employer in addition to your pay. Your official income statement is available in myGov after 30 June.".into(),
        "  </div>".into(),
        "</body>".into(),
        "</html>".into(),
    ]
    .join("\n")
}

/// The breakdown's rows plus one row per payroll correction, so the printed lines still add up to gross pay
/// after a correction before payment (`corrections`) or one carried in from an earlier paid run (`adjustments`).
pub(crate) fn rows(b: &Value) -> Vec<Value> {
    let mut rows: Vec<Value> = b.get("shifts").and_then(Value::as_array).cloned().unwrap_or_default();
    for c in b.get("corrections").and_then(Value::as_array).into_iter().flatten() {
        let side = |s: &str, k: &str| num(c.get(s).and_then(|o| o.get(k)));
        let (before, after) = (side("before", "gross_pay"), side("after", "gross_pay"));
        let (hb, ha) = (side("before", "total_hours"), side("after", "total_hours"));
        let delta_gross = match (before, after) {
            (Some(b), Some(a)) => js_round((a - b) * 100.0) / 100.0,
            _ => 0.0,
        };
        let delta_hours = match (hb, ha) {
            (Some(b), Some(a)) if a != b => Value::from(js_round((a - b) * 100.0) / 100.0),
            _ => Value::Null,
        };
        rows.push(serde_json::json!({
            "payroll_correction": true,
            "date": c.get("at").filter(|v| !v.is_null()).cloned().unwrap_or(Value::from("")),
            "reason": c.get("reason").cloned().unwrap_or(Value::Null),
            "delta_gross": delta_gross,
            "delta_hours": delta_hours,
        }));
    }
    for a in b.get("adjustments").and_then(Value::as_array).into_iter().flatten() {
        rows.push(serde_json::json!({
            "payroll_adjustment": true,
            "date": a.get("corrected_at").filter(|v| !v.is_null()).cloned().unwrap_or(Value::from("")),
            "reason": a.get("reason").cloned().unwrap_or(Value::Null),
            "source_run_number": a.get("source_run_number").cloned().unwrap_or(Value::Null),
            "delta_gross": num(a.get("delta_gross")).unwrap_or(0.0),
        }));
    }
    rows
}

/// A JSON object's members in the order the database keeps them (`jsonb`: shorter keys first, then by bytes),
/// which is the order the edge function received them in.
fn jsonb_order(m: &Map<String, Value>) -> Vec<(String, Value)> {
    let mut members: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    members.sort_by(|(a, _), (b, _)| a.len().cmp(&b.len()).then_with(|| a.as_bytes().cmp(b.as_bytes())));
    members
}

/// `String(v)` of a field that is shown when present and "truthy", as `x || fallback` reads it.
fn text_or(v: Option<&Value>, fallback: &str) -> String {
    if truthy(v) {
        js_text(v.unwrap())
    } else {
        fallback.to_string()
    }
}

/// A field that is shown as it is unless missing or null (`x ?? null`), as text.
fn text_opt(v: Option<&Value>) -> Option<String> {
    match v {
        None | Some(Value::Null) => None,
        Some(v) => Some(js_text(v)),
    }
}

/// The data on a slip, from a payroll entry and what surrounds it, each as the JSON the database gives for the
/// row (`to_jsonb`): the same shapes the edge function received.
pub(crate) fn data_from_entry(
    entry: &Value,
    run: &Value,
    tenant: &Value,
    employee: &Value,
    branding: Option<&Value>,
    issued_on: NaiveDate,
) -> PayslipData {
    let b = entry
        .get("breakdown_json")
        .filter(|v| truthy(Some(v)))
        .cloned()
        .unwrap_or(Value::Object(Map::new()));
    let field = |v: &Value, k: &str| v.get(k).cloned();
    // the date the pay was made (reg 3.46): the run's payment date, else (older runs) the day it was approved
    let paid = run
        .get("payment_date")
        .filter(|v| truthy(Some(v)))
        .and_then(Value::as_str)
        .map(|s| s.chars().take(10).collect::<String>())
        .or_else(|| {
            run.get("approved_at")
                .filter(|v| truthy(Some(v)))
                .and_then(Value::as_str)
                .and_then(|s| {
                    chrono::DateTime::parse_from_rfc3339(s)
                        .ok()
                        .map(|t| t.with_timezone(&chrono::Utc).format("%Y-%m-%d").to_string())
                })
        });
    let schads = match employee.get("schads_level") {
        Some(v) if !v.is_null() => js_text(v),
        _ => match b.get("schadsLevel") {
            Some(v) if !v.is_null() => js_text(v),
            _ => "-".into(),
        },
    };
    let reimbursements = match b.get("reimbursements") {
        Some(Value::Object(m)) => jsonb_order(m),
        _ => Vec::new(),
    };
    PayslipData {
        tenant_name: text_or(tenant.get("name"), "ProtectorCare"),
        employer_legal_name: text_opt(tenant.get("legal_name")),
        employer_abn: text_opt(tenant.get("abn")),
        emp_name: text_or(employee.get("full_name"), "Employee"),
        emp_dept: text_or(employee.get("department"), ""),
        schads_level: schads,
        run_number: text_or(run.get("run_number"), "-"),
        period_start: text_or(run.get("period_start"), ""),
        period_end: text_or(run.get("period_end"), ""),
        payment_date: paid,
        total_hours: number_or_zero(entry.get("total_hours")),
        overtime_hours: number_or_zero(entry.get("overtime_hours")),
        gross_pay: number_or_zero(entry.get("gross_pay")),
        tax_amount: number_or_zero(entry.get("tax_amount")),
        super_amount: number_or_zero(entry.get("super_amount")),
        net_pay: number_or_zero(entry.get("net_pay")),
        super_rate: Some(number_or_zero(b.get("superRate")))
            .filter(|r| *r != 0.0)
            .unwrap_or(0.12),
        shifts: rows(&b),
        salary_sacrifice_super: number_or_zero(b.get("salarySacrificeSuper")),
        salary_sacrifice_pct: number_or_zero(b.get("salarySacrificePct")),
        reimbursements,
        super_fund_name: text_opt(field(employee, "super_fund_name").as_ref()),
        tax_basis: b.get("taxBasis").and_then(Value::as_str).map(str::to_string),
        logo_url: logo(branding),
        issued_on,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The TypeScript builder's own output for the same entries (`supabase/functions/_shared/payslip.ts`), with
    /// the day it was made set to 5 January 2026.
    #[test]
    fn the_same_slip_as_the_typescript_builder() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("../tests/fixtures/payslip_golden.json")).unwrap();
        assert!(cases.len() >= 5);
        let issued = NaiveDate::from_ymd_opt(2026, 1, 5).unwrap();
        for case in &cases {
            let null = Value::Null;
            let get = |k: &str| case.get(k).unwrap_or(&null);
            let branding = case.get("branding").filter(|b| !b.is_null());
            let data = data_from_entry(
                get("entry"),
                get("run"),
                get("tenant"),
                get("employee"),
                branding,
                issued,
            );
            let html = build_html(&data);
            let expected = case["html"].as_str().unwrap();
            if html != expected {
                let at = html
                    .bytes()
                    .zip(expected.bytes())
                    .position(|(a, b)| a != b)
                    .unwrap_or(html.len().min(expected.len()));
                let from = at.saturating_sub(120);
                panic!(
                    "{}: differs at byte {at}\n rust: {}\n   ts: {}",
                    case["name"],
                    &html[from..(at + 120).min(html.len())],
                    &expected[from..(at + 120).min(expected.len())]
                );
            }
        }
    }

    /// The date the pay was made (Fair Work Regulations reg 3.46): the run's payment date, else the approval day.
    #[test]
    fn the_payment_date_is_the_day_the_run_was_paid() {
        let issued = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let entry = serde_json::json!({ "gross_pay": 400, "breakdown_json": {} });
        let paid = serde_json::json!({ "payment_date": "2026-09-18", "approved_at": "2026-09-16T01:00:00+00:00" });
        let approved = serde_json::json!({ "payment_date": null, "approved_at": "2026-09-16T01:00:00+00:00" });
        let data = data_from_entry(&entry, &paid, &Value::Null, &Value::Null, None, issued);
        assert_eq!(data.payment_date.as_deref(), Some("2026-09-18"));
        let data = data_from_entry(&entry, &approved, &Value::Null, &Value::Null, None, issued);
        assert_eq!(data.payment_date.as_deref(), Some("2026-09-16"));
    }

    /// A travel-only entry (board task Q66): no hours, no gross, the travel as the net. The slip shows
    /// zero hours, an empty earnings table, the reimbursement row and the net; nothing divides by the
    /// hours and nothing prints NaN.
    #[test]
    fn a_travel_only_entry_with_no_hours() {
        let issued = NaiveDate::from_ymd_opt(2026, 9, 20).unwrap();
        let entry = serde_json::json!({
            "total_hours": 0, "overtime_hours": 0, "gross_pay": 0, "tax_amount": 0,
            "super_amount": 0, "net_pay": 8.80,
            "breakdown_json": { "reimbursements": { "km_travel": 8.80 }, "shifts": [] }
        });
        let run = serde_json::json!({ "run_number": "PAY-0007", "period_start": "2026-09-07", "period_end": "2026-09-20", "payment_date": "2026-09-20" });
        let data = data_from_entry(&entry, &run, &Value::Null, &Value::Null, None, issued);
        assert_eq!(data.total_hours, 0.0);
        assert_eq!(data.gross_pay, 0.0);
        assert_eq!(data.net_pay, 8.80);
        assert_eq!(data.reimbursements.len(), 1);
        let html = build_html(&data);
        assert!(html.contains("Total hours 0.00h"), "hours line: {html}");
        assert!(html.contains("No detailed pay lines recorded for this period"), "empty earnings: {html}");
        assert!(html.contains("Travel reimbursement (km)"), "reimbursement row: {html}");
        assert!(html.contains("+$8.80"), "reimbursement amount: {html}");
        assert!(html.contains("$8.80"), "net pay: {html}");
        assert!(!html.contains("NaN"), "no NaN anywhere: {html}");
    }

    #[test]
    fn numbers_as_javascript_writes_them() {
        assert_eq!(to_fixed(0.125, 2), "0.13", "an exact tie rounds away from zero");
        assert_eq!(to_fixed(-0.125, 2), "-0.13");
        assert_eq!(to_fixed(1.005, 2), "1.00", "1.005 is a little under, as a double");
        assert_eq!(to_fixed(2.5, 0), "3");
        assert_eq!(to_fixed(-0.0, 2), "0.00");
        assert_eq!(to_fixed(-0.001, 2), "-0.00");
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
        assert_eq!(js_number(2.0), "2");
        assert_eq!(js_number(17.5), "17.5");
        assert_eq!(js_number(-0.0), "0");
    }
}
