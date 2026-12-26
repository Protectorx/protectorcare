//! Time-based second factors, compatible with the browser's auth-js MFA API.
//!
//! The browser calls `/auth/v1/factors`, `/challenge`, `/verify` and `/unenroll` with the
//! access token of an existing session. Challenges are bound to that user, session and factor.
//! A successful verification upgrades that session in place, preserves its authentication-method
//! history, rotates its refresh token, and ends the account's other AAL1 sessions as Supabase does.
//!
//! The database functions own every privileged transition. The sign-in login never receives direct
//! access to factor secrets, challenges or failed-attempt rows.

use crate::signin;
use crate::{AppState, auth::Caller, error::ApiError};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use hmac::{Hmac, KeyInit, Mac};
use serde::Deserialize;
use serde_json::{Value, json};
use sha1::Sha1;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

const CHALLENGE_SECONDS: i64 = 5 * 60;
const MAX_FAILED_CODES: i64 = 10;
const FAILURE_WINDOW_SECONDS: i64 = 15 * 60;
const MAX_CHALLENGES: i64 = 30;
const MAX_NAME_CHARS: usize = 100;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/factors", post(enroll))
        .route("/factors/{factor_id}", delete(unenroll))
        .route("/factors/{factor_id}/challenge", post(challenge))
        .route("/factors/{factor_id}/verify", post(verify))
}

fn bad_request(code: &'static str, message: &'static str) -> ApiError {
    ApiError::refused(StatusCode::BAD_REQUEST, code, message)
}

fn unprocessable(code: &'static str, message: &'static str) -> ApiError {
    ApiError::refused(StatusCode::UNPROCESSABLE_ENTITY, code, message)
}

fn too_many(message: &'static str) -> ApiError {
    ApiError::refused(StatusCode::TOO_MANY_REQUESTS, "over_request_rate_limit", message)
}

fn factor_id(typed: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(typed).map_err(|_| unprocessable("mfa_factor_not_found", "MFA factor not found"))
}

/// Sanitized factor metadata embedded in `User.factors`. auth-js uses this both for listFactors()
/// and for AAL discovery; the secret is deliberately absent.
pub(crate) async fn factors_json(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    session_id: Uuid,
) -> Result<Value, ApiError> {
    let (factors,): (Option<Value>,) = sqlx::query_as("select auth.mfa_factors_json($1, $2)")
        .bind(user_id)
        .bind(session_id)
        .fetch_one(&mut **tx)
        .await?;
    factors.filter(Value::is_array).ok_or(ApiError::session_ended())
}

#[derive(Deserialize)]
struct EnrollBody {
    friendly_name: Option<String>,
    factor_type: Option<String>,
    issuer: Option<String>,
}

fn bounded_name(value: Option<String>, default: Option<&str>) -> Result<Option<String>, ApiError> {
    let value = value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .or_else(|| default.map(str::to_string));
    if value
        .as_ref()
        .is_some_and(|v| v.chars().count() > MAX_NAME_CHARS || v.chars().any(char::is_control))
    {
        return Err(bad_request(
            "validation_failed",
            "MFA names must be at most 100 characters",
        ));
    }
    Ok(value)
}

fn encoded_pairs(pairs: &[(&str, &str)]) -> String {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in pairs {
        serializer.append_pair(key, value);
    }
    serializer.finish()
}

fn enrollment_uri(issuer: &str, email: &str, secret: &str) -> String {
    // This is a URI path label, not a form field: spaces are %20, never '+'.
    let label = url::form_urlencoded::byte_serialize(format!("{issuer}:{email}").as_bytes())
        .collect::<String>()
        .replace('+', "%20");
    let query = encoded_pairs(&[
        ("secret", secret),
        ("issuer", issuer),
        ("algorithm", "SHA1"),
        ("digits", "6"),
        ("period", "30"),
    ]);
    format!("otpauth://totp/{label}?{query}")
}

fn qr_svg(uri: &str) -> Result<String, ApiError> {
    let qr = qrcode::QrCode::new(uri.as_bytes()).map_err(|_| ApiError::Internal)?;
    Ok(qr
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(192, 192)
        .build())
}

async fn enroll(
    State(state): State<AppState>,
    caller: Caller,
    body: Result<Json<EnrollBody>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let who = caller.require_signed_in()?;
    let Ok(Json(body)) = body else {
        return Err(bad_request("validation_failed", "The request body must be JSON"));
    };
    if body.factor_type.as_deref() != Some("totp") {
        return Err(bad_request("validation_failed", "factor_type must be totp"));
    }
    let friendly_name = bounded_name(body.friendly_name, None)?;
    let issuer = bounded_name(body.issuer, Some("ProtectorCare"))?.expect("a default issuer is always present");
    let factor_id = Uuid::new_v4();
    let mut secret_bytes = [0u8; 20];
    rand::fill(&mut secret_bytes);
    let secret = base32_encode(&secret_bytes);

    let mut tx = state.auth_pool.begin().await?;
    let outcome: (String,) = sqlx::query_as("select auth.mfa_enroll($1, $2, $3, $4, $5)")
        .bind(who.user_id)
        .bind(who.session_id)
        .bind(factor_id)
        .bind(&friendly_name)
        .bind(&secret)
        .fetch_one(&mut *tx)
        .await?;
    match outcome.0.as_str() {
        "ok" => {}
        "session_ended" => return Err(ApiError::session_ended()),
        "name_conflict" => {
            return Err(unprocessable(
                "mfa_factor_name_conflict",
                "A factor with this friendly name already exists",
            ));
        }
        _ => return Err(ApiError::Internal),
    }
    let account = signin::load_account_in(&mut tx, who.user_id)
        .await?
        .ok_or(ApiError::session_ended())?;
    let email = account.email.as_deref().unwrap_or("account");
    let uri = enrollment_uri(&issuer, email, &secret);
    let qr_code = qr_svg(&uri)?;
    tx.commit().await?;
    Ok(Json(json!({
        "id": factor_id,
        "type": "totp",
        "friendly_name": friendly_name,
        "totp": { "qr_code": qr_code, "secret": secret, "uri": uri },
    })))
}

async fn challenge(
    State(state): State<AppState>,
    Path(typed_factor): Path<String>,
    caller: Caller,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let who = caller.require_signed_in()?;
    let factor_id = factor_id(&typed_factor)?;
    // TOTP has no body fields. auth-js includes its camel-case factorId here; ignoring that is
    // intentional, while malformed JSON and non-object bodies remain contract errors.
    match body {
        Ok(Json(Value::Object(_))) => {}
        Ok(Json(_)) | Err(_) => {
            return Err(bad_request(
                "validation_failed",
                "The request body must be a JSON object",
            ));
        }
    }
    let mut tx = state.auth_pool.begin().await?;
    let (result,): (Value,) = sqlx::query_as("select auth.mfa_challenge($1, $2, $3, $4, $5::text::interval, $6)")
        .bind(who.user_id)
        .bind(who.session_id)
        .bind(factor_id)
        .bind(Uuid::new_v4())
        .bind(format!("{CHALLENGE_SECONDS} seconds"))
        .bind(MAX_CHALLENGES)
        .fetch_one(&mut *tx)
        .await?;
    let status = result["status"].as_str().unwrap_or_default();
    match status {
        "ok" => {
            let expires_at = result["expires_at"].as_i64().ok_or(ApiError::Internal)?;
            let id = result["id"].as_str().ok_or(ApiError::Internal)?;
            tx.commit().await?;
            Ok(Json(json!({ "id": id, "type": "totp", "expires_at": expires_at })))
        }
        "session_ended" => Err(ApiError::session_ended()),
        "not_found" => Err(unprocessable("mfa_factor_not_found", "MFA factor not found")),
        "rate_limited" => Err(too_many("Too many MFA challenges. Try again later.")),
        _ => Err(ApiError::Internal),
    }
}

#[derive(Deserialize)]
struct VerifyBody {
    challenge_id: Option<String>,
    code: Option<String>,
}

async fn verify(
    State(state): State<AppState>,
    Path(typed_factor): Path<String>,
    caller: Caller,
    body: Result<Json<VerifyBody>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let who = caller.require_signed_in()?;
    let factor_id = factor_id(&typed_factor)?;
    let Ok(Json(body)) = body else {
        return Err(bad_request("validation_failed", "The request body must be JSON"));
    };
    let challenge_id = body
        .challenge_id
        .as_deref()
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(|| {
            unprocessable(
                "mfa_factor_not_found",
                "MFA factor with the provided challenge ID not found",
            )
        })?;
    let code = body.code.unwrap_or_default();
    let now = Utc::now();

    // The account, session, factor and challenge locks are taken in one fixed order by the SQL
    // function. Concurrent verifications therefore consume one challenge exactly once, and failed
    // codes on different challenges cannot race past the per-factor limit.
    let mut tx = state.auth_pool.begin().await?;
    let (context,): (Value,) =
        sqlx::query_as("select auth.mfa_begin_verification($1, $2, $3, $4, $5, $6::text::interval)")
            .bind(who.user_id)
            .bind(who.session_id)
            .bind(factor_id)
            .bind(challenge_id)
            .bind(MAX_FAILED_CODES)
            .bind(format!("{FAILURE_WINDOW_SECONDS} seconds"))
            .fetch_one(&mut *tx)
            .await?;
    match context["status"].as_str().unwrap_or_default() {
        "ok" => {}
        "session_ended" => return Err(ApiError::session_ended()),
        "not_found" => {
            return Err(unprocessable(
                "mfa_factor_not_found",
                "MFA factor with the provided challenge ID not found",
            ));
        }
        "replayed" => {
            return Err(unprocessable(
                "mfa_challenge_replayed",
                "MFA challenge has already been used",
            ));
        }
        "expired" => {
            return Err(unprocessable(
                "mfa_challenge_expired",
                "MFA challenge has expired; create a new challenge",
            ));
        }
        "rate_limited" => return Err(too_many("Too many MFA attempts. Try again later.")),
        _ => return Err(ApiError::Internal),
    }

    let matched = context["secret"].as_str().is_some_and(|secret| {
        code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()) && totp_matches(secret, &code, now)
    });
    let amr_entry = json!({ "method": "totp", "timestamp": now.timestamp() });
    let outcome: (String,) = sqlx::query_as("select auth.mfa_finish_verification($1, $2, $3, $4, $5, $6)")
        .bind(who.user_id)
        .bind(who.session_id)
        .bind(factor_id)
        .bind(challenge_id)
        .bind(matched)
        .bind(&amr_entry)
        .fetch_one(&mut *tx)
        .await?;
    if outcome.0 == "invalid" {
        // The failed attempt is counted even though the route refuses the request.
        tx.commit().await?;
        return Err(unprocessable("mfa_verification_failed", "Invalid TOTP code entered"));
    }
    if outcome.0 != "verified" {
        return Err(ApiError::Internal);
    }

    // A refresh token issued while this session was AAL1 must not become an AAL2 credential. The
    // SQL transition removed the old tokens; this is the only successor, delivered in this answer.
    let refresh_token = signin::random_token();
    signin::store_refresh_token(&mut tx, &refresh_token, who.session_id, None).await?;
    let account = signin::load_account_in(&mut tx, who.user_id)
        .await?
        .ok_or(ApiError::session_ended())?;
    let factors = factors_json(&mut tx, who.user_id, who.session_id).await?;
    let (aal, amr): (String, Value) =
        sqlx::query_as("select aal, amr from auth.sessions where id = $1 and user_id = $2")
            .bind(who.session_id)
            .bind(who.user_id)
            .fetch_one(&mut *tx)
            .await?;
    let response = signin::session_response(
        &state,
        &account,
        who.session_id,
        &aal,
        &amr,
        factors,
        refresh_token,
        now,
    )?;
    tx.commit().await?;
    Ok(Json(response))
}

async fn unenroll(
    State(state): State<AppState>,
    Path(typed_factor): Path<String>,
    caller: Caller,
) -> Result<Json<Value>, ApiError> {
    let who = caller.require_signed_in()?;
    let factor_id = factor_id(&typed_factor)?;
    let mut tx = state.auth_pool.begin().await?;
    let outcome: (String,) = sqlx::query_as("select auth.mfa_unenroll($1, $2, $3)")
        .bind(who.user_id)
        .bind(who.session_id)
        .bind(factor_id)
        .fetch_one(&mut *tx)
        .await?;
    match outcome.0.as_str() {
        "ok" => {
            tx.commit().await?;
            Ok(Json(json!({ "id": factor_id })))
        }
        "session_ended" => Err(ApiError::session_ended()),
        "not_found" => Err(unprocessable("mfa_factor_not_found", "MFA factor not found")),
        "aal2_required" => Err(unprocessable(
            "insufficient_aal",
            "AAL2 required to unenroll verified factor",
        )),
        _ => Err(ApiError::Internal),
    }
}

/// RFC 4648 base32 without padding, the form authenticator apps display as a setup key.
fn base32_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut out = String::with_capacity(bytes.len().div_ceil(5) * 8);
    let mut buffer = 0u32;
    let mut bits = 0u8;
    for byte in bytes {
        buffer = (buffer << 8) | u32::from(*byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(ALPHABET[((buffer >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(ALPHABET[((buffer << (5 - bits)) & 31) as usize] as char);
    }
    out
}

fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let text = text.trim_end_matches('=');
    if text.is_empty() || text.len() > 128 {
        return None;
    }
    let mut out = Vec::with_capacity(text.len() * 5 / 8);
    let mut buffer = 0u32;
    let mut bits = 0u8;
    for byte in text.bytes() {
        let upper = byte.to_ascii_uppercase();
        let value = match upper {
            b'A'..=b'Z' => upper - b'A',
            b'2'..=b'7' => upper - b'2' + 26,
            _ => return None,
        };
        buffer = (buffer << 5) | u32::from(value);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 255) as u8);
        }
    }
    Some(out)
}

fn hotp(secret: &[u8], counter: u64) -> String {
    let mut mac = Hmac::<Sha1>::new_from_slice(secret).expect("HMAC accepts keys of every length");
    mac.update(&counter.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = usize::from(digest[19] & 0x0f);
    let binary = (u32::from(digest[offset] & 0x7f) << 24)
        | (u32::from(digest[offset + 1]) << 16)
        | (u32::from(digest[offset + 2]) << 8)
        | u32::from(digest[offset + 3]);
    format!("{:06}", binary % 1_000_000)
}

fn same_code(left: &str, right: &str) -> bool {
    left.len() == right.len()
        && left
            .bytes()
            .zip(right.bytes())
            .fold(0u8, |different, (a, b)| different | (a ^ b))
            == 0
}

fn totp_matches(secret: &str, code: &str, now: DateTime<Utc>) -> bool {
    let Some(secret) = base32_decode(secret) else {
        return false;
    };
    let current = now.timestamp().div_euclid(30);
    (-1..=1).any(|skew| {
        let counter = current + skew;
        counter >= 0 && same_code(code, &hotp(&secret, counter as u64))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base32_round_trips_the_rfc_secret() {
        let encoded = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        assert_eq!(base32_encode(b"12345678901234567890"), encoded);
        assert_eq!(
            base32_decode(encoded).as_deref(),
            Some(b"12345678901234567890".as_slice())
        );
        assert!(base32_decode("not a secret!").is_none());
    }

    #[test]
    fn totp_matches_the_rfc_6238_sha1_vectors() {
        let secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        for (seconds, code) in [(59, "287082"), (1_111_111_109, "081804"), (1_234_567_890, "005924")] {
            let at = DateTime::from_timestamp(seconds, 0).unwrap();
            assert!(totp_matches(secret, code, at), "{seconds}");
            assert!(!totp_matches(secret, "000000", at) || code == "000000");
        }
    }

    #[test]
    fn authenticator_uris_encode_the_label_and_query() {
        let uri = enrollment_uri("Protector Care", "ada+test@example.test", "ABC234");
        assert!(uri.starts_with("otpauth://totp/Protector%20Care%3Aada%2Btest%40example.test?"));
        assert!(uri.contains("secret=ABC234"));
        assert!(uri.contains("issuer=Protector+Care"));
        assert!(uri.contains("algorithm=SHA1"));
    }
}
