//! The bridge to the data API, end to end: sign in through the service, then read and write tables through
//! `/rest/v1` exactly as the browser client does. Needs the `rest` container from `db/compose.yaml`.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::{ANON_KEY, PASSWORD, account, admin, call, claims, live_session, sign, state};
use http_body_util::BodyExt;
use protectorcare_api::AppState;
use serde_json::{Value, json};
use tower::ServiceExt;

async fn sign_in(state: &AppState, email: &str) -> Value {
    let body = json!({ "email": email, "password": PASSWORD });
    let (status, session) = call(state, "POST", "/auth/v1/token?grant_type=password", None, Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{session}");
    session
}

fn access(session: &Value) -> String {
    session["access_token"].as_str().unwrap().to_string()
}

/// A request with extra headers, returning status, the named response headers and the JSON body.
async fn send(
    state: &AppState,
    method: &str,
    uri: &str,
    headers: &[(&str, &str)],
    body: Option<Value>,
) -> (StatusCode, axum::http::HeaderMap, Value) {
    let mut req = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        req = req.header(*name, *value);
    }
    let body = match body {
        Some(json) => {
            req = req.header("content-type", "application/json");
            Body::from(json.to_string())
        }
        None => Body::empty(),
    };
    let res = protectorcare_api::app(state.clone())
        .oneshot(req.body(body).unwrap())
        .await
        .unwrap();
    let (status, headers) = (res.status(), res.headers().clone());
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, headers, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn a_signed_in_user_reads_and_writes_through_row_level_security() {
    let (state, admin) = (state(2).await, admin().await);
    let (a, b) = (account(&admin).await, account(&admin).await);
    let token = access(&sign_in(&state, &a.email).await);

    // their own profile is there; another user's is not, whichever way it is asked for
    let (status, rows) = call(
        &state,
        "GET",
        &format!("/rest/v1/profiles?select=id,full_name&id=eq.{}", a.id),
        Some(&token),
        None,
    )
    .await;
    assert_eq!(
        (status, &rows),
        (StatusCode::OK, &json!([{ "id": a.id, "full_name": "Sign In Test" }]))
    );
    let (status, rows) = call(
        &state,
        "GET",
        &format!("/rest/v1/profiles?select=id&id=eq.{}", b.id),
        Some(&token),
        None,
    )
    .await;
    assert_eq!((status, &rows), (StatusCode::OK, &json!([])));
    let (_, rows) = call(&state, "GET", "/rest/v1/profiles?select=id", Some(&token), None).await;
    assert_eq!(
        rows,
        json!([{ "id": a.id }]),
        "an unfiltered read still returns only what the policies allow"
    );

    // an update of their own row works and returns it; an update aimed at someone else's changes nothing
    let bearer = format!("Bearer {token}");
    let headers = [("authorization", bearer.as_str()), ("prefer", "return=representation")];
    let (status, _, rows) = send(
        &state,
        "PATCH",
        &format!("/rest/v1/profiles?id=eq.{}", a.id),
        &headers,
        Some(json!({ "full_name": "Renamed" })),
    )
    .await;
    assert_eq!(
        (status, rows[0]["full_name"].as_str()),
        (StatusCode::OK, Some("Renamed"))
    );
    let (status, _, rows) = send(
        &state,
        "PATCH",
        &format!("/rest/v1/profiles?id=eq.{}", b.id),
        &headers,
        Some(json!({ "full_name": "Hijacked" })),
    )
    .await;
    assert_eq!((status, &rows), (StatusCode::OK, &json!([])));
    let (name,): (Option<String>,) = sqlx::query_as("select full_name from public.profiles where id = $1")
        .bind(b.id)
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(name.as_deref(), Some("Sign In Test"));

    // a database function runs as the caller
    let (status, value) = call(
        &state,
        "POST",
        "/rest/v1/rpc/get_user_tenant_id",
        Some(&token),
        Some(json!({ "_user_id": a.id })),
    )
    .await;
    assert_eq!(
        (status, &value),
        (StatusCode::OK, &Value::Null),
        "a login with no organisation has none"
    );

    // account tables are not part of the data API at all
    let (status, _) = call(&state, "GET", "/rest/v1/users?select=id", Some(&token), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn paging_headers_pass_through_both_ways() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let bearer = format!("Bearer {}", access(&sign_in(&state, &a.email).await));
    let headers = [
        ("authorization", bearer.as_str()),
        ("prefer", "count=exact"),
        ("range", "0-0"),
        ("range-unit", "items"),
    ];
    let (status, response, rows) = send(&state, "GET", "/rest/v1/profiles?select=id", &headers, None).await;
    assert!(
        status == StatusCode::OK || status == StatusCode::PARTIAL_CONTENT,
        "{status}"
    );
    assert_eq!(rows.as_array().map(Vec::len), Some(1));
    assert_eq!(
        response.get("content-range").and_then(|v| v.to_str().ok()),
        Some("0-0/1")
    );
    assert!(response.get("content-type").is_some());
    // a single object when the client asks for one
    let headers = [
        ("authorization", bearer.as_str()),
        ("accept", "application/vnd.pgrst.object+json"),
    ];
    let (status, _, row) = send(
        &state,
        "GET",
        &format!("/rest/v1/profiles?select=id&id=eq.{}", a.id),
        &headers,
        None,
    )
    .await;
    assert_eq!((status, &row), (StatusCode::OK, &json!({ "id": a.id })));
}

#[tokio::test]
async fn nobody_signed_in_is_anon_at_the_data_api() {
    let state = state(2).await;
    for bearer in [None, Some(ANON_KEY)] {
        // a table anon has no grant on is refused by the database
        let (status, body) = call(&state, "GET", "/rest/v1/profiles?select=id", bearer, None).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{bearer:?}: {body}");
        assert_eq!(body["code"], "42501");
    }
}

#[tokio::test]
async fn the_bridge_applies_the_same_token_and_session_checks() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let session = sign_in(&state, &a.email).await;
    let token = access(&session);
    assert_eq!(
        call(&state, "GET", "/rest/v1/profiles?select=id", Some(&token), None)
            .await
            .0,
        StatusCode::OK
    );

    // signed out: the same token is refused here before it ever reaches the data API
    assert_eq!(
        call(&state, "POST", "/auth/v1/logout", Some(&token), None).await.0,
        StatusCode::NO_CONTENT
    );
    let (status, body) = call(&state, "GET", "/rest/v1/profiles?select=id", Some(&token), None).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::FORBIDDEN, Some("session_not_found"))
    );
    let (status, body) = call(
        &state,
        "POST",
        "/rest/v1/rpc/get_user_tenant_id",
        Some(&token),
        Some(json!({ "_user_id": a.id })),
    )
    .await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::FORBIDDEN, Some("session_not_found"))
    );

    // tokens this service would not accept anywhere else are not passed on either
    let (b, live) = live_session(&admin).await;
    let mut wrong_issuer = claims(b.id, live);
    wrong_issuer["iss"] = json!("someone-else");
    let mut stronger = claims(b.id, live);
    stronger["role"] = json!("service_role");
    stronger.as_object_mut().unwrap().remove("session_id");
    for (name, token) in [
        ("another issuer", sign(&wrong_issuer, common::SECRET)),
        ("service role with no session", sign(&stronger, common::SECRET)),
        ("garbage", "abc".to_string()),
    ] {
        let (status, body) = call(&state, "GET", "/rest/v1/profiles?select=id", Some(&token), None).await;
        assert_eq!(
            (status, body["error_code"].as_str()),
            (StatusCode::UNAUTHORIZED, Some("bad_jwt")),
            "{name}"
        );
    }
}

#[tokio::test]
async fn only_known_headers_reach_the_data_api_and_it_is_optional() {
    let (state, admin) = (state(2).await, admin().await);
    let a = account(&admin).await;
    let bearer = format!("Bearer {}", access(&sign_in(&state, &a.email).await));
    // a header that would switch the data API to another schema is honoured only if that schema is exposed: it is not
    let headers = [("authorization", bearer.as_str()), ("accept-profile", "auth")];
    let (status, _, body) = send(&state, "GET", "/rest/v1/users?select=id", &headers, None).await;
    assert_eq!(status, StatusCode::NOT_ACCEPTABLE, "{body}");
    // hop-by-hop and spoofing headers are dropped: the request still succeeds as the caller
    let headers = [
        ("authorization", bearer.as_str()),
        ("x-forwarded-for", "1.2.3.4"),
        ("host", "evil.example.test"),
        ("cookie", "a=b"),
    ];
    let (status, _, rows) = send(&state, "GET", "/rest/v1/profiles?select=id", &headers, None).await;
    assert_eq!((status, &rows), (StatusCode::OK, &json!([{ "id": a.id }])));

    // with no data API configured the path does not exist
    let mut config = common::config();
    config.postgrest_url = None;
    let without = common::state_with(config, 1).await;
    let (status, body) = call(&without, "GET", "/rest/v1/profiles?select=id", None, None).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::NOT_FOUND, Some("not_found"))
    );
    // and an unreachable one is a clean 502, not a hang or a 500
    let mut config = common::config();
    config.postgrest_url = Some("http://127.0.0.1:9".into());
    let down = common::state_with(config, 1).await;
    let (status, body) = call(&down, "GET", "/rest/v1/profiles?select=id", None, None).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::BAD_GATEWAY, Some("upstream_unavailable"))
    );
}
