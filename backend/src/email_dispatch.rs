//! The email dispatcher: sends what the platform has queued.
//!
//! Ported from `supabase/functions/process-email-queue`. Every producer (this service's account emails, and the
//! schema's own jobs and functions) writes a message to a queue; this reads the queues and hands each message to
//! Amazon SES. It runs inside the service on a timer (`main`), so there is no endpoint to call and no token that
//! could call it.
//!
//! Rules it keeps:
//! - Account emails (`auth_emails`) go before everything else.
//! - Each message is dealt with under a lock of its own, held while SES is called, and the checks that it was
//!   not sent before are made under that lock. So two workers never send the same message, however many
//!   instances run and however long a pass takes. A message already logged as sent, or whose idempotency key
//!   was already sent, is dropped. The "sent" record and the removal from the queue are one transaction.
//! - A recipient on the suppression list gets nothing, except that someone who only unsubscribed still gets
//!   account emails (a password reset is not marketing).
//! - Mail goes out under a tenant's own domain only when the database says that domain is that tenant's and
//!   verified (`resolve_email_sender`). Anything else is sent from the platform's address. The `From` is never
//!   passed through as written: it is rebuilt from one address and a display name, and the address must be on
//!   the platform's own domains. SES would accept any verified domain in the account, so nothing a message
//!   carries is taken on trust. Mail for a paused tenant domain is held, not sent.
//! - Trouble on SES's side is not held against a message. When SES is unreachable, answers with a server error,
//!   says "slow down", or refuses the account, all sending pauses and every message waits in its queue. Only a
//!   message SES rejects as itself unacceptable counts as failed; it is tried again and set aside after five
//!   failures.
//! - A message older than its time limit is not sent late. It goes to the dead-letter queue with the reason, as
//!   does one that cannot be sent at all (no single recipient, no subject, no body).
//! - With no SES credentials configured nothing is sent and nothing is lost: messages wait in their queues.

use crate::AppState;
use crate::sigv4;
use chrono::{DateTime, Duration, Utc};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use std::sync::atomic::Ordering;
use uuid::Uuid;

const QUEUES: [&str; 2] = ["auth_emails", "transactional_emails"];
const MAX_RETRIES: i64 = 5;
/// How long a batch stays hidden from other readers once claimed. Correctness does not rest on it (see
/// `deliver`): it only keeps other workers from reading messages this one is about to deal with.
const CLAIM_SECONDS: i32 = 30;
/// How long sending pauses: after "slow down" or a failure on SES's side, and after SES refuses the account
/// (wrong or rotated credentials, a clock far off, sending paused), which needs a person.
const SHORT_PAUSE_SECONDS: i64 = 60;
const LONG_PAUSE_SECONDS: i64 = 600;
/// This many platform messages rejected one after another, none accepted in between, pauses sending.
const REJECTIONS_BEFORE_PAUSE: u32 = 3;
/// A message in front this many times when sending paused goes to the back of its batch.
const PAUSES_BEFORE_SUSPECT: i64 = 5;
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
    /// Nothing wrong with the message: SES cannot or will not take mail right now. Everything waits.
    Pause {
        seconds: i64,
        why: &'static str,
        detail: String,
    },
    /// SES will not take this message as it is.
    Rejected(String),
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
pub(crate) fn single_address(to: &str) -> bool {
    let mut parts = to.split('@');
    let (Some(local), Some(domain), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    to.len() <= 320
        && !local.is_empty()
        && domain.contains('.')
        && !to
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || ",;:<>()[]\"\\".contains(c))
}

/// The longest display name sent. Longer ones are cut.
const MAX_DISPLAY_NAME_CHARS: usize = 60;

/// A `From` header for a display name and an address. The name can carry no line break or angle bracket, cannot
/// look like an address of its own, and cannot smuggle an encoded word that a mail app would decode into any of
/// those.
fn format_from(name: &str, address: &str) -> String {
    let clean: String = name
        .replace("=?", " ")
        .replace("?=", " ")
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | '@') {
                ' '
            } else {
                c
            }
        })
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    let clean: String = clean.chars().take(MAX_DISPLAY_NAME_CHARS).collect();
    let clean = clean.trim_end();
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

/// A `From` value taken apart: the display name and the one address, when it has the shape `Name <a@b>` or
/// `a@b` and nothing else.
fn parse_from(from: &str) -> Option<(String, &str)> {
    let from = from.trim();
    let Some(open) = from.rfind('<') else {
        return single_address(from).then_some((String::new(), from));
    };
    let address = from[open + 1..].strip_suffix('>')?;
    let name = from[..open].trim();
    // a second address, or anything bracketed, before the last one: not a shape this accepts
    if !single_address(address) || name.contains(['<', '>', '@']) {
        return None;
    }
    let name = name
        .strip_prefix('"')
        .and_then(|n| n.strip_suffix('"'))
        .unwrap_or(name)
        .replace("\\\"", "\"")
        .replace("\\\\", "\\");
    Some((name, address))
}

/// The `From` a platform message is sent with, and whether the message's own address was replaced. Always built
/// here, never passed through: the message's display name with its own address when that is on one of the
/// platform's domains, otherwise with the platform sender.
fn platform_from(from: &str) -> (String, bool) {
    if let Some((name, address)) = parse_from(from) {
        let domain = address.rsplit('@').next().unwrap_or_default().to_ascii_lowercase();
        let ours = PLATFORM_FROM_DOMAINS
            .iter()
            .any(|p| domain == *p || domain.ends_with(&format!(".{p}")));
        return match ours {
            true => (format_from(&name, address), false),
            false => (format_from(&name, PLATFORM_SENDER_ADDRESS), true),
        };
    }
    // not a shape to take a name from: keep only what precedes the first bracket or address
    let name: String = from
        .split(['<', ','])
        .next()
        .filter(|n| !n.contains('@'))
        .unwrap_or_default()
        .to_string();
    (
        format_from(name.trim().trim_matches('"'), PLATFORM_SENDER_ADDRESS),
        true,
    )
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
/// `tenant_sender`: the message goes from a tenant's own domain, so a refusal may be about that domain alone.
async fn send(state: &AppState, mail: &Outgoing<'_>, tenant_sender: bool) -> Result<String, SendError> {
    let config = &state.config;
    let (Some(access_key_id), Some(secret_access_key)) = (
        config.ses_access_key_id.as_deref(),
        config.ses_secret_access_key.as_deref(),
    ) else {
        return Err(SendError::Pause {
            seconds: SHORT_PAUSE_SECONDS,
            why: "ses_not_configured",
            detail: "SES credentials not configured".into(),
        });
    };
    let endpoint = config
        .ses_endpoint
        .clone()
        .unwrap_or_else(|| format!("https://email.{}.amazonaws.com", config.ses_region));
    let url = reqwest::Url::parse(&format!("{endpoint}/v2/email/outbound-emails"))
        .map_err(|_| SendError::Rejected("SES endpoint is not a URL".into()))?;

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
        _ => return Err(SendError::Rejected("SES endpoint has no host".into())),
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
    let unavailable = |detail: String| SendError::Pause {
        seconds: SHORT_PAUSE_SECONDS,
        why: "ses_unavailable",
        detail,
    };
    let response = state
        .outbound
        .post(url)
        .header("content-type", "application/json")
        .header("x-amz-date", &amz_date)
        .header("authorization", authorization)
        .body(bytes)
        .send()
        .await
        // Unreachable, or no answer in time (SES may or may not have taken it). Without the address: an error's
        // text can end up in the send log.
        .map_err(|e| unavailable(format!("SES request failed: {}", e.without_url())))?;
    let status = response.status().as_u16();
    // what kind of error, as SES names it: in a header, or in the answer's `__type`
    let named = response
        .headers()
        .get("x-amzn-errortype")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let answer = response.text().await.unwrap_or_default();
    let parsed = serde_json::from_str::<Value>(&answer).ok();
    if (200..300).contains(&status) {
        let id = parsed
            .and_then(|v| v.get("MessageId").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        return Ok(id);
    }
    let kind = named
        .or_else(|| parsed.and_then(|v| v.get("__type").and_then(Value::as_str).map(str::to_string)))
        .unwrap_or_default()
        .to_ascii_lowercase();
    let detail: String = format!("SES send failed ({status}): {answer}")
        .chars()
        .take(600)
        .collect();
    let is = |names: &[&str]| names.iter().any(|n| kind.contains(n));
    Err(if status == 429 || is(&["toomanyrequests", "throttl"]) {
        SendError::Pause {
            seconds: SHORT_PAUSE_SECONDS,
            why: "rate_limited",
            detail,
        }
    } else if is(&["limitexceeded"]) {
        // a quota (the day's allowance), not a rate: a minute's wait will not help
        SendError::Pause {
            seconds: LONG_PAUSE_SECONDS,
            why: "quota_exceeded",
            detail,
        }
    } else if status >= 500 {
        unavailable(detail)
    } else if tenant_sender && is(&["accessdenied", "sendingpaused"]) {
        // About this tenant's own domain: permission to send from it, or its sending switched off. That is
        // this message's problem, not everyone's.
        SendError::Rejected(detail)
    } else if status == 403
        || is(&["accountsuspended", "sendingpaused"])
        || (!tenant_sender && is(&["notfound", "mailfromdomainnotverified"]))
    {
        // Refused for the whole account; or (any other 403) the credentials, their permissions or the clock
        // are wrong; or the platform's own sending set-up is. Nothing will be accepted until a person fixes
        // it, and no message is to blame.
        SendError::Pause {
            seconds: LONG_PAUSE_SECONDS,
            why: "ses_refused",
            detail,
        }
    } else {
        SendError::Rejected(detail)
    })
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

/// Record why a message will not be sent and move it to the dead-letter queue. Does nothing when the message is
/// no longer in its queue (another worker dealt with it after this one read it).
async fn set_aside(
    tx: &mut Transaction<'_, Postgres>,
    queue: &str,
    msg_id: i64,
    payload: &Value,
    reason: &str,
) -> Result<(), sqlx::Error> {
    if !remove(tx, queue, msg_id).await? {
        return Ok(());
    }
    log(tx, queue, payload, "dlq", Some(reason)).await?;
    sqlx::query("select public.enqueue_email($1, $2)")
        .bind(format!("{queue}_dlq"))
        .bind(payload)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Take a message out of its queue. False when it was not there any more.
async fn remove(tx: &mut Transaction<'_, Postgres>, queue: &str, msg_id: i64) -> Result<bool, sqlx::Error> {
    let (removed,): (Option<bool>,) = sqlx::query_as("select public.delete_email($1, $2)")
        .bind(queue)
        .bind(msg_id)
        .fetch_one(&mut **tx)
        .await?;
    Ok(removed.unwrap_or(false))
}

/// The same lock for anything that must not be sent twice under one name: a message id, an idempotency key.
/// False when another worker holds it right now.
async fn try_lock(tx: &mut Transaction<'_, Postgres>, kind: &str, name: Option<&str>) -> Result<bool, sqlx::Error> {
    let Some(name) = name else {
        return Ok(true);
    };
    let (mine,): (bool,) =
        sqlx::query_as("select pg_try_advisory_xact_lock(hashtextextended('email-dispatch:' || $1 || ':' || $2, 0))")
            .bind(kind)
            .bind(name)
            .fetch_one(&mut **tx)
            .await?;
    Ok(mine)
}

/// The unsubscribe token for an address: the one it already has, or a new one. `None` when the address has
/// already used its token (it is on the suppression list by then).
async fn unsubscribe_token(tx: &mut Transaction<'_, Postgres>, email: &str) -> Result<Option<String>, sqlx::Error> {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    sqlx::query(
        "insert into public.email_unsubscribe_tokens (token, email) values ($1, $2) on conflict (email) do nothing",
    )
    .bind(hex::encode(bytes))
    .bind(email)
    .execute(&mut **tx)
    .await?;
    let stored: Option<(String, Option<DateTime<Utc>>)> =
        sqlx::query_as("select token, used_at from public.email_unsubscribe_tokens where email = $1")
            .bind(email)
            .fetch_optional(&mut **tx)
            .await?;
    Ok(stored.and_then(|(token, used_at)| used_at.is_none().then_some(token)))
}

/// Stop all sending until `seconds` from now. Its own transaction: the pause must hold whatever else fails.
async fn pause(state: &AppState, seconds: i64) -> Result<(), sqlx::Error> {
    let mut tx = service(state).await?;
    sqlx::query(
        "update public.email_send_state \
            set retry_after_until = greatest(coalesce(retry_after_until, $1), $1), updated_at = now() where id = 1",
    )
    .bind(Utc::now() + Duration::seconds(seconds))
    .execute(&mut *tx)
    .await?;
    tx.commit().await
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
        outcome.stopped = Some("paused");
        return Ok(outcome);
    }
    let batch_size = batch_size.unwrap_or(10).clamp(1, 50);
    let delay = std::time::Duration::from_millis(delay_ms.unwrap_or(200).clamp(0, 2000) as u64);

    let mut rejected_in_a_row = 0;
    for queue in QUEUES {
        let ttl_minutes = i64::from(if queue == "auth_emails" {
            auth_ttl.unwrap_or(15)
        } else {
            transactional_ttl.unwrap_or(60)
        });
        // A queue that cannot be read is skipped for this pass; the other one is still served.
        let batch: Vec<(i64, Value)> = match read_batch(state, queue, batch_size).await {
            Ok(batch) => batch,
            Err(e) => {
                tracing::error!(error = %e, queue, "email: could not read the queue");
                continue;
            }
        };
        let batch = suspects_last(state, batch).await;
        let count = batch.len();
        for (index, (msg_id, payload)) in batch.into_iter().enumerate() {
            if state.shutting_down.load(Ordering::Relaxed) {
                outcome.stopped = Some("shutting_down");
                return Ok(outcome);
            }
            match deliver(state, queue, ttl_minutes, msg_id, &payload).await {
                Ok(Delivered::Sent) => {
                    outcome.sent += 1;
                    rejected_in_a_row = 0;
                }
                Ok(Delivered::NotSent) => {}
                Ok(Delivered::Rejected { platform_sender }) => {
                    // Several platform messages refused one after another, with none accepted in between, is
                    // not several bad messages: the platform's own sending is set up wrongly (an address not
                    // verified, the wrong region). Stop before the whole queue is used up on it.
                    rejected_in_a_row = if platform_sender { rejected_in_a_row + 1 } else { 0 };
                    if rejected_in_a_row >= REJECTIONS_BEFORE_PAUSE {
                        tracing::error!("email: every platform message is being rejected: sending paused");
                        if let Err(e) = pause(state, LONG_PAUSE_SECONDS).await {
                            tracing::error!(error = %e, "email: the pause could not be recorded");
                        }
                        outcome.stopped = Some("ses_refused");
                        return Ok(outcome);
                    }
                }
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

/// Put last the messages that were in front the last several times sending paused. If one of them is what makes
/// SES fail (a message SES chokes on rather than rejects), the others are no longer stuck behind it.
async fn suspects_last(state: &AppState, mut batch: Vec<(i64, Value)>) -> Vec<(i64, Value)> {
    let ids: Vec<String> = batch
        .iter()
        .filter_map(|(_, payload)| text(payload, "message_id").map(str::to_string))
        .collect();
    let suspects = async {
        let mut tx = service(state).await?;
        let rows: Vec<(String,)> = sqlx::query_as(
            "select message_id from public.email_send_log \
              where message_id = any($1) and status = 'rate_limited' \
              group by message_id having count(*) >= $2",
        )
        .bind(&ids)
        .bind(PAUSES_BEFORE_SUSPECT)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(rows)
    };
    match suspects.await {
        Ok(rows) => {
            let is_suspect =
                |payload: &Value| text(payload, "message_id").is_some_and(|id| rows.iter().any(|(s,)| s == id));
            // a stable sort: everything else keeps its order
            batch.sort_by_key(|(_, payload)| is_suspect(payload));
        }
        Err(e) => tracing::error!(error = %e, "email: could not look up earlier pauses"),
    }
    batch
}

async fn read_batch(state: &AppState, queue: &str, batch_size: i32) -> Result<Vec<(i64, Value)>, sqlx::Error> {
    let mut tx = service(state).await?;
    let batch = sqlx::query_as("select msg_id, message from public.read_email_batch($1, $2, $3)")
        .bind(queue)
        .bind(batch_size)
        .bind(CLAIM_SECONDS)
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(batch)
}

enum Delivered {
    Sent,
    NotSent,
    /// SES would not take this message as it is.
    Rejected {
        platform_sender: bool,
    },
    Stop(&'static str),
}

/// Deal with one claimed message.
///
/// Everything about it happens in one transaction that first takes a lock on the message, held while SES is
/// called. A second worker that picks the same message up (its claim ran out, or another instance read it) either
/// finds the lock taken and skips it, or, arriving later, finds it logged as sent under that lock and drops it.
/// Either way it is not sent twice. That needs every message to have an id to be logged under, so one that came
/// without is given its place in the queue as its id.
async fn deliver(
    state: &AppState,
    queue: &'static str,
    ttl_minutes: i64,
    msg_id: i64,
    payload: &Value,
) -> Result<Delivered, sqlx::Error> {
    let identified;
    let payload = if text(payload, "message_id").is_some() || !payload.is_object() {
        payload
    } else {
        let mut with_id = payload.clone();
        with_id["message_id"] = json!(format!("{queue}#{msg_id}"));
        identified = with_id;
        &identified
    };
    let message_id = text(payload, "message_id");
    let idempotency_key = text(payload, "idempotency_key");

    let mut tx = service(state).await?;
    let (mine,): (bool,) = sqlx::query_as(
        "select pg_try_advisory_xact_lock(hashtextextended('email-dispatch:' || $1 || ':' || $2::text, 0))",
    )
    .bind(queue)
    .bind(msg_id)
    .fetch_one(&mut *tx)
    .await?;
    // Two entries in the queue can carry the same message id or the same idempotency key. Whoever holds these
    // decides for all of them; the other worker leaves its entry for a later pass, when the outcome is on record.
    if !mine || !try_lock(&mut tx, "id", message_id).await? || !try_lock(&mut tx, "key", idempotency_key).await? {
        return Ok(Delivered::NotSent);
    }

    // Too old to be worth sending (a reset link that arrives an hour late helps nobody).
    let queued_at = text(payload, "queued_at").and_then(|v| DateTime::parse_from_rfc3339(v).ok());
    if queued_at.is_some_and(|at| Utc::now() - at.with_timezone(&Utc) > Duration::minutes(ttl_minutes)) {
        set_aside(
            &mut tx,
            queue,
            msg_id,
            payload,
            &format!("TTL exceeded ({ttl_minutes} minutes)"),
        )
        .await?;
        tx.commit().await?;
        return Ok(Delivered::NotSent);
    }
    // A message that cannot be addressed or has nothing to say can never be sent.
    let (Some(to), Some(subject)) = (
        text(payload, "to").filter(|to| single_address(to)),
        text(payload, "subject"),
    ) else {
        set_aside(
            &mut tx,
            queue,
            msg_id,
            payload,
            "not a sendable message (recipient or subject)",
        )
        .await?;
        tx.commit().await?;
        return Ok(Delivered::NotSent);
    };
    let (html, plain) = (text(payload, "html"), text(payload, "text"));
    if html.is_none() && plain.is_none() {
        set_aside(&mut tx, queue, msg_id, payload, "not a sendable message (no body)").await?;
        tx.commit().await?;
        return Ok(Delivered::NotSent);
    }
    // a subject is one line
    let subject: String = subject.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let recipient = to.to_lowercase();
    let tenant_id = text(payload, "tenant_id").and_then(|id| Uuid::parse_str(id).ok());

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
    if failures >= MAX_RETRIES {
        let reason = format!("Max retries ({MAX_RETRIES}) exceeded (attempted {failures} times)");
        set_aside(&mut tx, queue, msg_id, payload, &reason).await?;
        tx.commit().await?;
        return Ok(Delivered::NotSent);
    }
    if already_sent {
        if remove(&mut tx, queue, msg_id).await? {
            tracing::warn!(queue, msg_id, "email: already logged as sent, dropped");
        }
        tx.commit().await?;
        return Ok(Delivered::NotSent);
    }
    if key_sent {
        let why = "an email with this idempotency key was already sent";
        if remove(&mut tx, queue, msg_id).await? {
            log(&mut tx, queue, payload, "duplicate", Some(why)).await?;
        }
        tx.commit().await?;
        return Ok(Delivered::NotSent);
    }
    if let Some(reason) = suppressed.filter(|reason| queue != "auth_emails" || reason != "unsubscribe") {
        let why = format!("recipient suppressed ({reason})");
        if remove(&mut tx, queue, msg_id).await? {
            log(&mut tx, queue, payload, "suppressed", Some(&why)).await?;
        }
        tx.commit().await?;
        return Ok(Delivered::NotSent);
    }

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
    let field = |name: &str| {
        sender
            .as_ref()
            .and_then(|s| s.get(name))
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    let mode = field("mode");
    if mode.as_deref() == Some("hold") {
        sqlx::query("select public.hold_tenant_email($1, $2, $3, $4)")
            .bind(tenant_id)
            .bind(queue)
            .bind(payload)
            .bind(field("domain_id").and_then(|id| Uuid::parse_str(&id).ok()))
            .execute(&mut *tx)
            .await?;
        remove(&mut tx, queue, msg_id).await?;
        tx.commit().await?;
        return Ok(Delivered::NotSent);
    }
    let tenant_address = field("from_address").filter(|a| mode.as_deref() == Some("tenant") && single_address(a));
    let (from, sender_kind, configuration_set) = match tenant_address {
        Some(address) => (
            format_from(&field("from_name").unwrap_or_default(), &address),
            "tenant",
            field("configuration_set").or_else(|| state.config.ses_configuration_set.clone()),
        ),
        None => {
            let (from, replaced) = platform_from(text(payload, "from").unwrap_or_default());
            if replaced {
                tracing::warn!(
                    queue,
                    msg_id,
                    "email: From was not a platform address, sent from the platform sender"
                );
            }
            (from, "platform", state.config.ses_configuration_set.clone())
        }
    };
    // the message's own reply-to when it is a usable address, otherwise the tenant's
    let reply_to = text(payload, "reply_to")
        .filter(|r| single_address(r))
        .map(str::to_string)
        .or_else(|| field("reply_to").filter(|r| single_address(r)));

    // One-click unsubscribe (RFC 8058) on everything except account emails.
    let mut headers = Vec::new();
    if queue != "auth_emails" {
        let token = match text(payload, "unsubscribe_token") {
            Some(token) => Some(token.to_string()),
            None => unsubscribe_token(&mut tx, &recipient).await?,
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
        subject: &subject,
        html,
        text: plain,
        reply_to: reply_to.as_deref(),
        headers,
        configuration_set: configuration_set.as_deref(),
        tenant_id,
    };
    let label = text(payload, "label").unwrap_or(queue);
    match send(state, &mail, sender_kind == "tenant").await {
        Ok(provider_message_id) => {
            let sent = SentRecord {
                queue,
                msg_id,
                message_id,
                label,
                to,
                idempotency_key,
                tenant_id,
                provider_message_id: &provider_message_id,
                sender_kind,
            };
            // "sent" and the removal from the queue stand or fall together, under the message's lock
            let recorded = match record_sent_keeping_lock(&mut tx, &sent).await {
                Ok(()) => tx.commit().await,
                Err(e) => Err(e),
            };
            if let Err(first) = recorded {
                // SES has the message. Not recording that would send it again, so try hard to record it.
                tracing::error!(error = %first, queue, msg_id, "email: sent but not recorded, trying again");
                let mut attempt = 0;
                loop {
                    attempt += 1;
                    tokio::time::sleep(std::time::Duration::from_millis(300 * attempt)).await;
                    let again = async {
                        let mut tx = service(state).await?;
                        record_sent_keeping_lock(&mut tx, &sent).await?;
                        tx.commit().await
                    };
                    match again.await {
                        Ok(()) => break,
                        Err(e) if attempt >= 4 => {
                            tracing::error!(error = %e, queue, msg_id, "email: SENT BUT NOT RECORDED: it will be sent again");
                            return Err(e);
                        }
                        Err(_) => {}
                    }
                }
            }
            Ok(Delivered::Sent)
        }
        Err(SendError::Pause { seconds, why, detail }) => {
            // Not this message's fault: it is not counted against it. Everything waits.
            tracing::error!(queue, msg_id, why, detail, "email: sending paused");
            drop(tx);
            // The pass stops whatever happens to the bookkeeping below.
            if let Err(e) = pause(state, seconds).await {
                tracing::error!(error = %e, "email: the pause could not be recorded");
            }
            // Noted against the message, not as a failure: a message that is in front every time sending pauses
            // is moved to the back of its batch (see `drain`).
            let noted = async {
                let mut tx = service(state).await?;
                log(
                    &mut tx,
                    queue,
                    payload,
                    "rate_limited",
                    Some(&format!("{why}: {detail}")),
                )
                .await?;
                tx.commit().await
            };
            if let Err(e) = noted.await {
                tracing::error!(error = %e, "email: the pause could not be noted against the message");
            }
            Ok(Delivered::Stop(why))
        }
        Err(SendError::Rejected(detail)) => {
            tracing::error!(queue, msg_id, detail, "email: SES rejected the message");
            log(&mut tx, queue, payload, "failed", Some(&detail)).await?;
            // it stays claimed, becomes visible again, and is tried again
            tx.commit().await?;
            Ok(Delivered::Rejected {
                platform_sender: sender_kind == "platform",
            })
        }
    }
}

struct SentRecord<'a> {
    queue: &'a str,
    msg_id: i64,
    message_id: Option<&'a str>,
    label: &'a str,
    to: &'a str,
    idempotency_key: Option<&'a str>,
    tenant_id: Option<Uuid>,
    provider_message_id: &'a str,
    sender_kind: &'a str,
}

/// Record "sent" inside the transaction that holds the message's locks, trying again there if it fails (the locks
/// are kept across a savepoint). A "sent" row that already exists for this id or key counts as recorded.
async fn record_sent_keeping_lock(
    tx: &mut Transaction<'_, Postgres>,
    sent: &SentRecord<'_>,
) -> Result<(), sqlx::Error> {
    let mut attempt = 0;
    loop {
        attempt += 1;
        sqlx::query("savepoint record_sent").execute(&mut **tx).await?;
        let error = match record_sent(tx, sent).await {
            Ok(()) => return Ok(()),
            Err(e) => e,
        };
        sqlx::query("rollback to savepoint record_sent")
            .execute(&mut **tx)
            .await?;
        let already = error
            .as_database_error()
            .is_some_and(|e| e.code().as_deref() == Some("23505"));
        if already {
            remove(tx, sent.queue, sent.msg_id).await?;
            return Ok(());
        }
        if attempt >= 3 {
            return Err(error);
        }
        tokio::time::sleep(std::time::Duration::from_millis(200 * attempt)).await;
    }
}

async fn record_sent(tx: &mut Transaction<'_, Postgres>, sent: &SentRecord<'_>) -> Result<(), sqlx::Error> {
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, \
                                            idempotency_key, tenant_id, provider_message_id, sender_kind) \
         values ($1, $2, $3, 'sent', $4, $5, nullif($6, ''), $7)",
    )
    .bind(sent.message_id)
    .bind(sent.label)
    .bind(sent.to)
    .bind(sent.idempotency_key)
    .bind(sent.tenant_id)
    .bind(sent.provider_message_id)
    .bind(sent.sender_kind)
    .execute(&mut **tx)
    .await?;
    remove(tx, sent.queue, sent.msg_id).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_platform_message_is_only_ever_sent_from_a_platform_address() {
        const P: &str = "noreply@notify.prtcas.com.au";
        // an address on the platform's domains is kept; the value is rebuilt around it all the same
        for (ours, built) in [
            (
                "ProtectorCare <noreply@notify.prtcas.com.au>",
                "\"ProtectorCare\" <noreply@notify.prtcas.com.au>",
            ),
            (
                "\"Billing, ProtectorCare\" <billing@prtcas.com.au>",
                "\"Billing, ProtectorCare\" <billing@prtcas.com.au>",
            ),
            (
                "noreply@notify.protectorcare.com.au",
                "noreply@notify.protectorcare.com.au",
            ),
            ("  X  <A@PRTCAS.COM.AU> ", "\"X\" <A@PRTCAS.COM.AU>"),
        ] {
            assert_eq!(platform_from(ours), (built.to_string(), false), "{ours}");
        }
        let replaced = [
            ("Acme Care <hello@acme.example.test>", format!("\"Acme Care\" <{P}>")),
            ("hello@acme.example.test", P.to_string()),
            // a domain that merely ends with, or contains, ours
            ("X <a@evilprtcas.com.au>", format!("\"X\" <{P}>")),
            ("X <a@prtcas.com.au.evil.example.test>", format!("\"X\" <{P}>")),
            ("X <a@prtcas.com.au.>", format!("\"X\" <{P}>")),
            // Two addresses, with ours last: whichever a mail system would pick, it is not passed through.
            ("a@prtcas.com.au, b@evil.example.test", P.to_string()),
            (
                "\"Acme\" <billing@tenant-b.example.test>, <x@prtcas.com.au>",
                format!("\"Acme\" <{P}>"),
            ),
            ("<a@tenant-b.example.test> <x@prtcas.com.au>", P.to_string()),
            ("X <a@tenant-b.example.test> <x@prtcas.com.au>", format!("\"X\" <{P}>")),
            ("a@tenant-b.example.test <x@prtcas.com.au>", P.to_string()),
            // comments, groups and routes that a mail system might read an address out of
            ("X <x(a@tenant-b.example.test)@prtcas.com.au>", format!("\"X\" <{P}>")),
            ("X <@tenant-b.example.test:x@prtcas.com.au>", format!("\"X\" <{P}>")),
            ("", P.to_string()),
            ("not an address", format!("\"not an address\" <{P}>")),
        ];
        for (from, expected) in replaced {
            assert_eq!(platform_from(from), (expected, true), "{from}");
        }
        // a line break cannot ride along, whatever else the value says
        for from in [
            "X\r\nBcc: a@evil.example.test <noreply@notify.prtcas.com.au>",
            "X <noreply@notify.prtcas.com.au>\r\nBcc: a@evil.example.test",
        ] {
            let (built, _) = platform_from(from);
            assert!(!built.contains('\r') && !built.contains('\n'), "{built}");
            assert!(built == P || built.ends_with(&format!("<{P}>")), "{built}");
            assert_eq!(built.matches('@').count(), 1, "{built}");
        }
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
            "\"A Bcc: b y.test\" <a@x.test>"
        );
        assert_eq!(format_from("Café", "a@x.test"), "=?UTF-8?B?Q2Fmw6k=?= <a@x.test>");
        // a name cannot look like an address, or carry an encoded word for a mail app to decode into one
        assert_eq!(
            format_from("billing@bank.example", "a@x.test"),
            "\"billing bank.example\" <a@x.test>"
        );
        let smuggled = format_from("=?UTF-8?B?PGJAeS50ZXN0Pg==?=", "a@x.test");
        assert!(
            !smuggled.contains("=?") && !smuggled.contains("?=") && smuggled.ends_with("\" <a@x.test>"),
            "{smuggled}"
        );
        // and it is cut at a sensible length
        let long = format_from(&"Acme Care ".repeat(20), "a@x.test");
        assert!(long.len() <= MAX_DISPLAY_NAME_CHARS + "\"\" <a@x.test>".len(), "{long}");
        assert!(
            long.ends_with("Care\" <a@x.test>") || long.ends_with("Acme\" <a@x.test>"),
            "{long}"
        );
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
            "a(b@y.test)@x.test",
            "@y.test:a@x.test",
            "[a@x.test]",
        ] {
            assert!(!single_address(bad), "{bad:?}");
        }
    }
}
