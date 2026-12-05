use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;

#[derive(Debug, thiserror::Error)]
pub enum ApiError {
    #[error("invalid or expired token")]
    Unauthorized,
    /// A sign-in request the service refuses. `code` is a stable machine-readable reason.
    #[error("{message}")]
    Auth {
        status: StatusCode,
        code: &'static str,
        message: &'static str,
    },
    #[error(transparent)]
    Database(#[from] sqlx::Error),
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        if let ApiError::Auth {
            status,
            code,
            message,
        } = &self
        {
            // the shape the browser's auth client reads
            return (
                *status,
                Json(json!({ "code": status.as_u16(), "error_code": code, "msg": message })),
            )
                .into_response();
        }
        let (status, message) = match &self {
            ApiError::Unauthorized => (StatusCode::UNAUTHORIZED, self.to_string()),
            ApiError::Auth { .. } => unreachable!(),
            ApiError::Database(e) => {
                // The cause goes to the log, never to the caller.
                tracing::error!(error = %e, "database error");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "internal error".to_string(),
                )
            }
        };
        (status, Json(json!({ "error": message }))).into_response()
    }
}
