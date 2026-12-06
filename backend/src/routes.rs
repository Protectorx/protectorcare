use crate::{AppState, auth::Caller, db, error::ApiError};
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        .route("/v1/whoami", get(whoami))
        .nest("/auth/v1", crate::signin::router())
        .nest("/rest/v1", crate::rest::router())
        .nest("/functions/v1", crate::functions::router())
        .nest("/storage/v1", crate::storage::router())
}

async fn health(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    sqlx::query("select 1").execute(&state.pool).await?;
    Ok(Json(json!({ "status": "ok" })))
}

/// What the database itself believes about the caller. Used to prove the request context end to end.
async fn whoami(State(state): State<AppState>, caller: Caller) -> Result<Json<Value>, ApiError> {
    let mut tx = db::begin(&state.pool, &caller).await?;
    let (uid, role, db_user): (Option<Uuid>, Option<String>, String) =
        sqlx::query_as("select auth.uid(), auth.role(), current_user::text")
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Json(json!({ "user_id": uid, "role": role, "database_role": db_user })))
}

/// Unknown paths get the same JSON error shape as everything else.
pub async fn not_found() -> ApiError {
    ApiError::refused(axum::http::StatusCode::NOT_FOUND, "not_found", "Not found")
}
