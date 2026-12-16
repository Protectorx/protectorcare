//! `family-portal-feedback`: a family contact rates a visit, or refers someone new to the organisation.
//!
//! Ported from `supabase/functions/family-portal-feedback`. Same requests and answer (`{ success: true }`). The
//! contact is found as `family` describes (a signed-in family login, or `access_token` in the body).
//!
//! - `{ shift_id?, rating: "positive" | "issue", comment? }`: a `family_portal_feedback` row for the contact's
//!   participant. An issue also puts a note on the care team's activity timeline.
//! - `{ action: "referral", referral: { name, phone?, address?, notes?, care_type? } }`: a `worker_referrals` row
//!   (`referral_type` client, `source` family, pending), for the contact's organisation.
//!
//! Different from the edge function, on purpose:
//!
//! - `shift_id` must be one of the contact's participant's visits in their organisation (404 `Shift not found`).
//!   The edge function wrote any id it was given, as the service, past the schema's rule that a rating's visit
//!   belongs to its organisation, so feedback and an issue note could be pinned to anyone's visit.
//! - An issue's timeline note names the new rating (`entity_type` family_feedback, `entity_id` the rating's id,
//!   as the schema's reference map has it); it named the participant, so it pointed at nothing. The note is
//!   written in the same transaction as the rating: both are saved or neither (its failure was ignored).
//! - Every field is checked: text only, trimmed, `comment` and `notes` at most 2,000 characters, `name` 2 to 200,
//!   `phone` 50, `address` 500, no NUL character; `care_type` one of the two the form offers (`ndis`,
//!   `aged_care`; none means `ndis`, as before). 400 with what is wrong.
//! - At most 30 submissions an hour and 100 a day per contact, ratings and referrals together (429). There was
//!   no limit, so a token holder could fill the organisation's referrals, ratings and timeline.
//! - A record with no participant cannot rate a visit (404 `Portal user has no subject`; it was 500).
//! - Origins are the service's `ALLOWED_ORIGINS`, not any.
//!
//! The portal shows none of the new refusals' words (it reads `error` only from a successful answer): a 400 or a
//! 429 appears as a generic failure. Its form fields have no length limits of their own.
//!
//! Kept as it was: a referral's `submitted_by` is the family record's id (there is no staff login behind it); a
//! `shift_id` of 0, like an empty one, is general feedback.

use super::FnError;
use super::family::{self, FamilyUser};
use crate::net::ClientIp;
use crate::{AppState, auth::Caller, error::ApiError};
use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// Submissions per contact: (endpoint, most, window in seconds).
const LIMITS: [(&str, i32, i32); 2] = [
    ("family-portal-feedback:hour", 30, 3600),
    ("family-portal-feedback:day", 100, 86_400),
];
const CARE_TYPES: [&str; 2] = ["ndis", "aged_care"];

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

fn bad(message: &str) -> FnError {
    error(StatusCode::BAD_REQUEST, message)
}

fn failed(message: &'static str) -> impl Fn(sqlx::Error) -> FnError {
    move |e| {
        tracing::error!(error = %e, "family-portal-feedback: {message}");
        error(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}

/// An optional text field: absent, null or blank is none; otherwise trimmed text of at most `max` characters.
fn text(value: Option<&Value>, label: &str, max: usize) -> Result<Option<String>, FnError> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let s = s.trim();
            if s.contains('\0') {
                Err(bad(&format!("{label} contains a character that cannot be saved")))
            } else if s.is_empty() {
                Ok(None)
            } else if s.chars().count() > max {
                Err(bad(&format!("{label} is too long ({max} characters at most)")))
            } else {
                Ok(Some(s.to_string()))
            }
        }
        Some(_) => Err(bad(&format!("{label} must be text"))),
    }
}

/// `POST /functions/v1/family-portal-feedback`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    ip: ClientIp,
    body: Bytes,
) -> Result<Json<Value>, FnError> {
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let family = family::resolve(&state, caller, &ip.bucket, body.get("access_token"), 1)
        .await
        .map_err(failed("Internal server error"))?;
    let (contact, tx) = family.contact()?;
    if body.get("action").and_then(Value::as_str) == Some("referral") {
        referral(tx, &contact, body.get("referral")).await
    } else {
        rating(tx, &contact, &body).await
    }
}

async fn referral(
    mut tx: Transaction<'_, Postgres>,
    contact: &FamilyUser,
    referral: Option<&Value>,
) -> Result<Json<Value>, FnError> {
    let field = |k: &str| referral.and_then(|r| r.get(k));
    let name = match field("name") {
        Some(Value::String(n)) if n.trim().encode_utf16().count() >= 2 => text(field("name"), "Full name", 200)?,
        _ => None,
    };
    let Some(name) = name else {
        return Err(bad("Full name is required"));
    };
    let phone = text(field("phone"), "Phone", 50)?;
    let address = text(field("address"), "Address", 500)?;
    let notes = text(field("notes"), "Notes", 2000)?;
    let care_type = match field("care_type") {
        None | Some(Value::Null) => "ndis".to_string(),
        Some(Value::String(t)) if t.is_empty() => "ndis".to_string(),
        Some(Value::String(t)) if CARE_TYPES.contains(&t.as_str()) => t.clone(),
        Some(_) => return Err(bad("Care type must be NDIS or Aged Care")),
    };

    within_limits(&mut tx, contact).await?;
    let db = failed("Failed to save referral");
    sqlx::query(
        "insert into public.worker_referrals \
           (tenant_id, submitted_by, referral_type, name, contact, phone, address, notes, care_type, source, status) \
         values ($1, $2, 'client', $3, $4, $4, $5, $6, $7, 'family', 'pending')",
    )
    .bind(contact.tenant_id)
    .bind(contact.id)
    .bind(&name)
    .bind(&phone)
    .bind(&address)
    .bind(&notes)
    .bind(&care_type)
    .execute(&mut *tx)
    .await
    .map_err(&db)?;
    tx.commit().await.map_err(&db)?;
    Ok(Json(json!({ "success": true })))
}

async fn rating(mut tx: Transaction<'_, Postgres>, contact: &FamilyUser, body: &Value) -> Result<Json<Value>, FnError> {
    let rating = match body.get("rating").and_then(Value::as_str) {
        Some(r @ ("positive" | "issue")) => r,
        _ => return Err(bad("Rating must be 'positive' or 'issue'")),
    };
    let comment = text(body.get("comment"), "Comment", 2000)?;
    // as before (`shift_id || null`), a missing, empty or 0 shift is general feedback
    let named_shift = match body.get("shift_id") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => None,
        Some(other) => Some(other.as_str().and_then(|s| Uuid::parse_str(s).ok())),
    };
    let Some(client) = contact.client_id else {
        return Err(error(StatusCode::NOT_FOUND, "Portal user has no subject"));
    };
    let db = failed("Failed to save feedback");

    // The visit must be one of this participant's, in this organisation: what the schema requires of a rating
    // written by a signed-in member of the organisation.
    let shift = match named_shift {
        None => None,
        Some(None) => return Err(error(StatusCode::NOT_FOUND, "Shift not found")),
        Some(Some(id)) => {
            let own: bool = sqlx::query_scalar(
                "select exists (select 1 from public.client_shifts where id = $1 and tenant_id = $2 and client_id = $3)",
            )
            .bind(id)
            .bind(contact.tenant_id)
            .bind(client)
            .fetch_one(&mut *tx)
            .await
            .map_err(&db)?;
            if !own {
                return Err(error(StatusCode::NOT_FOUND, "Shift not found"));
            }
            Some(id)
        }
    };

    within_limits(&mut tx, contact).await?;
    let id: Uuid = sqlx::query_scalar(
        "insert into public.family_portal_feedback (tenant_id, portal_user_id, client_id, shift_id, rating, comments) \
         values ($1, $2, $3, $4, $5, $6) returning id",
    )
    .bind(contact.tenant_id)
    .bind(contact.id)
    .bind(client)
    .bind(shift)
    .bind(rating)
    .bind(&comment)
    .fetch_one(&mut *tx)
    .await
    .map_err(&db)?;
    if rating == "issue" {
        let about = shift.map(|s| s.to_string()).unwrap_or_else(|| "general".into());
        sqlx::query(
            "insert into public.activities (tenant_id, entity_type, entity_id, activity_type, summary) \
             values ($1, 'family_feedback', $2, 'note', $3)",
        )
        .bind(contact.tenant_id)
        .bind(id)
        .bind(format!(
            "⚠️ Family feedback issue reported by {} for shift {about}",
            contact.name
        ))
        .execute(&mut *tx)
        .await
        .map_err(&db)?;
    }
    tx.commit().await.map_err(&db)?;
    Ok(Json(json!({ "success": true })))
}

/// Counted per contact in the submission's own transaction, so a submission that fails is not counted.
async fn within_limits(tx: &mut Transaction<'_, Postgres>, contact: &FamilyUser) -> Result<(), FnError> {
    for (endpoint, most, window) in LIMITS {
        let (within,): (Option<bool>,) = sqlx::query_as("select public.check_rate_limit_window($1, $2, $3, $4)")
            .bind(contact.id.to_string())
            .bind(endpoint)
            .bind(most)
            .bind(window)
            .fetch_one(&mut **tx)
            .await
            .map_err(failed("Internal server error"))?;
        if within != Some(true) {
            return Err(error(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many submissions — please try again later.",
            ));
        }
    }
    Ok(())
}
