//! The server-side functions the app calls by name at `/functions/v1/<name>`, ported from the edge functions in
//! `supabase/functions`. Each keeps the request and response shapes the screens already use. A name that has not
//! been ported yet answers 404.

mod onboard;
mod rate_limit;
mod ses_feedback;
mod unsubscribe;

pub(crate) use rate_limit::RateLimiter;
pub(crate) use ses_feedback::MAX_CERTIFICATE_FETCHES;

use crate::AppState;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/rate-limit", post(rate_limit::handle))
        .route("/atomic-onboard", post(onboard::handle))
        .route("/public-signup", post(crate::account::sign_up))
        .route("/ses-sns-events", post(ses_feedback::handle))
        .route(
            "/handle-email-unsubscribe",
            get(unsubscribe::check).post(unsubscribe::unsubscribe),
        )
}

/// An answer in the shape the edge functions used: a status and a JSON body, usually `{ error, detail }`.
#[derive(Debug)]
pub(crate) struct FnError {
    status: StatusCode,
    body: Value,
}

impl FnError {
    pub(crate) fn new(status: StatusCode, error: &str, detail: Option<&str>) -> Self {
        let mut body = json!({ "error": error });
        if let Some(detail) = detail {
            body["detail"] = json!(detail);
        }
        Self { status, body }
    }
    pub(crate) fn with_body(status: StatusCode, body: Value) -> Self {
        Self { status, body }
    }
    pub(crate) fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "Unauthorized", None)
    }
}

impl From<sqlx::Error> for FnError {
    fn from(e: sqlx::Error) -> Self {
        // The cause goes to the log, never to the caller.
        tracing::error!(error = %e, "function failed on a database error");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error", None)
    }
}

impl IntoResponse for FnError {
    fn into_response(self) -> Response {
        (self.status, Json(self.body)).into_response()
    }
}
