//! Sign-up, the emailed links, password reset and password change, against the development database.

use crate::common;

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
const PREVIEW: &str = "https://preview.example.test";
const IP_HEADER: &str = "x-test-client-ip";
const OTHER_PASSWORD: &str = "Another-good-pass-7";

fn config() -> protectorcare_api::config::Config {
    let mut config = common::config();
    // each test sends its own address, so one test's sign-ups never use up another's allowance
    config.client_ip_header = Some(IP_HEADER.into());
    config.allowed_origins.push(PREVIEW.into());
    config
}

async fn state() -> AppState {
    common::state_with(config(), 4).await
}

/// An address on a network no other test uses.
fn ip() -> String {
    let b = Uuid::new_v4().into_bytes();
    format!(
        "2001:db8:{:x}:{:x}::{:x}",
        u16::from(b[0]) << 8 | u16::from(b[1]),
        u16::from(b[2]) << 8 | u16::from(b[3]),
        b[4]
    )
}

fn new_email() -> String {
    format!("acct-{}@example.test", Uuid::new_v4())
}

struct Reply {
    status: StatusCode,
    location: Option<String>,
    /// `name=value` of the cookie the reply set, if any.
    cookie: Option<String>,
    cookie_attributes: String,
    headers: axum::http::HeaderMap,
    text: String,
    body: Value,
}

async fn request(state: &AppState, method: &str, uri: &str, headers: &[(&str, &str)], body: Option<String>) -> Reply {
    let mut req = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        req = req.header(*name, *value);
    }
    let body = body.map_or_else(Body::empty, Body::from);
    let res = app(state.clone()).oneshot(req.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let header = |name: &str| headers.get(name).map(|v| v.to_str().unwrap().to_string());
    let set_cookie = header("set-cookie").unwrap_or_default();
    let location = header("location");
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    Reply {
        status,
        location,
        cookie: set_cookie
            .split(';')
            .next()
            .filter(|c| !c.is_empty())
            .map(str::to_string),
        cookie_attributes: set_cookie,
        headers,
        text: String::from_utf8_lossy(&bytes).into_owned(),
        body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    }
}

async fn send(
    state: &AppState,
    method: &str,
    uri: &str,
    ip: Option<&str>,
    bearer: Option<&str>,
    body: Option<Value>,
) -> Reply {
    let bearer = bearer.map(|token| format!("Bearer {token}"));
    let mut headers = Vec::new();
    if let Some(ip) = ip {
        headers.push((IP_HEADER, ip));
    }
    if let Some(bearer) = &bearer {
        headers.push(("authorization", bearer.as_str()));
    }
    if body.is_some() {
        headers.push(("content-type", "application/json"));
    }
    request(state, method, uri, &headers, body.map(|b| b.to_string())).await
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
        "redirect_to": format!("{SITE}/dashboard"),
        "selected_plan_code": "starter",
    })
}

/// Sign up from a browser of its own. The reply's `cookie` is what that browser now holds.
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
    assert_eq!(reply.status, StatusCode::SEE_OTHER, "{}", reply.text);
    let location = Url::parse(reply.location.as_deref().expect("a redirect")).unwrap();
    Url::parse(&format!("http://x/?{}", location.fragment().unwrap_or_default()))
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect()
}

/// Follow a link without pressing anything, as a program reading the email would.
async fn follow(state: &AppState, path: &str) -> Reply {
    request(state, "GET", path, &[], None).await
}

/// Press the button on a link's page, from a browser holding `cookie`.
async fn press(state: &AppState, path: &str, cookie: Option<&str>) -> Reply {
    let mut headers = vec![("content-type", "application/x-www-form-urlencoded")];
    if let Some(cookie) = cookie {
        headers.push(("cookie", cookie));
    }
    let form = path
        .split_once('?')
        .map(|(_, query)| query.to_string())
        .unwrap_or_default();
    request(state, "POST", "/auth/v1/verify", &headers, Some(form)).await
}

/// Use a link as a person does: follow it, and if it shows its page, press the button.
async fn open_in(state: &AppState, path: &str, cookie: Option<&str>) -> Reply {
    let page = follow(state, path).await;
    if page.status != StatusCode::OK {
        return page;
    }
    assert!(
        page.text.contains("<form method=\"post\" action=\"/auth/v1/verify\">"),
        "{}",
        page.text
    );
    press(state, path, cookie).await
}

async fn open(state: &AppState, path: &str) -> Reply {
    open_in(state, path, None).await
}

fn refused(reply: &Reply) {
    let f = fragment(reply);
    assert!(reply.location.as_deref().unwrap().starts_with(&format!("{SITE}/")));
    assert_eq!(f.get("error").map(String::as_str), Some("access_denied"));
    assert_eq!(f.get("error_code").map(String::as_str), Some("otp_expired"));
    assert!(!f.contains_key("access_token") && !f.contains_key("refresh_token"));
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

async fn set_password(state: &AppState, access_token: &str, password: &str) -> (StatusCode, Value) {
    call(
        state,
        "PUT",
        "/auth/v1/user",
        Some(access_token),
        Some(json!({ "password": password })),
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

async fn sessions_of(admin: &PgPool, email: &str) -> i64 {
    let (n,): (i64,) =
        sqlx::query_as("select count(*) from auth.sessions s join auth.users u on u.id = s.user_id where u.email = $1")
            .bind(email)
            .fetch_one(admin)
            .await
            .unwrap();
    n
}

/// The name of the cookie that marks the browser a sign-up was made in (the site is HTTPS in these tests).
const MARK: &str = "__Host-pc_signup";

/// The reply sent the browser to exactly this page of the app: no session, no error, nothing after a `#`.
fn landed(reply: &Reply, origin: &str, page: &str) {
    assert_eq!(reply.status, StatusCode::SEE_OTHER, "{}", reply.text);
    assert_eq!(reply.location.as_deref(), Some(format!("{origin}{page}").as_str()));
    assert_eq!(reply.headers["cache-control"], "no-store");
    assert_eq!(reply.headers["referrer-policy"], "no-referrer");
}

/// What a browser's auth client makes when it asks for a reset: a secret it keeps, and the challenge it sends.
fn pkce() -> (String, String) {
    use base64::Engine;
    let verifier = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    (verifier, challenge)
}

async fn recover_with(state: &AppState, email: &str, ip: &str, challenge: &str) -> Reply {
    send(
        state,
        "POST",
        &format!("/auth/v1/recover?redirect_to={SITE}/reset-password"),
        Some(ip),
        None,
        Some(json!({ "email": email, "code_challenge": challenge, "code_challenge_method": "s256" })),
    )
    .await
}

async fn recover_from(state: &AppState, email: &str, ip: &str) -> Reply {
    recover_with(state, email, ip, &pkce().1).await
}

async fn recover(state: &AppState, email: &str) -> Reply {
    recover_from(state, email, &ip()).await
}

/// Ask for a reset from a browser of its own. Returns the secret that browser keeps.
async fn ask_for_reset(state: &AppState, email: &str) -> String {
    let (verifier, challenge) = pkce();
    let reply = recover_with(state, email, &ip(), &challenge).await;
    assert_eq!((reply.status, &reply.body), (StatusCode::OK, &json!({})));
    verifier
}

/// The code a used reset link sent the browser on with.
fn code_in(reply: &Reply) -> String {
    assert_eq!(reply.status, StatusCode::SEE_OTHER, "{}", reply.text);
    let location = Url::parse(reply.location.as_deref().expect("a redirect")).unwrap();
    assert_eq!(
        (
            location.origin().ascii_serialization().as_str(),
            location.path(),
            location.fragment()
        ),
        (SITE, "/reset-password", None)
    );
    let pairs: Vec<(String, String)> = location.query_pairs().into_owned().collect();
    assert_eq!(pairs.len(), 1, "{location}");
    assert_eq!(pairs[0].0, "code");
    pairs[0].1.clone()
}

/// What the app's auth client does on the new-password page: exchange the code with the secret it kept.
async fn exchange(state: &AppState, code: &str, verifier: &str) -> (StatusCode, Value) {
    call(
        state,
        "POST",
        "/auth/v1/token?grant_type=pkce",
        None,
        Some(json!({ "auth_code": code, "code_verifier": verifier })),
    )
    .await
}

/// The whole reset, as its owner does it: ask, use the emailed link, exchange the code. Returns the session.
async fn reset_session(state: &AppState, admin: &PgPool, email: &str, emails_so_far: usize) -> Value {
    let verifier = ask_for_reset(state, email).await;
    let sent = emails_when(admin, email, emails_so_far + 1).await;
    let reply = open(state, &link_in(sent.last().unwrap()).0).await;
    let (status, session) = exchange(state, &code_in(&reply), &verifier).await;
    assert_eq!(status, StatusCode::OK, "{session}");
    session
}

async fn typed_at_sign_up(admin: &PgPool, email: &str) -> (Value, Option<String>) {
    sqlx::query_as(
        "select u.raw_user_meta_data, p.full_name from auth.users u join public.profiles p on p.id = u.id where u.email = $1",
    )
    .bind(email)
    .fetch_one(admin)
    .await
    .unwrap()
}

// ---- sign-up and confirmation --------------------------------------------------------------------------------------

#[tokio::test]
async fn a_sign_up_cannot_sign_in_until_its_link_is_used_and_the_link_works_once() {
    let (state, admin) = (state().await, admin().await);
    let email = new_email();

    let signed_up = sign_up(&state, &email.to_uppercase(), PASSWORD).await;
    assert_eq!(signed_up.status, StatusCode::OK, "{}", signed_up.body);
    assert_eq!(signed_up.body, json!({ "ok": true, "already_registered": false }));
    // The browser is marked. The mark is out of reach of scripts, and its name makes browsers accept it only
    // from this exact host.
    let cookie = signed_up.cookie.clone().expect("the browser is marked");
    assert!(cookie.starts_with(&format!("{MARK}=")), "{cookie}");
    for attribute in ["Path=/", "HttpOnly", "SameSite=Lax", "Secure", "Max-Age=86400"] {
        assert!(
            signed_up.cookie_attributes.contains(attribute),
            "{}",
            signed_up.cookie_attributes
        );
    }
    assert!(!signed_up.cookie_attributes.contains("Domain"));

    // the account exists, unconfirmed, with its profile, and cannot sign in
    let (user_id, confirmed, _) = user_row(&admin, &email).await.expect("stored lower-cased");
    assert!(!confirmed);
    let (meta, full_name) = typed_at_sign_up(&admin, &email).await;
    assert_eq!(full_name.as_deref(), Some("Ada Lovelace"));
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

    // the link: only hashes are stored, of its token and of the browser's mark
    let (path, params) = link_in(&sent[0]);
    assert_eq!(params["type"], "signup");
    assert_eq!(params["redirect_to"], format!("{SITE}/login"));
    let stored: Vec<(Vec<u8>, Option<Vec<u8>>)> =
        sqlx::query_as("select token_hash, browser_hash from auth.one_time_tokens where user_id = $1")
            .bind(user_id)
            .fetch_all(&admin)
            .await
            .unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(stored[0].0, Sha256::digest(params["token"].as_bytes()).to_vec());
    let mark = cookie.split_once('=').unwrap().1;
    assert_eq!(stored[0].1, Some(Sha256::digest(mark.as_bytes()).to_vec()));

    // Following the link, however often and by whatever method, changes nothing: it shows a page naming the
    // account. (Mail scanners follow every link in a message.)
    for method in ["GET", "HEAD", "GET"] {
        let page = request(&state, method, &path, &[("cookie", cookie.as_str())], None).await;
        assert_eq!(page.status, StatusCode::OK);
        assert!(method == "HEAD" || page.text.contains(&email), "{}", page.text);
        assert!(page.location.is_none());
        let policy = page.headers["content-security-policy"].to_str().unwrap();
        assert!(
            policy.contains("default-src 'none'") && policy.contains("frame-ancestors 'none'"),
            "{policy}"
        );
        assert_eq!(page.headers["cache-control"], "no-store");
    }
    assert!(!user_row(&admin, &email).await.unwrap().1);
    assert_eq!(
        password_sign_in(&state, &email, PASSWORD).await.0,
        StatusCode::BAD_REQUEST
    );

    // Pressing the button, in the browser that signed up, confirms the address and sends the browser to the
    // sign-in page. Nobody is signed in by a sign-up link: no session exists and none is in the address.
    let reply = open_in(&state, &path, Some(&cookie)).await;
    landed(&reply, SITE, "/login");
    assert!(user_row(&admin, &email).await.unwrap().1);
    assert_eq!(sessions_of(&admin, &email).await, 0);
    let (status, session) = password_sign_in(&state, &email, PASSWORD).await;
    assert_eq!(status, StatusCode::OK);
    let (status, me) = call(&state, "GET", "/auth/v1/user", session["access_token"].as_str(), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((&me["email"], &me["id"]), (&json!(email), &json!(user_id)));
    assert!(me["email_confirmed_at"].is_string());

    // a second use does nothing, by either step
    refused(&follow(&state, &path).await);
    refused(&press(&state, &path, Some(&cookie)).await);
    assert_eq!(sessions_of(&admin, &email).await, 1, "only the password sign-in");
}

#[tokio::test]
async fn a_sign_up_link_used_in_another_browser_confirms_the_address_and_keeps_nothing_that_was_typed() {
    let (state, admin) = (state().await, admin().await);
    for case in [
        "no mark",
        "another mark",
        "the mark under the name any sibling site could set",
        "two marks",
    ] {
        let email = new_email();
        let signed_up = sign_up(&state, &email, PASSWORD).await;
        let real = signed_up.cookie.unwrap();
        let real_value = real.split_once('=').unwrap().1;
        let sent_back = match case {
            "no mark" => None,
            "another mark" => Some(format!("{MARK}=a-mark-from-some-other-sign-up")),
            "the mark under the name any sibling site could set" => Some(format!("pc_signup={real_value}")),
            _ => Some(format!("{MARK}=planted-by-someone; {real}")),
        };
        let (path, _) = link_in(&emails(&admin, &email).await[0]);

        let reply = open_in(&state, &path, sent_back.as_deref()).await;
        // confirmed, signed in nowhere, and sent to ask for a reset email
        landed(&reply, SITE, "/forgot-password");
        let (_, confirmed, stored_password) = user_row(&admin, &email).await.unwrap();
        assert!(confirmed, "{case}");
        assert_eq!(
            stored_password, None,
            "{case}: the password typed at sign-up was not put in place"
        );
        assert_eq!(typed_at_sign_up(&admin, &email).await, (json!({}), None), "{case}");
        assert_eq!(sessions_of(&admin, &email).await, 0);
        assert_eq!(
            password_sign_in(&state, &email, PASSWORD).await.0,
            StatusCode::BAD_REQUEST,
            "{case}"
        );

        // the ordinary reset then gives the account its password
        let session = reset_session(&state, &admin, &email, 1).await;
        assert_eq!(
            set_password(&state, session["access_token"].as_str().unwrap(), OTHER_PASSWORD)
                .await
                .0,
            StatusCode::OK
        );
        assert_eq!(password_sign_in(&state, &email, OTHER_PASSWORD).await.0, StatusCode::OK);
        assert_eq!(
            password_sign_in(&state, &email, PASSWORD).await.0,
            StatusCode::BAD_REQUEST
        );
    }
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
        ("invalid_email", with("email", json!("x<victim@example.test>"))),
        ("invalid_email", with("email", json!("a,victim@example.test"))),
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
        assert!(reply.cookie.is_none());
    }
    let reply = send(&state, "POST", "/functions/v1/public-signup", Some(&ip()), None, None).await;
    assert_eq!(
        (reply.status, &reply.body["error"]),
        (StatusCode::BAD_REQUEST, &json!("invalid_json"))
    );

    // A good body in any form another site's page could make a visitor's browser send (a plain form post needs
    // no permission; JSON does, and is not given): refused, and above all it marks no browser.
    for content_type in [
        "text/plain",
        "application/x-www-form-urlencoded",
        "multipart/form-data; boundary=x",
    ] {
        let from = ip();
        let reply = request(
            &state,
            "POST",
            "/functions/v1/public-signup",
            &[("content-type", content_type), (IP_HEADER, from.as_str())],
            Some(signup_body(&email, PASSWORD).to_string()),
        )
        .await;
        assert_eq!(
            (reply.status, &reply.body["error"]),
            (StatusCode::BAD_REQUEST, &json!("invalid_json")),
            "{content_type}"
        );
        assert!(reply.cookie.is_none(), "{content_type}");
    }
    assert!(user_row(&admin, &email).await.is_none());
    assert!(emails(&admin, &email).await.is_empty());
}

#[tokio::test]
async fn addresses_in_the_plain_form_are_accepted_all_the_way_through() {
    let (state, admin) = (state().await, admin().await);
    let id = Uuid::new_v4().simple().to_string();
    let long = format!("{}@{}.example.test", "a".repeat(200), &id[..32]);
    for email in [
        format!("o'brien-{id}@example.test"),
        format!("a..b-{id}@example.test"),
        format!(".a-{id}@example.test"),
        format!("{id}@-x.example.test"),
        format!("a_b%c+d-{id}@sub.ex-ample.test"),
        long,
    ] {
        let reply = sign_up(&state, &email, PASSWORD).await;
        assert_eq!(reply.status, StatusCode::OK, "{email}: {}", reply.body);
        assert!(user_row(&admin, &email).await.is_some(), "{email}");
    }
}

#[tokio::test]
async fn signing_up_with_a_confirmed_address_changes_nothing_about_that_account() {
    let (state, admin) = (state().await, admin().await);
    let existing = common::account(&admin).await;
    let reply = sign_up(&state, &existing.email, OTHER_PASSWORD).await;
    assert_eq!(reply.body, json!({ "ok": true, "already_registered": true }));
    assert!(reply.cookie.is_none());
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
async fn nothing_typed_by_someone_who_cannot_read_the_inbox_stays_on_the_account() {
    let (state, admin) = (state().await, admin().await);
    // Someone types the owner's address with their own password and details. Then the owner signs up too, from
    // their own browser. Two emails arrive; the owner may use either.
    for owner_uses in [0usize, 1] {
        let email = new_email();
        let mut theirs = signup_body(&email, OTHER_PASSWORD);
        theirs["full_name"] = json!("Someone Else");
        theirs["company_name"] = json!("Not The Owner Pty");
        send(
            &state,
            "POST",
            "/functions/v1/public-signup",
            Some(&ip()),
            None,
            Some(theirs),
        )
        .await;
        let owner = sign_up(&state, &email, PASSWORD).await;
        assert_eq!(owner.body, json!({ "ok": true, "already_registered": false }));
        let owner_browser = owner.cookie.unwrap();
        let sent = emails(&admin, &email).await;
        assert_eq!(sent.len(), 2);

        let reply = open_in(&state, &link_in(&sent[owner_uses]).0, Some(&owner_browser)).await;
        let own_link = owner_uses == 1;
        landed(&reply, SITE, if own_link { "/login" } else { "/forgot-password" });
        assert_eq!(
            password_sign_in(&state, &email, OTHER_PASSWORD).await.0,
            StatusCode::BAD_REQUEST,
            "whichever email was used, the other person's password does not sign in"
        );
        assert_eq!(
            password_sign_in(&state, &email, PASSWORD).await.0,
            if own_link {
                StatusCode::OK
            } else {
                StatusCode::BAD_REQUEST
            },
            "the owner's password works when the owner used the link of their own sign-up"
        );
        // and the account holds the owner's details, or none: never the other person's
        let (meta, full_name) = typed_at_sign_up(&admin, &email).await;
        if own_link {
            assert_eq!(
                (full_name.as_deref(), meta["company_name"].as_str()),
                (Some("Ada Lovelace"), Some("Analytical Engines"))
            );
        } else {
            assert_eq!((meta, full_name), (json!({}), None));
        }

        // the other link is dead: it cannot put its password in place afterwards
        refused(&open_in(&state, &link_in(&sent[1 - owner_uses]).0, Some(&owner_browser)).await);
        refused(&press(&state, &link_in(&sent[1 - owner_uses]).0, None).await);
        assert_eq!(
            password_sign_in(&state, &email, OTHER_PASSWORD).await.0,
            StatusCode::BAD_REQUEST
        );
    }
}

#[tokio::test]
async fn a_link_ends_on_a_fixed_page_of_the_app_or_of_an_allowed_origin() {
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
        // the app's own address, but a page or parameters of the requester's choosing
        "https://app.example.test/some/other/page?next=https://evil.example.test#access_token=forged",
    ];
    for target in elsewhere {
        // asked for at sign-up: the email's link carries the app's own page instead
        let email = new_email();
        let mut body = signup_body(&email, PASSWORD);
        body["redirect_to"] = json!(target);
        let signed_up = send(
            &state,
            "POST",
            "/functions/v1/public-signup",
            Some(&ip()),
            None,
            Some(body),
        )
        .await;
        assert_eq!(signed_up.status, StatusCode::OK, "{target}: {}", signed_up.body);
        let (_, params) = link_in(&emails(&admin, &email).await[0]);
        assert_eq!(params["redirect_to"], format!("{SITE}/login"), "{target}");

        // and a link edited afterwards: neither the page shown nor the button leaves for another address
        let encoded = Url::parse_with_params("http://x/", [("r", target)]).unwrap();
        let tampered = format!(
            "/auth/v1/verify?token={}&type=signup&redirect_to={}",
            params["token"],
            &encoded.query().unwrap()[2..]
        );
        let page = follow(&state, &tampered).await;
        assert!(
            page.text
                .contains(&format!("name=\"redirect_to\" value=\"{SITE}/login\"")),
            "{target}: {}",
            page.text
        );
        let policy = page.headers["content-security-policy"].to_str().unwrap();
        assert!(
            policy.contains(&format!("form-action 'self' {SITE};")),
            "{target}: {policy}"
        );
        landed(
            &press(&state, &tampered, signed_up.cookie.as_deref()).await,
            SITE,
            "/login",
        );

        // the same for a reset link, asked for with that address and edited afterwards
        let account = common::account(&admin).await;
        let (verifier, challenge) = pkce();
        let asked = send(
            &state,
            "POST",
            &format!("/auth/v1/recover?redirect_to={}", &encoded.query().unwrap()[2..]),
            Some(&ip()),
            None,
            Some(json!({ "email": account.email, "code_challenge": challenge, "code_challenge_method": "s256" })),
        )
        .await;
        assert_eq!(asked.status, StatusCode::OK, "{target}");
        let (_, params) = link_in(&emails_when(&admin, &account.email, 1).await[0]);
        assert_eq!(params["redirect_to"], format!("{SITE}/reset-password"), "{target}");
        let tampered = format!(
            "/auth/v1/verify?token={}&type=recovery&redirect_to={}",
            params["token"],
            &encoded.query().unwrap()[2..]
        );
        let code = code_in(&press(&state, &tampered, None).await);
        assert_eq!(exchange(&state, &code, &verifier).await.0, StatusCode::OK);
    }

    // an allowed origin other than the app's own (a preview deployment) keeps its origin and gets the same page
    let email = new_email();
    let mut body = signup_body(&email, PASSWORD);
    body["redirect_to"] = json!(format!("{PREVIEW}/anything?x=1"));
    let signed_up = send(
        &state,
        "POST",
        "/functions/v1/public-signup",
        Some(&ip()),
        None,
        Some(body),
    )
    .await;
    let (path, params) = link_in(&emails(&admin, &email).await[0]);
    assert_eq!(params["redirect_to"], format!("{PREVIEW}/login"));
    landed(
        &open_in(&state, &path, signed_up.cookie.as_deref()).await,
        PREVIEW,
        "/login",
    );
}

#[tokio::test]
async fn a_link_that_is_unknown_expired_of_the_other_kind_or_for_a_banned_account_does_nothing() {
    let (state, admin) = (state().await, admin().await);
    for path in [
        "/auth/v1/verify",
        "/auth/v1/verify?token=&type=signup",
        "/auth/v1/verify?token=never-issued&type=signup",
        "/auth/v1/verify?token=never-issued&type=recovery",
        "/auth/v1/verify?token=never-issued&type=code",
        "/auth/v1/verify?token=never-issued&type=magiclink",
        "/auth/v1/verify?token=never-issued",
    ] {
        refused(&follow(&state, path).await);
        refused(&press(&state, path, None).await);
    }

    // a sign-up link presented as a recovery link is refused and is not spent by that
    let email = new_email();
    let cookie = sign_up(&state, &email, PASSWORD).await.cookie.unwrap();
    let (path, params) = link_in(&emails(&admin, &email).await[0]);
    let as_recovery = format!("/auth/v1/verify?token={}&type=recovery", params["token"]);
    refused(&follow(&state, &as_recovery).await);
    refused(&press(&state, &as_recovery, Some(&cookie)).await);
    assert!(!user_row(&admin, &email).await.unwrap().1);

    // expired
    sqlx::query("update auth.one_time_tokens set expires_at = now() - interval '1 second' where token_hash = $1")
        .bind(Sha256::digest(params["token"].as_bytes()).to_vec())
        .execute(&admin)
        .await
        .unwrap();
    refused(&follow(&state, &path).await);
    refused(&press(&state, &path, Some(&cookie)).await);
    assert!(!user_row(&admin, &email).await.unwrap().1);

    // banned between sign-up and using the link
    let email = new_email();
    let cookie = sign_up(&state, &email, PASSWORD).await.cookie.unwrap();
    let (path, _) = link_in(&emails(&admin, &email).await[0]);
    sqlx::query("update auth.users set banned_until = now() + interval '1 day' where email = $1")
        .bind(&email)
        .execute(&admin)
        .await
        .unwrap();
    refused(&follow(&state, &path).await);
    refused(&press(&state, &path, Some(&cookie)).await);
    assert!(!user_row(&admin, &email).await.unwrap().1);
}

#[tokio::test]
async fn links_used_at_the_same_moment_work_once_and_none_fails_on_a_deadlock() {
    let (state, admin) = (common::state_with(config(), 10).await, admin().await);
    let worked = |reply: &Reply| {
        assert_eq!(reply.status, StatusCode::SEE_OTHER);
        let location = reply.location.clone().unwrap();
        assert!(!location.contains("server_error"), "{location}");
        usize::from(!location.contains("error="))
    };
    // one link, pressed eight times at once
    let email = new_email();
    let cookie = sign_up(&state, &email, PASSWORD).await.cookie.unwrap();
    let (path, _) = link_in(&emails(&admin, &email).await[0]);
    let mut attempts = Vec::new();
    for _ in 0..8 {
        let (state, path, cookie) = (state.clone(), path.clone(), cookie.clone());
        attempts.push(tokio::spawn(async move { press(&state, &path, Some(&cookie)).await }));
    }
    let mut successes = 0;
    for attempt in attempts {
        successes += worked(&attempt.await.unwrap());
    }
    assert_eq!(successes, 1);

    // several different links for one account, all pressed at once: exactly one wins, the rest are refused
    // cleanly (each locks the account before touching any link, so they queue instead of deadlocking)
    for _ in 0..3 {
        let email = new_email();
        for _ in 0..4 {
            sign_up(&state, &email, PASSWORD).await;
        }
        let paths: Vec<String> = emails(&admin, &email)
            .await
            .iter()
            .map(|sent| link_in(sent).0)
            .collect();
        assert_eq!(paths.len(), 4);
        let attempts: Vec<_> = paths
            .into_iter()
            .map(|path| {
                let state = state.clone();
                tokio::spawn(async move { press(&state, &path, None).await })
            })
            .collect();
        let mut successes = 0;
        for attempt in attempts {
            successes += worked(&attempt.await.unwrap());
        }
        assert_eq!(successes, 1);
    }

    // one reset code, exchanged eight times at once with the right secret: one session
    let account = common::account(&admin).await;
    let verifier = ask_for_reset(&state, &account.email).await;
    let sent = emails_when(&admin, &account.email, 1).await;
    let code = code_in(&open(&state, &link_in(&sent[0]).0).await);
    let attempts: Vec<_> = (0..8)
        .map(|_| {
            let (state, code, verifier) = (state.clone(), code.clone(), verifier.clone());
            tokio::spawn(async move { exchange(&state, &code, &verifier).await.0 })
        })
        .collect();
    let mut sessions = 0;
    for attempt in attempts {
        let status = attempt.await.unwrap();
        assert!(
            status == StatusCode::OK || status == StatusCode::BAD_REQUEST,
            "{status}"
        );
        sessions += usize::from(status == StatusCode::OK);
    }
    assert_eq!(sessions, 1);
    assert_eq!(sessions_of(&admin, &account.email).await, 1);
}

#[tokio::test]
async fn a_password_change_a_sign_out_everywhere_and_a_link_at_the_same_moment_never_fail_on_a_deadlock() {
    let (state, admin) = (common::state_with(config(), 10).await, admin().await);
    for round in 0..4 {
        let account = common::account(&admin).await;
        let mut tokens = Vec::new();
        for _ in 0..3 {
            let (_, session) = password_sign_in(&state, &account.email, PASSWORD).await;
            tokens.push(session["access_token"].as_str().unwrap().to_string());
        }
        ask_for_reset(&state, &account.email).await;
        let link = link_in(&emails_when(&admin, &account.email, 1).await[0]).0;

        let change = {
            let (state, token) = (state.clone(), tokens[0].clone());
            tokio::spawn(async move {
                set_password(&state, &token, &format!("Changed-at-once-{round}"))
                    .await
                    .0
            })
        };
        let sign_out = {
            let (state, token) = (state.clone(), tokens[1].clone());
            tokio::spawn(async move {
                call(&state, "POST", "/auth/v1/logout?scope=global", Some(&token), None)
                    .await
                    .0
            })
        };
        let others = {
            let (state, token) = (state.clone(), tokens[2].clone());
            tokio::spawn(async move {
                call(&state, "POST", "/auth/v1/logout?scope=others", Some(&token), None)
                    .await
                    .0
            })
        };
        let pressed = {
            let state = state.clone();
            tokio::spawn(async move { press(&state, &link, None).await })
        };
        for (what, status) in [
            ("password change", change.await.unwrap()),
            ("sign-out everywhere", sign_out.await.unwrap()),
            ("sign-out elsewhere", others.await.unwrap()),
        ] {
            assert!(!status.is_server_error(), "{what}: {status}");
        }
        let pressed = pressed.await.unwrap();
        assert!(!pressed.location.unwrap().contains("server_error"));
    }
}

// ---- password reset and change -------------------------------------------------------------------------------------

#[tokio::test]
async fn a_reset_link_lets_the_browser_that_asked_set_a_new_password_and_ends_every_other_session() {
    let (state, admin) = (state().await, admin().await);
    let account = common::account(&admin).await;
    // signed in on another device before the reset
    let (_, elsewhere) = password_sign_in(&state, &account.email, PASSWORD).await;
    let elsewhere_token = elsewhere["access_token"].as_str().unwrap().to_string();

    // two reset emails are asked for
    let verifier = ask_for_reset(&state, &account.email.to_uppercase()).await;
    emails_when(&admin, &account.email, 1).await;
    ask_for_reset(&state, &account.email).await;
    let sent = emails_when(&admin, &account.email, 2).await;
    assert_eq!(
        (&sent[0]["label"], &sent[0]["subject"]),
        (&json!("recovery"), &json!("Reset your password"))
    );
    let (path, params) = link_in(&sent[0]);
    assert_eq!(
        (params["type"].as_str(), params["redirect_to"].as_str()),
        ("recovery", "https://app.example.test/reset-password")
    );

    // following it shows the page and changes nothing; pressing the button yields a code, not a session
    let page = follow(&state, &path).await;
    assert!(page.status == StatusCode::OK && page.text.contains(&account.email));
    let reply = open(&state, &path).await;
    let code = code_in(&reply);
    assert_eq!(sessions_of(&admin, &account.email).await, 1, "only the earlier sign-in");
    // only the code's hash is stored
    let (stored,): (i64,) = sqlx::query_as(
        "select count(*) from auth.one_time_tokens where user_id = $1 and purpose = 'code' and token_hash = $2",
    )
    .bind(account.id)
    .bind(Sha256::digest(code.as_bytes()).to_vec())
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(stored, 1);
    // the link worked once, and the other reset link stopped working when this one was used
    refused(&open(&state, &path).await);
    refused(&press(&state, &path, None).await);
    refused(&press(&state, &link_in(&sent[1]).0, None).await);
    // a code is not a link
    refused(&press(&state, &format!("/auth/v1/verify?token={code}&type=recovery"), None).await);
    refused(&press(&state, &format!("/auth/v1/verify?token={code}&type=code"), None).await);

    // the browser that asked exchanges the code, with the secret it kept, for a session
    let (status, session) = exchange(&state, &code, &verifier).await;
    assert_eq!(status, StatusCode::OK, "{session}");
    let access_token = session["access_token"].as_str().unwrap();
    assert_eq!(session["user"]["id"], json!(account.id));
    // once
    assert_eq!(exchange(&state, &code, &verifier).await.0, StatusCode::BAD_REQUEST);
    // no password has changed yet
    assert_eq!(
        password_sign_in(&state, &account.email, PASSWORD).await.0,
        StatusCode::OK
    );

    let (status, user) = set_password(&state, access_token, OTHER_PASSWORD).await;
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
    // the session that set the password lives on; the ones from before are over, tokens and all
    assert_eq!(
        call(&state, "GET", "/auth/v1/user", Some(access_token), None).await.0,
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
}

#[tokio::test]
async fn a_reset_code_is_worth_nothing_without_the_secret_of_the_browser_that_asked() {
    let (state, admin) = (state().await, admin().await);
    // Each wrong attempt is someone else's browser (or someone who was sent the link, or who saw the code in
    // an address): none gets a session, and the attempt uses the code up, so the right secret no longer works.
    let (other_verifier, _) = pkce();
    let wrong: Vec<Value> = vec![
        json!({ "code_verifier": other_verifier }),
        json!({ "code_verifier": "" }),
        json!({ "code_verifier": "x".repeat(43) }),
        json!({}),
        json!({ "code_verifier": null }),
    ];
    for attempt in wrong {
        let account = common::account(&admin).await;
        let verifier = ask_for_reset(&state, &account.email).await;
        let sent = emails_when(&admin, &account.email, 1).await;
        let code = code_in(&open(&state, &link_in(&sent[0]).0).await);

        let mut body = attempt.clone();
        body["auth_code"] = json!(code);
        let (status, reply) = call(&state, "POST", "/auth/v1/token?grant_type=pkce", None, Some(body)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{attempt}: {reply}");
        assert!(reply.get("access_token").is_none());
        assert_eq!(sessions_of(&admin, &account.email).await, 0, "{attempt}");
        if attempt.get("code_verifier").is_some_and(Value::is_string) {
            assert_eq!(
                exchange(&state, &code, &verifier).await.0,
                StatusCode::BAD_REQUEST,
                "{attempt}: the code was used up by the wrong attempt"
            );
        }
    }

    // unknown and expired codes, and a link's own token offered as a code
    let account = common::account(&admin).await;
    let verifier = ask_for_reset(&state, &account.email).await;
    let sent = emails_when(&admin, &account.email, 1).await;
    let (path, params) = link_in(&sent[0]);
    assert_eq!(
        exchange(&state, "never-issued", &verifier).await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        exchange(&state, &params["token"], &verifier).await.0,
        StatusCode::BAD_REQUEST
    );
    let code = code_in(&open(&state, &path).await);
    sqlx::query("update auth.one_time_tokens set expires_at = now() - interval '1 second' where token_hash = $1")
        .bind(Sha256::digest(code.as_bytes()).to_vec())
        .execute(&admin)
        .await
        .unwrap();
    assert_eq!(exchange(&state, &code, &verifier).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(sessions_of(&admin, &account.email).await, 0);

    // a code lasts five minutes
    let account = common::account(&admin).await;
    ask_for_reset(&state, &account.email).await;
    let sent = emails_when(&admin, &account.email, 1).await;
    open(&state, &link_in(&sent[0]).0).await;
    let (seconds,): (f64,) = sqlx::query_as(
        "select extract(epoch from expires_at - created_at)::float8 from auth.one_time_tokens where user_id = $1 and purpose = 'code'",
    )
    .bind(account.id)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert!((299.0..=301.0).contains(&seconds), "{seconds}");

    // banned after using the link, before the exchange
    let account = common::account(&admin).await;
    let verifier = ask_for_reset(&state, &account.email).await;
    let sent = emails_when(&admin, &account.email, 1).await;
    let code = code_in(&open(&state, &link_in(&sent[0]).0).await);
    sqlx::query("update auth.users set banned_until = now() + interval '1 day' where id = $1")
        .bind(account.id)
        .execute(&admin)
        .await
        .unwrap();
    assert_eq!(exchange(&state, &code, &verifier).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(sessions_of(&admin, &account.email).await, 0);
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
    let deleted = common::account(&admin).await;
    sqlx::query("update auth.users set deleted_at = now() where id = $1")
        .bind(deleted.id)
        .execute(&admin)
        .await
        .unwrap();
    let sso = common::account(&admin).await;
    sqlx::query("update auth.users set is_sso_user = true where id = $1")
        .bind(sso.id)
        .execute(&admin)
        .await
        .unwrap();

    for address in [&unknown, &banned.email, &deleted.email, &sso.email, &known.email] {
        let reply = recover(&state, address).await;
        assert_eq!((reply.status, &reply.body), (StatusCode::OK, &json!({})));
        assert!(reply.cookie.is_none());
    }
    // the known address's email arrives; by then the others would have too
    emails_when(&admin, &known.email, 1).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    for address in [&unknown, &banned.email, &deleted.email, &sso.email] {
        assert!(emails(&admin, address).await.is_empty(), "{address}");
    }

    let challenge = pkce().1;
    for bad in [
        json!({ "email": "nope", "code_challenge": challenge, "code_challenge_method": "s256" }),
        json!({ "code_challenge": challenge, "code_challenge_method": "s256" }),
        json!({ "email": 7, "code_challenge": challenge, "code_challenge_method": "s256" }),
        json!({ "email": "a b@example.test", "code_challenge": challenge, "code_challenge_method": "s256" }),
        // without a usable challenge no browser could ever turn the link into a session
        json!({ "email": known.email }),
        json!({ "email": known.email, "code_challenge": challenge, "code_challenge_method": "plain" }),
        json!({ "email": known.email, "code_challenge": "short", "code_challenge_method": "s256" }),
    ] {
        let reply = send(&state, "POST", "/auth/v1/recover", Some(&ip()), None, Some(bad.clone())).await;
        assert_eq!(
            (reply.status, &reply.body["error_code"]),
            (StatusCode::BAD_REQUEST, &json!("validation_failed")),
            "{bad}"
        );
    }
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!(emails(&admin, &known.email).await.len(), 1);
}

#[tokio::test]
async fn an_account_whose_address_is_outside_the_plain_form_can_still_reset_its_password() {
    let (state, admin) = (state().await, admin().await);
    // made before this service existed: sign-up here would refuse this address
    let id = Uuid::new_v4();
    let email = format!("old!style#<b>&{id}@example.test");
    sqlx::query(
        "insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) \
         values ($1, 'authenticated', 'authenticated', $2, $3, now(), now(), now())",
    )
    .bind(id)
    .bind(&email)
    .bind(bcrypt::hash(PASSWORD, 4).unwrap())
    .execute(&admin)
    .await
    .unwrap();
    assert_eq!(sign_up(&state, &email, PASSWORD).await.status, StatusCode::BAD_REQUEST);
    let verifier = ask_for_reset(&state, &email).await;
    let sent = emails_when(&admin, &email, 1).await;
    let (path, _) = link_in(&sent[0]);
    // the page names the account with nothing in the address read as markup
    let page = follow(&state, &path).await;
    assert!(
        page.text
            .contains(&format!("old!style#&lt;b&gt;&amp;{id}@example.test")),
        "{}",
        page.text
    );
    assert!(!page.text.contains("<b>"));
    let (status, session) = exchange(&state, &code_in(&press(&state, &path, None).await), &verifier).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(session["user"]["id"], json!(id));
}

#[tokio::test]
async fn a_reset_on_a_never_confirmed_account_removes_everything_someone_else_typed() {
    let (state, admin) = (state().await, admin().await);
    let email = new_email();
    // someone else signs up with the owner's address, their own password and details, and never sees the email
    let their_browser = sign_up(&state, &email, OTHER_PASSWORD).await.cookie.unwrap();

    // the owner asks for a reset and uses that link
    let verifier = ask_for_reset(&state, &email).await;
    let sent = emails_when(&admin, &email, 2).await;
    let reset = sent.iter().find(|m| m["label"] == "recovery").unwrap();
    let code = code_in(&open(&state, &link_in(reset).0).await);

    // confirmed now, and from this moment the earlier password signs nobody in, even before a new one is set
    let (_, confirmed, stored_password) = user_row(&admin, &email).await.unwrap();
    assert!(confirmed);
    assert_eq!(stored_password, None);
    assert_eq!(typed_at_sign_up(&admin, &email).await, (json!({}), None));
    assert_eq!(
        password_sign_in(&state, &email, OTHER_PASSWORD).await.0,
        StatusCode::BAD_REQUEST
    );
    // nor does the sign-up link still work, even from the browser that signed up
    let signup = sent.iter().find(|m| m["label"] == "signup").unwrap();
    refused(&open_in(&state, &link_in(signup).0, Some(&their_browser)).await);
    refused(&press(&state, &link_in(signup).0, Some(&their_browser)).await);

    let (status, session) = exchange(&state, &code, &verifier).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        set_password(&state, session["access_token"].as_str().unwrap(), PASSWORD)
            .await
            .0,
        StatusCode::OK
    );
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

    // A session that has ended cannot change it either, and is turned away before any slow or counted work:
    // it uses none of the account's allowance of changes.
    sqlx::query("update auth.sessions set ended_at = now() where id = $1")
        .bind(session)
        .execute(&admin)
        .await
        .unwrap();
    for _ in 0..8 {
        let (status, body) = put(Some(token.clone()), json!({ "password": OTHER_PASSWORD })).await;
        assert_eq!(
            (status, &body["error_code"]),
            (StatusCode::FORBIDDEN, &json!("session_not_found"))
        );
    }
    let (counted,): (i64,) = sqlx::query_as(
        "select count(*) from public.rate_limit_log where identifier = $1 and endpoint = 'password:account'",
    )
    .bind(account.id.to_string())
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(counted, 0);
    assert_eq!(
        password_sign_in(&state, &account.email, PASSWORD).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn password_changes_are_limited_per_account() {
    let (state, admin) = (state().await, admin().await);
    let (account, session) = common::live_session(&admin).await;
    let token = common::sign(&common::claims(account.id, session), common::SECRET);
    // a reset link asked for earlier stops working once the password has been changed
    let verifier = ask_for_reset(&state, &account.email).await;
    let link = link_in(&emails_when(&admin, &account.email, 1).await[0]).0;
    for round in 0..5 {
        let password = format!("Changed-password-{round}");
        assert_eq!(set_password(&state, &token, &password).await.0, StatusCode::OK);
    }
    refused(&follow(&state, &link).await);
    refused(&press(&state, &link, None).await);
    let _ = verifier;
    let (status, body) = set_password(&state, &token, OTHER_PASSWORD).await;
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::TOO_MANY_REQUESTS, &json!("over_request_rate_limit"))
    );
    assert_eq!(
        password_sign_in(&state, &account.email, "Changed-password-4").await.0,
        StatusCode::OK
    );
    assert_eq!(
        password_sign_in(&state, &account.email, OTHER_PASSWORD).await.0,
        StatusCode::BAD_REQUEST
    );
    // another account is unaffected
    let (other, other_session) = common::live_session(&admin).await;
    let other_token = common::sign(&common::claims(other.id, other_session), common::SECRET);
    assert_eq!(
        set_password(&state, &other_token, OTHER_PASSWORD).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn a_sign_in_with_the_old_password_that_is_overtaken_by_a_password_change_gets_no_session() {
    let (state, admin) = (state().await, admin().await);
    let account = common::account(&admin).await;
    // Hold the account row, as a password change does, while a sign-in with the current password is under way.
    let mut change = admin.begin().await.unwrap();
    sqlx::query("select 1 from auth.users where id = $1 for update")
        .bind(account.id)
        .execute(&mut *change)
        .await
        .unwrap();
    let signing_in = {
        let (state, email) = (state.clone(), account.email.clone());
        tokio::spawn(async move { password_sign_in(&state, &email, PASSWORD).await })
    };
    // the sign-in has checked the password by now and is waiting for the row
    tokio::time::sleep(std::time::Duration::from_millis(1000)).await;
    assert!(
        !signing_in.is_finished(),
        "it waits for the account row before opening a session"
    );
    sqlx::query("update auth.users set encrypted_password = $2 where id = $1")
        .bind(account.id)
        .bind(bcrypt::hash(OTHER_PASSWORD, 4).unwrap())
        .execute(&mut *change)
        .await
        .unwrap();
    change.commit().await.unwrap();

    let (status, body) = signing_in.await.unwrap();
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::BAD_REQUEST, &json!("invalid_credentials"))
    );
    assert_eq!(sessions_of(&admin, &account.email).await, 0);
    assert_eq!(
        password_sign_in(&state, &account.email, OTHER_PASSWORD).await.0,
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
    // one network: its addresses differ only in the half a subscriber picks freely
    let network = ip();
    let network = network.split("::").next().unwrap().to_string();
    let neighbour = || {
        format!(
            "{network}:{:x}:{:x}:1:2",
            Uuid::new_v4().as_bytes()[0],
            Uuid::new_v4().as_bytes()[1]
        )
    };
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
        // A different made-up address in front each time: only the last one, written by the hosting layer,
        // counts. And a different address of the same network each time: they share one allowance.
        let reply = post(format!("{}, {}", ip(), neighbour()), new_email()).await;
        assert_eq!(reply.status, StatusCode::OK, "{}", reply.body);
    }
    let refused_email = new_email();
    let reply = post(format!("{}, {}", ip(), neighbour()), refused_email.clone()).await;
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

#[tokio::test]
async fn a_network_over_its_own_limit_cannot_use_up_an_email_addresss_allowance() {
    let (state, admin) = (state().await, admin().await);
    let victim = common::account(&admin).await;
    let flooder = ip();
    for _ in 0..10 {
        assert_eq!(
            recover_from(&state, &new_email(), &flooder).await.status,
            StatusCode::OK
        );
    }
    // over its limit now: these are refused, and the victim's allowance is not touched by them
    for _ in 0..5 {
        assert_eq!(
            recover_from(&state, &victim.email, &flooder).await.status,
            StatusCode::TOO_MANY_REQUESTS
        );
    }
    let (counted,): (i64,) = sqlx::query_as(
        "select count(*) from public.rate_limit_log where identifier = $1 and endpoint = 'recover:email'",
    )
    .bind(&victim.email)
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(counted, 0);
    // the victim, from their own network, still gets all three of their reset emails
    for _ in 0..3 {
        assert_eq!(recover(&state, &victim.email).await.status, StatusCode::OK);
    }
    assert_eq!(emails_when(&admin, &victim.email, 3).await.len(), 3);

    // the same on sign-up: a network over its limit does not count against the address it names
    let (flooder, target) = (ip(), new_email());
    for _ in 0..10 {
        send(
            &state,
            "POST",
            "/functions/v1/public-signup",
            Some(&flooder),
            None,
            Some(signup_body(&new_email(), PASSWORD)),
        )
        .await;
    }
    for _ in 0..6 {
        let reply = send(
            &state,
            "POST",
            "/functions/v1/public-signup",
            Some(&flooder),
            None,
            Some(signup_body(&target, PASSWORD)),
        )
        .await;
        assert_eq!(reply.status, StatusCode::TOO_MANY_REQUESTS);
    }
    assert_eq!(sign_up(&state, &target, PASSWORD).await.status, StatusCode::OK);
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
        // not solved, even though it names this form
        (
            json!({ "success": false, "action": "signup" }),
            StatusCode::FORBIDDEN,
            "captcha_failed",
        ),
        // solved, but the answer does not say on which form
        (json!({ "success": true }), StatusCode::FORBIDDEN, "captcha_failed"),
        (
            json!({ "success": true, "action": "" }),
            StatusCode::FORBIDDEN,
            "captcha_failed",
        ),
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
            "select * from auth.redeem_one_time_token(sha256(convert_to($1, 'UTF8')), 'signup', null, null)",
            "select auth.exchange_code(sha256(convert_to($1, 'UTF8')), $1)",
            "select auth.issue_one_time_token($2, 'recovery', sha256(convert_to($1, 'UTF8')), interval '1 hour', null, null, null, repeat('a', 43))",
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
async fn the_sign_in_login_itself_changes_accounts_only_through_the_account_functions() {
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
        "insert into auth.one_time_tokens (user_id, purpose, token_hash, pending_password_hash, expires_at) \
         values ($2, 'signup', sha256(convert_to($1, 'UTF8')), $1, now() + interval '1 hour')",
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
        ("x<victim@example.test>", hash.as_str()),
        ("a,b@example.test", hash.as_str()),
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
    // a link is written only under the function's conditions
    let unconfirmed = Uuid::new_v4();
    sqlx::query("insert into auth.users (id, aud, role, email, created_at, updated_at) values ($1, 'authenticated', 'authenticated', $2, now(), now())")
        .bind(unconfirmed)
        .bind(new_email())
        .execute(&admin)
        .await
        .unwrap();
    let challenge = pkce().1;
    let issue = |user: Uuid,
                 purpose: &'static str,
                 lifetime: &'static str,
                 pending: Option<String>,
                 challenge: Option<String>| {
        let service = service.clone();
        async move {
            sqlx::query(
                    "select auth.issue_one_time_token($1, $2, sha256(convert_to($3, 'UTF8')), $4::text::interval, $5, null, null, $6)",
                )
                .bind(user)
                .bind(purpose)
                .bind(Uuid::new_v4().to_string())
                .bind(lifetime)
                .bind(pending)
                .bind(challenge)
                .execute(&service)
                .await
        }
    };
    let blocked = |column: &'static str| {
        let admin = admin.clone();
        async move {
            let account = common::account(&admin).await;
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "update auth.users set {column} where id = $1"
            )))
            .bind(account.id)
            .execute(&admin)
            .await
            .unwrap();
            account.id
        }
    };
    let banned = blocked("banned_until = now() + interval '1 day'").await;
    let deleted = blocked("deleted_at = now()").await;
    let sso = blocked("is_sso_user = true").await;
    let (h, c) = (Some(hash.clone()), Some(challenge.clone()));
    let cases = [
        (
            "a sign-up link with no password",
            unconfirmed,
            "signup",
            "1 hour",
            None,
            None,
        ),
        (
            "a sign-up link with a plain password",
            unconfirmed,
            "signup",
            "1 hour",
            Some(OTHER_PASSWORD.to_string()),
            None,
        ),
        (
            "a sign-up link with a challenge",
            unconfirmed,
            "signup",
            "1 hour",
            h.clone(),
            c.clone(),
        ),
        (
            "a sign-up link for a confirmed account",
            account.id,
            "signup",
            "1 hour",
            h.clone(),
            None,
        ),
        (
            "a recovery link that carries a password",
            account.id,
            "recovery",
            "1 hour",
            h.clone(),
            c.clone(),
        ),
        (
            "a recovery link with no challenge",
            account.id,
            "recovery",
            "1 hour",
            None,
            None,
        ),
        (
            "a recovery link with a malformed challenge",
            account.id,
            "recovery",
            "1 hour",
            None,
            Some("short".to_string()),
        ),
        (
            "a link that lasts a week",
            account.id,
            "recovery",
            "7 days",
            None,
            c.clone(),
        ),
        (
            "a link that has already expired",
            account.id,
            "recovery",
            "-1 hour",
            None,
            c.clone(),
        ),
        (
            "a code written directly",
            account.id,
            "code",
            "5 minutes",
            None,
            c.clone(),
        ),
        (
            "an unknown kind of link",
            account.id,
            "magiclink",
            "1 hour",
            None,
            c.clone(),
        ),
        (
            "a link for nobody",
            Uuid::new_v4(),
            "recovery",
            "1 hour",
            None,
            c.clone(),
        ),
        (
            "a link for a banned account",
            banned,
            "recovery",
            "1 hour",
            None,
            c.clone(),
        ),
        (
            "a link for a deleted account",
            deleted,
            "recovery",
            "1 hour",
            None,
            c.clone(),
        ),
        (
            "a link for a single-sign-on account",
            sso,
            "recovery",
            "1 hour",
            None,
            c.clone(),
        ),
    ];
    for (what, user, purpose, lifetime, pending, challenge) in cases {
        assert!(
            issue(user, purpose, lifetime, pending, challenge).await.is_err(),
            "{what}"
        );
    }
    assert!(issue(unconfirmed, "signup", "1 day", h, None).await.is_ok());
    assert!(issue(account.id, "recovery", "1 hour", None, c).await.is_ok());

    // A sign-up link stored without a browser mark, used by a browser that sends none: that is not "the same
    // browser", and its password is not put in place.
    let unmarked = Uuid::new_v4();
    sqlx::query("insert into auth.users (id, aud, role, email, created_at, updated_at) values ($1, 'authenticated', 'authenticated', $2, now(), now())")
        .bind(unmarked)
        .bind(new_email())
        .execute(&admin)
        .await
        .unwrap();
    sqlx::query("select auth.issue_one_time_token($1, 'signup', sha256(convert_to($2, 'UTF8')), interval '1 hour', $3, null, null, null)")
        .bind(unmarked)
        .bind(unmarked.to_string())
        .bind(&hash)
        .execute(&service)
        .await
        .unwrap();
    let redeemed: (Uuid, bool) = sqlx::query_as(
        "select account_id, has_password from auth.redeem_one_time_token(sha256(convert_to($1, 'UTF8')), 'signup', null, null)",
    )
    .bind(unmarked.to_string())
    .fetch_one(&service)
    .await
    .unwrap();
    assert_eq!(redeemed, (unmarked, false));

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
    for (name, expires) in [
        ("old", "now() - interval '2 days'"),
        ("recent", "now() - interval '1 hour'"),
        ("live", "now() + interval '1 hour'"),
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "insert into auth.one_time_tokens (user_id, purpose, token_hash, code_challenge, expires_at) \
             values ($1, 'recovery', sha256(convert_to($2, 'UTF8')), repeat('a', 43), {expires})"
        )))
        .bind(account.id)
        .bind(format!("{name}-{}", account.id))
        .execute(&admin)
        .await
        .unwrap();
    }
    protectorcare_api::signin::housekeeping(&state).await.unwrap();
    let mut left = Vec::new();
    for name in ["old", "recent", "live"] {
        let (there,): (bool,) = sqlx::query_as(
            "select exists (select 1 from auth.one_time_tokens where token_hash = sha256(convert_to($1, 'UTF8')))",
        )
        .bind(format!("{name}-{}", account.id))
        .fetch_one(&admin)
        .await
        .unwrap();
        if there {
            left.push(name);
        }
    }
    assert_eq!(left, ["recent", "live"]);
}
