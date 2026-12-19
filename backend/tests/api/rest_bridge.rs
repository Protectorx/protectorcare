//! The bridge to the data API, end to end: sign in through the service, then read and write tables through
//! `/rest/v1` exactly as the browser client does. Needs the `rest` container from `db/compose.yaml`.

use crate::common;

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
    for (name, token) in [
        ("another issuer", sign(&wrong_issuer, common::SECRET)),
        ("service role, live session", sign(&stronger, common::SECRET)),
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
async fn the_bridge_is_optional_and_fails_cleanly() {
    let state = state(2).await;
    // a header that would switch the data API to another schema is honoured only if that schema is exposed: it is not
    let (status, _, body) = send(
        &state,
        "GET",
        "/rest/v1/users?select=id",
        &[("accept-profile", "auth")],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_ACCEPTABLE, "{body}");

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

/// A stand-in for the data API that reports what reached it, to test what the bridge passes each way.
async fn echo_upstream() -> String {
    use axum::extract::Request;
    use axum::response::IntoResponse;
    async fn handler(req: Request) -> axum::response::Response {
        let path = req.uri().path().to_string();
        if path.ends_with("/big") {
            return vec![b'x'; protectorcare_api::rest::MAX_RESPONSE_BYTES + 1].into_response();
        }
        if path.ends_with("/redirect") {
            return (StatusCode::FOUND, [("location", "https://evil.example.test/")]).into_response();
        }
        if path.ends_with("/slow") {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
        let headers: serde_json::Map<String, Value> = req
            .headers()
            .iter()
            .map(|(k, v)| (k.to_string(), json!(v.to_str().unwrap_or(""))))
            .collect();
        let body = json!({ "path": req.uri().path(), "query": req.uri().query(), "headers": headers });
        (
            [
                ("content-type", "application/json"),
                ("content-range", "0-0/1"),
                ("location", "/somewhere"),
                ("set-cookie", "session=stolen"),
                ("x-internal", "secret"),
                ("server", "upstream"),
            ],
            body.to_string(),
        )
            .into_response()
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, axum::Router::new().fallback(handler))
            .await
            .unwrap()
    });
    format!("http://{address}/base")
}

#[tokio::test]
async fn only_known_headers_cross_the_bridge_in_either_direction() {
    let admin = admin().await;
    let mut config = common::config();
    config.postgrest_url = Some(echo_upstream().await);
    let state = common::state_with(config, 2).await;
    let (a, session) = live_session(&admin).await;
    let bearer = format!("Bearer {}", sign(&claims(a.id, session), common::SECRET));
    let sent = [
        ("authorization", bearer.as_str()),
        ("accept", "application/json"),
        ("prefer", "count=exact"),
        ("range", "0-9"),
        ("range-unit", "items"),
        ("accept-profile", "public"),
        ("content-profile", "public"),
        ("x-client-info", "supabase-js"),
        ("apikey", ANON_KEY),
        ("cookie", "a=b"),
        ("x-forwarded-for", "1.2.3.4"),
        ("x-forwarded-host", "evil.example.test"),
        ("forwarded", "for=1.2.3.4"),
        ("x-real-ip", "1.2.3.4"),
        ("origin", "https://evil.example.test"),
        ("referer", "https://evil.example.test/"),
        ("user-agent", "test-agent"),
        ("x-anything-else", "1"),
    ];
    let (status, response, seen) = send(
        &state,
        "POST",
        "/rest/v1/rpc/thing?select=id",
        &sent,
        Some(json!({ "a": 1 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{seen}");
    assert_eq!(
        (seen["path"].as_str(), seen["query"].as_str()),
        (Some("/base/rpc/thing"), Some("select=id"))
    );
    let got: std::collections::BTreeSet<&str> = seen["headers"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    // written out here, not read from the code under test: adding a header to the allowlist must be a deliberate
    // change in both places
    let expected: std::collections::BTreeSet<&str> = [
        "accept",
        "content-type",
        "prefer",
        "range",
        "range-unit",
        "accept-profile",
        "content-profile",
        "x-client-info",
        "authorization",
        "content-length",
        "host",
    ]
    .into_iter()
    .collect();
    assert_eq!(
        got, expected,
        "exactly the allowed request headers (plus the transport's own) reach the data API"
    );
    assert_eq!(seen["headers"]["authorization"], bearer);
    assert_ne!(seen["headers"]["host"], "evil.example.test");

    // back to the caller: the listed headers, nosniff, and nothing else from upstream
    for (name, value) in [("content-range", "0-0/1"), ("x-content-type-options", "nosniff")] {
        assert_eq!(response.get(name).and_then(|v| v.to_str().ok()), Some(value), "{name}");
    }
    for name in ["set-cookie", "x-internal", "server", "location"] {
        assert!(response.get(name).is_none(), "{name} must not pass back");
    }

    // nobody signed in: no token of any kind is passed on, whichever way the browser said so
    for bearer in [None, Some(format!("Bearer {ANON_KEY}"))] {
        let headers: Vec<(&str, &str)> = bearer
            .as_deref()
            .map(|b| vec![("authorization", b)])
            .unwrap_or_default();
        let (_, _, seen) = send(&state, "GET", "/rest/v1/profiles", &headers, None).await;
        assert!(seen["headers"].get("authorization").is_none(), "{bearer:?}");
        assert!(seen["headers"].get("apikey").is_none());
    }

    // a path cannot cut off its own query or leave the base, and the bare root is not served
    let (_, _, seen) = send(&state, "DELETE", "/rest/v1/profiles%23?id=eq.1", &[], None).await;
    assert_eq!(
        (seen["path"].as_str(), seen["query"].as_str()),
        (Some("/base/profiles%23"), Some("id=eq.1"))
    );
    for uri in [
        "/rest/v1/..%2Fadmin",
        "/rest/v1/a/..%2F..%2Fadmin",
        "/rest/v1/",
        "/rest/v1",
    ] {
        let (status, _, body) = send(&state, "GET", uri, &[], None).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}: {body}");
    }

    // a redirect from upstream is never passed back
    let (status, response, body) = send(&state, "GET", "/rest/v1/redirect", &[], None).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::BAD_GATEWAY, Some("upstream_unavailable"))
    );
    assert!(response.get("location").is_none());

    // a response over the size limit is cut off part-way, not passed through or held in memory whole
    let req = Request::builder().uri("/rest/v1/big").body(Body::empty()).unwrap();
    let res = protectorcare_api::app(state.clone()).oneshot(req).await.unwrap();
    let mut body = res.into_body();
    let (mut received, mut cut_off) = (0usize, false);
    while let Some(frame) = body.frame().await {
        match frame {
            Ok(frame) => received += frame.data_ref().map_or(0, |d| d.len()),
            Err(_) => {
                cut_off = true;
                break;
            }
        }
    }
    assert!(
        cut_off && received <= protectorcare_api::rest::MAX_RESPONSE_BYTES,
        "cut off: {cut_off}, received {received}"
    );
}

#[tokio::test]
async fn a_data_api_that_never_answers_is_given_up_on() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let mut held = Vec::new();
        loop {
            if let Ok((socket, _)) = listener.accept().await {
                held.push(socket); // accept, then say nothing
            }
        }
    });
    let mut config = common::config();
    config.postgrest_url = Some(format!("http://{address}"));
    config.postgrest_timeout_seconds = 1;
    let state = common::state_with(config, 1).await;
    let started = std::time::Instant::now();
    let (status, body) = call(&state, "GET", "/rest/v1/profiles?select=id", None, None).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::BAD_GATEWAY, Some("upstream_unavailable"))
    );
    assert!(
        started.elapsed() < std::time::Duration::from_secs(5),
        "gave up after {:?}",
        started.elapsed()
    );
}

/// Straight at the data API, as something that got round the bridge would be.
async fn direct(token: Option<&str>, path: &str) -> (u16, String) {
    let base = std::env::var("POSTGREST_URL").unwrap_or_else(|_| "http://127.0.0.1:55433".into());
    let mut req = reqwest::Client::new().get(format!("{base}{path}"));
    if let Some(token) = token {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    let res = req.send().await.unwrap();
    (res.status().as_u16(), res.text().await.unwrap())
}

#[tokio::test]
async fn the_data_api_defends_itself_without_the_bridge() {
    let (state, admin) = (state(2).await, admin().await);
    let (a, session) = live_session(&admin).await;
    let (b, _) = live_session(&admin).await;
    let good = sign(&claims(a.id, session), common::SECRET);
    let (status, body) = direct(Some(&good), &format!("/profiles?select=id&id=in.({},{})", a.id, b.id)).await;
    assert_eq!(
        (status, body.as_str()),
        (200, format!("[{{\"id\":\"{}\"}}]", a.id).as_str()),
        "control: a live session reads its own row only"
    );

    // a token forged with the signing secret that names a stronger role: the data API's login cannot become it,
    // and the bridge refuses it before that
    for role in [
        "service_role",
        "supabase_auth_admin",
        "authenticator",
        "rest_authenticator",
        "postgres",
    ] {
        let mut forged = claims(a.id, session);
        forged["role"] = json!(role);
        let token = sign(&forged, common::SECRET);
        let (status, body) = direct(Some(&token), "/profiles?select=id").await;
        assert!(status >= 400, "{role} straight at the data API: {status} {body}");
        assert!(
            !body.contains(&b.id.to_string()),
            "{role}: another user's row came back"
        );
        let (status, body) = call(&state, "GET", "/rest/v1/profiles?select=id", Some(&token), None).await;
        assert_eq!(
            (status, body["error_code"].as_str()),
            (StatusCode::UNAUTHORIZED, Some("bad_jwt")),
            "{role} at the bridge"
        );
    }
    // no role claim at all, or anon while still naming a user
    let mut no_role = claims(a.id, session);
    no_role.as_object_mut().unwrap().remove("role");
    let mut anon_with_user = claims(a.id, session);
    anon_with_user["role"] = json!("anon");
    for (name, forged) in [("no role", no_role), ("anon naming a user", anon_with_user)] {
        let token = sign(&forged, common::SECRET);
        let (status, body) = direct(Some(&token), "/profiles?select=id").await;
        assert!(status >= 400, "{name} straight at the data API: {status} {body}");
        assert_eq!(
            call(&state, "GET", "/rest/v1/profiles?select=id", Some(&token), None)
                .await
                .0,
            StatusCode::UNAUTHORIZED,
            "{name}"
        );
    }

    // a session that has ended is refused by the data API itself, not only by the bridge
    for change in [
        "update auth.sessions set ended_at = now() where id = $1",
        "update auth.users set banned_until = now() + interval '1 hour' where id = (select user_id from auth.sessions where id = $1)",
    ] {
        let (c, session) = live_session(&admin).await;
        let token = sign(&claims(c.id, session), common::SECRET);
        assert_eq!(direct(Some(&token), "/profiles?select=id").await.0, 200);
        sqlx::query(change).bind(session).execute(&admin).await.unwrap();
        let (status, body) = direct(Some(&token), "/profiles?select=id").await;
        assert_eq!(status, 403, "{change}: {body}");
        let (status, body) = call(&state, "GET", "/rest/v1/profiles?select=id", Some(&token), None).await;
        assert_eq!(
            (status, body["error_code"].as_str()),
            (StatusCode::FORBIDDEN, Some("session_not_found")),
            "{change}"
        );
    }

    // it does not describe the schema to anyone
    for token in [None, Some(good.as_str())] {
        let (status, body) = direct(token, "/").await;
        assert!(
            status != 200 || !body.contains("\"paths\""),
            "the schema description is off: {status}"
        );
    }
    // and its login is not one that can bypass row-level security or become one that can
    let (can_bypass, memberships): (bool, Vec<String>) = sqlx::query_as(
        "select r.rolbypassrls or r.rolsuper, \
                array(select m.rolname::text from pg_auth_members am join pg_roles m on m.oid = am.roleid where am.member = r.oid order by 1) \
           from pg_roles r where r.rolname = 'rest_authenticator'",
    )
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(
        (can_bypass, memberships),
        (false, vec!["anon".to_string(), "authenticated".to_string()])
    );
}

#[tokio::test]
async fn signed_out_traffic_cannot_use_up_what_signed_in_users_need() {
    let admin = admin().await;
    let mut config = common::config();
    config.postgrest_url = Some(echo_upstream().await);
    let state = common::state_with(config, 4).await;
    let (a, session) = live_session(&admin).await;
    let bearer = format!("Bearer {}", sign(&claims(a.id, session), common::SECRET));

    // more slow anonymous requests than the anonymous allowance
    assert_eq!(
        (
            protectorcare_api::rest::MAX_IN_FLIGHT_ANON,
            protectorcare_api::rest::MAX_IN_FLIGHT_SIGNED_IN
        ),
        (16, 96)
    );
    let flood = protectorcare_api::rest::MAX_IN_FLIGHT_ANON + 6;
    let mut tasks = Vec::new();
    for _ in 0..flood {
        let state = state.clone();
        tasks.push(tokio::spawn(async move {
            call(&state, "GET", "/rest/v1/slow", None, None).await.0
        }));
    }
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;

    // while they hang, a signed-in request goes straight through
    let started = std::time::Instant::now();
    let (status, _, _) = send(
        &state,
        "GET",
        "/rest/v1/profiles",
        &[("authorization", bearer.as_str())],
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        started.elapsed() < std::time::Duration::from_secs(2),
        "signed-in request waited {:?}",
        started.elapsed()
    );

    // the anonymous allowance was served; the excess waited briefly and was asked to retry
    let (mut served, mut turned_away) = (0, 0);
    for task in tasks {
        match task.await.unwrap() {
            StatusCode::OK => served += 1,
            StatusCode::SERVICE_UNAVAILABLE => turned_away += 1,
            other => panic!("unexpected {other}"),
        }
    }
    assert_eq!((served, turned_away), (protectorcare_api::rest::MAX_IN_FLIGHT_ANON, 6));
    // and the places come back once the responses are done
    assert_eq!(
        call(&state, "GET", "/rest/v1/profiles", None, None).await.0,
        StatusCode::OK
    );
}

#[tokio::test]
async fn the_data_api_refuses_a_request_whose_role_and_claims_disagree() {
    let admin = admin().await;
    let (a, session) = live_session(&admin).await;
    // `is_valid_abn` is callable when signed out, so only the pre-request check can refuse these
    let ok = direct(None, "/rpc/is_valid_abn?_abn=51824753556").await;
    assert_eq!(ok.0, 200, "control, signed out: {}", ok.1);
    let ok = direct(
        Some(&sign(&claims(a.id, session), common::SECRET)),
        "/rpc/is_valid_abn?_abn=51824753556",
    )
    .await;
    assert_eq!(ok.0, 200, "control, signed in: {}", ok.1);

    let mut anon_naming_a_user = claims(a.id, session);
    anon_naming_a_user["role"] = json!("anon");
    let mut no_role = claims(a.id, session);
    no_role.as_object_mut().unwrap().remove("role");
    let mut not_a_uuid = claims(a.id, session);
    not_a_uuid["session_id"] = json!("not-a-uuid");
    let cases = [
        ("anon naming a user", anon_naming_a_user),
        ("no role but a user", no_role),
        ("session id not a uuid", not_a_uuid),
    ];
    for (name, forged) in cases {
        let (status, body) = direct(
            Some(&sign(&forged, common::SECRET)),
            "/rpc/is_valid_abn?_abn=51824753556",
        )
        .await;
        assert_eq!(status, 401, "{name}: {body}");
        assert!(body.contains("bad_jwt"), "{name}: {body}");
    }

    // the time limit each role gets on this path, asked of the function itself as the data API calls it
    let cases = [
        ("anon", String::new(), "3s"),
        ("authenticated", claims(a.id, session).to_string(), "8s"),
    ];
    for (role, claims_json, expected) in cases {
        let mut tx = admin.begin().await.unwrap();
        sqlx::query("select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)")
            .bind(role)
            .bind(claims_json)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("select auth.rest_pre_request()")
            .execute(&mut *tx)
            .await
            .unwrap();
        let (timeout,): (String,) = sqlx::query_as("select current_setting('statement_timeout')")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        assert_eq!(timeout, expected, "{role}");
    }
    // a role the function was never meant to run for is refused, whatever the claims say
    let mut tx = admin.begin().await.unwrap();
    sqlx::query("select set_config('request.jwt.claims', $1, true)")
        .bind(claims(a.id, session).to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let err = sqlx::query("select auth.rest_pre_request()")
        .execute(&mut *tx)
        .await
        .unwrap_err();
    assert_eq!(err.as_database_error().and_then(|e| e.code()).as_deref(), Some("PT401"));
}
