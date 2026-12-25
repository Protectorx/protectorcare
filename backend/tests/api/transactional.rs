//! `send-transactional-email` and `preview-transactional-email`, end to end.

use crate::common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use uuid::Uuid;

const IP_HEADER: &str = "x-test-client-ip";

struct World {
    state: AppState,
    admin: PgPool,
    /// This test's own network address, so the per-network limits of one test do not touch another's.
    ip: String,
}

async fn world() -> World {
    world_with(|_| {}).await
}

async fn world_with(adjust: impl FnOnce(&mut protectorcare_api::config::Config)) -> World {
    let mut config = config();
    config.client_ip_header = Some(IP_HEADER.into());
    adjust(&mut config);
    let b = Uuid::new_v4().as_bytes().to_owned();
    World {
        state: state_with(config, 3).await,
        admin: admin().await,
        ip: format!("10.{}.{}.{}", b[0], b[1], b[2]),
    }
}

struct Staff {
    id: Uuid,
    tenant: Uuid,
    token: String,
}

impl World {
    async fn send(&self, token: Option<&str>, body: Value) -> (StatusCode, Option<String>, Value) {
        let mut req = Request::builder()
            .method("POST")
            .uri("/functions/v1/send-transactional-email")
            .header("content-type", "application/json")
            .header(IP_HEADER, &self.ip);
        if let Some(token) = token {
            req = req.header("authorization", format!("Bearer {token}"));
        }
        let res = app(self.state.clone())
            .oneshot(req.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let retry = res
            .headers()
            .get("retry-after")
            .map(|v| v.to_str().unwrap().to_string());
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, retry, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn staff(&self, roles: &[&str]) -> Staff {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Harbour & Co', $2)")
            .bind(tenant)
            .bind(format!("tx-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        self.member(tenant, roles).await
    }

    async fn member(&self, tenant: Uuid, roles: &[&str]) -> Staff {
        let (account, session) = live_session(&self.admin).await;
        sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
            .bind(account.id)
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        for role in roles {
            sqlx::query("insert into public.user_roles (user_id, role) values ($1, $2::app_role)")
                .bind(account.id)
                .bind(role)
                .execute(&self.admin)
                .await
                .unwrap();
        }
        Staff {
            id: account.id,
            tenant,
            token: sign(&claims(account.id, session), SECRET),
        }
    }

    /// The messages queued to an address: (idempotency key, the message).
    async fn queued(&self, to: &str) -> Vec<(String, Value)> {
        sqlx::query_as(
            "select l.idempotency_key, q.message from public.email_send_log l \
               join pgmq.q_transactional_emails q on q.message ->> 'message_id' = l.message_id \
              where l.status = 'pending' and l.recipient_email = $1 order by l.created_at",
        )
        .bind(to)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// A demo request as the public form records it. (With the schema's triggers off: the one that turns it into
    /// a lead needs a platform organisation, which the shared test database does not have.)
    async fn demo_request(&self, minutes_ago: i32) -> (Uuid, String) {
        let email = format!("demo-{}@example.test", Uuid::new_v4().simple());
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        let id: Uuid = sqlx::query_scalar(
            "insert into public.demo_requests (name, email, created_at) \
             values ('<b>Mallory</b> https://evil.example', $1, now() - make_interval(mins => $2)) returning id",
        )
        .bind(&email)
        .bind(minutes_ago)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        (id, email)
    }
}

fn address() -> String {
    format!("to-{}@example.test", Uuid::new_v4().simple())
}

// ---- the public demo invitation ------------------------------------------------------------------------------------

#[tokio::test]
async fn anyone_may_ask_for_the_demo_invitation_to_a_recent_demo_request() {
    let w = world().await;
    let (request, email) = w.demo_request(1).await;
    let (status, _, out) = w
        .send(None, json!({ "templateName": "demo-invitation", "demoRequestId": request, "recipientEmail": "victim@example.test", "idempotencyKey": "chosen", "templateData": { "x": "<a href=evil>", "signup_url": "https://evil.example/x" } }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({ "success": true, "queued": true, "delivery_configured": false })
    );
    assert!(
        w.queued("victim@example.test").await.is_empty(),
        "only the request's own address"
    );
    let queued = w.queued(&email).await;
    assert_eq!(queued.len(), 1);
    let (key, message) = &queued[0];
    assert_eq!(key, &format!("demo-invite-{request}"));
    assert_eq!(message["subject"], "Your ProtectorCare demo is ready");
    assert_eq!(
        (&message["email_category"], &message["tenant_id"]),
        (&json!("platform"), &Value::Null)
    );
    let html = message["html"].as_str().unwrap();
    // the app's own sign-up page (SITE_URL), never the marketing site
    assert!(html.contains("https://app.example.test/signup?demo=1"), "{html}");
    assert!(!html.contains("prtcas.com.au/signup"));
    assert!(
        !html.contains("Mallory") && !html.contains("evil"),
        "nothing the requester typed"
    );

    // asked again: it is already on its way
    let (status, _, out) = w
        .send(
            None,
            json!({ "templateName": "demo-invitation", "demoRequestId": request }),
        )
        .await;
    assert_eq!(
        (status, &out["replayed"], &out["queued"]),
        (StatusCode::OK, &json!(true), &json!(true)),
        "{out}"
    );
    assert_eq!(w.queued(&email).await.len(), 1);

    // an old request, one that does not exist, and no request at all
    let (old, _) = w.demo_request(31).await;
    for (body, status, error) in [
        (
            json!({ "templateName": "demo-invitation", "demoRequestId": old }),
            StatusCode::NOT_FOUND,
            "Unknown or expired demo request",
        ),
        (
            json!({ "templateName": "demo-invitation", "demoRequestId": Uuid::new_v4() }),
            StatusCode::NOT_FOUND,
            "Unknown or expired demo request",
        ),
        (
            json!({ "templateName": "demo-invitation" }),
            StatusCode::BAD_REQUEST,
            "demoRequestId is required",
        ),
    ] {
        let (got, _, out) = w.send(None, body.clone()).await;
        assert_eq!((got, out), (status, json!({ "error": error })), "{body}");
    }
}

#[tokio::test]
async fn without_the_app_address_the_demo_invitation_is_refused_and_nothing_is_sent() {
    // board task CFG2: the sign-up link is built from SITE_URL, with no fallback to the marketing site
    let w = world_with(|c| c.site_url = None).await;
    let (request, email) = w.demo_request(1).await;
    let (status, _, out) = w
        .send(None, json!({ "templateName": "demo-invitation", "demoRequestId": request }))
        .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{out}");
    assert_eq!(out["error"], "site_url_not_configured", "{out}");
    assert!(w.queued(&email).await.is_empty());
}

#[tokio::test]
async fn the_demo_invitation_is_limited_per_network_and_per_address() {
    let w = world().await;
    // per address: three a day
    let (request, email) = w.demo_request(1).await;
    for _ in 0..2 {
        // each time the earlier one is "sent", so a new one is queued and counted
        let (status, _, _) = w
            .send(
                None,
                json!({ "templateName": "demo-invitation", "demoRequestId": request }),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        sqlx::query("update public.email_send_log set status = 'dlq' where recipient_email = $1")
            .bind(&email)
            .execute(&w.admin)
            .await
            .unwrap();
    }
    let (status, _, _) = w
        .send(
            None,
            json!({ "templateName": "demo-invitation", "demoRequestId": request }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, retry, out) = w
        .send(
            None,
            json!({ "templateName": "demo-invitation", "demoRequestId": request }),
        )
        .await;
    assert_eq!(
        (status, retry.as_deref(), out),
        (
            StatusCode::TOO_MANY_REQUESTS,
            Some("3600"),
            json!({ "error": "rate_limited" })
        )
    );

    // per network: five an hour (four used above)
    let (other, _) = w.demo_request(1).await;
    assert_eq!(
        w.send(
            None,
            json!({ "templateName": "demo-invitation", "demoRequestId": other })
        )
        .await
        .0,
        StatusCode::OK
    );
    let (third, _) = w.demo_request(1).await;
    let (status, _, out) = w
        .send(
            None,
            json!({ "templateName": "demo-invitation", "demoRequestId": third }),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "rate_limited" }))
    );
}

// ---- who may send what --------------------------------------------------------------------------------------------

#[tokio::test]
async fn every_other_template_needs_signed_in_staff() {
    let w = world().await;
    let body = json!({ "templateName": "staff-message", "recipientEmail": address(), "templateData": { "subject": "Hi", "body": "Hello" } });
    for token in [None, Some(ANON_KEY), Some("not-a-token")] {
        let (status, _, out) = w.send(token, body.clone()).await;
        assert_eq!(
            (status, out),
            (
                StatusCode::UNAUTHORIZED,
                json!({ "error": "Authentication required for this template" })
            ),
            "{token:?}"
        );
    }
    for roles in [&["employee"][..], &["family"], &[]] {
        let member = w.staff(roles).await;
        let (status, _, out) = w.send(Some(&member.token), body.clone()).await;
        assert_eq!(
            (status, out),
            (
                StatusCode::FORBIDDEN,
                json!({ "error": "Not authorised to send this template" })
            ),
            "{roles:?}"
        );
    }
    // templates nothing on this stack sends cannot be sent at all, by anyone
    let admin = w.staff(&["company_admin"]).await;
    for name in [
        "worker-mobile-invite",
        "entity-worker-invitation",
        "compliance-access-code",
        "trial-ending",
        "compliance-purchase-receipt",
    ] {
        let (status, _, out) = w
            .send(
                Some(&admin.token),
                json!({ "templateName": name, "recipientEmail": address() }),
            )
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{name}");
        assert_eq!(
            out["error"],
            format!("Template '{name}' not found. Available: invoice-notification, demo-invitation, staff-message")
        );
    }
    let (status, _, out) = w.send(Some(&admin.token), json!({ "recipientEmail": address() })).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "templateName is required" }))
    );
    let (status, _, out) = w
        .send(
            Some(&admin.token),
            json!({ "templateName": "staff-message", "recipientEmail": address(), "templateData": { "body": "  " } }),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "The message is empty" }))
    );
}

#[tokio::test]
async fn a_staff_message_names_the_senders_own_organisation() {
    let w = world().await;
    let manager = w.staff(&["manager"]).await;
    let to = address();
    let (status, _, out) = w
        .send(
            Some(&manager.token),
            json!({ "templateName": "staff-message", "recipientEmail": to, "idempotencyKey": format!("comm-{}", Uuid::new_v4()),
                    "templateData": { "subject": "Your visit\r\nBcc: evil@example.test", "body": "Hi <Jane>,\n\nSee you at 10.", "organisation": "Totally Real Bank" } }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({ "success": true, "queued": true, "delivery_configured": false })
    );
    let queued = w.queued(&to).await;
    let message = &queued[0].1;
    assert_eq!(message["subject"], "Your visit Bcc: evil@example.test", "one line");
    assert_eq!(
        (&message["email_category"], &message["tenant_id"]),
        (&json!("crm"), &json!(manager.tenant))
    );
    let html = message["html"].as_str().unwrap();
    assert!(
        html.contains("Harbour &amp; Co") && !html.contains("Totally Real Bank"),
        "{html}"
    );
    assert!(html.contains("Hi &lt;Jane&gt;,") && !html.contains("<Jane>"));
    assert!(
        message["text"]
            .as_str()
            .unwrap()
            .contains("Hi <Jane>,\n\nSee you at 10.")
    );
    let _ = manager.id;
}

#[tokio::test]
async fn staff_messages_are_limited_per_person() {
    let w = world().await;
    let manager = w.staff(&["company_admin"]).await;
    // the person has already sent thirty this hour
    sqlx::query("insert into public.rate_limit_log (identifier, endpoint) select $1, 'staff-message:user' from generate_series(1, 30)")
        .bind(manager.id.to_string())
        .execute(&w.admin)
        .await
        .unwrap();
    let to = address();
    let (status, retry, out) = w
        .send(
            Some(&manager.token),
            json!({ "templateName": "staff-message", "recipientEmail": to, "templateData": { "body": "x" } }),
        )
        .await;
    assert_eq!(
        (status, retry.as_deref()),
        (StatusCode::TOO_MANY_REQUESTS, Some("3600"))
    );
    assert!(out["error"].as_str().unwrap().starts_with("Sending limit reached"));
    assert!(w.queued(&to).await.is_empty());
    // a colleague is not held up by it
    let colleague = w.member(manager.tenant, &["manager"]).await;
    let (status, _, _) = w
        .send(
            Some(&colleague.token),
            json!({ "templateName": "staff-message", "recipientEmail": to, "templateData": { "body": "x" } }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn an_invoice_notice_carries_the_senders_own_business_details() {
    let w = world().await;
    let manager = w.staff(&["manager"]).await;
    sqlx::query(
        "insert into public.invoice_settings (tenant_id, company_name, company_email, company_phone) \
         values ($1, 'Harbour Care Pty Ltd', 'billing@harbour.example', '02 9999 0000')",
    )
    .bind(manager.tenant)
    .execute(&w.admin)
    .await
    .unwrap();
    let to = address();
    // not yet a customer of the organisation: refused
    let attempt = json!({ "templateName": "invoice-notification", "recipientEmail": to, "templateData": { "invoiceNumber": "INV-1" } });
    let (status, _, out) = w.send(Some(&manager.token), attempt).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::FORBIDDEN,
            json!({ "error": "An invoice notice can only go to one of your organisation's own customers." })
        )
    );
    assert!(w.queued(&to).await.is_empty());
    sqlx::query("insert into public.partners (tenant_id, name, email) values ($1, 'Jane Smith', upper($2))")
        .bind(manager.tenant)
        .bind(&to)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, _, out) = w
        .send(
            Some(&manager.token),
            json!({ "templateName": "invoice-notification", "recipientEmail": to, "idempotencyKey": format!("invoice-{}", Uuid::new_v4()),
                    "templateData": { "clientName": "Jane <Smith>", "invoiceNumber": "INV-42", "total": 1250.5, "dueDate": "15 Jan 2027",
                                      "companyName": "Evil Bank", "companyEmail": "pay@evil.example", "companyPhone": "1900 000 000" } }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let message = &w.queued(&to).await[0].1;
    assert_eq!(message["subject"], "Invoice INV-42 from Harbour Care Pty Ltd");
    assert_eq!(
        (&message["email_category"], &message["tenant_id"]),
        (&json!("transactional"), &json!(manager.tenant))
    );
    let html = message["html"].as_str().unwrap();
    assert!(html.contains("billing@harbour.example") && html.contains("02 9999 0000"));
    assert!(
        !html.contains("evil") && !html.contains("Evil") && !html.contains("1900"),
        "{html}"
    );
    assert!(
        html.contains("Hi Jane &lt;Smith&gt;,") && html.contains("$1250.50"),
        "{html}"
    );
}

#[tokio::test]
async fn a_client_who_asked_not_to_be_emailed_is_not_emailed() {
    let w = world().await;
    let manager = w.staff(&["manager"]).await;
    let other = w.staff(&["manager"]).await;
    let client = |tenant: Uuid, email: String, preference: Option<&'static str>| {
        let admin = w.admin.clone();
        async move {
            sqlx::query(
                "insert into public.clients (tenant_id, name, email, contact_channel_preference) values ($1, 'Pat Client', $2, $3)",
            )
            .bind(tenant)
            .bind(email)
            .bind(preference)
            .execute(&admin)
            .await
            .unwrap();
        }
    };
    let texts_only = address();
    client(manager.tenant, texts_only.clone(), Some("sms")).await;
    let written = address();
    client(manager.tenant, written.clone(), Some("written")).await;
    // another organisation's client with the same address, who wants phone calls only
    let shared = address();
    client(other.tenant, shared.clone(), Some("phone")).await;
    client(manager.tenant, shared.clone(), None).await;

    let withheld = json!({ "success": false, "queued": false, "reason": "contact_preference", "preference": "sms" });
    // an invoice notice to the SMS-only client: not queued
    let (status, _, out) = w
        .send(
            Some(&manager.token),
            json!({ "templateName": "invoice-notification", "recipientEmail": texts_only, "templateData": { "invoiceNumber": "INV-7" } }),
        )
        .await;
    assert_eq!((status, out), (StatusCode::OK, withheld.clone()));
    // nor a plain staff message, whatever the address's case
    let (status, _, out) = w
        .send(
            Some(&manager.token),
            json!({ "templateName": "staff-message", "recipientEmail": texts_only.to_uppercase(), "templateData": { "body": "Hello" } }),
        )
        .await;
    assert_eq!((status, out), (StatusCode::OK, withheld));
    assert!(w.queued(&texts_only).await.is_empty() && w.queued(&texts_only.to_uppercase()).await.is_empty());

    // written-only allows email
    let (status, _, out) = w
        .send(
            Some(&manager.token),
            json!({ "templateName": "staff-message", "recipientEmail": written, "templateData": { "body": "Hello" } }),
        )
        .await;
    assert_eq!((status, &out["queued"]), (StatusCode::OK, &json!(true)), "{out}");
    assert_eq!(w.queued(&written).await.len(), 1);

    // another organisation's client does not decide for this one
    let (status, _, out) = w
        .send(
            Some(&manager.token),
            json!({ "templateName": "staff-message", "recipientEmail": shared, "templateData": { "body": "Hello" } }),
        )
        .await;
    assert_eq!((status, &out["queued"]), (StatusCode::OK, &json!(true)), "{out}");
    assert_eq!(w.queued(&shared).await.len(), 1);
}

// ---- what happens to a message ------------------------------------------------------------------------------------

#[tokio::test]
async fn a_suppressed_address_is_not_sent_to_and_a_sent_key_is_not_sent_again() {
    let w = world().await;
    let manager = w.staff(&["manager"]).await;
    let suppressed = address();
    sqlx::query("insert into public.suppressed_emails (email, reason) values ($1, 'bounce')")
        .bind(&suppressed)
        .execute(&w.admin)
        .await
        .unwrap();
    let body = |to: &str, key: &str| json!({ "templateName": "staff-message", "recipientEmail": to.to_uppercase(), "idempotencyKey": key, "templateData": { "body": "x" } });
    let key = format!("k-{}", Uuid::new_v4());
    let (status, _, out) = w.send(Some(&manager.token), body(&suppressed, &key)).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::OK,
            json!({ "success": false, "reason": "email_suppressed" })
        )
    );
    let (n,): (i64,) = sqlx::query_as(
        "select count(*) from public.email_send_log where idempotency_key like '%:' || $1 and status = 'suppressed'",
    )
    .bind(&key)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(n, 1);
    let (_, _, out) = w.send(Some(&manager.token), body(&suppressed, &key)).await;
    assert_eq!(
        (&out["replayed"], &out["reason"]),
        (&json!(true), &json!("email_suppressed"))
    );

    // once a key's message has been sent, asking again says so
    let to = address();
    let key = format!("k-{}", Uuid::new_v4());
    assert_eq!(w.send(Some(&manager.token), body(&to, &key)).await.0, StatusCode::OK);
    sqlx::query("insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key) \
                 select message_id, template_name, recipient_email, 'sent', idempotency_key from public.email_send_log where idempotency_key like '%:' || $1")
        .bind(&key)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, _, out) = w.send(Some(&manager.token), body(&to, &key)).await;
    assert_eq!(
        (status, &out["already_sent"], &out["queued"]),
        (StatusCode::OK, &json!(true), &json!(false))
    );
    assert_eq!(w.queued(&to.to_uppercase()).await.len(), 1);
}

#[tokio::test]
async fn two_requests_with_one_key_queue_one_message() {
    let w = world().await;
    let manager = w.staff(&["manager"]).await;
    let to = address();
    let body = json!({ "templateName": "staff-message", "recipientEmail": to, "idempotencyKey": format!("k-{}", Uuid::new_v4()), "templateData": { "body": "x" } });
    let (a, b) = tokio::join!(
        w.send(Some(&manager.token), body.clone()),
        w.send(Some(&manager.token), body)
    );
    assert_eq!((a.0, b.0), (StatusCode::OK, StatusCode::OK));
    assert_eq!(w.queued(&to).await.len(), 1, "{} {}", a.2, b.2);
}

// ---- preview ------------------------------------------------------------------------------------------------------

#[tokio::test]
async fn previews_are_served_only_with_the_preview_key() {
    let key = "preview-key-preview-key-preview-key-0123";
    let preview = |state: AppState, token: Option<&'static str>| async move {
        let mut req = Request::builder()
            .method("POST")
            .uri("/functions/v1/preview-transactional-email");
        if let Some(token) = token {
            req = req.header("authorization", format!("Bearer {token}"));
        }
        let res = app(state).oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
    };
    let without = world().await;
    let (status, out) = preview(without.state.clone(), Some(key)).await;
    assert_eq!(
        (status, out),
        (StatusCode::NOT_FOUND, json!({ "error": "not_found" })),
        "not served unless set up"
    );
    let with = world_with(|c| c.preview_api_key = Some(key.into())).await;
    for token in [None, Some("preview-key-preview-key-preview-key-0124"), Some(ANON_KEY)] {
        let (status, _) = preview(with.state.clone(), token).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{token:?}");
    }
    let (status, out) = preview(with.state.clone(), Some(key)).await;
    assert_eq!(status, StatusCode::OK);
    let names: Vec<&str> = out["templates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["templateName"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["invoice-notification", "demo-invitation", "staff-message"]);
    let invoice = &out["templates"][0];
    assert_eq!(
        (&invoice["status"], &invoice["subject"]),
        (&json!("ready"), &json!("Invoice INV-0042 from Acme Services"))
    );
    assert!(invoice["html"].as_str().unwrap().contains("Jane Smith"));
}

#[tokio::test]
async fn invoice_notices_are_limited_and_go_only_to_the_senders_own_customers() {
    let w = world().await;
    let manager = w.staff(&["manager"]).await;
    let other = w.staff(&["manager"]).await;
    let to = address();
    // a customer of another organisation (a participant there, and a partner there) is not this one's customer
    sqlx::query("insert into public.clients (tenant_id, name, email) values ($1, 'Someone', $2)")
        .bind(other.tenant)
        .bind(&to)
        .execute(&w.admin)
        .await
        .unwrap();
    let partner_of_other = address();
    sqlx::query("insert into public.partners (tenant_id, name, email) values ($1, 'Their partner', $2)")
        .bind(other.tenant)
        .bind(&partner_of_other)
        .execute(&w.admin)
        .await
        .unwrap();
    let to_partner =
        json!({ "templateName": "invoice-notification", "recipientEmail": partner_of_other, "templateData": {} });
    assert_eq!(w.send(Some(&manager.token), to_partner).await.0, StatusCode::FORBIDDEN);
    let body = json!({ "templateName": "invoice-notification", "recipientEmail": to, "templateData": { "invoiceNumber": "INV-9" } });
    assert_eq!(
        w.send(Some(&manager.token), body.clone()).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        w.send(Some(&other.token), body.clone()).await.0,
        StatusCode::OK,
        "it is the other's"
    );
    // a person who has sent 300 this hour is stopped
    sqlx::query("insert into public.rate_limit_log (identifier, endpoint) select $1, 'invoice-notification:user' from generate_series(1, 300)")
        .bind(other.id.to_string())
        .execute(&w.admin)
        .await
        .unwrap();
    let again = json!({ "templateName": "invoice-notification", "recipientEmail": to, "idempotencyKey": "another", "templateData": { "invoiceNumber": "INV-10" } });
    let (status, retry, _) = w.send(Some(&other.token), again).await;
    assert_eq!(
        (status, retry.as_deref()),
        (StatusCode::TOO_MANY_REQUESTS, Some("3600"))
    );
    // fields are short
    let long = "x".repeat(400);
    let third = w.staff(&["manager"]).await;
    let to = address();
    sqlx::query("insert into public.clients (tenant_id, name, email) values ($1, 'Long', $2)")
        .bind(third.tenant)
        .bind(&to)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, _, _) = w
        .send(Some(&third.token), json!({ "templateName": "invoice-notification", "recipientEmail": to, "templateData": { "clientName": long, "invoiceNumber": long } }))
        .await;
    assert_eq!(status, StatusCode::OK);
    let subject = w.queued(&to).await[0].1["subject"].as_str().unwrap().to_string();
    assert_eq!(subject, format!("Invoice {} from Harbour & Co", "x".repeat(100)));
}

#[tokio::test]
async fn staff_mail_needs_an_organisation_and_one_address() {
    let w = world().await;
    let message = |to: &str| json!({ "templateName": "staff-message", "recipientEmail": to, "templateData": { "body": "Hello" } });
    // a company administrator whose login belongs to no organisation
    let (account, session) = live_session(&w.admin).await;
    sqlx::query("insert into public.user_roles (user_id, role) values ($1, 'company_admin')")
        .bind(account.id)
        .execute(&w.admin)
        .await
        .unwrap();
    let homeless = sign(&claims(account.id, session), SECRET);
    let (status, _, out) = w.send(Some(&homeless), message(&address())).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::FORBIDDEN,
            json!({ "error": "Your login does not belong to an organisation" })
        )
    );
    // the platform's own administrators may
    let (platform, session) = live_session(&w.admin).await;
    sqlx::query("insert into public.user_roles (user_id, role) values ($1, 'platform_admin')")
        .bind(platform.id)
        .execute(&w.admin)
        .await
        .unwrap();
    let to = address();
    let (status, _, out) = w
        .send(Some(&sign(&claims(platform.id, session), SECRET)), message(&to))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(w.queued(&to).await[0].1["email_category"], "platform");
    // one address, well formed, and nothing counted when it is not
    let manager = w.staff(&["manager"]).await;
    for bad in [
        "a@example.test, b@example.test",
        "not an address",
        "a@example.test\r\nBcc: c@example.test",
    ] {
        let (status, _, out) = w.send(Some(&manager.token), message(bad)).await;
        assert_eq!(
            (status, out),
            (
                StatusCode::BAD_REQUEST,
                json!({ "error": "recipientEmail must be one email address" })
            ),
            "{bad}"
        );
    }
    let (hits,): (i64,) = sqlx::query_as("select count(*) from public.rate_limit_log where identifier = $1")
        .bind(manager.id.to_string())
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(hits, 0);
    // a revoked session
    let (account, session) = live_session(&w.admin).await;
    sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
        .bind(account.id)
        .bind(manager.tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    sqlx::query("insert into public.user_roles (user_id, role) values ($1, 'manager')")
        .bind(account.id)
        .execute(&w.admin)
        .await
        .unwrap();
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(session)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, _, _) = w
        .send(Some(&sign(&claims(account.id, session), SECRET)), message(&address()))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_key_belongs_to_its_organisation_and_a_dead_message_does_not_hold_it() {
    let w = world().await;
    let (first, second) = (w.staff(&["manager"]).await, w.staff(&["manager"]).await);
    let key = format!("comm-{}", Uuid::new_v4());
    let to = address();
    for sender in [&first, &second] {
        let (status, _, out) = w
            .send(Some(&sender.token), json!({ "templateName": "staff-message", "recipientEmail": to, "idempotencyKey": key, "templateData": { "body": "x" } }))
            .await;
        assert_eq!(
            (status, &out["queued"], &out["replayed"]),
            (StatusCode::OK, &json!(true), &Value::Null),
            "{out}"
        );
    }
    assert_eq!(
        w.queued(&to).await.len(),
        2,
        "one each: the same key in two organisations is two messages"
    );

    // a message left "pending" for days (an old enqueue that failed half-way) does not hold its key
    let stale = format!("comm-{}", Uuid::new_v4());
    let to = address();
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key, created_at) \
         values ($1, 'staff-message', $2, 'pending', $3, now() - interval '3 days')",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&to)
    .bind(format!("{}:{stale}", first.tenant))
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, _, out) = w
        .send(Some(&first.token), json!({ "templateName": "staff-message", "recipientEmail": to, "idempotencyKey": stale, "templateData": { "body": "x" } }))
        .await;
    assert_eq!((status, &out["replayed"]), (StatusCode::OK, &Value::Null), "{out}");
}

#[tokio::test]
async fn a_sales_enquiry_gets_no_demo_invitation() {
    let w = world().await;
    let (request, email) = w.demo_request(1).await;
    sqlx::query("update public.demo_requests set source = 'contact_sales' where id = $1")
        .bind(request)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, _, out) = w
        .send(
            None,
            json!({ "templateName": "demo-invitation", "demoRequestId": request }),
        )
        .await;
    assert_eq!(
        (status, out),
        (
            StatusCode::NOT_FOUND,
            json!({ "error": "Unknown or expired demo request" })
        )
    );
    assert!(w.queued(&email).await.is_empty());
}
