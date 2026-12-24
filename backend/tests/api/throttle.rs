//! The request limits (`throttle`), end to end through the app: by network for callers with no user token, by user
//! (and loosely by network) for signed-in callers, apart for sign-in, token refresh, the worker app and the partner
//! API, with 429 (503 for a token refresh) and Retry-After.

use crate::common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::*;
use protectorcare_api::throttle::{Limits, Rate};
use protectorcare_api::{AppState, app};
use tower::ServiceExt;
use uuid::Uuid;

const IP_HEADER: &str = "x-test-client-ip";
const SMALL: Rate = Rate { burst: 3, per_minute: 1 };

async fn world(limits: Option<Limits>) -> AppState {
    let mut c = config();
    c.client_ip_header = Some(IP_HEADER.into());
    c.request_limits = limits;
    state_with(c, 2).await
}

fn small() -> Limits {
    Limits {
        sign_in: SMALL,
        sign_out: SMALL,
        token_refresh: SMALL,
        worker_app: SMALL,
        integration: SMALL,
        anon: SMALL,
        user: SMALL,
        user_network: Rate { burst: 5, per_minute: 1 },
    }
}

/// A fresh network address for each test, so tests do not share buckets.
fn ip() -> String {
    let b = Uuid::new_v4().as_bytes().to_owned();
    format!("10.{}.{}.{}", b[0], b[1], b[2])
}

async fn hit(state: &AppState, method: &str, path: &str, ip: &str, token: Option<&str>) -> (StatusCode, Option<String>, String) {
    let mut req = Request::builder().method(method).uri(path).header(IP_HEADER, ip);
    if let Some(t) = token {
        req = req.header("authorization", format!("Bearer {t}"));
    }
    if method == "OPTIONS" {
        req = req.header("origin", "https://app.example.test").header("access-control-request-method", "GET");
    } else {
        req = req.header("origin", "https://app.example.test");
    }
    let res = app(state.clone()).oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
    let status = res.status();
    let retry = res.headers().get("retry-after").map(|v| v.to_str().unwrap().to_string());
    let body = http_body_util::BodyExt::collect(res.into_body()).await.unwrap().to_bytes();
    (status, retry, String::from_utf8_lossy(&body).into_owned())
}

async fn statuses(state: &AppState, method: &str, path: &str, ip: &str, token: Option<&str>, n: usize) -> Vec<u16> {
    let mut out = Vec::new();
    for _ in 0..n {
        out.push(hit(state, method, path, ip, token).await.0.as_u16());
    }
    out
}

fn token_for(user: Uuid) -> String {
    sign(&claims(user, Uuid::new_v4()), SECRET)
}

#[tokio::test]
async fn an_anonymous_network_gets_its_burst_then_429_with_retry_after() {
    let s = world(Some(small())).await;
    let a = ip();
    assert_eq!(statuses(&s, "GET", "/no-such-page", &a, None, 3).await, [404, 404, 404]);
    let (status, retry, body) = hit(&s, "GET", "/no-such-page", &a, None).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(retry.as_deref(), Some("60"));
    assert!(body.contains("over_request_rate_limit"), "{body}");
    // another network is not affected
    assert_eq!(hit(&s, "GET", "/no-such-page", &ip(), None).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_refusal_carries_the_cors_headers_so_the_browser_can_read_it() {
    let s = world(Some(small())).await;
    let a = ip();
    statuses(&s, "GET", "/no-such-page", &a, None, 3).await;
    let req = Request::builder()
        .uri("/no-such-page")
        .header(IP_HEADER, &a)
        .header("origin", "https://app.example.test")
        .body(Body::empty())
        .unwrap();
    let res = app(s.clone()).oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(res.headers().get("access-control-allow-origin").unwrap(), "https://app.example.test");
    // and browser code may read when to try again
    let exposed = res.headers().get("access-control-expose-headers").unwrap().to_str().unwrap().to_ascii_lowercase();
    assert!(exposed.contains("retry-after"), "{exposed}");
}

#[tokio::test]
async fn each_signed_in_user_has_a_bucket_of_their_own_wherever_they_are() {
    let s = world(Some(small())).await;
    let office = ip();
    let (alice, bob) = (token_for(Uuid::new_v4()), token_for(Uuid::new_v4()));
    assert_eq!(statuses(&s, "GET", "/no-such-page", &office, Some(&alice), 3).await, [404, 404, 404]);
    assert_eq!(hit(&s, "GET", "/no-such-page", &office, Some(&alice)).await.0, StatusCode::TOO_MANY_REQUESTS);
    // a colleague behind the same address still has theirs
    assert_eq!(hit(&s, "GET", "/no-such-page", &office, Some(&bob)).await.0, StatusCode::NOT_FOUND);
    // and the same user from another network is still the same, empty, bucket
    assert_eq!(hit(&s, "GET", "/no-such-page", &ip(), Some(&alice)).await.0, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn one_network_of_signed_in_users_is_limited_too_more_loosely() {
    let s = world(Some(small())).await;
    let office = ip();
    // five requests from five different users: the network's burst of 5
    for _ in 0..5 {
        assert_eq!(hit(&s, "GET", "/no-such-page", &office, Some(&token_for(Uuid::new_v4()))).await.0, StatusCode::NOT_FOUND);
    }
    assert_eq!(hit(&s, "GET", "/no-such-page", &office, Some(&token_for(Uuid::new_v4()))).await.0, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn a_forged_token_spends_the_network_s_allowance_not_the_user_s() {
    let s = world(Some(small())).await;
    let user = Uuid::new_v4();
    let forged = sign(&claims(user, Uuid::new_v4()), "not-the-secret-not-the-secret-not-the-0");
    let a = ip();
    // counted as anonymous on that network (and the route refuses the token)
    assert_eq!(statuses(&s, "GET", "/v1/whoami", &a, Some(&forged), 3).await, [401, 401, 401]);
    assert_eq!(hit(&s, "GET", "/v1/whoami", &a, Some(&forged)).await.0, StatusCode::TOO_MANY_REQUESTS);
    // the real user's bucket was not touched
    assert_eq!(hit(&s, "GET", "/no-such-page", &ip(), Some(&token_for(user))).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn sign_in_and_the_worker_app_are_counted_apart() {
    let s = world(Some(small())).await;
    let a = ip();
    // the anonymous bucket is used up
    statuses(&s, "GET", "/no-such-page", &a, None, 3).await;
    assert_eq!(hit(&s, "GET", "/no-such-page", &a, None).await.0, StatusCode::TOO_MANY_REQUESTS);
    // sign-in has its own bucket on that network, signed in or not, and is limited in turn
    let tok = token_for(Uuid::new_v4());
    let signin = statuses(&s, "POST", "/auth/v1/token?grant_type=password", &a, Some(&tok), 3).await;
    assert!(signin.iter().all(|c| *c != 429), "{signin:?}");
    assert_eq!(hit(&s, "POST", "/auth/v1/token?grant_type=password", &a, None).await.0, StatusCode::TOO_MANY_REQUESTS);
    // the worker app's calls too, its functions as well as its database calls
    let worker = statuses(&s, "POST", "/rest/v1/rpc/worker_mobile_get_today_shifts", &a, None, 2).await;
    assert!(worker.iter().all(|c| *c != 429), "{worker:?}");
    let pin = hit(&s, "POST", "/functions/v1/worker-mobile-pin-verify", &a, None).await.0;
    assert_ne!(pin, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(hit(&s, "POST", "/functions/v1/worker-mobile-setup/set-pin", &a, None).await.0, StatusCode::TOO_MANY_REQUESTS);
    // and the public API for partner systems
    let api = statuses(&s, "GET", "/functions/v1/public-api/v1/health", &a, None, 3).await;
    assert!(api.iter().all(|c| *c != 429), "{api:?}");
    assert_eq!(hit(&s, "GET", "/functions/v1/public-api/v1/health", &a, None).await.0, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn a_sign_out_is_not_refused_because_the_user_or_their_office_was_busy() {
    let s = world(Some(small())).await;
    let office = ip();
    let alice = token_for(Uuid::new_v4());
    // alice's own allowance used up by her other tabs, and the office's by everyone else
    statuses(&s, "GET", "/no-such-page", &office, Some(&alice), 3).await;
    assert_eq!(hit(&s, "GET", "/no-such-page", &office, Some(&alice)).await.0, StatusCode::TOO_MANY_REQUESTS);
    for _ in 0..5 {
        hit(&s, "GET", "/no-such-page", &office, Some(&token_for(Uuid::new_v4()))).await;
    }
    assert_eq!(hit(&s, "GET", "/no-such-page", &office, Some(&token_for(Uuid::new_v4()))).await.0, StatusCode::TOO_MANY_REQUESTS);
    // her sign-out still reaches the route (supabase-js keeps a session whose sign-out is refused)
    let out = statuses(&s, "POST", "/auth/v1/logout", &office, Some(&alice), 3).await;
    assert!(out.iter().all(|c| *c != 429), "{out:?}");
    // only her own sign-outs use up her sign-out allowance
    assert_eq!(hit(&s, "POST", "/auth/v1/logout", &office, Some(&alice)).await.0, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn amazon_ses_events_are_not_counted_with_anonymous_visitors() {
    let s = world(Some(small())).await;
    let a = ip();
    statuses(&s, "GET", "/no-such-page", &a, None, 3).await;
    assert_eq!(hit(&s, "GET", "/no-such-page", &a, None).await.0, StatusCode::TOO_MANY_REQUESTS);
    assert_ne!(hit(&s, "POST", "/functions/v1/ses-sns-events", &a, None).await.0, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn junk_sign_ins_on_a_network_do_not_stop_its_token_refreshes() {
    let s = world(Some(small())).await;
    let a = ip();
    // someone on the network uses up its sign-in allowance with junk
    statuses(&s, "POST", "/auth/v1/token", &a, None, 3).await;
    assert_eq!(hit(&s, "POST", "/auth/v1/token?grant_type=password", &a, None).await.0, StatusCode::TOO_MANY_REQUESTS);
    // the browsers there still refresh their tokens (the route answers; the limiter does not refuse)
    let refresh = statuses(&s, "POST", "/auth/v1/token?grant_type=refresh_token", &a, None, 3).await;
    assert!(refresh.iter().all(|c| *c != 429 && *c != 503), "{refresh:?}");
    // past the refresh allowance: 503 with Retry-After, which supabase-js retries keeping its session (a 429 would
    // sign the user out)
    let (status, retry, body) = hit(&s, "POST", "/auth/v1/token?grant_type=refresh_token", &a, None).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(retry.as_deref(), Some("60"));
    assert!(body.contains("over_request_rate_limit"), "{body}");
}

#[tokio::test]
async fn an_ipv6_holder_of_many_64s_shares_the_allowance_of_its_56_and_48() {
    let s = world(Some(small())).await;
    let b = Uuid::new_v4().as_bytes().to_owned();
    // a fresh /48 for this test; /64s 1 to 3 in its first /56, /64 0x101 in the next /56
    let net48 = format!("2001:db8:{:x}", u16::from_be_bytes([b[0], b[1]]));
    let at = |sixty_four: &str| format!("{net48}:{sixty_four}::1");
    assert_eq!(statuses(&s, "GET", "/no-such-page", &at("1"), None, 3).await, [404, 404, 404]);
    assert_eq!(hit(&s, "GET", "/no-such-page", &at("1"), None).await.0, StatusCode::TOO_MANY_REQUESTS);
    // the /56 allows twice a /64's burst: three more from a second /64, then nothing from a third
    assert_eq!(statuses(&s, "GET", "/no-such-page", &at("2"), None, 3).await, [404, 404, 404]);
    assert_eq!(hit(&s, "GET", "/no-such-page", &at("3"), None).await.0, StatusCode::TOO_MANY_REQUESTS);
    // another /56 of the same /48 still has room (the /48 allows eight times)
    assert_eq!(hit(&s, "GET", "/no-such-page", &at("101"), None).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_token_too_long_to_check_is_counted_as_anonymous() {
    let s = world(Some(small())).await;
    let user = Uuid::new_v4();
    let mut c = claims(user, Uuid::new_v4());
    c["pad"] = serde_json::Value::String("x".repeat(protectorcare_api::throttle::MAX_TOKEN_BYTES));
    let long = sign(&c, SECRET);
    let a = ip();
    // three requests with it use up the network's anonymous allowance, not the user's
    statuses(&s, "GET", "/no-such-page", &a, Some(&long), 3).await;
    assert_eq!(hit(&s, "GET", "/no-such-page", &a, None).await.0, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(statuses(&s, "GET", "/no-such-page", &ip(), Some(&token_for(user)), 3).await, [404, 404, 404]);
}

#[tokio::test]
async fn preflights_answered_by_cors_and_the_health_check_are_never_counted() {
    let s = world(Some(small())).await;
    let a = ip();
    let pre = statuses(&s, "OPTIONS", "/rest/v1/clients", &a, None, 10).await;
    assert!(pre.iter().all(|c| *c != 429), "{pre:?}");
    let health = statuses(&s, "GET", "/health", &a, None, 10).await;
    assert!(health.iter().all(|c| *c == 200), "{health:?}");
    // and they did not spend the network's allowance
    assert_eq!(statuses(&s, "GET", "/no-such-page", &a, None, 3).await, [404, 404, 404]);
}

#[tokio::test]
async fn with_the_limits_off_nothing_is_refused() {
    let s = world(None).await;
    let a = ip();
    let all = statuses(&s, "GET", "/no-such-page", &a, None, 50).await;
    assert!(all.iter().all(|c| *c == 404), "{all:?}");
}

#[tokio::test]
async fn the_defaults_are_on_and_allow_a_page_load() {
    // what a deployment gets: a signed-in page load of 100 requests passes
    let s = world(Some(Limits::default())).await;
    let tok = token_for(Uuid::new_v4());
    let a = ip();
    let all = statuses(&s, "GET", "/no-such-page", &a, Some(&tok), 100).await;
    assert!(all.iter().all(|c| *c == 404), "{all:?}");
    // and an anonymous scraper is stopped after its burst of 60 (one more a second refills: 80 in well under
    // 20 seconds leaves some refused)
    let anon = statuses(&s, "GET", "/no-such-page", &ip(), None, 80).await;
    assert!(anon.iter().take(60).all(|c| *c == 404), "{anon:?}");
    assert!(anon.contains(&429), "{anon:?}");
}
