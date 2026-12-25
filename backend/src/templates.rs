//! The transactional email templates the app sends by name through `send-transactional-email`.
//!
//! Ported from `supabase/functions/_shared/transactional-email-templates` (React Email). Same words, same look;
//! the HTML is written out here rather than rendered by React, so it is not byte for byte what React produced.
//! Everything that came from a request is escaped.
//!
//! `TEMPLATES` are the ones `send-transactional-email` sends by name: the demo invitation (the public demo form), a
//! staff member's plain message (Send Email), and the invoice notification (the invoice automation). The others in
//! the registry (subcontractor-worker invitations, the compliance purchase receipt, the trial-ending notice) are
//! sent only by edge functions that are not ported; each comes with its sender.
//!
//! Also here, but not in `TEMPLATES` (so `send-transactional-email` cannot send them by name): the worker app
//! invitation (`worker_mobile_invite`), sent only by `worker-mobile-issue-invite`, in-process, since it carries a
//! sign-in link; the family portal access email (`family_access`), which carries an access token and a link only
//! the service builds; and the compliance buyer's access code (`compliance_access_code`), sent only by
//! `compliance-verify-email`, in-process, since the code it carries signs the buyer in.

use crate::payslip::{escape_html as esc, to_fixed};
use serde_json::{Value, json};

pub(crate) struct Rendered {
    pub subject: String,
    pub html: String,
    pub text: String,
}

pub(crate) struct Template {
    pub name: &'static str,
    pub display_name: &'static str,
    /// Anyone may ask for it to be sent; every other template needs a signed-in member of staff.
    pub public: bool,
    pub render: fn(&Value) -> Rendered,
    pub preview: fn() -> Value,
}

pub(crate) const TEMPLATES: [Template; 3] = [
    Template {
        name: "invoice-notification",
        display_name: "Invoice notification",
        public: false,
        render: invoice_notification,
        preview: || {
            json!({ "clientName": "Jane Smith", "invoiceNumber": "INV-0042", "total": 1250.0, "dueDate": "15 Jan 2026",
                    "companyName": "Acme Services", "companyEmail": "billing@acme.com", "companyPhone": "0400 000 000",
                    "currencySymbol": "$" })
        },
    },
    Template {
        name: "demo-invitation",
        display_name: "Demo invitation",
        public: true,
        render: demo_invitation,
        preview: || json!({ "signup_url": "https://app.example.test/signup?demo=1" }),
    },
    Template {
        name: "staff-message",
        display_name: "Staff message (plain text)",
        public: false,
        render: staff_message,
        preview: || {
            json!({ "subject": "Your support schedule next week",
                    "body": "Hi Jane,\n\nYour Tuesday visit moves to 10am next week.\n\nThanks",
                    "organisation": "Acme Care" })
        },
    },
];

pub(crate) fn find(name: &str) -> Option<&'static Template> {
    TEMPLATES.iter().find(|t| t.name == name)
}

/// A text field of the template's data: a string as it is, a number as JavaScript writes it, anything else
/// nothing. Capped at 100 characters, so a field holds a name, a number or a date and not a message.
fn field(data: &Value, key: &str) -> String {
    let text = match data.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => crate::payslip::js_number(n.as_f64().unwrap_or(0.0)),
        _ => String::new(),
    };
    text.chars().take(100).collect()
}

/// One whole message: the hidden preview line, the page, and a container of the given padding.
fn page(preview: &str, padding: &str, content: &str) -> String {
    format!(
        "<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\" \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\">\
<html lang=\"en\" dir=\"ltr\"><head><meta content=\"text/html; charset=UTF-8\" http-equiv=\"Content-Type\"/></head>\
<div style=\"display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0\">{}</div>\
<body style=\"background-color:#ffffff;font-family:'Archivo', Arial, sans-serif\">\
<table align=\"center\" width=\"100%\" role=\"presentation\" cellspacing=\"0\" cellpadding=\"0\" border=\"0\" \
style=\"max-width:560px;padding:{padding};margin:0 auto\"><tbody><tr style=\"width:100%\"><td>{content}</td></tr></tbody></table>\
</body></html>",
        esc(preview)
    )
}

fn p(style: &str, inner: &str) -> String {
    format!("<p style=\"{style}\">{inner}</p>")
}

// ---- demo-invitation ----------------------------------------------------------------------------------------------

const SITE_NAME: &str = "Protector Care";

/// Sent to someone who asked for a demo on the public form, so it carries nothing they typed: putting the
/// submitted name or company in it would let anyone put words (and links) into the platform's mail. Its one
/// field, `signup_url`, is set by the service from SITE_URL: the app's sign-up page, never the marketing site
/// (board task CFG2).
fn demo_invitation(data: &Value) -> Rendered {
    let text_style = "font-size:15px;color:hsl(220, 10%, 46%);line-height:1.6;margin:0 0 20px";
    let footer = "font-size:13px;color:#999999;margin:0 0 4px";
    let signup_url = data["signup_url"].as_str().unwrap_or_default();
    let link = esc(signup_url);
    let content = [
        format!(
            "<table align=\"center\" width=\"100%\" role=\"presentation\" style=\"text-align:center;margin-bottom:24px\"><tbody><tr><td>\
<h1 style=\"font-size:24px;font-weight:700;color:#ec3013;margin:0\">{SITE_NAME}</h1></td></tr></tbody></table>"
        ),
        "<h2 style=\"font-size:20px;font-weight:600;color:hsl(220, 25%, 10%);margin:0 0 16px\">Welcome!</h2>".into(),
        p(text_style, &format!("Thanks for requesting a demo. Your demo account is ready — explore how {SITE_NAME} automates NDIS billing, compliance, and daily operations.")),
        format!(
            "<table align=\"center\" width=\"100%\" role=\"presentation\" style=\"text-align:center;margin:28px 0\"><tbody><tr><td>\
<a href=\"{link}\" style=\"background-color:#ec3013;color:#ffffff;font-size:15px;font-weight:600;padding:12px 32px;border-radius:0;text-decoration:none;display:inline-block\" target=\"_blank\">Start Your Demo (pre-filled with sample data)</a>\
</td></tr></tbody></table>"
        ),
        p(text_style, "Your demo includes access to all core modules: client management, shift rostering, NDIS claims, compliance tracking, and more."),
        "<hr style=\"width:100%;border:none;border-top:1px solid #e5e7eb;margin:24px 0\"/>".into(),
        p(footer, "Questions? Reply to this email — our team is here to help."),
        p(footer, &format!("The {SITE_NAME} Team")),
    ]
    .concat();
    let text = format!(
        "{SITE_NAME}\n\nWelcome!\n\nThanks for requesting a demo. Your demo account is ready — explore how {SITE_NAME} automates NDIS billing, compliance, and daily operations.\n\n\
Start Your Demo (pre-filled with sample data) [{signup_url}]\n\n\
Your demo includes access to all core modules: client management, shift rostering, NDIS claims, compliance tracking, and more.\n\n\
Questions? Reply to this email — our team is here to help.\n\nThe {SITE_NAME} Team"
    );
    Rendered {
        subject: "Your ProtectorCare demo is ready".into(),
        html: page(
            "Your ProtectorCare demo is ready — log in and explore",
            "20px 25px",
            &content,
        ),
        text,
    }
}

// ---- staff-message ------------------------------------------------------------------------------------------------

const MAX_BODY: usize = 10_000;

/// A plain message typed by a member of staff. The organisation it is from is set by the service from the
/// sender's own organisation, never taken from the request. Line breaks are kept.
fn staff_message(data: &Value) -> Rendered {
    let organisation = Some(field(data, "organisation"))
        .filter(|o| !o.is_empty())
        .unwrap_or_else(|| "ProtectorCare".into());
    let typed_subject: String = match data.get("subject") {
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    };
    let subject_line: String = typed_subject
        .split(['\r', '\n'])
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .chars()
        .take(200)
        .collect();
    let subject = if subject_line.is_empty() {
        format!("A message from {organisation}")
    } else {
        subject_line
    };
    let body: String = match data.get("body") {
        Some(Value::String(s)) => s.chars().take(MAX_BODY).collect(),
        _ => String::new(),
    };
    let lines: Vec<&str> = body.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let text_style = "font-size:15px;color:#374151;line-height:1.6;margin:0 0 4px";
    let spacer = "font-size:15px;line-height:1.6;margin:0 0 4px";
    let mut content = format!(
        "<table align=\"center\" width=\"100%\" role=\"presentation\" style=\"border-bottom:3px solid #ec3013;padding-bottom:16px;margin-bottom:24px\"><tbody><tr><td>\
<h1 style=\"font-size:22px;font-weight:600;color:#1a1a2e;margin:0\">{}</h1></td></tr></tbody></table>",
        esc(&organisation)
    );
    for line in &lines {
        let style = if line.trim().is_empty() { spacer } else { text_style };
        let shown = if line.is_empty() {
            "\u{a0}".to_string()
        } else {
            esc(line)
        };
        content.push_str(&p(style, &shown));
    }
    let sign_off = format!(
        "Sent by {organisation} through ProtectorCare. Reply to {organisation} directly if you have questions."
    );
    content.push_str(&p("font-size:12px;color:#94a3b8;margin:28px 0 0", &esc(&sign_off)));
    let preview = if typed_subject.is_empty() {
        format!("A message from {organisation}")
    } else {
        typed_subject
    };
    Rendered {
        subject,
        html: page(&preview, "32px 28px", &content),
        text: format!("{organisation}\n\n{}\n\n{sign_off}", lines.join("\n")),
    }
}

// ---- family portal access (send-family-access) --------------------------------------------------------------------

pub(crate) struct FamilyAccess<'a> {
    /// The organisation's name ("ProtectorCare" when it has none).
    pub organisation: &'a str,
    /// The family contact's name.
    pub name: &'a str,
    /// The participant's name ("your family member" when the record has none).
    pub participant: &'a str,
    pub link: &'a str,
    pub token: &'a str,
}

/// A family contact's link and access code to the Family Portal. The same words and markup as the edge function
/// `send-family-access` sent; every value is escaped.
pub(crate) fn family_access(a: &FamilyAccess) -> Rendered {
    let organisation = esc(a.organisation);
    let html = [
        "<div style=\"font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;max-width:520px;margin:auto\">".to_string(),
        format!("<h2 style=\"color:#ec3013\">{organisation} — Family Portal access</h2>"),
        format!("<p>Hi {},</p>", esc(a.name)),
        format!(
            "<p>You now have read-only access to {}'s care information — shift schedule, care notes, and updates.</p>",
            esc(a.participant)
        ),
        format!(
            "<p><a href=\"{}\" style=\"display:inline-block;background:#ec3013;color:#fff;padding:10px 18px;border-radius:0;text-decoration:none;font-weight:600\">Open the Family Portal</a></p>",
            esc(a.link)
        ),
        format!(
            "<p style=\"font-size:12px;color:#6b7280\">If the button doesn't work, paste this access code in the portal:<br><code style=\"font-size:12px\">{}</code></p>",
            esc(a.token)
        ),
        format!(
            "<p style=\"font-size:12px;color:#9ca3af\">Access is read-only and can be revoked at any time by {organisation}.</p>"
        ),
        "</div>".to_string(),
    ]
    .concat();
    Rendered {
        subject: format!("Your {} Family Portal access", a.organisation),
        html,
        text: format!(
            "Open the Family Portal: {}\n\nOr paste this access code: {}",
            a.link, a.token
        ),
    }
}

// ---- worker-mobile-invite -----------------------------------------------------------------------------------------

/// A name for one line of an email: control characters (line breaks included) made spaces, trimmed, at most 100
/// characters.
fn one_line(text: &str) -> String {
    text.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .chars()
        .take(100)
        .collect()
}

/// A worker's invitation to set up the phone app. The names are staff-entered (the employee record and the
/// organisation), so they are escaped; the link is the service's own.
pub(crate) fn worker_mobile_invite(employee_name: &str, organisation: &str, setup_url: &str) -> Rendered {
    const SITE: &str = "ProtectorCare";
    let name = one_line(employee_name);
    // the first word of the name, as the edge function took it
    let first = name.split(' ').next().unwrap_or_default().to_string();
    let organisation = one_line(organisation);
    let greeting = if first.is_empty() {
        "Hi,".to_string()
    } else {
        format!("Hi {first},")
    };
    let at = if organisation.is_empty() {
        String::new()
    } else {
        format!(" at {organisation}")
    };
    let intro = format!(
        "Your manager{at} has set up mobile access for you on {SITE} — the platform we use to manage shifts, clock in/out, and write progress notes."
    );
    let tap = "Tap the button below on your phone to set up your 4-digit PIN:";
    let text_style = "font-size:15px;color:#334155;line-height:1.6;margin:0 0 16px";
    let footer = "font-size:12px;color:#94a3b8;margin:4px 0";
    let html = format!(
        "<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\" \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\">\
<html lang=\"en\" dir=\"ltr\"><head><meta content=\"text/html; charset=UTF-8\" http-equiv=\"Content-Type\"/></head>\
<div style=\"display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0\">Set up your {SITE} mobile access</div>\
<body style=\"background-color:#ffffff;font-family:Arial, sans-serif\">\
<table align=\"center\" width=\"100%\" role=\"presentation\" cellspacing=\"0\" cellpadding=\"0\" border=\"0\" \
style=\"max-width:560px;padding:20px 25px;margin:0 auto\"><tbody><tr style=\"width:100%\"><td>\
<table align=\"center\" width=\"100%\" role=\"presentation\" style=\"padding:12px 0 24px\"><tbody><tr><td>\
<h1 style=\"font-size:20px;font-weight:bold;color:#0f172a;margin:0\">{SITE}</h1></td></tr></tbody></table>\
<h2 style=\"font-size:22px;font-weight:bold;color:#0f172a;margin:0 0 16px\">{}</h2>{}{}\
<table align=\"center\" width=\"100%\" role=\"presentation\" style=\"text-align:center;margin:28px 0\"><tbody><tr><td>\
<a href=\"{}\" style=\"background-color:#ec3013;color:#ffffff;padding:14px 28px;border-radius:0;font-size:15px;font-weight:bold;text-decoration:none;display:inline-block\" target=\"_blank\">Set up mobile access</a>\
</td></tr></tbody></table>{}\
<hr style=\"width:100%;border:none;border-top:1px solid #e2e8f0;margin:32px 0 16px\"/>{}{}\
</td></tr></tbody></table></body></html>",
        esc(&greeting),
        p(text_style, &esc(&intro)),
        p(text_style, tap),
        esc(setup_url),
        p(
            "font-size:13px;color:#64748b;line-height:1.5;margin:16px 0 0",
            "This link will expire in 7 days. If you don&#39;t recognise this email, you can ignore it safely."
        ),
        p(footer, &format!("— The {SITE} team")),
        p(footer, "hello@prtcas.com.au"),
    );
    let text = format!(
        "{SITE}\n\n{greeting}\n\n{intro}\n\n{tap}\n\nSet up mobile access [{setup_url}]\n\n\
This link will expire in 7 days. If you don't recognise this email, you can ignore it safely.\n\n\
— The {SITE} team\nhello@prtcas.com.au"
    );
    let subject = if name.is_empty() {
        format!("Set up your {SITE} mobile access")
    } else {
        format!("Set up your {SITE} mobile access — {name}")
    };
    Rendered { subject, html, text }
}

// ---- compliance-access-code ---------------------------------------------------------------------------------------

/// A compliance-template buyer's one-time access code (`compliance-verify-email`). The words are the edge
/// template's (`compliance-access-code.tsx`); the code and the minutes are the service's own, and escaped all the
/// same.
pub(crate) fn compliance_access_code(code: &str, ttl_minutes: i64) -> Rendered {
    const SITE: &str = "ProtectorCare";
    let intro = format!(
        "Enter this code to access your {SITE} compliance documents. It expires in {ttl_minutes} minutes and can be used once."
    );
    let ignore = "If you didn't request this, you can safely ignore this email — no one can access your documents without the code.";
    let html = format!(
        "<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\" \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\">\
<html lang=\"en\" dir=\"ltr\"><head><meta content=\"text/html; charset=UTF-8\" http-equiv=\"Content-Type\"/></head>\
<div style=\"display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0\">Your {SITE} access code</div>\
<body style=\"background-color:#ffffff;font-family:Arial, sans-serif\">\
<table align=\"center\" width=\"100%\" role=\"presentation\" cellspacing=\"0\" cellpadding=\"0\" border=\"0\" \
style=\"max-width:560px;padding:24px 28px;margin:0 auto\"><tbody><tr style=\"width:100%\"><td>\
<h1 style=\"font-size:22px;font-weight:bold;color:#201e1d;margin:0 0 16px\">Your access code</h1>{}\
<table align=\"center\" width=\"100%\" role=\"presentation\" style=\"text-align:center;margin:28px 0\"><tbody><tr><td>{}</td></tr></tbody></table>\
{}{}</td></tr></tbody></table></body></html>",
        p(
            "font-size:14px;color:#333;line-height:1.5;margin:0 0 16px",
            &esc(&intro)
        ),
        p(
            "font-size:34px;font-weight:bold;letter-spacing:8px;color:#201e1d;font-family:monospace;margin:0",
            &esc(code)
        ),
        p(
            "font-size:13px;color:#777;line-height:1.5;margin:20px 0 0",
            &esc(ignore)
        ),
        p(
            "font-size:12px;color:#999;margin:32px 0 0",
            &format!("— The {SITE} team")
        ),
    );
    let text = format!("Your access code\n\n{intro}\n\n{code}\n\n{ignore}\n\n— The {SITE} team");
    Rendered {
        subject: "Your access code".into(),
        html,
        text,
    }
}

// ---- invoice-notification -----------------------------------------------------------------------------------------

const DEFAULT_COMPANY: &str = "Unified Business Hub";

/// A new invoice is ready. The organisation's name and contact details are set by the service from the sender's
/// own organisation; the rest (who it is for, the number, amount and due date) comes from the request.
fn invoice_notification(data: &Value) -> Rendered {
    let company = Some(field(data, "companyName"))
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| DEFAULT_COMPANY.into());
    let number = field(data, "invoiceNumber");
    let client = Some(field(data, "clientName"))
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| "there".into());
    let symbol = match data.get("currencySymbol") {
        Some(Value::String(s)) if !s.is_empty() => s.chars().take(5).collect(),
        _ => "$".to_string(),
    };
    let total = match data.get("total") {
        Some(Value::Number(n)) => to_fixed(n.as_f64().unwrap_or(0.0), 2),
        Some(Value::String(s)) if !s.is_empty() => s.chars().take(50).collect(),
        _ => "0.00".into(),
    };
    let due = Some(field(data, "dueDate"))
        .filter(|d| !d.is_empty())
        .unwrap_or_else(|| "On receipt".into());
    let email = field(data, "companyEmail");
    let phone = field(data, "companyPhone");
    let contact = format!(
        "{}{}",
        if email.is_empty() {
            String::new()
        } else {
            format!(" at {email}")
        },
        if phone.is_empty() {
            String::new()
        } else {
            format!(" or call {phone}")
        }
    );
    let text_style = "font-size:15px;color:#374151;line-height:1.6;margin:0 0 16px";
    let row = "font-size:15px;color:#1a1a2e;line-height:1.8;margin:0";
    let shown_number = if number.is_empty() {
        "—".to_string()
    } else {
        number.clone()
    };
    let content = [
        "<table align=\"center\" width=\"100%\" role=\"presentation\" style=\"border-bottom:3px solid #ec3013;padding-bottom:16px;margin-bottom:24px\"><tbody><tr><td>\
<h1 style=\"font-size:24px;font-weight:600;color:#1a1a2e;margin:0\">Invoice Ready</h1></td></tr></tbody></table>"
            .to_string(),
        p(text_style, &format!("Hi {},", esc(&client))),
        p(text_style, "A new invoice has been issued for your account. Please find the details below:"),
        format!(
            "<table align=\"center\" width=\"100%\" role=\"presentation\" style=\"background-color:#f8fafb;border:1px solid #e5e7eb;border-radius:0;padding:20px 24px;margin:20px 0 24px\"><tbody><tr><td>{}{}{}</td></tr></tbody></table>",
            p(row, &format!("<strong>Invoice Number:</strong> {}", esc(&shown_number))),
            p(row, &format!("<strong>Amount Due:</strong> {}{}", esc(&symbol), esc(&total))),
            p(row, &format!("<strong>Due Date:</strong> {}", esc(&due))),
        ),
        p(text_style, &format!("If you have any questions regarding this invoice, please don&#39;t hesitate to contact us{}.", esc(&contact))),
        p("font-size:14px;color:#64748b;margin:24px 0 4px", "Thank you for your business."),
        p("font-size:13px;color:#94a3b8;margin:0", &format!("— The {} Team", esc(&company))),
    ]
    .concat();
    let text = format!(
        "Invoice Ready\n\nHi {client},\n\nA new invoice has been issued for your account. Please find the details below:\n\n\
Invoice Number: {shown_number}\nAmount Due: {symbol}{total}\nDue Date: {due}\n\n\
If you have any questions regarding this invoice, please don't hesitate to contact us{contact}.\n\n\
Thank you for your business.\n\n— The {company} Team"
    );
    Rendered {
        subject: format!("Invoice {number} from {company}"),
        html: page(&format!("Invoice {number} from {company}"), "32px 28px", &content),
        text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_family_access_email_escapes_what_it_is_given() {
        let r = family_access(&FamilyAccess {
            organisation: "Harbour & Co",
            name: "<b>Dana</b>",
            participant: "Sarah \"Sal\"",
            link: "https://app.example.test/family-portal?token=a&b",
            token: "a&b",
        });
        assert_eq!(r.subject, "Your Harbour & Co Family Portal access");
        assert_eq!(
            r.text,
            "Open the Family Portal: https://app.example.test/family-portal?token=a&b\n\nOr paste this access code: a&b"
        );
        assert!(
            r.html
                .contains("<h2 style=\"color:#ec3013\">Harbour &amp; Co — Family Portal access</h2>")
        );
        assert!(r.html.contains("<p>Hi &lt;b&gt;Dana&lt;/b&gt;,</p>"));
        assert!(r.html.contains("access to Sarah &quot;Sal&quot;'s care information"));
        assert!(
            r.html
                .contains("href=\"https://app.example.test/family-portal?token=a&amp;b\"")
        );
        assert!(r.html.contains("<code style=\"font-size:12px\">a&amp;b</code>"));
        assert!(!r.html.contains("<b>"));
        assert!(!r.html.contains("a&b"));
    }

    #[test]
    fn the_worker_invite_escapes_what_staff_typed_and_keeps_the_subject_one_line() {
        let r = worker_mobile_invite(
            "<b>Jamie</b> \"Smith\"\r\nBcc: x@evil.example",
            "Sunrise & <Co>",
            "https://app.example.test/m/setup/abc_DEF-123",
        );
        assert_eq!(
            r.subject,
            "Set up your ProtectorCare mobile access — <b>Jamie</b> \"Smith\"  Bcc: x@evil.example"
        );
        assert!(!r.subject.contains(['\r', '\n']));
        assert!(r.html.contains("Hi &lt;b&gt;Jamie&lt;/b&gt;,"), "{}", r.html);
        assert!(
            r.html
                .contains("Your manager at Sunrise &amp; &lt;Co&gt; has set up mobile access")
        );
        assert!(r.html.contains("href=\"https://app.example.test/m/setup/abc_DEF-123\""));
        assert!(!r.html.contains("<b>") && !r.html.contains("<Co>"));
        assert!(r.text.contains("Hi <b>Jamie</b>,\n"));
        assert!(
            r.text
                .contains("Set up mobile access [https://app.example.test/m/setup/abc_DEF-123]")
        );
        assert!(r.text.contains(
            "Your manager at Sunrise & <Co> has set up mobile access for you on ProtectorCare — the platform"
        ));
    }

    #[test]
    fn the_compliance_access_code_has_the_edge_template_s_words_and_is_not_sent_by_name() {
        let r = compliance_access_code("042137", 10);
        assert_eq!(r.subject, "Your access code");
        assert!(r.html.contains(">Your ProtectorCare access code</div>"));
        assert!(r.html.contains(">Your access code</h1>"));
        assert!(r.html.contains(
            "Enter this code to access your ProtectorCare compliance documents. It expires in 10 minutes and can be used once."
        ));
        assert!(r.html.contains("font-family:monospace;margin:0\">042137</p>"));
        assert!(
            r.html
                .contains("If you didn&#39;t request this, you can safely ignore this email")
        );
        assert!(r.text.contains("\n\n042137\n\n"));
        // whatever it is given is escaped
        assert!(
            compliance_access_code("<b>1</b>", 10)
                .html
                .contains("&lt;b&gt;1&lt;/b&gt;")
        );
        // only compliance-verify-email sends it
        assert!(find("compliance-access-code").is_none());
    }

    #[test]
    fn the_worker_invite_without_names() {
        let r = worker_mobile_invite("  ", "", "https://app.example.test/m/setup/t");
        assert_eq!(r.subject, "Set up your ProtectorCare mobile access");
        assert!(r.html.contains(">Hi,</h2>"));
        assert!(
            r.html
                .contains("Your manager has set up mobile access for you on ProtectorCare")
        );
        assert!(r.text.starts_with("ProtectorCare\n\nHi,\n\nYour manager has set up"));
        // a long name is cut, not carried whole
        let long = worker_mobile_invite(&"a".repeat(500), &"b".repeat(500), "https://x.test/m/setup/t");
        assert!(long.subject.len() < 160 && long.html.len() < 6000);
    }
}
