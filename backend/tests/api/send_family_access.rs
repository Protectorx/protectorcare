//! `send-family-access`: staff email a family contact their Family Portal link and access code.

use crate::common;

use axum::body::{Body, Bytes};
use axum::http::{Request, StatusCode};
use common::*;
use futures_util::StreamExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::sync::Mutex;
use tower::ServiceExt;
use uuid::Uuid;

const IP_HEADER: &str = "x-test-client-ip";

struct World {
    state: AppState,
    admin: PgPool,
    /// The network this test's portal requests come from, its own so its counts are its own.
    ip: String,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
}

struct Staff {
    token: String,
    session: Uuid,
    id: Uuid,
}

struct Family {
    id: Uuid,
    /// The participant.
    client: Uuid,
    email: String,
    /// The token the record was created with (its first link).
    token: String,
}

async fn world() -> World {
    let mut config = config();
    config.client_ip_header = Some(IP_HEADER.into());
    let b = Uuid::new_v4().into_bytes();
    World {
        state: state_with(config, 4).await,
        admin: admin().await,
        ip: format!("10.{}.{}.{}", b[0], b[1], b[2]),
        tenants: Mutex::default(),
        users: Mutex::default(),
    }
}

fn hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

impl World {
    async fn tenant(&self, name: &str) -> Uuid {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, $2, $3)")
            .bind(tenant)
            .bind(name)
            .bind(format!("family-access-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        self.tenants.lock().unwrap().push(tenant);
        tenant
    }

    async fn staff(&self, tenant: Option<Uuid>, roles: &[&str]) -> Staff {
        let (account, session) = live_session(&self.admin).await;
        self.users.lock().unwrap().push(account.id);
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
            token: sign(&claims(account.id, session), SECRET),
            session,
            id: account.id,
        }
    }

    /// A participant and a family contact for them, as staff create one (the participant's consent to share with
    /// family on record; approved, active, with a first token).
    async fn family(&self, tenant: Uuid) -> Family {
        let client: Uuid = sqlx::query_scalar(
            "insert into public.clients (tenant_id, name, segment, status) values ($1, 'Sarah O''Neil & Sons', 'ndis', 'active') \
             returning id",
        )
        .bind(tenant)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        sqlx::query(
            "insert into public.client_consents \
               (tenant_id, client_id, consent_type, granted_by, share_with_kind, scope, source) \
             values ($1, $2, 'share_information', 'Sarah', 'family', '{personal_details}', 'paper')",
        )
        .bind(tenant)
        .bind(client)
        .execute(&self.admin)
        .await
        .unwrap();
        let token = Uuid::new_v4().to_string();
        let email = format!("family-{}@example.test", Uuid::new_v4().simple());
        let id = sqlx::query_scalar(
            "insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, access_token) \
             values ($1, $2, $3, 'Dana & Co', 'daughter', $4) returning id",
        )
        .bind(tenant)
        .bind(client)
        .bind(&email)
        .bind(&token)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        Family {
            id,
            client,
            email,
            token,
        }
    }

    /// A participant who signs in to the app, with no consent on record to share their information with family.
    async fn participant(&self, tenant: Uuid) -> (Uuid, Uuid) {
        let (account, _) = live_session(&self.admin).await;
        self.users.lock().unwrap().push(account.id);
        sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
            .bind(account.id)
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        let client = sqlx::query_scalar(
            "insert into public.clients (tenant_id, name, segment, status, user_id) \
             values ($1, 'Sarah Nguyen', 'ndis', 'active', $2) returning id",
        )
        .bind(tenant)
        .bind(account.id)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        (client, account.id)
    }

    /// One of the schema's own functions, called as a signed-in user (as the app and the staff page call them).
    async fn as_user(&self, user: Uuid, sql: &str, args: &[Uuid]) -> Value {
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)")
            .bind(json!({ "sub": user, "role": "authenticated" }).to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        let mut query = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_string()));
        for arg in args {
            query = query.bind(*arg);
        }
        let out: Value = query.fetch_one(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
        out
    }

    /// A contact the participant nominates in the app (`mportal_nominate_family`).
    async fn nominated(&self, participant: Uuid, client: Uuid) -> Family {
        let email = format!("nominee-{}@example.test", Uuid::new_v4().simple());
        let out = self
            .as_user(
                participant,
                &format!("select public.mportal_nominate_family('Dana & Co', '{email}', 'daughter', null)"),
                &[],
            )
            .await;
        Family {
            id: out["id"].as_str().unwrap().parse().unwrap(),
            client,
            email,
            token: String::new(),
        }
    }

    /// The participant's sharing choice for a contact (`mportal_set_family_access`), made by them in the app or
    /// recorded by staff through the contact's "What the participant shares" choice.
    async fn shares(&self, by: Uuid, family: Uuid, scope: &str) {
        self.as_user(
            by,
            &format!("select public.mportal_set_family_access($1, '{scope}')"),
            &[family],
        )
        .await;
    }

    async fn set(&self, family: Uuid, assignment: &str) {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "update public.family_portal_users set {assignment} where id = $1"
        )))
        .bind(family)
        .execute(&self.admin)
        .await
        .unwrap();
    }

    async fn send(&self, state: &AppState, bearer: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(state, "POST", "/functions/v1/send-family-access", bearer, Some(body)).await
    }

    /// The stored token hash and how many days it still works.
    async fn stored(&self, family: Uuid) -> (Option<String>, Option<f64>) {
        sqlx::query_as(
            "select access_token_hash, (extract(epoch from expires_at - now()) / 86400)::float8 \
               from public.family_portal_users where id = $1",
        )
        .bind(family)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    /// The access emails queued for a contact, oldest first.
    async fn queued(&self, family: &Family) -> Vec<Value> {
        sqlx::query_scalar(
            "select q.message from pgmq.q_transactional_emails q where q.message ->> 'to' = $1 order by q.msg_id",
        )
        .bind(&family.email)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// Whether a token opens the family portal.
    async fn opens(&self, token: &str) -> bool {
        let req = Request::builder()
            .method("POST")
            .uri("/functions/v1/family-portal-data")
            .header(IP_HEADER, &self.ip)
            .header("content-type", "application/json")
            .body(Body::from(json!({ "access_token": token }).to_string()))
            .unwrap();
        app(self.state.clone()).oneshot(req).await.unwrap().status() == StatusCode::OK
    }

    /// Every row the test made, except each organisation and its audit trail, which is append-only by design.
    async fn clean(&self) {
        let tenants = self.tenants.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        let tenant_texts: Vec<String> = tenants.iter().map(Uuid::to_string).collect();
        sqlx::query("delete from public.rate_limit_log where identifier = $1")
            .bind(&self.ip)
            .execute(&self.admin)
            .await
            .unwrap();
        sqlx::query(
            "delete from public.rate_limit_log where identifier in \
               (select id::text from public.family_portal_users where tenant_id = any($1))",
        )
        .bind(&tenants)
        .execute(&self.admin)
        .await
        .unwrap();
        sqlx::query("delete from pgmq.q_transactional_emails where message ->> 'tenant_id' = any($1)")
            .bind(&tenant_texts)
            .execute(&self.admin)
            .await
            .unwrap();
        sqlx::query("delete from public.email_send_log where metadata ->> 'tenant_id' = any($1)")
            .bind(&tenant_texts)
            .execute(&self.admin)
            .await
            .unwrap();
        for sql in [
            "delete from public.notifications where tenant_id = any($1)",
            "delete from public.family_portal_users where tenant_id = any($1)",
            "delete from public.clients where tenant_id = any($1)",
        ] {
            sqlx::query(sql).bind(&tenants).execute(&self.admin).await.unwrap();
        }
        for sql in [
            "delete from public.user_roles where user_id = any($1)",
            "delete from auth.sessions where user_id = any($1)",
            "delete from auth.users where id = any($1)",
        ] {
            sqlx::query(sql).bind(&users).execute(&self.admin).await.unwrap();
        }
    }
}

/// A request to send-family-access with the body as given; the status, and the answer when it is JSON.
async fn send_raw(state: &AppState, bearer: Option<&str>, body: Body) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method("POST")
        .uri("/functions/v1/send-family-access")
        .header("content-type", "application/json");
    if let Some(token) = bearer {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    let res = app(state.clone()).oneshot(req.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = http_body_util::BodyExt::collect(res.into_body())
        .await
        .unwrap()
        .to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

/// A body whose first bytes arrive and whose rest never does.
fn endless() -> Body {
    Body::from_stream(
        futures_util::stream::iter([Ok::<_, std::io::Error>(Bytes::from_static(b"{\"family_user_id\":"))])
            .chain(futures_util::stream::pending()),
    )
}

/// A request that must be answered within 5 seconds.
fn quick<F: std::future::IntoFuture>(request: F) -> tokio::time::Timeout<F::IntoFuture> {
    tokio::time::timeout(std::time::Duration::from_secs(5), request)
}

/// The access code an email carries (the end of its text).
fn code_in(message: &Value) -> String {
    let text = message["text"].as_str().unwrap();
    text.rsplit("Or paste this access code: ").next().unwrap().to_string()
}

#[tokio::test]
async fn a_manager_emails_a_family_member_their_link() {
    let w = world().await;
    let tenant = w.tenant("Harbour & Co Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let f = w.family(tenant).await;
    let sibling = w.family(tenant).await;
    let (sibling_before, _) = w.stored(sibling.id).await;

    let (status, out) = w
        .send(&w.state, Some(&manager.token), json!({ "family_user_id": f.id }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let message_id = out["message_id"].as_str().unwrap().to_string();
    assert_eq!(
        out,
        json!({ "ok": true, "status": "queued", "emailed_to": f.email, "message_id": message_id,
                "delivery_configured": false })
    );

    // one email, carrying a new token on the app's own address
    let queued = w.queued(&f).await;
    assert_eq!(queued.len(), 1);
    let m = &queued[0];
    let token = code_in(m);
    let link = format!("https://app.example.test/family-portal?token={token}");
    assert_eq!(
        (&m["message_id"], &m["to"], &m["from"], &m["subject"], &m["label"]),
        (
            &json!(message_id),
            &json!(f.email),
            &json!("Harbour & Co Care <noreply@notify.prtcas.com.au>"),
            &json!("Your Harbour & Co Care Family Portal access"),
            &json!("family-portal-access")
        )
    );
    assert_eq!(
        (&m["tenant_id"], &m["idempotency_key"]),
        (&json!(tenant), &json!(format!("family-access-{}-initial", f.id)))
    );
    assert_eq!(
        m["text"],
        format!("Open the Family Portal: {link}\n\nOr paste this access code: {token}")
    );
    let html = m["html"].as_str().unwrap();
    for part in [
        "<h2 style=\"color:#ec3013\">Harbour &amp; Co Care — Family Portal access</h2>",
        "<p>Hi Dana &amp; Co,</p>",
        "<p>You now have read-only access to Sarah O&#39;Neil &amp; Sons's care information — shift schedule, care notes, and updates.</p>",
        &format!("<a href=\"{link}\""),
        &format!("<code style=\"font-size:12px\">{token}</code>"),
        "Access is read-only and can be revoked at any time by Harbour &amp; Co Care.",
    ] {
        assert!(html.contains(part), "{part} in {html}");
    }

    // only the hash is stored, for 90 days; the new link works and the old one does not
    let (stored, days) = w.stored(f.id).await;
    assert_eq!(stored.as_deref(), Some(hash(&token).as_str()));
    assert!((89.9..90.1).contains(&days.unwrap()), "{days:?}");
    let plain: Option<String> = sqlx::query_scalar("select access_token from public.family_portal_users where id = $1")
        .bind(f.id)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(plain, None);
    assert!(w.opens(&token).await);
    assert!(!w.opens(&f.token).await);
    // only this record's token: another contact of the organisation keeps theirs
    assert_eq!(w.stored(sibling.id).await.0, sibling_before);
    assert_eq!(sibling_before, Some(hash(&sibling.token)));
    assert!(w.opens(&sibling.token).await);

    // tracked: the page shows the request's status
    let (status, metadata): (String, Value) =
        sqlx::query_as("select status, metadata from public.email_send_log where message_id = $1")
            .bind(&message_id)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(status, "pending");
    assert_eq!(
        metadata,
        json!({ "ref_type": "family_portal_user", "ref_id": f.id, "tenant_id": tenant, "resend": false,
                "requested_by": manager.id })
    );
    w.clean().await;
}

#[tokio::test]
async fn the_automatic_email_goes_once() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let f = w.family(tenant).await;
    let body = json!({ "family_user_id": f.id });
    let (_, first) = w.send(&w.state, Some(&admin.token), body.clone()).await;
    let (stored, _) = w.stored(f.id).await;

    // still on its way: reported, and the link it carries is left working
    let (status, out) = w.send(&w.state, Some(&admin.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({ "ok": true, "status": "already_queued", "emailed_to": f.email, "message_id": first["message_id"],
                "delivery_configured": false })
    );
    assert_eq!(w.stored(f.id).await.0, stored);
    assert_eq!(w.queued(&f).await.len(), 1);

    // sent: reported as such
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, metadata) \
         values ($1, 'family-portal-access', $2, 'sent', $3)",
    )
    .bind(first["message_id"].as_str().unwrap())
    .bind(&f.email)
    .bind(json!({ "tenant_id": tenant }))
    .execute(&w.admin)
    .await
    .unwrap();
    let (_, out) = w.send(&w.state, Some(&admin.token), body).await;
    assert_eq!(
        (&out["status"], &out["message_id"]),
        (&json!("already_sent"), &first["message_id"])
    );
    assert_eq!(w.stored(f.id).await.0, stored);
    w.clean().await;
}

#[tokio::test]
async fn a_resend_issues_a_new_link_but_not_twice_in_a_minute() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let f = w.family(tenant).await;
    let body = json!({ "family_user_id": f.id, "resend": true });

    let (status, out) = w.send(&w.state, Some(&manager.token), body.clone()).await;
    assert_eq!((status, &out["status"]), (StatusCode::OK, &json!("queued")), "{out}");
    let queued = w.queued(&f).await;
    let token = code_in(&queued[0]);
    let key = queued[0]["idempotency_key"].as_str().unwrap();
    assert!(
        key.starts_with(&format!("family-access-{}-initial:resend:", f.id)),
        "{key}"
    );
    assert!(w.opens(&token).await && !w.opens(&f.token).await);

    // a double click: the first request is reported and its link left working
    let (status, again) = w.send(&w.state, Some(&manager.token), body.clone()).await;
    assert_eq!(
        (status, &again["status"]),
        (StatusCode::OK, &json!("already_queued")),
        "{again}"
    );
    assert_eq!(again["message_id"], out["message_id"]);
    assert_eq!(w.queued(&f).await.len(), 1);
    assert!(w.opens(&token).await);

    // once the address is corrected, a re-send goes at once
    let corrected = format!("fixed-{}", f.email);
    w.set(f.id, &format!("email = '{corrected}'")).await;
    let (status, out) = w.send(&w.state, Some(&manager.token), body).await;
    assert_eq!(
        (status, &out["status"], &out["emailed_to"]),
        (StatusCode::OK, &json!("queued"), &json!(corrected))
    );
    assert!(!w.opens(&token).await);
    w.clean().await;
}

#[tokio::test]
async fn two_sends_at_once_change_the_token_once() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    for resend in [false, true] {
        let f = w.family(tenant).await;
        let body = json!({ "family_user_id": f.id, "resend": resend });
        let ((s1, a), (s2, b)) = tokio::join!(
            w.send(&w.state, Some(&manager.token), body.clone()),
            w.send(&w.state, Some(&manager.token), body.clone())
        );
        assert_eq!((s1, s2), (StatusCode::OK, StatusCode::OK), "{a} {b}");
        let mut statuses = [a["status"].as_str().unwrap(), b["status"].as_str().unwrap()];
        statuses.sort();
        assert_eq!(statuses, ["already_queued", "queued"], "resend {resend}");
        let queued = w.queued(&f).await;
        assert_eq!(queued.len(), 1);
        // the one email sent carries the token that works
        let token = code_in(&queued[0]);
        assert_eq!(w.stored(f.id).await.0, Some(hash(&token)));
        assert!(w.opens(&token).await);
    }
    w.clean().await;
}

#[tokio::test]
async fn an_email_that_cannot_be_queued_leaves_the_old_link_working() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let f = w.family(tenant).await;
    let (before, _) = w.stored(f.id).await;
    let function = format!("refuse_{}", Uuid::new_v4().simple());
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "create function public.{function}() returns trigger language plpgsql as $$ begin \
           if new.message ->> 'to' = '{}' then raise exception 'queue refused for a test'; end if; return new; end $$; \
         create trigger {function} before insert on pgmq.q_transactional_emails for each row execute function public.{function}();",
        f.email
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, out) = w
        .send(
            &w.state,
            Some(&manager.token),
            json!({ "family_user_id": f.id, "resend": true }),
        )
        .await;
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "drop trigger {function} on pgmq.q_transactional_emails; drop function public.{function}();"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        (status, out),
        (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "enqueue_failed" }))
    );
    assert_eq!(w.stored(f.id).await.0, before, "the token is unchanged");
    assert!(w.opens(&f.token).await, "the link the contact has still works");
    assert!(w.queued(&f).await.is_empty());
    // the page shows the failure
    let (status,): (String,) = sqlx::query_as(
        "select status from public.email_send_log where metadata ->> 'ref_id' = $1 \
          order by created_at desc, (status = 'pending') limit 1",
    )
    .bind(f.id.to_string())
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(status, "dlq");
    w.clean().await;
}

#[tokio::test]
async fn who_may_send() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let f = w.family(tenant).await;
    let body = json!({ "family_user_id": f.id });
    let (before, _) = w.stored(f.id).await;
    let required = (StatusCode::UNAUTHORIZED, json!({ "error": "Authentication required" }));
    let unauthorized = (StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" }));

    assert_eq!(w.send(&w.state, None, body.clone()).await, required);
    assert_eq!(w.send(&w.state, Some(ANON_KEY), body.clone()).await, required);
    let forged = sign(
        &claims(Uuid::new_v4(), Uuid::new_v4()),
        "another-secret-another-secret-0123456",
    );
    assert_eq!(w.send(&w.state, Some(&forged), body.clone()).await, unauthorized);
    let ended = w.staff(Some(tenant), &["manager"]).await;
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(ended.session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.send(&w.state, Some(&ended.token), body.clone()).await, unauthorized);
    let worker = w.staff(Some(tenant), &["employee"]).await;
    assert_eq!(
        w.send(&w.state, Some(&worker.token), body.clone()).await,
        (StatusCode::FORBIDDEN, json!({ "error": "Admin/manager only" }))
    );
    let homeless = w.staff(None, &["manager"]).await;
    assert_eq!(
        w.send(&w.state, Some(&homeless.token), body.clone()).await,
        (StatusCode::FORBIDDEN, json!({ "error": "No tenant" }))
    );
    // another organisation's manager cannot see the record
    let elsewhere = w.tenant("Elsewhere Care").await;
    let outsider = w.staff(Some(elsewhere), &["manager"]).await;
    assert_eq!(
        w.send(&w.state, Some(&outsider.token), body).await,
        (StatusCode::NOT_FOUND, json!({ "error": "family_user_not_found" }))
    );
    assert_eq!(w.stored(f.id).await.0, before);
    assert!(w.queued(&f).await.is_empty());
    w.clean().await;
}

#[tokio::test]
async fn records_that_cannot_be_sent_to() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["platform_admin"]).await;
    let t = Some(manager.token.as_str());
    let bad = |e: &str| (StatusCode::BAD_REQUEST, json!({ "error": e }));
    assert_eq!(w.send(&w.state, t, json!({})).await, bad("family_user_id required"));
    assert_eq!(
        w.send(&w.state, t, json!({ "family_user_id": "" })).await,
        bad("family_user_id required")
    );
    for id in [json!("not-an-id"), json!(Uuid::new_v4()), json!(12)] {
        assert_eq!(
            w.send(&w.state, t, json!({ "family_user_id": id })).await,
            (StatusCode::NOT_FOUND, json!({ "error": "family_user_not_found" }))
        );
    }
    let (status, out) = call(&w.state, "POST", "/functions/v1/send-family-access", t, None).await;
    assert_eq!((status, out), bad("Invalid JSON"));

    let not_approved = (
        StatusCode::CONFLICT,
        json!({ "error": "this family member's request has not been approved yet. Approve it first, then send the access email.",
                "code": "access_not_approved" }),
    );
    for (assignment, expected) in [
        ("approval_status = 'pending'", not_approved.clone()),
        ("approval_status = 'pending', is_active = false", not_approved),
        (
            "is_active = false",
            (StatusCode::CONFLICT, json!({ "error": "access_inactive" })),
        ),
        ("email = ''", bad("no_email_on_record")),
        (
            "revoked_at = now()",
            (StatusCode::CONFLICT, json!({ "error": "access_revoked" })),
        ),
    ] {
        let f = w.family(tenant).await;
        w.set(f.id, assignment).await;
        let (before, _) = w.stored(f.id).await;
        for resend in [false, true] {
            assert_eq!(
                w.send(&w.state, t, json!({ "family_user_id": f.id, "resend": resend }))
                    .await,
                expected,
                "{assignment}"
            );
        }
        assert_eq!(w.stored(f.id).await.0, before, "{assignment}: the token is unchanged");
        assert!(w.queued(&f).await.is_empty(), "{assignment}");
    }
    w.clean().await;
}

#[tokio::test]
async fn nothing_is_sent_without_the_apps_address() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let f = w.family(tenant).await;
    let (before, _) = w.stored(f.id).await;
    let mut config = config();
    config.site_url = None;
    let unset = state_with(config, 2).await;
    assert_eq!(
        w.send(&unset, Some(&manager.token), json!({ "family_user_id": f.id }))
            .await,
        (
            StatusCode::SERVICE_UNAVAILABLE,
            json!({ "error": "site_url_not_configured",
                    "detail": "The app's address (SITE_URL) is not set, so no access link can be built." })
        )
    );
    assert_eq!(w.stored(f.id).await.0, before);
    assert!(w.queued(&f).await.is_empty());
    assert!(w.opens(&f.token).await);
    w.clean().await;
}

/// The refusal for a contact the participant has not consented to share their information with.
fn consent_required() -> (StatusCode, Value) {
    (
        StatusCode::CONFLICT,
        json!({ "error": "the participant has not consented to share their information with this family member. Once they choose what to share in the app, or you record their choice in this contact's sharing setting (or a consent shared with family under Client Management → Consent), send the access email.",
                "code": "consent_required" }),
    )
}

#[tokio::test]
async fn a_participant_who_has_not_consented_to_share_with_family_is_not_sent_a_link() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let t = Some(manager.token.as_str());
    let refused = consent_required();
    for (what, change) in [
        (
            "withdrawn",
            "update public.client_consents set revoked_at = now(), revoked_by = gen_random_uuid() where client_id = $1",
        ),
        (
            "expired",
            "update public.client_consents set expires_at = now() - interval '1 day' where client_id = $1",
        ),
        (
            "shared with a provider, not family",
            "update public.client_consents set share_with_kind = 'provider' where client_id = $1",
        ),
        (
            "never recorded",
            "delete from public.client_consents where client_id = $1",
        ),
    ] {
        let f = w.family(tenant).await;
        sqlx::query(change).bind(f.client).execute(&w.admin).await.unwrap();
        let (before, _) = w.stored(f.id).await;
        for resend in [false, true] {
            assert_eq!(
                w.send(&w.state, t, json!({ "family_user_id": f.id, "resend": resend }))
                    .await,
                refused,
                "{what}"
            );
        }
        assert_eq!(w.stored(f.id).await.0, before, "{what}: the token is unchanged");
        assert!(w.queued(&f).await.is_empty(), "{what}");
    }

    // a record with no participant has no consent to ask about
    let f = w.family(tenant).await;
    w.set(f.id, "client_id = null").await;
    let (status, out) = w.send(&w.state, t, json!({ "family_user_id": f.id })).await;
    assert_eq!((status, &out["status"]), (StatusCode::OK, &json!("queued")), "{out}");
    let queued = w.queued(&f).await;
    assert!(
        queued[0]["html"]
            .as_str()
            .unwrap()
            .contains("access to your family member's care information")
    );
    w.clean().await;
}

#[tokio::test]
async fn a_contact_the_participant_has_chosen_to_share_with_is_sent_a_link() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let t = Some(manager.token.as_str());
    // no consent to share with family in general: only the participant's choice for each contact
    let (client, participant) = w.participant(tenant).await;
    let send = |f: Uuid, resend: bool| w.send(&w.state, t, json!({ "family_user_id": f, "resend": resend }));

    // a contact the participant nominates in the app, which a manager approves
    let nominee = w.nominated(participant, client).await;
    w.as_user(
        manager.id,
        "select public.staff_decide_family_nomination($1, true, null)",
        &[nominee.id],
    )
    .await;
    // approved, but the participant has not yet chosen what to share with them: nothing is shared until they do
    for resend in [false, true] {
        assert_eq!(send(nominee.id, resend).await, consent_required(), "not chosen yet");
    }
    assert!(w.queued(&nominee).await.is_empty());

    // the participant chooses in the app: sent
    w.shares(participant, nominee.id, "care").await;
    let (status, out) = send(nominee.id, false).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({ "ok": true, "status": "queued", "emailed_to": nominee.email, "message_id": out["message_id"],
                "delivery_configured": false })
    );
    let queued = w.queued(&nominee).await;
    assert_eq!(queued.len(), 1);
    assert_eq!(w.stored(nominee.id).await.0, Some(hash(&code_in(&queued[0]))));

    // a contact staff add, whose sharing choice staff record from the participant's paper or verbal consent
    // ("What the participant shares" on the contact): sent
    let added = w.family(tenant).await;
    sqlx::query("delete from public.client_consents where client_id = $1")
        .bind(added.client)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(send(added.id, true).await, consent_required(), "not recorded yet");
    w.shares(manager.id, added.id, "full").await;
    let (status, out) = send(added.id, true).await;
    assert_eq!((status, &out["status"]), (StatusCode::OK, &json!("queued")), "{out}");

    // a choice covers only the contact it was made for: another contact of the same participant is not sent a link
    let other = w.nominated(participant, client).await;
    w.as_user(
        manager.id,
        "select public.staff_decide_family_nomination($1, true, null)",
        &[other.id],
    )
    .await;
    assert_eq!(send(other.id, true).await, consent_required(), "another contact");
    assert!(w.queued(&other).await.is_empty());

    // and a choice that is withdrawn or has lapsed no longer covers it
    for (what, change) in [
        ("withdrawn", "set revoked_at = now(), revoked_by = gen_random_uuid()"),
        ("expired", "set expires_at = now() - interval '1 day'"),
    ] {
        let f = w.nominated(participant, client).await;
        w.as_user(
            manager.id,
            "select public.staff_decide_family_nomination($1, true, null)",
            &[f.id],
        )
        .await;
        w.shares(participant, f.id, "full").await;
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "update public.client_consents {change} where evidence_ref = $1::text and revoked_at is null"
        )))
        .bind(f.id)
        .execute(&w.admin)
        .await
        .unwrap();
        let (before, _) = w.stored(f.id).await;
        assert_eq!(send(f.id, true).await, consent_required(), "{what}");
        assert_eq!(w.stored(f.id).await.0, before, "{what}: the token is unchanged");
        assert!(w.queued(&f).await.is_empty(), "{what}");
    }
    w.clean().await;
}

#[tokio::test]
async fn a_database_failure_says_nothing_of_the_database() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let f = w.family(tenant).await;
    let (before, _) = w.stored(f.id).await;
    // the record held by another transaction past the service's lock_timeout (5 s)
    let mut held = w.admin.begin().await.unwrap();
    sqlx::query("select 1 from public.family_portal_users where id = $1 for update")
        .bind(f.id)
        .execute(&mut *held)
        .await
        .unwrap();
    let answer = w
        .send(
            &w.state,
            Some(&manager.token),
            json!({ "family_user_id": f.id, "resend": true }),
        )
        .await;
    held.rollback().await.unwrap();
    assert_eq!(
        answer,
        (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "internal_error" }))
    );
    assert_eq!(w.stored(f.id).await.0, before);
    assert!(w.queued(&f).await.is_empty());
    w.clean().await;
}

#[tokio::test]
async fn the_body_is_read_only_for_staff_and_only_up_to_64_kb() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let worker = w.staff(Some(tenant), &["employee"]).await;
    let f = w.family(tenant).await;

    // a body that never finishes: a caller who may not send is answered without it being waited for
    assert_eq!(
        quick(send_raw(&w.state, None, endless()))
            .await
            .expect("answered at once"),
        (StatusCode::UNAUTHORIZED, json!({ "error": "Authentication required" }))
    );
    assert_eq!(
        quick(send_raw(&w.state, Some(&worker.token), endless()))
            .await
            .expect("answered at once"),
        (StatusCode::FORBIDDEN, json!({ "error": "Admin/manager only" }))
    );

    // a manager's body that is slow to arrive holds no database connection while it does: with a single
    // connection, another send goes ahead meanwhile
    let mut narrow = config();
    narrow.client_ip_header = Some(IP_HEADER.into());
    let narrow = state_with(narrow, 1).await;
    let stalled = {
        let (narrow, token) = (narrow.clone(), manager.token.clone());
        tokio::spawn(async move { send_raw(&narrow, Some(&token), endless()).await })
    };
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    let other = w.family(tenant).await;
    let (status, out) = quick(w.send(&narrow, Some(&manager.token), json!({ "family_user_id": other.id })))
        .await
        .expect("not kept waiting for a connection");
    stalled.abort();
    assert_eq!((status, &out["status"]), (StatusCode::OK, &json!("queued")), "{out}");

    // checked again once the body has arrived: a role taken away while it was on its way is refused
    let demoted = w.staff(Some(tenant), &["manager"]).await;
    let (more, rest) = tokio::sync::mpsc::channel::<Bytes>(2);
    let body = Body::from_stream(futures_util::stream::unfold(rest, |mut rest| async move {
        rest.recv().await.map(|b| (Ok::<_, std::io::Error>(b), rest))
    }));
    let answer = {
        let (state, token) = (w.state.clone(), demoted.token.clone());
        tokio::spawn(async move { send_raw(&state, Some(&token), body).await })
    };
    more.send(Bytes::from(format!("{{\"family_user_id\":\"{}\"", f.id)))
        .await
        .unwrap();
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    sqlx::query("delete from public.user_roles where user_id = $1")
        .bind(demoted.id)
        .execute(&w.admin)
        .await
        .unwrap();
    more.send(Bytes::from_static(b"}")).await.unwrap();
    drop(more);
    assert_eq!(
        quick(answer).await.expect("answered").unwrap(),
        (StatusCode::FORBIDDEN, json!({ "error": "Admin/manager only" }))
    );
    assert!(w.queued(&f).await.is_empty());

    // staff: at most 64 KB
    let padded = |n: usize| json!({ "family_user_id": f.id, "padding": "x".repeat(n) });
    assert_eq!(
        w.send(&w.state, Some(&manager.token), padded(64 * 1024)).await,
        (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "Request too large" }))
    );
    assert!(w.queued(&f).await.is_empty());
    let (status, out) = w.send(&w.state, Some(&manager.token), padded(60 * 1024)).await;
    assert_eq!((status, &out["status"]), (StatusCode::OK, &json!("queued")), "{out}");
    w.clean().await;
}

#[tokio::test]
async fn no_link_is_issued_or_emailed_once_the_subscription_has_ended() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let f = w.family(tenant).await;
    let (before, _) = w.stored(f.id).await;
    for closed in [false, true] {
        assert_eq!(lapse(&w.admin, tenant, closed).await, if closed { "closed" } else { "read_only" });
        for body in [json!({ "family_user_id": f.id }), json!({ "family_user_id": f.id, "resend": true })] {
            let (status, out) = w.send(&w.state, Some(&manager.token), body.clone()).await;
            assert_eq!((status, out), (StatusCode::FORBIDDEN, read_only_refusal()), "{body}, closed: {closed}");
        }
    }
    // the link is as it was, and nothing was queued
    assert_eq!(w.stored(f.id).await.0, before);
    assert!(w.queued(&f).await.is_empty());
    // renewed: sent again
    assert_eq!(renew(&w.admin, tenant).await, "open");
    let (status, out) = w
        .send(&w.state, Some(&manager.token), json!({ "family_user_id": f.id }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(w.queued(&f).await.len(), 1);
    w.clean().await;
}
