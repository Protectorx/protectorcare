//! `ses-sns-events`: Amazon SES tells us, through an SNS topic, that an email bounced or was reported as spam.
//!
//! Ported from `supabase/functions/ses-sns-events`. Anyone on the internet can post here, so nothing is believed
//! until it is proven to come from the one topic this service is set up for, and even then only as far as our
//! own records bear it out:
//!
//! - `SES_SNS_TOPIC_ARN` names the topic. Unset, everything is refused; a message naming another topic is refused.
//! - The message's signature must verify against a certificate fetched over HTTPS from that topic's own SNS host,
//!   `sns.<the topic's region>.amazonaws.com`, at the path SNS keeps its certificates under (`src/sns.rs`). No
//!   other host is ever fetched from, whatever a message names.
//! - A subscription is confirmed only by visiting that same host, at an address that is part of what was signed.
//! - A bounce or complaint is acted on only for addresses we have a record of sending that very message to (SES's
//!   id for it, kept when it was sent). An event about a message we did not send, or naming someone it did not go
//!   to, changes nothing. So even a party able to publish to the topic cannot suppress an address of its choosing
//!   or pin bounces on a tenant.
//!
//! A permanent bounce or a complaint puts each such recipient on the suppression list (the dispatcher then sends
//! them nothing) and records the feedback against the tenant that sent the message, which is what pauses a
//! tenant's sending domain when too much of its mail bounces. The suppression is kept even if recording the
//! feedback fails; that failure answers 500, so SNS delivers the event again. Handling an event twice changes
//! nothing.

use crate::sns::{self, Kind, SnsMessage};
use crate::{AppState, email_dispatch};
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Value, json};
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
/// After a certificate could not be fetched or read, how long before its address is tried again.
const RETRY_FAILED_CERTIFICATE_AFTER: Duration = Duration::from_secs(60);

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

pub(crate) async fn handle(State(state): State<AppState>, body: Bytes) -> Answer {
    let Some((topic, host)) = state
        .config
        .ses_sns_topic_arn
        .as_deref()
        .and_then(|topic| Some((topic, sns::host_for_topic(topic)?)))
    else {
        tracing::error!("ses-sns-events: SES_SNS_TOPIC_ARN is not configured, refusing SNS traffic");
        return (StatusCode::SERVICE_UNAVAILABLE, "not configured");
    };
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
    let Some(certificate) = sns::certificate_address(certificate, &host) else {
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
    // only what is one plain address is considered, and only so many of them
    let named: Vec<String> = feedback
        .suppress
        .iter()
        .filter(|address| email_dispatch::single_address(address))
        .take(MAX_RECIPIENTS)
        .cloned()
        .collect();
    let Some(ses_message_id) = feedback
        .ses_message_id
        .as_deref()
        .filter(|id| !id.is_empty() && id.len() <= 200)
    else {
        return (StatusCode::OK, "ignored");
    };
    if named.is_empty() {
        // a bounce that is not permanent, or one naming nobody usable
        return (StatusCode::OK, "ignored");
    }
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
        // Of the addresses the event names, those this very message was sent to, by our own record of sending it.
        let recipients: Vec<(String,)> = sqlx::query_as(
            "select distinct lower(l.recipient_email) from public.email_send_log l \
              where l.provider_message_id = $1 and l.status = 'sent' and lower(l.recipient_email) = any($2)",
        )
        .bind(ses_message_id)
        .bind(&named)
        .fetch_all(&mut *tx)
        .await?;
        let recipients: Vec<String> = recipients.into_iter().map(|(r,)| r).collect();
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
        tracing::warn!("ses-sns-events: an event about a message, or a recipient, we have no record of sending");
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
            // Bad data will be just as bad the next time: there is no point having SNS send it again for days.
            let hopeless = e
                .as_database_error()
                .and_then(|d| d.code().map(|code| code.starts_with("22") || code.starts_with("23")))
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
