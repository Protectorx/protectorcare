//! Webhook delivery end to end: real rows in `webhook_endpoints` and `webhook_deliveries`, a receiver in this
//! process standing in for the customer's server, and host names that resolve as each test says. Nothing here
//! asks a real resolver or calls a real address.

use crate::common;

use axum::body::Bytes;
use axum::http::{HeaderMap, StatusCode, Uri};
use common::*;
use hmac::{Hmac, KeyInit, Mac};
use protectorcare_api::AppState;
use protectorcare_api::jobs::PortedFunctions;
use protectorcare_api::scheduled::Scheduled;
use protectorcare_api::webhooks::{
    BATCH, BREAKER_THRESHOLD, Delivered, MAX_ATTEMPTS, MAX_BODY_BYTES, PER_ENDPOINT, PER_TENANT, TestNetwork,
    deliver_due_for,
};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::PgPool;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
struct Receiver {
    /// Statuses to answer with, in order; after them, 200.
    script: Mutex<Vec<u16>>,
    /// What arrived: path, headers, body.
    seen: Mutex<Vec<(String, HeaderMap, String)>>,
}

async fn receiver_stub(receiver: Arc<Receiver>) -> SocketAddr {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = axum::Router::new().fallback(move |uri: Uri, headers: HeaderMap, body: Bytes| {
        let receiver = receiver.clone();
        async move {
            receiver.seen.lock().unwrap().push((
                uri.path().to_string(),
                headers,
                String::from_utf8_lossy(&body).to_string(),
            ));
            let status = {
                let mut script = receiver.script.lock().unwrap();
                if script.is_empty() { 200 } else { script.remove(0) }
            };
            let mut answer = HeaderMap::new();
            if (300..400).contains(&status) {
                // towards somewhere that must never be called
                answer.insert("location", "/followed".parse().unwrap());
            }
            (StatusCode::from_u16(status).unwrap(), answer, "a body nobody reads")
        }
    });
    let router = router.layer(axum::extract::DefaultBodyLimit::disable());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

struct World {
    state: AppState,
    admin: PgPool,
    tenant: Uuid,
    receiver: Arc<Receiver>,
    /// The host name this test's endpoints use, which is delivered to the receiver above.
    host: String,
    network: TestNetwork,
}

async fn world() -> World {
    let admin = admin().await;
    let tenant = Uuid::new_v4();
    sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Hooks Test', $2)")
        .bind(tenant)
        .bind(format!("hooks-{tenant}"))
        .execute(&admin)
        .await
        .unwrap();
    let receiver = Arc::new(Receiver::default());
    let address = receiver_stub(receiver.clone()).await;
    let host = format!("hooks-{}.example.com", tenant.simple());
    World {
        state: state(4).await,
        admin,
        tenant,
        receiver,
        network: TestNetwork {
            stand_in: Some((host.clone(), address)),
            resolves: Vec::new(),
        },
        host,
    }
}

impl World {
    fn url(&self, path: &str) -> String {
        format!("https://{}{path}", self.host)
    }

    async fn endpoint_in(&self, tenant: Uuid, url: &str) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query(
            "insert into public.webhook_endpoints (id, tenant_id, url, secret) values ($1, $2, $3, 'whsec_test')",
        )
        .bind(id)
        .bind(tenant)
        .bind(url)
        .execute(&self.admin)
        .await
        .unwrap();
        id
    }

    async fn endpoint(&self, url: &str) -> Uuid {
        self.endpoint_in(self.tenant, url).await
    }

    async fn delivery(&self, endpoint: Uuid, event: &str, payload: Value) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query(
            "insert into public.webhook_deliveries (id, tenant_id, endpoint_id, event_type, payload) values ($1, $2, $3, $4, $5)",
        )
        .bind(id)
        .bind(self.tenant)
        .bind(endpoint)
        .bind(event)
        .bind(payload)
        .execute(&self.admin)
        .await
        .unwrap();
        id
    }

    /// `count` deliveries for an endpoint, due in the order they are made.
    async fn deliveries(&self, endpoint: Uuid, count: i32) -> Vec<Uuid> {
        let rows: Vec<(Uuid,)> = sqlx::query_as(
            "insert into public.webhook_deliveries (tenant_id, endpoint_id, event_type, payload, next_attempt_at) \
             select $1, $2, 'a', jsonb_build_object('n', n), now() - make_interval(secs => ($3 - n)::float8) \
               from generate_series(1, $3) n returning id",
        )
        .bind(self.tenant)
        .bind(endpoint)
        .bind(count)
        .fetch_all(&self.admin)
        .await
        .unwrap();
        rows.into_iter().map(|(id,)| id).collect()
    }

    async fn run_in(&self, network: TestNetwork) -> Delivered {
        deliver_due_for(&self.state, self.tenant, network).await.unwrap()
    }

    async fn run(&self) -> Delivered {
        self.run_in(self.network.clone()).await
    }

    /// A network in which these names resolve to these addresses (and the receiver stands in as usual).
    fn resolving(&self, names: &[(&str, &[&str])]) -> TestNetwork {
        TestNetwork {
            stand_in: self.network.stand_in.clone(),
            resolves: names
                .iter()
                .map(|(name, addresses)| {
                    (
                        name.to_string(),
                        addresses.iter().map(|a| a.parse::<IpAddr>().unwrap()).collect(),
                    )
                })
                .collect(),
        }
    }

    /// A delivery's row: status, attempts, last status code, last error, minutes until its next attempt.
    async fn row(&self, delivery: Uuid) -> (String, i32, Option<i32>, Option<String>, f64) {
        sqlx::query_as(
            "select status, attempts, last_status_code, last_error, \
                    extract(epoch from next_attempt_at - now())::float8 / 60 from public.webhook_deliveries where id = $1",
        )
        .bind(delivery)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    async fn count(&self, endpoint: Uuid, status: &str) -> i64 {
        let (n,): (i64,) =
            sqlx::query_as("select count(*) from public.webhook_deliveries where endpoint_id = $1 and status = $2")
                .bind(endpoint)
                .bind(status)
                .fetch_one(&self.admin)
                .await
                .unwrap();
        n
    }

    /// An endpoint's row: active, failures in a row, why it was switched off.
    async fn endpoint_row(&self, endpoint: Uuid) -> (bool, i32, Option<String>) {
        sqlx::query_as(
            "select is_active, consecutive_failures, disabled_reason from public.webhook_endpoints where id = $1",
        )
        .bind(endpoint)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    fn arrived(&self) -> Vec<(String, HeaderMap, String)> {
        self.receiver.seen.lock().unwrap().clone()
    }

    async fn done(self) {
        for statement in [
            "delete from public.webhook_deliveries where tenant_id = $1",
            "delete from public.webhook_endpoints where tenant_id = $1",
        ] {
            sqlx::query(statement)
                .bind(self.tenant)
                .execute(&self.admin)
                .await
                .unwrap();
        }
    }
}

fn header(headers: &HeaderMap, name: &str) -> String {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

#[tokio::test]
async fn a_due_delivery_is_sent_signed_and_recorded() {
    let w = world().await;
    let endpoint = w.endpoint(&w.url("/in?source=pc")).await;
    sqlx::query("update public.webhook_endpoints set consecutive_failures = 4 where id = $1")
        .bind(endpoint)
        .execute(&w.admin)
        .await
        .unwrap();
    let payload = json!({ "id": "evt_1", "type": "shift.completed", "data": { "hours": 7.5, "note": "café ☕" } });
    let delivery = w
        .delivery(endpoint, "shift.completed\r\nX-Injected: 1", payload.clone())
        .await;
    // one not yet due is left alone
    let later = w.delivery(endpoint, "shift.completed", json!({ "id": "evt_2" })).await;
    sqlx::query("update public.webhook_deliveries set next_attempt_at = now() + interval '1 hour' where id = $1")
        .bind(later)
        .execute(&w.admin)
        .await
        .unwrap();

    let done = w.run().await;
    assert_eq!(
        done,
        Delivered {
            delivered: 1,
            ..Default::default()
        }
    );
    let arrived = w.arrived();
    assert_eq!(arrived.len(), 1);
    let (path, headers, body) = &arrived[0];
    assert_eq!(path, "/in");
    assert_eq!(header(headers, "content-type"), "application/json");
    // an event type cannot bring a header of its own
    assert_eq!(header(headers, "x-webhook-event"), "shift.completedX-Injected: 1");
    assert!(headers.get("x-injected").is_none());
    assert_eq!(header(headers, "x-delivery-id"), delivery.to_string());
    // the body is the event exactly as the database holds it
    assert_eq!(serde_json::from_str::<Value>(body).unwrap(), payload);
    let (stored,): (String,) = sqlx::query_as("select payload::text from public.webhook_deliveries where id = $1")
        .bind(delivery)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(body, &stored);
    // the signature is over exactly the bytes that arrived, as a receiver would check it
    let signed = header(headers, "x-signature");
    let parts: Vec<&str> = signed.split(',').collect();
    let (t, n, v1) = (
        parts[0].strip_prefix("t=").unwrap(),
        parts[1].strip_prefix("n=").unwrap(),
        parts[2].strip_prefix("v1=").unwrap(),
    );
    assert!((t.parse::<i64>().unwrap() - now() as i64).abs() < 60);
    assert!(Uuid::parse_str(n).is_ok());
    let mut mac = Hmac::<Sha256>::new_from_slice(b"whsec_test").unwrap();
    mac.update(format!("{t}.{n}.{body}").as_bytes());
    assert_eq!(v1, hex::encode(mac.finalize().into_bytes()));
    // nothing of ours rides along: no token, no cookie
    assert!(headers.get("authorization").is_none() && headers.get("cookie").is_none());

    let (status, attempts, code, error, _) = w.row(delivery).await;
    assert_eq!(
        (status.as_str(), attempts, code, error),
        ("delivered", 1, Some(200), None)
    );
    assert_eq!(
        w.endpoint_row(endpoint).await,
        (true, 0, None),
        "a success clears the count of failures"
    );
    assert_eq!(w.row(later).await.0, "pending");
    // done is done: a second run sends nothing
    assert_eq!(w.run().await, Delivered::default());
    assert_eq!(w.arrived().len(), 1);
    w.done().await;
}

#[tokio::test]
async fn a_failure_waits_twice_as_long_each_time_and_a_redirect_is_never_followed() {
    let w = world().await;
    let endpoint = w.endpoint(&w.url("/in")).await;
    let refused = w.delivery(endpoint, "a", json!({ "n": 1 })).await;
    *w.receiver.script.lock().unwrap() = vec![500];
    let done = w.run().await;
    assert_eq!(
        done,
        Delivered {
            failed: 1,
            ..Default::default()
        }
    );
    let (status, attempts, code, error, wait) = w.row(refused).await;
    assert_eq!(
        (status.as_str(), attempts, code, error.as_deref()),
        ("pending", 1, Some(500), Some("HTTP 500"))
    );
    assert!(
        (1.8..=2.1).contains(&wait),
        "two minutes after the first failure, not {wait}"
    );
    assert_eq!(w.endpoint_row(endpoint).await.1, 1);
    // not due yet: nothing is sent
    assert_eq!(w.run().await, Delivered::default());

    // due again, and redirected: a failure, and the place it pointed to is never called
    let due_now = |id: Uuid| {
        let admin = w.admin.clone();
        async move {
            sqlx::query("update public.webhook_deliveries set next_attempt_at = now() where id = $1")
                .bind(id)
                .execute(&admin)
                .await
                .unwrap();
        }
    };
    due_now(refused).await;
    *w.receiver.script.lock().unwrap() = vec![302];
    assert_eq!(w.run().await.failed, 1);
    let (status, attempts, code, error, wait) = w.row(refused).await;
    assert_eq!((status.as_str(), attempts, code), ("pending", 2, Some(302)));
    assert_eq!(error.as_deref(), Some("HTTP 302 redirect (redirects are not followed)"));
    assert!((3.8..=4.1).contains(&wait), "four minutes after the second, not {wait}");
    assert_eq!(w.arrived().len(), 2);
    assert!(w.arrived().iter().all(|(path, _, _)| path == "/in"));

    // the wait never exceeds a day, and the twelfth failure is the last
    sqlx::query("update public.webhook_deliveries set next_attempt_at = now(), attempts = $2 where id = $1")
        .bind(refused)
        .bind(MAX_ATTEMPTS - 2)
        .execute(&w.admin)
        .await
        .unwrap();
    *w.receiver.script.lock().unwrap() = vec![503, 503];
    assert_eq!(w.run().await.failed, 1);
    let (status, attempts, _, _, wait) = w.row(refused).await;
    assert_eq!((status.as_str(), attempts), ("pending", MAX_ATTEMPTS - 1));
    assert!((1439.0..=1440.1).contains(&wait), "a day at most, not {wait} minutes");
    due_now(refused).await;
    // (the endpoint's own count is kept below the breaker here: that is the next test)
    sqlx::query("update public.webhook_endpoints set consecutive_failures = 0 where id = $1")
        .bind(endpoint)
        .execute(&w.admin)
        .await
        .unwrap();
    let done = w.run().await;
    assert_eq!((done.dead, done.failed), (1, 0));
    assert_eq!(w.row(refused).await.0, "dead");
    assert_eq!(w.run().await, Delivered::default(), "given up: not tried again");

    // a receiver that cannot be reached at all
    let nowhere = TestNetwork {
        stand_in: Some((w.host.clone(), "127.0.0.1:9".parse().unwrap())),
        resolves: Vec::new(),
    };
    let unreachable = w.delivery(endpoint, "a", json!({ "n": 2 })).await;
    assert_eq!(w.run_in(nowhere).await.failed, 1);
    let (status, _, code, error, _) = w.row(unreachable).await;
    assert_eq!((status.as_str(), code), ("pending", None));
    assert!(
        matches!(
            error.as_deref(),
            Some("could not connect" | "timed out" | "request failed")
        ),
        "{error:?}"
    );
    w.done().await;
}

#[tokio::test]
async fn an_endpoint_that_keeps_failing_is_switched_off_and_its_queue_parked() {
    let w = world().await;
    let endpoint = w.endpoint(&w.url("/in")).await;
    sqlx::query("update public.webhook_endpoints set consecutive_failures = $2 where id = $1")
        .bind(endpoint)
        .bind(BREAKER_THRESHOLD - 2)
        .execute(&w.admin)
        .await
        .unwrap();
    let queued = w.deliveries(endpoint, 4).await;
    // and one more that is not due yet: it is left as it is, for whoever switches the endpoint back on
    let not_due = w.delivery(endpoint, "a", json!({ "n": 99 })).await;
    sqlx::query("update public.webhook_deliveries set next_attempt_at = now() + interval '1 hour' where id = $1")
        .bind(not_due)
        .execute(&w.admin)
        .await
        .unwrap();
    *w.receiver.script.lock().unwrap() = vec![500; 10];

    // each failure in a run counts: the second trips the breaker, and the rest are not sent
    let done = w.run().await;
    assert_eq!(
        done,
        Delivered {
            delivered: 0,
            failed: 2,
            dead: 2,
            switched_off: 1
        }
    );
    assert_eq!(w.arrived().len(), 2, "nothing more was sent once it was off");
    let (active, failures, reason) = w.endpoint_row(endpoint).await;
    assert_eq!((active, failures), (false, BREAKER_THRESHOLD));
    assert_eq!(
        reason.as_deref(),
        Some("circuit breaker: 10 consecutive delivery failures (last: HTTP 500)")
    );
    for parked in &queued[2..] {
        let (status, attempts, _, error, _) = w.row(*parked).await;
        assert_eq!((status.as_str(), attempts), ("dead", 0));
        assert_eq!(error.as_deref(), Some("endpoint disabled (circuit breaker)"));
    }
    // Everything queued for an endpoint that is off is parked at the start of the next run, in one step and
    // however much there is, without being sent and without taking the run's places.
    w.deliveries(endpoint, 60).await;
    let done = w.run().await;
    // (the two that had failed and were waiting to be retried are parked with the rest)
    assert_eq!(
        done,
        Delivered {
            dead: 63,
            ..Default::default()
        }
    );
    assert_eq!(w.count(endpoint, "pending").await, 0);
    assert_eq!(w.row(not_due).await.0, "dead");
    assert_eq!(w.arrived().len(), 2);

    // Sending one of them again switches the endpoint back on, because it was the breaker that switched it off...
    let admin_user = account(&w.admin).await;
    sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
        .bind(admin_user.id)
        .bind(w.tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    sqlx::query("insert into public.user_roles (user_id, role) values ($1, 'company_admin')")
        .bind(admin_user.id)
        .execute(&w.admin)
        .await
        .unwrap();
    let redeliver = |delivery: Uuid| {
        let (admin, user) = (w.admin.clone(), admin_user.id);
        async move {
            let mut tx = admin.begin().await.unwrap();
            sqlx::query("select set_config('request.jwt.claims', $1, true)")
                .bind(json!({ "sub": user, "role": "authenticated" }).to_string())
                .execute(&mut *tx)
                .await
                .unwrap();
            sqlx::query("select public.redeliver_webhook($1)")
                .bind(delivery)
                .execute(&mut *tx)
                .await
                .unwrap();
            tx.commit().await.unwrap();
        }
    };
    redeliver(queued[0]).await;
    assert!(w.endpoint_row(endpoint).await.0);
    // ...but not one an administrator switched off, nor one whose address is not allowed
    for reason in [
        "disabled by an administrator",
        "blocked destination: internal host names are not allowed",
    ] {
        sqlx::query("update public.webhook_endpoints set is_active = false, disabled_reason = $2 where id = $1")
            .bind(endpoint)
            .bind(reason)
            .execute(&w.admin)
            .await
            .unwrap();
        sqlx::query("update public.webhook_deliveries set status = 'dead' where id = $1")
            .bind(queued[1])
            .execute(&w.admin)
            .await
            .unwrap();
        redeliver(queued[1]).await;
        assert!(!w.endpoint_row(endpoint).await.0, "{reason}");
    }
    w.done().await;
}

#[tokio::test]
async fn an_address_that_is_not_allowed_is_never_called_and_the_customer_is_not_told_where_it_led() {
    let w = world().await;
    // The schema refuses the plainest unsafe addresses when an endpoint is saved; these are ones it takes.
    // An internal name:
    let internal = w.endpoint("https://hooks.partner.corp/in").await;
    let blocked = w.delivery(internal, "a", json!({ "n": 1 })).await;
    let second = w.delivery(internal, "a", json!({ "n": 2 })).await;
    // A public-looking name that resolves to an address inside (alone, and beside a public one):
    let inside = w.endpoint("https://rebind.example.net/in").await;
    let to_inside = w.delivery(inside, "a", json!({ "n": 3 })).await;
    let mixed = w.endpoint("https://mixed.example.net/in").await;
    let to_mixed = w.delivery(mixed, "a", json!({ "n": 4 })).await;
    let mapped = w.endpoint("https://mapped.example.net/in").await;
    let to_mapped = w.delivery(mapped, "a", json!({ "n": 5 })).await;
    // A name that does not resolve at all today:
    let unresolvable = w.endpoint("https://gone.example.net/in").await;
    let retried = w.delivery(unresolvable, "a", json!({ "n": 6 })).await;
    sqlx::query("update public.webhook_endpoints set consecutive_failures = $2 where id = $1")
        .bind(unresolvable)
        .bind(BREAKER_THRESHOLD - 1)
        .execute(&w.admin)
        .await
        .unwrap();
    let network = w.resolving(&[
        ("rebind.example.net", &["10.0.0.5"]),
        ("mixed.example.net", &["93.184.216.34", "169.254.169.254"]),
        ("mapped.example.net", &["::ffff:127.0.0.1"]),
        ("gone.example.net", &[]),
    ]);

    let done = w.run_in(network.clone()).await;
    assert_eq!(
        done,
        Delivered {
            delivered: 0,
            failed: 1,
            dead: 5,
            switched_off: 4
        }
    );
    assert!(w.arrived().is_empty(), "nothing was sent anywhere");

    let (status, attempts, code, error, _) = w.row(blocked).await;
    assert_eq!((status.as_str(), attempts, code), ("dead", 1, None));
    assert_eq!(error.as_deref(), Some("blocked: internal host names are not allowed"));
    assert_eq!(w.row(second).await.0, "dead");
    let (active, _, reason) = w.endpoint_row(internal).await;
    assert!(!active);
    assert_eq!(
        reason.as_deref(),
        Some("blocked destination: internal host names are not allowed")
    );

    // resolved to something inside: blocked, switched off, and nothing the customer can read says what address
    for (delivery, endpoint) in [(to_inside, inside), (to_mixed, mixed), (to_mapped, mapped)] {
        let (status, _, _, error, _) = w.row(delivery).await;
        assert_eq!(status, "dead");
        assert_eq!(
            error.as_deref(),
            Some("blocked: host resolves to an address that is not public")
        );
        let (active, _, reason) = w.endpoint_row(endpoint).await;
        assert!(!active);
        assert_eq!(
            reason.as_deref(),
            Some("blocked destination: host resolves to an address that is not public")
        );
    }
    let (told,): (i64,) = sqlx::query_as(
        "select count(*) from public.notifications where tenant_id = $1 \
          and (message like '%10.0.0.5%' or message like '%169.254%' or message like '%127.0.0.1%')",
    )
    .bind(w.tenant)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(told, 0);

    // did not resolve: tried again later, and not held against the endpoint (it may be our resolver's trouble)
    let (status, attempts, _, error, _) = w.row(retried).await;
    assert_eq!(
        (status.as_str(), attempts, error.as_deref()),
        ("pending", 1, Some("host did not resolve"))
    );
    assert_eq!(w.endpoint_row(unresolvable).await, (true, BREAKER_THRESHOLD - 1, None));

    // A name that answers "public" when it is checked is called at the address that was checked. Here the
    // name is said to resolve to a public address where nothing of ours listens: the request goes there (and
    // fails), not to the receiver on this machine that the same name would otherwise reach.
    let pinned = w.endpoint("https://pinned.example.net/in").await;
    let to_pinned = w.delivery(pinned, "a", json!({ "n": 7 })).await;
    let done = w.run_in(w.resolving(&[("pinned.example.net", &["192.0.2.1"])])).await;
    assert_eq!(
        (done.dead, done.switched_off),
        (1, 1),
        "a documentation address is not public either"
    );
    assert_eq!(w.row(to_pinned).await.0, "dead");
    assert!(w.arrived().is_empty());
    w.done().await;
}

#[tokio::test]
async fn one_organisation_or_endpoint_cannot_fill_a_run_and_no_payload_can_stop_one() {
    let w = world().await;
    let busy = w.endpoint(&w.url("/busy")).await;
    let other = w.endpoint(&w.url("/other")).await;
    let third = w.endpoint(&w.url("/third")).await;
    w.deliveries(busy, 40).await;
    w.deliveries(other, 3).await;
    w.deliveries(third, 9).await;

    // one run: at most a few per endpoint, and so many per organisation
    let done = w.run().await;
    assert_eq!(done.delivered as i64, PER_TENANT.min(BATCH));
    let per_path = |path: &str| w.arrived().iter().filter(|(p, _, _)| p == path).count() as i64;
    assert_eq!(
        per_path("/busy"),
        PER_ENDPOINT,
        "the busy endpoint had its share and no more"
    );
    assert_eq!(
        per_path("/third"),
        PER_ENDPOINT,
        "and did not keep the next one waiting"
    );
    // what was left over goes in later runs, the quiet endpoint's among it
    w.run().await;
    w.run().await;
    assert_eq!(per_path("/other"), 3);

    // A payload nested deeper than a JSON reader would follow, and one too large to send: neither stops the
    // run. The first is sent as it is; the second is parked.
    sqlx::query("delete from public.webhook_deliveries where tenant_id = $1")
        .bind(w.tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    let deep = Uuid::new_v4();
    sqlx::query(
        "insert into public.webhook_deliveries (id, tenant_id, endpoint_id, event_type, payload, next_attempt_at) \
         values ($1, $2, $3, 'a', (repeat('[', 400) || repeat(']', 400))::jsonb, now() - interval '3 seconds')",
    )
    .bind(deep)
    .bind(w.tenant)
    .bind(other)
    .execute(&w.admin)
    .await
    .unwrap();
    let huge = Uuid::new_v4();
    sqlx::query(
        "insert into public.webhook_deliveries (id, tenant_id, endpoint_id, event_type, payload, next_attempt_at) \
         values ($1, $2, $3, 'a', jsonb_build_object('blob', repeat('x', $4)), now() - interval '2 seconds')",
    )
    .bind(huge)
    .bind(w.tenant)
    .bind(other)
    .bind(MAX_BODY_BYTES + 1)
    .execute(&w.admin)
    .await
    .unwrap();
    let ordinary = w.delivery(other, "a", json!({ "after": true })).await;
    w.receiver.seen.lock().unwrap().clear();
    let done = w.run().await;
    assert_eq!(
        done,
        Delivered {
            delivered: 2,
            dead: 1,
            ..Default::default()
        }
    );
    assert_eq!(w.row(deep).await.0, "delivered");
    assert!(
        w.arrived()
            .iter()
            .any(|(_, _, body)| body.starts_with("[[[[[[") && body.len() == 800)
    );
    let (status, attempts, _, error, _) = w.row(huge).await;
    assert_eq!(
        (status.as_str(), attempts, error.as_deref()),
        ("dead", 0, Some("payload is too large to send"))
    );
    assert_eq!(w.row(ordinary).await.0, "delivered");
    w.done().await;
}

#[tokio::test]
async fn deliveries_are_kept_to_their_own_organisation_and_follow_the_endpoint_as_it_is_now() {
    let w = world().await;
    let endpoint = w.endpoint(&w.url("/in")).await;
    let delivery = w.delivery(endpoint, "a", json!({ "n": 1 })).await;
    // a delivery whose row names another organisation than its endpoint's is never sent: it is parked
    let other = Uuid::new_v4();
    sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Other', $2)")
        .bind(other)
        .bind(format!("hooks-{other}"))
        .execute(&w.admin)
        .await
        .unwrap();
    let crossed = Uuid::new_v4();
    sqlx::query(
        "insert into public.webhook_deliveries (id, tenant_id, endpoint_id, event_type, payload) values ($1, $2, $3, 'a', '{}')",
    )
    .bind(crossed)
    .bind(other)
    .bind(endpoint)
    .execute(&w.admin)
    .await
    .unwrap();
    let done = deliver_due_for(&w.state, other, w.network.clone()).await.unwrap();
    assert_eq!(
        done,
        Delivered {
            dead: 1,
            ..Default::default()
        }
    );
    assert_eq!(
        w.row(crossed).await.3.as_deref(),
        Some("endpoint does not belong to this organisation")
    );
    assert!(w.arrived().is_empty());

    // the service is stopping: the run says so and sends nothing; the next run delivers
    let stopping = state(2).await;
    stopping.begin_shutdown();
    let cut_short = deliver_due_for(&stopping, w.tenant, w.network.clone()).await;
    assert!(cut_short.is_err_and(|why| why.contains("stopped with the service; 1 deliveries are left")));
    assert!(w.arrived().is_empty());
    assert_eq!(w.run().await.delivered, 1);
    assert_eq!(w.row(delivery).await.0, "delivered");

    // an endpoint with no secret cannot sign: its deliveries are parked, not sent unsigned
    let unsigned = w.endpoint(&w.url("/unsigned")).await;
    sqlx::query("update public.webhook_endpoints set secret = null where id = $1")
        .bind(unsigned)
        .execute(&w.admin)
        .await
        .unwrap();
    let parked = w.delivery(unsigned, "a", json!({})).await;
    assert_eq!(w.run().await.dead, 1);
    assert_eq!(w.row(parked).await.3.as_deref(), Some("endpoint has no signing secret"));
    assert!(w.arrived().iter().all(|(path, _, _)| path == "/in"));

    // a delivery already settled by someone else is not written over by a late answer
    let settled = w.delivery(endpoint, "a", json!({ "n": 2 })).await;
    *w.receiver.script.lock().unwrap() = vec![500];
    let (admin, id) = (w.admin.clone(), settled);
    let receiver = w.receiver.clone();
    let settle_meanwhile = async move {
        // once the request has reached the receiver, and before its answer is recorded
        for _ in 0..200 {
            if receiver.seen.lock().unwrap().len() >= 2 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        sqlx::query("update public.webhook_deliveries set status = 'failed', last_error = 'set by hand' where id = $1")
            .bind(id)
            .execute(&admin)
            .await
            .unwrap();
    };
    let ((), _) = tokio::join!(settle_meanwhile, w.run());
    let (status, _, _, error, _) = w.row(settled).await;
    assert!(
        (status == "failed" && error.as_deref() == Some("set by hand")) || status == "pending",
        "either it was settled by hand and left so, or the run got there first: {status} {error:?}"
    );

    sqlx::query("delete from public.webhook_deliveries where id = $1")
        .bind(crossed)
        .execute(&w.admin)
        .await
        .unwrap();
    w.done().await;
}

#[tokio::test]
async fn the_schema_s_job_for_webhooks_is_one_this_service_runs() {
    assert!(Scheduled::new(state(1).await).has("deliver-webhooks"));
}

#[tokio::test]
async fn a_closed_organisation_sends_nothing_more_and_a_read_only_one_still_sends() {
    let w = world().await;
    let endpoint = w.endpoint(&w.url("/in")).await;
    // read-only: still sent
    assert_eq!(lapse_paid(&w.admin, w.tenant, false).await, "read_only");
    let first = w.delivery(endpoint, "claim.rejected", json!({ "id": "evt_ro" })).await;
    let done = w.run().await;
    assert_eq!(done.delivered, 1, "{done:?}");
    assert_eq!(w.row(first).await.0, "delivered");
    // closed: parked with the reason, nothing sent; the endpoint stays on
    assert_eq!(lapse_paid(&w.admin, w.tenant, true).await, "closed");
    let second = w.delivery(endpoint, "claim.rejected", json!({ "id": "evt_closed" })).await;
    let done = w.run().await;
    assert_eq!((done.delivered, done.dead), (0, 1), "{done:?}");
    let (status, attempts, code, error, _) = w.row(second).await;
    assert_eq!(
        (status.as_str(), attempts, code, error.as_deref()),
        ("dead", 0, None, Some("organisation_closed: not sent, as the organisation's access has ended"))
    );
    assert_eq!(w.receiver.seen.lock().unwrap().len(), 1, "only the read-only delivery arrived");
    assert!(w.endpoint_row(endpoint).await.0, "the endpoint is not switched off");
    // paid again: new events go
    assert_eq!(pay(&w.admin, w.tenant).await, "open");
    let third = w.delivery(endpoint, "claim.rejected", json!({ "id": "evt_open" })).await;
    assert_eq!(w.run().await.delivered, 1);
    assert_eq!(w.row(third).await.0, "delivered");
    w.done().await;
}
