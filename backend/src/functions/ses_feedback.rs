//! `ses-sns-events`: Amazon SES tells us, through an SNS topic, that an email bounced or was reported as spam.
//!
//! Ported from `supabase/functions/ses-sns-events`. Anyone on the internet can post here, so nothing is believed
//! until it is proven to come from the one topic this service is set up for, and even then only as far as our
//! own records bear it out:
//!
//! - The address SNS is subscribed with carries a secret (`?key=`, `SES_SNS_URL_KEY`). A request without it is
//!   answered 404 before anything is read or fetched, so a stranger cannot make this service do any work.
//! - `SES_SNS_TOPIC_ARN` names the topic. Unset, everything is refused; a message naming another topic is refused.
//! - The message's signature (SHA-256; the older SHA-1 scheme is refused) must verify against a certificate
//!   fetched over HTTPS from that topic's own SNS host, `sns.<the topic's region>.amazonaws.com`, at the path SNS
//!   keeps its certificates under (`src/sns.rs`). No other host is ever fetched from, whatever a message names.
//! - A subscription is confirmed only by visiting that same host, at an address that is part of what was signed.
//! - A bounce or complaint is acted on only for a message we have a record of sending (SES's id for it, kept when
//!   it was sent), and it suppresses the address our record says that message went to, not whatever address the
//!   event names. So even a party able to publish to the topic cannot suppress an address of its choosing or pin
//!   bounces on a tenant.
//!
//! A permanent bounce or a complaint puts that recipient on the suppression list (the dispatcher then sends them
//! nothing) and records the feedback against the tenant that sent the message, which is what pauses a tenant's
//! sending domain when too much of its mail bounces. The suppression is kept even if recording the feedback
//! fails; that failure answers 500, so SNS delivers the event again (unless the data itself is malformed, which
//! no retry would cure). Handling an event twice changes nothing.

use crate::sns::{self, Kind, SnsMessage};
use crate::{AppState, email_dispatch};
use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

/// A message names at most this many recipients that are acted on.
const MAX_RECIPIENTS: usize = 50;
/// Certificates kept, and the largest one accepted.
const MAX_CERTIFICATES: usize = 8;
const MAX_CERTIFICATE_BYTES: usize = 64 * 1024;
const FETCH_SECONDS: u64 = 10;
/// Certificates fetched at once. A request that cannot get a turn promptly is asked to come back (SNS retries).
pub(crate) const MAX_CERTIFICATE_FETCHES: usize = 2;
const FETCH_TURN_WAIT: Duration = Duration::from_secs(2);
/// After a certificate could not be fetched or read, how long before its address is tried again. Shorter than
/// the gap between SNS's own retries, so one hiccup does not cost an event.
const RETRY_FAILED_CERTIFICATE_AFTER: Duration = Duration::from_secs(10);
/// An event about a message we have no record of sending is asked for again (503) while it is this fresh: the
/// record of sending may simply not be written yet.
const RECORD_MAY_BE_LATE_SECONDS: i64 = 300;

type Answer = (StatusCode, &'static str);

/// The address actually fetched for an address on the topic's SNS host: the same one, unless tests have pointed
/// SNS at a stand-in, in which case its path and query on the stand-in.
fn reachable(state: &AppState, amazon: &reqwest::Url) -> Option<reqwest::Url> {
    let Some(stand_in) = state.config.sns_endpoint.as_deref() else {
        return Some(amazon.clone());
    };
    let mut url = reqwest::Url::parse(stand_in).ok()?;
    url.set_path(amazon.path());
    url.set_query(amazon.query());
    Some(url)
}

/// Fetch an address and return its body, refusing anything but a plain success and anything over the size limit.
async fn fetch(state: &AppState, url: reqwest::Url) -> Result<Vec<u8>, String> {
    let failed = |e: reqwest::Error| format!("fetch failed: {}", e.without_url());
    let mut response = state
        .outbound
        .get(url)
        .timeout(Duration::from_secs(FETCH_SECONDS))
        .send()
        .await
        .map_err(failed)?;
    // a redirect is not followed, and is not a success
    if !response.status().is_success() {
        return Err(format!("fetch answered {}", response.status().as_u16()));
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_CERTIFICATE_BYTES as u64)
    {
        return Err("answer is too large".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(failed)? {
        if body.len() + chunk.len() > MAX_CERTIFICATE_BYTES {
            return Err("answer is too large".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// The public key of the certificate at an address on the topic's SNS host, fetched once and kept. An address
/// that failed is not tried again for a minute, and only a couple are fetched at a time: this happens before a
/// message's signature can be checked, so it must cost a stranger little.
async fn signing_key(state: &AppState, address: &reqwest::Url) -> Result<Vec<u8>, String> {
    let name = address.path().to_string();
    if let Some(key) = state.sns_keys.lock().ok().and_then(|keys| keys.get(&name).cloned()) {
        return Ok(key);
    }
    let failed_recently = state
        .sns_failures
        .lock()
        .ok()
        .and_then(|failures| failures.get(&name).copied())
        .is_some_and(|at| at.elapsed() < RETRY_FAILED_CERTIFICATE_AFTER);
    if failed_recently {
        return Err("this certificate could not be fetched a moment ago".into());
    }
    let Ok(Ok(_turn)) = tokio::time::timeout(FETCH_TURN_WAIT, state.sns_fetches.acquire()).await else {
        return Err("busy fetching certificates".into());
    };
    // someone else may have fetched it while this request waited
    if let Some(key) = state.sns_keys.lock().ok().and_then(|keys| keys.get(&name).cloned()) {
        return Ok(key);
    }
    let fetched = async {
        let url = reachable(state, address).ok_or("no address to fetch the certificate from")?;
        let bytes = fetch(state, url).await?;
        let der = sns::certificate_der(&String::from_utf8_lossy(&bytes)).ok_or("certificate is not PEM")?;
        let key = sns::public_key_of_certificate(&der).ok_or("certificate has no readable public key")?;
        if !sns::usable_key(key) {
            return Err("certificate's key is not a usable RSA key".to_string());
        }
        Ok(key.to_vec())
    };
    match fetched.await {
        Ok(key) => {
            if let Ok(mut keys) = state.sns_keys.lock() {
                // Amazon uses a handful of certificates; anything beyond that is not worth remembering
                if keys.len() >= MAX_CERTIFICATES {
                    keys.clear();
                }
                keys.insert(name, key.clone());
            }
            Ok(key)
        }
        Err(e) => {
            if let Ok(mut failures) = state.sns_failures.lock() {
                failures.retain(|_, at| at.elapsed() < RETRY_FAILED_CERTIFICATE_AFTER);
                if failures.len() < 1000 {
                    failures.insert(name, Instant::now());
                }
            }
            Err(e)
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct Key {
    key: Option<String>,
}

pub(crate) async fn handle(State(state): State<AppState>, Query(given): Query<Key>, body: Bytes) -> Answer {
    let configured = (
        state.config.ses_sns_topic_arn.as_deref(),
        state.config.ses_sns_url_key.as_deref(),
    );
    let (Some(topic), Some(key)) = configured else {
        tracing::error!(
            "ses-sns-events: SES_SNS_TOPIC_ARN and SES_SNS_URL_KEY are not configured, refusing SNS traffic"
        );
        return (StatusCode::SERVICE_UNAVAILABLE, "not configured");
    };
    let Some(host) = sns::host_for_topic(topic) else {
        return (StatusCode::SERVICE_UNAVAILABLE, "not configured");
    };
    // The secret in the subscribed address, compared by digest so that how long the comparison takes says
    // nothing about the secret. Without it this is just a page that does not exist.
    let given = Sha256::digest(given.key.unwrap_or_default().as_bytes());
    if given != Sha256::digest(key.as_bytes()) {
        return (StatusCode::NOT_FOUND, "not found");
    }
    let Ok(message) = serde_json::from_slice::<SnsMessage>(&body) else {
        return (StatusCode::BAD_REQUEST, "invalid JSON");
    };
    let (Some(kind), Some(_), Some(certificate)) = (
        message.r#type.as_deref(),
        message.signature.as_deref(),
        message.signing_cert_url.as_deref(),
    ) else {
        return (StatusCode::BAD_REQUEST, "not an SNS message");
    };
    if message.topic_arn.as_deref() != Some(topic) {
        tracing::warn!("ses-sns-events: message from an unexpected topic");
        return (StatusCode::FORBIDDEN, "unexpected topic");
    }
    // Refusals from here on are logged: SNS does not retry a 4xx, so a refusal of genuine traffic (a set-up
    // mistake) would otherwise lose every event without a trace.
    let Some(certificate) = sns::certificate_address(certificate, &host) else {
        tracing::warn!("ses-sns-events: refused, the signing certificate is not on the topic's own SNS host");
        return (StatusCode::FORBIDDEN, "untrusted signing certificate URL");
    };
    let key = match signing_key(&state, &certificate).await {
        Ok(key) => key,
        Err(e) => {
            tracing::warn!(error = e, "ses-sns-events: signature could not be checked");
            return (StatusCode::INTERNAL_SERVER_ERROR, "could not verify signature");
        }
    };
    if !sns::signature_is_good(&message, &key) {
        tracing::warn!(
            version = message.signature_version.as_deref(),
            "ses-sns-events: refused, the signature does not verify (the topic must use SignatureVersion 2)"
        );
        return (StatusCode::FORBIDDEN, "invalid signature");
    }

    match kind {
        "SubscriptionConfirmation" => {
            // the address is part of what was signed, and still only ever on the topic's own SNS host
            let Some(confirm) = message
                .subscribe_url
                .as_deref()
                .and_then(|url| sns::subscribe_address(url, &host))
            else {
                return (StatusCode::BAD_REQUEST, "invalid SubscribeURL");
            };
            let Some(url) = reachable(&state, &confirm) else {
                return (StatusCode::INTERNAL_SERVER_ERROR, "confirmation failed");
            };
            if let Err(e) = fetch(&state, url).await {
                tracing::error!(error = e, "ses-sns-events: subscription confirmation failed");
                return (StatusCode::BAD_GATEWAY, "confirmation failed");
            }
            tracing::info!("ses-sns-events: subscription confirmed");
            (StatusCode::OK, "confirmed")
        }
        "UnsubscribeConfirmation" => {
            tracing::warn!("ses-sns-events: the topic unsubscribed this endpoint");
            (StatusCode::OK, "ok")
        }
        "Notification" => notification(&state, &message).await,
        _ => (StatusCode::BAD_REQUEST, "unsupported message type"),
    }
}

async fn service(state: &AppState) -> Result<sqlx::Transaction<'static, sqlx::Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '10s', true), \
                set_config('lock_timeout', '3s', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

async fn notification(state: &AppState, message: &SnsMessage) -> Answer {
    let feedback = sns::feedback(message.message.as_deref().unwrap_or_default());
    let kind = match feedback.kind {
        Kind::Bounce => "bounce",
        Kind::Complaint => "complaint",
        // deliveries, opens and the like
        Kind::Other => return (StatusCode::OK, "ignored"),
    };
    // a bounce that is not permanent names nobody to suppress
    if feedback.suppress.is_empty() {
        return (StatusCode::OK, "ignored");
    }
    let Some(ses_message_id) = feedback
        .ses_message_id
        .as_deref()
        .filter(|id| !id.is_empty() && id.len() <= 200)
    else {
        return (StatusCode::OK, "ignored");
    };
    let mut metadata = json!({
        "source": "ses-sns",
        "sns_message_id": message.message_id,
        "ses_message_id": ses_message_id,
    });
    if let (Some(metadata), Some(detail)) = (metadata.as_object_mut(), feedback.detail.as_object()) {
        metadata.extend(detail.clone());
    }

    // First the suppression, committed on its own: whatever happens next, mail stops going to these addresses.
    let suppressed = async {
        let mut tx = service(state).await?;
        // Who that very message went to, by our own record of sending it. The address the event names is not
        // used: a mail server reports the mailbox that finally refused the message, which after an alias or a
        // forward is not the address we sent to (and must stop sending to), and is whatever it cares to say.
        let recipients: Vec<(String,)> = sqlx::query_as(
            "select distinct lower(l.recipient_email) from public.email_send_log l \
              where l.provider_message_id = $1 and l.status = 'sent' limit $2",
        )
        .bind(ses_message_id)
        .bind(MAX_RECIPIENTS as i64)
        .fetch_all(&mut *tx)
        .await?;
        let recipients: Vec<String> = recipients
            .into_iter()
            .map(|(r,)| r)
            .filter(|r| email_dispatch::single_address(r))
            .collect();
        if !recipients.is_empty() {
            // A plain unsubscribe is re-marked (account emails ignore unsubscribes, and must not keep going to
            // an address that bounces or complains), and a complaint outranks a bounce. Nothing is ever
            // weakened: a later bounce does not replace a complaint.
            sqlx::query(
                "insert into public.suppressed_emails (email, reason, metadata) \
                 select address, $2, $3 from unnest($1::text[]) as address \
                 on conflict (email) do update set reason = excluded.reason, metadata = excluded.metadata \
                  where suppressed_emails.reason = 'unsubscribe' \
                     or (excluded.reason = 'complaint' and suppressed_emails.reason <> 'complaint')",
            )
            .bind(&recipients)
            .bind(kind)
            .bind(&metadata)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok::<_, sqlx::Error>(recipients)
    };
    let recipients = match suppressed.await {
        Ok(recipients) => recipients,
        Err(e) => {
            tracing::error!(error = %e, "ses-sns-events: could not write the suppression");
            return (StatusCode::INTERNAL_SERVER_ERROR, "suppression write failed");
        }
    };
    if recipients.is_empty() {
        // No record of sending that message. If the event is fresh, the record may not be written yet (SES can
        // report a bounce within the second): ask SNS to bring it back. Otherwise it is not ours to act on.
        let fresh = message
            .timestamp
            .as_deref()
            .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
            .is_some_and(|at| {
                let age = chrono::Utc::now().signed_duration_since(at).num_seconds();
                (-RECORD_MAY_BE_LATE_SECONDS..=RECORD_MAY_BE_LATE_SECONDS).contains(&age)
            });
        if fresh {
            tracing::warn!("ses-sns-events: no record yet of sending the message an event is about; asked again");
            return (StatusCode::SERVICE_UNAVAILABLE, "no record of that message yet");
        }
        tracing::warn!("ses-sns-events: an event about a message we have no record of sending, ignored");
        return (StatusCode::OK, "ignored");
    }

    // Then the feedback, against the tenant that sent the message (found by SES's id for it; the tag an event
    // carries is not taken into account), once per message and recipient. This is also what pauses a tenant's
    // domain over the limits.
    let recorded = async {
        let mut tx = service(state).await?;
        let (result,): (Option<Value>,) = sqlx::query_as("select public.record_email_feedback($1, $2, $3, $4, null)")
            .bind(ses_message_id)
            .bind(kind)
            .bind(&recipients)
            .bind(&metadata)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(result)
    };
    match recorded.await {
        Ok(result) => {
            let evaluation = result.as_ref().map(|r| &r["evaluation"]);
            if evaluation.is_some_and(|e| e["paused"] == true && e["already"] != true) {
                tracing::warn!("ses-sns-events: a tenant's sending domain was paused automatically");
            }
            (StatusCode::OK, "suppressed")
        }
        Err(e) => {
            // Malformed data (SQLSTATE class 22) will be just as malformed the next time; anything else is
            // worth SNS trying again.
            let hopeless = e
                .as_database_error()
                .and_then(|d| d.code().map(|code| code.starts_with("22")))
                .unwrap_or(false);
            tracing::error!(error = %e, hopeless, "ses-sns-events: suppressed, but the feedback was not recorded");
            if hopeless {
                (StatusCode::OK, "suppressed")
            } else {
                (StatusCode::INTERNAL_SERVER_ERROR, "feedback record failed")
            }
        }
    }
}
