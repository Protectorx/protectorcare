//! Shared by the integration tests: the app wired to the development database built by `db/build.sh`.
#![allow(dead_code)]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app, config::Config};
use serde_json::Value;
use sqlx::postgres::PgPoolOptions;
use std::sync::Arc;
use tower::ServiceExt;

pub const SECRET: &str = "test-secret-test-secret-test-secret-0123";

pub async fn state(max_connections: u32) -> AppState {
    let database_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
        "postgres://authenticator:authenticator@127.0.0.1:55432/postgres".into()
    });
    let auth_database_url = std::env::var("AUTH_DATABASE_URL").unwrap_or_else(|_| {
        "postgres://supabase_auth_admin:auth_admin@127.0.0.1:55432/postgres".into()
    });
    let pool = PgPoolOptions::new()
        .max_connections(max_connections)
        .connect(&database_url)
        .await
        .expect("database");
    let auth_pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(&auth_database_url)
        .await
        .expect("auth database");
    let config = Config {
        database_url,
        auth_database_url,
        jwt_secret: SECRET.into(),
        bind_addr: String::new(),
        access_token_ttl: 3600,
    };
    AppState {
        pool,
        auth_pool,
        config: Arc::new(config),
    }
}

/// Send one request through the whole app. Returns the status and the JSON body (`Null` when there is none).
pub async fn call(
    state: &AppState,
    method: &str,
    uri: &str,
    bearer: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(token) = bearer {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    let body = match body {
        Some(json) => {
            req = req.header("content-type", "application/json");
            Body::from(json.to_string())
        }
        None => Body::empty(),
    };
    let res = app(state.clone())
        .oneshot(req.body(body).unwrap())
        .await
        .unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}
