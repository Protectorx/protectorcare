//! `submit-demo-request`: the public "Book a demo" form, and the Pricing page's "Contact sales"
//! (`source: contact_sales`). Anonymous.
//!
//! Ported from `supabase/functions/submit-demo-request`. Same request (`{ name, email, phone, company, message,
//! source, plan_interest, turnstile_token }`) and refusals (`{ error, message }`, the form shows `message`). The
//! fields are checked as the form checks them, the Turnstile answer is verified (`net::verify_turnstile`, action
//! `demo_request`), the visitor's network is limited to 10 requests an hour, and the request is stored in
//! `demo_requests` as the service (nobody else may write that table). The schema's triggers on that table still
//! apply: a limit per email address, and the one that turns the request into a lead in the platform
//! organisation's CRM and notifies its operators (with no platform organisation the request is refused,
//! `routing_unavailable`, as before).
//!
//! Different from the edge function, on purpose:
//!
//! - The answer is `{ ok, id }`: the form reads only `id` (for the demo invitation it asks for next). The lead's id
//!   and how many operators were notified are no longer told to an anonymous caller.
//! - The network counted is the one the hosting layer reports (`net::ClientIp`, `CLIENT_IP_HEADER`), and for IPv6
//!   its /64; the edge function believed the first `X-Forwarded-For` entry the request carried, and counted each
//!   IPv6 address on its own. As in the edge function, only requests that pass the spam check count against the
//!   network's 10 an hour, so failed attempts cannot use it up for everyone behind a shared address. Attempts of
//!   any kind are counted too, at most 600 an hour from a network, before Cloudflare is asked, so no one network can
//!   make this service call Cloudflare without end (both answer 429 `rate_limited`). That allowance is generous so
//!   that a shared address is locked out only by someone sending hundreds of requests an hour, but it can be: the
//!   trade-off is the owner's to change.
//! - A name must have at least 2 characters once trimmed, as the database's own check (the trigger
//!   `enforce_demo_requests_rate_limit`) requires; the edge function let a 1-character name through to that check,
//!   whose refusal read "Please check your details". The refusal is the edge function's (`invalid_name`, "Full name
//!   is required.").
//! - The request must arrive within 10 seconds (408 `too_slow`) and be at most 32 KB (413 `payload_too_large`).
//! - A body that is JSON `null` or not an object is 400 `invalid_json` (`null` made the edge function fail with
//!   500); text with a NUL character is refused (it cannot be stored).
//! - As in `public-signup`, a Turnstile answer must name this form's action (the edge function accepted one that
//!   named no action).

use super::{FnError, SMALL_RECEIVE_LIMIT, Unread, receive};
use crate::AppState;
use crate::net::{ClientIp, verify_turnstile};
use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Map, Value, json};
use uuid::Uuid;

/// The form's fields are short: a request larger than this is not the form.
const MAX_BODY_BYTES: usize = 32 * 1024;
/// Requests that passed the spam check, from one network in an hour.
const REQUESTS_PER_NETWORK: i32 = 10;
/// Attempts of any kind from one network in an hour: each may make this service ask Cloudflare. Generous, since
/// failed attempts use it up for everyone behind a shared address.
const ATTEMPTS_PER_NETWORK: i32 = 600;
const HOUR: i32 = 3600;
/// The rate-limit names the two allowances are counted under.
const REQUEST_ENDPOINT: &str = "demo-request:ip";
const ATTEMPT_ENDPOINT: &str = "demo-request:ip-attempt";
const SOURCES: [&str; 2] = ["demo", "contact_sales"];
const PLANS: [&str; 4] = ["starter", "professional", "business", "enterprise"];

fn refuse(status: StatusCode, error: &str, message: &str) -> FnError {
    FnError::with_body(status, json!({ "error": error, "message": message }))
}

/// A string's length as the form (JavaScript) counts it.
fn length(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `^[^@\s]+@[^@\s]+\.[^@\s]+$`, the form's and the database's rule (and `submit-form`'s).
pub(super) fn email_ok(email: &str) -> bool {
    if email.chars().any(char::is_whitespace) {
        return false;
    }
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && !domain.contains('@')
        && domain
            .char_indices()
            .any(|(i, c)| c == '.' && i > 0 && i + 1 < domain.len())
}

/// `^[+\d\s\-()]+$`
fn phone_ok(phone: &str) -> bool {
    !phone.is_empty()
        && phone
            .chars()
            .all(|c| c.is_ascii_digit() || c.is_whitespace() || matches!(c, '+' | '-' | '(' | ')'))
}

/// The fields as they are stored.
#[derive(Debug, PartialEq, Eq)]
struct Request {
    name: String,
    email: String,
    phone: String,
    company: String,
    message: Option<String>,
    source: String,
    plan_interest: Option<String>,
}

/// The form's rules, in its order, with its messages.
fn check(body: &Map<String, Value>) -> Result<Request, FnError> {
    let text = |field: &str| body.get(field).and_then(Value::as_str).map_or("", str::trim);
    let bad = |error: &str, message: &str| refuse(StatusCode::BAD_REQUEST, error, message);
    let (name, email, phone) = (text("name"), text("email").to_lowercase(), text("phone"));
    let (company, message) = (text("company"), text("message"));
    if name.chars().count() < 2 || length(name) > 100 {
        return Err(bad("invalid_name", "Full name is required."));
    }
    if !email_ok(&email) || length(&email) > 255 {
        return Err(bad("invalid_email", "Please enter a valid email address."));
    }
    if !(6..=20).contains(&length(phone)) || !phone_ok(phone) {
        return Err(bad("invalid_phone", "Please enter a valid phone number."));
    }
    if company.is_empty() || length(company) > 100 {
        return Err(bad("invalid_company", "Company name is required."));
    }
    if length(message) > 1000 {
        return Err(bad("message_too_long", "Message is too long (1000 characters max)."));
    }
    let source = Some(text("source")).filter(|s| !s.is_empty()).unwrap_or("demo");
    if !SOURCES.contains(&source) {
        return Err(bad("invalid_source", "Please try again."));
    }
    let plan_interest = Some(text("plan_interest")).filter(|s| !s.is_empty());
    if plan_interest.is_some_and(|p| !PLANS.contains(&p)) {
        return Err(bad("invalid_plan", "Please try again."));
    }
    if [name, &email, company, message].iter().any(|s| s.contains('\0')) {
        return Err(bad("invalid_request", "Please check your details and try again."));
    }
    Ok(Request {
        name: name.into(),
        email,
        phone: phone.into(),
        company: company.into(),
        message: Some(message.to_string()).filter(|m| !m.is_empty()),
        source: source.into(),
        plan_interest: plan_interest.map(str::to_string),
    })
}

/// Count this request against one of the network's allowances (`endpoint`, `limit` an hour), or refuse it when
/// that is used up.
async fn count(state: &AppState, network: &str, endpoint: &str, limit: i32) -> Result<(), FnError> {
    let counted = async {
        let mut tx = state.pool.begin().await?;
        super::as_service(&mut tx).await?;
        let (ok,): (Option<bool>,) = sqlx::query_as("select public.check_rate_limit_window($1, $2, $3, $4)")
            .bind(network)
            .bind(endpoint)
            .bind(limit)
            .bind(HOUR)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(ok == Some(true))
    };
    match counted.await {
        Ok(true) => Ok(()),
        Ok(false) => Err(refuse(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "Too many requests from your network. Please try again later.",
        )),
        Err(e) => {
            tracing::error!(error = %e, endpoint, "submit-demo-request: rate limit unavailable");
            Err(refuse(
                StatusCode::SERVICE_UNAVAILABLE,
                "rate_limit_unavailable",
                "Please try again in a minute.",
            ))
        }
    }
}

/// `POST /functions/v1/submit-demo-request`.
pub(crate) async fn handle(State(state): State<AppState>, ip: ClientIp, body: Body) -> Result<Json<Value>, FnError> {
    let invalid_json = || FnError::new(StatusCode::BAD_REQUEST, "invalid_json", None);
    let body = match receive(body, MAX_BODY_BYTES, SMALL_RECEIVE_LIMIT).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => return Err(FnError::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", None)),
        Err(Unread::TooSlow) => return Err(refuse(StatusCode::REQUEST_TIMEOUT, "too_slow", "Please try again.")),
    };
    let Ok(Value::Object(body)) = serde_json::from_slice::<Value>(&body) else {
        return Err(invalid_json());
    };
    let request = check(&body)?;

    // Every attempt counts, loosely, before Cloudflare is asked; only one that passes counts against the
    // network's allowance, so attempts that solved nothing cannot use it up.
    count(&state, &ip.bucket, ATTEMPT_ENDPOINT, ATTEMPTS_PER_NETWORK).await?;
    verify_turnstile(&state, body.get("turnstile_token"), &ip.address, "demo_request").await?;
    count(&state, &ip.bucket, REQUEST_ENDPOINT, REQUESTS_PER_NETWORK).await?;

    let save_failed = || {
        refuse(
            StatusCode::INTERNAL_SERVER_ERROR,
            "save_failed",
            "We couldn't save your request. Please try again.",
        )
    };
    let mut tx = state.pool.begin().await.map_err(|e| {
        tracing::error!(error = %e, "submit-demo-request: no transaction");
        save_failed()
    })?;
    super::as_service(&mut tx).await.map_err(|e| {
        tracing::error!(error = %e, "submit-demo-request: no transaction");
        save_failed()
    })?;
    let stored: Result<(Uuid, Option<Uuid>, Option<i32>), sqlx::Error> = sqlx::query_as(
        "insert into public.demo_requests (name, email, phone, company, message, source, plan_interest) \
         values ($1, $2, $3, $4, $5, $6, $7) returning id, lead_id, notified_admins",
    )
    .bind(&request.name)
    .bind(&request.email)
    .bind(&request.phone)
    .bind(&request.company)
    .bind(&request.message)
    .bind(&request.source)
    .bind(&request.plan_interest)
    .fetch_one(&mut *tx)
    .await;
    let (id, lead, notified) = match stored {
        Ok(row) => row,
        Err(e) => {
            let database = e.as_database_error();
            let code = database.and_then(|d| d.code()).map(|c| c.to_string());
            let text = database.map(|d| d.message().to_string()).unwrap_or_default();
            // the per-address check (enforce_demo_requests_rate_limit) refuses with 22000 and a reason
            if code.as_deref() == Some("22000") {
                return Err(if text.to_lowercase().contains("too many") {
                    refuse(
                        StatusCode::TOO_MANY_REQUESTS,
                        "rate_limited",
                        "We've already received several requests for this email. We'll be in touch.",
                    )
                } else {
                    refuse(
                        StatusCode::BAD_REQUEST,
                        "invalid_request",
                        "Please check your details and try again.",
                    )
                });
            }
            if text.contains("no_platform_tenant") {
                tracing::error!("submit-demo-request: no platform organisation is flagged; the enquiry is not stored");
                return Err(refuse(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "routing_unavailable",
                    "We couldn't pass your request to our team. Please try again later or use the Contact page.",
                ));
            }
            tracing::error!(error = %e, "submit-demo-request: insert failed");
            return Err(save_failed());
        }
    };
    tx.commit().await.map_err(|e| {
        tracing::error!(error = %e, "submit-demo-request: not committed");
        save_failed()
    })?;
    let Some(lead) = lead else {
        // the trigger always sets the lead or fails the insert: without one the routing did not run
        tracing::error!(%id, "submit-demo-request: stored without a lead");
        return Err(refuse(
            StatusCode::INTERNAL_SERVER_ERROR,
            "routing_failed",
            "We saved your request but couldn't pass it to our team. Please use the Contact page.",
        ));
    };
    if notified.unwrap_or(0) == 0 {
        tracing::warn!(%lead, "submit-demo-request: lead created but no operator to notify");
    }
    Ok(Json(json!({ "ok": true, "id": id })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form() -> Map<String, Value> {
        let Value::Object(m) = json!({
            "name": "  Ada Lovelace ", "email": " Ada@Example.COM ", "phone": "+61 (2) 9999-0000",
            "company": "Analytical Engines", "message": "", "turnstile_token": "t",
        }) else {
            unreachable!()
        };
        m
    }

    fn error_of(change: &[(&str, Value)]) -> String {
        let mut f = form();
        for (k, v) in change {
            f.insert(k.to_string(), v.clone());
        }
        let e = check(&f).unwrap_err();
        format!("{e:?}")
    }

    #[test]
    fn the_form_is_stored_trimmed_with_the_email_in_lower_case() {
        assert_eq!(
            check(&form()).unwrap(),
            Request {
                name: "Ada Lovelace".into(),
                email: "ada@example.com".into(),
                phone: "+61 (2) 9999-0000".into(),
                company: "Analytical Engines".into(),
                message: None,
                source: "demo".into(),
                plan_interest: None,
            }
        );
        let mut f = form();
        f.insert("source".into(), json!("contact_sales"));
        f.insert("plan_interest".into(), json!("enterprise"));
        f.insert("message".into(), json!(" hi "));
        let r = check(&f).unwrap();
        assert_eq!(
            (r.source.as_str(), r.plan_interest.as_deref(), r.message.as_deref()),
            ("contact_sales", Some("enterprise"), Some("hi"))
        );
    }

    #[test]
    fn each_rule_has_its_refusal() {
        for (change, code) in [
            (vec![("name", json!(" A "))], "invalid_name"),
            (vec![("name", json!(""))], "invalid_name"),
            (vec![("name", json!(7))], "invalid_name"),
            (vec![("name", json!("n".repeat(101)))], "invalid_name"),
            (vec![("email", json!("no-at.example.com"))], "invalid_email"),
            (vec![("email", json!("@example.com"))], "invalid_email"),
            (vec![("email", json!("a@b"))], "invalid_email"),
            (vec![("email", json!("a@.b"))], "invalid_email"),
            (vec![("email", json!("a@b."))], "invalid_email"),
            (vec![("email", json!("a b@c.d"))], "invalid_email"),
            (vec![("email", json!("a@b@c.d"))], "invalid_email"),
            (
                // 256 characters
                vec![("email", json!(format!("{}@x.io", "a".repeat(251))))],
                "invalid_email",
            ),
            (vec![("phone", json!("12345"))], "invalid_phone"),
            (vec![("phone", json!("1".repeat(21)))], "invalid_phone"),
            (vec![("phone", json!("0400 abc 000"))], "invalid_phone"),
            (vec![("company", json!(" "))], "invalid_company"),
            (vec![("message", json!("m".repeat(1001)))], "message_too_long"),
            (vec![("source", json!("other"))], "invalid_source"),
            (vec![("plan_interest", json!("free"))], "invalid_plan"),
            (vec![("company", json!("Nul\0Co"))], "invalid_request"),
        ] {
            let got = error_of(&change);
            assert!(got.contains(&format!("\"{code}\"")), "{change:?}: {got}");
        }
        // two characters is enough; the email's form and length are as the database checks them
        assert!(
            check(&{
                let mut f = form();
                f.insert("name".into(), json!(" Al "));
                f
            })
            .is_ok()
        );
        assert!(email_ok("a@b.co") && email_ok("first.last+tag@sub.example.org") && email_ok("a@b..c"));
        let mut f = form();
        f.insert("email".into(), json!(format!("{}@x.io", "a".repeat(250))));
        assert!(check(&f).is_ok(), "255 characters is allowed");
    }
}
