//! Shared by the integration tests: the app wired to the development database built by `db/build.sh`.
#![allow(dead_code)]

use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Method, Request, StatusCode};
use http_body_util::BodyExt;
use jsonwebtoken::{EncodingKey, Header, encode};
use protectorcare_api::{AppState, app, config::Config};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;
use uuid::Uuid;

pub const SECRET: &str = "test-secret-test-secret-test-secret-0123";
pub const ISSUER: &str = "protectorcare-api";
pub const ANON_KEY: &str = "public-anon-key-for-tests";
pub const PASSWORD: &str = "Correct-horse-battery-9";

fn env_or(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.into())
}

pub fn config() -> Config {
    Config {
        database_url: env_or(
            "DATABASE_URL",
            "postgres://authenticator:authenticator@127.0.0.1:55432/postgres",
        ),
        auth_database_url: env_or(
            "AUTH_DATABASE_URL",
            "postgres://supabase_auth_admin:auth_admin@127.0.0.1:55432/postgres",
        ),
        jwt_secret: SECRET.into(),
        jwt_issuer: ISSUER.into(),
        anon_key: Some(ANON_KEY.into()),
        postgrest_url: Some(env_or("POSTGREST_URL", "http://127.0.0.1:55433")),
        postgrest_timeout_seconds: 15,
        bind_addr: String::new(),
        access_token_ttl: 3600,
        session_idle_seconds: 7 * 24 * 3600,
        session_max_seconds: 30 * 24 * 3600,
        allowed_origins: vec!["https://app.example.test".into()],
        site_url: Some("https://app.example.test".into()),
        turnstile_secret: None,
        turnstile_verify_url: protectorcare_api::config::DEFAULT_TURNSTILE_VERIFY_URL.into(),
        client_ip_header: None,
        // off in tests: the tests that pin the limits turn them on with their own numbers
        request_limits: None,
        ses_access_key_id: None,
        ses_secret_access_key: None,
        ses_region: "ap-southeast-2".into(),
        ses_configuration_set: None,
        ses_endpoint: None,
        jobs_database_url: None,
        job_timeout_seconds: 600,
        ses_sns_topic_arn: None,
        ses_sns_url_key: None,
        sns_endpoint: None,
        s3_endpoint: None,
        s3_bucket: None,
        s3_access_key_id: None,
        s3_secret_access_key: None,
        s3_region: "ap-southeast-2".into(),
        av_clamav_url: None,
        av_clamav_token: None,
        holidays_endpoint: None,
        preview_api_key: None,
        environment: "test".into(),
        allow_demo_seed: false,
        test_network: None,
    }
}

pub async fn state_with(config: Config, max_connections: u32) -> AppState {
    let pool = PgPoolOptions::new()
        .max_connections(max_connections)
        .connect(&config.database_url)
        .await
        .expect("database");
    let auth_pool = PgPoolOptions::new()
        .max_connections(3)
        .connect(&config.auth_database_url)
        .await
        .expect("auth database");
    AppState::new(pool, auth_pool, config)
}

pub async fn state(max_connections: u32) -> AppState {
    state_with(config(), max_connections).await
}

/// The database owner, for fixtures only: the service itself never connects like this.
pub async fn admin() -> PgPool {
    let url = env_or(
        "ADMIN_DATABASE_URL",
        "postgres://postgres:postgres@127.0.0.1:55432/postgres",
    );
    PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await
        .expect("admin database")
}

pub struct Account {
    pub id: Uuid,
    pub email: String,
}

/// A confirmed account whose password is PASSWORD.
pub async fn account(admin: &PgPool) -> Account {
    let id = Uuid::new_v4();
    let email = format!("signin-{id}@example.test");
    sqlx::query(
        "insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at) \
         values ($1, 'authenticated', 'authenticated', $2, $3, now(), '{\"full_name\":\"Sign In Test\"}', now(), now())",
    )
    .bind(id)
    .bind(&email)
    .bind(bcrypt::hash(PASSWORD, 4).unwrap())
    .execute(admin)
    .await
    .unwrap();
    Account { id, email }
}

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs()
}

pub fn sign(claims: &Value, secret: &str) -> String {
    encode(
        &Header::default(),
        claims,
        &EncodingKey::from_secret(secret.as_bytes()).unwrap(),
    )
    .unwrap()
}

/// The claims of a token this service would have issued for that user and session.
pub fn claims(user: Uuid, session: Uuid) -> Value {
    json!({ "iss": ISSUER, "sub": user, "aud": "authenticated", "exp": now() + 600, "role": "authenticated", "session_id": session })
}

/// A live session for a new account, without going through sign-in. Returns the account and the session id.
pub async fn live_session(admin: &PgPool) -> (Account, Uuid) {
    let a = account(admin).await;
    let session = Uuid::new_v4();
    sqlx::query("insert into auth.sessions (id, user_id, idle_expires_at, expires_at) values ($1, $2, now() + interval '1 day', now() + interval '7 days')")
        .bind(session)
        .bind(a.id)
        .execute(admin)
        .await
        .unwrap();
    (a, session)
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
    let res = app(state.clone()).oneshot(req.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

/// A stand-in for the object store: an S3-shaped server in this process that keeps what it is given.
#[derive(Default)]
pub struct Shelf {
    pub objects: Mutex<BTreeMap<String, Bytes>>,
    /// Every request the store received: method, path, headers.
    pub seen: Mutex<Vec<(String, String, HeaderMap)>>,
    pub fail_puts: AtomicBool,
    pub fail_deletes: AtomicBool,
    pub put_delay_ms: AtomicU64,
    pub delete_delay_ms: AtomicU64,
    pub fail_gets: AtomicBool,
}

impl Shelf {
    pub fn keys(&self) -> Vec<String> {
        self.objects.lock().unwrap().keys().cloned().collect()
    }
    pub fn count(&self, method: &str) -> usize {
        self.seen.lock().unwrap().iter().filter(|(m, _, _)| m == method).count()
    }
}

pub async fn store_stub(shelf: Arc<Shelf>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let router = axum::Router::new().fallback(
        move |method: Method, uri: axum::http::Uri, headers: HeaderMap, body: Bytes| {
            let shelf = shelf.clone();
            async move {
                let path = uri.path().to_string();
                shelf
                    .seen
                    .lock()
                    .unwrap()
                    .push((method.to_string(), path.clone(), headers.clone()));
                match method.as_str() {
                    "PUT" => {
                        tokio::time::sleep(std::time::Duration::from_millis(
                            shelf.put_delay_ms.load(Ordering::Relaxed),
                        ))
                        .await;
                        if shelf.fail_puts.load(Ordering::Relaxed) {
                            return (StatusCode::INTERNAL_SERVER_ERROR, Bytes::new());
                        }
                        // as a real store does: the body must be what the signed header says it is
                        let claimed = headers
                            .get("x-amz-content-sha256")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if claimed != hex::encode(Sha256::digest(&body)) {
                            return (StatusCode::BAD_REQUEST, Bytes::new());
                        }
                        shelf.objects.lock().unwrap().insert(path, body);
                        (StatusCode::OK, Bytes::new())
                    }
                    "GET" if shelf.fail_gets.load(Ordering::Relaxed) => {
                        (StatusCode::INTERNAL_SERVER_ERROR, Bytes::new())
                    }
                    "GET" => match shelf.objects.lock().unwrap().get(&path) {
                        Some(bytes) => (StatusCode::OK, bytes.clone()),
                        None => (StatusCode::NOT_FOUND, Bytes::new()),
                    },
                    "DELETE" => {
                        let delay = shelf.delete_delay_ms.load(Ordering::Relaxed);
                        tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
                        if shelf.fail_deletes.load(Ordering::Relaxed) {
                            return (StatusCode::INTERNAL_SERVER_ERROR, Bytes::new());
                        }
                        shelf.objects.lock().unwrap().remove(&path);
                        (StatusCode::NO_CONTENT, Bytes::new())
                    }
                    _ => (StatusCode::METHOD_NOT_ALLOWED, Bytes::new()),
                }
            }
        },
    );
    let router = router.layer(axum::extract::DefaultBodyLimit::disable());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

/// SEC6: the organisation's trial ended 40 days ago with no subscription, so it is expired: read-only, or, with
/// `closed`, its 30-day read-only window (opened a day after the trial ended) ended 9 days ago. Returns the state.
pub async fn lapse(admin: &PgPool, tenant: Uuid, closed: bool) -> String {
    sqlx::query(
        "update public.tenants set plan = 'professional', trial_ends_at = now() - interval '40 days' where id = $1",
    )
    .bind(tenant)
    .execute(admin)
    .await
    .unwrap();
    if closed {
        sqlx::query(
            "insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at) \
             values ($1, 'trial_ended', now() - interval '39 days', now() - interval '9 days')",
        )
        .bind(tenant)
        .execute(admin)
        .await
        .unwrap();
    }
    sqlx::query_scalar("select public.tenant_access_state($1)")
        .bind(tenant)
        .fetch_one(admin)
        .await
        .unwrap()
}

/// Renewed: a trial running again, and no window. Returns the state (`open`).
pub async fn renew(admin: &PgPool, tenant: Uuid) -> String {
    sqlx::query("delete from public.tenant_lapse_windows where tenant_id = $1")
        .bind(tenant)
        .execute(admin)
        .await
        .unwrap();
    sqlx::query("update public.tenants set trial_ends_at = now() + interval '30 days' where id = $1")
        .bind(tenant)
        .execute(admin)
        .await
        .unwrap();
    sqlx::query_scalar("select public.tenant_access_state($1)")
        .bind(tenant)
        .fetch_one(admin)
        .await
        .unwrap()
}

/// What SEC6's functions answer while the organisation's subscription has ended.
pub fn read_only_refusal() -> Value {
    serde_json::json!({ "error": "organisation_read_only",
        "message": "Your organisation's subscription has ended, so its records can be viewed and downloaded but not changed. Renew in Settings > Subscription." })
}

/// SEC6, keeping the organisation's plan (and so its modules): a failed payment whose 10-day grace ran out 5 days
/// ago, so it is read-only, or, with `closed`, its read-only window (opened 4 days ago) ended an hour ago. Undone
/// by `pay`. Returns the state.
pub async fn lapse_paid(admin: &PgPool, tenant: Uuid, closed: bool) -> String {
    sqlx::query(
        "insert into public.subscriptions (tenant_id, name, status, is_platform_billing, stripe_subscription_id, past_due_since) \
         values ($1, 'Platform', 'past_due', true, 'sub_lapse_' || $1::text, now() - interval '15 days') \
         on conflict do nothing",
    )
    .bind(tenant)
    .execute(admin)
    .await
    .unwrap();
    if closed {
        sqlx::query(
            "insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at) \
             values ($1, 'payment_failed', now() - interval '4 days', now() - interval '1 hour')",
        )
        .bind(tenant)
        .execute(admin)
        .await
        .unwrap();
    }
    sqlx::query_scalar("select public.tenant_access_state($1)")
        .bind(tenant)
        .fetch_one(admin)
        .await
        .unwrap()
}

/// Paid again: the failed subscription and any window gone. Returns the state (`open`).
pub async fn pay(admin: &PgPool, tenant: Uuid) -> String {
    for sql in [
        "delete from public.tenant_lapse_windows where tenant_id = $1",
        "delete from public.subscriptions where tenant_id = $1 and stripe_subscription_id = 'sub_lapse_' || $1::text",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(sql.to_string()))
            .bind(tenant)
            .execute(admin)
            .await
            .unwrap();
    }
    sqlx::query_scalar("select public.tenant_access_state($1)")
        .bind(tenant)
        .fetch_one(admin)
        .await
        .unwrap()
}
