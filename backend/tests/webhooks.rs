//! Webhook delivery end to end: real rows in `webhook_endpoints` and `webhook_deliveries`, and a receiver in this
//! process standing in for the customer's server.

mod common;

use axum::body::Bytes;
use axum::http::{HeaderMap, StatusCode, Uri};
use common::*;
use hmac::{Hmac, KeyInit, Mac};
use protectorcare_api::AppState;
use protectorcare_api::jobs::PortedFunctions;
use protectorcare_api::scheduled::Scheduled;
use protectorcare_api::webhooks::{BREAKER_THRESHOLD, Delivered, MAX_ATTEMPTS, StandIn, deliver_due_for};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::PgPool;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Default)]
struct Receiver {
    /// Statuses to answer with, in order; after them, 200.
    script: Mutex<Vec<u16>>,
    /// What arrived: path, headers, body.
    seen: Mutex<Vec<(String, HeaderMap, String)>>,
}

async fn receiver_stub(receiver: Arc<Receiver>) -> std::net::SocketAddr {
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
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

struct World {
    state: AppState,
    admin: PgPool,
    tenant: Uuid,
    receiver: Arc<Receiver>,
    /// The host name this test's endpoints use, which is delivered to the receiver above.
    stand_in: StandIn,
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
    World {
        state: state(4).await,
        admin,
        tenant,
        receiver,
        stand_in: StandIn {
            host: format!("hooks-{}.example.com", tenant.simple()),
            address,
        },
    }
}

impl World {
    fn url(&self, path: &str) -> String {
        format!("https://{}{path}", self.stand_in.host)
    }

    async fn endpoint(&self, url: &str) -> Uuid {
        let id = Uuid::new_v4();
        sqlx::query(
            "insert into public.webhook_endpoints (id, tenant_id, url, secret) values ($1, $2, $3, 'whsec_test')",
        )
        .bind(id)
        .bind(self.tenant)
        .bind(url)
        .execute(&self.admin)
        .await
        .unwrap();
        id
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

    async fn run(&self) -> Delivered {
        deliver_due_for(&self.state, self.tenant, Some(self.stand_in.clone()))
            .await
            .unwrap()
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
    let delivery = w.delivery(endpoint, "shift.completed", payload.clone()).await;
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
    assert_eq!(header(headers, "x-webhook-event"), "shift.completed");
    assert_eq!(header(headers, "x-delivery-id"), delivery.to_string());
    assert_eq!(serde_json::from_str::<Value>(body).unwrap(), payload);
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
    sqlx::query("update public.webhook_deliveries set next_attempt_at = now() where id = $1")
        .bind(refused)
        .execute(&w.admin)
        .await
        .unwrap();
    *w.receiver.script.lock().unwrap() = vec![302];
    assert_eq!(w.run().await.failed, 1);
    let (status, attempts, code, error, wait) = w.row(refused).await;
    assert_eq!((status.as_str(), attempts, code), ("pending", 2, Some(302)));
    assert_eq!(error.as_deref(), Some("HTTP 302 redirect (redirects are not followed)"));
    assert!((3.8..=4.1).contains(&wait), "four minutes after the second, not {wait}");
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
    sqlx::query("update public.webhook_deliveries set next_attempt_at = now() where id = $1")
        .bind(refused)
        .execute(&w.admin)
        .await
        .unwrap();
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
    let nowhere = StandIn {
        host: w.stand_in.host.clone(),
        address: "127.0.0.1:9".parse().unwrap(),
    };
    let unreachable = w.delivery(endpoint, "a", json!({ "n": 2 })).await;
    let done = deliver_due_for(&w.state, w.tenant, Some(nowhere)).await.unwrap();
    assert_eq!(done.failed, 1);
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
    let mut queued = Vec::new();
    for n in 0..4 {
        queued.push(w.delivery(endpoint, "a", json!({ "n": n })).await);
        // in a known order
        sqlx::query(
            "update public.webhook_deliveries set next_attempt_at = now() - make_interval(secs => $2) where id = $1",
        )
        .bind(queued[n as usize])
        .bind(f64::from(10 - n))
        .execute(&w.admin)
        .await
        .unwrap();
    }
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
    // a delivery queued for an endpoint that is off is parked on the next run, never sent
    let after = w.delivery(endpoint, "a", json!({ "n": 9 })).await;
    assert_eq!(
        w.run().await,
        Delivered {
            dead: 1,
            ..Default::default()
        }
    );
    assert_eq!(w.row(after).await.0, "dead");
    assert_eq!(w.arrived().len(), 2);
    w.done().await;
}

#[tokio::test]
async fn an_address_that_is_not_allowed_is_never_called_and_its_endpoint_is_switched_off() {
    let w = world().await;
    // The schema refuses the plainest of these when an endpoint is saved; these are ones it takes. The first is
    // an internal name. The second is a public-looking name that, in this test, is not the stand-in: it is
    // resolved for real, and `.invalid` never resolves, which is a failure to retry and not a blocked address.
    let internal = w.endpoint("https://hooks.partner.corp/in").await;
    let blocked = w.delivery(internal, "a", json!({ "n": 1 })).await;
    let second = w.delivery(internal, "a", json!({ "n": 2 })).await;
    let unresolvable = w.endpoint("https://hooks.nowhere.invalid/in").await;
    let retried = w.delivery(unresolvable, "a", json!({ "n": 3 })).await;

    let done = w.run().await;
    assert_eq!(
        done,
        Delivered {
            delivered: 0,
            failed: 1,
            dead: 2,
            switched_off: 1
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

    let (status, attempts, _, error, _) = w.row(retried).await;
    assert_eq!(
        (status.as_str(), attempts, error.as_deref()),
        ("pending", 1, Some("host did not resolve"))
    );
    assert!(
        w.endpoint_row(unresolvable).await.0,
        "a name that does not resolve today is not a reason to switch off"
    );

    // The stand-in is for one host name only: another name pointing nowhere special is still resolved for real.
    let other = w.endpoint("https://other-host.invalid/in").await;
    let not_stood_in = w.delivery(other, "a", json!({ "n": 4 })).await;
    w.run().await;
    assert_eq!(w.row(not_stood_in).await.3.as_deref(), Some("host did not resolve"));
    assert!(w.arrived().is_empty());
    w.done().await;
}

#[tokio::test]
async fn deliveries_are_kept_to_their_own_organisation_and_a_stopping_service_leaves_the_rest() {
    let w = world().await;
    let endpoint = w.endpoint(&w.url("/in")).await;
    let delivery = w.delivery(endpoint, "a", json!({ "n": 1 })).await;
    // a delivery whose row names another organisation than its endpoint's is not sent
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
    let done = deliver_due_for(&w.state, other, Some(w.stand_in.clone()))
        .await
        .unwrap();
    assert_eq!(done, Delivered::default());
    assert!(w.arrived().is_empty());

    // the service is stopping: the run says so and sends nothing; the next run delivers
    let stopping = state(2).await;
    stopping.begin_shutdown();
    let cut_short = deliver_due_for(&stopping, w.tenant, Some(w.stand_in.clone())).await;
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
