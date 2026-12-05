use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    /// A request the service refuses, with a stable machine-readable reason.
    #[error("{message}")]
    Refused {
        status: StatusCode,
        code: &'static str,
        message: &'static str,
    },
    #[error(transparent)]
    Database(#[from] sqlx::Error),
    #[error("internal error")]
    Internal,
}

impl ApiError {
    pub const fn refused(status: StatusCode, code: &'static str, message: &'static str) -> Self {
        ApiError::Refused {
            status,
            code,
            message,
        }
    }
    /// The token is missing where one is needed, or is not one this service signed, or has expired.
    pub const fn bad_token() -> Self {
        Self::refused(
            StatusCode::UNAUTHORIZED,
            "bad_jwt",
            "Invalid or expired token",
        )
    }
    /// The token is genuine but its session has ended. The browser's auth client clears its stored session on this.
    pub const fn session_ended() -> Self {
        Self::refused(
            StatusCode::FORBIDDEN,
            "session_not_found",
            "Session not found",
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        // One shape for every error: the one the browser's auth client reads.
        let (status, code, message) = match &self {
            ApiError::Refused {
                status,
                code,
                message,
            } => (*status, *code, *message),
            ApiError::Database(e) => {
                // The cause goes to the log, never to the caller.
                tracing::error!(error = %e, "database error");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "unexpected_failure",
                    "Internal error",
                )
            }
            ApiError::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "unexpected_failure",
                "Internal error",
            ),
        };
        (
            status,
            Json(json!({ "code": status.as_u16(), "error_code": code, "msg": message })),
        )
            .into_response()
    }
}
