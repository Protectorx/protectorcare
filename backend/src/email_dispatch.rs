//! The email dispatcher: sends what the platform has queued.
//!
//! Ported from `supabase/functions/process-email-queue`. Every producer (this service's account emails, and the
//! schema's own jobs and functions) writes a message to a queue; this reads the queues and hands each message to
//! Amazon SES. It runs inside the service on a timer (`main`), so there is no endpoint to call and no token that
//! could call it.
//!
//! Rules it keeps:
//! - Account emails (`auth_emails`) go before everything else.
//! - A message is sent at most once: a message already logged as sent, or whose idempotency key was already
//!   sent, is dropped. The "sent" record and the removal from the queue are one transaction.
//! - A recipient on the suppression list gets nothing, except that someone who only unsubscribed still gets
//!   account emails (a password reset is not marketing).
//! - Mail goes out under a tenant's own domain only when the database says that domain is that tenant's and
//!   verified (`resolve_email_sender`). Anything else is sent from the platform's address, whatever `from` the
//!   message carries: SES would accept any verified domain in the account, so the address is never taken on
//!   trust. Mail for a paused tenant domain is held, not sent.
//! - A message older than its time limit is not sent late; one that failed five times is set aside. Both go to
//!   the dead-letter queue with the reason.
//! - When SES says "slow down", sending stops until the time it gives has passed.
//! - With no SES credentials configured nothing is sent and nothing is lost: messages wait in their queues.

use crate::AppState;
use crate::sigv4;
use chrono::{DateTime, Duration, Utc};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

const QUEUES: [&str; 2] = ["auth_emails", "transactional_emails"];
const MAX_RETRIES: i64 = 5;
/// How long a claimed message stays hidden from other workers while this one deals with it.
const CLAIM_SECONDS: i32 = 30;
/// The platform's own sending address, and the domains a platform message may be sent from.
const PLATFORM_SENDER_ADDRESS: &str = "noreply@notify.prtcas.com.au";
const PLATFORM_FROM_DOMAINS: [&str; 2] = ["prtcas.com.au", "protectorcare.com.au"];

/// What one pass over the queues did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Outcome {
    pub sent: usize,
    /// Why the pass ended early, if it did.
    pub stopped: Option<&'static str>,
}

#[derive(Debug)]
enum SendError {
    /// SES asked for a pause.
    RateLimited(String),
    /// SES refuses this account's sending altogether; trying again will not help.
    Forbidden(String),
    Other(String),
}

/// A transaction as the service, with short time limits.
async fn service(state: &AppState) -> Result<Transaction<'static, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '10s', true), \
                set_config('lock_timeout', '3s', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

fn text<'a>(payload: &'a Value, field: &str) -> Option<&'a str> {
    payload.get(field).and_then(Value::as_str).filter(|v| !v.is_empty())
}

/// One recipient address and nothing else: no list, no display name, nothing a mail system could read as more
/// than one mailbox.
fn single_address(to: &str) -> bool {
    let mut parts = to.split('@');
    let (Some(local), Some(domain), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    to.len() <= 320
        && !local.is_empty()
        && domain.contains('.')
        && !to
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || ",;<>()\"\\".contains(c))
}

/// A `From` header for a display name and an address. The name can carry no line break or angle bracket.
fn format_from(name: &str, address: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| if matches!(c, '\r' | '\n' | '<' | '>') { ' ' } else { c })
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return address.to_string();
    }
    if clean.chars().all(|c| (' '..='~').contains(&c)) {
        return format!("\"{}\" <{address}>", clean.replace('\\', "\\\\").replace('"', "\\\""));
    }
    use base64::Engine;
    format!(
        "=?UTF-8?B?{}?= <{address}>",
        base64::engine::general_purpose::STANDARD.encode(clean.as_bytes())
    )
}

/// The address inside a `From` value, if it has the shape `Name <a@b>` or `a@b`.
fn address_in(from: &str) -> Option<&str> {
    let plain = |a: &str| {
        let mut parts = a.split('@');
        matches!((parts.next(), parts.next(), parts.next()), (Some(l), Some(d), None) if !l.is_empty() && !d.is_empty())
            && !a
                .chars()
                .any(|c| c.is_whitespace() || c.is_control() || "<>\",;".contains(c))
    };
    let from = from.trim();
    if let Some(open) = from.rfind('<') {
        let inner = from[open + 1..].strip_suffix('>')?;
        return plain(inner).then_some(inner);
    }
    plain(from).then_some(from)
}

/// The `From` a platform message is sent with: its own, when that is an address on one of the platform's domains;
/// otherwise the platform sender, keeping only the display name.
fn platform_from(from: &str) -> (String, bool) {
    let from = from.trim();
    if let Some(address) = address_in(from) {
        let domain = address.rsplit('@').next().unwrap_or_default().to_ascii_lowercase();
        let ours = PLATFORM_FROM_DOMAINS
            .iter()
            .any(|p| domain == *p || domain.ends_with(&format!(".{p}")));
        // the whole value must also be free of line breaks, or it is rebuilt
        if ours && !from.chars().any(char::is_control) {
            return (from.to_string(), false);
        }
    }
    let name = from
        .rfind('<')
        .map(|open| {
            from[..open]
                .trim()
                .trim_matches('"')
                .replace("\\\"", "\"")
                .replace("\\\\", "\\")
        })
        .unwrap_or_default();
    (format_from(&name, PLATFORM_SENDER_ADDRESS), true)
}

struct Outgoing<'a> {
    to: &'a str,
    from: &'a str,
    subject: &'a str,
    html: Option<&'a str>,
    text: Option<&'a str>,
    reply_to: Option<&'a str>,
    headers: Vec<(&'static str, String)>,
    configuration_set: Option<&'a str>,
    tenant_id: Option<Uuid>,
}

/// Hand one message to SES (API v2, `SendEmail`). Returns SES's id for it.
async fn send(state: &AppState, mail: &Outgoing<'_>) -> Result<String, SendError> {
    let config = &state.config;
    let (Some(access_key_id), Some(secret_access_key)) = (
        config.ses_access_key_id.as_deref(),
        config.ses_secret_access_key.as_deref(),
    ) else {
        return Err(SendError::Other("SES credentials not configured".into()));
    };
    let endpoint = config
        .ses_endpoint
        .clone()
        .unwrap_or_else(|| format!("https://email.{}.amazonaws.com", config.ses_region));
    let url = reqwest::Url::parse(&format!("{endpoint}/v2/email/outbound-emails"))
        .map_err(|_| SendError::Other("SES endpoint is not a URL".into()))?;

    let mut body = json!({});
    if let Some(html) = mail.html {
        body["Html"] = json!({ "Data": html, "Charset": "UTF-8" });
    }
    if let Some(text) = mail.text {
        body["Text"] = json!({ "Data": text, "Charset": "UTF-8" });
    }
    let mut simple = json!({ "Subject": { "Data": mail.subject, "Charset": "UTF-8" }, "Body": body });
    if !mail.headers.is_empty() {
        simple["Headers"] = mail
            .headers
            .iter()
            .map(|(name, value)| json!({ "Name": name, "Value": value }))
            .collect();
    }
    let mut payload = json!({
        "FromEmailAddress": mail.from,
        "Destination": { "ToAddresses": [mail.to] },
        "Content": { "Simple": simple },
    });
    if let Some(reply_to) = mail.reply_to {
        payload["ReplyToAddresses"] = json!([reply_to]);
    }
    if let Some(set) = mail.configuration_set {
        payload["ConfigurationSetName"] = json!(set);
    }
    // Tags travel with SES's bounce and complaint events, so feedback can be attributed to the tenant.
    if let Some(tenant_id) = mail.tenant_id {
        payload["EmailTags"] = json!([{ "Name": "tenant_id", "Value": tenant_id }]);
    }
    let bytes = payload.to_string().into_bytes();

    let host = match (url.host_str(), url.port()) {
        (Some(host), Some(port)) => format!("{host}:{port}"),
        (Some(host), None) => host.to_string(),
        _ => return Err(SendError::Other("SES endpoint has no host".into())),
    };
    let amz_date = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
    let authorization = sigv4::authorization(
        &sigv4::Credentials {
            access_key_id,
            secret_access_key,
            region: &config.ses_region,
            service: "ses",
        },
        "POST",
        url.path(),
        &[
            ("content-type", "application/json"),
            ("host", &host),
            ("x-amz-date", &amz_date),
        ],
        &bytes,
        &amz_date,
    );
    let response = state
        .outbound
        .post(url)
        .header("content-type", "application/json")
        .header("x-amz-date", &amz_date)
        .header("authorization", authorization)
        .body(bytes)
        .send()
        .await
        // without the address: an error's text is stored in the send log
        .map_err(|e| SendError::Other(format!("SES request failed: {}", e.without_url())))?;
    let status = response.status();
    let answer = response.text().await.unwrap_or_default();
    if status.is_success() {
        let id = serde_json::from_str::<Value>(&answer)
            .ok()
            .and_then(|v| v.get("MessageId").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        return Ok(id);
    }
    let detail: String = format!("SES send failed ({}): {}", status.as_u16(), answer)
        .chars()
        .take(600)
        .collect();
    let lower = answer.to_ascii_lowercase();
    if status.as_u16() == 429
        || (status.as_u16() == 400 && (lower.contains("throttl") || lower.contains("toomanyrequests")))
    {
        Err(SendError::RateLimited(detail))
    } else if status.as_u16() == 403 {
        Err(SendError::Forbidden(detail))
    } else {
        Err(SendError::Other(detail))
    }
}

async fn log(
    tx: &mut Transaction<'_, Postgres>,
    queue: &str,
    payload: &Value,
    status: &str,
    error: Option<&str>,
) -> Result<(), sqlx::Error> {
    let Some(to) = payload.get("to").and_then(Value::as_str) else {
        // the log needs a recipient; a message without one is described by its move to the dead-letter queue
        return Ok(());
    };
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, error_message, \
                                            idempotency_key) \
         values ($1, $2, $3, $4, $5, $6)",
    )
    .bind(text(payload, "message_id"))
    .bind(text(payload, "label").unwrap_or(queue))
    .bind(to)
    .bind(status)
    .bind(error.map(|e| e.chars().take(1000).collect::<String>()))
    .bind(text(payload, "idempotency_key"))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Record why a message will not be sent and move it to the dead-letter queue, as one step.
async fn set_aside(
    state: &AppState,
    queue: &str,
    msg_id: i64,
    payload: &Value,
    reason: &str,
) -> Result<(), sqlx::Error> {
    let mut tx = service(state).await?;
    log(&mut tx, queue, payload, "dlq", Some(reason)).await?;
    sqlx::query("select public.move_to_dlq($1, $2, $3, $4)")
        .bind(queue)
        .bind(format!("{queue}_dlq"))
        .bind(msg_id)
        .bind(payload)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

/// Record a message that is finished without being sent (a duplicate, a suppressed recipient) and remove it.
async fn finish(
    state: &AppState,
    queue: &str,
    msg_id: i64,
    payload: &Value,
    status: Option<(&str, String)>,
) -> Result<(), sqlx::Error> {
    let mut tx = service(state).await?;
    if let Some((status, reason)) = &status {
        log(&mut tx, queue, payload, status, Some(reason)).await?;
    }
    sqlx::query("select public.delete_email($1, $2)")
        .bind(queue)
        .bind(msg_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

/// The unsubscribe token for an address: the one it already has, or a new one. `None` when the address has
/// already used its token (it is on the suppression list by then).
async fn unsubscribe_token(state: &AppState, email: &str) -> Result<Option<String>, sqlx::Error> {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    let mut tx = service(state).await?;
    sqlx::query(
        "insert into public.email_unsubscribe_tokens (token, email) values ($1, $2) on conflict (email) do nothing",
    )
    .bind(hex::encode(bytes))
    .bind(email)
    .execute(&mut *tx)
    .await?;
    let stored: Option<(String, Option<DateTime<Utc>>)> =
        sqlx::query_as("select token, used_at from public.email_unsubscribe_tokens where email = $1")
            .bind(email)
            .fetch_optional(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(stored.and_then(|(token, used_at)| used_at.is_none().then_some(token)))
}

/// Whether sending is switched on: SES credentials are configured.
pub fn configured(state: &AppState) -> bool {
    state.config.ses_access_key_id.is_some() && state.config.ses_secret_access_key.is_some()
}

/// One pass: read each queue once and deal with every message claimed.
pub async fn drain(state: &AppState) -> Result<Outcome, sqlx::Error> {
    let mut outcome = Outcome::default();
    if !configured(state) {
        outcome.stopped = Some("ses_not_configured");
        return Ok(outcome);
    }
    let mut tx = service(state).await?;
    #[allow(clippy::type_complexity)]
    let settings: Option<(
        Option<DateTime<Utc>>,
        Option<i32>,
        Option<i32>,
        Option<i32>,
        Option<i32>,
    )> = sqlx::query_as(
        "select retry_after_until, batch_size, send_delay_ms, auth_email_ttl_minutes, transactional_email_ttl_minutes \
           from public.email_send_state where id = 1",
    )
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    let (retry_after, batch_size, delay_ms, auth_ttl, transactional_ttl) = settings.unwrap_or_default();
    if retry_after.is_some_and(|until| until > Utc::now()) {
        outcome.stopped = Some("rate_limited");
        return Ok(outcome);
    }
    let batch_size = batch_size.unwrap_or(10).clamp(1, 100);
    let delay = std::time::Duration::from_millis(delay_ms.unwrap_or(200).clamp(0, 5000) as u64);

    for queue in QUEUES {
        let ttl_minutes = i64::from(if queue == "auth_emails" {
            auth_ttl.unwrap_or(15)
        } else {
            transactional_ttl.unwrap_or(60)
        });
        let mut tx = service(state).await?;
        let batch: Vec<(i64, i32, Value)> =
            sqlx::query_as("select msg_id, read_ct, message from public.read_email_batch($1, $2, $3)")
                .bind(queue)
                .bind(batch_size)
                .bind(CLAIM_SECONDS)
                .fetch_all(&mut *tx)
                .await?;
        tx.commit().await?;

        let count = batch.len();
        for (index, (msg_id, read_ct, payload)) in batch.into_iter().enumerate() {
            match deliver(state, queue, ttl_minutes, msg_id, read_ct, &payload).await {
                Ok(Delivered::Sent) => outcome.sent += 1,
                Ok(Delivered::NotSent) => {}
                Ok(Delivered::Stop(why)) => {
                    outcome.stopped = Some(why);
                    return Ok(outcome);
                }
                // A database error on one message leaves it claimed; it becomes visible again and is retried.
                Err(e) => tracing::error!(error = %e, queue, msg_id, "email: could not process a message"),
            }
            if index + 1 < count {
                tokio::time::sleep(delay).await;
            }
        }
    }
    Ok(outcome)
}

enum Delivered {
    Sent,
    NotSent,
    Stop(&'static str),
}

async fn deliver(
    state: &AppState,
    queue: &'static str,
    ttl_minutes: i64,
    msg_id: i64,
    read_ct: i32,
    payload: &Value,
) -> Result<Delivered, sqlx::Error> {
    let message_id = text(payload, "message_id");
    let idempotency_key = text(payload, "idempotency_key");

    // Too old to be worth sending (a reset link that arrives an hour late helps nobody).
    let queued_at = text(payload, "queued_at").and_then(|v| DateTime::parse_from_rfc3339(v).ok());
    if queued_at.is_some_and(|at| Utc::now() - at.with_timezone(&Utc) > Duration::minutes(ttl_minutes)) {
        set_aside(
            state,
            queue,
            msg_id,
            payload,
            &format!("TTL exceeded ({ttl_minutes} minutes)"),
        )
        .await?;
        return Ok(Delivered::NotSent);
    }
    // A message that cannot be addressed or has nothing to say can never be sent.
    let (Some(to), Some(subject)) = (
        text(payload, "to").filter(|to| single_address(to)),
        text(payload, "subject"),
    ) else {
        set_aside(
            state,
            queue,
            msg_id,
            payload,
            "not a sendable message (recipient or subject)",
        )
        .await?;
        return Ok(Delivered::NotSent);
    };
    let (html, plain) = (text(payload, "html"), text(payload, "text"));
    if html.is_none() && plain.is_none() {
        set_aside(state, queue, msg_id, payload, "not a sendable message (no body)").await?;
        return Ok(Delivered::NotSent);
    }
    let recipient = to.to_lowercase();
    let tenant_id = text(payload, "tenant_id").and_then(|id| Uuid::parse_str(id).ok());

    // Everything that decides whether and how to send, read in one go.
    let mut tx = service(state).await?;
    let (failures, already_sent, key_sent, suppressed): (i64, bool, bool, Option<String>) = sqlx::query_as(
        "select (select count(*) from public.email_send_log where message_id = $1 and status = 'failed'), \
                exists (select 1 from public.email_send_log where message_id = $1 and status = 'sent'), \
                exists (select 1 from public.email_send_log where idempotency_key = $2 and status = 'sent'), \
                (select reason from public.suppressed_emails where email = $3)",
    )
    .bind(message_id)
    .bind(idempotency_key)
    .bind(&recipient)
    .fetch_one(&mut *tx)
    .await?;
    let category = text(payload, "email_category").map(str::to_string).unwrap_or_else(|| {
        let label = text(payload, "label").unwrap_or_default();
        if label.starts_with("billing_grace_") || label == "trial-ending" {
            "platform".into()
        } else {
            "transactional".into()
        }
    });
    // Mail about a tenant's own business may go from the tenant's verified domain. Account emails never do.
    let sender: Option<Value> = match tenant_id {
        Some(tenant_id) if queue != "auth_emails" => {
            let (resolved,): (Option<Value>,) = sqlx::query_as("select public.resolve_email_sender($1, $2)")
                .bind(tenant_id)
                .bind(&category)
                .fetch_one(&mut *tx)
                .await?;
            // never guess the sender: without an answer the message stays queued
            let Some(resolved) = resolved else {
                tracing::error!(queue, msg_id, "email: no sender decision, left queued");
                return Ok(Delivered::NotSent);
            };
            Some(resolved)
        }
        _ => None,
    };
    tx.commit().await?;

    // read_ct stands in for the failure count only when the message has no id to count failures under
    let failures = if message_id.is_some() {
        failures
    } else {
        i64::from(read_ct)
    };
    if failures >= MAX_RETRIES {
        let reason = format!("Max retries ({MAX_RETRIES}) exceeded (attempted {failures} times)");
        set_aside(state, queue, msg_id, payload, &reason).await?;
        return Ok(Delivered::NotSent);
    }
    if already_sent {
        finish(state, queue, msg_id, payload, None).await?;
        return Ok(Delivered::NotSent);
    }
    if key_sent {
        let why = "an email with this idempotency key was already sent".to_string();
        finish(state, queue, msg_id, payload, Some(("duplicate", why))).await?;
        return Ok(Delivered::NotSent);
    }
    if let Some(reason) = suppressed.filter(|reason| queue != "auth_emails" || reason != "unsubscribe") {
        let why = format!("recipient suppressed ({reason})");
        finish(state, queue, msg_id, payload, Some(("suppressed", why))).await?;
        return Ok(Delivered::NotSent);
    }

    let field = |sender: &Option<Value>, name: &str| {
        sender
            .as_ref()
            .and_then(|s| s.get(name))
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    let mode = field(&sender, "mode");
    if mode.as_deref() == Some("hold") {
        let mut tx = service(state).await?;
        sqlx::query("select public.hold_tenant_email($1, $2, $3, $4)")
            .bind(tenant_id)
            .bind(queue)
            .bind(payload)
            .bind(field(&sender, "domain_id").and_then(|id| Uuid::parse_str(&id).ok()))
            .execute(&mut *tx)
            .await?;
        sqlx::query("select public.delete_email($1, $2)")
            .bind(queue)
            .bind(msg_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Ok(Delivered::NotSent);
    }
    let tenant_address =
        field(&sender, "from_address").filter(|a| mode.as_deref() == Some("tenant") && single_address(a));
    let (from, sender_kind, configuration_set) = match tenant_address {
        Some(address) => (
            format_from(&field(&sender, "from_name").unwrap_or_default(), &address),
            "tenant",
            field(&sender, "configuration_set").or_else(|| state.config.ses_configuration_set.clone()),
        ),
        None => {
            let (from, rewritten) = platform_from(text(payload, "from").unwrap_or_default());
            if rewritten {
                tracing::warn!(
                    queue,
                    msg_id,
                    "email: From was not a platform address, sent from the platform sender"
                );
            }
            (from, "platform", state.config.ses_configuration_set.clone())
        }
    };
    let reply_to = text(payload, "reply_to")
        .map(str::to_string)
        .or_else(|| field(&sender, "reply_to"))
        .filter(|r| single_address(r));

    // One-click unsubscribe (RFC 8058) on everything except account emails.
    let mut headers = Vec::new();
    if queue != "auth_emails" {
        let token = match text(payload, "unsubscribe_token") {
            Some(token) => Some(token.to_string()),
            None => unsubscribe_token(state, &recipient).await?,
        };
        let token =
            token.filter(|t| t.len() <= 200 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        if let (Some(token), Some(site)) = (token, state.config.site_url.as_deref()) {
            headers.push((
                "List-Unsubscribe",
                format!("<{site}/functions/v1/handle-email-unsubscribe?token={token}>"),
            ));
            headers.push(("List-Unsubscribe-Post", "List-Unsubscribe=One-Click".to_string()));
        }
    }

    let mail = Outgoing {
        to,
        from: &from,
        subject,
        html,
        text: plain,
        reply_to: reply_to.as_deref(),
        headers,
        configuration_set: configuration_set.as_deref(),
        tenant_id,
    };
    match send(state, &mail).await {
        Ok(provider_message_id) => {
            // "sent" and the removal from the queue stand or fall together
            let mut tx = service(state).await?;
            sqlx::query(
                "insert into public.email_send_log (message_id, template_name, recipient_email, status, \
                                                    idempotency_key, tenant_id, provider_message_id, sender_kind) \
                 values ($1, $2, $3, 'sent', $4, $5, nullif($6, ''), $7)",
            )
            .bind(message_id)
            .bind(text(payload, "label").unwrap_or(queue))
            .bind(to)
            .bind(idempotency_key)
            .bind(tenant_id)
            .bind(provider_message_id)
            .bind(sender_kind)
            .execute(&mut *tx)
            .await?;
            sqlx::query("select public.delete_email($1, $2)")
                .bind(queue)
                .bind(msg_id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok(Delivered::Sent)
        }
        Err(SendError::RateLimited(detail)) => {
            tracing::warn!(queue, msg_id, "email: SES asked for a pause");
            let mut tx = service(state).await?;
            log(&mut tx, queue, payload, "rate_limited", Some(&detail)).await?;
            sqlx::query("update public.email_send_state set retry_after_until = $1, updated_at = now() where id = 1")
                .bind(Utc::now() + Duration::seconds(60))
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok(Delivered::Stop("rate_limited"))
        }
        Err(SendError::Forbidden(detail)) => {
            tracing::error!(queue, msg_id, detail, "email: SES refuses sending for this account");
            set_aside(state, queue, msg_id, payload, "Emails disabled for this account").await?;
            Ok(Delivered::Stop("emails_disabled"))
        }
        Err(SendError::Other(detail)) => {
            tracing::error!(queue, msg_id, detail, "email: send failed");
            let mut tx = service(state).await?;
            log(&mut tx, queue, payload, "failed", Some(&detail)).await?;
            tx.commit().await?;
            // it stays claimed, becomes visible again, and is tried again
            Ok(Delivered::NotSent)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_platform_message_is_only_ever_sent_from_a_platform_address() {
        for ours in [
            "ProtectorCare <noreply@notify.prtcas.com.au>",
            "\"Billing, ProtectorCare\" <billing@prtcas.com.au>",
            "noreply@notify.protectorcare.com.au",
        ] {
            assert_eq!(platform_from(ours), (ours.to_string(), false));
        }
        let rewritten = [
            (
                "Acme Care <hello@acme.example.test>",
                "\"Acme Care\" <noreply@notify.prtcas.com.au>",
            ),
            ("hello@acme.example.test", "noreply@notify.prtcas.com.au"),
            // a domain that merely ends with, or contains, ours
            ("X <a@evilprtcas.com.au>", "\"X\" <noreply@notify.prtcas.com.au>"),
            (
                "X <a@prtcas.com.au.evil.example.test>",
                "\"X\" <noreply@notify.prtcas.com.au>",
            ),
            // two addresses, or one hidden in the display name
            ("a@prtcas.com.au, b@evil.example.test", "noreply@notify.prtcas.com.au"),
            (
                "a@prtcas.com.au <b@evil.example.test>",
                "\"a@prtcas.com.au\" <noreply@notify.prtcas.com.au>",
            ),
            (
                "X <a@prtcas.com.au> <b@evil.example.test>",
                "\"X a@prtcas.com.au\" <noreply@notify.prtcas.com.au>",
            ),
            ("", "noreply@notify.prtcas.com.au"),
            ("not an address", "noreply@notify.prtcas.com.au"),
        ];
        for (from, expected) in rewritten {
            assert_eq!(platform_from(from), (expected.to_string(), true), "{from}");
        }
        // a line break cannot ride along on an otherwise acceptable value
        let (from, rewritten) = platform_from("X\r\nBcc: a@evil.example.test <noreply@notify.prtcas.com.au>");
        assert!(rewritten && !from.contains('\r') && !from.contains('\n'), "{from}");
    }

    #[test]
    fn a_from_header_cannot_be_broken_by_its_display_name() {
        assert_eq!(format_from("Acme Care", "a@x.test"), "\"Acme Care\" <a@x.test>");
        assert_eq!(format_from("", "a@x.test"), "a@x.test");
        assert_eq!(
            format_from("A \"B\" \\ C", "a@x.test"),
            "\"A \\\"B\\\" \\\\ C\" <a@x.test>"
        );
        assert_eq!(
            format_from("A\r\nBcc: <b@y.test>", "a@x.test"),
            "\"A Bcc: b@y.test\" <a@x.test>"
        );
        assert_eq!(format_from("Café", "a@x.test"), "=?UTF-8?B?Q2Fmw6k=?= <a@x.test>");
    }

    #[test]
    fn a_recipient_is_one_address() {
        for good in ["a@x.test", "a.b+c@sub.x.test", "o'brien@x.test"] {
            assert!(single_address(good), "{good}");
        }
        for bad in [
            "",
            "a",
            "a@x",
            "a@x.test, b@y.test",
            "a@x.test;b@y.test",
            "Name <a@x.test>",
            "a@x.test\r\nBcc: b@y.test",
            "a b@x.test",
            "a@b@x.test",
            "@x.test",
        ] {
            assert!(!single_address(bad), "{bad:?}");
        }
    }
}
