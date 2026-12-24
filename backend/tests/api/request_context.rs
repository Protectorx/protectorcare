//! The request context, end to end, against the database built by `db/build.sh`.
//! Run: `bash db/build.sh && cargo test`

use crate::common;

use axum::http::StatusCode;
use common::{ANON_KEY, ISSUER, SECRET, admin, call, claims, live_session, now, sign, state};
use protectorcare_api::{auth::Caller, db};
use serde_json::json;
use uuid::Uuid;

const BAD_TOKEN: &str = r#"{"code":401,"error_code":"bad_jwt","msg":"Invalid or expired token"}"#;
const SESSION_ENDED: &str = r#"{"code":403,"error_code":"session_not_found","msg":"Session not found"}"#;

#[tokio::test]
async fn no_token_is_anon_in_the_database() {
    let (status, body) = call(&state(2).await, "GET", "/v1/whoami", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        body,
        json!({ "user_id": null, "role": "anon", "database_role": "anon" })
    );
}

#[tokio::test]
async fn the_public_key_as_a_bearer_token_is_anon_and_other_header_shapes_are_refused() {
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let state = state(2).await;
    // what the browser client sends while nobody is signed in
    let (status, body) = call(&state, "GET", "/v1/whoami", Some(ANON_KEY), None).await;
    assert_eq!(
        (status, &body),
        (
            StatusCode::OK,
            &json!({ "user_id": null, "role": "anon", "database_role": "anon" })
        )
    );
    for header in [
        "Basic abc",
        "bearer lowercase-scheme",
        ANON_KEY,
        "Bearer",
        "Bearer  public-anon-key-for-tests",
    ] {
        let req = Request::builder()
            .uri("/v1/whoami")
            .header("authorization", header)
            .body(Body::empty())
            .unwrap();
        let res = protectorcare_api::app(state.clone()).oneshot(req).await.unwrap();
        assert_eq!(res.status(), StatusCode::UNAUTHORIZED, "{header:?}");
        let body = res.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(String::from_utf8_lossy(&body), BAD_TOKEN, "{header:?}");
    }
    // unknown paths answer in the same JSON shape
    let (status, body) = call(&state, "GET", "/v1/nothing-here", None, None).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::NOT_FOUND, Some("not_found"))
    );
}

#[tokio::test]
async fn each_role_gets_its_statement_timeout_inside_the_request() {
    let state = state(2).await;
    let (a, session) = live_session(&admin().await).await;
    let signed_in = Caller::from_token(&sign(&claims(a.id, session), SECRET), SECRET, ISSUER).unwrap();
    for (caller, expected) in [(Caller::anon(), "3s"), (signed_in, "8s")] {
        let mut tx = db::begin(&state.pool, &caller).await.unwrap();
        let (timeout,): (String,) = sqlx::query_as("select current_setting('statement_timeout')")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(timeout, expected);
        // and it really cuts a slow statement off
        if expected == "3s" {
            let err = sqlx::query("select pg_sleep(4)").execute(&mut *tx).await.unwrap_err();
            assert_eq!(err.as_database_error().and_then(|e| e.code()).as_deref(), Some("57014"));
        }
    }
}

#[tokio::test]
async fn a_valid_token_is_that_user_in_the_database() {
    let (a, session) = live_session(&admin().await).await;
    let token = sign(&claims(a.id, session), SECRET);
    let (status, body) = call(&state(2).await, "GET", "/v1/whoami", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body,
        json!({ "user_id": a.id, "role": "authenticated", "database_role": "authenticated" })
    );
}

#[tokio::test]
async fn a_token_naming_any_role_but_authenticated_is_refused() {
    let state = state(2).await;
    let (a, session) = live_session(&admin().await).await;
    for role in [
        json!("service_role"),
        json!("anon"),
        json!("postgres"),
        json!("AUTHENTICATED"),
        json!(""),
        json!(null),
        json!(["authenticated"]),
    ] {
        let mut c = claims(a.id, session);
        c["role"] = role.clone();
        let (status, body) = call(&state, "GET", "/v1/whoami", Some(&sign(&c, SECRET)), None).await;
        assert_eq!(
            (status, body.to_string().as_str()),
            (StatusCode::UNAUTHORIZED, BAD_TOKEN),
            "{role}"
        );
    }
    let mut c = claims(a.id, session);
    c.as_object_mut().unwrap().remove("role");
    assert_eq!(
        call(&state, "GET", "/v1/whoami", Some(&sign(&c, SECRET)), None).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn bad_tokens_are_refused_not_downgraded() {
    let state = state(2).await;
    let (a, session) = live_session(&admin().await).await;
    let good = || claims(a.id, session);
    let without = |name: &str| {
        let mut c = good();
        c.as_object_mut().unwrap().remove(name);
        c
    };
    let with = |name: &str, value: serde_json::Value| {
        let mut c = good();
        c[name] = value;
        c
    };
    assert_eq!(
        call(&state, "GET", "/v1/whoami", Some(&sign(&good(), SECRET)), None)
            .await
            .0,
        StatusCode::OK,
        "control"
    );

    let unsigned = "eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0.eyJzdWIiOiI3YjBjN2E3ZS01YTFmLTRhNTMtOWM1Ny0yZjBmM2I4YTlkMTEiLCJhdWQiOiJhdXRoZW50aWNhdGVkIiwiZXhwIjo0MTAyNDQ0ODAwfQ.";
    let cases = [
        (
            "wrong signing secret",
            sign(&good(), "another-secret-another-secret-012345"),
        ),
        ("expired a minute ago", sign(&with("exp", json!(now() - 60)), SECRET)),
        (
            "expired a second ago (no leeway)",
            sign(&with("exp", json!(now() - 2)), SECRET),
        ),
        ("no expiry", sign(&without("exp"), SECRET)),
        ("wrong audience", sign(&with("aud", json!("something-else")), SECRET)),
        ("no audience", sign(&without("aud"), SECRET)),
        (
            "another issuer (a token from the old platform)",
            sign(&with("iss", json!("https://x.supabase.co/auth/v1")), SECRET),
        ),
        ("no issuer", sign(&without("iss"), SECRET)),
        ("no subject", sign(&without("sub"), SECRET)),
        ("subject is not a uuid", sign(&with("sub", json!("admin")), SECRET)),
        ("no session", sign(&without("session_id"), SECRET)),
        ("session is not a uuid", sign(&with("session_id", json!("1")), SECRET)),
        ("alg none", unsigned.to_string()),
        ("not a token", "abc".to_string()),
        ("empty", String::new()),
    ];
    for (name, token) in cases {
        let (status, body) = call(&state, "GET", "/v1/whoami", Some(&token), None).await;
        assert_eq!(
            (status, body.to_string().as_str()),
            (StatusCode::UNAUTHORIZED, BAD_TOKEN),
            "{name}"
        );
    }
    assert_eq!(ISSUER, "protectorcare-api");
}

#[tokio::test]
async fn a_genuine_token_stops_working_the_moment_its_session_or_account_does() {
    let state = state(2).await;
    let admin = admin().await;
    let changes = [
        ("signed out", "update auth.sessions set ended_at = now() where id = $1"),
        (
            "idle too long",
            "update auth.sessions set idle_expires_at = now() - interval '1 second' where id = $1",
        ),
        (
            "too old",
            "update auth.sessions set expires_at = now() - interval '1 second' where id = $1",
        ),
        (
            "account banned",
            "update auth.users set banned_until = now() + interval '1 hour' where id = (select user_id from auth.sessions where id = $1)",
        ),
        (
            "account soft-deleted",
            "update auth.users set deleted_at = now() where id = (select user_id from auth.sessions where id = $1)",
        ),
        (
            "account deleted",
            "delete from auth.users where id = (select user_id from auth.sessions where id = $1)",
        ),
    ];
    for (name, change) in changes {
        let (a, session) = live_session(&admin).await;
        let token = sign(&claims(a.id, session), SECRET);
        assert_eq!(
            call(&state, "GET", "/v1/whoami", Some(&token), None).await.0,
            StatusCode::OK,
            "{name}: before"
        );
        sqlx::query(change).bind(session).execute(&admin).await.unwrap();
        let (status, body) = call(&state, "GET", "/v1/whoami", Some(&token), None).await;
        assert_eq!(
            (status, body.to_string().as_str()),
            (StatusCode::FORBIDDEN, SESSION_ENDED),
            "{name}: after"
        );
    }
    // a session id that belongs to someone else, or to nobody
    let (a, _) = live_session(&admin).await;
    let (_, other_session) = live_session(&admin).await;
    for (name, session) in [
        ("another user's session", other_session),
        ("no such session", Uuid::new_v4()),
    ] {
        let (status, _) = call(
            &state,
            "GET",
            "/v1/whoami",
            Some(&sign(&claims(a.id, session), SECRET)),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{name}");
    }
    // a ban that has ended no longer blocks
    let (a, session) = live_session(&admin).await;
    sqlx::query("update auth.users set banned_until = now() - interval '1 hour' where id = $1")
        .bind(a.id)
        .execute(&admin)
        .await
        .unwrap();
    assert_eq!(
        call(
            &state,
            "GET",
            "/v1/whoami",
            Some(&sign(&claims(a.id, session), SECRET)),
            None
        )
        .await
        .0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn the_caller_does_not_leak_to_the_next_request_on_the_same_connection() {
    let state = state(1).await; // one connection: every request reuses it
    let (a, session) = live_session(&admin().await).await;
    let token = sign(&claims(a.id, session), SECRET);
    for _ in 0..3 {
        let (_, body) = call(&state, "GET", "/v1/whoami", Some(&token), None).await;
        assert_eq!(body["user_id"], a.id.to_string());
        let (_, body) = call(&state, "GET", "/v1/whoami", None, None).await;
        assert_eq!(
            body,
            json!({ "user_id": null, "role": "anon", "database_role": "anon" })
        );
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
    let (a, session) = live_session(&admin().await).await;
    let caller = Caller::from_token(&sign(&claims(a.id, session), SECRET), SECRET, ISSUER).unwrap();
    // an account table no client role is granted: refused by the database, not by the API
    let mut tx = db::begin(&state.pool, &caller).await.unwrap();
    let err = sqlx::query("select count(*) from auth.users")
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(err.as_database_error().and_then(|e| e.code()).as_deref(), Some("42501"));
    drop(tx);
    // a row-secured table: a login with no organisation sees none of its rows
    let mut tx = db::begin(&state.pool, &caller).await.unwrap();
    let (n,): (i64,) = sqlx::query_as("select count(*) from public.secure_messages")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(n, 0);
    let (role,): (String,) = sqlx::query_as("select current_user::text")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(role, "authenticated");
}

#[tokio::test]
async fn the_api_login_reaches_no_account_table_and_only_allowed_origins_get_cors() {
    let state = state(2).await;
    for sql in [
        "select count(*) from auth.users",
        "select count(*) from auth.sessions",
        "select count(*) from auth.refresh_tokens",
        "select count(*) from auth.sign_in_failures",
        "select count(*) from auth.mfa_factors",
    ] {
        for role in ["authenticator", "anon", "authenticated"] {
            let mut tx = state.pool.begin().await.unwrap();
            if role != "authenticator" {
                sqlx::query("select set_config('role', $1, true)")
                    .bind(role)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
            let err = sqlx::query(sql).execute(&mut *tx).await.unwrap_err();
            assert_eq!(
                err.as_database_error().and_then(|e| e.code()).as_deref(),
                Some("42501"),
                "{role}: {sql}"
            );
        }
    }
    // client roles cannot ask whether someone else's session is alive
    for role in ["anon", "authenticated"] {
        let mut tx = state.pool.begin().await.unwrap();
        sqlx::query("select set_config('role', $1, true)")
            .bind(role)
            .execute(&mut *tx)
            .await
            .unwrap();
        let err = sqlx::query("select auth.session_active(gen_random_uuid(), gen_random_uuid())")
            .execute(&mut *tx)
            .await
            .unwrap_err();
        assert_eq!(
            err.as_database_error().and_then(|e| e.code()).as_deref(),
            Some("42501"),
            "{role}"
        );
    }

    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;
    for (origin, allowed) in [("https://app.example.test", true), ("https://evil.example.test", false)] {
        let req = Request::builder()
            .method("OPTIONS")
            .uri("/auth/v1/token?grant_type=password")
            .header("origin", origin)
            .header("access-control-request-method", "POST")
            .header(
                "access-control-request-headers",
                "authorization,content-type,apikey,x-client-info,x-supabase-api-version",
            )
            .body(Body::empty())
            .unwrap();
        let res = protectorcare_api::app(state.clone()).oneshot(req).await.unwrap();
        let header = res
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok());
        assert_eq!(header, allowed.then_some(origin), "{origin}");
        if allowed {
            let allow = res
                .headers()
                .get("access-control-allow-headers")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            for name in [
                "authorization",
                "content-type",
                "apikey",
                "x-client-info",
                "x-supabase-api-version",
                "prefer",
                "range",
                "range-unit",
                "accept-profile",
                "content-profile",
            ] {
                assert!(
                    allow.split(',').any(|h| h.trim().eq_ignore_ascii_case(name)),
                    "{name} is allowed: {allow}"
                );
            }
            let methods = res
                .headers()
                .get("access-control-allow-methods")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            for method in ["GET", "POST", "PATCH", "PUT", "DELETE"] {
                assert!(methods.contains(method), "{method}: {methods}");
            }
            assert!(
                res.headers().get("access-control-allow-credentials").is_none(),
                "no cookies are involved"
            );
        }
    }
}
