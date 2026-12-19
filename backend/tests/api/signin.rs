//! Sign-in, end to end, against the database built by `db/build.sh`.

use crate::common;

use axum::http::StatusCode;
use base64::Engine;
use common::{Account, PASSWORD, account, admin, call, state};
use protectorcare_api::AppState;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const INVALID: &str = r#"{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}"#;
const BAD_REFRESH: &str = r#"{"code":400,"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}"#;
const SESSION_ENDED: &str = r#"{"code":403,"error_code":"session_not_found","msg":"Session not found"}"#;

async fn account_with(admin: &PgPool, change: &'static str) -> Account {
    let a = account(admin).await;
    sqlx::query(change).bind(a.id).execute(admin).await.unwrap();
    a
}

async fn sign_in(state: &AppState, email: &str, password: &str) -> (StatusCode, Value) {
    let body = json!({ "email": email, "password": password });
    call(state, "POST", "/auth/v1/token?grant_type=password", None, Some(body)).await
}

async fn refresh(state: &AppState, token: &str) -> (StatusCode, Value) {
    let body = json!({ "refresh_token": token });
    call(
        state,
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        None,
        Some(body),
    )
    .await
}

async fn count(admin: &PgPool, sql: &'static str, id: Uuid) -> i64 {
    let (n,): (i64,) = sqlx::query_as(sql).bind(id).fetch_one(admin).await.unwrap();
    n
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_else(|| panic!("no {key} in {v}")).to_string()
}

/// The claims inside an access token, without verifying it (the service's own verification is tested elsewhere).
fn claims_of(access_token: &str) -> Value {
    let payload = access_token.split('.').nth(1).unwrap();
    serde_json::from_slice(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(payload)
            .unwrap(),
    )
    .unwrap()
}

async fn user_status(state: &AppState, session: &Value) -> StatusCode {
    call(
        state,
        "GET",
        "/auth/v1/user",
        Some(&text(session, "access_token")),
        None,
    )
    .await
    .0
}

async fn whoami_status(state: &AppState, session: &Value) -> StatusCode {
    call(state, "GET", "/v1/whoami", Some(&text(session, "access_token")), None)
        .await
        .0
}

#[tokio::test]
async fn signing_in_gives_a_token_the_database_accepts_as_that_user() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let before = chrono::Utc::now().timestamp();
    let typed = format!("  {}  ", a.email.to_uppercase()); // case and surrounding spaces do not matter
    let (status, body) = sign_in(&state, &typed, PASSWORD).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["token_type"], "bearer");
    assert_eq!(body["expires_in"], 3600);
    assert_eq!(body["user"]["id"], a.id.to_string());
    assert_eq!(body["user"]["email"], a.email);
    assert_eq!(body["user"]["user_metadata"]["full_name"], "Sign In Test");
    assert!(
        !body.to_string().contains("encrypted_password"),
        "the password hash never leaves the service"
    );

    let access = text(&body, "access_token");
    let claims = claims_of(&access);
    assert_eq!(claims["iss"], "protectorcare-api");
    assert_eq!(claims["aud"], "authenticated");
    assert_eq!(claims["role"], "authenticated");
    assert_eq!(claims["sub"], a.id.to_string());
    assert_eq!(claims["email"], a.email);
    assert_eq!(claims["aal"], "aal1");
    assert_eq!(claims["amr"][0]["method"], "password");
    let exp = claims["exp"].as_i64().unwrap();
    assert!(
        (before + 3600..=before + 3605).contains(&exp),
        "exp is an hour from now: {exp}"
    );
    assert_eq!(body["expires_at"], exp);
    let session_id = Uuid::parse_str(claims["session_id"].as_str().unwrap()).unwrap();

    let (_, who) = call(&state, "GET", "/v1/whoami", Some(&access), None).await;
    assert_eq!(
        who,
        json!({ "user_id": a.id, "role": "authenticated", "database_role": "authenticated" })
    );
    let (status, me) = call(&state, "GET", "/auth/v1/user", Some(&access), None).await;
    assert_eq!((status, me["email"].as_str()), (StatusCode::OK, Some(a.email.as_str())));

    // what the sign-in left in the database
    assert_eq!(
        count(
            &admin,
            "select count(*) from auth.users where id = $1 and last_sign_in_at > now() - interval '1 minute'",
            a.id
        )
        .await,
        1
    );
    assert_eq!(
        count(
            &admin,
            "select count(*) from public.profiles where id = $1 and full_name = 'Sign In Test'",
            a.id
        )
        .await,
        1
    );
    let (n,): (i64,) = sqlx::query_as(
        "select count(*) from auth.sessions where id = $1 and user_id = $2 and ended_at is null \
            and idle_expires_at between now() + interval '6 days' and now() + interval '8 days' \
            and expires_at between now() + interval '29 days' and now() + interval '31 days'",
    )
    .bind(session_id)
    .bind(a.id)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(n, 1, "one live session with the configured idle and absolute lifetimes");
}

#[tokio::test]
async fn a_wrong_password_and_an_unknown_email_get_the_same_answer() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let no_password = account_with(&admin, "update auth.users set encrypted_password = null where id = $1").await;
    let odd_hash = account_with(
        &admin,
        "update auth.users set encrypted_password = 'not-a-bcrypt-hash' where id = $1",
    )
    .await;
    let sso = account_with(&admin, "update auth.users set is_sso_user = true where id = $1").await;
    let deleted = account_with(&admin, "update auth.users set deleted_at = now() where id = $1").await;
    let unique = Uuid::new_v4();
    let cases = [
        ("wrong password", a.email.clone(), "not-the-password".to_string()),
        ("empty password", a.email.clone(), String::new()),
        ("password with a NUL", a.email.clone(), format!("{PASSWORD}\0")),
        (
            "password longer than bcrypt reads",
            a.email.clone(),
            format!("{PASSWORD}{}", "x".repeat(80)),
        ),
        (
            "unknown email",
            format!("nobody-{unique}@example.test"),
            PASSWORD.to_string(),
        ),
        ("account with no password", no_password.email, PASSWORD.to_string()),
        (
            "account whose stored hash is not bcrypt",
            odd_hash.email,
            "not-a-bcrypt-hash".to_string(),
        ),
        ("single-sign-on account", sso.email, PASSWORD.to_string()),
        ("deleted account", deleted.email, PASSWORD.to_string()),
        (
            "sql in the email",
            format!("' or 1=1 -- {unique}"),
            PASSWORD.to_string(),
        ),
        ("wildcard email", format!("%{unique}"), PASSWORD.to_string()),
        (
            "NUL in the email",
            format!("a\0{unique}@example.test"),
            PASSWORD.to_string(),
        ),
        (
            "very long email",
            format!("{}{unique}@example.test", "a".repeat(400)),
            PASSWORD.to_string(),
        ),
        ("empty email", String::new(), PASSWORD.to_string()),
    ];
    for (name, email, password) in cases {
        let (status, body) = sign_in(&state, &email, &password).await;
        assert_eq!(
            (status, body.to_string().as_str()),
            (StatusCode::BAD_REQUEST, INVALID),
            "{name}"
        );
    }
    assert_eq!(
        count(&admin, "select count(*) from auth.sessions where user_id = $1", a.id).await,
        0
    );

    let requests = [
        (
            "no password field",
            "/auth/v1/token?grant_type=password",
            Some(json!({ "email": a.email })),
            "validation_failed",
        ),
        (
            "unknown grant",
            "/auth/v1/token?grant_type=magic",
            Some(json!({})),
            "unsupported_grant_type",
        ),
        (
            "body is not JSON",
            "/auth/v1/token?grant_type=password",
            None,
            "validation_failed",
        ),
        (
            "no grant type",
            "/auth/v1/token",
            Some(json!({})),
            "unsupported_grant_type",
        ),
    ];
    for (name, uri, body, code) in requests {
        let (status, body) = call(&state, "POST", uri, None, body).await;
        assert_eq!(
            (status, body["error_code"].as_str()),
            (StatusCode::BAD_REQUEST, Some(code)),
            "{name}"
        );
    }
}

fn failure_key(email: &str) -> Vec<u8> {
    use sha2::{Digest, Sha256};
    Sha256::digest(format!("sign-in:{email}").as_bytes()).to_vec()
}

async fn failures(admin: &PgPool, email: &str) -> i64 {
    let (n,): (i64,) = sqlx::query_as("select count(*) from auth.sign_in_failures where key = $1")
        .bind(failure_key(email))
        .fetch_one(admin)
        .await
        .unwrap();
    n
}

async fn age_failures(admin: &PgPool, email: &str, by: &'static str) {
    sqlx::query("update auth.sign_in_failures set failed_at = failed_at - $2::interval where key = $1")
        .bind(failure_key(email))
        .bind(by)
        .execute(admin)
        .await
        .unwrap();
}

const LOCKED: (StatusCode, Option<&str>) = (StatusCode::TOO_MANY_REQUESTS, Some("over_request_rate_limit"));

#[tokio::test]
async fn too_many_failures_lock_an_email_whether_or_not_it_has_an_account() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let unknown = format!("nobody-{}@example.test", Uuid::new_v4());
    for email in [a.email.clone(), unknown] {
        for attempt in 1..=10 {
            let (status, body) = sign_in(&state, &email, "not-the-password").await;
            assert_eq!(
                (status, body.to_string().as_str()),
                (StatusCode::BAD_REQUEST, INVALID),
                "attempt {attempt}"
            );
        }
        // from the eleventh on, attempts are refused before any password is checked, even the right one,
        // however the email is typed
        for password in ["not-the-password", PASSWORD, "not-the-password"] {
            let (status, body) = sign_in(&state, &format!(" {} ", email.to_uppercase()), password).await;
            assert_eq!((status, body["error_code"].as_str()), LOCKED);
        }
        // refused attempts are not themselves counted: exactly the ten failures are on record
        assert_eq!(failures(&admin, &email).await, 10);
    }
    // another account is unaffected, and a success leaves no row behind
    let b = account(&admin).await;
    assert_eq!(sign_in(&state, &b.email, PASSWORD).await.0, StatusCode::OK);
    assert_eq!(failures(&admin, &b.email).await, 0);

    // the lock lifts when the window has passed
    age_failures(&admin, &a.email, "16 minutes").await;
    assert_eq!(sign_in(&state, &a.email, PASSWORD).await.0, StatusCode::OK);
    // a success does not wipe earlier failures: nine failures, a success, one more failure, and it is locked
    age_failures(&admin, &a.email, "2 days").await;
    for _ in 0..9 {
        sign_in(&state, &a.email, "not-the-password").await;
    }
    assert_eq!(
        sign_in(&state, &a.email, PASSWORD).await.0,
        StatusCode::OK,
        "nine failures do not lock"
    );
    assert_eq!(
        sign_in(&state, &a.email, "not-the-password").await.1.to_string(),
        INVALID,
        "the tenth failure"
    );
    let (status, body) = sign_in(&state, &a.email, PASSWORD).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        LOCKED,
        "the success in between cleared nothing"
    );

    // the table holds hashes, not addresses
    let (leaks,): (i64,) = sqlx::query_as(
        "select count(*) from auth.sign_in_failures where encode(key, 'escape') like '%@%example%' or octet_length(key) <> 32",
    )
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(leaks, 0);
}

#[tokio::test]
async fn staying_under_the_short_limit_still_hits_a_daily_one() {
    let (state, admin) = (state(2).await, admin().await);
    for (earlier, locked) in [(49, false), (50, true)] {
        let a = account(&admin).await;
        // failures spread over the day, none inside the last 15 minutes
        sqlx::query("insert into auth.sign_in_failures (key, failed_at) select $1, now() - interval '2 hours' from generate_series(1, $2)")
            .bind(failure_key(&a.email))
            .bind(earlier)
            .execute(&admin)
            .await
            .unwrap();
        let (status, body) = sign_in(&state, &a.email, PASSWORD).await;
        assert_eq!(
            status == StatusCode::TOO_MANY_REQUESTS,
            locked,
            "{earlier} earlier failures: {body}"
        );
    }
}

#[tokio::test]
async fn guesses_sent_all_at_once_cannot_get_past_the_limit() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let mut tasks = Vec::new();
    for i in 0..30 {
        let (state, email) = (state.clone(), a.email.clone());
        tasks.push(tokio::spawn(async move {
            sign_in(&state, &email, &format!("guess-number-{i}")).await.0
        }));
    }
    let (mut checked, mut refused) = (0, 0);
    for task in tasks {
        match task.await.unwrap() {
            StatusCode::BAD_REQUEST => checked += 1,
            StatusCode::TOO_MANY_REQUESTS => refused += 1,
            other => panic!("unexpected {other}"),
        }
    }
    assert_eq!(checked + refused, 30);
    assert!(
        checked <= 10, // a burst may be refused outright; what must never happen is more than ten checks
        "at most ten guesses had their password checked, got {checked}"
    );
    assert!(failures(&admin, &a.email).await <= 10);
}

#[tokio::test]
async fn account_state_is_told_only_to_someone_who_knows_the_password() {
    let (state, admin) = (state(2).await, admin().await);
    let cases = [
        (
            "unconfirmed",
            "update auth.users set email_confirmed_at = null where id = $1",
            "email_not_confirmed",
        ),
        (
            "banned",
            "update auth.users set banned_until = now() + interval '1 day' where id = $1",
            "user_banned",
        ),
    ];
    for (name, change, code) in cases {
        let a = account_with(&admin, change).await;
        let (status, body) = sign_in(&state, &a.email, PASSWORD).await;
        assert_eq!(
            (status, body["error_code"].as_str()),
            (StatusCode::BAD_REQUEST, Some(code)),
            "{name}"
        );
        assert!(body.get("access_token").is_none());
        let (_, body) = sign_in(&state, &a.email, "not-the-password").await;
        assert_eq!(
            body.to_string(),
            INVALID,
            "{name}: a wrong password learns nothing about the account"
        );
        assert_eq!(
            count(&admin, "select count(*) from auth.sessions where user_id = $1", a.id).await,
            0,
            "{name}"
        );
    }
    let lifted = account_with(
        &admin,
        "update auth.users set banned_until = now() - interval '1 day' where id = $1",
    )
    .await;
    assert_eq!(
        sign_in(&state, &lifted.email, PASSWORD).await.0,
        StatusCode::OK,
        "a ban that has ended no longer blocks"
    );
}

#[tokio::test]
async fn a_refresh_token_works_once_and_a_replayed_one_ends_the_session() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let (_, first) = sign_in(&state, &a.email, PASSWORD).await;
    let token1 = text(&first, "refresh_token");

    let (status, second) = refresh(&state, &token1).await;
    assert_eq!(status, StatusCode::OK, "{second}");
    let token2 = text(&second, "refresh_token");
    assert_ne!(token1, token2);
    assert_eq!(second["user"]["id"], a.id.to_string());
    assert_eq!(
        claims_of(&text(&second, "access_token"))["session_id"],
        claims_of(&text(&first, "access_token"))["session_id"]
    );
    assert_eq!(whoami_status(&state, &second).await, StatusCode::OK);

    // a client that repeats the refresh straight away (its answer was lost, or two tabs raced) gets the SAME
    // successor: no second line of tokens is created, however often it repeats
    for _ in 0..3 {
        let (status, again) = refresh(&state, &token1).await;
        assert_eq!(
            (status, text(&again, "refresh_token")),
            (StatusCode::OK, token2.clone())
        );
    }
    assert_eq!(count(&admin, "select count(*) from auth.refresh_tokens t join auth.sessions s on s.id = t.session_id where s.user_id = $1", a.id).await, 2);

    // later, the used token comes back: it was copied. The whole session ends, its newest token included.
    sqlx::query("update auth.refresh_tokens set used_at = used_at - interval '11 seconds' where used_at is not null and session_id in (select id from auth.sessions where user_id = $1)")
        .bind(a.id)
        .execute(&admin)
        .await
        .unwrap();
    let (status, body) = refresh(&state, &token1).await;
    assert_eq!(
        (status, body.to_string().as_str()),
        (StatusCode::BAD_REQUEST, BAD_REFRESH)
    );
    let (status, body) = refresh(&state, &token2).await;
    assert_eq!(
        (status, body.to_string().as_str()),
        (StatusCode::BAD_REQUEST, BAD_REFRESH),
        "the newest token died with the session"
    );
    assert_eq!(user_status(&state, &second).await, StatusCode::FORBIDDEN);
    assert_eq!(
        whoami_status(&state, &second).await,
        StatusCode::FORBIDDEN,
        "and its access token stopped at once"
    );

    // signing in again starts a fresh session that is unaffected
    let (status, again) = sign_in(&state, &a.email, PASSWORD).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(refresh(&state, &text(&again, "refresh_token")).await.0, StatusCode::OK);
}

#[tokio::test]
async fn the_reuse_window_is_ten_seconds() {
    let (state, admin) = (state(2).await, admin().await);
    for (age, ok) in [("8 seconds", true), ("12 seconds", false), ("3 days", false)] {
        let a = account(&admin).await;
        let (_, first) = sign_in(&state, &a.email, PASSWORD).await;
        let token1 = text(&first, "refresh_token");
        refresh(&state, &token1).await;
        sqlx::query("update auth.refresh_tokens set used_at = now() - $2::interval where used_at is not null and session_id in (select id from auth.sessions where user_id = $1)")
            .bind(a.id)
            .bind(age)
            .execute(&admin)
            .await
            .unwrap();
        assert_eq!(
            refresh(&state, &token1).await.0 == StatusCode::OK,
            ok,
            "a repeat {age} after first use"
        );
        // a late repeat is a copied token however long ago it was used: the session is over
        let live = count(
            &admin,
            "select count(*) from auth.sessions where user_id = $1 and ended_at is null",
            a.id,
        )
        .await;
        assert_eq!(live == 1, ok, "{age}");
    }
}

#[tokio::test]
async fn concurrent_refreshes_of_one_token_agree_and_never_error() {
    let (state, admin) = (state(4).await, admin().await);
    let a = account(&admin).await;
    let (_, first) = sign_in(&state, &a.email, PASSWORD).await;
    let token1 = text(&first, "refresh_token");
    let mut tasks = Vec::new();
    for _ in 0..8 {
        let (state, token) = (state.clone(), token1.clone());
        tasks.push(tokio::spawn(async move { refresh(&state, &token).await }));
    }
    let mut successors = std::collections::BTreeSet::new();
    for task in tasks {
        let (status, body) = task.await.unwrap();
        assert_eq!(status, StatusCode::OK, "{body}");
        successors.insert(text(&body, "refresh_token"));
    }
    assert_eq!(successors.len(), 1, "every racer got the same successor");

    // sign-out racing refreshes: neither side may fail with a server error (lock order)
    let successor = successors.into_iter().next().unwrap();
    let access = text(&first, "access_token");
    let mut tasks = Vec::new();
    for i in 0..8 {
        let (state, token, access) = (state.clone(), successor.clone(), access.clone());
        tasks.push(tokio::spawn(async move {
            if i % 2 == 0 {
                refresh(&state, &token).await.0
            } else {
                call(&state, "POST", "/auth/v1/logout?scope=local", Some(&access), None)
                    .await
                    .0
            }
        }));
    }
    for task in tasks {
        let status = task.await.unwrap();
        assert!(!status.is_server_error(), "{status}");
    }
    assert_eq!(
        refresh(&state, &successor).await.0,
        StatusCode::BAD_REQUEST,
        "after the sign-out the session is over"
    );
}

#[tokio::test]
async fn refresh_tokens_are_stored_only_as_hashes_and_unknown_ones_are_refused() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let (_, body) = sign_in(&state, &a.email, PASSWORD).await;
    let token = text(&body, "refresh_token");
    assert!(token.len() >= 43, "256 bits of randomness");
    let (hash,): (Vec<u8>,) = sqlx::query_as("select t.token_hash from auth.refresh_tokens t join auth.sessions s on s.id = t.session_id where s.user_id = $1")
        .bind(a.id)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(hash.len(), 32);
    assert_ne!(hash, token.as_bytes());

    let hex_of_hash = hex::encode(&hash);
    let long = "A".repeat(500);
    for (name, bad) in [
        ("random", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        ("the hash in hex", hex_of_hash.as_str()),
        ("sql", "' or 1=1 --"),
        ("NUL", "a\0b"),
    ] {
        let (status, body) = refresh(&state, bad).await;
        assert_eq!(
            (status, body.to_string().as_str()),
            (StatusCode::BAD_REQUEST, BAD_REFRESH),
            "{name}"
        );
    }
    for (name, bad) in [("empty", ""), ("far too long", long.as_str())] {
        let (status, body) = refresh(&state, bad).await;
        assert_eq!(
            (status, body["error_code"].as_str()),
            (StatusCode::BAD_REQUEST, Some("validation_failed")),
            "{name}"
        );
    }
    // none of that touched the real session
    assert_eq!(refresh(&state, &token).await.0, StatusCode::OK);
}

#[tokio::test]
async fn signing_out_honours_its_scope_and_never_touches_another_user() {
    let (state, admin) = (state(2).await, admin().await);
    let (a, b) = (account(&admin).await, account(&admin).await);
    let (_, other) = sign_in(&state, &b.email, PASSWORD).await;
    let logout = |session: &Value, scope: &str| {
        let (state, access, uri) = (
            state.clone(),
            text(session, "access_token"),
            format!("/auth/v1/logout{scope}"),
        );
        async move { call(&state, "POST", &uri, Some(&access), None).await }
    };

    // local: only this device
    let (_, phone) = sign_in(&state, &a.email, PASSWORD).await;
    let (_, laptop) = sign_in(&state, &a.email, PASSWORD).await;
    assert_eq!(logout(&phone, "?scope=local").await.0, StatusCode::NO_CONTENT);
    let (status, body) = call(
        &state,
        "GET",
        "/auth/v1/user",
        Some(&text(&phone, "access_token")),
        None,
    )
    .await;
    assert_eq!(
        (status, body.to_string().as_str()),
        (StatusCode::FORBIDDEN, SESSION_ENDED)
    );
    assert_eq!(
        whoami_status(&state, &phone).await,
        StatusCode::FORBIDDEN,
        "the access token stops at once, not at expiry"
    );
    assert_eq!(
        refresh(&state, &text(&phone, "refresh_token")).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(user_status(&state, &laptop).await, StatusCode::OK);

    // the signed-out phone's token, still unexpired, cannot sign the laptop out
    let (status, body) = logout(&phone, "").await;
    assert_eq!(
        (status, body.to_string().as_str()),
        (StatusCode::FORBIDDEN, SESSION_ENDED)
    );
    assert_eq!(user_status(&state, &laptop).await, StatusCode::OK);

    // others: every device but this one
    let (_, tablet) = sign_in(&state, &a.email, PASSWORD).await;
    assert_eq!(logout(&laptop, "?scope=others").await.0, StatusCode::NO_CONTENT);
    assert_eq!(user_status(&state, &tablet).await, StatusCode::FORBIDDEN);
    assert_eq!(user_status(&state, &laptop).await, StatusCode::OK);

    // no scope means global, as the app's signOut() sends: every device
    let (_, tablet) = sign_in(&state, &a.email, PASSWORD).await;
    assert_eq!(logout(&tablet, "").await.0, StatusCode::NO_CONTENT);
    for session in [&tablet, &laptop] {
        assert_eq!(user_status(&state, session).await, StatusCode::FORBIDDEN);
        assert_eq!(
            refresh(&state, &text(session, "refresh_token")).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(
        count(
            &admin,
            "select count(*) from auth.sessions where user_id = $1 and ended_at is null",
            a.id
        )
        .await,
        0
    );
    assert_eq!(count(&admin, "select count(*) from auth.refresh_tokens t join auth.sessions s on s.id = t.session_id where s.user_id = $1", a.id).await, 0);

    // through all of it, the other user stayed signed in
    assert_eq!(user_status(&state, &other).await, StatusCode::OK);
    assert_eq!(refresh(&state, &text(&other, "refresh_token")).await.0, StatusCode::OK);

    assert_eq!(logout(&other, "?scope=everyone").await.0, StatusCode::BAD_REQUEST);
    assert_eq!(
        call(&state, "POST", "/auth/v1/logout", None, None).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        call(&state, "GET", "/auth/v1/user", None, None).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn a_session_ends_when_idle_too_long_or_too_old_or_its_account_goes() {
    let (state, admin) = (state(2).await, admin().await);
    let changes = [
        (
            "idle too long",
            "update auth.sessions set idle_expires_at = now() - interval '1 second' where user_id = $1",
        ),
        (
            "too old",
            "update auth.sessions set expires_at = now() - interval '1 second' where user_id = $1",
        ),
        (
            "banned",
            "update auth.users set banned_until = now() + interval '1 day' where id = $1",
        ),
        ("soft-deleted", "update auth.users set deleted_at = now() where id = $1"),
        ("deleted", "delete from auth.users where id = $1"),
    ];
    for (name, change) in changes {
        let a = account(&admin).await;
        let (_, session) = sign_in(&state, &a.email, PASSWORD).await;
        assert_eq!(user_status(&state, &session).await, StatusCode::OK, "{name}: before");
        sqlx::query(change).bind(a.id).execute(&admin).await.unwrap();
        assert_eq!(
            user_status(&state, &session).await,
            StatusCode::FORBIDDEN,
            "{name}: /auth/v1/user"
        );
        assert_eq!(
            whoami_status(&state, &session).await,
            StatusCode::FORBIDDEN,
            "{name}: data routes"
        );
        let (status, body) = refresh(&state, &text(&session, "refresh_token")).await;
        assert_eq!(
            (status, body.to_string().as_str()),
            (StatusCode::BAD_REQUEST, BAD_REFRESH),
            "{name}: refresh"
        );
        if name != "deleted" {
            assert_eq!(
                count(
                    &admin,
                    "select count(*) from auth.sessions where user_id = $1 and ended_at is null",
                    a.id
                )
                .await,
                0,
                "{name}: the refusal ended the session"
            );
        }
    }
    // a refresh pushes the idle limit out, but never past the absolute one
    let a = account(&admin).await;
    let (_, session) = sign_in(&state, &a.email, PASSWORD).await;
    sqlx::query("update auth.sessions set idle_expires_at = now() + interval '1 minute', expires_at = now() + interval '2 days' where user_id = $1").bind(a.id).execute(&admin).await.unwrap();
    assert_eq!(
        refresh(&state, &text(&session, "refresh_token")).await.0,
        StatusCode::OK
    );
    assert_eq!(count(&admin, "select count(*) from auth.sessions where user_id = $1 and idle_expires_at = expires_at and refreshed_at is not null", a.id).await, 1);
}

#[tokio::test]
async fn the_sign_in_login_can_do_only_what_sign_in_needs() {
    let admin = admin().await;
    let a = account(&admin).await;
    let url = std::env::var("AUTH_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://supabase_auth_admin:auth_admin@127.0.0.1:55432/postgres".into());
    let auth = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();
    let refused = [
        "update auth.users set encrypted_password = 'x' where id = $1",
        "update auth.users set raw_app_meta_data = '{}' where id = $1",
        "update auth.users set email = 'x@example.test' where id = $1",
        "delete from auth.users where id = $1",
        "insert into auth.users (id) values ($1)",
        "select secret from auth.mfa_factors where user_id = $1",
        "select * from auth.identities where user_id = $1",
        "select confirmation_token from auth.users where id = $1",
        "select recovery_token from auth.users where id = $1",
        "select * from auth.users where id = $1",
        "update auth.sessions set user_id = $1",
        "update auth.sessions set expires_at = now() + interval '10 years' where user_id = $1",
        "select * from public.profiles where id = $1",
    ];
    for sql in refused {
        let err = sqlx::query(sql).bind(a.id).execute(&auth).await.unwrap_err();
        assert_eq!(
            err.as_database_error().and_then(|e| e.code()).as_deref(),
            Some("42501"),
            "{sql}"
        );
    }
    sqlx::query("update auth.users set last_sign_in_at = now() where id = $1")
        .bind(a.id)
        .execute(&auth)
        .await
        .unwrap();
    let (bypass, superuser): (bool, bool) =
        sqlx::query_as("select rolbypassrls, rolsuper from pg_roles where rolname = current_user")
            .fetch_one(&auth)
            .await
            .unwrap();
    assert_eq!((bypass, superuser), (false, false));
}

#[tokio::test]
async fn an_ended_session_cannot_be_refreshed_even_if_its_tokens_are_still_stored() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let (_, session) = sign_in(&state, &a.email, PASSWORD).await;
    // ended by something that did not remove the tokens (the row is what counts)
    sqlx::query("update auth.sessions set ended_at = now() where user_id = $1")
        .bind(a.id)
        .execute(&admin)
        .await
        .unwrap();
    assert_eq!(
        count(&admin, "select count(*) from auth.refresh_tokens t join auth.sessions s on s.id = t.session_id where s.user_id = $1", a.id).await,
        1
    );
    let (status, body) = refresh(&state, &text(&session, "refresh_token")).await;
    assert_eq!(
        (status, body.to_string().as_str()),
        (StatusCode::BAD_REQUEST, BAD_REFRESH)
    );
}

#[tokio::test]
async fn a_password_is_never_matched_on_its_first_72_bytes_alone() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    // the longest password bcrypt reads in full
    let longest = "Aa1-".repeat(18);
    assert_eq!(longest.len(), 72);
    sqlx::query("update auth.users set encrypted_password = $2 where id = $1")
        .bind(a.id)
        .bind(bcrypt::hash(&longest, 4).unwrap())
        .execute(&admin)
        .await
        .unwrap();
    for extra in ["x", "xxxxxxxx"] {
        let (status, body) = sign_in(&state, &a.email, &format!("{longest}{extra}")).await;
        assert_eq!(
            (status, body.to_string().as_str()),
            (StatusCode::BAD_REQUEST, INVALID),
            "72 bytes + {extra:?}"
        );
    }
    assert_eq!(sign_in(&state, &a.email, &longest).await.0, StatusCode::OK);
}

#[tokio::test]
async fn housekeeping_removes_only_what_is_no_longer_needed() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let (_, live) = sign_in(&state, &a.email, PASSWORD).await;
    let old = Uuid::new_v4();
    let recently_ended = Uuid::new_v4();
    for (id, ended) in [(old, "40 days"), (recently_ended, "2 days")] {
        sqlx::query("insert into auth.sessions (id, user_id, idle_expires_at, expires_at, ended_at) values ($1, $2, now(), now(), now() - $3::interval)")
            .bind(id)
            .bind(a.id)
            .bind(ended)
            .execute(&admin)
            .await
            .unwrap();
    }
    sqlx::query("insert into auth.sign_in_failures (key, failed_at) values ($1, now() - interval '26 hours'), ($1, now() - interval '23 hours')")
        .bind(failure_key(&a.email))
        .execute(&admin)
        .await
        .unwrap();

    protectorcare_api::signin::housekeeping(&state).await.unwrap();

    assert_eq!(
        failures(&admin, &a.email).await,
        1,
        "the failure older than a day is gone, the newer one stays"
    );
    let left: Vec<(Uuid,)> = sqlx::query_as("select id from auth.sessions where user_id = $1")
        .bind(a.id)
        .fetch_all(&admin)
        .await
        .unwrap();
    let left: Vec<Uuid> = left.into_iter().map(|(id,)| id).collect();
    assert!(!left.contains(&old), "a session that ended 40 days ago is removed");
    assert!(left.contains(&recently_ended), "one that ended 2 days ago is kept");
    assert_eq!(left.len(), 2);
    assert_eq!(
        user_status(&state, &live).await,
        StatusCode::OK,
        "the live session is untouched"
    );
    assert_eq!(refresh(&state, &text(&live, "refresh_token")).await.0, StatusCode::OK);
}
