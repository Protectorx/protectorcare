//! `worker-mobile-setup`: a worker sets up the phone app from the link in their invitation, and sets the app's PIN
//! after an email and password sign-in. Anonymous: the invite token or the PIN session in the body is the
//! credential.
//!
//! - `POST /complete` `{ token, pin, device_info? }`: uses the invite once, sets the PIN and opens a 30-day PIN
//!   session (`worker_mobile_complete_setup`): `{ ok, session_token, employee_id, expires_at }`.
//! - `POST /send-code` `{ token }`: would text a 6-digit code to the mobile on file. Nothing sends texts on this
//!   stack yet, so it answers `{ ok: true, sent: false, reason: "sms_unavailable" }`, as the edge function did
//!   when its SMS service was not set up; the app then lets the worker go on and type their number.
//! - `POST /verify-code` `{ token, code }`: checks a texted code (`worker_mobile_invite_code_verify`).
//! - `POST /set-pin` `{ session_token, pin }`: the PIN for this phone, for any live PIN session
//!   (`worker_mobile_set_pin`): after an email and password sign-in (Login, then `/m/pin`), and Profile's "Change
//!   PIN".
//!
//! Ported from `supabase/functions/worker-mobile-setup`. Same requests and answers, except as listed.
//!
//! Different from the edge function, on purpose:
//!
//! - An invite can be used once, however many requests arrive with it at the same moment: its row is locked
//!   before `worker_mobile_complete_setup` runs, in the same transaction. Two requests could both use it before.
//! - An invite for a worker who is no longer an active employee (deactivated or deleted since it was sent) is
//!   answered as an expired one, and nothing is set up. It gave a working 30-day session before.
//! - `/complete` with a usable invite is limited to 30 per network in 15 minutes (429), and `/set-pin` to 5 PIN
//!   changes per worker in an hour (429), each counted before the PIN is hashed: the hash is deliberately slow,
//!   and nothing else limited how often either could be asked for it.
//! - PINs are hashed in a pool of their own, a bounded number at once; a request that gets no turn within 3
//!   seconds is answered 503 `busy` (the app shows "Couldn't finish setup" or its own retry message).
//! - `/set-pin` refuses a session whose worker is no longer an active employee (as an invalid session).
//! - The address recorded with a setup (`used_ip`, the audit entry) is the one the hosting layer reports
//!   (`CLIENT_IP_HEADER`), not the first `X-Forwarded-For` entry; and the session's device details are what the
//!   app sends (`screen`) plus the request's own `User-Agent` and how the session began (`via: "invite"`), not
//!   whatever keys the request put in `device_info`.
//! - A failure never carries the database's own words (the edge function passed them on from `/complete`); a
//!   suspended worker's setup is 403 `suspended`.
//! - The unused `GET /validate` is gone (the app previews invites with `worker_mobile_invite_preview`); every
//!   other path answers 404 `Not found`, as before.
//! - Requests are at most 4 KB.
//!
//! Kept: any live session may replace the PIN (and so clear its lockout), as the database function allows;
//! Profile's "Change PIN" depends on it.

use super::{FnError, SMALL_REQUEST_BYTES, raised, read_body};
use crate::net::{ClientIp, UNKNOWN_IP};
use crate::{AppState, worker_auth};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode};
use serde_json::{Value, json};
use uuid::Uuid;

/// Setups with a usable invite one network may start in `COMPLETE_WINDOW_SECONDS`.
pub(crate) const MAX_COMPLETES_PER_NETWORK: i32 = 30;
const COMPLETE_WINDOW_SECONDS: i32 = 15 * 60;
/// PIN changes one worker may make in `SET_PIN_WINDOW_SECONDS`.
pub(crate) const MAX_PIN_CHANGES: i32 = 5;
const SET_PIN_WINDOW_SECONDS: i32 = 60 * 60;

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

fn db(what: &'static str) -> impl Fn(sqlx::Error) -> FnError {
    move |e| {
        tracing::error!(error = %e, "worker-mobile-setup {what} failed on a database error");
        error(StatusCode::INTERNAL_SERVER_ERROR, &format!("{what} failed"))
    }
}

/// The request's JSON body, at most 4 KB.
async fn json_body(request: Request) -> Result<Value, FnError> {
    let Some(body) = read_body(request, SMALL_REQUEST_BYTES).await else {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "Request too large"));
    };
    serde_json::from_slice(&body).map_err(|_| error(StatusCode::BAD_REQUEST, "Invalid JSON"))
}

fn text<'a>(body: &'a Value, key: &str) -> &'a str {
    body.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn invalid_or_expired() -> FnError {
    error(StatusCode::NOT_FOUND, "invalid_or_expired")
}

async fn service(state: &AppState) -> Result<sqlx::Transaction<'_, sqlx::Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    super::as_service(&mut tx).await?;
    Ok(tx)
}

/// `POST /functions/v1/worker-mobile-setup/complete`.
pub(crate) async fn complete(
    State(state): State<AppState>,
    ip: ClientIp,
    headers: HeaderMap,
    request: Request,
) -> Result<Json<Value>, FnError> {
    let body = json_body(request).await?;
    let token = text(&body, "token");
    let pin = text(&body, "pin");
    if token.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "token required"));
    }
    if !worker_auth::valid_pin(pin) {
        return Err(error(StatusCode::BAD_REQUEST, "pin must be 4 digits"));
    }
    if token.chars().count() > worker_auth::MAX_TOKEN_CHARS {
        return Err(invalid_or_expired());
    }
    let db = db("setup");

    // The worker the invite is for, whose id salts the PIN's hash (worked out before any lock is taken); and, for a
    // usable invite, the network's allowance, counted before the slow hash.
    let employee: Option<Uuid> = {
        let mut tx = service(&state).await.map_err(&db)?;
        let found: Option<Uuid> = sqlx::query_scalar(
            "select employee_id from public.worker_mobile_invites \
              where invite_token = $1 and used_at is null and expires_at > now()",
        )
        .bind(token)
        .fetch_optional(&mut *tx)
        .await
        .map_err(&db)?;
        if found.is_some()
            && !worker_auth::within_limit(
                &mut tx,
                &ip.bucket,
                "worker-setup-complete",
                MAX_COMPLETES_PER_NETWORK,
                COMPLETE_WINDOW_SECONDS,
            )
            .await
            .map_err(&db)?
        {
            tracing::warn!(network = %ip.bucket, "worker app setup refused: too many from this network");
            return Err(error(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many setups from this network. Wait 15 minutes and try again.",
            ));
        }
        tx.commit().await.map_err(&db)?;
        found
    };
    let Some(employee) = employee else {
        return Err(invalid_or_expired());
    };
    let Some(pin_hash) = worker_auth::pin_hash(&state, pin, &employee.to_string()).await else {
        return Err(error(StatusCode::SERVICE_UNAVAILABLE, "busy"));
    };

    let screen: String = body
        .get("device_info")
        .and_then(|d| d.get("screen"))
        .and_then(Value::as_str)
        .unwrap_or_default()
        .chars()
        .take(40)
        .collect();
    let address = if ip.address == UNKNOWN_IP {
        String::new()
    } else {
        ip.address
    };
    let device = json!({
        "user_agent": worker_auth::user_agent(&headers),
        "screen": screen,
        "ip": address,
        "via": "invite",
    });

    let mut tx = service(&state).await.map_err(&db)?;
    // The invite, locked until this transaction ends: a second request with the same token waits, then finds it
    // used. Its worker must still be an active, undeleted employee.
    let invite: Option<(Uuid, bool)> = sqlx::query_as(
        "select i.employee_id, e.is_active and e.deleted_at is null \
           from public.worker_mobile_invites i join public.employees e on e.id = i.employee_id \
          where i.invite_token = $1 and i.used_at is null and i.expires_at > now() \
            for update of i",
    )
    .bind(token)
    .fetch_optional(&mut *tx)
    .await
    .map_err(&db)?;
    match invite {
        Some((id, true)) if id == employee => {}
        _ => return Err(invalid_or_expired()),
    }
    let done: Result<(String, Uuid, Value), sqlx::Error> = sqlx::query_as(
        "select session_token, employee_id, to_jsonb(expires_at) from public.worker_mobile_complete_setup($1, $2, $3)",
    )
    .bind(token)
    .bind(&pin_hash)
    .bind(&device)
    .fetch_one(&mut *tx)
    .await;
    let (session_token, employee_id, expires_at) = match done {
        Ok(row) => row,
        Err(e) if raised(&e, "worker_app_suspended") => {
            return Err(error(StatusCode::FORBIDDEN, "suspended"));
        }
        Err(e) if raised(&e, "Invalid or expired invite") => return Err(invalid_or_expired()),
        Err(e) => return Err(db(e)),
    };
    tx.commit().await.map_err(&db)?;
    Ok(Json(json!({
        "ok": true,
        "session_token": session_token,
        "employee_id": employee_id,
        "expires_at": expires_at,
    })))
}

/// `POST /functions/v1/worker-mobile-setup/send-code`.
pub(crate) async fn send_code(request: Request) -> Result<Json<Value>, FnError> {
    let body = json_body(request).await?;
    if text(&body, "token").is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "token required"));
    }
    // No SMS service on this stack yet: nothing is sent and no code is issued (`worker_auth::to_e164` is ready).
    Ok(Json(json!({ "ok": true, "sent": false, "reason": "sms_unavailable" })))
}

/// `POST /functions/v1/worker-mobile-setup/verify-code`.
pub(crate) async fn verify_code(State(state): State<AppState>, request: Request) -> Result<Json<Value>, FnError> {
    let body = json_body(request).await?;
    let token = text(&body, "token");
    let code: String = text(&body, "code").chars().filter(char::is_ascii_digit).collect();
    if token.is_empty() || code.len() != 6 {
        return Err(error(StatusCode::BAD_REQUEST, "Enter the 6-digit code."));
    }
    let cannot_check = || error(StatusCode::BAD_REQUEST, "Couldn’t check the code.");
    if token.chars().count() > worker_auth::MAX_TOKEN_CHARS {
        return Err(cannot_check());
    }
    let db = db("code check");
    let mut tx = service(&state).await.map_err(&db)?;
    let checked: Result<Option<bool>, sqlx::Error> =
        sqlx::query_scalar("select public.worker_mobile_invite_code_verify($1, $2)")
            .bind(token)
            .bind(worker_auth::code_hash(token, &code))
            .fetch_one(&mut *tx)
            .await;
    match checked {
        // a wrong code is counted against the invite, so it is kept
        Ok(right) => {
            tx.commit().await.map_err(&db)?;
            if right == Some(true) {
                Ok(Json(json!({ "ok": true })))
            } else {
                Err(error(
                    StatusCode::BAD_REQUEST,
                    "That code isn’t right — check the text and try again.",
                ))
            }
        }
        Err(e) if raised(&e, "code_expired") => Err(error(
            StatusCode::BAD_REQUEST,
            "That code has expired — send a new one.",
        )),
        Err(e) if raised(&e, "too_many_attempts") => {
            Err(error(StatusCode::BAD_REQUEST, "Too many wrong codes — send a new one."))
        }
        Err(e) => {
            if !raised(&e, "invalid_or_expired") {
                tracing::error!(error = %e, "worker-mobile-setup code check failed on a database error");
            }
            Err(cannot_check())
        }
    }
}

/// `POST /functions/v1/worker-mobile-setup/set-pin`.
pub(crate) async fn set_pin(State(state): State<AppState>, request: Request) -> Result<Json<Value>, FnError> {
    let body = json_body(request).await?;
    let session_token = text(&body, "session_token");
    let pin = text(&body, "pin");
    if session_token.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "session_token required"));
    }
    if !worker_auth::valid_pin(pin) {
        return Err(error(StatusCode::BAD_REQUEST, "pin must be 4 digits"));
    }
    let db = db("set-pin");
    let session = {
        let mut tx = service(&state).await.map_err(&db)?;
        let session = worker_auth::session(&mut tx, session_token).await.map_err(&db)?;
        // the worker's allowance of PIN changes, counted before the slow hash
        let allowed = match &session {
            Some(s) => worker_auth::within_limit(
                &mut tx,
                &s.employee_id.to_string(),
                "worker-set-pin",
                MAX_PIN_CHANGES,
                SET_PIN_WINDOW_SECONDS,
            )
            .await
            .map_err(&db)?,
            None => true,
        };
        // the session's use is recorded even when it goes no further, as the database function does
        tx.commit().await.map_err(&db)?;
        if !allowed {
            return Err(error(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many PIN changes. Try again in an hour.",
            ));
        }
        session
    };
    let Some(session) = session else {
        return Err(error(StatusCode::UNAUTHORIZED, "invalid_session"));
    };
    let Some(pin_hash) = worker_auth::pin_hash(&state, pin, &session.employee_id.to_string()).await else {
        // the PIN screen shows this text as it is
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Busy right now. Try again in a moment.",
        ));
    };
    let mut tx = service(&state).await.map_err(&db)?;
    let saved = sqlx::query("select public.worker_mobile_set_pin($1, $2)")
        .bind(session_token)
        .bind(&pin_hash)
        .execute(&mut *tx)
        .await;
    if let Err(e) = saved {
        tracing::error!(error = %e, "worker-mobile-setup: PIN not saved");
        return Err(error(StatusCode::BAD_REQUEST, "Couldn’t save your PIN."));
    }
    tx.commit().await.map_err(&db)?;
    Ok(Json(json!({ "ok": true })))
}

/// Any other path under `/functions/v1/worker-mobile-setup`.
pub(crate) async fn not_found() -> FnError {
    error(StatusCode::NOT_FOUND, "Not found")
}
