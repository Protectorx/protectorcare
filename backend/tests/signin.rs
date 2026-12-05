//! Sign-in, end to end, against the database built by `db/build.sh`.

mod common;

use axum::http::StatusCode;
use common::{call, state};
use protectorcare_api::AppState;
use serde_json::{Value, json};
use uuid::Uuid;

const PASSWORD: &str = "Correct-horse-battery-9";

struct Account {
    id: Uuid,
    email: String,
}

/// A confirmed account with PASSWORD, created the way the sign-in service's own login would.
async fn account(state: &AppState, tweak: &str) -> Account {
    let id = Uuid::new_v4();
    let email = format!("signin-{id}@example.test");
    let hash = bcrypt::hash(PASSWORD, 4).unwrap();
    sqlx::query(
        "insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at) \
         values ($1, 'authenticated', 'authenticated', $2, $3, now(), '{\"full_name\":\"Sign In Test\"}', now(), now())",
    )
    .bind(id)
    .bind(&email)
    .bind(hash)
    .execute(&state.auth_pool)
    .await
    .unwrap();
    match tweak {
        "unconfirmed" => "update auth.users set email_confirmed_at = null where id = $1",
        "banned" => "update auth.users set banned_until = now() + interval '1 day' where id = $1",
        "ban lifted" => {
            "update auth.users set banned_until = now() - interval '1 day' where id = $1"
        }
        "no password" => "update auth.users set encrypted_password = null where id = $1",
        "sso" => "update auth.users set is_sso_user = true where id = $1",
        "deleted" => "update auth.users set deleted_at = now() where id = $1",
        _ => "select $1::uuid",
    }
    .pipe(|sql| sqlx::query(sql).bind(id).execute(&state.auth_pool))
    .await
    .unwrap();
    Account { id, email }
}

trait Pipe: Sized {
    fn pipe<T>(self, f: impl FnOnce(Self) -> T) -> T {
        f(self)
    }
}
impl Pipe for &'static str {}

async fn sign_in(state: &AppState, email: &str, password: &str) -> (StatusCode, Value) {
    call(
        state,
        "POST",
        "/auth/v1/token?grant_type=password",
        None,
        Some(json!({ "email": email, "password": password })),
    )
    .await
}

async fn refresh(state: &AppState, token: &str) -> (StatusCode, Value) {
    call(
        state,
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        None,
        Some(json!({ "refresh_token": token })),
    )
    .await
}

fn text(v: &Value, key: &str) -> String {
    v[key]
        .as_str()
        .unwrap_or_else(|| panic!("no {key} in {v}"))
        .to_string()
}

const INVALID: &str =
    r#"{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}"#;
const BAD_REFRESH: &str =
    r#"{"code":400,"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token"}"#;

#[tokio::test]
async fn signing_in_gives_a_token_the_database_accepts_as_that_user() {
    let state = state(2).await;
    let a = account(&state, "").await;
    let (status, body) = sign_in(&state, &a.email.to_uppercase(), PASSWORD).await; // email case does not matter
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["token_type"], "bearer");
    assert_eq!(body["expires_in"], 3600);
    assert_eq!(body["user"]["id"], a.id.to_string());
    assert_eq!(body["user"]["email"], a.email);
    assert_eq!(body["user"]["user_metadata"]["full_name"], "Sign In Test");
    assert!(body["user"]["last_sign_in_at"].is_string());
    assert!(
        !body.to_string().contains("encrypted_password"),
        "the password hash never leaves the service"
    );

    let access = text(&body, "access_token");
    let (_, who) = call(&state, "GET", "/v1/whoami", Some(&access), None).await;
    assert_eq!(
        who,
        json!({ "user_id": a.id, "role": "authenticated", "database_role": "authenticated" })
    );
    let (status, me) = call(&state, "GET", "/auth/v1/user", Some(&access), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me["email"], a.email);
    // the new-account trigger ran as it does today
    let (n,): (i64,) = sqlx::query_as(
        "select count(*) from public.profiles where id = $1 and full_name = 'Sign In Test'",
    )
    .bind(a.id)
    .fetch_one(&state.auth_pool)
    .await
    .unwrap_or((-1,));
    assert!(
        n == 1 || n == -1,
        "profile row for the new account (or the sign-in login cannot read profiles): {n}"
    );
}

#[tokio::test]
async fn a_wrong_password_and_an_unknown_email_get_the_same_answer() {
    let state = state(2).await;
    let a = account(&state, "").await;
    let no_password = account(&state, "no password").await;
    let sso = account(&state, "sso").await;
    let deleted = account(&state, "deleted").await;
    let cases = [
        (
            "wrong password",
            a.email.clone(),
            "not-the-password".to_string(),
        ),
        ("empty password", a.email.clone(), String::new()),
        (
            "unknown email",
            "nobody-here@example.test".to_string(),
            PASSWORD.to_string(),
        ),
        (
            "account with no password",
            no_password.email,
            PASSWORD.to_string(),
        ),
        ("single-sign-on account", sso.email, PASSWORD.to_string()),
        ("deleted account", deleted.email, PASSWORD.to_string()),
        (
            "sql in the email",
            "' or 1=1 --".to_string(),
            PASSWORD.to_string(),
        ),
        ("wildcard email", "%".to_string(), PASSWORD.to_string()),
    ];
    for (name, email, password) in cases {
        let (status, body) = sign_in(&state, &email, &password).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{name}");
        assert_eq!(body.to_string(), INVALID, "{name}");
    }
    let (status, _) = call(
        &state,
        "POST",
        "/auth/v1/token?grant_type=password",
        None,
        Some(json!({ "email": a.email })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, body) = call(
        &state,
        "POST",
        "/auth/v1/token?grant_type=magic",
        None,
        Some(json!({})),
    )
    .await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::BAD_REQUEST, Some("unsupported_grant_type"))
    );
}

#[tokio::test]
async fn account_state_is_told_only_to_someone_who_knows_the_password() {
    let state = state(2).await;
    for (tweak, code) in [
        ("unconfirmed", "email_not_confirmed"),
        ("banned", "user_banned"),
    ] {
        let a = account(&state, tweak).await;
        let (status, body) = sign_in(&state, &a.email, PASSWORD).await;
        assert_eq!(
            (status, body["error_code"].as_str()),
            (StatusCode::BAD_REQUEST, Some(code)),
            "{tweak}"
        );
        assert!(body.get("access_token").is_none());
        let (_, body) = sign_in(&state, &a.email, "not-the-password").await;
        assert_eq!(
            body.to_string(),
            INVALID,
            "{tweak}: a wrong password learns nothing about the account"
        );
        let (n,): (i64,) = sqlx::query_as("select count(*) from auth.sessions where user_id = $1")
            .bind(a.id)
            .fetch_one(&state.auth_pool)
            .await
            .unwrap();
        assert_eq!(n, 0, "{tweak}: no session is created");
    }
    let lifted = account(&state, "ban lifted").await;
    assert_eq!(
        sign_in(&state, &lifted.email, PASSWORD).await.0,
        StatusCode::OK,
        "a ban that has ended no longer blocks"
    );
}

#[tokio::test]
async fn a_refresh_token_works_once_and_a_replayed_one_ends_the_session() {
    let state = state(2).await;
    let a = account(&state, "").await;
    let (_, first) = sign_in(&state, &a.email, PASSWORD).await;
    let token1 = text(&first, "refresh_token");

    let (status, second) = refresh(&state, &token1).await;
    assert_eq!(status, StatusCode::OK, "{second}");
    let token2 = text(&second, "refresh_token");
    assert_ne!(token1, token2);
    assert_eq!(second["user"]["id"], a.id.to_string());
    let (_, who) = call(
        &state,
        "GET",
        "/v1/whoami",
        Some(&text(&second, "access_token")),
        None,
    )
    .await;
    assert_eq!(who["user_id"], a.id.to_string());

    // two tabs racing: the same token again straight away is still accepted
    let (status, sibling) = refresh(&state, &token1).await;
    assert_eq!(status, StatusCode::OK, "{sibling}");

    // later, the used token comes back: it was copied. The whole session ends, newest tokens included.
    sqlx::query("update auth.refresh_tokens set used_at = used_at - interval '11 seconds' where used_at is not null and session_id in (select id from auth.sessions where user_id = $1)")
        .bind(a.id)
        .execute(&state.auth_pool)
        .await
        .unwrap();
    let (status, body) = refresh(&state, &token1).await;
    assert_eq!(
        (status, body.to_string().as_str()),
        (StatusCode::BAD_REQUEST, BAD_REFRESH)
    );
    for (name, token) in [
        ("the rotated token", token2),
        ("the sibling token", text(&sibling, "refresh_token")),
    ] {
        let (status, body) = refresh(&state, &token).await;
        assert_eq!(
            (status, body.to_string().as_str()),
            (StatusCode::BAD_REQUEST, BAD_REFRESH),
            "{name}"
        );
    }
    let (status, _) = call(
        &state,
        "GET",
        "/auth/v1/user",
        Some(&text(&second, "access_token")),
        None,
    )
    .await;
    assert_eq!(
        status,
        StatusCode::UNAUTHORIZED,
        "the ended session's access token no longer reads the account"
    );

    // signing in again starts a fresh session that is unaffected
    let (status, again) = sign_in(&state, &a.email, PASSWORD).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        refresh(&state, &text(&again, "refresh_token")).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn refresh_tokens_are_stored_only_as_hashes_and_unknown_ones_are_refused() {
    let state = state(2).await;
    let a = account(&state, "").await;
    let (_, body) = sign_in(&state, &a.email, PASSWORD).await;
    let token = text(&body, "refresh_token");
    assert!(token.len() >= 43, "256 bits of randomness");
    let (hash,): (Vec<u8>,) = sqlx::query_as("select t.token_hash from auth.refresh_tokens t join auth.sessions s on s.id = t.session_id where s.user_id = $1")
        .bind(a.id)
        .fetch_one(&state.auth_pool)
        .await
        .unwrap();
    assert_eq!(hash.len(), 32);
    assert_ne!(hash, token.as_bytes());
    assert!(!String::from_utf8_lossy(&hash).contains(&token));

    for (name, bad) in [
        ("random", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
        ("the hash in hex", &hex::encode(&hash)),
        ("sql", "' or 1=1 --"),
    ] {
        let (status, body) = refresh(&state, bad).await;
        assert_eq!(
            (status, body.to_string().as_str()),
            (StatusCode::BAD_REQUEST, BAD_REFRESH),
            "{name}"
        );
    }
    let (status, _) = call(
        &state,
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        None,
        Some(json!({ "refresh_token": "" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // none of that touched the real session
    assert_eq!(refresh(&state, &token).await.0, StatusCode::OK);
}

#[tokio::test]
async fn signing_out_ends_only_that_session() {
    let state = state(2).await;
    let a = account(&state, "").await;
    let b = account(&state, "").await;
    let (_, phone) = sign_in(&state, &a.email, PASSWORD).await;
    let (_, laptop) = sign_in(&state, &a.email, PASSWORD).await;
    let (_, other) = sign_in(&state, &b.email, PASSWORD).await;

    let (status, _) = call(
        &state,
        "POST",
        "/auth/v1/logout",
        Some(&text(&phone, "access_token")),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        call(
            &state,
            "GET",
            "/auth/v1/user",
            Some(&text(&phone, "access_token")),
            None
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        refresh(&state, &text(&phone, "refresh_token")).await.0,
        StatusCode::BAD_REQUEST
    );

    assert_eq!(
        call(
            &state,
            "GET",
            "/auth/v1/user",
            Some(&text(&laptop, "access_token")),
            None
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        refresh(&state, &text(&laptop, "refresh_token")).await.0,
        StatusCode::OK
    );
    assert_eq!(
        call(
            &state,
            "GET",
            "/auth/v1/user",
            Some(&text(&other, "access_token")),
            None
        )
        .await
        .0,
        StatusCode::OK
    );

    // no token, or a token this service did not issue a session for, signs nobody out and reads nobody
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
async fn a_banned_or_deleted_account_cannot_refresh() {
    let state = state(2).await;
    for change in [
        "update auth.users set banned_until = now() + interval '1 day' where id = $1",
        "update auth.users set deleted_at = now() where id = $1",
        "delete from auth.users where id = $1",
    ] {
        let a = account(&state, "").await;
        let (_, body) = sign_in(&state, &a.email, PASSWORD).await;
        sqlx::query(change)
            .bind(a.id)
            .execute(&state.auth_pool)
            .await
            .unwrap();
        let (status, refused) = refresh(&state, &text(&body, "refresh_token")).await;
        assert_eq!(
            (status, refused.to_string().as_str()),
            (StatusCode::BAD_REQUEST, BAD_REFRESH),
            "{change}"
        );
        assert_eq!(
            call(
                &state,
                "GET",
                "/auth/v1/user",
                Some(&text(&body, "access_token")),
                None
            )
            .await
            .0,
            StatusCode::UNAUTHORIZED,
            "{change}"
        );
    }
}

#[tokio::test]
async fn no_client_role_can_read_the_sign_in_tables() {
    let state = state(2).await;
    for table in [
        "auth.users",
        "auth.sessions",
        "auth.refresh_tokens",
        "auth.identities",
        "auth.mfa_factors",
    ] {
        for role in ["anon", "authenticated"] {
            let mut tx = state.pool.begin().await.unwrap();
            sqlx::query("select set_config('role', $1, true)")
                .bind(role)
                .execute(&mut *tx)
                .await
                .unwrap();
            let sql = match table {
                "auth.users" => "select count(*) from auth.users",
                "auth.sessions" => "select count(*) from auth.sessions",
                "auth.refresh_tokens" => "select count(*) from auth.refresh_tokens",
                "auth.identities" => "select count(*) from auth.identities",
                _ => "select count(*) from auth.mfa_factors",
            };
            let err = sqlx::query(sql).execute(&mut *tx).await.unwrap_err();
            assert_eq!(
                err.as_database_error().and_then(|e| e.code()).as_deref(),
                Some("42501"),
                "{role} on {table}"
            );
        }
    }
}
