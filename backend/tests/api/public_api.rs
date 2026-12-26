//! `public-api`: the API integrations call, end to end.

use crate::common;

use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

const IP_HEADER: &str = "x-test-client-ip";
const SECRET_TEXT: &str = "a-client-secret-for-tests";
const ALL_SCOPES: [&str; 5] = [
    "provider:read",
    "roster:read",
    "claims:read",
    "participants:read",
    "bookings:write",
];

struct World {
    state: AppState,
    admin: PgPool,
    ip: String,
}

struct Integration {
    tenant: Uuid,
    client_id: String,
    api_client: Uuid,
}

struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    body: Value,
}

async fn world() -> World {
    let mut config = config();
    config.client_ip_header = Some(IP_HEADER.into());
    let b = Uuid::new_v4().as_bytes().to_owned();
    World {
        state: state_with(config, 4).await,
        admin: admin().await,
        ip: format!("10.{}.{}.{}", b[0], b[1], b[2]),
    }
}

impl World {
    async fn request(
        &self,
        method: &str,
        path: &str,
        token: Option<&str>,
        headers: &[(&str, &str)],
        body: Option<Value>,
    ) -> Answer {
        let mut req = Request::builder()
            .method(method)
            .uri(format!("/functions/v1/public-api{path}"))
            .header(IP_HEADER, &self.ip);
        if let Some(token) = token {
            req = req.header("authorization", format!("Bearer {token}"));
        }
        for (k, v) in headers {
            req = req.header(*k, *v);
        }
        let body = match body {
            Some(b) => {
                req = req.header("content-type", "application/json");
                Body::from(b.to_string())
            }
            None => Body::empty(),
        };
        let res = app(self.state.clone()).oneshot(req.body(body).unwrap()).await.unwrap();
        let (status, headers) = (res.status(), res.headers().clone());
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        Answer {
            status,
            headers,
            body: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        }
    }

    async fn get(&self, path: &str, token: &str) -> Answer {
        self.request("GET", path, Some(token), &[], None).await
    }

    /// An organisation with an API client holding `scopes`.
    async fn integration(&self, scopes: &[&str], sandbox: bool) -> Integration {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Harbour Care', $2)")
            .bind(tenant)
            .bind(format!("api-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        let client_id = format!("pc_{}", Uuid::new_v4().simple());
        let api_client: Uuid = sqlx::query_scalar(
            "insert into public.api_clients (tenant_id, name, client_id, secret_hash, scopes, is_sandbox) \
             values ($1, 'Test integration', $2, crypt($3, gen_salt('bf', 4)), $4, $5) returning id",
        )
        .bind(tenant)
        .bind(&client_id)
        .bind(SECRET_TEXT)
        .bind(scopes)
        .bind(sandbox)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        Integration {
            tenant,
            client_id,
            api_client,
        }
    }

    async fn token(&self, i: &Integration) -> String {
        let a = self
            .request(
                "POST",
                "/v1/oauth/token",
                None,
                &[],
                Some(json!({ "client_id": i.client_id, "client_secret": SECRET_TEXT })),
            )
            .await;
        assert_eq!(a.status, StatusCode::OK, "{}", a.body);
        a.body["access_token"].as_str().unwrap().to_string()
    }

    async fn participant(&self, tenant: Uuid, name: &str) -> Uuid {
        sqlx::query_scalar("insert into public.clients (tenant_id, name) values ($1, $2) returning id")
            .bind(tenant)
            .bind(name)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    /// Rows inserted with the schema's triggers off (the gates on claims want a whole organisation set up).
    async fn raw(&self, sql: &str, binds: &[Uuid]) {
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
        for b in binds {
            q = q.bind(*b);
        }
        q.execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
    }

    async fn logged(&self, i: &Integration) -> Vec<(String, String, Option<i32>)> {
        sqlx::query_as("select method, path, status from public.api_request_log where api_client_id = $1 order by id")
            .bind(i.api_client)
            .fetch_all(&self.admin)
            .await
            .unwrap()
    }

    /// SEC6: the organisation's trial ended 40 days ago with no subscription, so it is expired: read-only, or, with
    /// `closed`, its 30-day read-only window (opened a day after the trial ended) ended 9 days ago.
    async fn lapse(&self, tenant: Uuid, closed: bool) {
        sqlx::query("update public.tenants set plan = 'professional', trial_ends_at = now() - interval '40 days' where id = $1")
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        if closed {
            sqlx::query(
                "insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at) \
                 values ($1, 'trial_ended', now() - interval '39 days', now() - interval '9 days')",
            )
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        }
        let expected = if closed { "closed" } else { "read_only" };
        assert_eq!(self.access(tenant).await, expected);
    }

    /// Renewed: a trial running again, and no window.
    async fn renew(&self, tenant: Uuid) {
        sqlx::query("delete from public.tenant_lapse_windows where tenant_id = $1")
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        sqlx::query("update public.tenants set trial_ends_at = now() + interval '30 days' where id = $1")
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        assert_eq!(self.access(tenant).await, "open");
    }

    async fn access(&self, tenant: Uuid) -> String {
        sqlx::query_scalar("select public.tenant_access_state($1)")
            .bind(tenant)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }
}

fn is_problem(a: &Answer, status: StatusCode, title: &str) {
    assert_eq!(
        (a.status, a.body["title"].as_str()),
        (status, Some(title)),
        "{}",
        a.body
    );
    assert_eq!(a.body["status"], status.as_u16());
    assert_eq!(a.headers.get("content-type").unwrap(), "application/problem+json");
}

// ---- tokens -------------------------------------------------------------------------------------------------------

#[tokio::test]
async fn a_client_gets_an_hour_long_token_for_its_scopes() {
    let w = world().await;
    let i = w.integration(&["roster:read", "claims:read"], true).await;
    let a = w
        .request(
            "POST",
            "/v1/oauth/token",
            None,
            &[],
            Some(json!({ "client_id": i.client_id, "client_secret": SECRET_TEXT })),
        )
        .await;
    assert_eq!(a.status, StatusCode::OK, "{}", a.body);
    assert!(a.body["access_token"].as_str().unwrap().starts_with("pat_"));
    assert_eq!(
        (
            &a.body["token_type"],
            &a.body["expires_in"],
            &a.body["scope"],
            &a.body["sandbox"]
        ),
        (
            &json!("Bearer"),
            &json!(3600),
            &json!("roster:read claims:read"),
            &json!(true)
        )
    );
    for body in [
        json!({ "client_id": i.client_id, "client_secret": "wrong" }),
        json!({ "client_id": "pc_nobody", "client_secret": SECRET_TEXT }),
    ] {
        let a = w.request("POST", "/v1/oauth/token", None, &[], Some(body)).await;
        is_problem(&a, StatusCode::UNAUTHORIZED, "invalid_client");
        assert_eq!(a.body["detail"], "client credentials were not accepted");
    }
    let a = w
        .request(
            "POST",
            "/v1/oauth/token",
            None,
            &[],
            Some(json!({ "client_id": i.client_id })),
        )
        .await;
    is_problem(&a, StatusCode::BAD_REQUEST, "invalid_request");

    // a revoked client gets no token, and its live tokens stop working
    let token = w.token(&i).await;
    sqlx::query("update public.api_clients set revoked_at = now() where id = $1")
        .bind(i.api_client)
        .execute(&w.admin)
        .await
        .unwrap();
    let a = w
        .request(
            "POST",
            "/v1/oauth/token",
            None,
            &[],
            Some(json!({ "client_id": i.client_id, "client_secret": SECRET_TEXT })),
        )
        .await;
    is_problem(&a, StatusCode::UNAUTHORIZED, "invalid_client");
    is_problem(
        &w.get("/v1/shifts", &token).await,
        StatusCode::UNAUTHORIZED,
        "unauthorized",
    );
}

#[tokio::test]
async fn the_token_endpoint_is_limited_per_network() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    sqlx::query("insert into public.rate_limit_log (identifier, endpoint) select $1, 'public-api:token' from generate_series(1, 30)")
        .bind(&w.ip)
        .execute(&w.admin)
        .await
        .unwrap();
    let a = w
        .request(
            "POST",
            "/v1/oauth/token",
            None,
            &[],
            Some(json!({ "client_id": i.client_id, "client_secret": SECRET_TEXT })),
        )
        .await;
    is_problem(&a, StatusCode::TOO_MANY_REQUESTS, "rate_limited");
    assert_eq!(a.headers.get("retry-after").unwrap(), "60");
}

#[tokio::test]
async fn every_other_route_needs_a_live_token_with_the_scope() {
    let w = world().await;
    let i = w.integration(&["roster:read"], false).await;
    let a = w.request("GET", "/v1/shifts", None, &[], None).await;
    is_problem(&a, StatusCode::UNAUTHORIZED, "unauthorized");
    for token in ["pat_guess", ANON_KEY] {
        is_problem(
            &w.get("/v1/shifts", token).await,
            StatusCode::UNAUTHORIZED,
            "unauthorized",
        );
    }
    let token = w.token(&i).await;
    assert_eq!(w.get("/v1/shifts", &token).await.status, StatusCode::OK);
    let a = w.get("/v1/claims", &token).await;
    is_problem(&a, StatusCode::FORBIDDEN, "insufficient_scope");
    assert_eq!(a.body["detail"], "this token lacks the claims:read scope");
    let a = w.get("/v1/nowhere", &token).await;
    is_problem(&a, StatusCode::NOT_FOUND, "not_found");
    assert!(
        a.body["detail"]
            .as_str()
            .unwrap()
            .starts_with("Known routes: POST /v1/oauth/token")
    );
    // each request after the token check is logged with its outcome
    assert_eq!(
        w.logged(&i).await,
        vec![
            ("GET".into(), "/v1/shifts".into(), Some(200)),
            ("GET".into(), "/v1/claims".into(), Some(403)),
            ("GET".into(), "/v1/nowhere".into(), Some(404)),
        ]
    );
    // an expired token
    sqlx::query(
        "update public.api_access_tokens set expires_at = now() - interval '1 second' where api_client_id = $1",
    )
    .bind(i.api_client)
    .execute(&w.admin)
    .await
    .unwrap();
    is_problem(
        &w.get("/v1/shifts", &token).await,
        StatusCode::UNAUTHORIZED,
        "unauthorized",
    );
}

#[tokio::test]
async fn sixty_requests_a_minute_per_client() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    sqlx::query(
        "insert into public.api_request_log (api_client_id, tenant_id, method, path, status) \
         select $1, $2, 'GET', '/v1/shifts', 200 from generate_series(1, 58)",
    )
    .bind(i.api_client)
    .bind(i.tenant)
    .execute(&w.admin)
    .await
    .unwrap();
    // the last two places, asked for together with a third: exactly two are served
    let (a, b, c) = tokio::join!(
        w.get("/v1/shifts", &token),
        w.get("/v1/shifts", &token),
        w.get("/v1/shifts", &token)
    );
    let mut statuses = vec![a.status, b.status, c.status];
    statuses.sort();
    assert_eq!(
        statuses,
        [StatusCode::OK, StatusCode::OK, StatusCode::TOO_MANY_REQUESTS]
    );
    let limited = [a, b, c]
        .into_iter()
        .find(|x| x.status == StatusCode::TOO_MANY_REQUESTS)
        .unwrap();
    is_problem(&limited, StatusCode::TOO_MANY_REQUESTS, "rate_limited");
    assert_eq!(limited.headers.get("retry-after").unwrap(), "60");
}

// ---- reads --------------------------------------------------------------------------------------------------------

#[tokio::test]
async fn the_provider_shows_verified_credentials_only_when_verified() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    let a = w.get("/v1/provider", &token).await;
    assert_eq!(a.status, StatusCode::OK);
    assert_eq!(
        a.body,
        json!({ "business_name": "Harbour Care", "ndis_registration_number": null, "abn": null,
                "registration_status": "unregistered", "registration_verified": false,
                "credential_display": "Harbour Care is not showing verified NDIS registration credentials." })
    );
    // registered, with its number, but not yet verified by us: not shown as verified
    w.raw(
        "insert into public.tenant_registrations (tenant_id, program, status, registration_number) values ($1, 'ndis', 'registered', '4050012345')",
        &[i.tenant],
    )
    .await;
    sqlx::query("update public.tenants set abn = '51824753556' where id = $1")
        .bind(i.tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    let a = w.get("/v1/provider", &token).await;
    assert_eq!(
        (
            &a.body["registration_status"],
            &a.body["registration_verified"],
            &a.body["ndis_registration_number"]
        ),
        (&json!("registered"), &json!(false), &json!("4050012345"))
    );
    assert_eq!(
        a.body["credential_display"],
        "Harbour Care is not showing verified NDIS registration credentials."
    );
    sqlx::query("update public.tenant_registrations set verified_at = now() where tenant_id = $1")
        .bind(i.tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    let a = w.get("/v1/provider", &token).await;
    assert_eq!(
        a.body["credential_display"],
        "Harbour Care is a registered NDIS provider (registration 4050012345)."
    );
    assert_eq!(
        (&a.body["registration_verified"], &a.body["abn"]),
        (&json!(true), &json!("51824753556"))
    );
}

/// Every item of a list, page by page.
async fn every_page(w: &World, path: &str, token: &str, limit: usize) -> Vec<Value> {
    let mut all = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..20 {
        let url = match &cursor {
            Some(c) => format!(
                "{path}?limit={limit}&cursor={}",
                url::form_urlencoded::byte_serialize(c.as_bytes()).collect::<String>()
            ),
            None => format!("{path}?limit={limit}"),
        };
        let a = w.get(&url, token).await;
        assert_eq!(a.status, StatusCode::OK, "{}", a.body);
        let data = a.body["data"].as_array().unwrap().clone();
        assert!(data.len() <= limit);
        all.extend(data);
        match a.body["next_cursor"].as_str() {
            Some(c) => cursor = Some(c.to_string()),
            None => return all,
        }
    }
    panic!("paging did not end");
}

#[tokio::test]
async fn shifts_claims_and_participants_page_through_the_organisations_own() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let other = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    let alice = w.participant(i.tenant, "Álice Ng").await;
    for name in ["Bob", "Álice Ng", "zed", "Bob"] {
        w.participant(i.tenant, name).await;
    }
    let foreign = w.participant(other.tenant, "Foreign").await;
    for (n, (tenant, client, day)) in [
        (i.tenant, alice, 1),
        (i.tenant, alice, 2),
        (i.tenant, alice, 2),
        (i.tenant, alice, 3),
        (i.tenant, alice, 5),
        (other.tenant, foreign, 4),
    ]
    .into_iter()
    .enumerate()
    {
        sqlx::query(
            "insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status) \
             values ($1, $2, date '2026-11-01' + $3::int, $4::time, $4::time + interval '1 hour', 'scheduled')",
        )
        .bind(tenant)
        .bind(client)
        .bind(day)
        .bind(if n % 2 == 0 { "09:00" } else { "13:00" })
        .execute(&w.admin)
        .await
        .unwrap();
    }
    for minutes in [10, 20, 20, 30] {
        let sql = format!(
            "insert into public.ndis_claims (tenant_id, client_id, support_item_number, total, created_at) \
             values ($1, $2, '01_011_0107_1_1', 10, timestamptz '2026-11-01 00:00:00+00' + interval '{minutes} minutes')"
        );
        w.raw(&sql, &[i.tenant, alice]).await;
    }
    w.raw(
        "insert into public.ndis_claims (tenant_id, client_id, support_item_number) values ($1, $2, '01_011_0107_1_1')",
        &[other.tenant, foreign],
    )
    .await;

    let shifts = every_page(&w, "/v1/shifts", &token, 2).await;
    let dates: Vec<&str> = shifts.iter().map(|s| s["shift_date"].as_str().unwrap()).collect();
    assert_eq!(
        dates,
        ["2026-11-06", "2026-11-04", "2026-11-03", "2026-11-03", "2026-11-02"]
    );
    assert!(shifts.iter().all(|s| s["client_id"] == json!(alice)));
    let ids: std::collections::HashSet<&str> = shifts.iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), 5, "no row twice");
    assert!(["09:00:00", "13:00:00"].contains(&shifts[0]["start_time"].as_str().unwrap()));

    let claims = every_page(&w, "/v1/claims", &token, 3).await;
    assert_eq!(claims.len(), 4);
    assert!(
        claims
            .windows(2)
            .all(|c| c[0]["created_at"].as_str() >= c[1]["created_at"].as_str())
    );
    assert!(claims.iter().all(|c| c["client_id"] == json!(alice)));

    let people = every_page(&w, "/v1/participants", &token, 2).await;
    let names: Vec<&str> = people.iter().map(|p| p["name"].as_str().unwrap()).collect();
    assert_eq!(names.len(), 5);
    assert!(!names.contains(&"Foreign"));
    assert_eq!(
        people[0].as_object().unwrap().keys().collect::<Vec<_>>(),
        ["id", "name", "segment", "status"]
    );

    // a cursor that is not one is the first page
    let a = w.get("/v1/shifts?limit=2&cursor=bm90IGpzb24%3D", &token).await;
    assert_eq!(a.body["data"][0]["shift_date"], "2026-11-06");
    let forged = base64_cursor(json!({ "d": "2026-11-06' or 1=1 --", "id": Uuid::new_v4() }));
    let a = w.get(&format!("/v1/shifts?cursor={forged}"), &token).await;
    assert_eq!(
        (a.status, a.body["data"].as_array().unwrap().len()),
        (StatusCode::OK, 5)
    );
    // limits outside 1..100
    assert_eq!(
        w.get("/v1/shifts?limit=0", &token).await.body["data"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
    assert_eq!(
        w.get("/v1/shifts?limit=-3", &token).await.body["data"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

fn base64_cursor(v: Value) -> String {
    use base64::Engine;
    let raw = base64::engine::general_purpose::STANDARD.encode(v.to_string());
    url::form_urlencoded::byte_serialize(raw.as_bytes()).collect()
}

// ---- bookings -----------------------------------------------------------------------------------------------------

fn booking(client: Uuid) -> Value {
    json!({ "client_id": client, "clinic_name": "Harbour Physio", "practitioner": "Dr Lee",
            "appointment_start": "2027-01-10T09:00:00+11:00", "appointment_end": "2027-01-10T10:00:00+11:00",
            "booking_url": "https://book.example.test/x", "funding_item": "15_056_0128_1_3" })
}

async fn appointments(w: &World, tenant: Uuid) -> Vec<(String, Option<String>, bool, bool)> {
    sqlx::query_as(
        "select state, booking_url, funded, escort_requested from public.clinical_appointments where tenant_id = $1",
    )
    .bind(tenant)
    .fetch_all(&w.admin)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_booking_is_created_once_per_key() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    let client = w.participant(i.tenant, "Pat").await;
    let a = w
        .request("POST", "/v1/bookings", Some(&token), &[], Some(booking(client)))
        .await;
    is_problem(&a, StatusCode::BAD_REQUEST, "idempotency_key_required");

    let key = [("idempotency-key", "booking-1")];
    let a = w
        .request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client)))
        .await;
    assert_eq!(a.status, StatusCode::CREATED, "{}", a.body);
    assert_eq!((&a.body["state"], &a.body["sandbox"]), (&json!("draft"), &json!(false)));
    let again = w
        .request(
            "POST",
            "/v1/bookings",
            Some(&token),
            &key,
            Some(json!({ "anything": "else" })),
        )
        .await;
    assert_eq!(
        (again.status, &again.body),
        (StatusCode::CREATED, &a.body),
        "the original answer"
    );
    assert_eq!(again.headers.get("idempotent-replay").unwrap(), "true");
    assert_eq!(
        appointments(&w, i.tenant).await,
        vec![("draft".into(), Some("https://book.example.test/x".into()), true, true)]
    );

    // two at once with one key: one booking
    let key = [("idempotency-key", "booking-2")];
    let (x, y) = tokio::join!(
        w.request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client))),
        w.request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client))),
    );
    assert_eq!((x.status, y.status), (StatusCode::CREATED, StatusCode::CREATED));
    assert_eq!(x.body, y.body);
    assert_eq!(appointments(&w, i.tenant).await.len(), 2);
}

#[tokio::test]
async fn a_booking_is_checked_before_anything_is_created() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let other = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    let client = w.participant(i.tenant, "Pat").await;
    let foreign = w.participant(other.tenant, "Not yours").await;
    let with = |k: &str, v: Value| {
        let mut b = booking(client);
        b[k] = v;
        b
    };
    let refused = [
        json!({ "client_id": client }),
        booking(foreign),
        with("client_id", json!("not-an-id")),
        with("appointment_start", json!("next tuesday")),
        with("appointment_end", json!("2027-01-10T08:00:00+11:00")),
        with("booking_url", json!("javascript:alert(document.cookie)")),
        with("booking_url", json!("data:text/html,hi")),
        with("practitioner", json!({ "name": "x" })),
        with("discipline", json!("x".repeat(501))),
    ];
    for (n, body) in refused.into_iter().enumerate() {
        let key = format!("refused-{n}");
        let a = w
            .request(
                "POST",
                "/v1/bookings",
                Some(&token),
                &[("idempotency-key", &key)],
                Some(body.clone()),
            )
            .await;
        is_problem(&a, StatusCode::UNPROCESSABLE_ENTITY, "validation_failed");
    }
    assert!(appointments(&w, i.tenant).await.is_empty());
    assert!(appointments(&w, other.tenant).await.is_empty());
    // escort is asked for unless said otherwise; no funding item means not funded
    let mut b = booking(client);
    b["funding_item"] = Value::Null;
    b["escort_requested"] = json!(false);
    let a = w
        .request(
            "POST",
            "/v1/bookings",
            Some(&token),
            &[("idempotency-key", "ok")],
            Some(b),
        )
        .await;
    assert_eq!(a.status, StatusCode::CREATED);
    let rows = appointments(&w, i.tenant).await;
    assert_eq!((rows[0].2, rows[0].3), (false, false), "not funded, no escort");
}

#[tokio::test]
async fn a_sandbox_client_creates_nothing() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, true).await;
    let token = w.token(&i).await;
    let client = w.participant(i.tenant, "Pat").await;
    let key = [("idempotency-key", "sandbox-1")];
    let a = w
        .request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client)))
        .await;
    assert_eq!(a.status, StatusCode::ACCEPTED, "{}", a.body);
    assert_eq!((&a.body["sandbox"], &a.body["created"]), (&json!(true), &json!(false)));
    assert_eq!(a.body["would_create"]["clinic_name"], "Harbour Physio");
    assert_eq!(a.body["would_create"]["tier"], "C");
    assert!(appointments(&w, i.tenant).await.is_empty());
    let again = w
        .request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client)))
        .await;
    assert_eq!((again.status, again.body), (StatusCode::ACCEPTED, a.body));
}

#[tokio::test]
async fn only_the_bearer_scheme_is_read() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    for value in [token.clone(), format!("bearer {token}"), format!("Basic {token}")] {
        let a = w
            .request("GET", "/v1/shifts", None, &[("authorization", &value)], None)
            .await;
        is_problem(&a, StatusCode::UNAUTHORIZED, "unauthorized");
    }
}

#[tokio::test]
async fn a_refused_booking_keeps_nothing_and_its_key_can_be_used_again() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    let client = w.participant(i.tenant, "Pat").await;
    let key = [("idempotency-key", "retry-after-fix")];
    let mut bad = booking(client);
    bad["clinic_address"] = json!("12 Main St\u{0}");
    let a = w.request("POST", "/v1/bookings", Some(&token), &key, Some(bad)).await;
    is_problem(&a, StatusCode::UNPROCESSABLE_ENTITY, "validation_failed");
    let a = w
        .request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client)))
        .await;
    assert_eq!(
        a.status,
        StatusCode::CREATED,
        "the key was not spent on the refusal: {}",
        a.body
    );
    assert!(a.headers.get("idempotent-replay").is_none());
    // a participant who has been archived cannot be booked
    let archived = w.participant(i.tenant, "Archived").await;
    sqlx::query("update public.clients set deleted_at = now() where id = $1")
        .bind(archived)
        .execute(&w.admin)
        .await
        .unwrap();
    let a = w
        .request(
            "POST",
            "/v1/bookings",
            Some(&token),
            &[("idempotency-key", "archived")],
            Some(booking(archived)),
        )
        .await;
    is_problem(&a, StatusCode::UNPROCESSABLE_ENTITY, "validation_failed");
    // each answer is logged with its status
    let statuses: Vec<Option<i32>> = w.logged(&i).await.into_iter().map(|l| l.2).collect();
    assert_eq!(statuses, [Some(422), Some(201), Some(422)]);
}

#[tokio::test]
async fn of_two_identical_bookings_at_once_one_is_the_replay() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    let client = w.participant(i.tenant, "Pat").await;
    let key = [("idempotency-key", "together")];
    let (x, y) = tokio::join!(
        w.request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client))),
        w.request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client))),
    );
    let replays = [&x, &y]
        .iter()
        .filter(|a| a.headers.get("idempotent-replay").is_some())
        .count();
    assert_eq!(replays, 1);
}

#[tokio::test]
async fn claims_without_a_creation_time_come_last_and_paging_ends() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    let alice = w.participant(i.tenant, "Alice").await;
    w.raw(
        "insert into public.ndis_claims (tenant_id, client_id, support_item_number, total, created_at) \
         values ($1, $2, '01_011_0107_1_1', 10.00, now()), ($1, $2, '01_011_0107_1_1', 12.50, null), \
                ($1, $2, '01_011_0107_1_1', 7.10, null), ($1, $2, '01_011_0107_1_1', 3.00, now() - interval '1 day')",
        &[i.tenant, alice],
    )
    .await;
    for limit in [1, 2, 3] {
        let claims = every_page(&w, "/v1/claims", &token, limit).await;
        assert_eq!(claims.len(), 4, "limit {limit}");
        let created: Vec<bool> = claims.iter().map(|c| c["created_at"].is_null()).collect();
        assert_eq!(created, [false, false, true, true], "limit {limit}");
    }
}

#[tokio::test]
async fn amounts_and_columns_are_passed_on_as_written() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    let alice = w.participant(i.tenant, "Alice").await;
    w.raw(
        "insert into public.ndis_claims (tenant_id, client_id, support_item_number, total, created_at) \
         values ($1, $2, '01_011_0107_1_1', 10.00, now())",
        &[i.tenant, alice],
    )
    .await;
    let req = Request::builder()
        .method("GET")
        .uri("/functions/v1/public-api/v1/claims")
        .header(IP_HEADER, &w.ip)
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    let res = app(w.state.clone()).oneshot(req).await.unwrap();
    let text = String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    assert!(text.contains("\"total\":10.00"), "{text}");
    assert!(
        text.find("\"id\"").unwrap() < text.find("\"client_id\"").unwrap(),
        "columns in their order: {text}"
    );
}

#[tokio::test]
async fn forged_cursors_are_the_first_page() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    w.participant(i.tenant, "Only One").await;
    let cursors = [
        base64_cursor(json!({ "c": "yesterday", "id": Uuid::new_v4() })),
        base64_cursor(json!({ "pn": "x".repeat(501), "id": Uuid::new_v4() })),
        base64_cursor(json!({ "pn": 7, "id": Uuid::new_v4() })),
        base64_cursor(json!({ "id": "not-an-id" })),
    ];
    for c in &cursors {
        for path in ["/v1/claims", "/v1/participants"] {
            let a = w.get(&format!("{path}?cursor={c}"), &token).await;
            assert_eq!(a.status, StatusCode::OK, "{path} {c}");
        }
        let a = w.get(&format!("/v1/participants?cursor={c}"), &token).await;
        assert_eq!(a.body["data"].as_array().unwrap().len(), 1, "{c}");
    }
}

// ---- an organisation whose subscription has ended (SEC6, Q57) -----------------------------------------------------

async fn token_answer(w: &World, i: &Integration, secret: &str) -> Answer {
    w.request(
        "POST",
        "/v1/oauth/token",
        None,
        &[],
        Some(json!({ "client_id": i.client_id, "client_secret": secret })),
    )
    .await
}

#[tokio::test]
async fn a_closed_organisation_is_served_nothing_and_gets_no_token() {
    let w = world().await;
    let i = w.integration(&ALL_SCOPES, false).await;
    let token = w.token(&i).await;
    let client = w.participant(i.tenant, "Pat").await;
    let reads = ["/v1/provider", "/v1/shifts", "/v1/claims", "/v1/participants"];

    // read-only: every read goes on and a token is still given; a booking is refused, and nothing is kept
    w.lapse(i.tenant, false).await;
    for path in reads {
        assert_eq!(w.get(path, &token).await.status, StatusCode::OK, "read-only: {path}");
    }
    let a = w.get("/v1/participants", &token).await;
    assert_eq!(a.body["data"][0]["id"], json!(client), "{}", a.body);
    let read_only_token = w.token(&i).await;
    let key = [("idempotency-key", "lapsed-1")];
    let a = w
        .request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client)))
        .await;
    is_problem(&a, StatusCode::FORBIDDEN, "organisation_read_only");
    assert_eq!(
        a.body["detail"],
        "the organisation's subscription has ended, so its records can be read but not changed until it renews"
    );
    assert!(appointments(&w, i.tenant).await.is_empty());

    // closed: every route, known or not, with any live token, is refused; no new token
    w.lapse(i.tenant, true).await;
    for t in [&token, &read_only_token] {
        for path in reads.iter().chain(["/v1/nowhere"].iter()) {
            let a = w.get(path, t).await;
            is_problem(&a, StatusCode::FORBIDDEN, "organisation_closed");
            assert_eq!(
                a.body["detail"],
                "the organisation's access has ended: its subscription lapsed and its read-only period is over. It returns if the organisation renews"
            );
        }
        let a = w
            .request("POST", "/v1/bookings", Some(t.as_str()), &key, Some(booking(client)))
            .await;
        is_problem(&a, StatusCode::FORBIDDEN, "organisation_closed");
    }
    assert!(appointments(&w, i.tenant).await.is_empty());
    let tokens_before: i64 =
        sqlx::query_scalar("select count(*) from public.api_access_tokens where api_client_id = $1")
            .bind(i.api_client)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    is_problem(&token_answer(&w, &i, SECRET_TEXT).await, StatusCode::FORBIDDEN, "organisation_closed");
    // without the secret, nothing about the organisation: the same answer as any wrong secret
    let a = token_answer(&w, &i, "wrong").await;
    is_problem(&a, StatusCode::UNAUTHORIZED, "invalid_client");
    assert_eq!(a.body["detail"], "client credentials were not accepted");
    let tokens_after: i64 =
        sqlx::query_scalar("select count(*) from public.api_access_tokens where api_client_id = $1")
            .bind(i.api_client)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(tokens_after, tokens_before, "no token was made while closed");
    // each refused request is logged with its outcome, as any other
    let log = w.logged(&i).await;
    assert_eq!(log.iter().filter(|(_, _, s)| *s == Some(403)).count(), 1 + 2 * 6, "{log:?}");

    // renewed before the purge: served again, and the refused key can be used now
    w.renew(i.tenant).await;
    assert_eq!(w.get("/v1/participants", &token).await.status, StatusCode::OK);
    let a = w
        .request("POST", "/v1/bookings", Some(&token), &key, Some(booking(client)))
        .await;
    assert_eq!(a.status, StatusCode::CREATED, "{}", a.body);
    assert_eq!(appointments(&w, i.tenant).await.len(), 1);
    assert_eq!(token_answer(&w, &i, SECRET_TEXT).await.status, StatusCode::OK);
}

#[tokio::test]
async fn while_read_only_a_sandbox_booking_gets_the_real_answer_and_a_replay_its_original() {
    let w = world().await;
    let sandbox = w.integration(&ALL_SCOPES, true).await;
    let live = w.integration(&ALL_SCOPES, false).await;
    let (sandbox_token, live_token) = (w.token(&sandbox).await, w.token(&live).await);
    let (s_client, l_client) = (
        w.participant(sandbox.tenant, "Pat").await,
        w.participant(live.tenant, "Sam").await,
    );
    // a booking made while open
    let made = [("idempotency-key", "before-the-lapse")];
    let original = w
        .request("POST", "/v1/bookings", Some(&live_token), &made, Some(booking(l_client)))
        .await;
    assert_eq!(original.status, StatusCode::CREATED, "{}", original.body);

    w.lapse(sandbox.tenant, false).await;
    w.lapse(live.tenant, false).await;
    let a = w
        .request(
            "POST",
            "/v1/bookings",
            Some(&sandbox_token),
            &[("idempotency-key", "sandbox-lapsed")],
            Some(booking(s_client)),
        )
        .await;
    is_problem(&a, StatusCode::FORBIDDEN, "organisation_read_only");
    // the same key again is the booking it made, not a refusal (nothing new is written)
    let again = w
        .request("POST", "/v1/bookings", Some(&live_token), &made, Some(booking(l_client)))
        .await;
    assert_eq!((again.status, &again.body), (StatusCode::CREATED, &original.body));
    assert_eq!(again.headers.get("idempotent-replay").unwrap(), "true");
    assert_eq!(appointments(&w, live.tenant).await.len(), 1);
    // a new key is refused
    let a = w
        .request(
            "POST",
            "/v1/bookings",
            Some(&live_token),
            &[("idempotency-key", "after-the-lapse")],
            Some(booking(l_client)),
        )
        .await;
    is_problem(&a, StatusCode::FORBIDDEN, "organisation_read_only");
    assert_eq!(appointments(&w, live.tenant).await.len(), 1);
}
