//! Sign-in: password sign-in, refresh, the current user, sign-out.
//!
//! The paths and JSON shapes are the ones the browser's auth client already speaks (`/auth/v1/token`,
//! `/auth/v1/user`, `/auth/v1/logout`), so the app signs in against this service without a client change.
//!
//! Rules this module keeps:
//! - A wrong email and a wrong password get the same answer, after the same kind of work.
//! - After too many failures for one email, further attempts are refused for a while, whether or not that email
//!   has an account.
//! - A refresh token works once. Its successor is derived from it, so a client repeating a refresh it never got
//!   the answer to receives the same successor instead of a second line of tokens. Presenting a used token after
//!   that short window ends the whole session: it means the token was copied.
//! - Only the hash of a refresh token is stored.
//! - A session ends on sign-out, when idle too long, and at a fixed age.
//! - MFA metadata never includes a factor secret, and refresh preserves the session's stored AAL and AMR.
//! - All of it runs on the sign-in service's own database login; no client role can read these tables.

use crate::{AppState, auth::Caller, error::ApiError};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode, header::USER_AGENT};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::Engine;
use chrono::{DateTime, Duration, Utc};
use hmac::{Hmac, KeyInit, Mac};
use jsonwebtoken::{EncodingKey, Header, encode};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use std::sync::LazyLock;
use uuid::Uuid;

/// A client that repeats a refresh within this window is answered as if it were the first time.
const REUSE_WINDOW_SECONDS: i64 = 10;
/// This many failed passwords for one email inside the window, and further attempts are refused until it passes.
const MAX_FAILURES: i64 = 10;
const FAILURE_WINDOW_MINUTES: i64 = 15;
/// And this many inside 24 hours, so staying just under the short limit does not buy unlimited guesses.
const MAX_FAILURES_PER_DAY: i64 = 50;
/// How long a sign-in waits for its turn at a password check before it is turned away.
pub(crate) const PASSWORD_CHECK_WAIT: std::time::Duration = std::time::Duration::from_secs(3);
/// bcrypt reads at most this many bytes of a password; longer input is refused rather than silently cut.
pub(crate) const MAX_PASSWORD_BYTES: usize = 72;
pub(crate) const MAX_EMAIL_CHARS: usize = 320;
pub(crate) const BCRYPT_COST: u32 = 10;

/// A real bcrypt hash of a throwaway value. Verifying against it when there is no usable stored hash makes that
/// case do the same work as a wrong password.
static DUMMY_HASH: LazyLock<String> =
    LazyLock::new(|| bcrypt::hash(random_token(), BCRYPT_COST).expect("bcrypt can hash a short string"));

/// Compute the dummy hash at start-up, not during the first sign-in.
pub(crate) fn warm_up() {
    LazyLock::force(&DUMMY_HASH);
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/token", post(token))
        .route("/user", get(user).put(crate::account::change_password))
        .route("/logout", post(logout))
        .route("/verify", get(crate::account::verify).post(crate::account::confirm))
        .route("/recover", post(crate::account::recover))
        .merge(crate::mfa::router())
}

const fn bad_request(code: &'static str, message: &'static str) -> ApiError {
    ApiError::refused(StatusCode::BAD_REQUEST, code, message)
}
fn too_many(message: &'static str) -> ApiError {
    ApiError::refused(StatusCode::TOO_MANY_REQUESTS, "over_request_rate_limit", message)
}
fn invalid_credentials() -> ApiError {
    bad_request("invalid_credentials", "Invalid login credentials")
}
fn invalid_refresh_token() -> ApiError {
    bad_request("refresh_token_not_found", "Invalid Refresh Token")
}

#[derive(Deserialize)]
struct GrantQuery {
    grant_type: Option<String>,
}

#[derive(Deserialize)]
struct TokenBody {
    email: Option<String>,
    password: Option<String>,
    refresh_token: Option<String>,
    auth_code: Option<String>,
    code_verifier: Option<String>,
}

#[derive(sqlx::FromRow)]
pub(crate) struct Account {
    pub(crate) id: Uuid,
    pub(crate) email: Option<String>,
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
        "u.id, u.email::text, u.encrypted_password::text, u.email_confirmed_at, u.banned_until, u.phone, \
         u.last_sign_in_at, u.raw_app_meta_data, u.raw_user_meta_data, u.created_at, u.updated_at, u.is_anonymous"
    };
}

impl Account {
    pub(crate) fn to_json(&self) -> Value {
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

    pub(crate) fn banned(&self, now: DateTime<Utc>) -> bool {
        self.banned_until.is_some_and(|until| until > now)
    }
}

async fn token(
    State(state): State<AppState>,
    Query(grant): Query<GrantQuery>,
    headers: HeaderMap,
    body: Result<Json<TokenBody>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let Ok(Json(body)) = body else {
        return Err(bad_request("validation_failed", "The request body must be JSON"));
    };
    match grant.grant_type.as_deref().unwrap_or_default() {
        "password" => password_grant(&state, body, &headers).await,
        "refresh_token" => refresh_grant(&state, body).await,
        "pkce" => crate::account::exchange_code(&state, body.auth_code, body.code_verifier, &headers).await,
        _ => Err(bad_request("unsupported_grant_type", "Unsupported grant type")),
    }
}

/// The key failures are counted under: a hash of the email as typed, so the table holds no addresses.
fn failure_key(email: &str) -> Vec<u8> {
    Sha256::digest(format!("sign-in:{email}").as_bytes()).to_vec()
}

/// A stored hash bcrypt can verify. Anything else is treated as "no usable password".
fn usable_hash(hash: &str) -> bool {
    hash.len() == 60 && ["$2a$", "$2b$", "$2x$", "$2y$"].iter().any(|p| hash.starts_with(p))
}

async fn password_grant(state: &AppState, body: TokenBody, headers: &HeaderMap) -> Result<Json<Value>, ApiError> {
    let (Some(email), Some(password)) = (body.email, body.password) else {
        return Err(bad_request("validation_failed", "Email and password are required"));
    };
    let email = email.trim().to_lowercase();
    // Input no account could have is still counted and still costs a password check, like any wrong guess.
    let plausible = !email.is_empty()
        && email.chars().count() <= MAX_EMAIL_CHARS
        && !email.chars().any(char::is_control)
        && !password.is_empty()
        && password.len() <= MAX_PASSWORD_BYTES
        && !password.contains('\0');
    let key = failure_key(&email);
    let now = Utc::now();

    // Record the attempt first, then count: attempts sent at the same moment all see each other, so the limit
    // holds however many arrive together. The row is removed again if the password turns out to be right.
    let (attempt_id,): (i64,) =
        sqlx::query_as("insert into auth.sign_in_failures (key, failed_at) values ($1, $2) returning id")
            .bind(&key)
            .bind(now)
            .fetch_one(&state.auth_pool)
            .await?;
    let (recent, today): (i64, i64) = sqlx::query_as(
        "select count(*) filter (where failed_at > $2), count(*) from auth.sign_in_failures \
          where key = $1 and failed_at > $3",
    )
    .bind(&key)
    .bind(now - Duration::minutes(FAILURE_WINDOW_MINUTES))
    .bind(now - Duration::hours(24))
    .fetch_one(&state.auth_pool)
    .await?;
    if recent > MAX_FAILURES || today > MAX_FAILURES_PER_DAY {
        // a refused attempt is not itself counted, or the lock would never lift while someone keeps trying
        sqlx::query("delete from auth.sign_in_failures where id = $1")
            .bind(attempt_id)
            .execute(&state.auth_pool)
            .await?;
        tracing::warn!(key = %hex::encode(&key[..6]), "sign-in refused: too many failed attempts");
        return Err(too_many("Too many sign-in attempts. Try again later."));
    }

    let account: Option<Account> = if plausible {
        sqlx::query_as(concat!(
            "select ",
            account_columns!(),
            " from auth.users u where lower(u.email) = $1 and u.is_sso_user = false and u.deleted_at is null \
              order by u.created_at limit 1"
        ))
        .bind(&email)
        .fetch_optional(&state.auth_pool)
        .await?
    } else {
        None
    };

    // Always one full bcrypt verification, against the stored hash or the dummy. A bounded number run at once,
    // and a request that cannot get a turn in time is turned away instead of queueing without end.
    let stored = account
        .as_ref()
        .and_then(|a| a.encrypted_password.clone())
        .filter(|h| usable_hash(h));
    let has_password = stored.is_some();
    let hash = stored.unwrap_or_else(|| DUMMY_HASH.clone());
    let checked = hash.clone();
    let candidate = if plausible { password } else { String::new() };
    let permit = tokio::time::timeout(PASSWORD_CHECK_WAIT, state.password_checks.clone().acquire_owned()).await;
    let Ok(Ok(permit)) = permit else {
        sqlx::query("delete from auth.sign_in_failures where id = $1")
            .bind(attempt_id)
            .execute(&state.auth_pool)
            .await?;
        return Err(ApiError::refused(
            StatusCode::SERVICE_UNAVAILABLE,
            "over_request_rate_limit",
            "Busy. Try again shortly.",
        ));
    };
    let password_ok = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        match bcrypt::verify(&candidate, &checked) {
            Ok(matched) => matched,
            // a stored value that looks like a hash but is not one: still spend the time, then refuse
            Err(_) => bcrypt::verify(&candidate, &DUMMY_HASH).is_ok_and(|_| false),
        }
    })
    .await
    .unwrap_or(false);

    let Some(account) = account.filter(|_| password_ok && has_password) else {
        tracing::warn!(key = %hex::encode(&key[..6]), "sign-in failed");
        return Err(invalid_credentials());
    };
    // The password was right: this attempt was not a failure. Earlier failures stay counted until they age out
    // (clearing them here would tell someone parking failures when the real owner signed in).
    sqlx::query("delete from auth.sign_in_failures where id = $1")
        .bind(attempt_id)
        .execute(&state.auth_pool)
        .await?;

    // Only someone who knows the password learns these.
    if account.banned(now) {
        return Err(bad_request("user_banned", "User is banned"));
    }
    if account.email_confirmed_at.is_none() {
        return Err(bad_request("email_not_confirmed", "Email not confirmed"));
    }

    // The account row is locked and read again: if the password was changed (or the account banned) while this
    // one was being checked, the check no longer counts. A password change locks the same row, so the two are
    // decided one after the other and a change always ends a session opened with the old password.
    let mut tx = state.auth_pool.begin().await?;
    let current: Option<(Option<String>, bool)> = sqlx::query_as(
        "select u.encrypted_password::text, \
                (u.deleted_at is null and u.email_confirmed_at is not null \
                 and (u.banned_until is null or u.banned_until <= now())) \
           from auth.users u where u.id = $1 for no key update",
    )
    .bind(account.id)
    .fetch_optional(&mut *tx)
    .await?;
    if current != Some((Some(hash), true)) {
        return Err(invalid_credentials());
    }
    let (account, session_id, refresh_token) =
        open_session(&mut tx, state, account.id, headers, now, "password").await?;
    let factors = crate::mfa::factors_json(&mut tx, account.id, session_id).await?;
    let amr = initial_amr("password", now);
    // Build the answer before committing: if signing fails, no session is left behind.
    let response = session_response(
        state,
        &account,
        session_id,
        "aal1",
        &amr,
        factors,
        refresh_token,
        now,
    )?;
    tx.commit().await?;
    Ok(Json(response))
}

pub(crate) fn initial_amr(method: &str, now: DateTime<Utc>) -> Value {
    json!([{ "method": method, "timestamp": now.timestamp() }])
}

/// A new session for an account: its row, its first refresh token, and the sign-in time stamped on the account.
/// The caller commits.
pub(crate) async fn open_session(
    tx: &mut Transaction<'_, Postgres>,
    state: &AppState,
    user_id: Uuid,
    headers: &HeaderMap,
    now: DateTime<Utc>,
    method: &str,
) -> Result<(Account, Uuid, String), sqlx::Error> {
    let session_id = Uuid::new_v4();
    let refresh_token = random_token();
    let user_agent: Option<String> = headers
        .get(USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.chars().take(400).collect());
    sqlx::query(
        "insert into auth.sessions (id, user_id, created_at, idle_expires_at, expires_at, user_agent, amr) \
         values ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(session_id)
    .bind(user_id)
    .bind(now)
    .bind(now + Duration::seconds(state.config.session_idle_seconds.min(state.config.session_max_seconds)))
    .bind(now + Duration::seconds(state.config.session_max_seconds))
    .bind(user_agent)
    .bind(initial_amr(method, now))
    .execute(&mut **tx)
    .await?;
    store_refresh_token(tx, &refresh_token, session_id, None).await?;
    let account: Account = sqlx::query_as(concat!(
        "update auth.users u set last_sign_in_at = $2 where u.id = $1 returning ",
        account_columns!()
    ))
    .bind(user_id)
    .bind(now)
    .fetch_one(&mut **tx)
    .await?;
    Ok((account, session_id, refresh_token))
}

/// The account with this id, as the sign-in service sees it.
pub(crate) async fn load_account(pool: &sqlx::PgPool, user_id: Uuid) -> Result<Option<Account>, sqlx::Error> {
    sqlx::query_as(concat!(
        "select ",
        account_columns!(),
        " from auth.users u where u.id = $1"
    ))
    .bind(user_id)
    .fetch_optional(pool)
    .await
}

/// The same account read inside an existing auth transaction, so MFA sees one consistent account state.
pub(crate) async fn load_account_in(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
) -> Result<Option<Account>, sqlx::Error> {
    sqlx::query_as(concat!(
        "select ",
        account_columns!(),
        " from auth.users u where u.id = $1"
    ))
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await
}

#[derive(sqlx::FromRow)]
struct SessionRow {
    user_id: Uuid,
    aal: String,
    amr: Value,
    ended_at: Option<DateTime<Utc>>,
    idle_expires_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

async fn refresh_grant(state: &AppState, body: TokenBody) -> Result<Json<Value>, ApiError> {
    let Some(presented) = body.refresh_token.filter(|t| !t.is_empty() && t.len() <= 200) else {
        return Err(bad_request("validation_failed", "A refresh token is required"));
    };
    let presented_hash = hash_token(&presented);
    let now = Utc::now();

    let session_id: Option<(Uuid,)> =
        sqlx::query_as("select session_id from auth.refresh_tokens where token_hash = $1")
            .bind(&presented_hash)
            .fetch_optional(&state.auth_pool)
            .await?;
    let Some((session_id,)) = session_id else {
        return Err(invalid_refresh_token());
    };

    // Every path that changes a session locks the session row first, so sign-out and a refresh never deadlock and
    // two refreshes of the same session are decided one after the other.
    let mut tx = state.auth_pool.begin().await?;
    let session: Option<SessionRow> = sqlx::query_as(
        "select user_id, aal, amr, ended_at, idle_expires_at, expires_at from auth.sessions where id = $1 for update",
    )
    .bind(session_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(session) = session.filter(|s| s.ended_at.is_none()) else {
        return Err(invalid_refresh_token());
    };
    if now >= session.idle_expires_at || now >= session.expires_at {
        end_session(&mut tx, session_id, now).await?;
        tx.commit().await?;
        return Err(invalid_refresh_token());
    }

    let stored: Option<(i64, Option<DateTime<Utc>>)> =
        sqlx::query_as("select id, used_at from auth.refresh_tokens where token_hash = $1 and session_id = $2")
            .bind(&presented_hash)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((token_id, used_at)) = stored else {
        return Err(invalid_refresh_token());
    };
    match used_at {
        Some(used_at) if now - used_at > Duration::seconds(REUSE_WINDOW_SECONDS) => {
            // A used token came back: someone holds a copy. End the session for everyone holding its tokens.
            end_session(&mut tx, session_id, now).await?;
            tx.commit().await?;
            tracing::warn!(%session_id, "refresh token reuse: session ended");
            return Err(invalid_refresh_token());
        }
        Some(_) => {}
        None => {
            sqlx::query("update auth.refresh_tokens set used_at = $2 where id = $1")
                .bind(token_id)
                .bind(now)
                .execute(&mut *tx)
                .await?;
        }
    }

    let account: Option<Account> = sqlx::query_as(concat!(
        "select ",
        account_columns!(),
        " from auth.users u where u.id = $1 and u.deleted_at is null"
    ))
    .bind(session.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(account) = account.filter(|a| !a.banned(now)) else {
        end_session(&mut tx, session_id, now).await?;
        tx.commit().await?;
        return Err(invalid_refresh_token());
    };

    // The successor is a function of the presented token, so a repeat inside the window gets the same one.
    let successor = successor_token(&state.config.jwt_secret, &presented);
    store_refresh_token(&mut tx, &successor, session_id, Some(token_id)).await?;
    let idle_expires_at = (now + Duration::seconds(state.config.session_idle_seconds)).min(session.expires_at);
    sqlx::query("update auth.sessions set refreshed_at = $2, idle_expires_at = $3 where id = $1")
        .bind(session_id)
        .bind(now)
        .bind(idle_expires_at)
        .execute(&mut *tx)
        .await?;
    // Used tokens are kept for as long as the session lives: a copy presented at any point ends it.
    let factors = crate::mfa::factors_json(&mut tx, session.user_id, session_id).await?;
    let response = session_response(
        state,
        &account,
        session_id,
        &session.aal,
        &session.amr,
        factors,
        successor,
        now,
    )?;
    tx.commit().await?;
    Ok(Json(response))
}

async fn user(State(state): State<AppState>, caller: Caller) -> Result<Json<Value>, ApiError> {
    let who = caller.require_signed_in()?;
    let mut tx = state.auth_pool.begin().await?;
    let account = load_account_in(&mut tx, who.user_id).await?;
    let Some(account) = account else {
        return Err(ApiError::session_ended());
    };
    let factors = crate::mfa::factors_json(&mut tx, who.user_id, who.session_id).await?;
    let mut answer = account.to_json();
    answer["factors"] = factors;
    tx.commit().await?;
    Ok(Json(answer))
}

#[derive(Deserialize)]
struct LogoutQuery {
    scope: Option<String>,
}

/// `scope=global` (the default) signs the user out everywhere, `local` only on this device, `others` everywhere
/// but this device.
async fn logout(
    State(state): State<AppState>,
    Query(query): Query<LogoutQuery>,
    caller: Caller,
) -> Result<StatusCode, ApiError> {
    let who = caller.require_signed_in()?;
    let scope = query.scope.as_deref().unwrap_or("global");
    if !["global", "local", "others"].contains(&scope) {
        return Err(bad_request("validation_failed", "Unknown sign-out scope"));
    }
    // a token whose own session is over cannot sign anyone out
    let (active,): (bool,) = sqlx::query_as("select auth.session_active($1, $2)")
        .bind(who.session_id)
        .bind(who.user_id)
        .fetch_one(&state.auth_pool)
        .await?;
    if !active {
        return Err(ApiError::session_ended());
    }
    let now = Utc::now();
    let mut tx = state.auth_pool.begin().await?;
    // The account row first, as a password change does: the two end overlapping sets of sessions, and with a
    // common first lock they are decided one after the other instead of deadlocking.
    sqlx::query("select 1 from auth.users where id = $1 for no key update")
        .bind(who.user_id)
        .execute(&mut *tx)
        .await?;
    // then the sessions, and only ever this user's
    let ended: Vec<(Uuid,)> = sqlx::query_as(
        "update auth.sessions set ended_at = $3 \
          where user_id = $1 and ended_at is null \
            and case $4 when 'local' then id = $2 when 'others' then id <> $2 else true end \
          returning id",
    )
    .bind(who.user_id)
    .bind(who.session_id)
    .bind(now)
    .bind(scope)
    .fetch_all(&mut *tx)
    .await?;
    let ids: Vec<Uuid> = ended.into_iter().map(|(id,)| id).collect();
    sqlx::query("delete from auth.refresh_tokens where session_id = any($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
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

pub(crate) fn hash_token(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn url_safe(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// 32 bytes from the thread's cryptographic random generator, as URL-safe text.
pub(crate) fn random_token() -> String {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    url_safe(&bytes)
}

/// The refresh token that follows `presented`: an HMAC of it under a key derived from the service secret. Without
/// that key a token says nothing about its successor.
fn successor_token(secret: &str, presented: &str) -> String {
    let mut chain_key = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes a key of any length");
    chain_key.update(b"protectorcare refresh-token chain v1");
    let chain_key = chain_key.finalize().into_bytes();
    let mut mac = Hmac::<Sha256>::new_from_slice(&chain_key).expect("HMAC takes a key of any length");
    mac.update(presented.as_bytes());
    url_safe(&mac.finalize().into_bytes())
}

pub(crate) async fn store_refresh_token(
    tx: &mut Transaction<'_, Postgres>,
    token: &str,
    session_id: Uuid,
    parent_id: Option<i64>,
) -> Result<(), sqlx::Error> {
    // "do nothing": a repeat inside the reuse window stores the same successor again
    sqlx::query(
        "insert into auth.refresh_tokens (token_hash, session_id, parent_id) values ($1, $2, $3) \
         on conflict (token_hash) do nothing",
    )
    .bind(hash_token(token))
    .bind(session_id)
    .bind(parent_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// The answer to a successful sign-in or MFA proof: a signed access token, the refresh token, and the user.
/// `amr` is the stored authentication-method history, and `factors` contains metadata only, never a secret.
pub(crate) fn session_response(
    state: &AppState,
    account: &Account,
    session_id: Uuid,
    aal: &str,
    amr: &Value,
    factors: Value,
    refresh_token: String,
    now: DateTime<Utc>,
) -> Result<Value, ApiError> {
    let expires_at = now.timestamp() + state.config.access_token_ttl;
    let claims = json!({
        "iss": state.config.jwt_issuer,
        "sub": account.id,
        "aud": "authenticated",
        "role": "authenticated",
        "email": account.email,
        "phone": account.phone.clone().unwrap_or_default(),
        "app_metadata": account.raw_app_meta_data.clone().unwrap_or_else(|| json!({})),
        "user_metadata": account.raw_user_meta_data.clone().unwrap_or_else(|| json!({})),
        "session_id": session_id,
        "aal": aal,
        "amr": amr,
        "is_anonymous": account.is_anonymous,
        "iat": now.timestamp(),
        "exp": expires_at,
    });
    let key = EncodingKey::from_secret(state.config.jwt_secret.as_bytes()).map_err(|_| ApiError::Internal)?;
    let access_token = encode(&Header::default(), &claims, &key).map_err(|_| ApiError::Internal)?;
    let mut user = account.to_json();
    user["factors"] = factors;
    Ok(json!({
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": state.config.access_token_ttl,
        "expires_at": expires_at,
        "refresh_token": refresh_token,
        "user": user,
    }))
}

/// Remove what is no longer needed: failure rows older than the longest window, and sessions that ended or
/// expired more than a month ago (their refresh tokens go with them). Run periodically by `main`.
pub async fn housekeeping(state: &AppState) -> Result<(), ApiError> {
    let now = Utc::now();
    sqlx::query("delete from auth.sign_in_failures where failed_at < $1")
        .bind(now - Duration::hours(25))
        .execute(&state.auth_pool)
        .await?;
    sqlx::query("delete from auth.sessions where coalesce(ended_at, least(expires_at, idle_expires_at)) < $1")
        .bind(now - Duration::days(30))
        .execute(&state.auth_pool)
        .await?;
    // emailed links a day past their expiry
    sqlx::query("delete from auth.one_time_tokens where expires_at < $1")
        .bind(now - Duration::days(1))
        .execute(&state.auth_pool)
        .await?;
    sqlx::query("select auth.mfa_housekeeping()")
        .execute(&state.auth_pool)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_successor_cannot_be_computed_without_the_service_secret() {
        let token = "kq3mDqk0bZ0m0v4hQ4o3y8n0b1r5c7e9g1i3k5m7o9q";
        let next = successor_token("secret-one-secret-one-secret-one-1234", token);
        assert_eq!(
            next,
            successor_token("secret-one-secret-one-secret-one-1234", token),
            "the same every time"
        );
        assert_ne!(
            next,
            successor_token("secret-two-secret-two-secret-two-1234", token),
            "depends on the secret"
        );
        assert_ne!(
            next,
            successor_token("secret-one-secret-one-secret-one-1234", &format!("{token}x"))
        );
        assert_ne!(
            next,
            url_safe(&Sha256::digest(token.as_bytes())),
            "not a plain hash of the token"
        );
        assert_eq!(next.len(), 43);
        assert_ne!(next, token);
    }

    #[test]
    fn only_real_bcrypt_hashes_are_usable() {
        assert!(usable_hash(&bcrypt::hash("x", 4).unwrap()));
        for bad in [
            "",
            "not-a-bcrypt-hash",
            "$argon2id$v=19$m=65535,t=3,p=4$abc$def",
            "$2a$10$short",
        ] {
            assert!(!usable_hash(bad), "{bad}");
        }
    }
}
