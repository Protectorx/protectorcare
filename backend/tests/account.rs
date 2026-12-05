//! Sign-up, the emailed links, password reset and password change, against the development database.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{PASSWORD, admin, call};
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use reqwest::Url;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

const SITE: &str = "https://app.example.test";
const IP_HEADER: &str = "x-test-client-ip";
const OTHER_PASSWORD: &str = "Another-good-pass-7";

fn config() -> protectorcare_api::config::Config {
    let mut config = common::config();
    // each test sends its own address, so one test's sign-ups never use up another's allowance
    config.client_ip_header = Some(IP_HEADER.into());
    config
}

async fn state() -> AppState {
    common::state_with(config(), 4).await
}

/// An address no other test uses.
fn ip() -> String {
    let b = Uuid::new_v4().into_bytes();
    format!(
        "2001:db8:{:x}:{:x}:{:x}:{:x}::1",
        u16::from(b[0]) << 8 | u16::from(b[1]),
        b[2],
        b[3],
        b[4]
    )
}

fn new_email() -> String {
    format!("acct-{}@example.test", Uuid::new_v4())
}

struct Reply {
    status: StatusCode,
    location: Option<String>,
    body: Value,
}

async fn send(
    state: &AppState,
    method: &str,
    uri: &str,
    ip: Option<&str>,
    bearer: Option<&str>,
    body: Option<Value>,
) -> Reply {
    let mut req = Request::builder().method(method).uri(uri);
    if let Some(ip) = ip {
        req = req.header(IP_HEADER, ip);
    }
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
    let location = res.headers().get("location").map(|v| v.to_str().unwrap().to_string());
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    Reply {
        status,
        location,
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}

fn signup_body(email: &str, password: &str) -> Value {
    json!({
        "email": email,
        "password": password,
        "full_name": "Ada Lovelace",
        "company_name": "Analytical Engines",
        "terms_accepted": true,
        "terms_version": "v3",
        "privacy_version": "v2",
        "redirect_to": format!("{SITE}/onboarding"),
        "selected_plan_code": "starter",
    })
}

async fn sign_up(state: &AppState, email: &str, password: &str) -> Reply {
    send(
        state,
        "POST",
        "/functions/v1/public-signup",
        Some(&ip()),
        None,
        Some(signup_body(email, password)),
    )
    .await
}

/// The queued emails for an address, oldest first.
async fn emails(admin: &PgPool, to: &str) -> Vec<Value> {
    sqlx::query_as::<_, (Value,)>("select message from pgmq.q_auth_emails where message ->> 'to' = $1 order by msg_id")
        .bind(to)
        .fetch_all(admin)
        .await
        .unwrap()
        .into_iter()
        .map(|(m,)| m)
        .collect()
}

/// Wait (a reset email is queued after the answer has gone) until the address has `count` emails.
async fn emails_when(admin: &PgPool, to: &str, count: usize) -> Vec<Value> {
    for _ in 0..100 {
        let found = emails(admin, to).await;
        if found.len() >= count {
            return found;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("expected {count} email(s) for {to}");
}

/// The link in an email, as (path and query to request, its parameters).
fn link_in(email: &Value) -> (String, HashMap<String, String>) {
    let text = email["text"].as_str().unwrap();
    let line = text
        .lines()
        .find(|l| l.starts_with(&format!("{SITE}/auth/v1/verify?")))
        .expect("the email carries a link to the app's own address");
    let url = Url::parse(line).unwrap();
    let params = url.query_pairs().into_owned().collect();
    (format!("{}?{}", url.path(), url.query().unwrap()), params)
}

/// What came back after the `#` of a redirect.
fn fragment(reply: &Reply) -> HashMap<String, String> {
    assert_eq!(reply.status, StatusCode::SEE_OTHER);
    let location = Url::parse(reply.location.as_deref().expect("a redirect")).unwrap();
    Url::parse(&format!("http://x/?{}", location.fragment().unwrap_or_default()))
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect()
}

async fn open(state: &AppState, path: &str) -> Reply {
    send(state, "GET", path, None, None, None).await
}

async fn password_sign_in(state: &AppState, email: &str, password: &str) -> (StatusCode, Value) {
    call(
        state,
        "POST",
        "/auth/v1/token?grant_type=password",
        None,
        Some(json!({ "email": email, "password": password })),
    )
    .await
}

async fn user_row(admin: &PgPool, email: &str) -> Option<(Uuid, bool, Option<String>)> {
    sqlx::query_as(
        "select id, email_confirmed_at is not null, encrypted_password::text from auth.users where email = $1",
    )
    .bind(email)
    .fetch_optional(admin)
    .await
    .unwrap()
}

// ---- sign-up and confirmation --------------------------------------------------------------------------------------

#[tokio::test]
async fn a_sign_up_cannot_sign_in_until_its_link_is_opened_and_the_link_works_once() {
    let (state, admin) = (state().await, admin().await);
    let email = new_email();

    let reply = sign_up(&state, &email.to_uppercase(), PASSWORD).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert_eq!(reply.body, json!({ "ok": true, "already_registered": false }));

    // the account exists, unconfirmed, with its profile, and cannot sign in
    let (user_id, confirmed, _) = user_row(&admin, &email).await.expect("stored lower-cased");
    assert!(!confirmed);
    let (full_name,): (Option<String>,) = sqlx::query_as("select full_name from public.profiles where id = $1")
        .bind(user_id)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(full_name.as_deref(), Some("Ada Lovelace"));
    let (meta,): (Value,) = sqlx::query_as("select raw_user_meta_data from auth.users where id = $1")
        .bind(user_id)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(meta["company_name"], "Analytical Engines");
    assert_eq!(
        (&meta["terms_version"], &meta["selected_plan_code"]),
        (&json!("v3"), &json!("starter"))
    );
    assert!(meta["terms_accepted_at"].is_string());
    let (status, body) = password_sign_in(&state, &email, PASSWORD).await;
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::BAD_REQUEST, &json!("email_not_confirmed"))
    );

    // one email, queued for the dispatcher and logged
    let sent = emails(&admin, &email).await;
    assert_eq!(sent.len(), 1);
    assert_eq!(
        (&sent[0]["label"], &sent[0]["subject"]),
        (&json!("signup"), &json!("Confirm your email"))
    );
    assert!(sent[0]["html"].as_str().unwrap().contains("Verify Email"));
    let (logged,): (i64,) = sqlx::query_as(
        "select count(*) from public.email_send_log where message_id = $1 and status = 'pending' and template_name = 'signup'",
    )
    .bind(sent[0]["message_id"].as_str().unwrap())
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(logged, 1);

    // the link: only its hash is stored
    let (path, params) = link_in(&sent[0]);
    assert_eq!(params["type"], "signup");
    assert_eq!(params["redirect_to"], format!("{SITE}/onboarding"));
    let stored: Vec<(Vec<u8>,)> = sqlx::query_as("select token_hash from auth.one_time_tokens where user_id = $1")
        .bind(user_id)
        .fetch_all(&admin)
        .await
        .unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].0, Sha256::digest(params["token"].as_bytes()).to_vec());
    assert_ne!(stored[0].0, params["token"].as_bytes());

    // opening it signs the holder in at the address asked for
    let reply = open(&state, &path).await;
    assert!(
        reply
            .location
            .as_deref()
            .unwrap()
            .starts_with(&format!("{SITE}/onboarding#"))
    );
    let session = fragment(&reply);
    assert_eq!(
        (session["type"].as_str(), session["token_type"].as_str()),
        ("signup", "bearer")
    );
    let (status, me) = call(&state, "GET", "/auth/v1/user", Some(&session["access_token"]), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((&me["email"], &me["id"]), (&json!(email), &json!(user_id)));
    assert!(me["email_confirmed_at"].is_string());
    let (status, _) = call(
        &state,
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        None,
        Some(json!({ "refresh_token": session["refresh_token"] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = password_sign_in(&state, &email, PASSWORD).await;
    assert_eq!(status, StatusCode::OK);

    // a second opening signs nobody in
    let again = fragment(&open(&state, &path).await);
    assert_eq!(again.get("error_code").map(String::as_str), Some("otp_expired"));
    assert!(!again.contains_key("access_token"));
}

#[tokio::test]
async fn a_sign_up_that_breaks_a_rule_creates_nothing() {
    let (state, admin) = (state().await, admin().await);
    let email = new_email();
    let with = |field: &str, value: Value| {
        let mut body = signup_body(&email, PASSWORD);
        body[field] = value;
        body
    };
    let cases = [
        ("invalid_email", with("email", json!("not-an-address"))),
        ("invalid_email", with("email", json!("a@b@example.test"))),
        ("weak_password", with("password", json!("Short-1a"))),
        ("weak_password", with("password", json!("nouppercase-123"))),
        (
            "weak_password",
            with("password", json!(format!("Aa1{}", "x".repeat(70)))),
        ),
        ("weak_password", with("password", Value::Null)),
        ("invalid_name", with("full_name", json!("A"))),
        ("invalid_company", with("company_name", json!(" "))),
        ("terms_required", with("terms_accepted", json!("true"))),
        ("invalid_plan", with("selected_plan_code", json!("platinum"))),
    ];
    for (error, body) in cases {
        let reply = send(
            &state,
            "POST",
            "/functions/v1/public-signup",
            Some(&ip()),
            None,
            Some(body),
        )
        .await;
        assert_eq!(
            (reply.status, &reply.body["error"]),
            (StatusCode::BAD_REQUEST, &json!(error))
        );
    }
    let reply = send(&state, "POST", "/functions/v1/public-signup", Some(&ip()), None, None).await;
    assert_eq!(
        (reply.status, &reply.body["error"]),
        (StatusCode::BAD_REQUEST, &json!("invalid_json"))
    );
    assert!(user_row(&admin, &email).await.is_none());
    assert!(emails(&admin, &email).await.is_empty());
}

#[tokio::test]
async fn signing_up_with_a_confirmed_address_changes_nothing_about_that_account() {
    let (state, admin) = (state().await, admin().await);
    let existing = common::account(&admin).await;
    let reply = sign_up(&state, &existing.email, OTHER_PASSWORD).await;
    assert_eq!(reply.body, json!({ "ok": true, "already_registered": true }));
    assert!(emails(&admin, &existing.email).await.is_empty());
    let (links,): (i64,) = sqlx::query_as("select count(*) from auth.one_time_tokens where user_id = $1")
        .bind(existing.id)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(links, 0);
    assert_eq!(
        password_sign_in(&state, &existing.email, PASSWORD).await.0,
        StatusCode::OK
    );
    assert_eq!(
        password_sign_in(&state, &existing.email, OTHER_PASSWORD).await.0,
        StatusCode::BAD_REQUEST
    );

    // a banned account answers the same and gets no email either
    let banned = common::account(&admin).await;
    sqlx::query("update auth.users set banned_until = now() + interval '1 day' where id = $1")
        .bind(banned.id)
        .execute(&admin)
        .await
        .unwrap();
    let reply = sign_up(&state, &banned.email, OTHER_PASSWORD).await;
    assert_eq!(reply.body, json!({ "ok": true, "already_registered": true }));
    assert!(emails(&admin, &banned.email).await.is_empty());
}

#[tokio::test]
async fn when_two_people_sign_up_with_one_address_the_link_that_is_opened_decides_the_password() {
    let (state, admin) = (state().await, admin().await);
    for opened_first in [0usize, 1] {
        let email = new_email();
        // someone types the address first with their own password; then the owner of the inbox signs up
        assert_eq!(sign_up(&state, &email, OTHER_PASSWORD).await.status, StatusCode::OK);
        let second = sign_up(&state, &email, PASSWORD).await;
        assert_eq!(second.body, json!({ "ok": true, "already_registered": false }));
        let sent = emails(&admin, &email).await;
        assert_eq!(sent.len(), 2);
        let passwords = [OTHER_PASSWORD, PASSWORD];

        let session = fragment(&open(&state, &link_in(&sent[opened_first]).0).await);
        assert!(session.contains_key("access_token"));
        assert_eq!(
            password_sign_in(&state, &email, passwords[opened_first]).await.0,
            StatusCode::OK,
            "the password typed with the opened link works"
        );
        assert_eq!(
            password_sign_in(&state, &email, passwords[1 - opened_first]).await.0,
            StatusCode::BAD_REQUEST,
            "the other one never does"
        );
        // and the other link is dead: it cannot swap the password afterwards
        let other = fragment(&open(&state, &link_in(&sent[1 - opened_first]).0).await);
        assert_eq!(other.get("error_code").map(String::as_str), Some("otp_expired"));
        assert_eq!(
            password_sign_in(&state, &email, passwords[1 - opened_first]).await.0,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            password_sign_in(&state, &email, passwords[opened_first]).await.0,
            StatusCode::OK
        );
    }
}

#[tokio::test]
async fn a_link_only_sends_the_browser_to_the_app_or_an_allowed_origin() {
    let (state, admin) = (state().await, admin().await);
    let elsewhere = [
        "https://evil.example.test/steal",
        "https://app.example.test@evil.example.test/",
        "https://app.example.test.evil.example.test/",
        "http://app.example.test/",
        "//evil.example.test/",
        "javascript:alert(1)",
        "/relative",
        "",
    ];
    for target in elsewhere {
        // asked for at sign-up: the email's link carries the app's own address instead
        let email = new_email();
        let mut body = signup_body(&email, PASSWORD);
        body["redirect_to"] = json!(target);
        let reply = send(
            &state,
            "POST",
            "/functions/v1/public-signup",
            Some(&ip()),
            None,
            Some(body),
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK, "{target}: {}", reply.body);
        let (_, params) = link_in(&emails(&admin, &email).await[0]);
        assert_eq!(params["redirect_to"], format!("{SITE}/"), "{target}");

        // and a link edited afterwards: the session never leaves for another address
        let encoded = Url::parse_with_params("http://x/", [("r", target)]).unwrap();
        let tampered = format!(
            "/auth/v1/verify?token={}&type=signup&redirect_to={}",
            params["token"],
            &encoded.query().unwrap()[2..]
        );
        let reply = open(&state, &tampered).await;
        let location = reply.location.clone().unwrap();
        assert!(
            location.starts_with(&format!("{SITE}/#access_token=")),
            "{target}: {location}"
        );
    }
    // a fragment in the requested address is dropped, a path and query are kept
    let email = new_email();
    let mut body = signup_body(&email, PASSWORD);
    body["redirect_to"] = json!(format!("{SITE}/welcome?plan=starter#access_token=forged"));
    send(
        &state,
        "POST",
        "/functions/v1/public-signup",
        Some(&ip()),
        None,
        Some(body),
    )
    .await;
    let (path, params) = link_in(&emails(&admin, &email).await[0]);
    assert_eq!(params["redirect_to"], format!("{SITE}/welcome?plan=starter"));
    let session = fragment(&open(&state, &path).await);
    assert_ne!(session["access_token"], "forged");
}

#[tokio::test]
async fn a_link_that_is_unknown_expired_of_the_other_kind_or_for_a_banned_account_signs_nobody_in() {
    let (state, admin) = (state().await, admin().await);
    let refused = |reply: &Reply| {
        let f = fragment(reply);
        assert!(reply.location.as_deref().unwrap().starts_with(&format!("{SITE}/")));
        assert_eq!(f.get("error").map(String::as_str), Some("access_denied"));
        assert!(!f.contains_key("access_token") && !f.contains_key("refresh_token"));
    };
    for path in [
        "/auth/v1/verify",
        "/auth/v1/verify?token=&type=signup",
        "/auth/v1/verify?token=never-issued&type=signup",
        "/auth/v1/verify?token=never-issued&type=magiclink",
        "/auth/v1/verify?token=never-issued",
    ] {
        refused(&open(&state, path).await);
    }

    // a sign-up link presented as a recovery link is refused and is not spent by that
    let email = new_email();
    sign_up(&state, &email, PASSWORD).await;
    let (path, params) = link_in(&emails(&admin, &email).await[0]);
    refused(
        &open(
            &state,
            &format!("/auth/v1/verify?token={}&type=recovery", params["token"]),
        )
        .await,
    );
    assert!(!user_row(&admin, &email).await.unwrap().1);

    // expired
    sqlx::query("update auth.one_time_tokens set expires_at = now() - interval '1 second' where token_hash = $1")
        .bind(Sha256::digest(params["token"].as_bytes()).to_vec())
        .execute(&admin)
        .await
        .unwrap();
    refused(&open(&state, &path).await);
    assert!(!user_row(&admin, &email).await.unwrap().1);

    // banned between sign-up and opening the link
    let email = new_email();
    sign_up(&state, &email, PASSWORD).await;
    let (path, _) = link_in(&emails(&admin, &email).await[0]);
    sqlx::query("update auth.users set banned_until = now() + interval '1 day' where email = $1")
        .bind(&email)
        .execute(&admin)
        .await
        .unwrap();
    refused(&open(&state, &path).await);
    assert!(!user_row(&admin, &email).await.unwrap().1);
    let (sessions,): (i64,) =
        sqlx::query_as("select count(*) from auth.sessions s join auth.users u on u.id = s.user_id where u.email = $1")
            .bind(&email)
            .fetch_one(&admin)
            .await
            .unwrap();
    assert_eq!(sessions, 0);
}

#[tokio::test]
async fn a_link_opened_many_times_at_once_signs_in_once() {
    let (state, admin) = (common::state_with(config(), 10).await, admin().await);
    let email = new_email();
    sign_up(&state, &email, PASSWORD).await;
    let (path, _) = link_in(&emails(&admin, &email).await[0]);
    let mut attempts = Vec::new();
    for _ in 0..8 {
        let (state, path) = (state.clone(), path.clone());
        attempts.push(tokio::spawn(async move { fragment(&open(&state, &path).await) }));
    }
    let mut signed_in = 0;
    for attempt in attempts {
        if attempt.await.unwrap().contains_key("access_token") {
            signed_in += 1;
        }
    }
    assert_eq!(signed_in, 1);
    let (sessions,): (i64,) =
        sqlx::query_as("select count(*) from auth.sessions s join auth.users u on u.id = s.user_id where u.email = $1")
            .bind(&email)
            .fetch_one(&admin)
            .await
            .unwrap();
    assert_eq!(sessions, 1);
}

// ---- password reset and change -------------------------------------------------------------------------------------

async fn recover(state: &AppState, email: &str) -> Reply {
    send(
        state,
        "POST",
        &format!("/auth/v1/recover?redirect_to={SITE}/reset-password"),
        Some(&ip()),
        None,
        Some(json!({ "email": email, "code_challenge": "ignored", "code_challenge_method": "s256" })),
    )
    .await
}

#[tokio::test]
async fn a_reset_link_lets_its_holder_set_a_new_password_and_ends_every_other_session() {
    let (state, admin) = (state().await, admin().await);
    let account = common::account(&admin).await;
    // signed in on another device before the reset
    let (_, elsewhere) = password_sign_in(&state, &account.email, PASSWORD).await;
    let elsewhere_token = elsewhere["access_token"].as_str().unwrap().to_string();

    let reply = recover(&state, &account.email.to_uppercase()).await;
    assert_eq!((reply.status, &reply.body), (StatusCode::OK, &json!({})));
    let sent = emails_when(&admin, &account.email, 1).await;
    assert_eq!(
        (&sent[0]["label"], &sent[0]["subject"]),
        (&json!("recovery"), &json!("Reset your password"))
    );
    let (path, params) = link_in(&sent[0]);
    assert_eq!(
        (params["type"].as_str(), params["redirect_to"].as_str()),
        ("recovery", "https://app.example.test/reset-password")
    );

    let reply = open(&state, &path).await;
    assert!(
        reply
            .location
            .as_deref()
            .unwrap()
            .starts_with(&format!("{SITE}/reset-password#"))
    );
    let session = fragment(&reply);
    assert_eq!(session["type"], "recovery");
    // opening the link alone changes no password
    assert_eq!(
        password_sign_in(&state, &account.email, PASSWORD).await.0,
        StatusCode::OK
    );

    let (status, user) = call(
        &state,
        "PUT",
        "/auth/v1/user",
        Some(&session["access_token"]),
        Some(json!({ "password": OTHER_PASSWORD })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{user}");
    assert_eq!(user["id"], json!(account.id));
    assert!(user.get("encrypted_password").is_none());

    assert_eq!(
        password_sign_in(&state, &account.email, PASSWORD).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        password_sign_in(&state, &account.email, OTHER_PASSWORD).await.0,
        StatusCode::OK
    );
    // the session that set the password lives on; the one from before is over, tokens and all
    assert_eq!(
        call(&state, "GET", "/auth/v1/user", Some(&session["access_token"]), None)
            .await
            .0,
        StatusCode::OK
    );
    let (status, body) = call(&state, "GET", "/auth/v1/user", Some(&elsewhere_token), None).await;
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::FORBIDDEN, &json!("session_not_found"))
    );
    let (status, _) = call(
        &state,
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        None,
        Some(json!({ "refresh_token": elsewhere["refresh_token"] })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // the link is spent
    assert_eq!(
        fragment(&open(&state, &path).await)
            .get("error_code")
            .map(String::as_str),
        Some("otp_expired")
    );
}

#[tokio::test]
async fn asking_for_a_reset_answers_the_same_for_an_address_with_no_account_and_sends_nothing() {
    let (state, admin) = (state().await, admin().await);
    let known = common::account(&admin).await;
    let unknown = new_email();
    let banned = common::account(&admin).await;
    sqlx::query("update auth.users set banned_until = now() + interval '1 day' where id = $1")
        .bind(banned.id)
        .execute(&admin)
        .await
        .unwrap();

    let a = recover(&state, &unknown).await;
    let b = recover(&state, &banned.email).await;
    let c = recover(&state, &known.email).await;
    for reply in [&a, &b, &c] {
        assert_eq!((reply.status, &reply.body), (StatusCode::OK, &json!({})));
    }
    // the known address's email arrives; by then the others would have too
    emails_when(&admin, &known.email, 1).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert!(emails(&admin, &unknown).await.is_empty());
    assert!(emails(&admin, &banned.email).await.is_empty());

    for bad in [json!({ "email": "nope" }), json!({}), json!({ "email": 7 })] {
        let reply = send(&state, "POST", "/auth/v1/recover", Some(&ip()), None, Some(bad)).await;
        assert_eq!(
            (reply.status, &reply.body["error_code"]),
            (StatusCode::BAD_REQUEST, &json!("validation_failed"))
        );
    }
}

#[tokio::test]
async fn a_reset_on_a_never_confirmed_account_removes_the_password_someone_else_typed() {
    let (state, admin) = (state().await, admin().await);
    let email = new_email();
    // someone else signs up with the owner's address and their own password, and never sees the email
    sign_up(&state, &email, OTHER_PASSWORD).await;

    // the owner asks for a reset and opens that link
    recover(&state, &email).await;
    let sent = emails_when(&admin, &email, 2).await;
    let reset = sent.iter().find(|m| m["label"] == "recovery").unwrap();
    let session = fragment(&open(&state, &link_in(reset).0).await);
    assert!(session.contains_key("access_token"));

    // confirmed now, and from this moment the earlier password signs nobody in, even before a new one is set
    let (_, confirmed, stored_password) = user_row(&admin, &email).await.unwrap();
    assert!(confirmed);
    assert_eq!(stored_password, None);
    assert_eq!(
        password_sign_in(&state, &email, OTHER_PASSWORD).await.0,
        StatusCode::BAD_REQUEST
    );
    // nor does the sign-up link still work
    let signup = sent.iter().find(|m| m["label"] == "signup").unwrap();
    assert_eq!(
        fragment(&open(&state, &link_in(signup).0).await)
            .get("error_code")
            .map(String::as_str),
        Some("otp_expired")
    );

    let (status, _) = call(
        &state,
        "PUT",
        "/auth/v1/user",
        Some(&session["access_token"]),
        Some(json!({ "password": PASSWORD })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(password_sign_in(&state, &email, PASSWORD).await.0, StatusCode::OK);
    assert_eq!(
        password_sign_in(&state, &email, OTHER_PASSWORD).await.0,
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn a_password_change_needs_a_live_session_a_strong_password_and_nothing_else() {
    let (state, admin) = (state().await, admin().await);
    let (account, session) = common::live_session(&admin).await;
    let token = common::sign(&common::claims(account.id, session), common::SECRET);
    let put = |bearer: Option<String>, body: Value| {
        let state = state.clone();
        async move { call(&state, "PUT", "/auth/v1/user", bearer.as_deref(), Some(body)).await }
    };

    let (status, body) = put(None, json!({ "password": OTHER_PASSWORD })).await;
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::UNAUTHORIZED, &json!("bad_jwt"))
    );
    let (status, body) = put(Some(common::ANON_KEY.into()), json!({ "password": OTHER_PASSWORD })).await;
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::UNAUTHORIZED, &json!("bad_jwt"))
    );

    for (code, body) in [
        ("weak_password", json!({ "password": "short" })),
        ("weak_password", json!({ "password": "no-upper-case-12" })),
        ("validation_failed", json!({})),
        ("validation_failed", json!({ "password": 12 })),
        (
            "validation_failed",
            json!({ "password": OTHER_PASSWORD, "email": "other@example.test" }),
        ),
        (
            "validation_failed",
            json!({ "password": OTHER_PASSWORD, "data": { "role": "admin" } }),
        ),
    ] {
        let (status, reply) = put(Some(token.clone()), body).await;
        assert_eq!(
            (status, &reply["error_code"]),
            (StatusCode::UNPROCESSABLE_ENTITY, &json!(code))
        );
    }
    assert_eq!(
        password_sign_in(&state, &account.email, PASSWORD).await.0,
        StatusCode::OK,
        "nothing changed so far"
    );

    // a genuine token for someone else's session id changes nobody's password
    let (other, other_session) = common::live_session(&admin).await;
    let crossed = common::sign(&common::claims(account.id, other_session), common::SECRET);
    let (status, body) = put(Some(crossed), json!({ "password": OTHER_PASSWORD })).await;
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::FORBIDDEN, &json!("session_not_found"))
    );
    assert_eq!(
        password_sign_in(&state, &account.email, PASSWORD).await.0,
        StatusCode::OK
    );
    assert_eq!(password_sign_in(&state, &other.email, PASSWORD).await.0, StatusCode::OK);

    // a session that has ended cannot change it either
    sqlx::query("update auth.sessions set ended_at = now() where id = $1")
        .bind(session)
        .execute(&admin)
        .await
        .unwrap();
    let (status, body) = put(Some(token), json!({ "password": OTHER_PASSWORD })).await;
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::FORBIDDEN, &json!("session_not_found"))
    );
    assert_eq!(
        password_sign_in(&state, &account.email, PASSWORD).await.0,
        StatusCode::OK
    );
}

// ---- limits --------------------------------------------------------------------------------------------------------

#[tokio::test]
async fn sign_ups_and_resets_are_limited_per_email_address() {
    let (state, admin) = (state().await, admin().await);
    let email = new_email();
    for _ in 0..5 {
        assert_eq!(sign_up(&state, &email, PASSWORD).await.status, StatusCode::OK);
    }
    let sixth = sign_up(&state, &email, PASSWORD).await;
    assert_eq!(
        (sixth.status, &sixth.body["error"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("rate_limited"))
    );
    assert_eq!(emails(&admin, &email).await.len(), 5);

    let account = common::account(&admin).await;
    for _ in 0..3 {
        assert_eq!(recover(&state, &account.email).await.status, StatusCode::OK);
    }
    let fourth = recover(&state, &account.email).await;
    assert_eq!(
        (fourth.status, &fourth.body["error_code"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("over_email_send_rate_limit"))
    );
    // an address with no account is limited the same way, so the limit says nothing about who has one
    let nobody = new_email();
    for _ in 0..3 {
        assert_eq!(recover(&state, &nobody).await.status, StatusCode::OK);
    }
    assert_eq!(recover(&state, &nobody).await.status, StatusCode::TOO_MANY_REQUESTS);
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(emails(&admin, &account.email).await.len(), 3);
}

#[tokio::test]
async fn sign_ups_are_limited_per_network_address_and_that_address_cannot_be_chosen_by_the_sender() {
    let (state, admin) = (state().await, admin().await);
    let from = ip();
    let post = |ip_header: String, email: String| {
        let state = state.clone();
        async move {
            send(
                &state,
                "POST",
                "/functions/v1/public-signup",
                Some(&ip_header),
                None,
                Some(signup_body(&email, PASSWORD)),
            )
            .await
        }
    };
    for _ in 0..10 {
        // a different made-up address in front each time: only the last one, written by the hosting layer, counts
        let reply = post(format!("{}, {from}", ip()), new_email()).await;
        assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    }
    let refused_email = new_email();
    let reply = post(format!("{}, {from}", ip()), refused_email.clone()).await;
    assert_eq!(
        (reply.status, &reply.body["error"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("rate_limited"))
    );
    assert!(user_row(&admin, &refused_email).await.is_none());
    // someone else is unaffected
    assert_eq!(post(ip(), new_email()).await.status, StatusCode::OK);

    // no address reported at all: counted under one shared name, not let through uncounted
    let before: (i64,) = sqlx::query_as(
        "select count(*) from public.rate_limit_log where identifier = 'unknown' and endpoint = 'signup:ip'",
    )
    .fetch_one(&admin)
    .await
    .unwrap();
    let reply = send(
        &state,
        "POST",
        "/functions/v1/public-signup",
        None,
        None,
        Some(signup_body(&new_email(), PASSWORD)),
    )
    .await;
    let after: (i64,) = sqlx::query_as(
        "select count(*) from public.rate_limit_log where identifier = 'unknown' and endpoint = 'signup:ip'",
    )
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!(
        (reply.status == StatusCode::OK && after.0 == before.0 + 1) || reply.status == StatusCode::TOO_MANY_REQUESTS,
        "{} {}",
        reply.status,
        reply.body
    );
}

// ---- the spam check ------------------------------------------------------------------------------------------------

#[derive(Default)]
struct Turnstile {
    answer: Mutex<Value>,
    seen: Mutex<Vec<HashMap<String, String>>>,
}

/// A stand-in for Cloudflare's verification endpoint. Returns its address.
async fn turnstile_stub(stub: Arc<Turnstile>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}/siteverify", listener.local_addr().unwrap());
    let router = axum::Router::new().route(
        "/siteverify",
        axum::routing::post(move |body: String| {
            let stub = stub.clone();
            async move {
                let form = Url::parse(&format!("http://x/?{body}"))
                    .unwrap()
                    .query_pairs()
                    .into_owned()
                    .collect();
                stub.seen.lock().unwrap().push(form);
                axum::Json(stub.answer.lock().unwrap().clone())
            }
        }),
    );
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

#[tokio::test]
async fn with_the_spam_check_configured_a_sign_up_without_a_good_answer_is_refused() {
    let admin = admin().await;
    let stub = Arc::new(Turnstile::default());
    let mut config = config();
    config.turnstile_secret = Some("turnstile-test-secret".into());
    config.turnstile_verify_url = turnstile_stub(stub.clone()).await;
    let state = common::state_with(config, 4).await;
    let attempt = |token: Value, from: String, email: String| {
        let state = state.clone();
        async move {
            let mut body = signup_body(&email, PASSWORD);
            body["turnstile_token"] = token;
            send(
                &state,
                "POST",
                "/functions/v1/public-signup",
                Some(&from),
                None,
                Some(body),
            )
            .await
        }
    };

    // no answer at all: refused without asking Cloudflare
    for missing in [Value::Null, json!(""), json!(7), json!("x".repeat(2049))] {
        let email = new_email();
        let reply = attempt(missing, ip(), email.clone()).await;
        assert_eq!(
            (reply.status, &reply.body["error"]),
            (StatusCode::BAD_REQUEST, &json!("captcha_required"))
        );
        assert!(user_row(&admin, &email).await.is_none());
    }
    assert!(stub.seen.lock().unwrap().is_empty());

    for (answer, status, error) in [
        (
            json!({ "success": false, "error-codes": ["invalid-input-response"] }),
            StatusCode::FORBIDDEN,
            "captcha_failed",
        ),
        (
            json!({ "success": false, "error-codes": ["timeout-or-duplicate"] }),
            StatusCode::FORBIDDEN,
            "captcha_failed",
        ),
        (json!({ "success": "true" }), StatusCode::FORBIDDEN, "captcha_failed"),
        (json!({}), StatusCode::FORBIDDEN, "captcha_failed"),
        // solved, but on another form
        (
            json!({ "success": true, "action": "demo_request" }),
            StatusCode::FORBIDDEN,
            "captcha_failed",
        ),
    ] {
        *stub.answer.lock().unwrap() = answer.clone();
        let email = new_email();
        let reply = attempt(json!("a-token"), ip(), email.clone()).await;
        assert_eq!(
            (reply.status, &reply.body["error"]),
            (status, &json!(error)),
            "{answer}"
        );
        assert!(user_row(&admin, &email).await.is_none(), "{answer}");
    }

    // a good answer: the secret, the token and the visitor's address went to Cloudflare, and the account exists
    *stub.answer.lock().unwrap() = json!({ "success": true, "action": "signup", "hostname": "app.example.test" });
    let (email, from) = (new_email(), ip());
    let reply = attempt(json!("  good-token  "), from.clone(), email.clone()).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    assert!(user_row(&admin, &email).await.is_some());
    let seen = stub.seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(seen["secret"], "turnstile-test-secret");
    assert_eq!(seen["response"], "good-token");
    assert_eq!(
        seen["remoteip"].parse::<std::net::IpAddr>().unwrap(),
        from.parse::<std::net::IpAddr>().unwrap()
    );
}

#[tokio::test]
async fn when_the_spam_check_cannot_be_reached_sign_up_is_refused_not_waved_through() {
    let admin = admin().await;
    let mut config = config();
    config.turnstile_secret = Some("turnstile-test-secret".into());
    // a port nothing listens on
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    config.turnstile_verify_url = format!("http://{}/siteverify", listener.local_addr().unwrap());
    drop(listener);
    let state = common::state_with(config, 4).await;
    let email = new_email();
    let mut body = signup_body(&email, PASSWORD);
    body["turnstile_token"] = json!("a-token");
    let reply = send(
        &state,
        "POST",
        "/functions/v1/public-signup",
        Some(&ip()),
        None,
        Some(body),
    )
    .await;
    assert_eq!(
        (reply.status, &reply.body["error"]),
        (StatusCode::SERVICE_UNAVAILABLE, &json!("captcha_unavailable"))
    );
    assert!(user_row(&admin, &email).await.is_none());
}

/// Needs the internet, so it does not run by default: `cargo test -- --ignored`. It proves the HTTPS client can
/// reach Cloudflare and read its answer.
#[tokio::test]
#[ignore]
async fn the_spam_check_reaches_cloudflare_over_https() {
    let mut config = config();
    // Cloudflare's published test secret that refuses every token
    config.turnstile_secret = Some("2x0000000000000000000000000000000AA".into());
    let state = common::state_with(config, 4).await;
    let mut body = signup_body(&new_email(), PASSWORD);
    body["turnstile_token"] = json!("not-a-real-token");
    let reply = send(
        &state,
        "POST",
        "/functions/v1/public-signup",
        Some(&ip()),
        None,
        Some(body),
    )
    .await;
    assert_eq!(
        (reply.status, &reply.body["error"]),
        (StatusCode::FORBIDDEN, &json!("captcha_failed")),
        "{}",
        reply.body
    );
}

// ---- configuration and the database's own rules --------------------------------------------------------------------

#[tokio::test]
async fn without_a_site_address_configured_none_of_this_is_served() {
    let mut config = config();
    config.site_url = None;
    let state = common::state_with(config, 4).await;
    let admin = admin().await;
    let email = new_email();
    let reply = send(
        &state,
        "POST",
        "/functions/v1/public-signup",
        Some(&ip()),
        None,
        Some(signup_body(&email, PASSWORD)),
    )
    .await;
    assert_eq!(
        (reply.status, &reply.body["error"]),
        (StatusCode::SERVICE_UNAVAILABLE, &json!("signup_unavailable"))
    );
    assert!(user_row(&admin, &email).await.is_none());
    assert_eq!(
        open(&state, "/auth/v1/verify?token=x&type=signup").await.status,
        StatusCode::NOT_FOUND
    );
    let reply = send(
        &state,
        "POST",
        "/auth/v1/recover",
        Some(&ip()),
        None,
        Some(json!({ "email": email })),
    )
    .await;
    assert_eq!(reply.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn no_client_role_can_reach_the_account_functions_or_the_links() {
    let state = state().await;
    let admin = admin().await;
    let account = common::account(&admin).await;
    let hash = bcrypt::hash(OTHER_PASSWORD, 4).unwrap();
    for role in ["anon", "authenticated", "service_role"] {
        let statements = [
            "select * from auth.register_account('x@example.test', $1, '{}')",
            "select auth.set_password($2, $2, $1)",
            "select auth.redeem_one_time_token(convert_to($1, 'UTF8'), 'signup')",
            "select count(*) from auth.one_time_tokens where pending_password_hash = $1 or user_id = $2",
        ];
        for statement in statements {
            let mut tx = state.pool.begin().await.unwrap();
            sqlx::query(sqlx::AssertSqlSafe(format!("set local role {role}")))
                .execute(&mut *tx)
                .await
                .unwrap();
            let result = sqlx::query(statement)
                .bind(&hash)
                .bind(account.id)
                .execute(&mut *tx)
                .await;
            let error = result.expect_err(&format!("{role}: {statement}")).to_string();
            assert!(error.contains("permission denied"), "{role}: {statement}: {error}");
        }
    }
    assert_eq!(
        password_sign_in(&state, &account.email, PASSWORD).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn the_sign_in_login_itself_changes_accounts_only_through_the_three_functions() {
    let admin = admin().await;
    let account = common::account(&admin).await;
    let service = sqlx::postgres::PgPoolOptions::new()
        .max_connections(1)
        .connect(&common::config().auth_database_url)
        .await
        .unwrap();
    let hash = bcrypt::hash(OTHER_PASSWORD, 4).unwrap();
    for statement in [
        "update auth.users set encrypted_password = $1 where id = $2",
        "update auth.users set email_confirmed_at = now() where id = $2 and $1 <> ''",
        "update auth.users set email = $1 where id = $2",
        "insert into auth.users (id, email, encrypted_password) values ($2, 'direct@example.test', $1)",
        "delete from auth.users where id = $2 and $1 <> ''",
        "update auth.one_time_tokens set used_at = null where user_id = $2 and $1 <> ''",
    ] {
        let error = sqlx::query(statement)
            .bind(&hash)
            .bind(account.id)
            .execute(&service)
            .await
            .expect_err(statement)
            .to_string();
        assert!(error.contains("permission denied"), "{statement}: {error}");
    }

    // and the functions refuse what is not theirs to do
    let (session,): (Uuid,) = sqlx::query_as(
        "insert into auth.sessions (id, user_id, idle_expires_at, expires_at) \
         values (gen_random_uuid(), $1, now() + interval '1 day', now() + interval '1 day') returning id",
    )
    .bind(account.id)
    .fetch_one(&admin)
    .await
    .unwrap();
    let other = common::account(&admin).await;
    let set = |user: Uuid, session: Uuid, hash: String| {
        let service = service.clone();
        async move {
            sqlx::query_as::<_, (bool,)>("select auth.set_password($1, $2, $3)")
                .bind(user)
                .bind(session)
                .bind(hash)
                .fetch_one(&service)
                .await
        }
    };
    // another account's session does not carry over
    assert!(!set(other.id, session, hash.clone()).await.unwrap().0);
    assert!(!set(account.id, Uuid::new_v4(), hash.clone()).await.unwrap().0);
    // not a bcrypt hash: refused, so a plain password can never be stored by mistake
    for not_a_hash in [OTHER_PASSWORD.to_string(), String::new(), format!("{hash}x")] {
        assert!(set(account.id, session, not_a_hash).await.is_err());
    }
    for (email, hash) in [
        ("Upper@example.test", hash.as_str()),
        ("no-at-sign", hash.as_str()),
        ("ok@example.test", "plain"),
    ] {
        let result = sqlx::query("select * from auth.register_account($1, $2, '{}')")
            .bind(email)
            .bind(hash)
            .execute(&service)
            .await;
        assert!(result.is_err(), "{email} {hash}");
    }
    let (unchanged,): (bool,) = sqlx::query_as("select encrypted_password <> $2 from auth.users where id = $1")
        .bind(account.id)
        .bind(&hash)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert!(unchanged);
    assert!(
        set(account.id, session, hash.clone()).await.unwrap().0,
        "and with everything in order it works"
    );
}

#[tokio::test]
async fn housekeeping_removes_links_long_past_their_expiry() {
    let (state, admin) = (state().await, admin().await);
    let account = common::account(&admin).await;
    for (hash, expires) in [
        ("old", "now() - interval '2 days'"),
        ("recent", "now() - interval '1 hour'"),
        ("live", "now() + interval '1 hour'"),
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "insert into auth.one_time_tokens (user_id, purpose, token_hash, expires_at) \
             values ($1, 'recovery', convert_to($2, 'UTF8'), {expires})"
        )))
        .bind(account.id)
        .bind(format!("{hash}-{}", account.id))
        .execute(&admin)
        .await
        .unwrap();
    }
    protectorcare_api::signin::housekeeping(&state).await.unwrap();
    let left: Vec<(String,)> = sqlx::query_as(
        "select split_part(convert_from(token_hash, 'UTF8'), '-', 1) from auth.one_time_tokens where user_id = $1 order by 1",
    )
    .bind(account.id)
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(left.into_iter().map(|(h,)| h).collect::<Vec<_>>(), ["live", "recent"]);
}
