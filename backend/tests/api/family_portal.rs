//! `family-portal-data`, `family-portal-chat` and `family-portal-feedback`: what a family contact (signed in, or
//! holding a legacy access token) sees and sends through the web family portal.

use crate::common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::Mutex;
use tower::ServiceExt;
use uuid::Uuid;

const IP_HEADER: &str = "x-test-client-ip";
const INVALID_TOKENS: &str = "family-portal:invalid-token";

struct World {
    state: AppState,
    admin: PgPool,
    /// The network this test's requests come from, its own so its counts are its own.
    ip: String,
    networks: Mutex<Vec<String>>,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
}

struct Contact {
    id: Uuid,
    token: String,
}

struct Login {
    user: Uuid,
    session: Uuid,
    jwt: String,
}

/// An address of its own for each caller, so one test's counts never reach another's.
fn network() -> String {
    let b = Uuid::new_v4().into_bytes();
    format!("10.{}.{}.{}", b[0], b[1], b[2])
}

async fn world() -> World {
    let mut config = config();
    config.client_ip_header = Some(IP_HEADER.into());
    let ip = network();
    World {
        state: state_with(config, 4).await,
        admin: admin().await,
        networks: Mutex::new(vec![ip.clone()]),
        ip,
        tenants: Mutex::default(),
        users: Mutex::default(),
    }
}

impl World {
    /// Another network, cleaned up with the rest.
    fn other_network(&self) -> String {
        let ip = network();
        self.networks.lock().unwrap().push(ip.clone());
        ip
    }
    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Harbour Care', $2)")
            .bind(tenant)
            .bind(format!("family-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        self.tenants.lock().unwrap().push(tenant);
        tenant
    }

    async fn participant(&self, tenant: Uuid, name: &str) -> Uuid {
        sqlx::query_scalar(
            "insert into public.clients (tenant_id, name, segment, status, ndis_number_mask, date_of_birth) \
             values ($1, $2, 'ndis', 'active', '******789', '1948-03-09') returning id",
        )
        .bind(tenant)
        .bind(name)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    async fn employee(&self, tenant: Uuid, name: &str) -> Uuid {
        sqlx::query_scalar("insert into public.employees (tenant_id, full_name) values ($1, $2) returning id")
            .bind(tenant)
            .bind(name)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    /// A visit `days` from today (UTC), 09:00 or as given.
    async fn shift(
        &self,
        tenant: Uuid,
        client: Uuid,
        worker: Option<Uuid>,
        days: i32,
        start: &str,
        status: &str,
    ) -> Uuid {
        sqlx::query_scalar(
            "insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, \
                status, notes) \
             values ($1, $2, $3, (now() at time zone 'UTC')::date + $4, $5::time, $5::time + interval '2 hours', $6, \
                'Private progress note') returning id",
        )
        .bind(tenant)
        .bind(client)
        .bind(worker)
        .bind(days)
        .bind(start)
        .bind(status)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    /// A family contact with a legacy access token, approved and active.
    async fn contact(&self, tenant: Uuid, client: Option<Uuid>, name: &str) -> Contact {
        let token = format!("legacy-{}", Uuid::new_v4());
        let id = sqlx::query_scalar(
            "insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, access_token) \
             values ($1, $2, $3, $4, 'daughter', $5) returning id",
        )
        .bind(tenant)
        .bind(client)
        .bind(format!("family-{}@example.test", Uuid::new_v4().simple()))
        .bind(name)
        .bind(&token)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        Contact { id, token }
    }

    async fn set(&self, contact: Uuid, assignment: &str) {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "update public.family_portal_users set {assignment} where id = $1"
        )))
        .bind(contact)
        .execute(&self.admin)
        .await
        .unwrap();
    }

    /// Record the participant's sharing choice, as `mportal_set_family_access` does.
    async fn decide(&self, contact: Uuid, scope: &str) {
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("select set_config('app.mportal_scope', 'on', true)")
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            "update public.family_portal_users set access_scope = $2, access_scope_set_at = now() where id = $1",
        )
        .bind(contact)
        .bind(scope)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    async fn login(&self) -> Login {
        let (account, session) = live_session(&self.admin).await;
        self.users.lock().unwrap().push(account.id);
        Login {
            user: account.id,
            session,
            jwt: sign(&claims(account.id, session), SECRET),
        }
    }

    async fn post(&self, function: &str, bearer: Option<&str>, body: Value) -> (StatusCode, Value) {
        self.post_from(&self.ip, function, bearer, body).await
    }

    async fn post_from(&self, ip: &str, function: &str, bearer: Option<&str>, body: Value) -> (StatusCode, Value) {
        self.send_raw(ip, function, bearer, Body::from(body.to_string())).await
    }

    /// One request through the whole app, from `ip`, with the body as given.
    async fn send_raw(&self, ip: &str, function: &str, bearer: Option<&str>, body: Body) -> (StatusCode, Value) {
        let mut req = Request::builder()
            .method("POST")
            .uri(format!("/functions/v1/{function}"))
            .header(IP_HEADER, ip)
            .header("content-type", "application/json");
        if let Some(token) = bearer {
            req = req.header("authorization", format!("Bearer {token}"));
        }
        let res = app(self.state.clone()).oneshot(req.body(body).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// Invalid access tokens counted against a network in the last minute.
    async fn invalid_from(&self, ip: &str) -> i64 {
        sqlx::query_scalar(
            "select count(*) from public.rate_limit_log where identifier = $1 and endpoint = $2 \
               and hit_at > now() - interval '1 minute'",
        )
        .bind(ip)
        .bind(INVALID_TOKENS)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    async fn count(&self, sql: &str, id: Uuid) -> i64 {
        sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_string()))
            .bind(id)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    /// Pretend `hits` requests were already counted against a contact's limit.
    async fn already_counted(&self, contact: Uuid, endpoint: &str, hits: i32) {
        self.already_counted_for(&contact.to_string(), endpoint, hits).await
    }

    async fn already_counted_for(&self, identifier: &str, endpoint: &str, hits: i32) {
        sqlx::query(
            "insert into public.rate_limit_log (identifier, endpoint) select $1, $2 from generate_series(1, $3)",
        )
        .bind(identifier)
        .bind(endpoint)
        .bind(hits)
        .execute(&self.admin)
        .await
        .unwrap();
    }

    /// A trigger that refuses every row of `tenant` written to `table` until it is dropped (the returned name).
    async fn refuse_writes(&self, table: &str, tenant: Uuid) -> String {
        let function = format!("refuse_{}", Uuid::new_v4().simple());
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
            "create function public.{function}() returns trigger language plpgsql as $$ begin \
               if new.tenant_id = '{tenant}' then raise exception 'refused for a test: secret database words'; end if; \
               return new; end $$; \
             create trigger {function} before insert on {table} for each row execute function public.{function}();"
        )))
        .execute(&self.admin)
        .await
        .unwrap();
        format!("drop trigger {function} on {table}; drop function public.{function}();")
    }

    async fn allow_writes(&self, undo: &str) {
        sqlx::raw_sql(sqlx::AssertSqlSafe(undo.to_string()))
            .execute(&self.admin)
            .await
            .unwrap();
    }

    /// Every row the test made, except each organisation and its audit trail, which is append-only by design.
    async fn clean(&self) {
        let tenants = self.tenants.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        let networks = self.networks.lock().unwrap().clone();
        sqlx::query("delete from public.rate_limit_log where identifier = any($1)")
            .bind(&networks)
            .execute(&self.admin)
            .await
            .unwrap();
        for sql in [
            "delete from public.rate_limit_log where identifier in \
               (select id::text from public.family_portal_users where tenant_id = any($1))",
            "delete from public.activities where tenant_id = any($1)",
            "delete from public.worker_referrals where tenant_id = any($1)",
            "delete from public.chat_sessions where tenant_id = any($1)",
            "delete from public.family_portal_feedback where tenant_id = any($1)",
            "delete from public.family_portal_users where tenant_id = any($1)",
            // made by the schema when a visit with a worker is completed
            "delete from public.shift_pay where shift_id in (select id from public.client_shifts where tenant_id = any($1))",
            "delete from public.client_shifts where tenant_id = any($1)",
            "delete from public.care_plans where tenant_id = any($1)",
            "delete from public.employees where tenant_id = any($1)",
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

async fn json_of(admin: &PgPool, sql: &str, id: Uuid) -> Value {
    sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_string()))
        .bind(id)
        .fetch_one(admin)
        .await
        .unwrap()
}

// ---- family-portal-data -------------------------------------------------------------------------------------------

#[tokio::test]
async fn data_a_token_holder_sees_their_participant_and_nothing_else() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah O'Neil").await;
    // a real NDIS number: the schema keeps it encrypted and masked, and only the mask is sent
    sqlx::query("update public.clients set ndis_number = '431234789' where id = $1")
        .bind(client)
        .execute(&w.admin)
        .await
        .unwrap();
    let mask: String = sqlx::query_scalar("select ndis_number_mask from public.clients where id = $1")
        .bind(client)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert!(mask.ends_with("789") && !mask.contains("431234"), "{mask}");
    let other = w.participant(tenant, "Somebody Else").await;
    let wendy = w.employee(tenant, "Wendy Worker").await;
    let older = w.shift(tenant, client, Some(wendy), -10, "09:00", "completed").await;
    let morning = w.shift(tenant, client, Some(wendy), -2, "08:00", "completed").await;
    let afternoon = w.shift(tenant, client, None, -2, "14:00", "completed").await;
    let soon = w.shift(tenant, client, Some(wendy), 1, "10:00", "scheduled").await;
    let later = w.shift(tenant, client, None, 7, "10:00", "approved").await;
    // not shown: a cancelled visit, one beyond the next week, another participant's
    w.shift(tenant, client, Some(wendy), 2, "10:00", "cancelled").await;
    w.shift(tenant, client, Some(wendy), 8, "10:00", "scheduled").await;
    w.shift(tenant, other, Some(wendy), -1, "09:00", "completed").await;
    sqlx::query(
        "insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date, segment, notes) \
         values ($1, $2, 'ndis', 'active', '2026-01-01', '2026-12-31', 'ndis', 'Clinical narrative')",
    )
    .bind(tenant)
    .bind(client)
    .execute(&w.admin)
    .await
    .unwrap();
    let c = w.contact(tenant, Some(client), "Dana O'Neil").await;
    let feedback: Uuid = sqlx::query_scalar(
        "insert into public.family_portal_feedback (tenant_id, client_id, portal_user_id, shift_id, rating, comments) \
         values ($1, $2, $3, $4, 'positive', 'Lovely visit') returning id",
    )
    .bind(tenant)
    .bind(client)
    .bind(c.id)
    .bind(older)
    .fetch_one(&w.admin)
    .await
    .unwrap();

    let (status, out) = w
        .post("family-portal-data", None, json!({ "access_token": c.token }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");

    let admin = &w.admin;
    let visit = |id: Uuid| async move {
        json_of(
            admin,
            "select jsonb_build_object('id', s.id, 'shift_date', s.shift_date, 'start_time', s.start_time, \
                    'end_time', s.end_time, 'status', s.status, 'worker_name', e.full_name) \
               from public.client_shifts s left join public.employees e on e.id = s.employee_id where s.id = $1",
            id,
        )
        .await
    };
    let feedback_at = json_of(
        &w.admin,
        "select to_jsonb(created_at) from public.family_portal_feedback where id = $1",
        feedback,
    )
    .await;
    let expected = json!({
        "family_user": {
            "family_name": "Dana O'Neil", "relationship": "daughter", "tenant_id": tenant, "client_id": client,
            "access_scope": "care", "access_decided": false,
        },
        "kind": "client",
        "clients": [{ "id": client, "name": "Sarah O'Neil", "segment": "ndis", "status": "active",
                      "ndis_number": mask, "date_of_birth": "1948-03-09" }],
        // newest first, and within a day the later visit first
        "shifts": [visit(afternoon).await, visit(morning).await, visit(older).await],
        "schedule": [visit(soon).await, visit(later).await],
        // the participant has not made their sharing choice: visit times only
        "care_plans": [],
        "feedback": [{ "id": feedback, "rating": "positive", "comment": "Lovely visit", "created_at": feedback_at }],
    });
    assert_eq!(out, expected);
    assert_eq!(out["shifts"][0]["worker_name"], Value::Null);
    assert_eq!(out["shifts"][1]["worker_name"], "Wendy Worker");
    assert!(!out.to_string().contains("Private progress note"));
    assert!(!out.to_string().contains("431234789"));
    let stamped: bool = sqlx::query_scalar(
        "select last_login > now() - interval '1 minute' from public.family_portal_users where id = $1",
    )
    .bind(c.id)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert!(stamped, "last_login is stamped");
    w.clean().await;
}

#[tokio::test]
async fn data_care_plans_follow_the_sharing_choice() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let plan: Uuid = sqlx::query_scalar(
        "insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date, segment, notes) \
         values ($1, $2, 'ndis', 'active', '2026-01-01', '2026-12-31', 'ndis', 'Clinical narrative') returning id",
    )
    .bind(tenant)
    .bind(client)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    let c = w.contact(tenant, Some(client), "Dana").await;
    w.decide(c.id, "full").await;
    let (status, out) = w
        .post("family-portal-data", None, json!({ "access_token": c.token }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        (
            &out["family_user"]["access_scope"],
            &out["family_user"]["access_decided"]
        ),
        (&json!("full"), &json!(true))
    );
    assert_eq!(
        out["care_plans"],
        json!([{ "id": plan, "plan_type": "ndis", "status": "active", "plan_start_date": "2026-01-01",
                 "plan_end_date": "2026-12-31", "segment": "ndis" }])
    );
    w.clean().await;
}

#[tokio::test]
async fn data_a_signed_in_family_login_needs_no_token() {
    let w = world().await;
    let tenant = w.tenant().await;
    let first = w.participant(tenant, "First Participant").await;
    let second = w.participant(tenant, "Second Participant").await;
    let login = w.login().await;
    let older = w.contact(tenant, Some(first), "Dana").await;
    let newer = w.contact(tenant, Some(second), "Dana").await;
    for c in [&older, &newer] {
        w.set(c.id, &format!("user_id = '{}'", login.user)).await;
    }
    w.set(newer.id, "created_at = now() + interval '1 second'").await;

    // the newest valid record, as before
    let (status, out) = w.post("family-portal-data", Some(&login.jwt), json!({})).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["family_user"]["client_id"], json!(second));

    // a newer record that is unapproved, expired, inactive or withdrawn is passed over
    for (n, state) in [
        "approval_status = 'pending'",
        "expires_at = now() - interval '1 minute'",
        "is_active = false",
        "revoked_at = now()",
    ]
    .into_iter()
    .enumerate()
    {
        let fresh = w.contact(tenant, Some(first), "Dana").await;
        w.set(
            fresh.id,
            &format!(
                "user_id = '{}', created_at = now() + interval '{} minutes', {state}",
                login.user,
                n + 1
            ),
        )
        .await;
        let (status, out) = w.post("family-portal-data", Some(&login.jwt), json!({})).await;
        assert_eq!(status, StatusCode::OK, "{state}: {out}");
        assert_eq!(out["family_user"]["client_id"], json!(second), "{state}");
    }
    w.set(newer.id, "revoked_at = now()").await;
    let (status, out) = w.post("family-portal-data", Some(&login.jwt), json!({})).await;
    assert_eq!(
        (status, &out["family_user"]["client_id"]),
        (StatusCode::OK, &json!(first)),
        "{out}"
    );
    w.clean().await;
}

#[tokio::test]
async fn data_who_may_ask() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let missing = (StatusCode::BAD_REQUEST, json!({ "error": "Missing authentication" }));
    let invalid = (StatusCode::UNAUTHORIZED, json!({ "error": "Invalid or expired token" }));

    assert_eq!(w.post("family-portal-data", None, json!({})).await, missing);
    assert_eq!(w.post("family-portal-data", Some(ANON_KEY), json!({})).await, missing);
    assert_eq!(
        w.post("family-portal-data", None, json!({ "access_token": "short" }))
            .await,
        missing
    );
    assert_eq!(
        w.post("family-portal-data", None, json!({ "access_token": 1234567890123u64 }))
            .await,
        missing
    );
    assert_eq!(
        w.post(
            "family-portal-data",
            None,
            json!({ "access_token": format!("x{}", c.token) })
        )
        .await,
        invalid
    );
    assert_eq!(
        w.post("family-portal-data", None, json!({ "access_token": "x".repeat(300) }))
            .await,
        invalid
    );

    // a token whose record is withdrawn, unapproved, inactive or expired opens nothing
    for (assignment, undo) in [
        ("approval_status = 'pending'", "approval_status = 'approved'"),
        ("is_active = false", "is_active = true"),
        (
            "expires_at = now() - interval '1 minute'",
            "expires_at = now() + interval '1 day'",
        ),
        ("revoked_at = now()", ""),
    ] {
        w.set(c.id, assignment).await;
        assert_eq!(
            w.post("family-portal-data", None, json!({ "access_token": c.token }))
                .await,
            invalid,
            "{assignment}"
        );
        if !undo.is_empty() {
            w.set(c.id, undo).await;
        }
    }

    // a login with no family record, an ended session, or a token this service did not sign: the body's token
    // decides, as before
    let fresh = w.contact(tenant, Some(client), "Fresh").await;
    let staff = w.login().await;
    assert_eq!(w.post("family-portal-data", Some(&staff.jwt), json!({})).await, missing);
    let (status, _) = w
        .post(
            "family-portal-data",
            Some(&staff.jwt),
            json!({ "access_token": fresh.token }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let family_login = w.login().await;
    w.set(fresh.id, &format!("user_id = '{}'", family_login.user)).await;
    let (status, _) = w.post("family-portal-data", Some(&family_login.jwt), json!({})).await;
    assert_eq!(status, StatusCode::OK);
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(family_login.session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(
        w.post("family-portal-data", Some(&family_login.jwt), json!({})).await,
        missing
    );
    let forged = sign(
        &claims(family_login.user, Uuid::new_v4()),
        "another-secret-another-secret-0123456",
    );
    assert_eq!(w.post("family-portal-data", Some(&forged), json!({})).await, missing);
    let (status, _) = w
        .post(
            "family-portal-data",
            Some(&forged),
            json!({ "access_token": fresh.token }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    w.clean().await;
}

#[tokio::test]
async fn data_a_record_with_no_participant_is_not_found() {
    let w = world().await;
    let tenant = w.tenant().await;
    let c = w.contact(tenant, None, "Guardian").await;
    assert_eq!(
        w.post("family-portal-data", None, json!({ "access_token": c.token }))
            .await,
        (StatusCode::NOT_FOUND, json!({ "error": "Portal user has no subject" }))
    );
    let stamped: bool =
        sqlx::query_scalar("select last_login is not null from public.family_portal_users where id = $1")
            .bind(c.id)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert!(!stamped, "last_login is stamped only for a record with a participant");
    w.clean().await;
}

#[tokio::test]
async fn data_lists_are_the_latest_and_the_ratings_only_the_contacts_own() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let sibling = w.contact(tenant, Some(client), "Sam").await;
    w.decide(c.id, "full").await;

    // 32 completed visits, one a day: the newest 30
    let mut completed = Vec::new();
    for day in 1..=32 {
        completed.push(w.shift(tenant, client, None, -day, "09:00", "completed").await);
    }
    // the coming week starts today; a scheduled or approved visit already past is not coming
    let today = w.shift(tenant, client, None, 0, "15:00", "scheduled").await;
    w.shift(tenant, client, None, -1, "15:00", "scheduled").await;
    w.shift(tenant, client, None, -3, "15:00", "approved").await;
    // 6 care plans: the 5 that start latest
    sqlx::query(
        "insert into public.care_plans (tenant_id, client_id, plan_type, status, plan_start_date, plan_end_date, segment) \
         select $1, $2, 'ndis', 'active', make_date(2020 + n, 1, 1), make_date(2020 + n, 12, 31), 'ndis' \
           from generate_series(1, 6) n",
    )
    .bind(tenant)
    .bind(client)
    .execute(&w.admin)
    .await
    .unwrap();
    // 22 ratings of the contact's own, and the newest of all by another contact of the same participant
    sqlx::query(
        "insert into public.family_portal_feedback (tenant_id, client_id, portal_user_id, rating, comments, created_at) \
         select $1, $2, $3, 'positive', 'mine ' || n, now() - make_interval(mins => n) from generate_series(1, 22) n",
    )
    .bind(tenant)
    .bind(client)
    .bind(c.id)
    .execute(&w.admin)
    .await
    .unwrap();
    sqlx::query(
        "insert into public.family_portal_feedback (tenant_id, client_id, portal_user_id, rating, comments) \
         values ($1, $2, $3, 'issue', 'not yours to read')",
    )
    .bind(tenant)
    .bind(client)
    .bind(sibling.id)
    .execute(&w.admin)
    .await
    .unwrap();

    let (status, out) = w
        .post("family-portal-data", None, json!({ "access_token": c.token }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let ids = |list: &Value| -> Vec<Uuid> {
        list.as_array()
            .unwrap()
            .iter()
            .map(|v| v["id"].as_str().unwrap().parse().unwrap())
            .collect()
    };
    assert_eq!(ids(&out["shifts"]), completed[..30].to_vec());
    assert_eq!(ids(&out["schedule"]), vec![today]);
    let starts: Vec<&str> = out["care_plans"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["plan_start_date"].as_str().unwrap())
        .collect();
    assert_eq!(
        starts,
        ["2026-01-01", "2025-01-01", "2024-01-01", "2023-01-01", "2022-01-01"]
    );
    let comments: Vec<&str> = out["feedback"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["comment"].as_str().unwrap())
        .collect();
    let expected: Vec<String> = (1..=20).map(|n| format!("mine {n}")).collect();
    assert_eq!(comments, expected);
    assert!(!out.to_string().contains("not yours to read"));
    w.clean().await;
}

#[tokio::test]
async fn data_loads_are_limited_per_contact() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let busy = w.contact(tenant, Some(client), "Busy").await;
    let calm = w.contact(tenant, Some(client), "Calm").await;
    let load = |c: &Contact| w.post("family-portal-data", None, json!({ "access_token": c.token }));

    // 19 already this minute: the 20th loads, the 21st does not
    w.already_counted(busy.id, "family-portal-data:minute", 19).await;
    assert_eq!(load(&busy).await.0, StatusCode::OK);
    assert_eq!(
        load(&busy).await,
        (
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "Too many requests — please wait a minute and try again." })
        )
    );
    // another contact is counted apart
    assert_eq!(load(&calm).await.0, StatusCode::OK);
    // a load that is refused for another reason is not counted
    let guardian = w.contact(tenant, None, "Guardian").await;
    assert_eq!(load(&guardian).await.0, StatusCode::NOT_FOUND);
    assert_eq!(
        w.count(
            "select count(*) from public.rate_limit_log where identifier = $1::text",
            guardian.id
        )
        .await,
        0
    );
    w.clean().await;
}

#[tokio::test]
async fn invalid_tokens_are_limited_per_network() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let login = w.login().await;
    let signed_in = w.contact(tenant, Some(client), "Signed In").await;
    w.set(signed_in.id, &format!("user_id = '{}'", login.user)).await;
    let wrong = json!({ "access_token": format!("wrong-{}", Uuid::new_v4()), "action": "open", "rating": "positive" });
    let invalid = (StatusCode::UNAUTHORIZED, json!({ "error": "Invalid or expired token" }));
    let limited = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "error": "Too many attempts — please try again in a minute." }),
    );

    // valid tokens are not counted
    for function in ["family-portal-data", "family-portal-chat", "family-portal-feedback"] {
        let body = json!({ "access_token": c.token, "action": "open", "rating": "positive" });
        assert_eq!(w.post(function, None, body).await.0, StatusCode::OK, "{function}");
    }
    assert_eq!(w.invalid_from(&w.ip).await, 0);

    // 59 wrong tokens this minute: the 60th is refused as invalid (and counted), then wrong ones get 429
    w.already_counted_for(&w.ip, INVALID_TOKENS, 59).await;
    assert_eq!(w.post("family-portal-data", None, wrong.clone()).await, invalid);
    assert_eq!(w.invalid_from(&w.ip).await, 60);
    for function in ["family-portal-data", "family-portal-chat", "family-portal-feedback"] {
        assert_eq!(w.post(function, None, wrong.clone()).await, limited, "{function}");
        // a valid token from the same network still works: it is never refused for its network
        let valid = json!({ "access_token": c.token, "action": "open", "rating": "positive" });
        assert_eq!(
            w.post(function, None, valid).await.0,
            StatusCode::OK,
            "{function}: a valid token is not held back"
        );
    }
    assert_eq!(w.invalid_from(&w.ip).await, 60, "a refusal is not counted again");
    // a signed-in login is not held back by its network
    let (status, out) = w.post("family-portal-data", Some(&login.jwt), json!({})).await;
    assert_eq!(
        (status, &out["family_user"]["family_name"]),
        (StatusCode::OK, &json!("Signed In"))
    );
    // another network is counted apart
    let elsewhere = w.other_network();
    let (status, _) = w
        .post_from(
            &elsewhere,
            "family-portal-data",
            None,
            json!({ "access_token": c.token }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        w.post_from(&elsewhere, "family-portal-chat", None, wrong.clone()).await,
        invalid
    );
    assert_eq!(w.invalid_from(&elsewhere).await, 1);
    w.clean().await;
}

#[tokio::test]
async fn bodies_over_64_kb_are_refused() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    for function in ["family-portal-data", "family-portal-chat", "family-portal-feedback"] {
        let body = |padding: usize| json!({ "access_token": c.token, "action": "open", "rating": "positive", "padding": "x".repeat(padding) });
        assert_eq!(
            w.post(function, None, body(64 * 1024)).await.0,
            StatusCode::PAYLOAD_TOO_LARGE,
            "{function}"
        );
        assert_eq!(
            w.post(function, None, body(60 * 1024)).await.0,
            StatusCode::OK,
            "{function}"
        );
    }
    w.clean().await;
}

// ---- family-portal-chat -------------------------------------------------------------------------------------------

async fn messages_in(w: &World, session: Uuid) -> i64 {
    w.count(
        "select count(*) from public.chat_messages where session_id = $1",
        session,
    )
    .await
}

async fn sessions_of(w: &World, contact: Uuid) -> i64 {
    w.count(
        "select count(*) from public.chat_sessions where family_user_id = $1",
        contact,
    )
    .await
}

#[tokio::test]
async fn chat_open_send_and_poll() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let token = json!(c.token);

    // opening starts nothing
    assert_eq!(
        w.post(
            "family-portal-chat",
            None,
            json!({ "access_token": token, "action": "open" })
        )
        .await,
        (StatusCode::OK, json!({ "session_id": null, "messages": [] }))
    );
    assert_eq!(sessions_of(&w, c.id).await, 0);

    // the first message starts the chat
    let (status, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": token, "action": "send", "message": "  Hello there  " }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let session: Uuid = out["session_id"].as_str().unwrap().parse().unwrap();
    let first = json_of(
        &w.admin,
        "select jsonb_build_object('id', id, 'sender_type', sender_type, 'body', body, 'created_at', created_at) \
           from public.chat_messages where session_id = $1",
        session,
    )
    .await;
    assert_eq!(
        out,
        json!({ "ok": true, "session_id": session, "messages": [first.clone()] })
    );
    assert_eq!(
        (&first["sender_type"], &first["body"]),
        (&json!("family"), &json!("Hello there"))
    );
    let (session_tenant, visitor, state): (Uuid, String, String) =
        sqlx::query_as("select tenant_id, visitor_name, status from public.chat_sessions where id = $1")
            .bind(session)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(
        (session_tenant, visitor.as_str(), state.as_str()),
        (tenant, "Dana", "waiting")
    );

    // a send without session_id goes to the open chat
    let (status, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": token, "action": "send", "message": "Second" }),
        )
        .await;
    assert_eq!((status, &out["session_id"]), (StatusCode::OK, &json!(session)), "{out}");
    assert_eq!(sessions_of(&w, c.id).await, 1);

    // the care team replies
    sqlx::query(
        "insert into public.chat_messages (session_id, tenant_id, sender_type, body, created_at) \
         values ($1, $2, 'staff', 'Hi Dana', now() + interval '1 second')",
    )
    .bind(session)
    .bind(tenant)
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": token, "action": "poll", "session_id": session }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        (&out["session_id"], &out["status"]),
        (&json!(session), &json!("waiting"))
    );
    let bodies: Vec<&str> = out["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["body"].as_str().unwrap())
        .collect();
    assert_eq!(bodies, ["Hello there", "Second", "Hi Dana"]);
    let (_, opened) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": token, "action": "open" }),
        )
        .await;
    assert_eq!(
        (&opened["session_id"], &opened["messages"]),
        (&json!(session), &out["messages"])
    );
    w.clean().await;
}

#[tokio::test]
async fn chat_shows_the_newest_200_messages_oldest_first() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let session: Uuid = sqlx::query_scalar(
        "insert into public.chat_sessions (tenant_id, family_user_id, status) values ($1, $2, 'active') returning id",
    )
    .bind(tenant)
    .bind(c.id)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    sqlx::query(
        "insert into public.chat_messages (session_id, tenant_id, sender_type, body, created_at) \
         select $1, $2, case when n % 2 = 0 then 'staff' else 'family' end, 'm' || n, \
                now() - make_interval(secs => 300 - n) from generate_series(1, 205) n",
    )
    .bind(session)
    .bind(tenant)
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": c.token, "action": "poll", "session_id": session }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let bodies: Vec<&str> = out["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["body"].as_str().unwrap())
        .collect();
    assert_eq!(bodies.len(), 200);
    assert_eq!((bodies[0], bodies[199]), ("m6", "m205"));
    // a new message is in the answer to its own send
    let (status, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": c.token, "action": "send", "message": "newest" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let messages = out["messages"].as_array().unwrap();
    assert_eq!((messages.len(), &messages[199]["body"]), (200, &json!("newest")));
    w.clean().await;
}

#[tokio::test]
async fn chat_two_first_messages_at_once_start_one_chat() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let send = |text: &'static str| {
        w.post(
            "family-portal-chat",
            None,
            json!({ "access_token": c.token, "action": "send", "message": text }),
        )
    };
    let ((s1, a), (s2, b)) = tokio::join!(send("from tab one"), send("from tab two"));
    assert_eq!((s1, s2), (StatusCode::OK, StatusCode::OK), "{a} {b}");
    assert_eq!(a["session_id"], b["session_id"]);
    assert_eq!(sessions_of(&w, c.id).await, 1);
    let session: Uuid = a["session_id"].as_str().unwrap().parse().unwrap();
    assert_eq!(messages_in(&w, session).await, 2);
    w.clean().await;
}

#[tokio::test]
async fn chat_a_contact_reads_and_writes_only_their_own_chats() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let mine = w.contact(tenant, Some(client), "Dana").await;
    let theirs = w.contact(tenant, Some(client), "Sam").await;
    let (_, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": theirs.token, "action": "send", "message": "private" }),
        )
        .await;
    let their_session = out["session_id"].clone();
    let not_found = (StatusCode::NOT_FOUND, json!({ "error": "Session not found" }));
    for body in [
        json!({ "access_token": mine.token, "action": "poll", "session_id": their_session }),
        json!({ "access_token": mine.token, "action": "send", "session_id": their_session, "message": "hi" }),
        json!({ "access_token": mine.token, "action": "poll", "session_id": "not-a-session" }),
        json!({ "access_token": mine.token, "action": "poll", "session_id": 42 }),
    ] {
        assert_eq!(
            w.post("family-portal-chat", None, body.clone()).await,
            not_found,
            "{body}"
        );
    }
    let their_session: Uuid = their_session.as_str().unwrap().parse().unwrap();
    assert_eq!(messages_in(&w, their_session).await, 1);
    // the other contact's open chat is not mine to continue
    let (_, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": mine.token, "action": "open" }),
        )
        .await;
    assert_eq!(out, json!({ "session_id": null, "messages": [] }));

    // an ended chat can be read but not written to
    sqlx::query("update public.chat_sessions set status = 'ended', ended_at = now() where id = $1")
        .bind(their_session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(
        w.post(
            "family-portal-chat",
            None,
            json!({ "access_token": theirs.token, "action": "send", "session_id": their_session, "message": "again" })
        )
        .await,
        (StatusCode::CONFLICT, json!({ "error": "This chat has ended" }))
    );
    let (status, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": theirs.token, "action": "poll", "session_id": their_session }),
        )
        .await;
    assert_eq!((status, &out["status"]), (StatusCode::OK, &json!("ended")));
    // after it ended, the next first message starts a new chat
    let (_, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": theirs.token, "action": "send", "message": "new" }),
        )
        .await;
    assert_ne!(out["session_id"], json!(their_session));
    assert_eq!(sessions_of(&w, theirs.id).await, 2);
    w.clean().await;
}

#[tokio::test]
async fn chat_requests_are_checked() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let t = json!(c.token);
    let bad = |e: &str| (StatusCode::BAD_REQUEST, json!({ "error": e }));
    for (body, expected) in [
        (json!({ "action": "open" }), bad("Missing authentication")),
        (
            json!({ "access_token": "", "action": "open" }),
            bad("Missing authentication"),
        ),
        (
            json!({ "access_token": "nope", "action": "open" }),
            (StatusCode::UNAUTHORIZED, json!({ "error": "Invalid or expired token" })),
        ),
        (json!({ "access_token": t, "action": "dance" }), bad("Unknown action")),
        (json!({ "access_token": t }), bad("Unknown action")),
        (
            json!({ "access_token": t, "action": "poll" }),
            bad("session_id required"),
        ),
        (json!({ "access_token": t, "action": "send" }), bad("Message required")),
        (
            json!({ "access_token": t, "action": "send", "message": "   " }),
            bad("Message required"),
        ),
        (
            json!({ "access_token": t, "action": "send", "message": 42 }),
            bad("Message required"),
        ),
        (
            json!({ "access_token": t, "action": "send", "message": { "text": "hi" } }),
            bad("Message required"),
        ),
        (
            json!({ "access_token": t, "action": "send", "message": "x".repeat(2001) }),
            bad("Message too long"),
        ),
        (
            json!({ "access_token": t, "action": "send", "message": "a\u{0}b" }),
            bad("Message contains a character that cannot be sent"),
        ),
    ] {
        assert_eq!(
            w.post("family-portal-chat", None, body.clone()).await,
            expected,
            "{body}"
        );
    }
    assert_eq!(sessions_of(&w, c.id).await, 0, "nothing was started");
    let (status, out) = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": t, "action": "send", "message": "é".repeat(2000) }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "2,000 characters is allowed: {out}");
    w.clean().await;
}

#[tokio::test]
async fn chat_sends_are_limited_per_contact() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let busy = w.contact(tenant, Some(client), "Busy").await;
    let calm = w.contact(tenant, Some(client), "Calm").await;
    let send = |c: &Contact| {
        w.post(
            "family-portal-chat",
            None,
            json!({ "access_token": c.token, "action": "send", "message": "hello" }),
        )
    };
    let limited = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "error": "Too many messages — please wait a moment before sending another." }),
    );

    // 11 already this minute: the 12th goes, the 13th does not
    w.already_counted(busy.id, "family-portal-chat:send:minute", 11).await;
    let (status, out) = send(&busy).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let session: Uuid = out["session_id"].as_str().unwrap().parse().unwrap();
    assert_eq!(send(&busy).await, limited);
    assert_eq!(messages_in(&w, session).await, 1, "a refused message is not written");
    // another contact is counted apart
    assert_eq!(send(&calm).await.0, StatusCode::OK);

    // and 100 an hour
    let hourly = w.contact(tenant, Some(client), "Hourly").await;
    w.already_counted(hourly.id, "family-portal-chat:send:hour", 100).await;
    assert_eq!(send(&hourly).await, limited);
    assert_eq!(sessions_of(&w, hourly.id).await, 0);

    // a send into the chat already started is counted too (the widget names it on every message after the first)
    let chatty = w.contact(tenant, Some(client), "Chatty").await;
    let (status, out) = send(&chatty).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let session = out["session_id"].clone();
    // the first message and 10 more this minute: the 12th goes, the 13th does not
    w.already_counted(chatty.id, "family-portal-chat:send:minute", 10).await;
    let into = |text: &str| {
        w.post(
            "family-portal-chat",
            None,
            json!({ "access_token": chatty.token, "action": "send", "session_id": session, "message": text }),
        )
    };
    assert_eq!(into("twelfth").await.0, StatusCode::OK);
    assert_eq!(into("thirteenth").await, limited);
    let session: Uuid = session.as_str().unwrap().parse().unwrap();
    assert_eq!(messages_in(&w, session).await, 2);
    w.clean().await;
}

#[tokio::test]
async fn chat_a_message_that_cannot_be_written_says_so_in_its_own_words() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let undo = w.refuse_writes("public.chat_messages", tenant).await;
    let answer = w
        .post(
            "family-portal-chat",
            None,
            json!({ "access_token": c.token, "action": "send", "message": "hello" }),
        )
        .await;
    w.allow_writes(&undo).await;
    assert_eq!(
        answer,
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Could not send message" })
        )
    );
    // nothing of it is kept: not the chat it would have started, not its count
    assert_eq!(sessions_of(&w, c.id).await, 0);
    assert_eq!(
        w.count(
            "select count(*) from public.rate_limit_log where identifier = $1::text",
            c.id
        )
        .await,
        0
    );
    w.clean().await;
}

// ---- family-portal-feedback ---------------------------------------------------------------------------------------

async fn feedback_rows(w: &World, contact: Uuid) -> Vec<(Uuid, Uuid, Option<Uuid>, String, Option<String>)> {
    sqlx::query_as(
        "select id, client_id, shift_id, rating, comments from public.family_portal_feedback \
          where portal_user_id = $1 order by created_at, id",
    )
    .bind(contact)
    .fetch_all(&w.admin)
    .await
    .unwrap()
}

async fn notes(w: &World, tenant: Uuid) -> Vec<(String, Uuid, String, String)> {
    sqlx::query_as(
        "select entity_type, entity_id, activity_type, summary from public.activities where tenant_id = $1 order by created_at",
    )
    .bind(tenant)
    .fetch_all(&w.admin)
    .await
    .unwrap()
}

#[tokio::test]
async fn feedback_a_rating_on_one_of_the_participants_visits() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let visit = w.shift(tenant, client, None, -1, "09:00", "completed").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let ok = (StatusCode::OK, json!({ "success": true }));

    assert_eq!(
        w.post(
            "family-portal-feedback",
            None,
            json!({ "access_token": c.token, "shift_id": visit, "rating": "positive", "comment": " Great " })
        )
        .await,
        ok
    );
    let rows = feedback_rows(&w, c.id).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(
        (rows[0].1, rows[0].2, rows[0].3.as_str(), rows[0].4.as_deref()),
        (client, Some(visit), "positive", Some("Great"))
    );
    assert!(notes(&w, tenant).await.is_empty(), "only an issue is noted");

    // an issue is noted on the timeline, naming the rating
    assert_eq!(
        w.post(
            "family-portal-feedback",
            None,
            json!({ "access_token": c.token, "shift_id": visit, "rating": "issue", "comment": "Late" })
        )
        .await,
        ok
    );
    assert_eq!(
        w.post(
            "family-portal-feedback",
            None,
            json!({ "access_token": c.token, "shift_id": "", "rating": "issue" })
        )
        .await,
        ok
    );
    let rows = feedback_rows(&w, c.id).await;
    assert_eq!(rows.len(), 3);
    let general = rows.iter().find(|r| r.2.is_none()).unwrap();
    let late = rows.iter().find(|r| r.4.as_deref() == Some("Late")).unwrap();
    let mut noted = notes(&w, tenant).await;
    noted.sort_by_key(|n| n.3.clone());
    assert_eq!(
        noted,
        vec![
            (
                "family_feedback".to_string(),
                late.0,
                "note".to_string(),
                format!("⚠️ Family feedback issue reported by Dana for shift {visit}")
            ),
            (
                "family_feedback".to_string(),
                general.0,
                "note".to_string(),
                "⚠️ Family feedback issue reported by Dana for shift general".to_string()
            ),
        ]
    );

    // a signed-in family login rates the same way
    let login = w.login().await;
    w.set(c.id, &format!("user_id = '{}'", login.user)).await;
    assert_eq!(
        w.post(
            "family-portal-feedback",
            Some(&login.jwt),
            json!({ "shift_id": visit, "rating": "positive" })
        )
        .await,
        ok
    );
    assert_eq!(feedback_rows(&w, c.id).await.len(), 4);

    // a shift_id of 0, like an empty one, is general feedback, as before (`shift_id || null`)
    assert_eq!(
        w.post(
            "family-portal-feedback",
            Some(&login.jwt),
            json!({ "shift_id": 0, "rating": "positive", "comment": "zero" })
        )
        .await,
        ok
    );
    let rows = feedback_rows(&w, c.id).await;
    let zero = rows.iter().find(|r| r.4.as_deref() == Some("zero")).unwrap();
    assert_eq!((zero.2, zero.3.as_str()), (None, "positive"));
    w.clean().await;
}

#[tokio::test]
async fn feedback_an_issue_whose_note_cannot_be_written_is_not_saved() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let undo = w.refuse_writes("public.activities", tenant).await;
    let answer = w
        .post(
            "family-portal-feedback",
            None,
            json!({ "access_token": c.token, "rating": "issue", "comment": "Late" }),
        )
        .await;
    w.allow_writes(&undo).await;
    // both or neither, and in the function's own words
    assert_eq!(
        answer,
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Failed to save feedback" })
        )
    );
    assert!(feedback_rows(&w, c.id).await.is_empty());
    assert!(notes(&w, tenant).await.is_empty());
    assert_eq!(
        w.count(
            "select count(*) from public.rate_limit_log where identifier = $1::text",
            c.id
        )
        .await,
        0,
        "a submission that failed is not counted"
    );
    w.clean().await;
}

#[tokio::test]
async fn feedback_a_visit_that_is_not_the_participants_is_refused() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let other = w.participant(tenant, "Somebody Else").await;
    let elsewhere = w.tenant().await;
    let stranger = w.participant(elsewhere, "Stranger").await;
    let their_visit = w.shift(tenant, other, None, -1, "09:00", "completed").await;
    let foreign_visit = w.shift(elsewhere, stranger, None, -1, "09:00", "completed").await;
    // a visit another organisation filed under this participant's id: nothing in the schema ties a visit's
    // organisation to its participant's, so the organisation is checked too
    let misfiled = w.shift(elsewhere, client, None, -2, "09:00", "completed").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let not_found = (StatusCode::NOT_FOUND, json!({ "error": "Shift not found" }));
    for shift in [
        json!(their_visit),
        json!(foreign_visit),
        json!(misfiled),
        json!(Uuid::new_v4()),
        json!("visit-1"),
        json!(7),
    ] {
        assert_eq!(
            w.post(
                "family-portal-feedback",
                None,
                json!({ "access_token": c.token, "shift_id": shift, "rating": "issue", "comment": "x" })
            )
            .await,
            not_found,
            "{shift}"
        );
    }
    assert!(feedback_rows(&w, c.id).await.is_empty());
    assert!(notes(&w, tenant).await.is_empty() && notes(&w, elsewhere).await.is_empty());
    w.clean().await;
}

#[tokio::test]
async fn feedback_fields_are_checked() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let t = json!(c.token);
    let bad = |e: &str| (StatusCode::BAD_REQUEST, json!({ "error": e }));
    for (body, expected) in [
        (
            json!({ "access_token": t }),
            bad("Rating must be 'positive' or 'issue'"),
        ),
        (
            json!({ "access_token": t, "rating": "great" }),
            bad("Rating must be 'positive' or 'issue'"),
        ),
        (
            json!({ "access_token": t, "rating": true }),
            bad("Rating must be 'positive' or 'issue'"),
        ),
        (
            json!({ "access_token": t, "rating": "issue", "comment": 5 }),
            bad("Comment must be text"),
        ),
        (
            json!({ "access_token": t, "rating": "issue", "comment": "x".repeat(2001) }),
            bad("Comment is too long (2000 characters at most)"),
        ),
        (
            json!({ "access_token": t, "rating": "issue", "comment": "a\u{0}" }),
            bad("Comment contains a character that cannot be saved"),
        ),
        (json!({ "rating": "issue" }), bad("Missing authentication")),
        (
            json!({ "access_token": "wrong", "rating": "issue" }),
            (StatusCode::UNAUTHORIZED, json!({ "error": "Invalid or expired token" })),
        ),
    ] {
        assert_eq!(
            w.post("family-portal-feedback", None, body.clone()).await,
            expected,
            "{body}"
        );
    }
    assert!(feedback_rows(&w, c.id).await.is_empty());

    // a record with no participant cannot rate a visit, but can still refer someone
    let guardian = w.contact(tenant, None, "Guardian").await;
    assert_eq!(
        w.post(
            "family-portal-feedback",
            None,
            json!({ "access_token": guardian.token, "rating": "positive" })
        )
        .await,
        (StatusCode::NOT_FOUND, json!({ "error": "Portal user has no subject" }))
    );
    assert_eq!(
        w.post(
            "family-portal-feedback",
            None,
            json!({ "access_token": guardian.token, "action": "referral", "referral": { "name": "Ann Lee" } })
        )
        .await,
        (StatusCode::OK, json!({ "success": true }))
    );
    w.clean().await;
}

type Referral = (
    Uuid,
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
    String,
);

async fn referrals(w: &World, tenant: Uuid) -> Vec<Referral> {
    sqlx::query_as(
        "select submitted_by, referral_type, name, contact, phone, address, notes, care_type, source, status \
           from public.worker_referrals where tenant_id = $1 order by created_at, name",
    )
    .bind(tenant)
    .fetch_all(&w.admin)
    .await
    .unwrap()
}

#[tokio::test]
async fn feedback_a_referral() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let ok = (StatusCode::OK, json!({ "success": true }));
    assert_eq!(
        w.post(
            "family-portal-feedback",
            None,
            json!({ "access_token": c.token, "action": "referral", "referral": {
                "name": "  Ann Lee ", "phone": "0400 000 000", "address": "1 Harbour St", "notes": "Needs help at home",
                "care_type": "aged_care" } })
        )
        .await,
        ok
    );
    assert_eq!(
        w.post(
            "family-portal-feedback",
            None,
            json!({ "access_token": c.token, "action": "referral", "referral": {
                "name": "Bo Chen", "phone": null, "address": "", "notes": null } })
        )
        .await,
        ok
    );
    let s = |v: &str| Some(v.to_string());
    assert_eq!(
        referrals(&w, tenant).await,
        vec![
            (
                c.id,
                "client".into(),
                "Ann Lee".into(),
                s("0400 000 000"),
                s("0400 000 000"),
                s("1 Harbour St"),
                s("Needs help at home"),
                s("aged_care"),
                "family".into(),
                "pending".into()
            ),
            (
                c.id,
                "client".into(),
                "Bo Chen".into(),
                None,
                None,
                None,
                None,
                s("ndis"),
                "family".into(),
                "pending".into()
            ),
        ]
    );
    w.clean().await;
}

#[tokio::test]
async fn feedback_referral_fields_are_checked() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let bad = |e: &str| (StatusCode::BAD_REQUEST, json!({ "error": e }));
    let refer = |referral: Value| json!({ "access_token": c.token, "action": "referral", "referral": referral });
    for (body, expected) in [
        (
            json!({ "access_token": c.token, "action": "referral" }),
            bad("Full name is required"),
        ),
        (refer(json!({})), bad("Full name is required")),
        (refer(json!({ "name": " a " })), bad("Full name is required")),
        (refer(json!({ "name": ["Ann", "Lee"] })), bad("Full name is required")),
        (
            refer(json!({ "name": "x".repeat(201) })),
            bad("Full name is too long (200 characters at most)"),
        ),
        (
            refer(json!({ "name": "Ann Lee", "phone": 400000000 })),
            bad("Phone must be text"),
        ),
        (
            refer(json!({ "name": "Ann Lee", "phone": "0".repeat(51) })),
            bad("Phone is too long (50 characters at most)"),
        ),
        (
            refer(json!({ "name": "Ann Lee", "address": { "street": "1" } })),
            bad("Address must be text"),
        ),
        (
            refer(json!({ "name": "Ann Lee", "address": "x".repeat(501) })),
            bad("Address is too long (500 characters at most)"),
        ),
        (
            refer(json!({ "name": "Ann Lee", "notes": "x".repeat(2001) })),
            bad("Notes is too long (2000 characters at most)"),
        ),
        (
            refer(json!({ "name": "Ann\u{0}Lee" })),
            bad("Full name contains a character that cannot be saved"),
        ),
        (
            refer(json!({ "name": "Ann Lee", "care_type": "childcare" })),
            bad("Care type must be NDIS or Aged Care"),
        ),
        (
            refer(json!({ "name": "Ann Lee", "care_type": 1 })),
            bad("Care type must be NDIS or Aged Care"),
        ),
    ] {
        assert_eq!(
            w.post("family-portal-feedback", None, body.clone()).await,
            expected,
            "{body}"
        );
    }
    assert!(referrals(&w, tenant).await.is_empty());
    w.clean().await;
}

#[tokio::test]
async fn feedback_submissions_are_limited_per_contact() {
    let w = world().await;
    let tenant = w.tenant().await;
    let client = w.participant(tenant, "Sarah").await;
    let c = w.contact(tenant, Some(client), "Dana").await;
    let limited = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "error": "Too many submissions — please try again later." }),
    );
    let rate = json!({ "access_token": c.token, "rating": "issue" });
    let refer = json!({ "access_token": c.token, "action": "referral", "referral": { "name": "Ann Lee" } });

    // 29 this hour: one more goes, then neither a rating nor a referral
    w.already_counted(c.id, "family-portal-feedback:hour", 29).await;
    assert_eq!(
        w.post("family-portal-feedback", None, rate.clone()).await.0,
        StatusCode::OK
    );
    assert_eq!(w.post("family-portal-feedback", None, rate.clone()).await, limited);
    assert_eq!(w.post("family-portal-feedback", None, refer.clone()).await, limited);
    assert_eq!(feedback_rows(&w, c.id).await.len(), 1);
    assert_eq!(notes(&w, tenant).await.len(), 1);
    assert!(referrals(&w, tenant).await.is_empty());

    // and 100 a day
    let daily = w.contact(tenant, Some(client), "Daily").await;
    w.already_counted(daily.id, "family-portal-feedback:day", 100).await;
    assert_eq!(
        w.post(
            "family-portal-feedback",
            None,
            json!({ "access_token": daily.token, "rating": "positive" })
        )
        .await,
        limited
    );
    assert!(feedback_rows(&w, daily.id).await.is_empty());
    w.clean().await;
}
