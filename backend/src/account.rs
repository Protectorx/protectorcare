//! Accounts: sign-up, the links sent by email, password reset and password change.
//!
//! The paths and shapes are the ones the app already uses: the `public-signup` function, and the auth client's
//! `/auth/v1/verify`, `/auth/v1/recover` and `PUT /auth/v1/user`.
//!
//! Rules this module keeps:
//! - A new account cannot sign in until the link sent to its address has been opened.
//! - The password typed at sign-up travels with that sign-up's link and takes effect when that link is opened. If
//!   two people sign up with one address, the password that works is the one belonging to the link the owner of
//!   the inbox opened; a recovery link on a never-confirmed account removes whatever password was typed before.
//! - A link works once, for a limited time, and opening one cancels the account's other links. Only the hash of
//!   its token is stored.
//! - Asking for a password reset gets the same answer whether or not the address has an account, and the work
//!   that differs happens after the answer has gone.
//! - A link only ever sends the browser to the app's own address or one of the allowed origins.
//! - Changing a password needs a live session, ends every other session of the account and cancels its links.
//! - Sign-up and reset requests are limited per network address and per email address.

use crate::functions::FnError;
use crate::net::{ClientIp, verify_turnstile};
use crate::signin::{self, BCRYPT_COST, MAX_PASSWORD_BYTES, PASSWORD_CHECK_WAIT};
use crate::{AppState, auth::Caller, error::ApiError, mail};
use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use chrono::{Duration, Utc};
use reqwest::Url;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

/// How long a sign-up link and a password-reset link stay good.
const SIGNUP_LINK_HOURS: i64 = 24;
const RECOVERY_LINK_MINUTES: i64 = 60;
/// The password rule (the same one the auth settings pinned: 10 or more, lower, upper, digit).
const MIN_PASSWORD_CHARS: usize = 10;
const MAX_EMAIL_CHARS: usize = 255;
const MAX_NAME_CHARS: usize = 200;
/// Requests allowed per hour: sign-ups per network address and per email, resets likewise.
const SIGNUPS_PER_IP: i32 = 10;
const SIGNUPS_PER_EMAIL: i32 = 5;
const RESETS_PER_IP: i32 = 10;
const RESETS_PER_EMAIL: i32 = 3;
const HOUR: i32 = 3600;
const PLAN_CODES: [&str; 5] = ["free", "starter", "professional", "business", "enterprise"];

const WEAK_PASSWORD: &str =
    "Password must be at least 10 characters and include a lower-case letter, an upper-case letter and a number.";
const LONG_PASSWORD: &str = "Password is too long. Use at most 72 characters.";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Purpose {
    Signup,
    Recovery,
}

impl Purpose {
    const fn name(self) -> &'static str {
        match self {
            Purpose::Signup => "signup",
            Purpose::Recovery => "recovery",
        }
    }
    fn from_name(name: &str) -> Option<Self> {
        match name {
            "signup" => Some(Purpose::Signup),
            "recovery" => Some(Purpose::Recovery),
            _ => None,
        }
    }
    fn lifetime(self) -> Duration {
        match self {
            Purpose::Signup => Duration::hours(SIGNUP_LINK_HOURS),
            Purpose::Recovery => Duration::minutes(RECOVERY_LINK_MINUTES),
        }
    }
}

/// What is wrong with a new password, if anything.
fn password_problem(password: &str) -> Option<&'static str> {
    if password.len() > MAX_PASSWORD_BYTES {
        return Some(LONG_PASSWORD);
    }
    let strong = password.chars().count() >= MIN_PASSWORD_CHARS
        && password.chars().any(|c| c.is_ascii_lowercase())
        && password.chars().any(|c| c.is_ascii_uppercase())
        && password.chars().any(|c| c.is_ascii_digit())
        && !password.contains('\0');
    (!strong).then_some(WEAK_PASSWORD)
}

/// An email address as stored: trimmed and lower-cased. `None` unless it is printable ASCII of the form
/// `local@domain.tld` (deliberately narrower than the standard: it is what the database function accepts too).
fn normal_email(typed: &str) -> Option<String> {
    let email = typed.trim().to_ascii_lowercase();
    let (local, domain) = email.split_once('@')?;
    let ok = email.len() <= MAX_EMAIL_CHARS
        && email.bytes().all(|b| b.is_ascii_graphic())
        && !local.is_empty()
        && !domain.contains('@')
        && domain
            .char_indices()
            .any(|(i, c)| c == '.' && i > 0 && i + 1 < domain.len());
    ok.then_some(email)
}

/// Where a link sends the browser afterwards: the address the request asked for when that is the app's own or an
/// allowed origin, otherwise the app's own. Never anywhere else, whatever the request says.
fn destination(state: &AppState, requested: Option<&str>) -> Option<Url> {
    let site = Url::parse(state.config.site_url.as_deref()?).ok()?;
    let allowed = |url: &Url| {
        let origin = url.origin().ascii_serialization();
        matches!(url.scheme(), "https" | "http")
            && url.username().is_empty()
            && url.password().is_none()
            && (origin == site.origin().ascii_serialization() || state.config.allowed_origins.contains(&origin))
    };
    let requested = requested
        .filter(|r| r.len() <= 2000)
        .and_then(|r| Url::parse(r).ok())
        .filter(allowed)
        .map(|mut url| {
            url.set_fragment(None);
            url
        });
    Some(requested.unwrap_or(site))
}

/// `name=value&...`, percent-encoded.
fn encode_pairs(pairs: &[(&str, &str)]) -> String {
    let mut scratch = Url::parse("http://x/").expect("a constant URL");
    scratch.query_pairs_mut().extend_pairs(pairs);
    scratch.query().unwrap_or_default().to_string()
}

/// The link put in an email.
fn link(site: &str, token: &str, purpose: Purpose, destination: &Url) -> String {
    format!(
        "{site}/auth/v1/verify?{}",
        encode_pairs(&[
            ("token", token),
            ("type", purpose.name()),
            ("redirect_to", destination.as_str())
        ])
    )
}

/// Hash a new password. Slow on purpose, so a bounded number run at once and a request that cannot get a turn in
/// time is turned away. `None`: busy.
async fn hash_password(state: &AppState, password: String) -> Option<String> {
    let permit = tokio::time::timeout(PASSWORD_CHECK_WAIT, state.password_checks.clone().acquire_owned())
        .await
        .ok()?
        .ok()?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        bcrypt::hash(password, BCRYPT_COST).ok()
    })
    .await
    .ok()
    .flatten()
}

/// Count this request against each limit `(who, what, how many, in how many seconds)`. False when any is used up.
/// Every limit is counted even when an earlier one has already refused.
async fn within_limits(state: &AppState, limits: &[(&str, &str, i32, i32)]) -> Result<bool, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '5s', true), \
                set_config('lock_timeout', '3s', true)",
    )
    .execute(&mut *tx)
    .await?;
    let mut allowed = true;
    for (who, what, max, window) in limits {
        let (ok,): (bool,) = sqlx::query_as("select public.check_rate_limit_window($1, $2, $3, $4)")
            .bind(who)
            .bind(what)
            .bind(max)
            .bind(window)
            .fetch_one(&mut *tx)
            .await?;
        allowed &= ok;
    }
    tx.commit().await?;
    Ok(allowed)
}

/// Store a new link for the account and return its token. Only the hash is stored.
async fn issue_link(
    state: &AppState,
    user_id: Uuid,
    purpose: Purpose,
    pending_password_hash: Option<&str>,
) -> Result<String, sqlx::Error> {
    let token = signin::random_token();
    sqlx::query(
        "insert into auth.one_time_tokens (user_id, purpose, token_hash, pending_password_hash, expires_at) \
         values ($1, $2, $3, $4, $5)",
    )
    .bind(user_id)
    .bind(purpose.name())
    .bind(signin::hash_token(&token))
    .bind(pending_password_hash)
    .bind(Utc::now() + purpose.lifetime())
    .execute(&state.auth_pool)
    .await?;
    Ok(token)
}

// ---- sign-up -------------------------------------------------------------------------------------------------------

fn refuse(status: StatusCode, error: &str, message: &str) -> FnError {
    FnError::with_body(status, json!({ "error": error, "message": message }))
}

fn text<'a>(body: &'a Value, field: &str) -> &'a str {
    body.get(field)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
}

/// `public-signup`: the public sign-up form. Creates an unconfirmed account and emails its confirmation link. The
/// organisation is created later, after confirmation, by `atomic-onboard`.
pub(crate) async fn sign_up(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, FnError> {
    let Some(site) = state.config.site_url.clone() else {
        return Err(refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "signup_unavailable",
            "Sign-up is not available right now.",
        ));
    };
    let Ok(Json(body)) = body else {
        return Err(FnError::new(StatusCode::BAD_REQUEST, "invalid_json", None));
    };
    let bad = |error: &str, message: &str| refuse(StatusCode::BAD_REQUEST, error, message);

    let Some(email) = normal_email(text(&body, "email")) else {
        return Err(bad("invalid_email", "Please enter a valid email."));
    };
    let password = body
        .get("password")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if let Some(problem) = password_problem(&password) {
        return Err(bad("weak_password", problem));
    }
    let (full_name, company_name) = (text(&body, "full_name"), text(&body, "company_name"));
    let name_ok =
        |name: &str| (2..=MAX_NAME_CHARS).contains(&name.chars().count()) && !name.chars().any(char::is_control);
    if !name_ok(full_name) {
        return Err(bad("invalid_name", "Full name is required."));
    }
    if !name_ok(company_name) {
        return Err(bad("invalid_company", "Company name is required."));
    }
    if body.get("terms_accepted") != Some(&Value::Bool(true)) {
        return Err(bad(
            "terms_required",
            "Please accept the Terms of Service and Privacy Policy.",
        ));
    }
    let plan = text(&body, "selected_plan_code");
    if !plan.is_empty() && !PLAN_CODES.contains(&plan) {
        return Err(FnError::new(StatusCode::BAD_REQUEST, "invalid_plan", None));
    }
    let version = |field: &str| {
        let v = text(&body, field);
        if v.is_empty() || v.chars().count() > 40 || v.chars().any(char::is_control) {
            "v1".to_string()
        } else {
            v.to_string()
        }
    };
    // an address the app would not be sent to is not an error: the link goes to the app's own address instead
    let Some(destination) = destination(&state, Some(text(&body, "redirect_to")).filter(|r| !r.is_empty())) else {
        return Err(FnError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error", None));
    };

    verify_turnstile(&state, body.get("turnstile_token"), &ip, "signup").await?;

    let limits = [
        (ip.as_str(), "signup:ip", SIGNUPS_PER_IP, HOUR),
        (email.as_str(), "signup:email", SIGNUPS_PER_EMAIL, HOUR),
    ];
    match within_limits(&state, &limits).await {
        Ok(true) => {}
        Ok(false) => {
            return Err(refuse(
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                "Too many signup attempts. Please wait a while and try again.",
            ));
        }
        Err(e) => {
            tracing::error!(error = %e, "sign-up: rate limit unavailable");
            return Err(refuse(
                StatusCode::SERVICE_UNAVAILABLE,
                "rate_limit_unavailable",
                "Please try again in a minute.",
            ));
        }
    }

    let busy = || refuse(StatusCode::SERVICE_UNAVAILABLE, "busy", "Please try again in a minute.");
    let Some(password_hash) = hash_password(&state, password).await else {
        return Err(busy());
    };
    let mut meta = json!({
        "full_name": full_name,
        "company_name": company_name,
        "terms_accepted_at": Utc::now(),
        "terms_version": version("terms_version"),
        "privacy_version": version("privacy_version"),
    });
    if !plan.is_empty() {
        meta["selected_plan_code"] = json!(plan);
    }

    let (user_id, account_state): (Uuid, String) =
        sqlx::query_as("select account_id, state from auth.register_account($1, $2, $3)")
            .bind(&email)
            .bind(&password_hash)
            .bind(&meta)
            .fetch_one(&state.auth_pool)
            .await?;
    // 'created', or 'pending': an account for this address that nobody has confirmed. Either way this sign-up
    // gets its own link, carrying its own password. A confirmed (or blocked) account is left exactly as it is.
    if account_state != "created" && account_state != "pending" {
        return Ok(Json(json!({ "ok": true, "already_registered": true })));
    }
    let token = issue_link(&state, user_id, Purpose::Signup, Some(&password_hash)).await?;
    if let Err(e) = mail::enqueue(
        &state.pool,
        mail::Kind::Signup,
        &email,
        &link(&site, &token, Purpose::Signup, &destination),
    )
    .await
    {
        tracing::error!(error = %e, "sign-up: the confirmation email could not be queued");
        return Err(refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "email_unavailable",
            "We couldn't send the confirmation email just now. Please try again in a minute.",
        ));
    }
    Ok(Json(json!({ "ok": true, "already_registered": false })))
}

// ---- the link in the email -----------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub(crate) struct VerifyQuery {
    token: Option<String>,
    r#type: Option<String>,
    redirect_to: Option<String>,
}

/// Send the browser on, with the outcome after the `#` (that part of an address is never sent to a server or
/// written to its logs).
fn redirect(mut destination: Url, pairs: &[(&str, &str)]) -> Response {
    destination.set_fragment(Some(&encode_pairs(pairs)));
    let Ok(location) = HeaderValue::from_str(destination.as_str()) else {
        return ApiError::Internal.into_response();
    };
    (
        StatusCode::SEE_OTHER,
        [
            (header::LOCATION, location),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (header::REFERRER_POLICY, HeaderValue::from_static("no-referrer")),
        ],
    )
        .into_response()
}

/// `GET /auth/v1/verify`: a link from an email was opened. A good link confirms the address, signs its holder in
/// and sends the browser to the app with the session; anything else sends it there with an error instead.
pub(crate) async fn verify(
    State(state): State<AppState>,
    Query(query): Query<VerifyQuery>,
    headers: HeaderMap,
) -> Response {
    let Some(destination) = destination(&state, query.redirect_to.as_deref()) else {
        return crate::routes::not_found().await.into_response();
    };
    let expired = |destination: Url| {
        redirect(
            destination,
            &[
                ("error", "access_denied"),
                ("error_code", "otp_expired"),
                ("error_description", "Email link is invalid or has expired"),
            ],
        )
    };
    let purpose = query.r#type.as_deref().and_then(Purpose::from_name);
    let token = query.token.filter(|t| !t.is_empty() && t.len() <= 200);
    let (Some(purpose), Some(token)) = (purpose, token) else {
        return expired(destination);
    };

    let opened = async {
        let now = Utc::now();
        let mut tx = state.auth_pool.begin().await?;
        let (user_id,): (Option<Uuid>,) = sqlx::query_as("select auth.redeem_one_time_token($1, $2)")
            .bind(signin::hash_token(&token))
            .bind(purpose.name())
            .fetch_one(&mut *tx)
            .await?;
        let Some(user_id) = user_id else {
            return Ok(None);
        };
        let (account, session_id, refresh_token) =
            signin::open_session(&mut tx, &state, user_id, &headers, now).await?;
        // Built before committing: if signing fails the link is not spent and no session is left behind.
        let session =
            signin::session_response(&state, &account, session_id, "aal1", purpose.name(), refresh_token, now)?;
        tx.commit().await?;
        Ok::<_, ApiError>(Some(session))
    };
    match opened.await {
        Ok(Some(session)) => {
            let field = |name: &str| match &session[name] {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            redirect(
                destination,
                &[
                    ("access_token", &field("access_token")),
                    ("expires_at", &field("expires_at")),
                    ("expires_in", &field("expires_in")),
                    ("refresh_token", &field("refresh_token")),
                    ("token_type", "bearer"),
                    ("type", purpose.name()),
                ],
            )
        }
        Ok(None) => expired(destination),
        Err(e) => {
            tracing::error!(error = %e, "verify: failed");
            redirect(
                destination,
                &[
                    ("error", "server_error"),
                    ("error_code", "unexpected_failure"),
                    ("error_description", "Something went wrong. Please try the link again."),
                ],
            )
        }
    }
}

// ---- password reset ------------------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub(crate) struct RecoverQuery {
    redirect_to: Option<String>,
}

/// `POST /auth/v1/recover`: email a password-reset link. The answer is the same whether or not the address has an
/// account; the lookup and the email happen after the answer has gone.
pub(crate) async fn recover(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    Query(query): Query<RecoverQuery>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let Some(site) = state.config.site_url.clone() else {
        return Err(crate::routes::not_found().await);
    };
    let Some(destination) = destination(&state, query.redirect_to.as_deref()) else {
        return Err(ApiError::Internal);
    };
    let invalid = || {
        ApiError::refused(
            StatusCode::BAD_REQUEST,
            "validation_failed",
            "Unable to validate email address: invalid format",
        )
    };
    let Ok(Json(body)) = body else {
        return Err(invalid());
    };
    let Some(email) = normal_email(text(&body, "email")) else {
        return Err(invalid());
    };
    let limits = [
        (ip.as_str(), "recover:ip", RESETS_PER_IP, HOUR),
        (email.as_str(), "recover:email", RESETS_PER_EMAIL, HOUR),
    ];
    if !within_limits(&state, &limits).await? {
        return Err(ApiError::refused(
            StatusCode::TOO_MANY_REQUESTS,
            "over_email_send_rate_limit",
            "Too many password reset requests. Try again later.",
        ));
    }

    tokio::spawn(async move {
        let sent = async {
            let account: Option<(Uuid,)> = sqlx::query_as(
                "select u.id from auth.users u \
                  where lower(u.email) = $1 and u.is_sso_user = false and u.deleted_at is null \
                    and (u.banned_until is null or u.banned_until <= now()) \
                  order by u.created_at limit 1",
            )
            .bind(&email)
            .fetch_optional(&state.auth_pool)
            .await?;
            let Some((user_id,)) = account else {
                return Ok(());
            };
            let token = issue_link(&state, user_id, Purpose::Recovery, None).await?;
            mail::enqueue(
                &state.pool,
                mail::Kind::Recovery,
                &email,
                &link(&site, &token, Purpose::Recovery, &destination),
            )
            .await
        };
        if let Err::<(), sqlx::Error>(e) = sent.await {
            tracing::error!(error = %e, "recover: the reset email could not be queued");
        }
    });
    Ok(Json(json!({})))
}

// ---- password change -----------------------------------------------------------------------------------------------

/// `PUT /auth/v1/user`: set a new password for the signed-in account (after a reset link, or from Settings).
/// Nothing else about an account is changed here.
pub(crate) async fn change_password(
    State(state): State<AppState>,
    caller: Caller,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let who = caller.require_signed_in()?;
    let unprocessable =
        |code: &'static str, message: &'static str| ApiError::refused(StatusCode::UNPROCESSABLE_ENTITY, code, message);
    let Ok(Json(Value::Object(body))) = body else {
        return Err(ApiError::refused(
            StatusCode::BAD_REQUEST,
            "validation_failed",
            "The request body must be JSON",
        ));
    };
    if body
        .iter()
        .any(|(field, value)| field != "password" && !value.is_null())
    {
        return Err(unprocessable(
            "validation_failed",
            "Only the password can be changed here",
        ));
    }
    let Some(password) = body.get("password").and_then(Value::as_str) else {
        return Err(unprocessable("validation_failed", "A new password is required"));
    };
    if let Some(problem) = password_problem(password) {
        return Err(unprocessable("weak_password", problem));
    }
    let Some(password_hash) = hash_password(&state, password.to_string()).await else {
        return Err(ApiError::refused(
            StatusCode::SERVICE_UNAVAILABLE,
            "over_request_rate_limit",
            "Busy. Try again shortly.",
        ));
    };
    let (changed,): (bool,) = sqlx::query_as("select auth.set_password($1, $2, $3)")
        .bind(who.user_id)
        .bind(who.session_id)
        .bind(&password_hash)
        .fetch_one(&state.auth_pool)
        .await?;
    if !changed {
        return Err(ApiError::session_ended());
    }
    let account = signin::load_account(&state.auth_pool, who.user_id).await?;
    account.map(|a| Json(a.to_json())).ok_or(ApiError::session_ended())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_password_rule() {
        for good in ["Correct-horse-9", "aB3aB3aB3a", "Ünïcode-Pass-1x"] {
            assert_eq!(password_problem(good), None, "{good}");
        }
        for weak in [
            "",
            "Short-1a",
            "alllowercase-1",
            "ALLUPPERCASE-1",
            "NoDigits-here",
            "With\0nul-Aa1234",
        ] {
            assert_eq!(password_problem(weak), Some(WEAK_PASSWORD), "{weak:?}");
        }
        // bcrypt reads 72 bytes: one more is refused, not silently cut
        let long = format!("Aa1{}", "x".repeat(70));
        assert_eq!(password_problem(&long), Some(LONG_PASSWORD));
        assert_eq!(password_problem(&long[..72]), None);
    }

    #[test]
    fn email_addresses() {
        assert_eq!(normal_email("  Ada@Example.Test ").as_deref(), Some("ada@example.test"));
        assert_eq!(
            normal_email("a.b+c@sub.example.test").as_deref(),
            Some("a.b+c@sub.example.test")
        );
        for bad in [
            "",
            "ada",
            "ada@",
            "@example.test",
            "ada@example",
            "ada@.test",
            "ada@example.",
            "a@b@example.test",
            "ada @example.test",
            "ada@exa mple.test",
            "ada@example.test\r\nBcc: x@example.test",
            "adä@example.test",
        ] {
            assert_eq!(normal_email(bad), None, "{bad:?}");
        }
        assert_eq!(normal_email(&format!("{}@example.test", "a".repeat(250))), None);
    }

    #[test]
    fn pairs_are_percent_encoded() {
        assert_eq!(
            encode_pairs(&[("a", "b c"), ("redirect_to", "https://x.test/p?q=1#f"), ("e", "é&=")]),
            "a=b+c&redirect_to=https%3A%2F%2Fx.test%2Fp%3Fq%3D1%23f&e=%C3%A9%26%3D"
        );
    }
}
