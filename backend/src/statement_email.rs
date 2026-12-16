//! A month's statement as an email, for the statement re-send in the care app.
//!
//! Ported from `supabase/functions/_shared/statement-email.ts`: the same subject, HTML and text for the same rows,
//! pinned by golden output from the TypeScript (`tests/fixtures/statement_golden.json`). It mirrors the in-app
//! statement page: a plan-managed statement carries no dollar figures, and aged care reads "charges", never
//! "invoices".

use serde_json::Value;

#[derive(Debug, Clone)]
pub(crate) struct Row {
    pub date: String,
    pub service: String,
    pub worker: Option<String>,
    pub hours: f64,
    pub amount: Option<f64>,
}

impl Row {
    /// A row as `mportal_request_statement_resend` returns it.
    pub(crate) fn from_json(v: &Value) -> Row {
        let text = |k: &str| match v.get(k) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
        };
        let number = |k: &str| match v.get(k) {
            Some(Value::Number(n)) => n.as_f64(),
            Some(Value::String(s)) => s.trim().parse().ok(),
            _ => None,
        };
        Row {
            date: text("date"),
            service: text("service"),
            worker: match v.get("worker") {
                None | Some(Value::Null) => None,
                Some(_) => Some(text("worker")),
            },
            hours: number("hours").unwrap_or(0.0),
            amount: match v.get("amount") {
                None | Some(Value::Null) => None,
                Some(_) => Some(number("amount").unwrap_or(f64::NAN)),
            },
        }
    }
}

pub(crate) struct Statement<'a> {
    pub rows: &'a [Row],
    pub funding: &'a str,
    pub month_label: &'a str,
    pub provider: &'a str,
    pub person: &'a str,
}

pub(crate) struct Email {
    pub subject: String,
    pub html: String,
    pub text: String,
}

fn esc(s: &str) -> String {
    crate::payslip::escape_html(s)
}

/// Rounds a decimal written out in full (`123.4567`, no sign, no exponent) to two places, a half upwards.
fn round_two(digits: &str) -> (String, String) {
    let (whole, frac) = digits.split_once('.').unwrap_or((digits, ""));
    let mut frac: Vec<u8> = frac.bytes().collect();
    let up = frac.get(2).is_some_and(|d| *d >= b'5');
    frac.resize(2, b'0');
    let mut number: Vec<u8> = whole.bytes().chain(frac.iter().copied()).collect();
    if up {
        let mut i = number.len();
        loop {
            if i == 0 {
                number.insert(0, b'1');
                break;
            }
            i -= 1;
            if number[i] == b'9' {
                number[i] = b'0';
            } else {
                number[i] += 1;
                break;
            }
        }
    }
    let split = number.len() - 2;
    let whole = String::from_utf8(number[..split].to_vec()).unwrap();
    let frac = String::from_utf8(number[split..].to_vec()).unwrap();
    (if whole.is_empty() { "0".into() } else { whole }, frac)
}

/// `"$" + n.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })`: the number's
/// shortest decimal form rounded to cents, a half away from zero, with thousands separated by commas.
pub(crate) fn money(n: f64) -> String {
    if n.is_nan() {
        return "$NaN".into();
    }
    // Rust's shortest form is JavaScript's for the sizes money comes in; written out without an exponent
    let shortest = format!("{}", n.abs());
    let (whole, cents) = round_two(&shortest);
    let mut grouped = String::new();
    for (i, c) in whole.chars().enumerate() {
        if i > 0 && (whole.len() - i) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(c);
    }
    let sign = if n.is_sign_negative() { "-" } else { "" };
    format!("${sign}{grouped}.{cents}")
}

/// `Number(hours).toFixed(2)`.
fn hours(h: f64) -> String {
    crate::payslip::to_fixed(h, 2)
}

pub(crate) fn statement_email(s: &Statement) -> Email {
    let with_amounts = s.funding != "plan_managed";
    let aged = s.funding == "aged_care";
    let pending = if aged { "not yet charged" } else { "not yet invoiced" };
    let total_label = if aged { "Total charged" } else { "Total invoiced" };
    let total: f64 = s.rows.iter().map(|r| r.amount.unwrap_or(0.0)).sum();
    let cell = "padding:6px 8px;border-bottom:1px solid #ccc;text-align:left";
    let num = format!("{cell};text-align:right");
    let amount = |r: &Row| match r.amount {
        None => pending.to_string(),
        Some(a) => money(a),
    };
    let head = format!(
        "<tr><th style=\"{cell}\">Date</th><th style=\"{cell}\">Service</th><th style=\"{cell}\">Worker</th><th style=\"{num}\">Hours</th>{}</tr>",
        if with_amounts {
            format!("<th style=\"{num}\">Amount</th>")
        } else {
            String::new()
        }
    );
    let body: String = s
        .rows
        .iter()
        .map(|r| {
            format!(
                "<tr><td style=\"{cell}\">{}</td><td style=\"{cell}\">{}</td><td style=\"{cell}\">{}</td><td style=\"{num}\">{}</td>{}</tr>",
                esc(&r.date),
                esc(&r.service),
                esc(r.worker.as_deref().unwrap_or("")),
                hours(r.hours),
                if with_amounts { format!("<td style=\"{num}\">{}</td>", amount(r)) } else { String::new() }
            )
        })
        .collect();
    let foot = if with_amounts && !s.rows.is_empty() {
        format!(
            "<tr><td colspan=\"4\" style=\"{cell};font-weight:700\">{total_label}</td><td style=\"{num};font-weight:700\">{}</td></tr>",
            money(total)
        )
    } else {
        String::new()
    };
    let html = format!(
        "<div style=\"font-family:Arial,Helvetica,sans-serif;color:#201e1d;max-width:640px;margin:auto\">\n\
<h2 style=\"margin:0 0 4px\">{} statement</h2>\n\
<p style=\"margin:0 0 16px;color:#555;font-size:13px\">{} · {}</p>\n\
<table style=\"width:100%;border-collapse:collapse;font-size:12px\">{head}{body}{foot}</table>\n\
{}\n\
<p style=\"margin-top:16px;font-size:12px;color:#777\">You asked for this statement in the {} app. If you didn’t, tell {}.</p>\n\
</div>",
        esc(s.month_label),
        esc(s.person),
        esc(s.provider),
        if with_amounts {
            String::new()
        } else {
            "<p style=\"margin-top:16px;font-size:13px\">Invoices for these services go to your plan manager.</p>"
                .into()
        },
        esc(s.provider),
        esc(s.provider),
    );
    let mut text = vec![
        format!("{} statement — {} · {}", s.month_label, s.person, s.provider),
        String::new(),
    ];
    for r in s.rows {
        text.push(format!(
            "{}  {}{}  {} h{}",
            r.date,
            r.service,
            r.worker
                .as_deref()
                .filter(|w| !w.is_empty())
                .map(|w| format!(" ({w})"))
                .unwrap_or_default(),
            hours(r.hours),
            if with_amounts {
                format!("  {}", amount(r))
            } else {
                String::new()
            }
        ));
    }
    if with_amounts && !s.rows.is_empty() {
        text.push(String::new());
        text.push(format!("{total_label}: {}", money(total)));
    }
    if !with_amounts {
        text.push(String::new());
        text.push("Invoices for these services go to your plan manager.".into());
    }
    Email {
        subject: format!("{} — {} statement", s.provider, s.month_label),
        html,
        text: text.join("\n"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The TypeScript builder's own output for the same rows (`supabase/functions/_shared/statement-email.ts`).
    #[test]
    fn the_same_email_as_the_typescript_builder() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("../tests/fixtures/statement_golden.json")).unwrap();
        assert!(cases.len() >= 4);
        for case in &cases {
            let rows: Vec<Row> = case["rows"].as_array().unwrap().iter().map(Row::from_json).collect();
            let month = chrono::NaiveDate::parse_from_str(case["month"].as_str().unwrap(), "%Y-%m-%d").unwrap();
            let label = month.format("%B %Y").to_string();
            assert_eq!(label, case["monthLabel"].as_str().unwrap());
            let mail = statement_email(&Statement {
                rows: &rows,
                funding: case["funding"].as_str().unwrap(),
                month_label: &label,
                provider: case["provider"].as_str().unwrap(),
                person: case["person"].as_str().unwrap(),
            });
            let name = &case["name"];
            assert_eq!(mail.subject, case["subject"].as_str().unwrap(), "{name}");
            assert_eq!(mail.text, case["text"].as_str().unwrap(), "{name}");
            assert_eq!(mail.html, case["html"].as_str().unwrap(), "{name}");
        }
    }

    #[test]
    fn money_as_the_browser_writes_it() {
        assert_eq!(money(1234.5), "$1,234.50");
        assert_eq!(
            money(1.005),
            "$1.01",
            "rounded from its shortest decimal form, as toLocaleString does"
        );
        assert_eq!(money(0.125), "$0.13");
        assert_eq!(money(-12.345), "$-12.35");
        assert_eq!(money(999.995), "$1,000.00");
        assert_eq!(money(0.0), "$0.00");
    }
}
