//! The request context, end to end, against the database built by `db/build.sh`.
//! Run: `bash db/build.sh && cargo test`   (DATABASE_URL overrides the default development database)

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use jsonwebtoken::{encode, EncodingKey, Header};
use protectorcare_api::{app, auth::Caller, config::Config, db, AppState};
use serde_json::{json, Value};
use sqlx::postgres::PgPoolOptions;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

const SECRET: &str = "test-secret-test-secret-test-secret-0123";
const USER: &str = "7b0c7a7e-5a1f-4a53-9c57-2f0f3b8a9d11";

async fn state(max_connections: u32) -> AppState {
    let database_url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "postgres://authenticator:authenticator@127.0.0.1:55432/postgres".into());
    let pool = PgPoolOptions::new().max_connections(max_connections).connect(&database_url).await.expect("database");
    AppState { pool, config: Arc::new(Config { database_url, jwt_secret: SECRET.into(), bind_addr: String::new() }) }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()
}

fn token(claims: Value, secret: &str) -> String {
    encode(&Header::default(), &claims, &EncodingKey::from_secret(secret.as_bytes()).unwrap()).unwrap()
}

fn good_claims() -> Value {
    json!({ "sub": USER, "aud": "authenticated", "exp": now() + 600, "role": "authenticated" })
}

async fn whoami(state: &AppState, authorization: Option<&str>) -> (StatusCode, Value) {
    let mut req = Request::builder().uri("/v1/whoami");
    if let Some(value) = authorization {
        req = req.header("authorization", value);
    }
    let res = app(state.clone()).oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
    let status = res.status();
    let body = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&body).unwrap())
}

#[tokio::test]
async fn no_token_is_anon_in_the_database() {
    let (status, body) = whoami(&state(2).await, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "user_id": null, "role": "anon", "database_role": "anon" }));
}

#[tokio::test]
async fn a_valid_token_is_that_user_in_the_database() {
    let bearer = format!("Bearer {}", token(good_claims(), SECRET));
    let (status, body) = whoami(&state(2).await, Some(&bearer)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "user_id": USER, "role": "authenticated", "database_role": "authenticated" }));
}

#[tokio::test]
async fn a_token_cannot_ask_for_a_stronger_role() {
    let mut claims = good_claims();
    claims["role"] = json!("service_role");
    let bearer = format!("Bearer {}", token(claims, SECRET));
    let (status, body) = whoami(&state(2).await, Some(&bearer)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["role"], "authenticated");
    assert_eq!(body["database_role"], "authenticated");
}

#[tokio::test]
async fn bad_tokens_are_refused_not_downgraded() {
    let state = state(2).await;
    let mut expired = good_claims();
    expired["exp"] = json!(now() - 600);
    let mut wrong_audience = good_claims();
    wrong_audience["aud"] = json!("something-else");
    let mut no_subject = good_claims();
    no_subject.as_object_mut().unwrap().remove("sub");
    let mut subject_not_a_uuid = good_claims();
    subject_not_a_uuid["sub"] = json!("admin");
    let unsigned = "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiI3YjBjN2E3ZS01YTFmLTRhNTMtOWM1Ny0yZjBmM2I4YTlkMTEiLCJhdWQiOiJhdXRoZW50aWNhdGVkIiwiZXhwIjo0MTAyNDQ0ODAwfQ.";
    let cases = [
        ("wrong signing secret", format!("Bearer {}", token(good_claims(), "another-secret-another-secret-012345"))),
        ("expired", format!("Bearer {}", token(expired, SECRET))),
        ("wrong audience", format!("Bearer {}", token(wrong_audience, SECRET))),
        ("no subject", format!("Bearer {}", token(no_subject, SECRET))),
        ("subject is not a uuid", format!("Bearer {}", token(subject_not_a_uuid, SECRET))),
        ("alg none", format!("Bearer {unsigned}")),
        ("not a token", "Bearer abc".to_string()),
        ("not a bearer header", "Basic abc".to_string()),
        ("empty bearer", "Bearer ".to_string()),
    ];
    for (name, header) in cases {
        let (status, body) = whoami(&state, Some(&header)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{name}");
        assert_eq!(body, json!({ "error": "invalid or expired token" }), "{name}");
    }
}

#[tokio::test]
async fn the_caller_does_not_leak_to_the_next_request_on_the_same_connection() {
    let state = state(1).await; // one connection: every request reuses it
    let bearer = format!("Bearer {}", token(good_claims(), SECRET));
    for _ in 0..3 {
        let (_, body) = whoami(&state, Some(&bearer)).await;
        assert_eq!(body["user_id"], USER);
        let (_, body) = whoami(&state, None).await;
        assert_eq!(body, json!({ "user_id": null, "role": "anon", "database_role": "anon" }));
    }
    // and outside any request context the connection is the login role with no caller left on it
    let (user, claims): (String, Option<String>) =
        sqlx::query_as("select current_user::text, nullif(current_setting('request.jwt.claims', true), '')")
            .fetch_one(&state.pool)
            .await
            .unwrap();
    assert_eq!((user.as_str(), claims), ("authenticator", None));
}

#[tokio::test]
async fn row_level_security_applies_inside_the_request_transaction() {
    let state = state(2).await;
    let caller = Caller::from_token(&token(good_claims(), SECRET), SECRET).unwrap();
    // an account table no client role is granted: refused by the database, not by the API
    let mut tx = db::begin(&state.pool, &caller).await.unwrap();
    let err = sqlx::query("select count(*) from auth.users").execute(&mut *tx).await.unwrap_err();
    assert_eq!(err.as_database_error().and_then(|e| e.code()).as_deref(), Some("42501"));
    drop(tx);
    // a row-secured table: a login with no organisation sees none of its rows
    let mut tx = db::begin(&state.pool, &caller).await.unwrap();
    let (n,): (i64,) = sqlx::query_as("select count(*) from public.secure_messages").fetch_one(&mut *tx).await.unwrap();
    assert_eq!(n, 0);
    // the login role cannot make itself a role that bypasses row-level security from request input:
    // set_config('role', ...) only accepts what db::begin passes, which is a fixed enum
    let (role,): (String,) = sqlx::query_as("select current_user::text").fetch_one(&mut *tx).await.unwrap();
    assert_eq!(role, "authenticated");
}
