//! `ses-sns-events`: Amazon SES tells us, through an SNS topic, that an email bounced or was reported as spam.
//!
//! Ported from `supabase/functions/ses-sns-events`. Anyone on the internet can post here, so nothing is believed
//! until it is proven to come from the one topic this service is set up for:
//!
//! - `SES_SNS_TOPIC_ARN` names the topic. Unset, everything is refused; a message naming another topic is refused.
//! - The message's signature must verify against a certificate fetched over HTTPS from Amazon's own SNS address
//!   (`src/sns.rs`). The address a message names for its certificate is only ever one of those.
//! - A subscription is confirmed only by visiting an address on Amazon's SNS, which is part of what was signed.
//!
//! A permanent bounce or a complaint puts each recipient on the suppression list (the dispatcher then sends them
//! nothing) and records the feedback against the tenant that sent the message, which is what pauses a tenant's
//! sending domain when too much of its mail bounces. Both are one transaction. A database failure answers 500,
//! so SNS delivers the message again; handling the same message twice changes nothing.

use crate::sns::{self, Kind, SnsMessage};
use crate::{AppState, email_dispatch};
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Value, json};

/// A message names at most this many recipients that are acted on.
const MAX_RECIPIENTS: usize = 50;
/// Certificates kept, and the largest one accepted.
const MAX_CERTIFICATES: usize = 8;
const MAX_CERTIFICATE_BYTES: usize = 64 * 1024;
const FETCH_SECONDS: u64 = 10;

type Answer = (StatusCode, &'static str);

/// The address actually fetched for an Amazon address a message named: the same one, unless tests have pointed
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

/// The public key of the certificate at an Amazon SNS address, fetched once and kept.
async fn signing_key(state: &AppState, address: &reqwest::Url) -> Result<Vec<u8>, String> {
    let name = address.as_str().to_string();
    if let Some(key) = state.sns_keys.lock().ok().and_then(|keys| keys.get(&name).cloned()) {
        return Ok(key);
    }
    let url = reachable(state, address).ok_or("no address to fetch the certificate from")?;
    let response = state
        .outbound
        .get(url)
        .timeout(std::time::Duration::from_secs(FETCH_SECONDS))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| format!("certificate fetch failed: {}", e.without_url()))?;
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("certificate fetch failed: {}", e.without_url()))?;
    if bytes.len() > MAX_CERTIFICATE_BYTES {
        return Err("certificate is too large".into());
    }
    let der = sns::certificate_der(&String::from_utf8_lossy(&bytes)).ok_or("certificate is not PEM")?;
    let key = sns::public_key_of_certificate(&der)
        .ok_or("certificate has no readable public key")?
        .to_vec();
    if let Ok(mut keys) = state.sns_keys.lock() {
        // Amazon uses a handful of certificates; anything beyond that is not worth remembering
        if keys.len() >= MAX_CERTIFICATES {
            keys.clear();
        }
        keys.insert(name, key.clone());
    }
    Ok(key)
}

pub(crate) async fn handle(State(state): State<AppState>, body: Bytes) -> Answer {
    let Some(topic) = state.config.ses_sns_topic_arn.as_deref() else {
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
    let Some(certificate) = sns::certificate_address(certificate) else {
        return (StatusCode::FORBIDDEN, "untrusted signing certificate URL");
    };
    let key = match signing_key(&state, &certificate).await {
        Ok(key) => key,
        Err(e) => {
            tracing::error!(error = e, "ses-sns-events: signature check failed");
            return (StatusCode::INTERNAL_SERVER_ERROR, "could not verify signature");
        }
    };
    if !sns::signature_is_good(&message, &key) {
        return (StatusCode::FORBIDDEN, "invalid signature");
    }

    match kind {
        "SubscriptionConfirmation" => {
            // the address is part of what was signed, and still only ever Amazon's
            let Some(confirm) = message.subscribe_url.as_deref().and_then(sns::subscribe_address) else {
                return (StatusCode::BAD_REQUEST, "invalid SubscribeURL");
            };
            let Some(url) = reachable(&state, &confirm) else {
                return (StatusCode::INTERNAL_SERVER_ERROR, "confirmation failed");
            };
            let confirmed = state
                .outbound
                .get(url)
                .timeout(std::time::Duration::from_secs(FETCH_SECONDS))
                .send()
                .await
                .and_then(reqwest::Response::error_for_status);
            if let Err(e) = confirmed {
                tracing::error!(error = %e.without_url(), "ses-sns-events: subscription confirmation failed");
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

async fn notification(state: &AppState, message: &SnsMessage) -> Answer {
    let feedback = sns::feedback(message.message.as_deref().unwrap_or_default());
    // only what is one plain address is acted on, and only so many of them
    let recipients: Vec<String> = feedback
        .suppress
        .iter()
        .filter(|address| email_dispatch::single_address(address))
        .take(MAX_RECIPIENTS)
        .cloned()
        .collect();
    let kind = match feedback.kind {
        Kind::Bounce => "bounce",
        Kind::Complaint => "complaint",
        // deliveries, opens and the like
        Kind::Other => return (StatusCode::OK, "ignored"),
    };
    if recipients.is_empty() {
        // a bounce that is not permanent, or one naming nobody usable
        return (StatusCode::OK, "ignored");
    }
    let mut metadata = json!({
        "source": "ses-sns",
        "sns_message_id": message.message_id,
        "ses_message_id": feedback.ses_message_id,
    });
    if let (Some(metadata), Some(detail)) = (metadata.as_object_mut(), feedback.detail.as_object()) {
        metadata.extend(detail.clone());
    }

    let recorded = async {
        let mut tx = state.pool.begin().await?;
        sqlx::query(
            "select set_config('role', 'service_role', true), set_config('statement_timeout', '10s', true), \
                    set_config('lock_timeout', '3s', true)",
        )
        .execute(&mut *tx)
        .await?;
        // An address already listed for a plain unsubscribe is re-marked: account emails ignore unsubscribes,
        // and must not keep going to an address that bounces or complains.
        sqlx::query(
            "insert into public.suppressed_emails (email, reason, metadata) \
             select address, $2, $3 from unnest($1::text[]) as address \
             on conflict (email) do update set reason = excluded.reason, metadata = excluded.metadata",
        )
        .bind(&recipients)
        .bind(kind)
        .bind(&metadata)
        .execute(&mut *tx)
        .await?;
        // Recorded against the sending tenant (by the SES id stored when the message was sent, else its tag),
        // once per message and recipient; this is also what pauses a tenant's domain over the limits.
        let (result,): (Option<Value>,) = sqlx::query_as("select public.record_email_feedback($1, $2, $3, $4, $5)")
            .bind(feedback.ses_message_id.as_deref().or(message.message_id.as_deref()))
            .bind(kind)
            .bind(&recipients)
            .bind(&metadata)
            .bind(feedback.tenant_tag.as_deref())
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
            tracing::error!(error = %e, "ses-sns-events: could not record feedback");
            (StatusCode::INTERNAL_SERVER_ERROR, "feedback record failed")
        }
    }
}
