//! `send-transactional-email` (queue one of the app's templated emails) and `preview-transactional-email` (every
//! template rendered with sample data, for checking how they look).
//!
//! Ported from the edge functions of the same names; the templates are `crate::templates`. Same requests and
//! answers, except as listed.
//!
//! Who may send what:
//!
//! - The demo invitation is the one template anyone may ask for: it can only answer a demo request recorded in the
//!   last 30 minutes, goes to that request's address, carries nothing the requester typed, and is limited per
//!   network (5 an hour) and per address (3 a day).
//! - Every other template needs a signed-in member of staff (`platform_admin`, `company_admin`, `manager`) with
//!   a live session.
//! - A staff member's plain message (`staff-message`) is limited to 30 an hour per person and 200 a day per
//!   organisation, and names the sender's own organisation, never one from the request.
//!
//! Different from the edge function, on purpose:
//!
//! - Only the templates something on this stack sends can be sent (see `templates`). The edge function let any
//!   member of staff send any template, including worker invitations and compliance access codes, to any
//!   address with any content.
//! - In the invoice notification, the organisation's name, email and phone are the sender's own (its invoice
//!   settings, or its name), never taken from the request: a member of staff cannot send an invoice notice in
//!   another business's name or point its "contact us" at another address.
//! - The network a demo request is counted under is the one the hosting layer reports (`CLIENT_IP_HEADER`), as
//!   for every other limit here. The edge function believed whatever `X-Forwarded-For` the request carried.
//! - There is no service caller. The edge functions that sent invitations, access codes, purchase receipts and
//!   trial notices with the service's key queue their own email in-process once ported (`compliance-verify-email`
//!   does, for its access codes), with templates this function does not send by name.
//! - Unsubscribe tokens are left to the email dispatcher, which makes one for any message that has none.
//! - An organisation's email to one of its own clients whose contact preference rules out email (phone or SMS;
//!   `public.client_contact_withheld`) is not queued: the answer is `success: false`, `reason: "contact_preference"`.
//! - A message with the same idempotency key that is still on its way is reported (`replayed`, `queued`) instead
//!   of being queued again; the edge function only recognised one already sent. The check, the suppression check
//!   and the queueing are one transaction under a lock on the key, so two requests with one key cannot both
//!   queue a message.

use super::{FnError, has_any_role, service_transaction};
use crate::net::ClientIp;
use crate::templates::{self, Rendered, TEMPLATES};
use crate::tracked_email::Prior;
use crate::{AppState, auth::Caller, email_dispatch, error::ApiError};
use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

const SITE_NAME: &str = "ProtectorCare";
/// The verified sending subdomain; the dispatcher decides the real sender of each message.
const SENDER_DOMAIN: &str = "notify.prtcas.com.au";
const STAFF_ROLES: [&str; 3] = ["platform_admin", "company_admin", "manager"];
/// A demo invitation answers only a request this recent.
const DEMO_REQUEST_MINUTES: i64 = 30;

fn refuse(status: StatusCode, error: &str) -> FnError {
    FnError::new(status, error, None)
}

/// A limit reached: 429 with `Retry-After`.
fn limited(error: &str) -> Response {
    let mut response = (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": error }))).into_response();
    response
        .headers_mut()
        .insert(header::RETRY_AFTER, HeaderValue::from_static("3600"));
    response
}

async fn as_service(tx: &mut Transaction<'_, Postgres>) -> Result<(), sqlx::Error> {
    super::as_service(tx).await
}

/// A field of the request under either of its two names (`templateName` or `template_name`), when it is text.
fn either<'a>(body: &'a Value, camel: &str, snake: &str) -> Option<&'a str> {
    [camel, snake]
        .iter()
        .find_map(|k| body.get(*k).and_then(Value::as_str))
        .filter(|s| !s.is_empty())
}

/// The day's idempotency key when the caller sends none: template, recipient, a hash of the data, and the day,
/// so a retry the same day is the same message.
fn default_key(template: &str, recipient: &str, data: &Value) -> String {
    let digest = Sha256::digest(data.to_string().as_bytes());
    let day = Utc::now().format("%Y-%m-%d");
    format!(
        "{template}:{}:{}:{day}",
        recipient.to_lowercase(),
        hex::encode(&digest[..8])
    )
}

/// `POST /functions/v1/send-transactional-email` with `{ templateName, recipientEmail, templateData,
/// idempotencyKey?, demoRequestId? }` (snake case also read).
pub(crate) async fn send(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    ip: ClientIp,
    body: Bytes,
) -> Result<Response, FnError> {
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(refuse(StatusCode::BAD_REQUEST, "Invalid JSON in request body"));
    };
    let Some(name) = either(&body, "templateName", "template_name") else {
        return Err(refuse(StatusCode::BAD_REQUEST, "templateName is required"));
    };
    let Some(template) = templates::find(name) else {
        let available: Vec<&str> = TEMPLATES.iter().map(|t| t.name).collect();
        return Err(refuse(
            StatusCode::NOT_FOUND,
            &format!(
                "Template '{}' not found. Available: {}",
                name.chars().take(100).collect::<String>(),
                available.join(", ")
            ),
        ));
    };
    let mut data = match body.get("templateData") {
        Some(d @ Value::Object(_)) => d.clone(),
        _ => json!({}),
    };
    let mut recipient = either(&body, "recipientEmail", "recipient_email").map(str::to_string);
    let mut key = either(&body, "idempotencyKey", "idempotency_key").map(|k| k.chars().take(300).collect::<String>());

    // Who is asking. Anyone for the public template; signed-in staff for the rest.
    let signed_in = caller.as_ref().ok().and_then(|c| c.signed_in);
    let mut tx = match (template.public, signed_in) {
        (true, _) => {
            let mut tx = state.pool.begin().await?;
            as_service(&mut tx).await?;
            tx
        }
        (false, None) => {
            return Err(refuse(
                StatusCode::UNAUTHORIZED,
                "Authentication required for this template",
            ));
        }
        (false, Some(who)) => {
            let mut tx = service_transaction(&state, who)
                .await?
                .ok_or_else(|| refuse(StatusCode::UNAUTHORIZED, "Authentication required for this template"))?;
            if !has_any_role(&mut tx, who.user_id, &STAFF_ROLES).await? {
                return Err(refuse(StatusCode::FORBIDDEN, "Not authorised to send this template"));
            }
            tx
        }
    };
    let staff = if template.public {
        None
    } else {
        signed_in.map(|w| w.user_id)
    };

    // The sender's own organisation: its name, and its invoice settings.
    // id, name, and from its invoice settings: company name, email, phone
    type Organisation = (Uuid, String, Option<String>, Option<String>, Option<String>);
    let organisation: Option<Organisation> = match staff {
        Some(user) => {
            sqlx::query_as(
                "select t.id, t.name, nullif(btrim(s.company_name), ''), nullif(btrim(s.company_email), ''), \
                    nullif(btrim(s.company_phone), '') \
               from public.profiles p join public.tenants t on t.id = p.tenant_id \
               left join public.invoice_settings s on s.tenant_id = t.id where p.id = $1",
            )
            .bind(user)
            .fetch_optional(&mut *tx)
            .await?
        }
        None => None,
    };

    if let Some(user) = staff {
        // a recipient the dispatcher could not send to is refused now, before anything is counted
        if !recipient.as_deref().is_some_and(email_dispatch::single_address) {
            return Err(refuse(
                StatusCode::BAD_REQUEST,
                "recipientEmail must be one email address",
            ));
        }
        // staff mail is an organisation's own mail; only the platform's administrators may send without one
        if organisation.is_none() && !has_any_role(&mut tx, user, &["platform_admin"]).await? {
            return Err(refuse(
                StatusCode::FORBIDDEN,
                "Your login does not belong to an organisation",
            ));
        }
    }

    let mut category = "platform";
    let mut sender_tenant: Option<Uuid> = None;
    match template.name {
        "staff-message" => {
            let user = staff.expect("staff-message is not public");
            let text = data
                .get("body")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_string();
            if text.is_empty() {
                return Err(refuse(StatusCode::BAD_REQUEST, "The message is empty"));
            }
            // free text to any address: without a limit, anyone who signs up a trial organisation has a relay on
            // the platform's sending domain. Per sender and per organisation; if the limit cannot be checked,
            // nothing is sent.
            let tenant_key = organisation
                .as_ref()
                .map(|o| o.0.to_string())
                .unwrap_or_else(|| user.to_string());
            let within = limits(
                &mut tx,
                &[
                    (user.to_string(), "staff-message:user", 30, 3600),
                    (tenant_key, "staff-message:tenant", 200, 86_400),
                ],
            )
            .await;
            match within {
                Err(e) => {
                    tracing::error!(error = %e, "staff-message: limit not checked");
                    return Err(refuse(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "Could not check the sending limit — the message was not sent. Try again shortly.",
                    ));
                }
                Ok(false) => {
                    // what was counted counts, as when each limit was a call of its own
                    tx.commit().await?;
                    return Ok(limited(
                        "Sending limit reached (30 messages an hour per person, 200 a day per organisation). The message was not sent.",
                    ));
                }
                Ok(true) => {}
            }
            data = json!({
                "subject": data.get("subject").and_then(Value::as_str).unwrap_or_default(),
                "body": text,
                "organisation": organisation.as_ref().map(|o| o.1.as_str()).unwrap_or(SITE_NAME),
            });
            category = "crm";
            sender_tenant = organisation.as_ref().map(|o| o.0);
        }
        "invoice-notification" => {
            let user = staff.expect("invoice-notification is not public");
            // Only to one of the organisation's own customers (a partner or participant whose email it holds),
            // so it cannot be used to mail anyone else in the platform's name.
            let Some(org) = &organisation else {
                return Err(refuse(
                    StatusCode::FORBIDDEN,
                    "Your login does not belong to an organisation",
                ));
            };
            let (customer,): (bool,) = sqlx::query_as(
                "select exists (select 1 from public.partners where tenant_id = $1 and deleted_at is null \
                                 and lower(btrim(email)) = lower(btrim($2))) \
                     or exists (select 1 from public.clients where tenant_id = $1 and deleted_at is null \
                                 and lower(btrim(email)) = lower(btrim($2)))",
            )
            .bind(org.0)
            .bind(recipient.as_deref().unwrap_or_default())
            .fetch_one(&mut *tx)
            .await?;
            if !customer {
                return Err(refuse(
                    StatusCode::FORBIDDEN,
                    "An invoice notice can only go to one of your organisation's own customers.",
                ));
            }
            let checks = [
                (user.to_string(), "invoice-notification:user", 300, 3600),
                (org.0.to_string(), "invoice-notification:tenant", 2000, 86_400),
            ];
            match limits(&mut tx, &checks).await {
                Err(e) => {
                    tracing::error!(error = %e, "invoice-notification: limit not checked");
                    return Err(refuse(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "Could not check the sending limit — the notice was not sent. Try again shortly.",
                    ));
                }
                Ok(false) => {
                    tx.commit().await?;
                    return Ok(limited(
                        "Sending limit reached for invoice notices. The notice was not sent.",
                    ));
                }
                Ok(true) => {}
            }
            if let (Some(org), Value::Object(fields)) = (&organisation, &mut data) {
                let (_, name, company, email, phone) = org;
                fields.insert(
                    "companyName".into(),
                    json!(company.clone().unwrap_or_else(|| name.clone())),
                );
                fields.insert("companyEmail".into(), json!(email));
                fields.insert("companyPhone".into(), json!(phone));
            } else if let Value::Object(fields) = &mut data {
                for k in ["companyName", "companyEmail", "companyPhone"] {
                    fields.remove(k);
                }
            }
            category = "transactional";
            sender_tenant = organisation.as_ref().map(|o| o.0);
        }
        "demo-invitation" => {
            // The sign-up link goes to the app (SITE_URL), never the marketing site (board task CFG2); without the
            // setting nothing is counted or sent.
            let Some(site) = state.config.site_url.clone() else {
                return Err(FnError::with_body(
                    StatusCode::SERVICE_UNAVAILABLE,
                    json!({
                        "error": "site_url_not_configured",
                        "detail": "The app's address (SITE_URL) is not set, so no sign-up link can be built.",
                    }),
                ));
            };
            let request = either(&body, "demoRequestId", "demo_request_id").and_then(|id| Uuid::parse_str(id).ok());
            let Some(request) = request else {
                return Err(refuse(StatusCode::BAD_REQUEST, "demoRequestId is required"));
            };
            let found: Option<(String,)> = sqlx::query_as(
                "select email from public.demo_requests where id = $1 and email is not null and email <> '' \
                    and source is distinct from 'contact_sales' \
                    and created_at > now() - make_interval(mins => $2)",
            )
            .bind(request)
            .bind(DEMO_REQUEST_MINUTES as i32)
            .fetch_optional(&mut *tx)
            .await?;
            let Some((email,)) = found else {
                return Err(refuse(StatusCode::NOT_FOUND, "Unknown or expired demo request"));
            };
            let within = limits(
                &mut tx,
                &[
                    (ip.bucket.clone(), "demo-invitation:ip", 5, 3600),
                    (email.to_lowercase(), "demo-invitation:recipient", 3, 86_400),
                ],
            )
            .await;
            match within {
                Err(e) => {
                    tracing::error!(error = %e, "demo-invitation: limit not checked");
                    return Err(refuse(StatusCode::SERVICE_UNAVAILABLE, "Rate limit check failed"));
                }
                Ok(false) => {
                    tx.commit().await?;
                    return Ok(limited("rate_limited"));
                }
                Ok(true) => {}
            }
            recipient = Some(email);
            // Only what the service sets: nothing the requester sent reaches the template.
            data = json!({ "signup_url": format!("{site}/signup?demo=1") });
            key = Some(format!("demo-invite-{request}"));
        }
        _ => {}
    }
    // the limits count even when nothing is sent after this
    tx.commit().await?;

    let Some(recipient) = recipient else {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "recipientEmail is required (unless the template defines a fixed recipient)",
        ));
    };
    let key = key.unwrap_or_else(|| default_key(template.name, &recipient, &data));
    // A key names a message within one organisation: another's identical key is a different message, and must not
    // stand in its way or be reported to it. (The demo invitation's key is the service's own.)
    let key = match staff {
        Some(_) => format!(
            "{}:{key}",
            sender_tenant
                .map(|t| t.to_string())
                .unwrap_or_else(|| "platform".into())
        ),
        None => key,
    };
    let rendered = (template.render)(&data);
    let outcome = queue(
        &state,
        template.name,
        &recipient,
        &key,
        rendered,
        category,
        sender_tenant,
    )
    .await?;
    Ok(Json(outcome).into_response())
}

/// Each `(identifier, endpoint, most, window seconds)` counted and checked; `Ok(false)` when any is reached.
async fn limits(tx: &mut Transaction<'_, Postgres>, checks: &[(String, &str, i32, i32)]) -> Result<bool, sqlx::Error> {
    for (identifier, endpoint, most, window) in checks {
        let (ok,): (Option<bool>,) = sqlx::query_as("select public.check_rate_limit_window($1, $2, $3, $4)")
            .bind(identifier)
            .bind(endpoint)
            .bind(most)
            .bind(window)
            .fetch_one(&mut **tx)
            .await?;
        if ok != Some(true) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Under a lock on the key: an earlier send (or suppression) with the same key is reported instead; a suppressed
/// address is recorded and not sent to; otherwise the message is recorded and queued.
async fn queue(
    state: &AppState,
    template: &str,
    recipient: &str,
    key: &str,
    rendered: Rendered,
    category: &str,
    tenant: Option<Uuid>,
) -> Result<Value, FnError> {
    let mut tx = state.pool.begin().await?;
    as_service(&mut tx).await?;
    crate::tracked_email::lock(&mut tx, key).await?;
    // a message with this key already sent, or still on its way: reported, not queued again
    match crate::tracked_email::prior_by_key(&mut tx, key).await? {
        Prior::Sent(message_id) => {
            return Ok(
                json!({ "success": true, "replayed": true, "queued": false, "already_sent": true,
                              "message_id": message_id, "status": "sent" }),
            );
        }
        Prior::InFlight(message_id) => {
            return Ok(
                json!({ "success": true, "replayed": true, "queued": true, "already_sent": false,
                              "delivery_configured": email_dispatch::configured(state),
                              "message_id": message_id, "status": "queued" }),
            );
        }
        Prior::Nothing => {}
    }
    // one already refused for a suppressed address: the same answer again
    let suppressed_before: Option<(Option<String>,)> = sqlx::query_as(
        "select message_id from public.email_send_log where idempotency_key = $1 and status = 'suppressed' \
          order by created_at desc limit 1",
    )
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((message_id,)) = suppressed_before {
        return Ok(
            json!({ "success": false, "replayed": true, "queued": false, "already_sent": false,
                          "reason": "email_suppressed", "message_id": message_id, "status": "suppressed" }),
        );
    }
    let message_id = Uuid::new_v4().to_string();
    let (suppressed,): (bool,) =
        sqlx::query_as("select exists (select 1 from public.suppressed_emails where email = lower($1))")
            .bind(recipient)
            .fetch_one(&mut *tx)
            .await?;
    if suppressed {
        sqlx::query(
            "insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key) \
             values ($1, $2, $3, 'suppressed', $4)",
        )
        .bind(&message_id)
        .bind(template)
        .bind(recipient)
        .bind(key)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(json!({ "success": false, "reason": "email_suppressed" }));
    }
    // An organisation's mail to one of its own clients who asked not to be emailed (a phone or SMS preference) is
    // not sent. Written-only allows email. The platform's own mail (no organisation) is not a client notice.
    if let Some(tenant) = tenant {
        let (withheld_by,): (Option<String>,) =
            sqlx::query_as("select public.client_contact_withheld($1, 'email', $2)")
                .bind(tenant)
                .bind(recipient)
                .fetch_one(&mut *tx)
                .await?;
        if let Some(preference) = withheld_by {
            return Ok(
                json!({ "success": false, "queued": false, "reason": "contact_preference",
                              "preference": preference }),
            );
        }
    }
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key) \
         values ($1, $2, $3, 'pending', $4)",
    )
    .bind(&message_id)
    .bind(template)
    .bind(recipient)
    .bind(key)
    .execute(&mut *tx)
    .await?;
    let mut payload = json!({
        "message_id": message_id,
        "to": recipient,
        "from": format!("{SITE_NAME} <noreply@{SENDER_DOMAIN}>"),
        "sender_domain": SENDER_DOMAIN,
        "subject": rendered.subject,
        "html": rendered.html,
        "text": rendered.text,
        "purpose": "transactional",
        "label": template,
        "idempotency_key": key,
        "queued_at": Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "email_category": category,
    });
    match tenant {
        Some(tenant) if category != "platform" => payload["tenant_id"] = json!(tenant),
        _ => payload["email_category"] = json!("platform"),
    }
    sqlx::query("select public.enqueue_email('transactional_emails', $1)")
        .bind(&payload)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let configured = email_dispatch::configured(state);
    if !configured {
        tracing::warn!(
            template,
            "email queued, but SES is not configured: it will not be delivered until it is"
        );
    }
    Ok(json!({ "success": true, "queued": true, "delivery_configured": configured }))
}

// ---- preview-transactional-email ----------------------------------------------------------------------------------

/// `POST`/`GET /functions/v1/preview-transactional-email` with `Authorization: Bearer <PREVIEW_API_KEY>`: every
/// template rendered with its sample data. Served only where `PREVIEW_API_KEY` is set; otherwise 404.
pub(crate) async fn preview(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, FnError> {
    let Some(key) = state.config.preview_api_key.as_deref() else {
        return Err(refuse(StatusCode::NOT_FOUND, "not_found"));
    };
    let presented = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .unwrap_or_default();
    if !crate::functions::constant_time_eq(presented.as_bytes(), key.as_bytes()) {
        return Err(refuse(StatusCode::UNAUTHORIZED, "Unauthorized"));
    }
    let templates: Vec<Value> = TEMPLATES
        .iter()
        .map(|t| {
            let data = (t.preview)();
            let r = (t.render)(&data);
            json!({ "templateName": t.name, "displayName": t.display_name, "subject": r.subject, "html": r.html,
                    "status": "ready" })
        })
        .collect();
    Ok(Json(json!({ "templates": templates })))
}
