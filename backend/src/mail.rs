//! Account emails: the confirmation link after sign-up and the password-reset link.
//!
//! An email is not sent from here. It is written to the same queue (`auth_emails`) and send log the platform's
//! email dispatcher already reads, in one transaction, so a message is either queued and logged or neither.

use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

const SITE_NAME: &str = "ProtectorCare";
/// The verified sending identity. Must match the dispatcher's (`send-transactional-email`).
const SENDER_DOMAIN: &str = "notify.prtcas.com.au";

#[derive(Clone, Copy)]
pub(crate) enum Kind {
    Signup,
    Recovery,
}

impl Kind {
    const fn label(self) -> &'static str {
        match self {
            Kind::Signup => "signup",
            Kind::Recovery => "recovery",
        }
    }
    const fn subject(self) -> &'static str {
        match self {
            Kind::Signup => "Confirm your email",
            Kind::Recovery => "Reset your password",
        }
    }
}

/// Text made safe to place inside HTML, in element content or a quoted attribute.
pub(crate) fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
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

/// The HTML and plain-text bodies of an account email. `link` is the one-time link.
fn compose(kind: Kind, to: &str, link: &str) -> (String, String) {
    let (heading, lead, button, footer) = match kind {
        Kind::Signup => (
            "Confirm your email",
            format!(
                "Thanks for signing up for {SITE_NAME}. Please confirm your email address ({}) by clicking the \
                 button below.",
                escape(to)
            ),
            "Verify Email",
            "If you didn't create an account, you can safely ignore this email.",
        ),
        Kind::Recovery => (
            "Reset your password",
            format!(
                "We received a request to reset your password for {SITE_NAME}. Click the button below to choose \
                 a new password."
            ),
            "Reset Password",
            "If you didn't request a password reset, you can safely ignore this email. Your password will not \
             be changed.",
        ),
    };
    let href = escape(link);
    let html = format!(
        "<!DOCTYPE html><html lang=\"en\" dir=\"ltr\"><head><meta charset=\"utf-8\"></head>\
         <body style=\"background-color:#ffffff;font-family:Arial,sans-serif\">\
         <div style=\"padding:20px 25px;max-width:560px\">\
         <h1 style=\"font-size:22px;font-weight:bold;color:#000000;margin:0 0 20px\">{heading}</h1>\
         <p style=\"font-size:14px;color:#55575d;line-height:1.5;margin:0 0 25px\">{lead}</p>\
         <a href=\"{href}\" style=\"background-color:#000000;color:#ffffff;font-size:14px;border-radius:8px;\
         padding:12px 20px;text-decoration:none;display:inline-block\">{button}</a>\
         <p style=\"font-size:12px;color:#999999;margin:30px 0 0\">{footer}</p>\
         </div></body></html>"
    );
    let lead_text = match kind {
        Kind::Signup => format!(
            "Thanks for signing up for {SITE_NAME}. Please confirm your email address ({to}) by opening this link:"
        ),
        Kind::Recovery => format!(
            "We received a request to reset your password for {SITE_NAME}. Open this link to choose a new password:"
        ),
    };
    let text = format!("{heading}\n\n{lead_text}\n\n{link}\n\n{footer}\n");
    (html, text)
}

/// Queue an account email for the dispatcher, as the service.
pub(crate) async fn enqueue(pool: &PgPool, kind: Kind, to: &str, link: &str) -> Result<(), sqlx::Error> {
    let (html, text) = compose(kind, to, link);
    let message_id = Uuid::new_v4().to_string();
    let payload = json!({
        "run_id": Uuid::new_v4(),
        "message_id": message_id,
        "to": to,
        "from": format!("{SITE_NAME} <noreply@{SENDER_DOMAIN}>"),
        "sender_domain": SENDER_DOMAIN,
        "subject": kind.subject(),
        "html": html,
        "text": text,
        "purpose": "transactional",
        "label": kind.label(),
        "queued_at": chrono::Utc::now(),
    });
    let mut tx = pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '5s', true), \
                set_config('lock_timeout', '3s', true)",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status) \
         values ($1, $2, $3, 'pending')",
    )
    .bind(&message_id)
    .bind(kind.label())
    .bind(to)
    .execute(&mut *tx)
    .await?;
    sqlx::query("select public.enqueue_email('auth_emails', $1)")
        .bind(payload)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_in_the_address_or_the_link_can_become_markup() {
        let (html, text) = compose(
            Kind::Signup,
            "a<b>\"@example.test",
            "https://app.example.test/auth/v1/verify?token=abc&type=signup&redirect_to=https%3A%2F%2Fx\"><script>",
        );
        assert!(!html.contains("<script>"), "{html}");
        assert!(!html.contains("<b>"), "{html}");
        assert!(html.contains("a&lt;b&gt;&quot;@example.test"));
        assert!(html.contains("token=abc&amp;type=signup"));
        // the plain-text body carries the link as it is
        assert!(text.contains("token=abc&type=signup"));
        let (html, _) = compose(Kind::Recovery, "a@example.test", "https://app.example.test/x");
        assert!(html.contains("Reset Password") && html.contains("href=\"https://app.example.test/x\""));
    }
}
