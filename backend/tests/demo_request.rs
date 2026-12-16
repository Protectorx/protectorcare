//! `submit-demo-request`: the public "Book a demo" and "Contact sales" form.

mod common;
mod forms_world;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use forms_world::{Arg, World};
use http_body_util::BodyExt;
use protectorcare_api::app;
use reqwest::Url;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

const URI: &str = "/functions/v1/submit-demo-request";
const IP_HEADER: &str = "x-test-client-ip";

/// The tests that need the platform organisation (there may be only one), or need there to be none, take turns.
static PLATFORM: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn config() -> protectorcare_api::config::Config {
    let mut config = common::config();
    config.client_ip_header = Some(IP_HEADER.into());
    config
}

/// A stored request: name, email, phone, company, message, source, plan interest, lead.
type Stored = (
    String,
    String,
    String,
    String,
    Option<String>,
    String,
    Option<String>,
    Option<Uuid>,
);

struct Demo {
    w: World,
    /// Networks this test counted requests under.
    networks: Mutex<Vec<String>>,
    /// Demo requests it stored.
    requests: Mutex<Vec<Uuid>>,
}

impl std::ops::Deref for Demo {
    type Target = World;
    fn deref(&self) -> &World {
        &self.w
    }
}

async fn world_with(config: protectorcare_api::config::Config) -> Demo {
    Demo {
        w: World::new(common::state_with(config, 4).await, common::admin().await).await,
        networks: Mutex::default(),
        requests: Mutex::default(),
    }
}

async fn world() -> Demo {
    world_with(config()).await
}

/// An IPv6 network no other test uses, and an address in it.
fn network() -> (String, String) {
    let b = Uuid::new_v4().into_bytes();
    let prefix = format!(
        "2001:db8:{:x}:{:x}",
        u16::from(b[0]) << 8 | u16::from(b[1]),
        u16::from(b[2]) << 8 | u16::from(b[3])
    );
    (format!("{prefix}::/64"), format!("{prefix}::{:x}", b[4]))
}

fn form(email: &str) -> Value {
    json!({ "name": "  Ada Lovelace ", "email": email, "phone": "+61 2 9999 0000", "company": "Analytical Engines",
            "message": "", "source": "demo", "plan_interest": null, "turnstile_token": "a-token" })
}

fn email() -> String {
    format!("Demo-{}@Example.test", Uuid::new_v4().simple())
}

impl Demo {
    /// Send the form from `address`, recording the network for clean-up.
    async fn send_raw(&self, address: &str, body: Body) -> (StatusCode, Value) {
        let net: std::net::IpAddr = address.parse().unwrap();
        let bucket = match net {
            std::net::IpAddr::V4(v4) => v4.to_string(),
            std::net::IpAddr::V6(v6) => {
                let s = v6.segments();
                format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
            }
        };
        self.networks.lock().unwrap().push(bucket);
        let request = Request::builder()
            .method("POST")
            .uri(URI)
            .header("content-type", "application/json")
            .header(IP_HEADER, address)
            .body(body)
            .unwrap();
        let res = app(self.state.clone()).oneshot(request).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let out: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if let Some(id) = out.get("id").and_then(Value::as_str) {
            self.requests.lock().unwrap().push(id.parse().unwrap());
        }
        (status, out)
    }

    async fn send(&self, address: &str, body: Value) -> (StatusCode, Value) {
        self.send_raw(address, Body::from(body.to_string())).await
    }

    /// The platform organisation, flagged for this test only.
    async fn platform(&self) -> Uuid {
        let existing: Option<Uuid> = sqlx::query_scalar("select id from public.tenants where is_platform")
            .fetch_optional(&self.admin)
            .await
            .unwrap();
        assert!(
            existing.is_none(),
            "another session's platform organisation is in the development database; try again"
        );
        self.w
            .tenant_with(", plan, is_platform", ", 'enterprise', true", vec![])
            .await
    }

    async fn stored(&self, id: Uuid) -> Stored {
        sqlx::query_as(
            "select name, email, phone, company, message, source, plan_interest, lead_id from public.demo_requests \
              where id = $1",
        )
        .bind(id)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    async fn requests_for(&self, email: &str) -> i64 {
        sqlx::query_scalar("select count(*) from public.demo_requests where email = $1")
            .bind(email)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    async fn done(self) {
        let networks = self.networks.lock().unwrap().clone();
        let requests = self.requests.lock().unwrap().clone();
        sqlx::query(
            "delete from public.rate_limit_log where endpoint in ('demo-request:ip', 'demo-request:ip-attempt') \
                and identifier = any($1)",
        )
        .bind(&networks)
        .execute(&self.admin)
        .await
        .unwrap();
        sqlx::query("delete from public.demo_requests where id = any($1)")
            .bind(&requests)
            .execute(&self.admin)
            .await
            .unwrap();
        // the platform organisation, and its leads and notifications with it
        self.w.done().await;
    }
}

#[tokio::test]
async fn a_request_is_stored_and_becomes_a_lead() {
    let _turn = PLATFORM.lock().await;
    let d = world().await;
    let platform = d.platform().await;
    let (_, address) = network();
    let email = email();

    let (status, out) = d.send(&address, form(&email)).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    // only what the form reads: no lead id, no count of who was told
    let id: Uuid = out["id"].as_str().unwrap().parse().unwrap();
    assert_eq!(out, json!({ "ok": true, "id": id }));
    let (name, stored_email, phone, company, message, source, plan, lead) = d.stored(id).await;
    assert_eq!(
        (
            name.as_str(),
            stored_email,
            phone.as_str(),
            company.as_str(),
            message,
            source.as_str(),
            plan
        ),
        (
            "Ada Lovelace",
            email.to_lowercase(),
            "+61 2 9999 0000",
            "Analytical Engines",
            None,
            "demo",
            None
        )
    );
    // the schema's trigger made the lead in the platform organisation's CRM
    let (lead_tenant, lead_source, request): (Uuid, String, Uuid) =
        sqlx::query_as("select tenant_id, source, demo_request_id from public.leads where id = $1")
            .bind(lead.unwrap())
            .fetch_one(&d.admin)
            .await
            .unwrap();
    assert_eq!(
        (lead_tenant, lead_source.as_str(), request),
        (platform, "website_demo", id)
    );

    // contact sales, for a plan
    let mut sales = form(&email);
    sales["source"] = json!("contact_sales");
    sales["plan_interest"] = json!("enterprise");
    sales["message"] = json!("  50 sites  ");
    let (status, out) = d.send(&address, sales).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let (_, _, _, _, message, source, plan, lead) = d.stored(out["id"].as_str().unwrap().parse().unwrap()).await;
    assert_eq!(
        (message.as_deref(), source.as_str(), plan.as_deref()),
        (Some("50 sites"), "contact_sales", Some("enterprise"))
    );
    let lead_source: String = sqlx::query_scalar("select source from public.leads where id = $1")
        .bind(lead.unwrap())
        .fetch_one(&d.admin)
        .await
        .unwrap();
    assert_eq!(lead_source, "website_contact_sales");
    d.done().await;
}

#[tokio::test]
async fn with_no_platform_organisation_the_request_is_refused_and_not_kept() {
    let _turn = PLATFORM.lock().await;
    let d = world().await;
    let exists: bool = sqlx::query_scalar("select exists (select 1 from public.tenants where is_platform)")
        .fetch_one(&d.admin)
        .await
        .unwrap();
    if exists {
        eprintln!("another session's platform organisation is in the database: this case cannot be checked now");
        d.done().await;
        return;
    }
    let email = email();
    let (_, address) = network();
    let (status, out) = d.send(&address, form(&email)).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "routing_unavailable",
                    "message": "We couldn't pass your request to our team. Please try again later or use the Contact page." })
        )
    );
    assert_eq!(d.requests_for(&email.to_lowercase()).await, 0);
    d.done().await;
}

#[tokio::test]
async fn bodies_and_fields_that_are_refused() {
    let d = world().await;
    let (_, address) = network();
    let invalid_json = json!({ "error": "invalid_json" });
    for body in ["null", "[]", "\"text\"", "7", "{not json", ""] {
        let (status, out) = d.send_raw(&address, Body::from(body)).await;
        assert_eq!((status, &out), (StatusCode::BAD_REQUEST, &invalid_json), "{body}");
    }
    let (status, out) = d.send_raw(&address, Body::from(vec![b' '; 40 * 1024])).await;
    assert_eq!(
        (status, out),
        (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "payload_too_large" }))
    );

    let email = email();
    for (field, value, error, message) in [
        // the database's own rule: at least two characters (the edge function let one through to it)
        ("name", json!(" A "), "invalid_name", "Full name is required."),
        ("name", json!(null), "invalid_name", "Full name is required."),
        (
            "email",
            json!("not-an-email"),
            "invalid_email",
            "Please enter a valid email address.",
        ),
        (
            "email",
            json!("@example.com"),
            "invalid_email",
            "Please enter a valid email address.",
        ),
        (
            "phone",
            json!("12-34"),
            "invalid_phone",
            "Please enter a valid phone number.",
        ),
        ("company", json!(""), "invalid_company", "Company name is required."),
        (
            "message",
            json!("m".repeat(1001)),
            "message_too_long",
            "Message is too long (1000 characters max).",
        ),
        ("source", json!("newsletter"), "invalid_source", "Please try again."),
        ("plan_interest", json!("free"), "invalid_plan", "Please try again."),
        (
            "company",
            json!("A\u{0}B"),
            "invalid_request",
            "Please check your details and try again.",
        ),
    ] {
        let mut body = form(&email);
        body[field] = value;
        let (status, out) = d.send(&address, body).await;
        assert_eq!(
            (status, out),
            (StatusCode::BAD_REQUEST, json!({ "error": error, "message": message })),
            "{field}"
        );
    }
    // nothing was counted against the network: the form is checked first
    let networks = d.networks.lock().unwrap().clone();
    let counted: i64 = sqlx::query_scalar(
        "select count(*) from public.rate_limit_log where endpoint like 'demo-request:%' and identifier = any($1)",
    )
    .bind(networks)
    .fetch_one(&d.admin)
    .await
    .unwrap();
    assert_eq!(counted, 0);
    assert_eq!(d.requests_for(&email.to_lowercase()).await, 0);
    d.done().await;
}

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

async fn with_turnstile(stub: Arc<Turnstile>) -> Demo {
    let mut config = config();
    config.turnstile_secret = Some("turnstile-test-secret".into());
    config.turnstile_verify_url = turnstile_stub(stub).await;
    world_with(config).await
}

#[tokio::test]
async fn ten_an_hour_from_a_network_and_ipv6_counts_its_64() {
    let _turn = PLATFORM.lock().await;
    let stub = Arc::new(Turnstile::default());
    let d = with_turnstile(stub.clone()).await;
    d.platform().await;
    let (_, first) = network();
    let prefix = first.rsplit_once("::").unwrap().0.to_string();
    let mut address = 0;
    let mut next = || {
        // a new address each time, all in one /64
        address += 1;
        format!("{prefix}::{address:x}")
    };
    // attempts that fail the spam check (a shared address's other users, say) do not use up the network's allowance
    *stub.answer.lock().unwrap() = json!({ "success": false, "error-codes": ["invalid-input-response"] });
    for i in 0..12 {
        let (status, out) = d.send(&next(), form(&email())).await;
        assert_eq!(
            (status, &out["error"]),
            (StatusCode::FORBIDDEN, &json!("captcha_failed")),
            "{i}"
        );
    }
    *stub.answer.lock().unwrap() = json!({ "success": true, "action": "demo_request" });
    for i in 0..10 {
        let (status, out) = d.send(&next(), form(&email())).await;
        assert_eq!(status, StatusCode::OK, "{i}: {out}");
    }
    let (status, out) = d.send(&format!("{prefix}:1:2:3:4"), form(&email())).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "rate_limited", "message": "Too many requests from your network. Please try again later." })
        )
    );
    // Cloudflare was asked for each of them: the allowance counts only requests that pass
    assert_eq!(stub.seen.lock().unwrap().len(), 23);
    // another network is not held back
    let (_, elsewhere) = network();
    let (status, _) = d.send(&elsewhere, form(&email())).await;
    assert_eq!(status, StatusCode::OK);
    let ipv4 = format!("198.51.100.{}", Uuid::new_v4().as_bytes()[0]);
    let (status, _) = d.send(&ipv4, form(&email())).await;
    assert_eq!(status, StatusCode::OK);
    d.done().await;
}

#[tokio::test]
async fn attempts_from_a_network_are_limited_before_cloudflare_is_asked() {
    let stub = Arc::new(Turnstile::default());
    *stub.answer.lock().unwrap() = json!({ "success": false, "error-codes": ["invalid-input-response"] });
    let d = with_turnstile(stub.clone()).await;
    let (bucket, first) = network();
    let prefix = first.rsplit_once("::").unwrap().0.to_string();
    let email = email();
    // 597 attempts this hour already, then three more that fail the spam check, from addresses in the one /64
    sqlx::query(
        "insert into public.rate_limit_log (identifier, endpoint) \
         select $1, 'demo-request:ip-attempt' from generate_series(1, 597)",
    )
    .bind(&bucket)
    .execute(&d.admin)
    .await
    .unwrap();
    for i in 0..3 {
        let (status, out) = d.send(&format!("{prefix}::{:x}", i + 1), form(&email)).await;
        assert_eq!(
            (status, &out["error"]),
            (StatusCode::FORBIDDEN, &json!("captcha_failed")),
            "{i}"
        );
    }
    let (status, out) = d.send(&format!("{prefix}::ffff"), form(&email)).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "rate_limited", "message": "Too many requests from your network. Please try again later." })
        )
    );
    // over the limit, Cloudflare is not asked
    assert_eq!(stub.seen.lock().unwrap().len(), 3);
    assert_eq!(d.requests_for(&email.to_lowercase()).await, 0);
    d.done().await;
}

#[tokio::test]
async fn the_spam_check_is_asked_for_this_form() {
    let stub = Arc::new(Turnstile::default());
    let d = with_turnstile(stub.clone()).await;
    let email = email();
    // no answer: refused without asking Cloudflare
    let mut body = form(&email);
    body.as_object_mut().unwrap().remove("turnstile_token");
    let (_, address) = network();
    let (status, out) = d.send(&address, body).await;
    assert_eq!(
        (status, &out["error"]),
        (StatusCode::BAD_REQUEST, &json!("captcha_required"))
    );
    assert!(stub.seen.lock().unwrap().is_empty());
    // solved, but on another form (or on none)
    for answer in [
        json!({ "success": true, "action": "signup" }),
        json!({ "success": true }),
    ] {
        *stub.answer.lock().unwrap() = answer.clone();
        let (status, out) = d.send(&address, form(&email)).await;
        assert_eq!(
            (status, &out["error"]),
            (StatusCode::FORBIDDEN, &json!("captcha_failed")),
            "{answer}"
        );
    }
    let seen = stub.seen.lock().unwrap().last().cloned().unwrap();
    assert_eq!(
        (seen["secret"].as_str(), seen["response"].as_str()),
        ("turnstile-test-secret", "a-token")
    );
    assert_eq!(
        seen["remoteip"].parse::<std::net::IpAddr>().unwrap(),
        address.parse::<std::net::IpAddr>().unwrap()
    );
    assert_eq!(d.requests_for(&email.to_lowercase()).await, 0);
    d.done().await;
}

#[tokio::test]
async fn the_database_limit_per_email_address_still_applies() {
    let d = world().await;
    let email = email();
    let lower = email.to_lowercase();
    // five requests from this address in the last hour, put in directly
    let mut earlier = Vec::new();
    for _ in 0..5 {
        let id = Uuid::new_v4();
        d.raw(
            "insert into public.demo_requests (id, name, email, phone, company) \
             values ($1, 'Earlier', $2, '0400000000', 'Co')",
            vec![Arg::Id(id), Arg::Text(lower.clone())],
        )
        .await;
        earlier.push(id);
    }
    d.requests.lock().unwrap().extend(earlier);
    let (_, address) = network();
    let (status, out) = d.send(&address, form(&email)).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "rate_limited",
                    "message": "We've already received several requests for this email. We'll be in touch." })
        )
    );
    assert_eq!(d.requests_for(&lower).await, 5);
    d.done().await;
}
