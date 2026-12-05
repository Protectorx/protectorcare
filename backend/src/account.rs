//! Accounts: sign-up, the links sent by email, password reset and password change.
//!
//! The paths and shapes are the ones the app already uses: the `public-signup` function, and the auth client's
//! `/auth/v1/verify`, `/auth/v1/recover` and `PUT /auth/v1/user`.
//!
//! Rules this module keeps:
//! - A new account cannot sign in until the link sent to its address has been used.
//! - Following a link changes nothing. It shows a page naming the account, and the link is spent only when the
//!   button on that page is pressed. A program that fetches every link in an email spends nothing.
//! - The password typed at sign-up takes effect only when that sign-up's link is used in the browser that signed
//!   up. Used anywhere else, the link confirms the address and its holder is asked to choose a password. So a
//!   password typed by someone who cannot read the inbox never becomes the account's password. A recovery link
//!   on a never-confirmed account likewise removes whatever password was typed before.
//! - A link works once, for a limited time, and using one cancels the account's other links. Only the hash of
//!   its token is stored.
//! - Asking for a password reset gets the same answer whether or not the address has an account, and the work
//!   that differs happens after the answer has gone.
//! - A link sends the browser to one fixed page of the app per kind of link, on the app's own address or an
//!   allowed origin. The request chooses nothing else about where the session goes.
//! - Changing a password needs a live session, ends every other session of the account and cancels its links.
//! - Sign-up and reset requests are limited per network and per email address; password changes per account.

use crate::functions::FnError;
use crate::net::{ClientIp, verify_turnstile};
use crate::signin::{self, BCRYPT_COST, MAX_PASSWORD_BYTES, PASSWORD_CHECK_WAIT};
use crate::{AppState, auth::Caller, error::ApiError, mail};
use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Form, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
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
const PASSWORD_CHANGES_PER_ACCOUNT: i32 = 5;
/// Reset emails being prepared at once after their requests were answered; beyond this a request is dropped.
pub(crate) const MAX_RESET_EMAILS_IN_PROGRESS: usize = 64;
/// The cookie that marks the browser a sign-up was made in. Sent back only to the link's own path.
const BROWSER_COOKIE: &str = "pc_signup";
const VERIFY_PATH: &str = "/auth/v1/verify";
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
    /// The one page of the app this kind of link ends on.
    const fn landing_path(self) -> &'static str {
        match self {
            Purpose::Signup => "/dashboard",
            Purpose::Recovery => "/reset-password",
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

/// An email address as stored: trimmed and lower-cased. `None` unless it is of the plain form
/// `local@domain.tld` in a narrow set of characters (the same form `auth.plain_email` accepts), so nothing in an
/// address can be read by a mail system as a second recipient or a display name.
fn normal_email(typed: &str) -> Option<String> {
    let email = typed.trim().to_ascii_lowercase();
    let (local, domain) = email.split_once('@')?;
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    let labels: Vec<&str> = domain.split('.').collect();
    let ok = email.len() <= MAX_EMAIL_CHARS
        && !local.is_empty()
        && local.chars().all(|c| plain(c) || "._%+'-".contains(c))
        && labels.len() >= 2
        && labels
            .iter()
            .all(|l| !l.is_empty() && l.chars().all(|c| plain(c) || c == '-'));
    ok.then_some(email)
}

/// Where a link sends the browser afterwards: the fixed page for that kind of link, on the origin the request
/// asked for when that is the app's own or an allowed one, otherwise on the app's own. The request contributes an
/// origin from a fixed list and nothing else: no path, no query, no fragment.
fn destination(state: &AppState, purpose: Purpose, requested: Option<&str>) -> Option<Url> {
    let site = Url::parse(state.config.site_url.as_deref()?).ok()?;
    let allowed = |url: &Url| {
        let origin = url.origin().ascii_serialization();
        matches!(url.scheme(), "https" | "http")
            && url.username().is_empty()
            && url.password().is_none()
            && (origin == site.origin().ascii_serialization() || state.config.allowed_origins.contains(&origin))
    };
    let mut destination = requested
        .filter(|r| r.len() <= 2000)
        .and_then(|r| Url::parse(r).ok())
        .filter(allowed)
        .unwrap_or(site);
    destination.set_path(purpose.landing_path());
    destination.set_query(None);
    destination.set_fragment(None);
    Some(destination)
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

/// Count this request against each limit `(who, what, how many, in how many seconds)`, in order. False at the
/// first one that is used up; the limits after it are not counted, so a caller already over its own limit cannot
/// use up anyone else's.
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
        if !ok {
            allowed = false;
            break;
        }
    }
    tx.commit().await?;
    Ok(allowed)
}

/// What a sign-up link carries besides its token.
struct Pending<'a> {
    password_hash: &'a str,
    meta: &'a Value,
    browser_hash: Vec<u8>,
}

/// Store a new link for the account and return its token. Only the hash is stored.
async fn issue_link(
    state: &AppState,
    user_id: Uuid,
    purpose: Purpose,
    pending: Option<Pending<'_>>,
) -> Result<String, sqlx::Error> {
    let token = signin::random_token();
    sqlx::query("select auth.issue_one_time_token($1, $2, $3, $4::text::interval, $5, $6, $7)")
        .bind(user_id)
        .bind(purpose.name())
        .bind(signin::hash_token(&token))
        .bind(format!("{} seconds", purpose.lifetime().num_seconds()))
        .bind(pending.as_ref().map(|p| p.password_hash))
        .bind(pending.as_ref().map(|p| p.meta))
        .bind(pending.as_ref().map(|p| p.browser_hash.as_slice()))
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

/// The value this browser was given at sign-up, if it sent one back.
fn browser_mark(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, value)| *name == BROWSER_COOKIE && !value.is_empty() && value.len() <= 100)
        .map(|(_, value)| value.to_string())
}

/// `public-signup`: the public sign-up form. Creates an unconfirmed account and emails its confirmation link. The
/// organisation is created later, after confirmation, by `atomic-onboard`.
pub(crate) async fn sign_up(
    State(state): State<AppState>,
    ip: ClientIp,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, FnError> {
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
    let requested = Some(text(&body, "redirect_to")).filter(|r| !r.is_empty());
    let Some(destination) = destination(&state, Purpose::Signup, requested) else {
        return Err(FnError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error", None));
    };

    // The network's own allowance first: a caller over it gets no further, so it cannot make this service call
    // the spam check, or use up an email address's allowance, without end.
    let too_many = || {
        refuse(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "Too many signup attempts. Please wait a while and try again.",
        )
    };
    let limit_unavailable = |e: sqlx::Error| {
        tracing::error!(error = %e, "sign-up: rate limit unavailable");
        refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "rate_limit_unavailable",
            "Please try again in a minute.",
        )
    };
    let per_network = [(ip.bucket.as_str(), "signup:ip", SIGNUPS_PER_IP, HOUR)];
    if !within_limits(&state, &per_network).await.map_err(limit_unavailable)? {
        return Err(too_many());
    }
    verify_turnstile(&state, body.get("turnstile_token"), &ip.address, "signup").await?;
    let per_email = [(email.as_str(), "signup:email", SIGNUPS_PER_EMAIL, HOUR)];
    if !within_limits(&state, &per_email).await.map_err(limit_unavailable)? {
        return Err(too_many());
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
    // gets its own link, carrying what was typed with it. A confirmed (or blocked) account is left exactly as
    // it is.
    if account_state != "created" && account_state != "pending" {
        return Ok(Json(json!({ "ok": true, "already_registered": true })).into_response());
    }
    // This browser is marked, and the link remembers the mark: the password above takes effect only if the link
    // is used from here.
    let mark = signin::random_token();
    let pending = Pending {
        password_hash: &password_hash,
        meta: &meta,
        browser_hash: signin::hash_token(&mark),
    };
    let token = issue_link(&state, user_id, Purpose::Signup, Some(pending)).await?;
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
    let secure = if site.starts_with("https://") { "; Secure" } else { "" };
    let cookie = format!(
        "{BROWSER_COOKIE}={mark}; Path={VERIFY_PATH}; Max-Age={}; HttpOnly; SameSite=Lax{secure}",
        SIGNUP_LINK_HOURS * 3600
    );
    let mut response = Json(json!({ "ok": true, "already_registered": false })).into_response();
    if let Ok(cookie) = HeaderValue::from_str(&cookie) {
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    Ok(response)
}

// ---- the link in the email -----------------------------------------------------------------------------------------

#[derive(Deserialize)]
pub(crate) struct LinkParams {
    token: Option<String>,
    r#type: Option<String>,
    redirect_to: Option<String>,
}

/// Send the browser on, with the outcome after the `#`: that part of an address is not sent to the server it
/// names. (It is in this response's `Location` header, so whatever sits in front of this service must not log
/// response headers.)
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

fn link_refused(destination: Url) -> Response {
    redirect(
        destination,
        &[
            ("error", "access_denied"),
            ("error_code", "otp_expired"),
            ("error_description", "Email link is invalid or has expired"),
        ],
    )
}

/// The parts of a link request, checked: where it ends, what kind it is, and its token.
fn link_parts(state: &AppState, params: LinkParams) -> Result<(Url, Purpose, String), Response> {
    let purpose = params.r#type.as_deref().and_then(Purpose::from_name);
    // an unknown kind still needs somewhere to send the error: the sign-up page's origin rules will do
    let Some(destination) = destination(state, purpose.unwrap_or(Purpose::Signup), params.redirect_to.as_deref())
    else {
        return Err(ApiError::refused(StatusCode::NOT_FOUND, "not_found", "Not found").into_response());
    };
    let token = params.token.filter(|t| !t.is_empty() && t.len() <= 200);
    match (purpose, token) {
        (Some(purpose), Some(token)) => Ok((destination, purpose, token)),
        _ => Err(link_refused(destination)),
    }
}

/// `GET /auth/v1/verify`: a link from an email was followed. Nothing changes. A good link gets a page naming the
/// account, with one button; pressing it is what uses the link (`confirm`). Anything else goes to the app with
/// an error.
pub(crate) async fn verify(State(state): State<AppState>, Query(params): Query<LinkParams>) -> Response {
    let (destination, purpose, token) = match link_parts(&state, params) {
        Ok(parts) => parts,
        Err(response) => return response,
    };
    let account: Result<Option<(String,)>, sqlx::Error> = sqlx::query_as(
        "select u.email::text from auth.one_time_tokens t join auth.users u on u.id = t.user_id \
          where t.token_hash = $1 and t.purpose = $2 and t.used_at is null and t.expires_at > now() \
            and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now()) \
            and (t.purpose <> 'signup' or u.email_confirmed_at is null)",
    )
    .bind(signin::hash_token(&token))
    .bind(purpose.name())
    .fetch_optional(&state.auth_pool)
    .await;
    let email = match account {
        Ok(Some((email,))) => email,
        Ok(None) => return link_refused(destination),
        Err(e) => return ApiError::from(e).into_response(),
    };
    let (title, lead, button) = match purpose {
        Purpose::Signup => (
            "Confirm your email",
            "Press the button to confirm this address and finish creating the ProtectorCare account for",
            "Confirm and continue",
        ),
        Purpose::Recovery => (
            "Reset your password",
            "Press the button to choose a new password for the ProtectorCare account of",
            "Continue",
        ),
    };
    let page = format!(
        "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <meta name=\"robots\" content=\"noindex\"><title>{title}</title>\
         <style>body{{font-family:Arial,sans-serif;background:#fff;color:#111;margin:0}}\
         main{{max-width:420px;margin:12vh auto;padding:0 24px}}h1{{font-size:22px}}\
         p{{font-size:15px;line-height:1.5;color:#444}}.who{{font-weight:bold;color:#111;word-break:break-all}}\
         button{{background:#000;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:15px;\
         cursor:pointer}}.note{{font-size:13px;color:#777;margin-top:28px}}</style></head><body><main>\
         <h1>{title}</h1><p>{lead}</p><p class=\"who\">{email}</p>\
         <form method=\"post\" action=\"{VERIFY_PATH}\">\
         <input type=\"hidden\" name=\"token\" value=\"{token}\">\
         <input type=\"hidden\" name=\"type\" value=\"{kind}\">\
         <input type=\"hidden\" name=\"redirect_to\" value=\"{destination}\">\
         <button type=\"submit\">{button}</button></form>\
         <p class=\"note\">If you did not ask for this, or this is not your account, close this page. \
         Nothing has changed.</p></main></body></html>",
        email = mail::escape(&email),
        token = mail::escape(&token),
        kind = purpose.name(),
        destination = mail::escape(destination.as_str()),
    );
    // The page runs no script and loads nothing. Its form may post here and be sent on to the app, nowhere else.
    let policy = format!(
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' {}; frame-ancestors 'none'; base-uri 'none'",
        destination.origin().ascii_serialization()
    );
    let mut response = Html(page).into_response();
    let headers = response.headers_mut();
    if let Ok(policy) = HeaderValue::from_str(&policy) {
        headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    response
}

/// `POST /auth/v1/verify`: the button on the link's page was pressed. A good link confirms the address, signs its
/// holder in and sends the browser to the app with the session; anything else sends it there with an error.
/// A sign-up link used outside the browser that signed up leaves the account without a password, and its holder
/// lands on the page that asks for one.
pub(crate) async fn confirm(
    State(state): State<AppState>,
    headers: HeaderMap,
    Form(params): Form<LinkParams>,
) -> Response {
    let (destination, purpose, token) = match link_parts(&state, params) {
        Ok(parts) => parts,
        Err(response) => return response,
    };
    let browser_hash = browser_mark(&headers).map(|mark| signin::hash_token(&mark));

    let used = async {
        let now = Utc::now();
        let mut tx = state.auth_pool.begin().await?;
        let redeemed: Option<(Uuid, bool)> =
            sqlx::query_as("select account_id, has_password from auth.redeem_one_time_token($1, $2, $3)")
                .bind(signin::hash_token(&token))
                .bind(purpose.name())
                .bind(browser_hash)
                .fetch_optional(&mut *tx)
                .await?;
        let Some((user_id, has_password)) = redeemed else {
            return Ok(None);
        };
        let (account, session_id, refresh_token) =
            signin::open_session(&mut tx, &state, user_id, &headers, now).await?;
        // Built before committing: if signing fails the link is not spent and no session is left behind.
        let session =
            signin::session_response(&state, &account, session_id, "aal1", purpose.name(), refresh_token, now)?;
        tx.commit().await?;
        Ok::<_, ApiError>(Some((session, has_password)))
    };
    match used.await {
        Ok(Some((session, has_password))) => {
            let field = |name: &str| match &session[name] {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            // an account with no password yet goes to the page that sets one, as after a reset link
            let (mut destination, kind) = (destination, purpose);
            let kind = if has_password { kind } else { Purpose::Recovery };
            destination.set_path(kind.landing_path());
            redirect(
                destination,
                &[
                    ("access_token", &field("access_token")),
                    ("expires_at", &field("expires_at")),
                    ("expires_in", &field("expires_in")),
                    ("refresh_token", &field("refresh_token")),
                    ("token_type", "bearer"),
                    ("type", kind.name()),
                ],
            )
        }
        Ok(None) => link_refused(destination),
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
    ip: ClientIp,
    Query(query): Query<RecoverQuery>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let Some(site) = state.config.site_url.clone() else {
        return Err(crate::routes::not_found().await);
    };
    let Some(destination) = destination(&state, Purpose::Recovery, query.redirect_to.as_deref()) else {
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
    // the network's allowance first: once it is used up, the email address's allowance is not touched
    let limits = [
        (ip.bucket.as_str(), "recover:ip", RESETS_PER_IP, HOUR),
        (email.as_str(), "recover:email", RESETS_PER_EMAIL, HOUR),
    ];
    if !within_limits(&state, &limits).await? {
        return Err(ApiError::refused(
            StatusCode::TOO_MANY_REQUESTS,
            "over_email_send_rate_limit",
            "Too many password reset requests. Try again later.",
        ));
    }

    // A bounded number are prepared at once. Past that the request is dropped (and logged), with the same answer.
    let Ok(turn) = state.reset_emails.clone().try_acquire_owned() else {
        tracing::error!("recover: too many reset emails in progress, one dropped");
        return Ok(Json(json!({})));
    };
    tokio::spawn(async move {
        let _turn = turn;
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
    let only_the_password = body.iter().all(|(field, value)| field == "password" || value.is_null());
    if !only_the_password {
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
    // Hashing is the expensive part and shares its turns with sign-in. So first: a live session, and not too
    // many changes for this account. A token whose session has ended gets no further than this.
    let (active,): (bool,) = sqlx::query_as("select auth.session_active($1, $2)")
        .bind(who.session_id)
        .bind(who.user_id)
        .fetch_one(&state.auth_pool)
        .await?;
    if !active {
        return Err(ApiError::session_ended());
    }
    let account_key = who.user_id.to_string();
    let limit = [(
        account_key.as_str(),
        "password:account",
        PASSWORD_CHANGES_PER_ACCOUNT,
        HOUR,
    )];
    if !within_limits(&state, &limit).await? {
        return Err(ApiError::refused(
            StatusCode::TOO_MANY_REQUESTS,
            "over_request_rate_limit",
            "Too many password changes. Try again later.",
        ));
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
        for good in [
            "a.b+c@sub.example.test",
            "o'brien@example.test",
            "a_b%c-d@ex-ample.test",
        ] {
            assert_eq!(normal_email(good).as_deref(), Some(good));
        }
        for bad in [
            "",
            "ada",
            "ada@",
            "@example.test",
            "ada@example",
            "ada@.test",
            "ada@example.",
            "ada@exam..ple.test",
            "a@b@example.test",
            "ada @example.test",
            "ada@exa mple.test",
            "ada@example.test
Bcc: x@example.test",
            "adä@example.test",
            // forms a mail system could read as a display name or a second recipient
            "x<victim@example.test>",
            "x1<victim@corp.example.test",
            "a,victim@example.test",
            "\"a\"@example.test",
            "a;b@example.test",
            "a@example.test>",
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
