//! Sign-in: password sign-in, refresh, the current user, sign-out.
//!
//! The paths and JSON shapes are the ones the browser's auth client already speaks (`/auth/v1/token`,
//! `/auth/v1/user`, `/auth/v1/logout`), so the app signs in against this service without a client change.
//!
//! Rules this module keeps:
//! - A wrong email and a wrong password get the same answer, after the same amount of work.
//! - A refresh token works once. Presenting a used one ends the whole session (it means the token was copied),
//!   except within a short window that covers two tabs refreshing at the same moment.
//! - Only the hash of a refresh token is stored.
//! - All of it runs on the sign-in service's own database login; no client role can read these tables.

use crate::{AppState, auth::Caller, error::ApiError};
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use chrono::{DateTime, Duration, Utc};
use jsonwebtoken::{EncodingKey, Header, encode};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use std::sync::LazyLock;
use uuid::Uuid;

/// Two requests carrying the same refresh token inside this window are treated as one client racing itself.
const REUSE_WINDOW_SECONDS: i64 = 10;

/// A real bcrypt hash of a throwaway value, at the cost the stored hashes use. Verifying against it when the email
/// is unknown makes that case do the same work as a wrong password.
static DUMMY_HASH: LazyLock<String> = LazyLock::new(|| {
    bcrypt::hash(new_refresh_token(), 10).expect("bcrypt can hash a short string")
});

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/token", post(token))
        .route("/user", get(user))
        .route("/logout", post(logout))
}

fn refuse(status: StatusCode, code: &'static str, message: &'static str) -> ApiError {
    ApiError::Auth {
        status,
        code,
        message,
    }
}

fn invalid_credentials() -> ApiError {
    refuse(
        StatusCode::BAD_REQUEST,
        "invalid_credentials",
        "Invalid login credentials",
    )
}

fn invalid_refresh_token() -> ApiError {
    refuse(
        StatusCode::BAD_REQUEST,
        "refresh_token_not_found",
        "Invalid Refresh Token",
    )
}

#[derive(Deserialize)]
struct GrantQuery {
    grant_type: String,
}

#[derive(Deserialize)]
struct TokenBody {
    email: Option<String>,
    password: Option<String>,
    refresh_token: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Account {
    id: Uuid,
    email: Option<String>,
    encrypted_password: Option<String>,
    email_confirmed_at: Option<DateTime<Utc>>,
    banned_until: Option<DateTime<Utc>>,
    phone: Option<String>,
    last_sign_in_at: Option<DateTime<Utc>>,
    raw_app_meta_data: Option<Value>,
    raw_user_meta_data: Option<Value>,
    created_at: Option<DateTime<Utc>>,
    updated_at: Option<DateTime<Utc>>,
    is_anonymous: bool,
}

// A macro, not a const: every statement here is a compile-time string, so no request data can reach SQL text.
macro_rules! account_columns {
    () => {
        "id, email::text, encrypted_password::text, email_confirmed_at, banned_until, phone, last_sign_in_at,          raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_anonymous"
    };
}

impl Account {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "aud": "authenticated",
            "role": "authenticated",
            "email": self.email,
            "email_confirmed_at": self.email_confirmed_at,
            "confirmed_at": self.email_confirmed_at,
            "phone": self.phone.clone().unwrap_or_default(),
            "last_sign_in_at": self.last_sign_in_at,
            "app_metadata": self.raw_app_meta_data.clone().unwrap_or_else(|| json!({})),
            "user_metadata": self.raw_user_meta_data.clone().unwrap_or_else(|| json!({})),
            "identities": [],
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "is_anonymous": self.is_anonymous,
        })
    }

    fn banned(&self, now: DateTime<Utc>) -> bool {
        self.banned_until.is_some_and(|until| until > now)
    }
}

async fn token(
    State(state): State<AppState>,
    Query(grant): Query<GrantQuery>,
    Json(body): Json<TokenBody>,
) -> Result<Json<Value>, ApiError> {
    match grant.grant_type.as_str() {
        "password" => password_grant(&state, body).await,
        "refresh_token" => refresh_grant(&state, body).await,
        _ => Err(refuse(
            StatusCode::BAD_REQUEST,
            "unsupported_grant_type",
            "Unsupported grant type",
        )),
    }
}

async fn password_grant(state: &AppState, body: TokenBody) -> Result<Json<Value>, ApiError> {
    let (Some(email), Some(password)) = (body.email, body.password) else {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "validation_failed",
            "Email and password are required",
        ));
    };
    let email = email.trim().to_lowercase();

    let account: Option<Account> = sqlx::query_as(concat!(
        "select ",
        account_columns!(),
        " from auth.users where lower(email) = $1 and is_sso_user = false and deleted_at is null"
    ))
    .bind(&email)
    .fetch_optional(&state.auth_pool)
    .await?;

    // Always do one bcrypt verification, whether or not the account exists or has a password.
    let stored = account
        .as_ref()
        .and_then(|a| a.encrypted_password.clone())
        .filter(|h| !h.is_empty());
    let hash = stored.clone().unwrap_or_else(|| DUMMY_HASH.clone());
    let password_ok =
        tokio::task::spawn_blocking(move || bcrypt::verify(password, &hash).unwrap_or(false))
            .await
            .unwrap_or(false);
    let Some(account) = account.filter(|_| password_ok && stored.is_some()) else {
        return Err(invalid_credentials());
    };

    // Only someone who knows the password learns these.
    let now = Utc::now();
    if account.banned(now) {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "user_banned",
            "User is banned",
        ));
    }
    if account.email_confirmed_at.is_none() {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "email_not_confirmed",
            "Email not confirmed",
        ));
    }

    let mut tx = state.auth_pool.begin().await?;
    let (session_id,): (Uuid,) =
        sqlx::query_as("insert into auth.sessions (user_id) values ($1) returning id")
            .bind(account.id)
            .fetch_one(&mut *tx)
            .await?;
    let refresh_token = issue_refresh_token(&mut tx, session_id, None).await?;
    let account: Account = sqlx::query_as(concat!(
        "update auth.users set last_sign_in_at = $2 where id = $1 returning ",
        account_columns!()
    ))
    .bind(account.id)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    session_response(state, &account, session_id, "aal1", refresh_token, now)
}

#[derive(sqlx::FromRow)]
struct StoredToken {
    id: i64,
    session_id: Uuid,
    used_at: Option<DateTime<Utc>>,
    user_id: Uuid,
    aal: String,
    ended_at: Option<DateTime<Utc>>,
}

async fn refresh_grant(state: &AppState, body: TokenBody) -> Result<Json<Value>, ApiError> {
    let Some(presented) = body.refresh_token.filter(|t| !t.is_empty()) else {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "validation_failed",
            "A refresh token is required",
        ));
    };
    let now = Utc::now();
    let mut tx = state.auth_pool.begin().await?;

    // Lock the token row: two requests with the same token are decided one after the other.
    let stored: Option<StoredToken> = sqlx::query_as(
        "select t.id, t.session_id, t.used_at, s.user_id, s.aal, s.ended_at \
           from auth.refresh_tokens t join auth.sessions s on s.id = t.session_id \
          where t.token_hash = $1 for update of t",
    )
    .bind(hash_token(&presented))
    .fetch_optional(&mut *tx)
    .await?;
    let Some(stored) = stored else {
        return Err(invalid_refresh_token());
    };
    if stored.ended_at.is_some() {
        return Err(invalid_refresh_token());
    }
    if let Some(used_at) = stored.used_at {
        if now - used_at > Duration::seconds(REUSE_WINDOW_SECONDS) {
            // A used token came back: someone holds a copy. End the session for everyone holding its tokens.
            end_session(&mut tx, stored.session_id, now).await?;
            tx.commit().await?;
            return Err(invalid_refresh_token());
        }
    } else {
        sqlx::query("update auth.refresh_tokens set used_at = $2 where id = $1")
            .bind(stored.id)
            .bind(now)
            .execute(&mut *tx)
            .await?;
    }

    let account: Option<Account> = sqlx::query_as(concat!(
        "select ",
        account_columns!(),
        " from auth.users where id = $1 and deleted_at is null"
    ))
    .bind(stored.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(account) = account.filter(|a| !a.banned(now)) else {
        end_session(&mut tx, stored.session_id, now).await?;
        tx.commit().await?;
        return Err(invalid_refresh_token());
    };

    let refresh_token = issue_refresh_token(&mut tx, stored.session_id, Some(stored.id)).await?;
    sqlx::query("update auth.sessions set refreshed_at = $2 where id = $1")
        .bind(stored.session_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    session_response(
        state,
        &account,
        stored.session_id,
        &stored.aal,
        refresh_token,
        now,
    )
}

async fn user(State(state): State<AppState>, caller: Caller) -> Result<Json<Value>, ApiError> {
    let (user_id, session_id) = signed_in(&caller)?;
    let account: Option<Account> = sqlx::query_as(concat!("select ", account_columns!(), " from auth.users u where u.id = $1 and u.deleted_at is null \
            and exists (select 1 from auth.sessions s where s.id = $2 and s.user_id = u.id and s.ended_at is null)"))
    .bind(user_id)
    .bind(session_id)
    .fetch_optional(&state.auth_pool)
    .await?;
    match account.filter(|a| !a.banned(Utc::now())) {
        Some(account) => Ok(Json(account.to_json())),
        None => Err(ApiError::Unauthorized),
    }
}

async fn logout(State(state): State<AppState>, caller: Caller) -> Result<StatusCode, ApiError> {
    let (user_id, session_id) = signed_in(&caller)?;
    let mut tx = state.auth_pool.begin().await?;
    sqlx::query("update auth.sessions set ended_at = now() where id = $1 and user_id = $2 and ended_at is null")
        .bind(session_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("delete from auth.refresh_tokens where session_id = $1 and exists (select 1 from auth.sessions s where s.id = $1 and s.user_id = $2)")
        .bind(session_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// The user and session a token names. A token without both was not issued by this service.
fn signed_in(caller: &Caller) -> Result<(Uuid, Uuid), ApiError> {
    let user_id = caller.user_id.ok_or(ApiError::Unauthorized)?;
    let session_id = caller
        .claims
        .get("session_id")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or(ApiError::Unauthorized)?;
    Ok((user_id, session_id))
}

async fn end_session(
    tx: &mut Transaction<'_, Postgres>,
    session_id: Uuid,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query("update auth.sessions set ended_at = $2 where id = $1 and ended_at is null")
        .bind(session_id)
        .bind(now)
        .execute(&mut **tx)
        .await?;
    sqlx::query("delete from auth.refresh_tokens where session_id = $1")
        .bind(session_id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

fn hash_token(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

/// 32 random bytes from the operating system, as URL-safe text.
fn new_refresh_token() -> String {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

async fn issue_refresh_token(
    tx: &mut Transaction<'_, Postgres>,
    session_id: Uuid,
    parent_id: Option<i64>,
) -> Result<String, sqlx::Error> {
    let token = new_refresh_token();
    sqlx::query(
        "insert into auth.refresh_tokens (token_hash, session_id, parent_id) values ($1, $2, $3)",
    )
    .bind(hash_token(&token))
    .bind(session_id)
    .bind(parent_id)
    .execute(&mut **tx)
    .await?;
    Ok(token)
}

fn session_response(
    state: &AppState,
    account: &Account,
    session_id: Uuid,
    aal: &str,
    refresh_token: String,
    now: DateTime<Utc>,
) -> Result<Json<Value>, ApiError> {
    let expires_at = now.timestamp() + state.config.access_token_ttl;
    let claims = json!({
        "sub": account.id,
        "aud": "authenticated",
        "role": "authenticated",
        "email": account.email,
        "phone": account.phone.clone().unwrap_or_default(),
        "app_metadata": account.raw_app_meta_data.clone().unwrap_or_else(|| json!({})),
        "user_metadata": account.raw_user_meta_data.clone().unwrap_or_else(|| json!({})),
        "session_id": session_id,
        "aal": aal,
        "amr": [{ "method": "password", "timestamp": now.timestamp() }],
        "is_anonymous": account.is_anonymous,
        "iat": now.timestamp(),
        "exp": expires_at,
    });
    let key = EncodingKey::from_secret(state.config.jwt_secret.as_bytes())
        .map_err(|_| ApiError::Unauthorized)?;
    let access_token =
        encode(&Header::default(), &claims, &key).map_err(|_| ApiError::Unauthorized)?;
    Ok(Json(json!({
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": state.config.access_token_ttl,
        "expires_at": expires_at,
        "refresh_token": refresh_token,
        "user": account.to_json(),
    })))
}
