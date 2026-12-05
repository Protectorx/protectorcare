//! `handle-email-unsubscribe`: the link in an email's footer and the one-click header mail apps use (RFC 8058).
//!
//! Ported from `supabase/functions/handle-email-unsubscribe`. Same requests and answers (one wording differs: a
//! `POST` with a used token answers `success: false` where the function sometimes answered `valid: false`; the
//! page reads both). `GET` only says
//! whether a token is good (a mail scanner following the link unsubscribes nobody); `POST` unsubscribes. One
//! difference: marking the token used and putting the address on the suppression list are one transaction, so
//! a token can never be spent without the address being suppressed.

use super::FnError;
use crate::AppState;
use axum::Json;
use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub(crate) struct TokenQuery {
    token: Option<String>,
}

fn usable(token: Option<String>) -> Option<String> {
    // only the characters a token is ever made of; anything else is not one
    token.filter(|t| {
        !t.is_empty() && t.len() <= 200 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    })
}

async fn begin(state: &AppState) -> Result<sqlx::Transaction<'static, sqlx::Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '5s', true), \
                set_config('lock_timeout', '3s', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

fn missing() -> FnError {
    FnError::new(StatusCode::BAD_REQUEST, "Token is required", None)
}
fn unknown() -> FnError {
    FnError::new(StatusCode::NOT_FOUND, "Invalid or expired token", None)
}

/// `GET`: is this token good? Changes nothing.
pub(crate) async fn check(
    State(state): State<AppState>,
    Query(query): Query<TokenQuery>,
) -> Result<Json<Value>, FnError> {
    let token = usable(query.token).ok_or_else(missing)?;
    let mut tx = begin(&state).await?;
    let found: Option<(bool,)> =
        sqlx::query_as("select used_at is not null from public.email_unsubscribe_tokens where token = $1")
            .bind(&token)
            .fetch_optional(&mut *tx)
            .await?;
    tx.commit().await?;
    match found {
        None => Err(unknown()),
        Some((true,)) => Ok(Json(json!({ "valid": false, "reason": "already_unsubscribed" }))),
        Some((false,)) => Ok(Json(json!({ "valid": true }))),
    }
}

/// `POST`: unsubscribe the address the token belongs to. The token comes in the query (one-click from a mail
/// app, whose form body is just `List-Unsubscribe=One-Click`), in a form field, or in a JSON body.
pub(crate) async fn unsubscribe(
    State(state): State<AppState>,
    Query(query): Query<TokenQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, FnError> {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let from_body = if content_type.contains("application/x-www-form-urlencoded") {
        let form: Vec<(String, String)> = reqwest::Url::parse(&format!("http://x/?{}", String::from_utf8_lossy(&body)))
            .map(|u| u.query_pairs().into_owned().collect())
            .unwrap_or_default();
        let one_click = form
            .iter()
            .any(|(name, value)| name == "List-Unsubscribe" && !value.is_empty());
        form.into_iter()
            .find(|(name, _)| name == "token" && !one_click)
            .map(|(_, value)| value)
    } else {
        serde_json::from_slice::<Value>(&body)
            .ok()
            .and_then(|v| v.get("token").and_then(Value::as_str).map(str::to_string))
    };
    let token = usable(from_body).or_else(|| usable(query.token)).ok_or_else(missing)?;

    let mut tx = begin(&state).await?;
    // Mark it used, if it is unused: only the request that does this goes on to suppress the address.
    let spent: Option<(String,)> = sqlx::query_as(
        "update public.email_unsubscribe_tokens set used_at = now() where token = $1 and used_at is null returning email",
    )
    .bind(&token)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((email,)) = spent else {
        let exists: Option<(i32,)> = sqlx::query_as("select 1 from public.email_unsubscribe_tokens where token = $1")
            .bind(&token)
            .fetch_optional(&mut *tx)
            .await?;
        return match exists {
            None => Err(unknown()),
            Some(_) => Ok(Json(json!({ "success": false, "reason": "already_unsubscribed" }))),
        };
    };
    // An address already suppressed for a stronger reason (a bounce, a complaint) keeps that reason.
    sqlx::query(
        "insert into public.suppressed_emails (email, reason) values (lower($1), 'unsubscribe') \
         on conflict (email) do nothing",
    )
    .bind(&email)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    tracing::info!("email unsubscribed");
    Ok(Json(json!({ "success": true })))
}
