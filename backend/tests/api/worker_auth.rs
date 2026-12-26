//! The worker phone app's sign-in, end to end through `/functions/v1`: `worker-mobile-issue-invite`,
//! `worker-mobile-setup` and `worker-mobile-pin-verify`, and the PIN session they issue (migration
//! `20261216100000_worker_session_needs_active_employee`).

use crate::common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::*;
use hmac::{Hmac, KeyInit, Mac};
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app, config::Config};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Postgres, Transaction};
use std::sync::Mutex;
use std::time::Duration;
use tower::ServiceExt;
use uuid::Uuid;

const IP_HEADER: &str = "x-test-client-ip";
const PIN: &str = "4821";
const VERIFY: &str = "/functions/v1/worker-mobile-pin-verify";
const INVITE: &str = "/functions/v1/worker-mobile-issue-invite";
const SETUP: &str = "/functions/v1/worker-mobile-setup";

/// The edge functions' PIN hash, written out the textbook way (RFC 8018 on the `hmac` crate), as WebCrypto's
/// `deriveBits` computes it: what a PIN stored by the edge functions looks like.
fn edge_pin_hash(pin: &str, employee: Uuid) -> String {
    let salt = format!("pc-worker-pin-v1:{employee}");
    let keyed = Hmac::<Sha256>::new_from_slice(pin.as_bytes()).unwrap();
    let mut mac = keyed.clone();
    mac.update(salt.as_bytes());
    mac.update(&1u32.to_be_bytes());
    let mut u = [0u8; 32];
    u.copy_from_slice(&mac.finalize().into_bytes());
    let mut out = u;
    for _ in 1..200_000 {
        let mut mac = keyed.clone();
        mac.update(&u);
        u.copy_from_slice(&mac.finalize().into_bytes());
        for (o, b) in out.iter_mut().zip(u) {
            *o ^= b;
        }
    }
    format!("pbkdf2$200000${}", hex::encode(out))
}

/// The key the service counts an address that is no worker's under.
fn decoy_key(email: &str) -> String {
    hex::encode(Sha256::digest(
        format!("pc-worker-pin-decoy-v1:{}", email.to_lowercase()).as_bytes(),
    ))
}

fn random_ip() -> String {
    let b = Uuid::new_v4().into_bytes();
    format!("10.{}.{}.{}", b[0], b[1], b[2])
}

struct World {
    state: AppState,
    admin: PgPool,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
    /// Addresses used: employees', and ones that are no worker's.
    emails: Mutex<Vec<String>>,
    ips: Mutex<Vec<String>>,
}

/// Connections for a test that sends one request at a time: the service's, and the fixtures'. Kept small: every
/// test runs at once against the one development database (and its data API), whose connections other suites share.
const CONNECTIONS: (u32, u32) = (2, 1);
/// For a test that sends requests at the same moment and holds them at a lock (one each), while it watches them.
const BURST_CONNECTIONS: (u32, u32) = (6, 2);

async fn world() -> World {
    world_sized(CONNECTIONS, |_| {}).await
}

/// For a test that sends requests at the same moment.
async fn burst_world() -> World {
    let w = world_sized(BURST_CONNECTIONS, |_| {}).await;
    // A burst hashes its PINs at the same moment; with one turn per core, a runner with two cores would answer
    // some of them `busy` after 3 seconds, which is not what these tests are about.
    w.state.widen_pin_checks(32);
    w
}

async fn world_with(adjust: impl FnOnce(&mut Config)) -> World {
    world_sized(CONNECTIONS, adjust).await
}

async fn world_sized((service, fixtures): (u32, u32), adjust: impl FnOnce(&mut Config)) -> World {
    let mut config = config();
    config.client_ip_header = Some(IP_HEADER.into());
    adjust(&mut config);
    // Connected as they are needed: these tests never use the sign-in service's connections, and a connection
    // opened for nothing is one the data API may then not get.
    let lazy = |url: &str, most: u32| {
        PgPoolOptions::new()
            .max_connections(most)
            .connect_lazy(url)
            .expect("a database address")
    };
    let admin_url = std::env::var("ADMIN_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://postgres:postgres@127.0.0.1:55432/postgres".into());
    World {
        admin: lazy(&admin_url, fixtures),
        state: AppState::new(
            lazy(&config.database_url, service),
            lazy(&config.auth_database_url, 1),
            config,
        ),
        tenants: Mutex::default(),
        users: Mutex::default(),
        emails: Mutex::default(),
        ips: Mutex::default(),
    }
}

struct Staff {
    id: Uuid,
    token: String,
}

struct Worker {
    tenant: Uuid,
    employee: Uuid,
    email: String,
}

/// One answer: status and JSON body.
type Answer = (StatusCode, Value);

async fn send(
    state: &AppState,
    method: &str,
    uri: &str,
    ip: &str,
    bearer: Option<&str>,
    headers: &[(&str, &str)],
    body: Body,
) -> Answer {
    let mut req = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .header(IP_HEADER, ip);
    if let Some(token) = bearer {
        req = req.header("authorization", format!("Bearer {token}"));
    }
    for (name, value) in headers {
        req = req.header(*name, *value);
    }
    let res = app(state.clone()).oneshot(req.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

impl World {
    /// A network address of this test's own, so one test's attempts do not count against another's.
    fn ip(&self) -> String {
        let ip = random_ip();
        self.ips.lock().unwrap().push(ip.clone());
        ip
    }

    fn address(&self, what: &str) -> String {
        let email = format!("{what}-{}@example.test", Uuid::new_v4().simple());
        self.emails.lock().unwrap().push(email.clone());
        email
    }

    /// A transaction for fixtures, with the schema's triggers off (they seed rows this test would not know to
    /// remove, and some refuse test data).
    async fn fixture(&self) -> Transaction<'static, Postgres> {
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx
    }

    async fn tenant(&self, name: &str) -> Uuid {
        let tenant = Uuid::new_v4();
        let mut tx = self.fixture().await;
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, $2, $3)")
            .bind(tenant)
            .bind(name)
            .bind(format!("wa-{tenant}"))
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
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
            id: account.id,
            token: sign(&claims(account.id, session), SECRET),
        }
    }

    async fn employee(
        &self,
        tenant: Uuid,
        name: &str,
        email: Option<&str>,
        entity: Option<Uuid>,
        user: Option<Uuid>,
    ) -> Uuid {
        let mut tx = self.fixture().await;
        let id = sqlx::query_scalar(
            "insert into public.employees (tenant_id, full_name, email, subcontractor_entity_id, user_id) \
             values ($1, $2, $3, $4, $5) returning id",
        )
        .bind(tenant)
        .bind(name)
        .bind(email)
        .bind(entity)
        .bind(user)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        id
    }

    /// Change an employee's standing, as HR does.
    async fn set_employee(&self, employee: Uuid, active: bool, deleted: bool) {
        let mut tx = self.fixture().await;
        sqlx::query(
            "update public.employees set is_active = $2, deleted_at = case when $3 then now() end where id = $1",
        )
        .bind(employee)
        .bind(active)
        .bind(deleted)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    /// A worker of a new organisation whose PIN was set by the edge functions (`PIN`).
    async fn worker(&self) -> Worker {
        let tenant = self.tenant("Harbour Care").await;
        self.worker_in(tenant).await
    }

    async fn worker_in(&self, tenant: Uuid) -> Worker {
        let email = self.address("worker");
        let employee = self.employee(tenant, "Jamie Smith", Some(&email), None, None).await;
        self.credential(tenant, employee, PIN).await;
        Worker {
            tenant,
            employee,
            email,
        }
    }

    async fn credential(&self, tenant: Uuid, employee: Uuid, pin: &str) {
        let pin = pin.to_string();
        let hash = tokio::task::spawn_blocking(move || edge_pin_hash(&pin, employee))
            .await
            .unwrap();
        let mut tx = self.fixture().await;
        sqlx::query(
            "insert into public.worker_mobile_credentials (tenant_id, employee_id, pin_hash) values ($1, $2, $3)",
        )
        .bind(tenant)
        .bind(employee)
        .bind(hash)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    async fn suspend(&self, tenant: Uuid, employee: Uuid) {
        let mut tx = self.fixture().await;
        sqlx::query(
            "insert into public.portal_access_suspensions (tenant_id, kind, employee_id) values ($1, 'worker_app', $2)",
        )
        .bind(tenant)
        .bind(employee)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }

    /// An invite as the function makes it; returns its token.
    async fn invite_row(&self, tenant: Uuid, employee: Uuid, created_by: Uuid) -> String {
        let token = format!("inv-{}-{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let mut tx = self.fixture().await;
        sqlx::query(
            "insert into public.worker_mobile_invites (tenant_id, employee_id, invite_token, email_sent_to, created_by) \
             values ($1, $2, $3, 'x@example.test', $4)",
        )
        .bind(tenant)
        .bind(employee)
        .bind(&token)
        .bind(created_by)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        token
    }

    /// A subcontractor in a PRTCAS-managed space of `tenant`, with `user` as a member in `role`.
    async fn subcontractor(&self, tenant: Uuid, user: Uuid, role: &str, active: bool, exited: bool) -> Uuid {
        let entity = Uuid::new_v4();
        let mut tx = self.fixture().await;
        sqlx::query(
            "insert into public.business_entities (id, tenant_id, entity_type, legal_name, trading_name, status, \
                onboarding_status, space_activated_at, exited_at) \
             values ($1, $2, 'provider', 'Coastal Supports Pty Ltd', 'Coastal <Supports>', 'active', 'approved', now(), \
                case when $3 then now() end)",
        )
        .bind(entity)
        .bind(tenant)
        .bind(exited)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "insert into public.business_entity_members (entity_id, user_id, role, active) values ($1, $2, $3, $4)",
        )
        .bind(entity)
        .bind(user)
        .bind(role)
        .bind(active)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        entity
    }

    /// Lock one row (`sql` selects it `for update`, bound to `key`) in a transaction of the database owner's, as
    /// another writer would: `(the transaction, its server process)`. The lock is held until the transaction ends.
    async fn hold_row(&self, sql: &'static str, key: &str) -> (Transaction<'static, Postgres>, i32) {
        let mut tx = self.admin.begin().await.unwrap();
        let pid: i32 = sqlx::query_scalar("select pg_backend_pid()")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        let rows = sqlx::query(sql).bind(key).fetch_all(&mut *tx).await.unwrap();
        assert_eq!(rows.len(), 1, "{sql}");
        (tx, pid)
    }

    /// Wait until `count` requests are queued behind the lock server process `holder` holds, so that they all
    /// reach the locked step together. (The service gives up on a lock after 5 seconds.) Behind the first in the
    /// queue, the others wait on it, so the queue is followed through.
    async fn wait_for_waiters(&self, holder: i32, count: i64) {
        for _ in 0..200 {
            let waiting: i64 = sqlx::query_scalar(
                "with recursive queue (pid) as ( \
                   select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid)) \
                   union \
                   select a.pid from pg_stat_activity a join queue q on q.pid = any(pg_blocking_pids(a.pid))) \
                 select count(*) from queue",
            )
            .bind(holder)
            .fetch_one(&self.admin)
            .await
            .unwrap();
            if waiting >= count {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("{count} requests never queued behind the held row");
    }

    /// Uses of a limit (`check_rate_limit_window`) already made: `count` hits for `identifier` now.
    async fn used(&self, identifier: &str, endpoint: &str, count: i32) {
        sqlx::query(
            "insert into public.rate_limit_log (identifier, endpoint, hit_at) \
             select $1, $2, now() from generate_series(1, $3)",
        )
        .bind(identifier)
        .bind(endpoint)
        .bind(count)
        .execute(&self.admin)
        .await
        .unwrap();
    }

    /// Hits recorded for a limit in the last day.
    async fn hits(&self, identifier: &str, endpoint: &str) -> i64 {
        sqlx::query_scalar(
            "select count(*) from public.rate_limit_log where identifier = $1 and endpoint = $2 \
               and hit_at > now() - interval '1 day'",
        )
        .bind(identifier)
        .bind(endpoint)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    // ---- the functions --------------------------------------------------------------------------------------

    async fn verify(&self, ip: &str, email: &str, pin: &str) -> Answer {
        self.verify_on_phone(ip, email, pin, Value::Null).await
    }

    /// A sign-in from a phone that remembers the worker it last signed in as (`last_employee_id`; `null`: none).
    async fn verify_on_phone(&self, ip: &str, email: &str, pin: &str, last: Value) -> Answer {
        let mut body = json!({ "email": email, "pin": pin });
        if !last.is_null() {
            body["last_employee_id"] = last;
        }
        let body = body.to_string();
        send(
            &self.state,
            "POST",
            VERIFY,
            ip,
            None,
            &[("user-agent", "PhoneTest/1.0")],
            body.into(),
        )
        .await
    }

    async fn invite(&self, token: Option<&str>, body: Value) -> Answer {
        let ip = random_ip();
        send(&self.state, "POST", INVITE, &ip, token, &[], body.to_string().into()).await
    }

    async fn setup(&self, route: &str, ip: &str, body: Value) -> Answer {
        let uri = format!("{SETUP}/{route}");
        send(
            &self.state,
            "POST",
            &uri,
            ip,
            None,
            &[("user-agent", "PhoneTest/1.0")],
            body.to_string().into(),
        )
        .await
    }

    async fn complete(&self, ip: &str, token: &str, pin: &str) -> Answer {
        self.setup(
            "complete",
            ip,
            json!({ "token": token, "pin": pin, "device_info": { "user_agent": "spoofed", "screen": "390x844", "via": "password" } }),
        )
        .await
    }

    // ---- what the database holds ----------------------------------------------------------------------------

    async fn credential_row(&self, employee: Uuid) -> Option<(String, i32, bool)> {
        sqlx::query_as(
            "select pin_hash, failed_attempts, locked_until is not null from public.worker_mobile_credentials where employee_id = $1",
        )
        .bind(employee)
        .fetch_optional(&self.admin)
        .await
        .unwrap()
    }

    /// The device details of an employee's sessions, oldest first.
    async fn sessions(&self, employee: Uuid) -> Vec<Value> {
        sqlx::query_scalar(
            "select coalesce(device_info, 'null') from public.worker_mobile_sessions where employee_id = $1 order by issued_at, id",
        )
        .bind(employee)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// The attempts recorded for a network: (succeeded, employee).
    async fn attempts(&self, ip: &str) -> Vec<(bool, Option<Uuid>)> {
        sqlx::query_as(
            "select success, employee_id from public.worker_mobile_pin_ip_attempts where ip_address = $1 order by id",
        )
        .bind(ip)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// The invites of an employee: (token, used, still open), oldest first.
    async fn invites(&self, employee: Uuid) -> Vec<(String, bool, bool)> {
        sqlx::query_as(
            "select invite_token, used_at is not null, expires_at > now() from public.worker_mobile_invites \
              where employee_id = $1 order by created_at, id",
        )
        .bind(employee)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// The messages queued to an address: (status, idempotency key, metadata, the message).
    async fn queued(&self, to: &str) -> Vec<(String, String, Value, Option<Value>)> {
        sqlx::query_as(
            "select l.status, l.idempotency_key, l.metadata, q.message from public.email_send_log l \
               left join pgmq.q_transactional_emails q on q.message ->> 'message_id' = l.message_id \
              where l.recipient_email = $1 order by l.created_at",
        )
        .bind(to)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// Take away everything the test put in the development database.
    async fn done(self) {
        let tenants = self.tenants.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        let emails = self.emails.lock().unwrap().clone();
        let decoys: Vec<String> = emails.iter().map(|e| decoy_key(e)).collect();
        let ips = self.ips.lock().unwrap().clone();
        let mut tx = self.fixture().await;
        // the limits' counts: per worker, per caller, per organisation (or subcontractor) and per network
        sqlx::query(
            "delete from public.rate_limit_log where \
               (endpoint in ('worker-set-pin', 'worker-pin-check') and identifier in \
                  (select id::text from public.employees where tenant_id = any($1))) \
               or (endpoint = 'worker-invite:organisation' and identifier in \
                  (select unnest($1::uuid[])::text union select id::text from public.business_entities where tenant_id = any($1))) \
               or (endpoint = 'worker-invite:caller' and identifier = any($2::uuid[]::text[])) \
               or (endpoint = 'worker-setup-complete' and identifier = any($3))",
        )
        .bind(&tenants)
        .bind(&users)
        .bind(&ips)
        .execute(&mut *tx)
        .await
        .unwrap();
        let by_tenant = [
            "delete from public.worker_mobile_pin_ip_attempts where employee_id in (select id from public.employees where tenant_id = any($1))",
            "delete from public.worker_mobile_sessions where tenant_id = any($1)",
            "delete from public.worker_mobile_credentials where tenant_id = any($1)",
            "delete from public.worker_mobile_invites where tenant_id = any($1)",
            "delete from public.portal_access_suspensions where tenant_id = any($1)",
            "delete from public.audit_logs where tenant_id = any($1)",
            "delete from public.employees where tenant_id = any($1)",
            "delete from public.business_entity_members where entity_id in (select id from public.business_entities where tenant_id = any($1))",
            "delete from public.business_entities where tenant_id = any($1)",
            "delete from public.tenants where id = any($1)",
        ];
        for sql in by_tenant {
            sqlx::query(sql).bind(&tenants).execute(&mut *tx).await.unwrap();
        }
        let by_email = [
            "delete from pgmq.q_transactional_emails where message ->> 'message_id' in \
               (select message_id from public.email_send_log where recipient_email = any($1))",
            "delete from public.email_send_log where recipient_email = any($1)",
            "delete from public.suppressed_emails where email = any($1)",
        ];
        for sql in by_email {
            sqlx::query(sql).bind(&emails).execute(&mut *tx).await.unwrap();
        }
        sqlx::query(
            "delete from public.rate_limit_log where endpoint in ('worker-pin-decoy', 'worker-pin-check') \
               and identifier = any($1)",
        )
        .bind(&decoys)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query("delete from public.worker_mobile_pin_ip_attempts where ip_address = any($1)")
            .bind(&ips)
            .execute(&mut *tx)
            .await
            .unwrap();
        for sql in [
            "delete from public.user_roles where user_id = any($1)",
            "delete from public.profiles where id = any($1)",
            "delete from auth.sessions where user_id = any($1)",
            "delete from auth.users where id = any($1)",
        ] {
            sqlx::query(sql).bind(&users).execute(&mut *tx).await.unwrap();
        }
        tx.commit().await.unwrap();
    }
}

fn wrong_pin(remaining: i64) -> Value {
    json!({ "ok": false, "reason": "wrong_pin", "remaining_attempts": remaining, "locked_until": null, "session": null })
}

/// The answer with its lock time taken out (it is checked separately): `(status, body, locked_until)`.
fn split_lock(answer: Answer) -> (StatusCode, Value, Option<String>) {
    let (status, mut body) = answer;
    let until = body["locked_until"].as_str().map(str::to_string);
    if until.is_some() {
        body["locked_until"] = json!("<time>");
    }
    (status, body, until)
}

/// The wrong PINs counted against two workers since their last right one.
async fn failures(w: &World, a: Uuid, b: Uuid) -> (i32, i32) {
    (
        w.credential_row(a).await.unwrap().1,
        w.credential_row(b).await.unwrap().1,
    )
}

fn locked() -> Value {
    json!({ "ok": false, "reason": "locked", "remaining_attempts": 0, "locked_until": "<time>", "session": null })
}

// ---- worker-mobile-pin-verify --------------------------------------------------------------------------------

#[tokio::test]
async fn a_worker_signs_in_with_the_pin_the_edge_functions_stored() {
    let w = world().await;
    let worker = w.worker().await;
    let ip = w.ip();

    // the address as typed: other case, spaces around it
    let typed = format!("  {}  ", worker.email.to_uppercase());
    let (status, out) = w.verify(&ip, &typed, PIN).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let session = &out["session"];
    let token = session["token"].as_str().unwrap();
    assert_eq!(token.len(), 43, "32 random bytes, URL-safe");
    assert!(session["expires_at"].as_str().unwrap().contains('T'));
    assert_eq!(
        out,
        json!({
            "ok": true, "reason": "ok", "remaining_attempts": 5, "locked_until": null,
            "session": { "token": token, "expires_at": session["expires_at"], "employee_id": worker.employee },
        })
    );
    let (expires_in_days,): (f64,) =
        sqlx::query_as("select (extract(epoch from ($1::timestamptz - now())) / 86400)::float8")
            .bind(session["expires_at"].as_str().unwrap())
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert!((29.9..30.1).contains(&expires_in_days), "{expires_in_days}");
    // the session the phone now holds works, and says how it began
    let (status, rows) = call(
        &w.state,
        "POST",
        "/rest/v1/rpc/worker_mobile_validate_session",
        None,
        Some(json!({ "_session_token": token })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rows}");
    assert_eq!(rows[0]["employee_id"], json!(worker.employee));
    assert_eq!(
        w.sessions(worker.employee).await,
        vec![json!({ "ua": "PhoneTest/1.0", "via": "pin" })]
    );
    // a right PIN is recorded as one, against the worker
    assert_eq!(w.attempts(&ip).await, vec![(true, Some(worker.employee))]);

    // the lock screen signs in again: a new session each time, the others left as they are
    let (status, again) = w.verify(&ip, &worker.email, PIN).await;
    assert_eq!(status, StatusCode::OK);
    assert_ne!(again["session"]["token"], out["session"]["token"]);
    assert_eq!(w.sessions(worker.employee).await.len(), 2);
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn wrong_pins_lock_the_worker_after_five_however_fast_they_come() {
    let w = burst_world().await;
    let worker = w.worker().await;
    let ip = w.ip();
    let (status, out) = w.verify(&ip, &worker.email, "0000").await;
    assert_eq!((status, out), (StatusCode::OK, wrong_pin(4)));

    // Five more at the same moment: three more counted down, then locked, never a sixth guess. The worker's
    // credential is held by another writer until all five reach it, so they are checked at the same moment
    // (each hashes its PIN first, which otherwise spreads them out).
    let (held, holder) = w
        .hold_row(
            "select 1 from public.worker_mobile_credentials where employee_id = $1::uuid for update",
            &worker.employee.to_string(),
        )
        .await;
    let burst: Vec<_> = (0..5)
        .map(|i| {
            let (state, ip, email) = (w.state.clone(), ip.clone(), worker.email.clone());
            tokio::spawn(async move {
                let body = json!({ "email": email, "pin": format!("{:04}", 1000 + i) }).to_string();
                send(&state, "POST", VERIFY, &ip, None, &[], body.into()).await
            })
        })
        .collect();
    w.wait_for_waiters(holder, 5).await;
    held.rollback().await.unwrap();
    let mut remaining = Vec::new();
    let mut locks = 0;
    for handle in burst {
        let (status, body, until) = split_lock(handle.await.unwrap());
        assert_eq!(status, StatusCode::OK, "{body}");
        if body["reason"] == "locked" {
            assert_eq!(body, locked());
            assert!(until.is_some());
            locks += 1;
        } else {
            remaining.push(body["remaining_attempts"].as_i64().unwrap());
            assert_eq!(body, wrong_pin(remaining[remaining.len() - 1]));
        }
    }
    remaining.sort();
    assert_eq!((remaining, locks), (vec![1, 2, 3], 2));
    let (_, failed, is_locked) = w.credential_row(worker.employee).await.unwrap();
    assert_eq!((failed, is_locked), (5, true));

    // the right PIN does not open a locked worker
    let (status, body, until) = split_lock(w.verify(&ip, &worker.email, PIN).await);
    assert_eq!((status, body), (StatusCode::OK, locked()));
    let (expected,): (String,) = sqlx::query_as(
        "select to_jsonb(locked_until) #>> '{}' from public.worker_mobile_credentials where employee_id = $1",
    )
    .bind(worker.employee)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(until.as_deref(), Some(expected.as_str()));
    assert!(w.sessions(worker.employee).await.is_empty());
    w.done().await;
}

#[tokio::test]
async fn an_address_with_no_worker_behind_it_answers_as_a_wrong_pin_does() {
    let w = world().await;
    let worker = w.worker().await;
    let tenant = worker.tenant;
    // no one at all; an employee who has not set a PIN; a former one and a deleted one who had
    let nobody = w.address("nobody");
    let no_pin = w.address("nopin");
    w.employee(tenant, "No Pin", Some(&no_pin), None, None).await;
    let former = w.worker_in(tenant).await;
    w.set_employee(former.employee, false, false).await;
    let deleted = w.worker_in(tenant).await;
    w.set_employee(deleted.employee, true, true).await;

    // A worker's wrong PINs, and the same sequence for an address that is no worker's: answered alike, step by
    // step, through the lock and the attempt after it.
    let ip = w.ip();
    let mut theirs = Vec::new();
    let mut nobodys = Vec::new();
    for _ in 0..7 {
        theirs.push(split_lock(w.verify(&ip, &worker.email, "9999").await));
        nobodys.push(split_lock(w.verify(&ip, &nobody, "9999").await));
    }
    for (i, (real, decoy)) in theirs.iter().zip(&nobodys).enumerate() {
        assert_eq!((&real.0, &real.1), (&decoy.0, &decoy.1), "attempt {}", i + 1);
        assert_eq!(real.2.is_some(), decoy.2.is_some(), "attempt {}", i + 1);
    }
    let bodies: Vec<Value> = nobodys.iter().map(|(_, b, _)| b.clone()).collect();
    assert_eq!(
        bodies,
        vec![
            wrong_pin(4),
            wrong_pin(3),
            wrong_pin(2),
            wrong_pin(1),
            locked(),
            locked(),
            locked()
        ]
    );
    // the lock time is the fifth failure's, as a worker's is
    let fifth = nobodys[4].2.clone().unwrap();
    assert_eq!(nobodys[5].2.as_deref(), Some(fifth.as_str()));
    // the decoy count holds a hash, never the address
    let (kept,): (i64,) = sqlx::query_as(
        "select count(*) from public.rate_limit_log where endpoint = 'worker-pin-decoy' and identifier = $1",
    )
    .bind(decoy_key(&nobody))
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(kept, 5, "counted until locked, as a worker's attempts are");

    // the others: the first answer is a wrong PIN's, the right PIN included, and nothing is issued
    for email in [&no_pin, &former.email, &deleted.email] {
        let ip = w.ip();
        assert_eq!(
            w.verify(&ip, email, PIN).await,
            (StatusCode::OK, wrong_pin(4)),
            "{email}"
        );
        assert_eq!(
            w.attempts(&ip).await,
            vec![(false, None)],
            "counted against the network"
        );
    }
    for employee in [former.employee, deleted.employee] {
        assert!(w.sessions(employee).await.is_empty());
        assert_eq!(
            w.credential_row(employee).await.unwrap().1,
            0,
            "their own lockout untouched"
        );
    }
    w.done().await;
}

#[tokio::test]
async fn an_address_on_two_workers_records_signs_in_to_neither() {
    let w = world().await;
    let worker = w.worker().await;
    // The same address in another organisation, whose administrators gave that record a PIN (the same one, even)
    // and used it last.
    let elsewhere = w.tenant("Elsewhere Care").await;
    let twin = w
        .employee(elsewhere, "Jamie Smith", Some(&worker.email.to_uppercase()), None, None)
        .await;
    w.credential(elsewhere, twin, PIN).await;
    sqlx::query("update public.worker_mobile_credentials set last_used_at = now() where employee_id = $1")
        .bind(twin)
        .execute(&w.admin)
        .await
        .unwrap();

    // answered as an address with no worker behind it: neither PIN is checked, nothing is issued
    let ip = w.ip();
    for remaining in [4, 3] {
        assert_eq!(
            w.verify(&ip, &worker.email, PIN).await,
            (StatusCode::OK, wrong_pin(remaining))
        );
    }
    assert_eq!(w.attempts(&ip).await, vec![(false, None), (false, None)]);
    for employee in [worker.employee, twin] {
        assert!(w.sessions(employee).await.is_empty());
        assert_eq!(w.credential_row(employee).await.unwrap().1, 0, "not checked");
    }

    // once the other record is no worker's, the worker signs in as before
    w.set_employee(twin, false, false).await;
    let (status, out) = w.verify(&w.ip(), &worker.email, PIN).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["session"]["employee_id"], json!(worker.employee));
    // also on a phone that remembers someone else (a shared phone): with one record, that is the one checked
    let (status, out) = w.verify_on_phone(&w.ip(), &worker.email, PIN, json!(twin)).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["session"]["employee_id"], json!(worker.employee));
    w.done().await;
}

#[tokio::test]
async fn a_worker_whose_address_another_worker_takes_still_signs_in_on_their_own_phone() {
    let w = world().await;
    let worker = w.worker().await;
    // A worker of another organisation, signed in to the app with a PIN of their own, puts that address on their
    // own record from the app's profile screen: the database refuses only an address used in their own organisation.
    let elsewhere = w.tenant("Elsewhere Care").await;
    let taker_email = w.address("taker");
    let taker = w.employee(elsewhere, "Sam Lee", Some(&taker_email), None, None).await;
    w.credential(elsewhere, taker, "1357").await;
    let (status, signed_in) = w.verify(&w.ip(), &taker_email, "1357").await;
    assert_eq!(status, StatusCode::OK, "{signed_in}");
    let (status, changed) = call(
        &w.state,
        "POST",
        "/rest/v1/rpc/worker_mobile_update_details",
        None,
        Some(json!({
            "_session_token": signed_in["session"]["token"], "_phone": null,
            "_email": worker.email.to_uppercase(), "_date_of_birth": null,
        })),
    )
    .await;
    assert!(status.is_success(), "{status} {changed}");
    let ip = w.ip();

    // a phone that names neither record (none, another worker, not an id) signs in to neither: no PIN is checked
    for (last, remaining) in [(Value::Null, 4), (json!(Uuid::new_v4()), 3), (json!("not-an-id"), 2)] {
        assert_eq!(
            w.verify_on_phone(&ip, &worker.email, PIN, last.clone()).await,
            (StatusCode::OK, wrong_pin(remaining)),
            "{last}"
        );
    }
    assert_eq!(failures(&w, worker.employee, taker).await, (0, 0));
    assert!(w.sessions(worker.employee).await.is_empty());

    // the worker's own phone, which remembers them, signs them in (the id as any case)
    for last in [
        json!(worker.employee),
        json!(worker.employee.to_string().to_uppercase()),
    ] {
        let (status, out) = w.verify_on_phone(&ip, &format!(" {} ", worker.email), PIN, last).await;
        assert_eq!(status, StatusCode::OK, "{out}");
        assert_eq!(out["session"]["employee_id"], json!(worker.employee));
    }
    assert_eq!(w.sessions(worker.employee).await.len(), 2);

    // The other phone gets only its own record: the worker's PIN is checked against it, and counted there, not
    // against the worker; with that record's PIN it signs in to that record.
    assert_eq!(
        w.verify_on_phone(&ip, &worker.email, PIN, json!(taker)).await,
        (StatusCode::OK, wrong_pin(4))
    );
    assert_eq!(failures(&w, worker.employee, taker).await, (0, 1));
    let (status, out) = w.verify_on_phone(&ip, &worker.email, "1357", json!(taker)).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["session"]["employee_id"], json!(taker));

    // a third record with the address: the phone's own is chosen wherever it sorts
    let third_org = w.tenant("Third Care").await;
    let third = w
        .employee(third_org, "Jamie Smith", Some(&worker.email), None, None)
        .await;
    w.credential(third_org, third, PIN).await;
    for employee in [worker.employee, third] {
        let (status, out) = w.verify_on_phone(&ip, &worker.email, PIN, json!(employee)).await;
        assert_eq!(status, StatusCode::OK, "{out}");
        assert_eq!(out["session"]["employee_id"], json!(employee));
    }
    let (status, out) = w.verify_on_phone(&ip, &worker.email, "1357", json!(taker)).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["session"]["employee_id"], json!(taker));
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_pin_that_gets_no_turn_to_be_hashed_is_answered_busy_and_changes_nothing() {
    let w = world().await;
    let worker = w.worker().await;
    let admin = w.staff(Some(worker.tenant), &["company_admin"]).await;
    let token = w.invite_row(worker.tenant, worker.employee, admin.id).await;
    // a live session for /set-pin, from a sign-in before the service was busy
    let (_, signed_in) = w.verify(&w.ip(), &worker.email, PIN).await;
    let session = signed_in["session"]["token"].as_str().unwrap().to_string();
    let before = w.credential_row(worker.employee).await.unwrap();

    // every turn at hashing a PIN taken (staff password checks have their own)
    let held = w.state.hold_pin_checks().await;
    let ip = w.ip();
    let busy = (StatusCode::SERVICE_UNAVAILABLE, json!({ "error": "busy" }));
    let (sign_in, setup, set_pin) = tokio::join!(
        w.verify(&ip, &worker.email, PIN),
        w.complete(&ip, &token, "1357"),
        w.setup("set-pin", &ip, json!({ "session_token": session, "pin": "2468" })),
    );
    assert_eq!(sign_in, busy);
    assert_eq!(setup, busy);
    // the PIN screen shows this one's text
    assert_eq!(
        set_pin,
        (
            StatusCode::SERVICE_UNAVAILABLE,
            json!({ "error": "Busy right now. Try again in a moment." })
        )
    );
    // nothing was checked, so nothing is held against the network
    assert!(w.attempts(&ip).await.is_empty());
    assert!(!w.invites(worker.employee).await[0].1, "the invite is not used");
    assert_eq!(w.credential_row(worker.employee).await.unwrap(), before);
    assert_eq!(w.sessions(worker.employee).await.len(), 1);

    // with a turn free again, the same sign-in goes through
    drop(held);
    assert_eq!(w.verify(&ip, &worker.email, PIN).await.0, StatusCode::OK);
    assert_eq!(w.attempts(&ip).await, vec![(true, Some(worker.employee))]);
    w.done().await;
}

#[tokio::test]
async fn pin_checks_are_limited_per_worker_and_per_address_right_or_wrong() {
    let w = world().await;
    let worker = w.worker().await;
    let ip = w.ip();
    let limited = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "ok": false, "reason": "rate_limited", "remaining_attempts": 0, "locked_until": null }),
    );
    // 29 checks of this worker's PIN in the window already: right PINs, which the network's limit does not count
    w.used(&worker.employee.to_string(), "worker-pin-check", 29).await;
    let (status, out) = w.verify(&ip, &worker.email, PIN).await;
    assert_eq!((status, &out["reason"]), (StatusCode::OK, &json!("ok")), "{out}");
    let sessions = w.sessions(worker.employee).await.len();
    // the 31st, from any network, is refused before the PIN is hashed: no session, not held against the network
    let elsewhere = w.ip();
    assert_eq!(w.verify(&elsewhere, &worker.email, PIN).await, limited);
    assert_eq!(w.verify(&elsewhere, &worker.email, "1111").await, limited);
    assert_eq!(
        w.sessions(worker.employee).await.len(),
        sessions,
        "no session past the limit"
    );
    assert_eq!(
        w.credential_row(worker.employee).await.unwrap().1,
        0,
        "the wrong PIN was not checked"
    );
    assert_eq!(w.attempts(&ip).await, vec![(true, Some(worker.employee))]);
    assert!(
        w.attempts(&elsewhere).await.is_empty(),
        "refused checks are not counted against the network"
    );
    assert_eq!(w.hits(&worker.employee.to_string(), "worker-pin-check").await, 30);
    // an address that is no worker's is counted, and refused, in the same way
    let nobody = w.address("nobody");
    w.used(&decoy_key(&nobody), "worker-pin-check", 29).await;
    assert_eq!(w.verify(&ip, &nobody, "1234").await, (StatusCode::OK, wrong_pin(4)));
    assert_eq!(w.verify(&ip, &nobody, "1234").await, limited);
    w.done().await;
}

#[tokio::test]
async fn a_suspended_worker_hears_so_only_from_someone_with_the_right_pin() {
    let w = world().await;
    let worker = w.worker().await;
    w.suspend(worker.tenant, worker.employee).await;
    let ip = w.ip();
    assert_eq!(
        w.verify(&ip, &worker.email, "1111").await,
        (StatusCode::OK, wrong_pin(4))
    );
    let (status, out) = w.verify(&ip, &worker.email, PIN).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::FORBIDDEN,
            json!({ "ok": false, "reason": "suspended", "remaining_attempts": null, "locked_until": null })
        )
    );
    assert!(
        w.sessions(worker.employee).await.is_empty(),
        "no session for a suspended worker"
    );
    assert_eq!(
        w.credential_row(worker.employee).await.unwrap().1,
        0,
        "the right PIN still reset the count"
    );
    assert_eq!(
        w.attempts(&ip).await,
        vec![(false, Some(worker.employee)), (true, Some(worker.employee))]
    );
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_network_limit_counts_failures_exactly_by_the_address_the_hosting_layer_reports() {
    let w = burst_world().await;
    let worker = w.worker().await;

    // right PINs are not counted: a facility's shared network can sign everyone in
    let shared = w.ip();
    for _ in 0..21 {
        let (status, out) = w.verify(&shared, &worker.email, PIN).await;
        assert_eq!(status, StatusCode::OK, "{out}");
    }

    // 30 failures at the same moment from one network, each for an address of its own: no more than 20 are
    // tried, then the rest are refused until the window passes
    let ip = w.ip();
    let burst: Vec<_> = (0..30)
        .map(|_| {
            let (state, ip, email) = (w.state.clone(), ip.clone(), w.address("guess"));
            tokio::spawn(async move {
                let body = json!({ "email": email, "pin": "1234" }).to_string();
                send(&state, "POST", VERIFY, &ip, None, &[], body.into()).await
            })
        })
        .collect();
    let mut tried = 0;
    for handle in burst {
        let (status, out) = handle.await.unwrap();
        match status {
            StatusCode::OK => tried += 1,
            StatusCode::TOO_MANY_REQUESTS => {}
            other => panic!("{other} {out}"),
        }
    }
    assert_eq!(tried, 20);
    let refused = json!({ "ok": false, "reason": "rate_limited", "remaining_attempts": 0, "locked_until": null });
    assert_eq!(
        w.verify(&ip, &w.address("guess"), "1234").await,
        (StatusCode::TOO_MANY_REQUESTS, refused.clone())
    );
    // now even the right PIN waits; a refused attempt is not recorded
    assert_eq!(
        w.verify(&ip, &worker.email, PIN).await,
        (StatusCode::TOO_MANY_REQUESTS, refused.clone())
    );
    assert_eq!(w.attempts(&ip).await.len(), 20);
    // what the sender writes in X-Forwarded-For changes nothing
    let body = json!({ "email": worker.email, "pin": PIN }).to_string();
    let (status, _) = send(
        &w.state,
        "POST",
        VERIFY,
        &ip,
        None,
        &[("x-forwarded-for", "203.0.113.9")],
        body.clone().into(),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    // another network is not held back
    let other = w.ip();
    let (status, _) = send(
        &w.state,
        "POST",
        VERIFY,
        &other,
        None,
        &[("x-forwarded-for", &ip)],
        body.into(),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    // the window: failures over 15 minutes old no longer count
    sqlx::query("update public.worker_mobile_pin_ip_attempts set attempted_at = now() - interval '16 minutes' where ip_address = $1")
        .bind(&ip)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.verify(&ip, &worker.email, PIN).await.0, StatusCode::OK);

    // rows over a day old are removed as the table is used
    let stale = w.ip();
    sqlx::query("insert into public.worker_mobile_pin_ip_attempts (ip_address, success, attempted_at) values ($1, false, now() - interval '2 days')")
        .bind(&stale)
        .execute(&w.admin)
        .await
        .unwrap();
    w.verify(&w.ip(), &worker.email, PIN).await;
    assert!(w.attempts(&stale).await.is_empty());
    w.done().await;
}

#[tokio::test]
async fn requests_that_are_not_a_sign_in_are_refused_and_not_counted() {
    let w = world().await;
    let worker = w.worker().await;
    let ip = w.ip();
    let refused = |error: &str| json!({ "error": error });
    let cases: Vec<(Body, StatusCode, Value)> = vec![
        ("{not json".into(), StatusCode::BAD_REQUEST, refused("Invalid JSON")),
        (
            json!({ "email": worker.email }).to_string().into(),
            StatusCode::BAD_REQUEST,
            refused("pin must be 4 digits"),
        ),
        (
            json!({ "email": worker.email, "pin": "123" }).to_string().into(),
            StatusCode::BAD_REQUEST,
            refused("pin must be 4 digits"),
        ),
        (
            json!({ "email": worker.email, "pin": 4821 }).to_string().into(),
            StatusCode::BAD_REQUEST,
            refused("pin must be 4 digits"),
        ),
        (
            json!({ "pin": PIN }).to_string().into(),
            StatusCode::BAD_REQUEST,
            refused("email required"),
        ),
        // the employee_id form is gone, even with the worker's own id and PIN
        (
            json!({ "employee_id": worker.employee, "pin": PIN }).to_string().into(),
            StatusCode::BAD_REQUEST,
            refused("email required"),
        ),
        // the phone's remembered worker only chooses between records with the email; it signs no one in alone
        (
            json!({ "last_employee_id": worker.employee, "pin": PIN })
                .to_string()
                .into(),
            StatusCode::BAD_REQUEST,
            refused("email required"),
        ),
        (
            json!({ "email": "jamie at example", "pin": PIN }).to_string().into(),
            StatusCode::BAD_REQUEST,
            refused("invalid email"),
        ),
        (
            format!(
                "{{\"email\":\"{}\",\"pin\":\"{PIN}\",\"pad\":\"{}\"}}",
                worker.email,
                "x".repeat(5000)
            )
            .into(),
            StatusCode::PAYLOAD_TOO_LARGE,
            refused("Request too large"),
        ),
    ];
    for (body, status, expected) in cases {
        assert_eq!(
            send(&w.state, "POST", VERIFY, &ip, None, &[], body).await,
            (status, expected)
        );
    }
    assert!(w.attempts(&ip).await.is_empty());
    assert!(w.sessions(worker.employee).await.is_empty());
    w.done().await;
}

// ---- worker-mobile-issue-invite ------------------------------------------------------------------------------

#[tokio::test]
async fn an_administrator_invites_a_worker_and_is_given_the_link() {
    let w = world().await;
    let tenant = w.tenant("Sunrise & <Care>").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let email = w.address("invitee");
    // what staff typed goes into the greeting (its first word), the subject and the body
    let employee = w
        .employee(
            tenant,
            "<i>Jamie</i> <b>Smith</b>",
            Some(&format!(" {email} ")),
            None,
            None,
        )
        .await;

    let (status, out) = w.invite(Some(&admin.token), json!({ "employee_id": employee })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let invites = w.invites(employee).await;
    assert_eq!(invites.len(), 1);
    let (token, _, _) = &invites[0];
    let (invite_id, created_by, sent_to): (Uuid, Uuid, String) =
        sqlx::query_as("select id, created_by, email_sent_to from public.worker_mobile_invites where employee_id = $1")
            .bind(employee)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!((created_by, sent_to.as_str()), (admin.id, email.as_str()));
    let setup_url = format!("https://app.example.test/m/setup/{token}");
    assert_eq!(
        out,
        json!({
            "ok": true, "invite_id": invite_id, "email_sent_to": email, "email_queued": true, "email_error": null,
            // no SES credentials in the tests
            "delivery_configured": false,
            "setup_url": setup_url,
        })
    );
    assert_eq!(token.len(), 43);

    // the invitation, queued as tracked email from the platform's address
    let queued = w.queued(&email).await;
    assert_eq!(queued.len(), 1);
    let (log_status, key, metadata, message) = &queued[0];
    assert_eq!(
        (log_status.as_str(), key.as_str()),
        ("pending", format!("wmi-{invite_id}").as_str())
    );
    assert_eq!(metadata["ref_type"], "worker_mobile_invite");
    assert_eq!(metadata["ref_id"], json!(invite_id));
    assert_eq!(metadata["tenant_id"], json!(tenant));
    assert_eq!(metadata["employee_id"], json!(employee));
    let message = message.as_ref().unwrap();
    assert_eq!(message["to"], json!(email));
    assert_eq!(message["from"], "ProtectorCare <noreply@notify.prtcas.com.au>");
    assert_eq!(message["label"], "worker-mobile-invite");
    assert_eq!(message["email_category"], "platform");
    assert!(
        message.get("tenant_id").is_none(),
        "never from the organisation's own domain"
    );
    assert_eq!(
        message["subject"],
        "Set up your ProtectorCare mobile access — <i>Jamie</i> <b>Smith</b>"
    );
    let html = message["html"].as_str().unwrap();
    assert!(html.contains("Hi &lt;i&gt;Jamie&lt;/i&gt;,"), "{html}");
    assert!(html.contains("Your manager at Sunrise &amp; &lt;Care&gt; has set up mobile access"));
    assert!(html.contains(&format!("href=\"{setup_url}\"")));
    assert!(!html.contains("<Care>") && !html.contains("<b>") && !html.contains("<i>"));
    assert!(
        message["text"]
            .as_str()
            .unwrap()
            .contains(&format!("Set up mobile access [{setup_url}]"))
    );

    // the link works: it sets up the app
    let (status, _) = w.complete(&w.ip(), token, PIN).await;
    assert_eq!(status, StatusCode::OK);

    // a platform administrator of the organisation is given the link too
    let platform = w.staff(Some(tenant), &["platform_admin"]).await;
    let (status, out) = w
        .invite(Some(&platform.token), json!({ "employee_id": employee }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert!(
        out["setup_url"]
            .as_str()
            .unwrap()
            .starts_with("https://app.example.test/m/setup/")
    );
    w.done().await;
}

#[tokio::test]
async fn a_manager_invites_but_is_not_given_the_link() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let manager = w.staff(Some(tenant), &["manager"]).await;
    let email = w.address("invitee");
    let employee = w.employee(tenant, "Alex Lee", Some(&email), None, None).await;
    let (status, out) = w.invite(Some(&manager.token), json!({ "employee_id": employee })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out["setup_url"],
        Value::Null,
        "managers cannot read invite tokens (wmi_admin_all)"
    );
    assert_eq!(
        (out["ok"].clone(), out["email_queued"].clone()),
        (json!(true), json!(true))
    );
    // the worker still gets the link, by email
    let token = &w.invites(employee).await[0].0;
    let message = w.queued(&email).await[0].3.clone().unwrap();
    assert!(
        message["html"]
            .as_str()
            .unwrap()
            .contains(&format!("/m/setup/{token}\""))
    );
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_new_invite_replaces_the_earlier_ones_and_a_worker_gets_five_a_day() {
    let w = burst_world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let email = w.address("invitee");
    let employee = w.employee(tenant, "Alex Lee", Some(&email), None, None).await;
    let first = w.invite(Some(&admin.token), json!({ "employee_id": employee })).await;
    assert_eq!(first.0, StatusCode::OK);
    let second = w.invite(Some(&admin.token), json!({ "employee_id": employee })).await;
    assert_eq!(second.0, StatusCode::OK);
    let invites = w.invites(employee).await;
    assert_eq!(
        invites.iter().map(|(_, used, open)| (*used, *open)).collect::<Vec<_>>(),
        vec![(false, false), (false, true)],
        "only the newest link works"
    );
    let ip = w.ip();
    assert_eq!(
        w.complete(&ip, &invites[0].0, PIN).await,
        (StatusCode::NOT_FOUND, json!({ "error": "invalid_or_expired" }))
    );
    // a used invite stays as it was
    assert_eq!(w.complete(&ip, &invites[1].0, PIN).await.0, StatusCode::OK);
    for _ in 0..3 {
        assert_eq!(
            w.invite(Some(&admin.token), json!({ "employee_id": employee })).await.0,
            StatusCode::OK
        );
    }
    assert_eq!(
        w.invite(Some(&admin.token), json!({ "employee_id": employee })).await,
        (
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "Too many invites for this worker in the last 24 hours. Try again later." })
        )
    );
    let invites = w.invites(employee).await;
    assert_eq!(invites.len(), 5);
    assert!(invites[1].1, "the used one is still used");
    let usable = |invites: &[(String, bool, bool)]| invites.iter().filter(|(_, used, open)| !used && *open).count();
    assert_eq!(usable(&invites), 1, "only the newest link works");

    // the limit holds for requests at the same moment
    let other_email = w.address("invitee");
    let other = w.employee(tenant, "Sam Wu", Some(&other_email), None, None).await;
    let burst: Vec<_> = (0..8)
        .map(|_| {
            let (state, token) = (w.state.clone(), admin.token.clone());
            tokio::spawn(async move {
                send(
                    &state,
                    "POST",
                    INVITE,
                    &random_ip(),
                    Some(&token),
                    &[],
                    json!({ "employee_id": other }).to_string().into(),
                )
                .await
            })
        })
        .collect();
    let mut statuses = Vec::new();
    for handle in burst {
        statuses.push(handle.await.unwrap().0);
    }
    assert_eq!(
        statuses.iter().filter(|s| **s == StatusCode::OK).count(),
        5,
        "{statuses:?}"
    );
    assert_eq!(
        statuses.iter().filter(|s| **s == StatusCode::TOO_MANY_REQUESTS).count(),
        3
    );
    let invites = w.invites(other).await;
    assert_eq!((invites.len(), usable(&invites)), (5, 1));
    w.done().await;
}

#[tokio::test]
async fn only_staff_of_the_workers_own_organisation_may_invite() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let email = w.address("invitee");
    let employee = w.employee(tenant, "Alex Lee", Some(&email), None, None).await;
    let body = json!({ "employee_id": employee });
    let refused = |status: StatusCode, error: &str| (status, json!({ "error": error }));

    assert_eq!(
        w.invite(None, body.clone()).await,
        refused(StatusCode::UNAUTHORIZED, "Missing authorization")
    );
    assert_eq!(
        w.invite(Some(ANON_KEY), body.clone()).await,
        refused(StatusCode::UNAUTHORIZED, "Missing authorization")
    );
    assert_eq!(
        w.invite(Some("not-a-token"), body.clone()).await,
        refused(StatusCode::UNAUTHORIZED, "Invalid session")
    );
    let signed_out = w.staff(Some(tenant), &["company_admin"]).await;
    sqlx::query("delete from auth.sessions where user_id = $1")
        .bind(signed_out.id)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(
        w.invite(Some(&signed_out.token), body.clone()).await,
        refused(StatusCode::UNAUTHORIZED, "Invalid session")
    );
    // an ended session is refused before its body is read
    let padded = format!("{{\"employee_id\":\"{employee}\",\"pad\":\"{}\"}}", "x".repeat(5000));
    assert_eq!(
        send(
            &w.state,
            "POST",
            INVITE,
            &random_ip(),
            Some(&signed_out.token),
            &[],
            padded.into()
        )
        .await,
        refused(StatusCode::UNAUTHORIZED, "Invalid session")
    );

    let colleague = w.staff(Some(tenant), &["employee"]).await;
    assert_eq!(
        w.invite(Some(&colleague.token), body.clone()).await,
        refused(StatusCode::FORBIDDEN, "Manager or admin role required")
    );
    let elsewhere = w
        .staff(Some(w.tenant("Elsewhere").await), &["company_admin", "manager"])
        .await;
    assert_eq!(
        w.invite(Some(&elsewhere.token), body.clone()).await,
        refused(StatusCode::FORBIDDEN, "Employee not in your tenant")
    );
    let nowhere = w.staff(None, &["platform_admin"]).await;
    assert_eq!(
        w.invite(Some(&nowhere.token), body.clone()).await,
        refused(StatusCode::FORBIDDEN, "No tenant")
    );
    // a subcontractor's owner, for a worker who is not the subcontractor's
    let owner = w.staff(None, &[]).await;
    w.subcontractor(tenant, owner.id, "owner", true, false).await;
    assert_eq!(
        w.invite(Some(&owner.token), body.clone()).await,
        refused(StatusCode::FORBIDDEN, "No tenant")
    );

    // the request itself
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    for bad in [
        json!({}),
        json!({ "employee_id": "not-an-id" }),
        json!({ "employee_id": 7 }),
    ] {
        assert_eq!(
            w.invite(Some(&admin.token), bad).await,
            refused(StatusCode::BAD_REQUEST, "employee_id required")
        );
    }
    let (status, _) = send(
        &w.state,
        "POST",
        INVITE,
        &random_ip(),
        Some(&admin.token),
        &[],
        "{".into(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let big = format!("{{\"employee_id\":\"{employee}\",\"pad\":\"{}\"}}", "x".repeat(5000));
    assert_eq!(
        send(
            &w.state,
            "POST",
            INVITE,
            &random_ip(),
            Some(&admin.token),
            &[],
            big.into()
        )
        .await,
        refused(StatusCode::PAYLOAD_TOO_LARGE, "Request too large")
    );
    assert_eq!(
        w.invite(Some(&admin.token), json!({ "employee_id": Uuid::new_v4() }))
            .await,
        refused(StatusCode::NOT_FOUND, "Employee not found")
    );
    assert!(w.invites(employee).await.is_empty());
    assert!(w.queued(&email).await.is_empty());
    w.done().await;
}

#[tokio::test]
async fn former_and_unreachable_workers_are_not_invited() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let refused = |status: StatusCode, error: &str| (status, json!({ "error": error }));

    let inactive = w
        .employee(tenant, "Former", Some(&w.address("former")), None, None)
        .await;
    w.set_employee(inactive, false, false).await;
    assert_eq!(
        w.invite(Some(&admin.token), json!({ "employee_id": inactive })).await,
        refused(StatusCode::CONFLICT, "Employee is not active")
    );
    // whether a worker is active is said only to someone who may invite them
    let elsewhere = w.staff(Some(w.tenant("Elsewhere").await), &["company_admin"]).await;
    assert_eq!(
        w.invite(Some(&elsewhere.token), json!({ "employee_id": inactive }))
            .await,
        refused(StatusCode::FORBIDDEN, "Employee not in your tenant")
    );
    let deleted = w
        .employee(tenant, "Deleted", Some(&w.address("deleted")), None, None)
        .await;
    w.set_employee(deleted, true, true).await;
    assert_eq!(
        w.invite(Some(&admin.token), json!({ "employee_id": deleted })).await,
        refused(StatusCode::NOT_FOUND, "Employee not found")
    );
    for email in [None, Some("   ")] {
        let none = w.employee(tenant, "No Email", email, None, None).await;
        assert_eq!(
            w.invite(Some(&admin.token), json!({ "employee_id": none })).await,
            refused(StatusCode::BAD_REQUEST, "Employee has no email on file")
        );
    }
    let two = format!("{}, {}", w.address("a"), w.address("b"));
    let listed = w.employee(tenant, "Two Addresses", Some(&two), None, None).await;
    assert_eq!(
        w.invite(Some(&admin.token), json!({ "employee_id": listed })).await,
        refused(StatusCode::BAD_REQUEST, "Employee has no valid email on file")
    );
    for employee in [inactive, deleted, listed] {
        assert!(w.invites(employee).await.is_empty());
    }
    w.done().await;
}

#[tokio::test]
async fn a_subcontractors_owner_or_administrator_invites_its_own_workers() {
    let w = world().await;
    let tenant = w.tenant("PRTCAS").await;
    let owner = w.staff(None, &[]).await;
    let entity = w.subcontractor(tenant, owner.id, "owner", true, false).await;
    let email = w.address("subworker");
    let employee = w.employee(tenant, "Kai Brown", Some(&email), Some(entity), None).await;
    let body = json!({ "employee_id": employee });

    let (status, out) = w.invite(Some(&owner.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let token = &w.invites(employee).await[0].0;
    assert_eq!(
        out["setup_url"],
        json!(format!("https://app.example.test/m/setup/{token}"))
    );
    let message = w.queued(&email).await[0].3.clone().unwrap();
    assert!(
        message["html"]
            .as_str()
            .unwrap()
            .contains("Your manager at Coastal &lt;Supports&gt; has set up"),
        "the subcontractor's trading name"
    );

    let admin = w.staff(None, &[]).await;
    sqlx::query(
        "insert into public.business_entity_members (entity_id, user_id, role, active) values ($1, $2, 'admin', true)",
    )
    .bind(entity)
    .bind(admin.id)
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, out) = w.invite(Some(&admin.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK, "{out}");

    let refused = (
        StatusCode::FORBIDDEN,
        json!({ "error": "Only the subcontractor's owner can invite its workers" }),
    );
    // a member who is not an owner or administrator, a former owner, and the organisation's own staff
    let member = w.staff(None, &[]).await;
    sqlx::query(
        "insert into public.business_entity_members (entity_id, user_id, role, active) values ($1, $2, 'staff', true)",
    )
    .bind(entity)
    .bind(member.id)
    .execute(&w.admin)
    .await
    .unwrap();
    let former = w.staff(None, &[]).await;
    sqlx::query(
        "insert into public.business_entity_members (entity_id, user_id, role, active) values ($1, $2, 'owner', false)",
    )
    .bind(entity)
    .bind(former.id)
    .execute(&w.admin)
    .await
    .unwrap();
    let tenant_admin = w.staff(Some(tenant), &["company_admin"]).await;
    for who in [&member, &former, &tenant_admin] {
        assert_eq!(w.invite(Some(&who.token), body.clone()).await, refused);
    }
    // a subcontractor that has left the space
    let gone_owner = w.staff(None, &[]).await;
    let gone = w.subcontractor(tenant, gone_owner.id, "owner", true, true).await;
    let gone_worker = w
        .employee(tenant, "Lee Gone", Some(&w.address("gone")), Some(gone), None)
        .await;
    assert_eq!(
        w.invite(Some(&gone_owner.token), json!({ "employee_id": gone_worker }))
            .await,
        refused
    );
    // a subcontractor of another organisation, one with an organisation of its own, and one whose space was never
    // activated: none may invite this organisation's workers
    let other = w.tenant("Other Org").await;
    for adjust in [
        "update public.business_entities set tenant_id = $2 where id = $1",
        "update public.business_entities set own_tenant_id = $2 where id = $1",
        "update public.business_entities set space_activated_at = null where id = $1 and $2::uuid is not null",
    ] {
        let owner = w.staff(None, &[]).await;
        let entity = w.subcontractor(tenant, owner.id, "owner", true, false).await;
        let mut tx = w.fixture().await;
        sqlx::query(adjust)
            .bind(entity)
            .bind(other)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let worker = w
            .employee(tenant, "Pat Doe", Some(&w.address("sub")), Some(entity), None)
            .await;
        assert_eq!(
            w.invite(Some(&owner.token), json!({ "employee_id": worker })).await,
            refused,
            "{adjust}"
        );
        assert!(w.invites(worker).await.is_empty());
    }
    assert_eq!(w.invites(employee).await.len(), 2);
    // a subcontractor's invites count against its own allowance, not the organisation's
    assert_eq!(
        (
            w.hits(&entity.to_string(), "worker-invite:organisation").await,
            w.hits(&tenant.to_string(), "worker-invite:organisation").await
        ),
        (2, 0)
    );

    // a subcontractor with no name the email can use: the organisation's own, as the edge function did
    let unnamed_owner = w.staff(None, &[]).await;
    let unnamed = w.subcontractor(tenant, unnamed_owner.id, "owner", true, false).await;
    let mut tx = w.fixture().await;
    sqlx::query("update public.business_entities set trading_name = '', legal_name = '' where id = $1")
        .bind(unnamed)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let unnamed_email = w.address("unnamed");
    let unnamed_worker = w
        .employee(tenant, "Robin Ng", Some(&unnamed_email), Some(unnamed), None)
        .await;
    let (status, out) = w
        .invite(Some(&unnamed_owner.token), json!({ "employee_id": unnamed_worker }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let message = w.queued(&unnamed_email).await[0].3.clone().unwrap();
    assert!(
        message["html"]
            .as_str()
            .unwrap()
            .contains("Your manager at PRTCAS has set up"),
        "{}",
        message["html"]
    );
    w.done().await;
}

#[tokio::test]
async fn invites_are_limited_per_caller_and_per_organisation() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let caller = admin.id.to_string();
    let organisation = tenant.to_string();
    let limited = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "error": "Invite limit reached (50 an hour per person, 200 a day per organisation). Try again later." }),
    );
    let worker = || async {
        w.employee(tenant, "Alex Lee", Some(&w.address("invitee")), None, None)
            .await
    };

    // 49 sent by this caller in the last hour: one more, then no more, and the refused one is not counted
    w.used(&caller, "worker-invite:caller", 49).await;
    let first = worker().await;
    assert_eq!(
        w.invite(Some(&admin.token), json!({ "employee_id": first })).await.0,
        StatusCode::OK
    );
    let second = worker().await;
    assert_eq!(
        w.invite(Some(&admin.token), json!({ "employee_id": second })).await,
        limited
    );
    assert!(w.invites(second).await.is_empty(), "nothing issued");
    assert_eq!(w.hits(&caller, "worker-invite:caller").await, 50);
    assert_eq!(w.hits(&organisation, "worker-invite:organisation").await, 1);

    // another administrator of the organisation is not held back by the first one's count, but by the
    // organisation's: 200 in a day
    let colleague = w.staff(Some(tenant), &["company_admin"]).await;
    assert_eq!(
        w.invite(Some(&colleague.token), json!({ "employee_id": second }))
            .await
            .0,
        StatusCode::OK
    );
    w.used(&organisation, "worker-invite:organisation", 198).await;
    let third = worker().await;
    assert_eq!(
        w.invite(Some(&colleague.token), json!({ "employee_id": third })).await,
        limited
    );
    assert!(w.invites(third).await.is_empty(), "nothing issued");
    assert_eq!(
        w.hits(&colleague.id.to_string(), "worker-invite:caller").await,
        1,
        "the refused invite is not counted against its caller either"
    );
    assert_eq!(w.hits(&organisation, "worker-invite:organisation").await, 200);
    // another organisation's count is its own
    let elsewhere = w.tenant("Elsewhere").await;
    let elsewhere_admin = w.staff(Some(elsewhere), &["company_admin"]).await;
    let theirs = w
        .employee(elsewhere, "Sam Wu", Some(&w.address("invitee")), None, None)
        .await;
    assert_eq!(
        w.invite(Some(&elsewhere_admin.token), json!({ "employee_id": theirs }))
            .await
            .0,
        StatusCode::OK
    );
    w.done().await;
}

#[tokio::test]
async fn a_suppressed_address_is_not_queued_but_the_invite_is_made() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let email = w.address("bounced");
    sqlx::query("insert into public.suppressed_emails (email, reason) values ($1, 'bounce')")
        .bind(&email)
        .execute(&w.admin)
        .await
        .unwrap();
    let employee = w
        .employee(tenant, "Alex Lee", Some(&email.to_uppercase()), None, None)
        .await;
    let (status, out) = w.invite(Some(&admin.token), json!({ "employee_id": employee })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        (out["email_queued"].clone(), out["email_error"].clone()),
        (json!(false), json!("email not queued: email_suppressed"))
    );
    assert!(out["setup_url"].is_string(), "the administrator can hand the link over");
    let logged = w.queued(&email.to_uppercase()).await;
    assert_eq!(logged.len(), 1);
    assert_eq!(logged[0].0, "suppressed");
    assert!(logged[0].3.is_none(), "nothing in the queue");
    w.emails.lock().unwrap().push(email.to_uppercase());
    w.done().await;
}

#[tokio::test]
async fn without_the_apps_address_no_invite_is_made() {
    let w = world_with(|c| c.site_url = None).await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let employee = w
        .employee(tenant, "Alex Lee", Some(&w.address("invitee")), None, None)
        .await;
    assert_eq!(
        w.invite(Some(&admin.token), json!({ "employee_id": employee })).await,
        (
            StatusCode::SERVICE_UNAVAILABLE,
            json!({ "error": "Worker app invites are not available: the app's address is not configured" })
        )
    );
    assert!(w.invites(employee).await.is_empty());
    w.done().await;
}

// ---- worker-mobile-setup -------------------------------------------------------------------------------------

#[tokio::test]
async fn a_worker_sets_up_the_app_from_their_invite() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let email = w.address("invitee");
    let employee = w.employee(tenant, "Alex Lee", Some(&email), None, None).await;
    // an earlier PIN, which the invite replaces (as before)
    w.credential(tenant, employee, "1111").await;
    let token = w.invite_row(tenant, employee, admin.id).await;
    let ip = w.ip();

    let (status, out) = w.complete(&ip, &token, PIN).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let session_token = out["session_token"].as_str().unwrap();
    assert_eq!(session_token.len(), 43);
    assert_eq!(
        out,
        json!({ "ok": true, "session_token": session_token, "employee_id": employee, "expires_at": out["expires_at"] })
    );
    assert!(out["expires_at"].as_str().unwrap().contains('T'));
    // the PIN is stored exactly as the edge functions stored it
    let (hash, failed, _) = w.credential_row(employee).await.unwrap();
    assert_eq!(hash, edge_pin_hash(PIN, employee));
    assert_eq!(failed, 0);
    // the session's details are the service's own: what the request claimed is not taken
    assert_eq!(
        w.sessions(employee).await,
        vec![json!({ "user_agent": "PhoneTest/1.0", "screen": "390x844", "ip": ip, "via": "invite" })]
    );
    let (used_ip, audit_ip): (Option<String>, Option<String>) = sqlx::query_as(
        "select i.used_ip, (select a.ip_address::text from public.audit_logs a \
                             where a.action = 'worker_mobile_setup_completed' and a.entity_id = i.employee_id) \
           from public.worker_mobile_invites i where i.invite_token = $1",
    )
    .bind(&token)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(used_ip.as_deref(), Some(ip.as_str()));
    assert_eq!(audit_ip.as_deref(), Some(ip.as_str()));

    // used once
    assert_eq!(
        w.complete(&ip, &token, "2222").await,
        (StatusCode::NOT_FOUND, json!({ "error": "invalid_or_expired" }))
    );
    // and the worker signs in with the new PIN
    assert_eq!(w.verify(&w.ip(), &email, PIN).await.1["ok"], json!(true));
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_invite_is_used_once_however_many_requests_bring_it_at_once() {
    let w = burst_world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let employee = w
        .employee(tenant, "Alex Lee", Some(&w.address("invitee")), None, None)
        .await;
    let token = w.invite_row(tenant, employee, admin.id).await;
    let ip = w.ip();
    // The invite is held by another writer until all four reach it, so they use it at the same moment (each hashes
    // its PIN first, which otherwise spreads them out).
    let (held, holder) = w
        .hold_row(
            "select 1 from public.worker_mobile_invites where invite_token = $1 for update",
            &token,
        )
        .await;
    let burst: Vec<_> = (0..4)
        .map(|i| {
            let (state, ip, token) = (w.state.clone(), ip.clone(), token.clone());
            tokio::spawn(async move {
                let body = json!({ "token": token, "pin": format!("{:04}", 5000 + i) }).to_string();
                send(
                    &state,
                    "POST",
                    &format!("{SETUP}/complete"),
                    &ip,
                    None,
                    &[],
                    body.into(),
                )
                .await
            })
        })
        .collect();
    w.wait_for_waiters(holder, 4).await;
    held.rollback().await.unwrap();
    let mut answers = Vec::new();
    for handle in burst {
        answers.push(handle.await.unwrap());
    }
    let ok = answers.iter().filter(|(s, _)| *s == StatusCode::OK).count();
    assert_eq!(ok, 1, "{answers:?}");
    for (status, body) in answers.iter().filter(|(s, _)| *s != StatusCode::OK) {
        assert_eq!(
            (*status, body.clone()),
            (StatusCode::NOT_FOUND, json!({ "error": "invalid_or_expired" }))
        );
    }
    assert_eq!(w.sessions(employee).await.len(), 1);
    w.done().await;
}

#[tokio::test]
async fn an_invite_for_a_former_or_suspended_worker_sets_nothing_up() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let ip = w.ip();
    for (active, deleted) in [(false, false), (true, true)] {
        let employee = w
            .employee(tenant, "Former", Some(&w.address("former")), None, None)
            .await;
        let token = w.invite_row(tenant, employee, admin.id).await;
        w.set_employee(employee, active, deleted).await;
        assert_eq!(
            w.complete(&ip, &token, PIN).await,
            (StatusCode::NOT_FOUND, json!({ "error": "invalid_or_expired" }))
        );
        assert!(!w.invites(employee).await[0].1, "not used");
        assert!(w.credential_row(employee).await.is_none());
        assert!(w.sessions(employee).await.is_empty());
    }
    let employee = w
        .employee(tenant, "Suspended", Some(&w.address("suspended")), None, None)
        .await;
    let token = w.invite_row(tenant, employee, admin.id).await;
    w.suspend(tenant, employee).await;
    assert_eq!(
        w.complete(&ip, &token, PIN).await,
        (StatusCode::FORBIDDEN, json!({ "error": "suspended" }))
    );
    assert!(!w.invites(employee).await[0].1, "not used");
    assert!(w.credential_row(employee).await.is_none());
    w.done().await;
}

#[tokio::test]
async fn setup_requests_are_checked() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let employee = w
        .employee(tenant, "Alex Lee", Some(&w.address("invitee")), None, None)
        .await;
    let token = w.invite_row(tenant, employee, admin.id).await;
    let expired = w.invite_row(tenant, employee, admin.id).await;
    sqlx::query(
        "update public.worker_mobile_invites set expires_at = now() - interval '1 minute' where invite_token = $1",
    )
    .bind(&expired)
    .execute(&w.admin)
    .await
    .unwrap();
    let ip = w.ip();
    let refused = |status: StatusCode, error: &str| (status, json!({ "error": error }));
    let gone = refused(StatusCode::NOT_FOUND, "invalid_or_expired");
    assert_eq!(
        w.setup("complete", &ip, json!({ "pin": PIN })).await,
        refused(StatusCode::BAD_REQUEST, "token required")
    );
    assert_eq!(
        w.setup("complete", &ip, json!({ "token": token, "pin": "12345" }))
            .await,
        refused(StatusCode::BAD_REQUEST, "pin must be 4 digits")
    );
    assert_eq!(w.complete(&ip, "no-such-invite", PIN).await, gone);
    assert_eq!(w.complete(&ip, &expired, PIN).await, gone);
    assert_eq!(w.complete(&ip, &"t".repeat(300), PIN).await, gone);
    let (status, _) = send(
        &w.state,
        "POST",
        &format!("{SETUP}/complete"),
        &ip,
        None,
        &[],
        "nope".into(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let big = format!(
        "{{\"token\":\"{token}\",\"pin\":\"{PIN}\",\"pad\":\"{}\"}}",
        "x".repeat(5000)
    );
    assert_eq!(
        send(
            &w.state,
            "POST",
            &format!("{SETUP}/complete"),
            &ip,
            None,
            &[],
            big.into()
        )
        .await,
        refused(StatusCode::PAYLOAD_TOO_LARGE, "Request too large")
    );
    // every route takes at most 4 KB
    for route in ["send-code", "verify-code", "set-pin"] {
        let big = format!(
            "{{\"token\":\"{token}\",\"session_token\":\"x\",\"code\":\"123456\",\"pin\":\"{PIN}\",\"pad\":\"{}\"}}",
            "x".repeat(5000)
        );
        assert_eq!(
            send(
                &w.state,
                "POST",
                &format!("{SETUP}/{route}"),
                &ip,
                None,
                &[],
                big.into()
            )
            .await,
            refused(StatusCode::PAYLOAD_TOO_LARGE, "Request too large"),
            "{route}"
        );
    }
    assert!(w.credential_row(employee).await.is_none());
    // the dead GET /validate, other paths and other methods
    for (method, path) in [
        ("GET", format!("{SETUP}/validate?token={token}")),
        ("POST", format!("{SETUP}/validate")),
        ("POST", SETUP.to_string()),
        ("POST", format!("{SETUP}/something")),
        ("GET", format!("{SETUP}/complete")),
        ("PUT", format!("{SETUP}/set-pin")),
    ] {
        let (status, out) = send(&w.state, method, &path, &ip, None, &[], Body::empty()).await;
        assert_eq!(
            (status, out),
            refused(StatusCode::NOT_FOUND, "Not found"),
            "{method} {path}"
        );
    }
    w.done().await;
}

#[tokio::test]
async fn a_setup_records_only_what_the_service_can_vouch_for() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let employee = w
        .employee(tenant, "Alex Lee", Some(&w.address("invitee")), None, None)
        .await;
    let token = w.invite_row(tenant, employee, admin.id).await;
    let agent = "U".repeat(600);
    let body = json!({ "token": token, "pin": PIN, "device_info": { "screen": "9".repeat(60), "ip": "203.0.113.9" } });
    // the hosting layer's header cannot be read: the address is unknown, and recorded as none
    w.ips.lock().unwrap().push("unknown".into());
    let (status, out) = send(
        &w.state,
        "POST",
        &format!("{SETUP}/complete"),
        "not-an-address",
        None,
        &[("user-agent", agent.as_str())],
        body.to_string().into(),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        w.sessions(employee).await,
        vec![json!({ "user_agent": "U".repeat(500), "screen": "9".repeat(40), "ip": "", "via": "invite" })]
    );
    let (used_ip, audit_ip): (Option<String>, Option<String>) = sqlx::query_as(
        "select i.used_ip, (select a.ip_address::text from public.audit_logs a \
                             where a.action = 'worker_mobile_setup_completed' and a.entity_id = i.employee_id) \
           from public.worker_mobile_invites i where i.invite_token = $1",
    )
    .bind(&token)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!((used_ip, audit_ip), (None, None));
    w.done().await;
}

#[tokio::test]
async fn setups_are_limited_per_network() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let invitation = || async {
        let employee = w
            .employee(tenant, "Alex Lee", Some(&w.address("invitee")), None, None)
            .await;
        (employee, w.invite_row(tenant, employee, admin.id).await)
    };
    let ip = w.ip();
    w.used(&ip, "worker-setup-complete", 29).await;
    // a link that is no invite costs nothing, and is not counted
    assert_eq!(
        w.complete(&ip, "no-such-invite", PIN).await,
        (StatusCode::NOT_FOUND, json!({ "error": "invalid_or_expired" }))
    );
    let (first, first_token) = invitation().await;
    assert_eq!(w.complete(&ip, &first_token, PIN).await.0, StatusCode::OK);
    assert!(w.credential_row(first).await.is_some());
    // the 31st in 15 minutes is refused before its PIN is hashed, and the invite is left as it was
    let (second, second_token) = invitation().await;
    assert_eq!(
        w.complete(&ip, &second_token, PIN).await,
        (
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "Too many setups from this network. Wait 15 minutes and try again." })
        )
    );
    assert!(!w.invites(second).await[0].1, "not used");
    assert!(w.credential_row(second).await.is_none());
    assert_eq!(w.hits(&ip, "worker-setup-complete").await, 30);
    // another network is not held back
    assert_eq!(w.complete(&w.ip(), &second_token, PIN).await.0, StatusCode::OK);
    w.done().await;
}

#[tokio::test]
async fn no_text_is_sent_and_a_texted_code_is_checked_as_before() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let employee = w
        .employee(tenant, "Alex Lee", Some(&w.address("invitee")), None, None)
        .await;
    sqlx::query("update public.employees set phone = '0412 336 902' where id = $1")
        .bind(employee)
        .execute(&w.admin)
        .await
        .unwrap();
    let token = w.invite_row(tenant, employee, admin.id).await;
    let ip = w.ip();
    assert_eq!(
        w.setup("send-code", &ip, json!({ "token": token })).await,
        (
            StatusCode::OK,
            json!({ "ok": true, "sent": false, "reason": "sms_unavailable" })
        )
    );
    assert_eq!(
        w.setup("send-code", &ip, json!({})).await,
        (StatusCode::BAD_REQUEST, json!({ "error": "token required" }))
    );
    // nothing is looked up, so any token gets the same answer
    assert_eq!(
        w.setup("send-code", &ip, json!({ "token": "no-such-invite" })).await,
        (
            StatusCode::OK,
            json!({ "ok": true, "sent": false, "reason": "sms_unavailable" })
        )
    );
    let code_state = || async {
        let row: (Option<String>, i32, bool) = sqlx::query_as(
            "select verify_code_hash, verify_code_attempts, mobile_verified_at is not null \
               from public.worker_mobile_invites where invite_token = $1",
        )
        .bind(&token)
        .fetch_one(&w.admin)
        .await
        .unwrap();
        row
    };
    assert_eq!(code_state().await, (None, 0, false), "no code issued");

    let refused = |error: &str| (StatusCode::BAD_REQUEST, json!({ "error": error }));
    // no code yet
    assert_eq!(
        w.setup("verify-code", &ip, json!({ "token": token, "code": "123456" }))
            .await,
        refused("That code has expired — send a new one.")
    );
    // a code issued as the edge function did (its hash: SHA-256 of the token and the code)
    let hash = hex::encode(Sha256::digest(format!("pc-invite-code-v1:{token}:042137").as_bytes()));
    sqlx::query(
        "update public.worker_mobile_invites set verify_code_hash = $2, verify_code_expires_at = now() + interval '10 minutes' \
          where invite_token = $1",
    )
    .bind(&token)
    .bind(&hash)
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        w.setup("verify-code", &ip, json!({ "token": token, "code": "042138" }))
            .await,
        refused("That code isn’t right — check the text and try again.")
    );
    assert_eq!(code_state().await.1, 1, "a wrong code is counted");
    for bad in [
        json!({ "token": token, "code": "12345" }),
        json!({ "code": "042137" }),
        json!({ "token": token }),
    ] {
        assert_eq!(
            w.setup("verify-code", &ip, bad).await,
            refused("Enter the 6-digit code.")
        );
    }
    assert_eq!(
        w.setup(
            "verify-code",
            &ip,
            json!({ "token": "no-such-invite", "code": "042137" })
        )
        .await,
        refused("Couldn’t check the code.")
    );
    // typed with spaces, as the app allows
    assert_eq!(
        w.setup("verify-code", &ip, json!({ "token": token, "code": "042 137" }))
            .await,
        (StatusCode::OK, json!({ "ok": true }))
    );
    assert_eq!(code_state().await, (None, 1, true));

    // five wrong codes and the code is spent
    sqlx::query(
        "update public.worker_mobile_invites set verify_code_hash = $2, verify_code_expires_at = now() + interval '10 minutes', \
                verify_code_attempts = 5 where invite_token = $1",
    )
    .bind(&token)
    .bind(&hash)
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        w.setup("verify-code", &ip, json!({ "token": token, "code": "042137" }))
            .await,
        refused("Too many wrong codes — send a new one.")
    );
    w.done().await;
}

#[tokio::test]
async fn any_live_session_sets_the_pin_a_few_times_an_hour() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let login = w.staff(Some(tenant), &["employee"]).await;
    let email = w.address("worker");
    let employee = w.employee(tenant, "Alex Lee", Some(&email), None, Some(login.id)).await;

    // the phone's password sign-in, as Login does it, then the PIN (/m/pin)
    let (status, rows) = call(
        &w.state,
        "POST",
        "/rest/v1/rpc/worker_mobile_session_from_login",
        Some(&login.token),
        Some(json!({ "_device_info": { "user_agent": "PhoneTest/1.0" } })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{rows}");
    let password_session = rows[0]["session_token"].as_str().unwrap().to_string();
    let ip = w.ip();
    let set = |token: &str, pin: &str| w.setup("set-pin", &ip, json!({ "session_token": token, "pin": pin }));
    let saved = (StatusCode::OK, json!({ "ok": true }));

    assert_eq!(set(&password_session, PIN).await, saved);
    assert_eq!(
        w.credential_row(employee).await.unwrap(),
        (edge_pin_hash(PIN, employee), 0, false)
    );
    let (status, signed_in) = w.verify(&w.ip(), &email, PIN).await;
    assert_eq!(status, StatusCode::OK);
    let pin_session = signed_in["session"]["token"].as_str().unwrap().to_string();

    // Profile's "Change PIN", from a session that began with the PIN, with an invite, or before sessions said how
    // they began, as the edge function allowed; each change clears a lockout, as the database function does
    let token = w.invite_row(tenant, employee, login.id).await;
    let (status, out) = w.complete(&w.ip(), &token, "1357").await;
    assert_eq!(status, StatusCode::OK);
    let invite_session = out["session_token"].as_str().unwrap().to_string();
    let legacy = format!("legacy-{}", Uuid::new_v4().simple());
    sqlx::query(
        "insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, device_info) \
         values ($1, $2, encode(digest($3, 'sha256'), 'hex'), '{\"ua\": \"old\"}')",
    )
    .bind(tenant)
    .bind(employee)
    .bind(&legacy)
    .execute(&w.admin)
    .await
    .unwrap();
    for (token, pin) in [(&pin_session, "8642"), (&invite_session, "9753"), (&legacy, "1470")] {
        sqlx::query(
            "update public.worker_mobile_credentials set failed_attempts = 5, locked_until = now() + interval '15 minutes' \
              where employee_id = $1",
        )
        .bind(employee)
        .execute(&w.admin)
        .await
        .unwrap();
        assert_eq!(set(token, pin).await, saved);
        assert_eq!(
            w.credential_row(employee).await.unwrap(),
            (edge_pin_hash(pin, employee), 0, false),
            "{pin}"
        );
    }

    // five changes in an hour, then no more: refused before the PIN is hashed or anything changed
    assert_eq!(set(&pin_session, "2580").await, saved);
    assert_eq!(
        set(&pin_session, "3690").await,
        (
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "Too many PIN changes. Try again in an hour." })
        )
    );
    assert_eq!(
        w.credential_row(employee).await.unwrap().0,
        edge_pin_hash("2580", employee)
    );
    assert_eq!(w.hits(&employee.to_string(), "worker-set-pin").await, 5);

    // no session (and nothing counted)
    let invalid = (StatusCode::UNAUTHORIZED, json!({ "error": "invalid_session" }));
    assert_eq!(set("no-such-session", "8642").await, invalid);
    assert_eq!(set(&"s".repeat(300), "8642").await, invalid);
    sqlx::query("update public.worker_mobile_sessions set revoked_at = now() where session_token_hash = encode(digest($1, 'sha256'), 'hex')")
        .bind(&password_session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(set(&password_session, "8642").await, invalid);
    assert_eq!(
        w.setup("set-pin", &ip, json!({ "pin": PIN })).await,
        (StatusCode::BAD_REQUEST, json!({ "error": "session_token required" }))
    );
    assert_eq!(
        set(&pin_session, "86a2").await,
        (StatusCode::BAD_REQUEST, json!({ "error": "pin must be 4 digits" }))
    );
    assert_eq!(w.hits(&employee.to_string(), "worker-set-pin").await, 5);
    w.done().await;
}

// ---- the PIN session (migration 20261216100000) --------------------------------------------------------------

#[tokio::test]
async fn a_workers_sessions_end_with_their_employment() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let login = w.staff(Some(tenant), &["employee"]).await;
    let worker = w.worker_in(tenant).await;
    sqlx::query("update public.employees set user_id = $2 where id = $1")
        .bind(worker.employee)
        .bind(login.id)
        .execute(&w.admin)
        .await
        .unwrap();
    let (_, signed_in) = w.verify(&w.ip(), &worker.email, PIN).await;
    let token = signed_in["session"]["token"].as_str().unwrap().to_string();
    let (_, rows) = call(
        &w.state,
        "POST",
        "/rest/v1/rpc/worker_mobile_session_from_login",
        Some(&login.token),
        Some(json!({})),
    )
    .await;
    let password_session = rows[0]["session_token"].as_str().unwrap().to_string();

    // what the phone asks before every screen, through the data API with no login
    let valid = |token: String| {
        let state = w.state.clone();
        async move {
            let (status, rows) = call(
                &state,
                "POST",
                "/rest/v1/rpc/worker_mobile_validate_session",
                None,
                Some(json!({ "_session_token": token })),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{rows}");
            rows.as_array().unwrap().len() == 1
        }
    };
    assert!(valid(token.clone()).await);
    // and a worker function the phone calls with it
    let profile = |token: String| {
        let state = w.state.clone();
        async move {
            call(
                &state,
                "POST",
                "/rest/v1/rpc/worker_mobile_get_profile",
                None,
                Some(json!({ "_session_token": token })),
            )
            .await
        }
    };
    assert_eq!(profile(token.clone()).await.0, StatusCode::OK);

    w.set_employee(worker.employee, false, false).await;
    assert!(!valid(token.clone()).await, "deactivated");
    assert_ne!(profile(token.clone()).await.0, StatusCode::OK);
    assert_eq!(
        w.setup(
            "set-pin",
            &w.ip(),
            json!({ "session_token": password_session, "pin": "2468" })
        )
        .await,
        (StatusCode::UNAUTHORIZED, json!({ "error": "invalid_session" }))
    );
    w.set_employee(worker.employee, true, false).await;
    assert!(valid(token.clone()).await, "made active again");
    w.set_employee(worker.employee, true, true).await;
    assert!(!valid(token.clone()).await, "deleted");
    // revoked, expired and suspended sessions are refused as before
    w.set_employee(worker.employee, true, false).await;
    w.suspend(worker.tenant, worker.employee).await;
    assert!(!valid(token.clone()).await, "suspended");
    w.done().await;
}

#[tokio::test]
async fn no_invite_is_issued_once_the_workers_organisation_subscription_has_ended() {
    let w = world().await;
    let tenant = w.tenant("Harbour Care").await;
    let admin = w.staff(Some(tenant), &["company_admin"]).await;
    let email = w.address("lapsed");
    let employee = w.employee(tenant, "Jamie Smith", Some(&email), None, None).await;
    // a worker of a subcontractor working in the organisation's space, invited by the subcontractor's owner
    let owner = w.staff(None, &[]).await;
    let entity = w.subcontractor(tenant, owner.id, "owner", true, false).await;
    let sub_email = w.address("lapsed-sub");
    let sub_worker = w.employee(tenant, "Kai Brown", Some(&sub_email), Some(entity), None).await;
    for closed in [false, true] {
        assert_eq!(lapse(&w.admin, tenant, closed).await, if closed { "closed" } else { "read_only" });
        for (who, worker) in [(&admin, employee), (&owner, sub_worker)] {
            let (status, out) = w.invite(Some(&who.token), json!({ "employee_id": worker })).await;
            assert_eq!((status, out), (StatusCode::FORBIDDEN, read_only_refusal()), "closed: {closed}");
        }
    }
    assert!(w.invites(employee).await.is_empty() && w.invites(sub_worker).await.is_empty());
    assert!(w.queued(&email).await.is_empty() && w.queued(&sub_email).await.is_empty());
    // renewed: issued again
    assert_eq!(renew(&w.admin, tenant).await, "open");
    let (status, out) = w.invite(Some(&admin.token), json!({ "employee_id": employee })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(w.invites(employee).await.len(), 1);
}
