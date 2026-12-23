//! `refresh-provider-register`: the Admin page's "Refresh registers now" (`RegistrationWorkflowPanel`, body `{}`).
//! The work is `crate::provider_register` (also run once a quarter by the scheduled job); this is who may ask.
//!
//! The same answer as the edge function: `{ ran, results: [{ program, source, ok, rows | error }], revalidated,
//! revalidate_error, status }`, 207 when something failed, or `{ ran: 0, ..., status: "skipped", reason:
//! "no_active_source" }`. Each loaded source's result also says what was left out (`skipped`).
//!
//! Different from the edge function, on purpose:
//! - A platform administrator (`platform_admin`) with a live session only. Anyone else signed in is 403
//!   `forbidden` (it was 401), an ended session 401.
//! - The request carries no options: anything but an empty body or `{}` is 400 `unsupported_request`. The edge
//!   function's two API-only modes are gone: `{ program, url }` loaded a file from an address the caller chose
//!   straight into the live register under a label the caller chose (taking over the official source's
//!   registration numbers, and with the official label replacing the official rows outright), and
//!   `{ source_id }` ran a source even when it was not active. Sources are configured, and switched on, through
//!   `set_provider_register_source`, as the screen does.
//! - Nothing of the fetched file, and no database or library error, is in the answer.
//! - One refresh at a time: while another (the quarterly job's, or another press) is running, the answer is 409
//!   `refresh_running`. The refresh runs in a task of its own, so a dropped connection does not stop it half done.

use super::{FnError, SMALL_RECEIVE_LIMIT, SMALL_REQUEST_BYTES, Unread, has_any_role, receive, service_transaction};
use crate::{AppState, auth::Caller, error::ApiError};
use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::Value;

/// Whether a request carries nothing: no body, blank, or `{}`.
fn asks_nothing(body: &[u8]) -> bool {
    if body.iter().all(u8::is_ascii_whitespace) {
        return true;
    }
    matches!(serde_json::from_slice::<Value>(body), Ok(Value::Object(map)) if map.is_empty())
}

/// `POST /functions/v1/refresh-provider-register`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    body: Body,
) -> Result<(StatusCode, Json<Value>), FnError> {
    let caller = caller.map_err(|_| FnError::unauthorized())?;
    let Some(who) = caller.signed_in else {
        return Err(FnError::unauthorized());
    };
    // Who is asking, before the request is read; nothing is kept open while it arrives.
    let Some(mut check) = service_transaction(&state, who).await? else {
        return Err(FnError::unauthorized());
    };
    if !has_any_role(&mut check, who.user_id, &["platform_admin"]).await? {
        return Err(FnError::new(StatusCode::FORBIDDEN, "forbidden", None));
    }
    check.rollback().await?;

    let body = match receive(body, SMALL_REQUEST_BYTES, SMALL_RECEIVE_LIMIT).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => {
            return Err(FnError::new(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", None));
        }
        Err(Unread::TooSlow) => {
            return Err(FnError::new(
                StatusCode::REQUEST_TIMEOUT,
                "too_slow",
                Some("The request took too long to arrive."),
            ));
        }
    };
    if !asks_nothing(&body) {
        return Err(FnError::new(
            StatusCode::BAD_REQUEST,
            "unsupported_request",
            Some(
                "This refreshes every active register source and takes no options. Configure and activate a \
                 source under Admin → Registration workflow.",
            ),
        ));
    }

    // in a task of its own (a disconnect does not stop it half done), and one at a time with the quarterly job
    let refreshed = match crate::provider_register::refresh(&state).await? {
        crate::provider_register::Refresh::Ran(refreshed) => refreshed,
        crate::provider_register::Refresh::Busy => {
            return Err(FnError::new(
                StatusCode::CONFLICT,
                "refresh_running",
                Some("A refresh of the registers is already running. Try again when it has finished."),
            ));
        }
    };
    let status = if refreshed.partial {
        StatusCode::MULTI_STATUS
    } else {
        StatusCode::OK
    };
    Ok((status, Json(refreshed.answer)))
}

#[cfg(test)]
mod tests {
    use super::asks_nothing;

    #[test]
    fn only_an_empty_request_asks_for_nothing() {
        for nothing in [&b""[..], b"  \n", b"{}", b" { } "] {
            assert!(asks_nothing(nothing), "{}", String::from_utf8_lossy(nothing));
        }
        for something in [
            &br#"{"program":"ndis","url":"https://x.example.com/a.csv"}"#[..],
            br#"{"source_id":"6a3f799e-4818-4224-ad71-46eb9a01401e"}"#,
            b"null",
            b"[]",
            b"\"x\"",
            b"not json",
        ] {
            assert!(!asks_nothing(something), "{}", String::from_utf8_lossy(something));
        }
    }
}
