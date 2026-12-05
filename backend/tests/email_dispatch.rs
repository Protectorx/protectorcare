//! The email dispatcher and the unsubscribe endpoint, against the development database and a stand-in for SES.

mod common;

use axum::http::{HeaderMap, StatusCode};
use common::{admin, call};
use protectorcare_api::email_dispatch::{Outcome, drain};
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

/// The queues are shared, so these tests run one at a time, each starting from empty queues.
static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Default)]
struct Ses {
    /// (status, body) answers to give, in order; when empty, every request succeeds.
    script: Mutex<Vec<(u16, Value)>>,
    seen: Mutex<Vec<(HeaderMap, Value)>>,
    /// How long each answer takes.
    delay_ms: std::sync::atomic::AtomicU64,
}

impl Ses {
    fn bodies(&self) -> Vec<Value> {
        self.seen.lock().unwrap().iter().map(|(_, body)| body.clone()).collect()
    }
}

async fn ses_stub(ses: Arc<Ses>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let router = axum::Router::new().route(
        "/v2/email/outbound-emails",
        axum::routing::post(move |headers: HeaderMap, body: String| {
            let ses = ses.clone();
            async move {
                let n = {
                    let mut seen = ses.seen.lock().unwrap();
                    seen.push((headers, serde_json::from_str(&body).unwrap()));
                    seen.len()
                };
                let delay = ses.delay_ms.load(std::sync::atomic::Ordering::Relaxed);
                tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
                let (status, answer) = {
                    let mut script = ses.script.lock().unwrap();
                    if script.is_empty() {
                        (200, json!({ "MessageId": format!("ses-{n}") }))
                    } else {
                        script.remove(0)
                    }
                };
                // an answer's "header_type" is sent as SES's error-type header, not in the body
                let mut headers = HeaderMap::new();
                let mut answer = answer;
                if let Some(kind) = answer.as_object_mut().and_then(|o| o.remove("header_type")) {
                    headers.insert("x-amzn-errortype", kind.as_str().unwrap().parse().unwrap());
                }
                (StatusCode::from_u16(status).unwrap(), headers, axum::Json(answer))
            }
        }),
    );
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

struct World {
    state: AppState,
    admin: PgPool,
    ses: Arc<Ses>,
    _turn: tokio::sync::MutexGuard<'static, ()>,
}

async fn world_with(configure: impl FnOnce(&mut protectorcare_api::config::Config)) -> World {
    let turn = ONE_AT_A_TIME.lock().await;
    let admin = admin().await;
    for queue in ["auth_emails", "transactional_emails"] {
        // make sure the queue exists, then empty it
        sqlx::query("select public.read_email_batch($1, 0, 0)")
            .bind(queue)
            .execute(&admin)
            .await
            .unwrap();
        sqlx::query("select pgmq.purge_queue($1)")
            .bind(queue)
            .execute(&admin)
            .await
            .unwrap();
    }
    sqlx::query(
        "update public.email_send_state set retry_after_until = null, batch_size = 10, send_delay_ms = 0 where id = 1",
    )
    .execute(&admin)
    .await
    .unwrap();
    let ses = Arc::new(Ses::default());
    let mut config = common::config();
    config.ses_access_key_id = Some("AKIDTEST".into());
    config.ses_secret_access_key = Some("test-secret-access-key".into());
    config.ses_endpoint = Some(ses_stub(ses.clone()).await);
    configure(&mut config);
    World {
        state: common::state_with(config, 4).await,
        admin,
        ses,
        _turn: turn,
    }
}

async fn world() -> World {
    world_with(|_| {}).await
}

fn address() -> String {
    format!("mail-{}@example.test", Uuid::new_v4())
}

/// A queued message. Returns its message id.
async fn enqueue(admin: &PgPool, queue: &str, to: &str, extra: Value) -> String {
    let message_id = Uuid::new_v4().to_string();
    let mut payload = json!({
        "message_id": message_id,
        "to": to,
        "from": "ProtectorCare <noreply@notify.prtcas.com.au>",
        "subject": "Hello",
        "html": "<p>Hello</p>",
        "text": "Hello",
        "label": "test",
        "queued_at": chrono::Utc::now(),
    });
    for (key, value) in extra.as_object().unwrap() {
        if value.is_null() {
            payload.as_object_mut().unwrap().remove(key);
        } else {
            payload[key] = value.clone();
        }
    }
    sqlx::query("select public.enqueue_email($1, $2)")
        .bind(queue)
        .bind(payload)
        .execute(admin)
        .await
        .unwrap();
    message_id
}

/// The statuses logged for a message, oldest first.
async fn logged(admin: &PgPool, message_id: &str) -> Vec<String> {
    sqlx::query_as::<_, (String,)>(
        "select status from public.email_send_log where message_id = $1 order by created_at, id",
    )
    .bind(message_id)
    .fetch_all(admin)
    .await
    .unwrap()
    .into_iter()
    .map(|(s,)| s)
    .collect()
}

async fn queued(admin: &PgPool, queue: &str) -> i64 {
    let (n,): (i64,) = sqlx::query_as(sqlx::AssertSqlSafe(format!("select count(*) from pgmq.q_{queue}")))
        .fetch_one(admin)
        .await
        .unwrap();
    n
}

async fn dead_letters(admin: &PgPool, queue: &str, message_id: &str) -> i64 {
    let table = format!("pgmq.q_{queue}_dlq");
    let (exists,): (bool,) = sqlx::query_as("select to_regclass($1) is not null")
        .bind(&table)
        .fetch_one(admin)
        .await
        .unwrap();
    if !exists {
        return 0;
    }
    let (n,): (i64,) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "select count(*) from {table} where message ->> 'message_id' = $1"
    )))
    .bind(message_id)
    .fetch_one(admin)
    .await
    .unwrap();
    n
}

/// Make a claimed message visible again at once, as it would be after its claim runs out.
async fn release(admin: &PgPool, queue: &str) {
    sqlx::query(sqlx::AssertSqlSafe(format!("update pgmq.q_{queue} set vt = now()")))
        .execute(admin)
        .await
        .unwrap();
}

async fn clear_pause(admin: &PgPool) {
    sqlx::query("update public.email_send_state set retry_after_until = null where id = 1")
        .execute(admin)
        .await
        .unwrap();
}

/// How many seconds from now sending is paused for (0 when it is not).
async fn paused_for(admin: &PgPool) -> f64 {
    let (seconds,): (Option<f64>,) = sqlx::query_as(
        "select extract(epoch from retry_after_until - now())::float8 from public.email_send_state where id = 1",
    )
    .fetch_one(admin)
    .await
    .unwrap();
    seconds.unwrap_or(0.0).max(0.0)
}

#[tokio::test]
async fn a_queued_email_is_signed_sent_logged_and_removed() {
    let w = world_with(|c| c.ses_configuration_set = Some("platform-events".into())).await;
    let to = address();
    let id = enqueue(
        &w.admin,
        "auth_emails",
        &to,
        json!({ "label": "recovery", "subject": "Reset your password" }),
    )
    .await;

    assert_eq!(drain(&w.state).await.unwrap(), Outcome { sent: 1, stopped: None });

    let seen = w.ses.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    let (headers, body) = &seen[0];
    let authorization = headers["authorization"].to_str().unwrap();
    let date = &headers["x-amz-date"].to_str().unwrap()[..8];
    assert!(
        authorization.starts_with(&format!(
            "AWS4-HMAC-SHA256 Credential=AKIDTEST/{date}/ap-southeast-2/ses/aws4_request, \
             SignedHeaders=content-type;host;x-amz-date, Signature="
        )),
        "{authorization}"
    );
    assert!(!authorization.contains("test-secret-access-key"));
    assert_eq!(
        body["FromEmailAddress"],
        "\"ProtectorCare\" <noreply@notify.prtcas.com.au>"
    );
    assert_eq!(body["Destination"]["ToAddresses"], json!([to]));
    assert_eq!(body["Content"]["Simple"]["Subject"]["Data"], "Reset your password");
    assert_eq!(body["Content"]["Simple"]["Body"]["Html"]["Data"], "<p>Hello</p>");
    assert_eq!(body["Content"]["Simple"]["Body"]["Text"]["Data"], "Hello");
    assert_eq!(body["ConfigurationSetName"], "platform-events");
    // an account email carries no unsubscribe header and no tenant tag
    assert!(body["Content"]["Simple"].get("Headers").is_none() && body.get("EmailTags").is_none());

    assert_eq!(logged(&w.admin, &id).await, ["sent"]);
    let (provider, kind, template): (Option<String>, Option<String>, String) = sqlx::query_as(
        "select provider_message_id, sender_kind, template_name from public.email_send_log where message_id = $1",
    )
    .bind(&id)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        (provider.as_deref(), kind.as_deref(), template.as_str()),
        (Some("ses-1"), Some("platform"), "recovery")
    );
    assert_eq!(queued(&w.admin, "auth_emails").await, 0);
    // nothing left to do
    assert_eq!(drain(&w.state).await.unwrap(), Outcome::default());
    assert_eq!(w.ses.bodies().len(), 1);
}

#[tokio::test]
async fn without_credentials_nothing_is_sent_and_nothing_is_lost() {
    let w = world_with(|c| {
        c.ses_access_key_id = None;
        c.ses_secret_access_key = None;
    })
    .await;
    let id = enqueue(&w.admin, "auth_emails", &address(), json!({})).await;
    assert_eq!(
        drain(&w.state).await.unwrap(),
        Outcome {
            sent: 0,
            stopped: Some("ses_not_configured")
        }
    );
    assert!(w.ses.bodies().is_empty());
    assert_eq!(queued(&w.admin, "auth_emails").await, 1);
    assert!(logged(&w.admin, &id).await.is_empty());
}

#[tokio::test]
async fn account_emails_go_first() {
    let w = world().await;
    let (later, first) = (address(), address());
    enqueue(&w.admin, "transactional_emails", &later, json!({})).await;
    enqueue(&w.admin, "auth_emails", &first, json!({})).await;
    assert_eq!(drain(&w.state).await.unwrap().sent, 2);
    let order: Vec<Value> = w
        .ses
        .bodies()
        .iter()
        .map(|b| b["Destination"]["ToAddresses"][0].clone())
        .collect();
    assert_eq!(order, [json!(first), json!(later)]);
}

#[tokio::test]
async fn an_email_is_sent_at_most_once() {
    let w = world().await;
    // already logged as sent (a worker sent it and lost its claim before removing it)
    let to = address();
    let sent_before = enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
    sqlx::query("insert into public.email_send_log (message_id, template_name, recipient_email, status) values ($1, 'test', $2, 'sent')")
        .bind(&sent_before)
        .bind(&to)
        .execute(&w.admin)
        .await
        .unwrap();
    // the same logical email queued twice under one idempotency key
    let key = format!("invoice-{}", Uuid::new_v4());
    let first = enqueue(&w.admin, "transactional_emails", &to, json!({ "idempotency_key": key })).await;
    let second = enqueue(&w.admin, "transactional_emails", &to, json!({ "idempotency_key": key })).await;

    assert_eq!(drain(&w.state).await.unwrap().sent, 1);
    assert_eq!(w.ses.bodies().len(), 1);
    assert_eq!(logged(&w.admin, &sent_before).await, ["sent"]);
    assert_eq!(logged(&w.admin, &first).await, ["sent"]);
    assert_eq!(logged(&w.admin, &second).await, ["duplicate"]);
    assert_eq!(queued(&w.admin, "transactional_emails").await, 0);
}

#[tokio::test]
async fn a_suppressed_recipient_gets_nothing_but_an_unsubscribe_does_not_stop_account_emails() {
    let w = world().await;
    let (unsubscribed, bounced) = (address(), address());
    for (email, reason) in [(&unsubscribed, "unsubscribe"), (&bounced, "bounce")] {
        sqlx::query("insert into public.suppressed_emails (email, reason) values ($1, $2)")
            .bind(email)
            .bind(reason)
            .execute(&w.admin)
            .await
            .unwrap();
    }
    // the list is matched without regard to letter case
    let shouting = unsubscribed.to_uppercase();
    let marketing = enqueue(&w.admin, "transactional_emails", &shouting, json!({})).await;
    let reset = enqueue(&w.admin, "auth_emails", &unsubscribed, json!({})).await;
    let reset_to_bounced = enqueue(&w.admin, "auth_emails", &bounced, json!({})).await;
    let to_bounced = enqueue(&w.admin, "transactional_emails", &bounced, json!({})).await;

    assert_eq!(drain(&w.state).await.unwrap().sent, 1);
    assert_eq!(w.ses.bodies().len(), 1);
    assert_eq!(w.ses.bodies()[0]["Destination"]["ToAddresses"], json!([unsubscribed]));
    assert_eq!(logged(&w.admin, &reset).await, ["sent"]);
    for id in [&marketing, &reset_to_bounced, &to_bounced] {
        assert_eq!(logged(&w.admin, id).await, ["suppressed"]);
    }
    assert_eq!(
        queued(&w.admin, "transactional_emails").await + queued(&w.admin, "auth_emails").await,
        0
    );
}

/// A tenant with a sending domain in the given state. Returns the tenant id.
async fn tenant_with_domain(admin: &PgPool, status: &str, paused: bool) -> (Uuid, String) {
    let tenant = Uuid::new_v4();
    // a reserved example domain: nothing real can be reached at it
    let domain = format!("care-{}.example.com", tenant.simple());
    let mut tx = admin.begin().await.unwrap();
    // fixtures only: the guards on these tables are not what is under test
    sqlx::query("set local session_replication_role = replica")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Acme Care', $2)")
        .bind(tenant)
        .bind(format!("acme-{}", tenant.simple()))
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "insert into public.tenant_email_domains (tenant_id, domain, mail_from_domain, from_local_part, reply_to, \
                                                  configuration_set, status, paused_at) \
         values ($1, $2, $3, 'hello', $4, 'tenant-events', $5, case when $6 then now() end)",
    )
    .bind(tenant)
    .bind(&domain)
    .bind(format!("bounce.{domain}"))
    .bind(format!("office@{domain}"))
    .bind(status)
    .bind(paused)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    (tenant, domain)
}

#[tokio::test]
async fn mail_goes_out_under_a_tenants_domain_only_when_the_database_says_it_is_theirs_and_verified() {
    let w = world().await;
    let (verified, verified_domain) = tenant_with_domain(&w.admin, "verified", false).await;
    let (pending, pending_domain) = tenant_with_domain(&w.admin, "pending", false).await;
    let no_domain = Uuid::new_v4();
    let to = address();
    // every one of these asks to be sent from the verified tenant's address
    let claimed = format!("Acme Care <hello@{verified_domain}>");

    let cases = [
        ("the tenant itself", json!({ "tenant_id": verified, "from": claimed })),
        (
            "a tenant whose domain is not verified",
            json!({ "tenant_id": pending, "from": claimed }),
        ),
        (
            "a tenant with no domain",
            json!({ "tenant_id": no_domain, "from": claimed }),
        ),
        ("no tenant at all", json!({ "from": claimed })),
        (
            "a tenant id that is not one",
            json!({ "tenant_id": "not-a-uuid", "from": claimed }),
        ),
        (
            "a platform notice about the tenant",
            json!({ "tenant_id": verified, "from": claimed, "label": "billing_grace_day_3" }),
        ),
        (
            "a platform notice by category",
            json!({ "tenant_id": verified, "from": claimed, "email_category": "platform" }),
        ),
    ];
    for (_, extra) in &cases {
        enqueue(&w.admin, "transactional_emails", &to, extra.clone()).await;
    }
    // an account email never goes from a tenant's domain, even for that tenant
    enqueue(
        &w.admin,
        "auth_emails",
        &to,
        json!({ "tenant_id": verified, "from": claimed }),
    )
    .await;

    assert_eq!(drain(&w.state).await.unwrap().sent, cases.len() + 1);
    let bodies = w.ses.bodies();
    let platform = "\"Acme Care\" <noreply@notify.prtcas.com.au>";
    assert_eq!(bodies[0]["FromEmailAddress"], platform, "the account email");
    assert!(bodies[0].get("ConfigurationSetName").is_none());

    let own = &bodies[1];
    assert_eq!(
        own["FromEmailAddress"],
        format!("\"Acme Care\" <hello@{verified_domain}>")
    );
    assert_eq!(own["ConfigurationSetName"], "tenant-events");
    assert_eq!(own["ReplyToAddresses"], json!([format!("office@{verified_domain}")]));
    assert_eq!(own["EmailTags"], json!([{ "Name": "tenant_id", "Value": verified }]));
    for (index, (what, _)) in cases.iter().enumerate().skip(1) {
        let body = &bodies[index + 1];
        assert_eq!(body["FromEmailAddress"], platform, "{what}");
        assert!(body.get("ConfigurationSetName").is_none(), "{what}");
    }
    // the unverified tenant's reply-to is still honoured: replies go to them, the sender is the platform
    assert_eq!(
        bodies[2]["ReplyToAddresses"],
        json!([format!("office@{pending_domain}")])
    );

    let kinds: Vec<(Option<String>, Option<Uuid>)> = sqlx::query_as(
        "select sender_kind, tenant_id from public.email_send_log where recipient_email = $1 and status = 'sent' \
          order by created_at, id",
    )
    .bind(&to)
    .fetch_all(&w.admin)
    .await
    .unwrap();
    assert_eq!(kinds[1], (Some("tenant".into()), Some(verified)));
    assert_eq!(
        kinds
            .iter()
            .filter(|(kind, _)| kind.as_deref() == Some("tenant"))
            .count(),
        1
    );
}

#[tokio::test]
async fn nothing_in_a_message_can_add_a_recipient_a_header_or_a_second_line() {
    let w = world().await;
    let (tenant, domain) = tenant_with_domain(&w.admin, "verified", false).await;
    let to = address();
    let cases = [
        // a usable reply-to of the message's own wins over the tenant's
        (
            json!({ "tenant_id": tenant, "reply_to": "desk@elsewhere.example.test" }),
            json!(["desk@elsewhere.example.test"]),
        ),
        // one that is a list, or carries a line break, is dropped, and the tenant's is used
        (
            json!({ "tenant_id": tenant, "reply_to": "a@x.example.test, b@y.example.test" }),
            json!([format!("office@{domain}")]),
        ),
        (
            json!({ "tenant_id": tenant, "reply_to": "a@x.example.test\r\nBcc: b@y.example.test" }),
            json!([format!("office@{domain}")]),
        ),
        // and with no tenant there is then none
        (json!({ "reply_to": "Someone <a@x.example.test>" }), Value::Null),
    ];
    for (extra, _) in &cases {
        let mut extra = extra.clone();
        extra["subject"] = json!("Hello\r\nBcc: b@y.example.test\tthere");
        extra["unsubscribe_token"] = json!("x>\r\nBcc: <b@y.example.test");
        enqueue(&w.admin, "transactional_emails", &to, extra).await;
    }
    assert_eq!(drain(&w.state).await.unwrap().sent, cases.len());
    for (body, (extra, reply_to)) in w.ses.bodies().iter().zip(&cases) {
        assert_eq!(
            body.get("ReplyToAddresses").cloned().unwrap_or(Value::Null),
            *reply_to,
            "{extra}"
        );
        assert_eq!(
            body["Content"]["Simple"]["Subject"]["Data"],
            "Hello  Bcc: b@y.example.test there"
        );
        // a token that is not made of token characters is not put in a header
        assert!(body["Content"]["Simple"].get("Headers").is_none(), "{body}");
        let all = body.to_string();
        assert!(!all.contains("\\r") && !all.contains("\\n"), "{all}");
    }
}

#[tokio::test]
async fn mail_for_a_paused_tenant_domain_is_held_not_sent() {
    let w = world().await;
    let (paused, _) = tenant_with_domain(&w.admin, "verified", true).await;
    let to = address();
    let campaign = enqueue(
        &w.admin,
        "transactional_emails",
        &to,
        json!({ "tenant_id": paused, "email_category": "crm" }),
    )
    .await;
    // ordinary mail of the same tenant still goes, from the platform sender
    enqueue(&w.admin, "transactional_emails", &to, json!({ "tenant_id": paused })).await;

    assert_eq!(drain(&w.state).await.unwrap().sent, 1);
    assert_eq!(w.ses.bodies().len(), 1);
    assert_eq!(
        w.ses.bodies()[0]["FromEmailAddress"],
        "\"ProtectorCare\" <noreply@notify.prtcas.com.au>"
    );
    assert_eq!(queued(&w.admin, "transactional_emails").await, 0);
    assert!(!logged(&w.admin, &campaign).await.contains(&"sent".to_string()));
    let (held,): (i64,) =
        sqlx::query_as("select count(*) from public.email_send_log where message_id = $1 and status = 'held'")
            .bind(&campaign)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(held, 1);
}

#[tokio::test]
async fn a_message_that_is_too_old_unsendable_or_failed_too_often_is_set_aside_with_the_reason() {
    let w = world().await;
    let to = address();
    let old = chrono::Utc::now() - chrono::Duration::minutes(16);
    let stale_reset = enqueue(&w.admin, "auth_emails", &to, json!({ "queued_at": old })).await;
    // the same age is still fine for ordinary mail (an hour)
    let fresh_enough = enqueue(&w.admin, "transactional_emails", &to, json!({ "queued_at": old })).await;
    let two_recipients = enqueue(
        &w.admin,
        "transactional_emails",
        &format!("{to}, {}", address()),
        json!({}),
    )
    .await;
    let display_name = enqueue(&w.admin, "transactional_emails", &format!("Someone <{to}>"), json!({})).await;
    let no_body = enqueue(
        &w.admin,
        "transactional_emails",
        &to,
        json!({ "html": null, "text": null }),
    )
    .await;
    let no_subject = enqueue(&w.admin, "transactional_emails", &to, json!({ "subject": "" })).await;
    let worn_out = enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
    for _ in 0..5 {
        sqlx::query("insert into public.email_send_log (message_id, template_name, recipient_email, status) values ($1, 'test', $2, 'failed')")
            .bind(&worn_out)
            .bind(&to)
            .execute(&w.admin)
            .await
            .unwrap();
    }

    assert_eq!(drain(&w.state).await.unwrap().sent, 1);
    assert_eq!(logged(&w.admin, &fresh_enough).await, ["sent"]);
    assert_eq!(w.ses.bodies().len(), 1);
    for (id, queue, reason) in [
        (&stale_reset, "auth_emails", "TTL exceeded (15 minutes)"),
        (
            &two_recipients,
            "transactional_emails",
            "not a sendable message (recipient or subject)",
        ),
        (
            &display_name,
            "transactional_emails",
            "not a sendable message (recipient or subject)",
        ),
        (&no_body, "transactional_emails", "not a sendable message (no body)"),
        (
            &no_subject,
            "transactional_emails",
            "not a sendable message (recipient or subject)",
        ),
        (
            &worn_out,
            "transactional_emails",
            "Max retries (5) exceeded (attempted 5 times)",
        ),
    ] {
        assert_eq!(dead_letters(&w.admin, queue, id).await, 1, "{reason}");
        let (why,): (Option<String>,) =
            sqlx::query_as("select error_message from public.email_send_log where message_id = $1 and status = 'dlq'")
                .bind(id)
                .fetch_one(&w.admin)
                .await
                .unwrap();
        assert_eq!(why.as_deref(), Some(reason));
    }
    assert_eq!(
        queued(&w.admin, "transactional_emails").await + queued(&w.admin, "auth_emails").await,
        0
    );
}

#[tokio::test]
async fn trouble_on_sess_side_pauses_sending_and_is_not_held_against_any_message() {
    let w = world().await;
    let to = address();
    let id = enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
    let behind = enqueue(&w.admin, "transactional_emails", &to, json!({})).await;

    // A server error, "slow down" in each of SES's ways of saying it: sending stops, nothing is counted as a
    // failure, nothing is set aside, and nothing more is tried until the pause is over.
    let troubles = [
        (500, json!({ "message": "InternalFailure" }), "ses_unavailable"),
        (429, json!({ "message": "Too Many Requests" }), "rate_limited"),
        (
            400,
            json!({ "__type": "TooManyRequestsException", "message": "Maximum sending rate exceeded." }),
            "rate_limited",
        ),
        (
            400,
            json!({ "__type": "com.amazonaws.ses#ThrottlingException" }),
            "rate_limited",
        ),
        // the kind named only in SES's header
        (
            400,
            json!({ "header_type": "TooManyRequestsException:http://internal.amazon.com/coral/" }),
            "rate_limited",
        ),
    ];
    for (round, (status, answer, why)) in troubles.into_iter().enumerate() {
        clear_pause(&w.admin).await;
        release(&w.admin, "transactional_emails").await;
        *w.ses.script.lock().unwrap() = vec![(status, answer.clone())];
        assert_eq!(
            drain(&w.state).await.unwrap(),
            Outcome {
                sent: 0,
                stopped: Some(why)
            },
            "{status} {answer}"
        );
        // each pause is noted against the message that was in front, never as a failure
        assert_eq!(
            logged(&w.admin, &id).await,
            vec!["rate_limited"; round + 1],
            "{status} {answer}"
        );
        assert!(
            logged(&w.admin, &behind).await.is_empty(),
            "the one behind it was not attempted"
        );
        assert_eq!(queued(&w.admin, "transactional_emails").await, 2);
        let pause = paused_for(&w.admin).await;
        assert!((50.0..=61.0).contains(&pause), "{pause}");
        // paused: no request at all, even for a message that is visible again
        release(&w.admin, "transactional_emails").await;
        assert_eq!(
            drain(&w.state).await.unwrap(),
            Outcome {
                sent: 0,
                stopped: Some("paused")
            }
        );
        assert_eq!(w.ses.bodies().len(), round + 1);
    }

    // the pause over, both go: five rounds of trouble cost neither message anything
    clear_pause(&w.admin).await;
    release(&w.admin, "transactional_emails").await;
    assert_eq!(drain(&w.state).await.unwrap().sent, 2);
    assert_eq!(logged(&w.admin, &behind).await, ["sent"]);
    assert_eq!(logged(&w.admin, &id).await.last().map(String::as_str), Some("sent"));
    assert_eq!(dead_letters(&w.admin, "transactional_emails", &id).await, 0);
}

#[tokio::test]
async fn a_message_that_is_in_front_every_time_sending_pauses_stops_holding_up_the_others() {
    let w = world().await;
    let (suspect_to, other_to) = (address(), address());
    // five pauses with this message in front: perhaps it is what SES chokes on
    let suspect = enqueue(&w.admin, "transactional_emails", &suspect_to, json!({})).await;
    for _ in 0..5 {
        sqlx::query("insert into public.email_send_log (message_id, template_name, recipient_email, status) values ($1, 'test', $2, 'rate_limited')")
            .bind(&suspect)
            .bind(&suspect_to)
            .execute(&w.admin)
            .await
            .unwrap();
    }
    let other = enqueue(&w.admin, "transactional_emails", &other_to, json!({})).await;
    // SES takes the first message it is given and fails on the second
    *w.ses.script.lock().unwrap() = vec![(200, json!({ "MessageId": "ok" })), (500, json!({}))];
    assert_eq!(
        drain(&w.state).await.unwrap(),
        Outcome {
            sent: 1,
            stopped: Some("ses_unavailable")
        }
    );
    assert_eq!(
        w.ses.bodies()[0]["Destination"]["ToAddresses"],
        json!([other_to]),
        "the other one went first"
    );
    assert_eq!(logged(&w.admin, &other).await, ["sent"]);
    assert_eq!(logged(&w.admin, &suspect).await, ["rate_limited"; 6]);
    assert_eq!(queued(&w.admin, "transactional_emails").await, 1);
}

#[tokio::test]
async fn several_platform_messages_rejected_in_a_row_pause_sending_before_the_queue_is_used_up() {
    let w = world().await;
    let mut ids = Vec::new();
    for _ in 0..5 {
        ids.push(enqueue(&w.admin, "transactional_emails", &address(), json!({})).await);
    }
    // the platform's own address is not verified where the mail is being sent from: every message is "rejected"
    let not_verified = json!({ "__type": "MessageRejected", "message": "Email address is not verified." });
    *w.ses.script.lock().unwrap() = vec![(400, not_verified.clone()); 5];
    assert_eq!(
        drain(&w.state).await.unwrap(),
        Outcome {
            sent: 0,
            stopped: Some("ses_refused")
        }
    );
    assert_eq!(w.ses.bodies().len(), 3, "it stopped at the third");
    for id in &ids[..3] {
        assert_eq!(logged(&w.admin, id).await, ["failed"]);
    }
    for id in &ids[3..] {
        assert!(logged(&w.admin, id).await.is_empty());
    }
    let pause = paused_for(&w.admin).await;
    assert!((590.0..=601.0).contains(&pause), "{pause}");
    assert_eq!(queued(&w.admin, "transactional_emails").await, 5);

    // one accepted in between means it is the messages, not the set-up: no pause
    clear_pause(&w.admin).await;
    for queue in ["auth_emails", "transactional_emails"] {
        sqlx::query("select pgmq.purge_queue($1)")
            .bind(queue)
            .execute(&w.admin)
            .await
            .unwrap();
    }
    for _ in 0..5 {
        enqueue(&w.admin, "transactional_emails", &address(), json!({})).await;
    }
    *w.ses.script.lock().unwrap() = vec![
        (400, not_verified.clone()),
        (400, not_verified.clone()),
        (200, json!({ "MessageId": "ok" })),
        (400, not_verified.clone()),
        (400, not_verified.clone()),
    ];
    assert_eq!(drain(&w.state).await.unwrap(), Outcome { sent: 1, stopped: None });
    assert_eq!(paused_for(&w.admin).await, 0.0);
}

#[tokio::test]
async fn when_ses_cannot_be_reached_sending_pauses_and_the_message_waits() {
    // a port nothing listens on
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let dead = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    let w = world_with(|c| c.ses_endpoint = Some(dead)).await;
    let id = enqueue(&w.admin, "auth_emails", &address(), json!({})).await;
    assert_eq!(
        drain(&w.state).await.unwrap(),
        Outcome {
            sent: 0,
            stopped: Some("ses_unavailable")
        }
    );
    assert_eq!(
        logged(&w.admin, &id).await,
        ["rate_limited"],
        "noted, not counted as a failure"
    );
    assert_eq!(queued(&w.admin, "auth_emails").await, 1);
    assert!(paused_for(&w.admin).await > 50.0);
}

#[tokio::test]
async fn a_message_ses_rejects_is_counted_and_tried_again_later_without_holding_up_the_rest() {
    let w = world().await;
    let to = address();
    let bad = enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
    let good = enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
    // The answer mentions throttling in its text (an address can contain anything); what counts is its type.
    *w.ses.script.lock().unwrap() = vec![(
        400,
        json!({ "__type": "MessageRejected", "message": "Address throttle@example.test is not verified" }),
    )];
    assert_eq!(drain(&w.state).await.unwrap(), Outcome { sent: 1, stopped: None });
    assert_eq!(logged(&w.admin, &bad).await, ["failed"]);
    assert_eq!(logged(&w.admin, &good).await, ["sent"]);
    assert_eq!(paused_for(&w.admin).await, 0.0);
    // while it is claimed, a pass straight after leaves it alone
    assert_eq!(drain(&w.state).await.unwrap(), Outcome::default());
    assert_eq!(w.ses.bodies().len(), 2);

    // it is tried five times in all
    for failure in 2..=5 {
        release(&w.admin, "transactional_emails").await;
        *w.ses.script.lock().unwrap() = vec![(400, json!({ "__type": "BadRequestException" }))];
        assert_eq!(drain(&w.state).await.unwrap(), Outcome::default());
        assert_eq!(logged(&w.admin, &bad).await.len(), failure);
    }
    assert_eq!(
        dead_letters(&w.admin, "transactional_emails", &bad).await,
        0,
        "five tries, not four"
    );
    release(&w.admin, "transactional_emails").await;
    let before = w.ses.bodies().len();
    drain(&w.state).await.unwrap();
    assert_eq!(w.ses.bodies().len(), before, "no sixth try");
    assert_eq!(dead_letters(&w.admin, "transactional_emails", &bad).await, 1);
}

#[tokio::test]
async fn two_workers_never_send_the_same_message() {
    let w = world().await;
    let id = enqueue(&w.admin, "auth_emails", &address(), json!({})).await;
    // SES is slow. While the first worker waits for it, the message's claim runs out and a second worker (another
    // instance, or the next pass) reads it too.
    w.ses.delay_ms.store(1500, std::sync::atomic::Ordering::Relaxed);
    let first = {
        let state = w.state.clone();
        tokio::spawn(async move { drain(&state).await.unwrap() })
    };
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    release(&w.admin, "auth_emails").await;
    let second = drain(&w.state).await.unwrap();
    assert_eq!(second, Outcome::default(), "the second worker leaves it to the first");
    assert_eq!(first.await.unwrap(), Outcome { sent: 1, stopped: None });
    assert_eq!(w.ses.bodies().len(), 1);
    assert_eq!(logged(&w.admin, &id).await, ["sent"]);

    // The same for a message that came without an id: it is logged under its place in the queue, so a worker
    // that reads it late still finds it was sent.
    let to = address();
    enqueue(&w.admin, "auth_emails", &to, json!({ "message_id": null })).await;
    let first = {
        let state = w.state.clone();
        tokio::spawn(async move { drain(&state).await.unwrap() })
    };
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    release(&w.admin, "auth_emails").await;
    assert_eq!(drain(&w.state).await.unwrap(), Outcome::default());
    assert_eq!(first.await.unwrap().sent, 1);
    let ids: Vec<(Option<String>, String)> =
        sqlx::query_as("select message_id, status from public.email_send_log where recipient_email = $1")
            .bind(&to)
            .fetch_all(&w.admin)
            .await
            .unwrap();
    assert_eq!(ids.len(), 1);
    assert!(
        ids[0].0.as_deref().is_some_and(|id| id.starts_with("auth_emails#")) && ids[0].1 == "sent",
        "{ids:?}"
    );
    assert_eq!(w.ses.bodies().len(), 2);

    // many passes at once over many messages: each message exactly once
    w.ses.delay_ms.store(30, std::sync::atomic::Ordering::Relaxed);
    let mut ids = Vec::new();
    for _ in 0..12 {
        ids.push(enqueue(&w.admin, "transactional_emails", &address(), json!({})).await);
    }
    let passes: Vec<_> = (0..4)
        .map(|_| {
            let (state, admin) = (w.state.clone(), w.admin.clone());
            tokio::spawn(async move {
                let mut sent = 0;
                for _ in 0..4 {
                    release(&admin, "transactional_emails").await;
                    sent += drain(&state).await.unwrap().sent;
                }
                sent
            })
        })
        .collect();
    let mut total = 0;
    for pass in passes {
        total += pass.await.unwrap();
    }
    assert_eq!(total, 12);
    assert_eq!(w.ses.bodies().len(), 14);
    for id in &ids {
        assert_eq!(logged(&w.admin, id).await, ["sent"]);
    }
}

#[tokio::test]
async fn when_ses_refuses_the_account_everything_waits_and_nothing_is_thrown_away() {
    let w = world().await;
    let to = address();
    // A 403 (wrong or rotated key, a clock far off, a missing permission), the ways SES says an account may not
    // send, a platform set-up that is wrong, and the day's quota used up.
    for (answer, why) in [
        (
            (
                403,
                json!({ "message": "The security token included in the request is invalid." }),
            ),
            "ses_refused",
        ),
        ((403, json!({ "__type": "InvalidClientTokenId" })), "ses_refused"),
        ((400, json!({ "__type": "AccountSuspendedException" })), "ses_refused"),
        ((400, json!({ "__type": "SendingPausedException" })), "ses_refused"),
        (
            (
                404,
                json!({ "__type": "NotFoundException", "message": "Configuration set does not exist" }),
            ),
            "ses_refused",
        ),
        (
            (400, json!({ "__type": "MailFromDomainNotVerifiedException" })),
            "ses_refused",
        ),
        (
            (
                400,
                json!({ "__type": "LimitExceededException", "message": "Daily message quota exceeded." }),
            ),
            "quota_exceeded",
        ),
    ] {
        clear_pause(&w.admin).await;
        for queue in ["auth_emails", "transactional_emails"] {
            sqlx::query("select pgmq.purge_queue($1)")
                .bind(queue)
                .execute(&w.admin)
                .await
                .unwrap();
        }
        let refused = enqueue(&w.admin, "auth_emails", &to, json!({})).await;
        let behind = enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
        let before = w.ses.bodies().len();
        *w.ses.script.lock().unwrap() = vec![answer.clone()];
        assert_eq!(
            drain(&w.state).await.unwrap(),
            Outcome {
                sent: 0,
                stopped: Some(why)
            },
            "{answer:?}"
        );
        // not set aside, not counted as a failure, and the wait is long: this needs a person
        assert_eq!(logged(&w.admin, &refused).await, ["rate_limited"], "{answer:?}");
        assert_eq!(dead_letters(&w.admin, "auth_emails", &refused).await, 0);
        assert!(logged(&w.admin, &behind).await.is_empty());
        assert_eq!(
            queued(&w.admin, "auth_emails").await + queued(&w.admin, "transactional_emails").await,
            2
        );
        assert_eq!(w.ses.bodies().len(), before + 1);
        let pause = paused_for(&w.admin).await;
        assert!((590.0..=601.0).contains(&pause), "{pause}");
    }

    // A short pause never shortens a long one already in force: a server error met while the ten-minute pause
    // stands (by a worker that had already checked) leaves the ten minutes standing.
    sqlx::query("update public.email_send_state set retry_after_until = now() + interval '10 minutes' where id = 1")
        .execute(&w.admin)
        .await
        .unwrap();
    let reader = {
        // this pass reads the pause before it is in force...
        clear_pause(&w.admin).await;
        *w.ses.script.lock().unwrap() = vec![(500, json!({}))];
        w.ses.delay_ms.store(600, std::sync::atomic::Ordering::Relaxed);
        release(&w.admin, "auth_emails").await;
        let state = w.state.clone();
        tokio::spawn(async move { drain(&state).await.unwrap() })
    };
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    // ...and meanwhile the long pause is set
    sqlx::query("update public.email_send_state set retry_after_until = now() + interval '10 minutes' where id = 1")
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(reader.await.unwrap().stopped, Some("ses_unavailable"));
    let pause = paused_for(&w.admin).await;
    assert!(pause > 590.0, "{pause}");
}

#[tokio::test]
async fn a_refusal_about_one_tenants_domain_counts_against_that_message_only() {
    let w = world().await;
    let (tenant, _) = tenant_with_domain(&w.admin, "verified", false).await;
    let to = address();
    // no permission to send from that tenant's domain, or that domain's sending switched off
    for answer in [
        (
            403,
            json!({ "__type": "AccessDeniedException", "message": "User is not authorized to perform ses:SendEmail on that identity" }),
        ),
        (400, json!({ "__type": "SendingPausedException" })),
    ] {
        let theirs = enqueue(&w.admin, "transactional_emails", &to, json!({ "tenant_id": tenant })).await;
        let other = enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
        *w.ses.script.lock().unwrap() = vec![answer.clone()];
        assert_eq!(
            drain(&w.state).await.unwrap(),
            Outcome { sent: 1, stopped: None },
            "{answer:?}"
        );
        assert_eq!(logged(&w.admin, &theirs).await, ["failed"]);
        assert_eq!(logged(&w.admin, &other).await, ["sent"]);
        assert_eq!(paused_for(&w.admin).await, 0.0);
        sqlx::query("select pgmq.purge_queue('transactional_emails')")
            .execute(&w.admin)
            .await
            .unwrap();
    }

    // but a 403 that is about the credentials is everyone's problem, whoever's message met it first
    let theirs = enqueue(&w.admin, "transactional_emails", &to, json!({ "tenant_id": tenant })).await;
    *w.ses.script.lock().unwrap() = vec![(403, json!({ "__type": "SignatureDoesNotMatch" }))];
    assert_eq!(
        drain(&w.state).await.unwrap(),
        Outcome {
            sent: 0,
            stopped: Some("ses_refused")
        }
    );
    assert_eq!(logged(&w.admin, &theirs).await, ["rate_limited"]);
    assert!(paused_for(&w.admin).await > 590.0);
}

#[tokio::test]
async fn two_messages_with_one_idempotency_key_handled_at_the_same_moment_send_once() {
    let w = world().await;
    let to = address();
    let key = format!("invoice-{}", Uuid::new_v4());
    let first = enqueue(&w.admin, "transactional_emails", &to, json!({ "idempotency_key": key })).await;
    let second = enqueue(&w.admin, "transactional_emails", &to, json!({ "idempotency_key": key })).await;
    // SES is slow; while one worker is sending the first, another reads both
    w.ses.delay_ms.store(1500, std::sync::atomic::Ordering::Relaxed);
    let one = {
        let state = w.state.clone();
        tokio::spawn(async move { drain(&state).await.unwrap() })
    };
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    release(&w.admin, "transactional_emails").await;
    let other = drain(&w.state).await.unwrap();
    assert_eq!(
        other,
        Outcome::default(),
        "the second worker sends neither: one is being sent, the other shares its key"
    );
    assert_eq!(one.await.unwrap().sent, 1);
    assert_eq!(w.ses.bodies().len(), 1);
    assert_eq!(logged(&w.admin, &first).await, ["sent"]);
    assert_eq!(logged(&w.admin, &second).await, ["duplicate"]);
    assert_eq!(queued(&w.admin, "transactional_emails").await, 0);
}

#[tokio::test]
async fn ordinary_mail_carries_a_one_click_unsubscribe_that_works_once() {
    let w = world().await;
    let to = address();
    enqueue(&w.admin, "transactional_emails", &to.to_uppercase(), json!({})).await;
    assert_eq!(drain(&w.state).await.unwrap().sent, 1);

    let headers = w.ses.bodies()[0]["Content"]["Simple"]["Headers"].clone();
    let (token,): (String,) = sqlx::query_as("select token from public.email_unsubscribe_tokens where email = $1")
        .bind(&to)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(token.len(), 64);
    let link = format!("https://app.example.test/functions/v1/handle-email-unsubscribe?token={token}");
    assert_eq!(
        headers,
        json!([
            { "Name": "List-Unsubscribe", "Value": format!("<{link}>") },
            { "Name": "List-Unsubscribe-Post", "Value": "List-Unsubscribe=One-Click" },
        ])
    );
    // a second email to the same address reuses the token
    enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
    drain(&w.state).await.unwrap();
    assert_eq!(w.ses.bodies()[1]["Content"]["Simple"]["Headers"], headers);

    let path = format!("/functions/v1/handle-email-unsubscribe?token={token}");
    // following the link changes nothing
    for _ in 0..2 {
        let (status, body) = call(&w.state, "GET", &path, None, None).await;
        assert_eq!((status, body), (StatusCode::OK, json!({ "valid": true })));
    }
    let suppressed = |email: String| {
        let admin = w.admin.clone();
        async move {
            sqlx::query_as::<_, (String,)>("select reason from public.suppressed_emails where email = $1")
                .bind(email)
                .fetch_optional(&admin)
                .await
                .unwrap()
                .map(|(reason,)| reason)
        }
    };
    assert_eq!(suppressed(to.clone()).await, None);

    // a mail app's one-click: a form post whose body is not the token
    let request = axum::http::Request::builder()
        .method("POST")
        .uri(&path)
        .header("content-type", "application/x-www-form-urlencoded")
        .body(axum::body::Body::from("List-Unsubscribe=One-Click"))
        .unwrap();
    let response = app(w.state.clone()).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(suppressed(to.clone()).await.as_deref(), Some("unsubscribe"));

    // once
    let (status, body) = call(&w.state, "POST", &path, None, None).await;
    assert_eq!(
        (status, body),
        (
            StatusCode::OK,
            json!({ "success": false, "reason": "already_unsubscribed" })
        )
    );
    let (status, body) = call(&w.state, "GET", &path, None, None).await;
    assert_eq!(
        (status, body),
        (
            StatusCode::OK,
            json!({ "valid": false, "reason": "already_unsubscribed" })
        )
    );

    // from now on ordinary mail to the address is not sent; no new token is made for it either
    let after = enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
    assert_eq!(drain(&w.state).await.unwrap().sent, 0);
    assert_eq!(logged(&w.admin, &after).await, ["suppressed"]);

    // If the address is later taken off the suppression list (by support, say), mail goes again, but the spent
    // token is not handed out a second time: the mail carries no unsubscribe header rather than a dead one.
    sqlx::query("delete from public.suppressed_emails where email = $1")
        .bind(&to)
        .execute(&w.admin)
        .await
        .unwrap();
    enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
    assert_eq!(drain(&w.state).await.unwrap().sent, 1);
    assert!(
        w.ses.bodies().last().unwrap()["Content"]["Simple"]
            .get("Headers")
            .is_none()
    );

    // the token in a JSON body or a form field works the same; an unknown or missing one does not
    for (content_type, body_of) in [
        (
            "application/json",
            (|t: &str| json!({ "token": t }).to_string()) as fn(&str) -> String,
        ),
        ("application/x-www-form-urlencoded", |t: &str| format!("token={t}")),
    ] {
        let other = address();
        enqueue(&w.admin, "transactional_emails", &other, json!({})).await;
        drain(&w.state).await.unwrap();
        let (token,): (String,) = sqlx::query_as("select token from public.email_unsubscribe_tokens where email = $1")
            .bind(&other)
            .fetch_one(&w.admin)
            .await
            .unwrap();
        let request = axum::http::Request::builder()
            .method("POST")
            .uri("/functions/v1/handle-email-unsubscribe")
            .header("content-type", content_type)
            .body(axum::body::Body::from(body_of(&token)))
            .unwrap();
        assert_eq!(
            app(w.state.clone()).oneshot(request).await.unwrap().status(),
            StatusCode::OK
        );
        assert_eq!(
            suppressed(other).await.as_deref(),
            Some("unsubscribe"),
            "{content_type}"
        );
    }
    let (status, _) = call(
        &w.state,
        "POST",
        "/functions/v1/handle-email-unsubscribe?token=never-issued",
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = call(
        &w.state,
        "GET",
        "/functions/v1/handle-email-unsubscribe?token=never-issued",
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = call(&w.state, "POST", "/functions/v1/handle-email-unsubscribe", None, None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // something that is not a token never reaches the database
    for not_a_token in ["%00", "a%00b", "a%20b", "a'b", &"a".repeat(201)] {
        for method in ["GET", "POST"] {
            let path = format!("/functions/v1/handle-email-unsubscribe?token={not_a_token}");
            let (status, _) = call(&w.state, method, &path, None, None).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{method} {not_a_token}");
        }
    }
}

#[tokio::test]
async fn unsubscribing_does_not_weaken_a_stronger_reason_already_on_the_list() {
    let w = world().await;
    let to = address();
    enqueue(&w.admin, "transactional_emails", &to, json!({})).await;
    drain(&w.state).await.unwrap();
    let (token,): (String,) = sqlx::query_as("select token from public.email_unsubscribe_tokens where email = $1")
        .bind(&to)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    // the address then hard-bounces
    sqlx::query("insert into public.suppressed_emails (email, reason) values ($1, 'bounce')")
        .bind(&to)
        .execute(&w.admin)
        .await
        .unwrap();
    let path = format!("/functions/v1/handle-email-unsubscribe?token={token}");
    assert_eq!(call(&w.state, "POST", &path, None, None).await.0, StatusCode::OK);
    let (reason,): (String,) = sqlx::query_as("select reason from public.suppressed_emails where email = $1")
        .bind(&to)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(reason, "bounce");
    // so a password reset to it is still not sent
    let reset = enqueue(&w.admin, "auth_emails", &to, json!({})).await;
    drain(&w.state).await.unwrap();
    assert_eq!(logged(&w.admin, &reset).await, ["suppressed"]);
}
