//! The worker phone app's uploads, end to end through `/functions/v1`: `worker-mobile-document-upload` ("Other
//! documents") and `worker-mobile-qualification-upload` (a qualification's certificate), with the real database
//! functions and a stand-in for the object store.
//!
//! Every organisation these tests make has a `wup-` slug and every login a `wup-` address, and only those are
//! cleaned up: the development database is shared with other suites running at the same time.

use crate::common;

use axum::body::{Body, Bytes};
use axum::http::{Request, StatusCode};
use common::*;
use futures_util::StreamExt;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Postgres, Transaction};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{Notify, oneshot};
use tower::ServiceExt;
use uuid::Uuid;

const DOCUMENT: &str = "/functions/v1/worker-mobile-document-upload";
const QUALIFICATION: &str = "/functions/v1/worker-mobile-qualification-upload";
const BOUNDARY: &str = "----wupFormBoundary7MA4YWxkTrZu0gW";
const MAX_FILE: usize = 10 * 1024 * 1024;
const PDF: &[u8] = b"%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n";
const PNG: &[u8] = &[
    0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, b'I', b'H', b'D', b'R',
];
const JPG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 0, 16, b'J', b'F', b'I', b'F', 0];
/// An iPhone photo's start: an `ftyp` box of 24 bytes, brand `heic`, compatible with `mif1` and `heic`.
const HEIC: &[u8] = b"\0\0\0\x18ftypheic\0\0\0\0mif1heic\0\0\0\x08meta";
const GIF: &[u8] = b"GIF89a\x01\0\x01\0";
/// What the bodies that never end are made of: as fast as they are read, or a piece at a time.
static CHUNK: [u8; 64 * 1024] = [b'0'; 64 * 1024];
static PIECE: [u8; 16 * 1024] = [b'0'; 16 * 1024];
/// How much of a form the service takes in before the worker's session has been checked.
const BEFORE_SESSION: usize = 16 * 1024;

const SESSION_ENDED: &str = "Your session has ended — sign in again.";
const WRONG_TYPE: &str = "Use a PDF, JPG or PNG. On iPhone, choose “Most Compatible” for photos.";
const NOT_WHAT_IT_SAYS: &str = "That file isn't the type its name says — export it again as a PDF, JPG or PNG.";
const TOO_MANY: &str = "You've uploaded a lot of files — try again later.";
const TYPE_NOT_ALLOWED: &str = "File type not allowed";
const BUSY: &str = "Too many uploads right now — try again in a minute.";
const WORKER_BUSY: &str = "Your other uploads are still going — try again when they finish.";
const TOO_SLOW: &str = "The upload took too long — try again.";

type Answer = (StatusCode, Value);

fn refused(error: &str) -> Value {
    json!({ "error": error })
}

/// One part of a form, as the browser's `FormData` sends it.
enum Part<'a> {
    Text(&'a str, &'a str),
    File(&'a str, &'a str, &'a [u8]),
}

fn part_head(out: &mut Vec<u8>, part: &Part<'_>) {
    out.extend_from_slice(format!("--{BOUNDARY}\r\n").as_bytes());
    match part {
        Part::Text(name, value) => {
            out.extend_from_slice(format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes())
        }
        Part::File(file_name, mimetype, _) => out.extend_from_slice(
            format!(
                "Content-Disposition: form-data; name=\"file\"; filename=\"{file_name}\"\r\nContent-Type: {mimetype}\r\n\r\n"
            )
            .as_bytes(),
        ),
    }
}

fn form(parts: &[Part<'_>]) -> Vec<u8> {
    let mut out = Vec::new();
    for part in parts {
        part_head(&mut out, part);
        if let Part::File(_, _, bytes) = part {
            out.extend_from_slice(bytes);
            out.extend_from_slice(b"\r\n");
        }
    }
    out.extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
    out
}

/// A form whose file never ends: its parts, the file's headers and `head` of its bytes, then `0`s for as long as
/// they are read. `pulled` counts every byte the service has taken from it. Sent as fast as it is read: everything
/// the service asks for is there at once, as when a sender pushes a form as fast as the network allows.
fn endless(parts: &[Part<'_>], pulled: Arc<AtomicUsize>) -> Body {
    let mut head = Vec::new();
    for part in parts {
        part_head(&mut head, part);
        match part {
            Part::File(_, _, bytes) => head.extend_from_slice(bytes),
            Part::Text(..) => {}
        }
    }
    let first_pull = pulled.clone();
    let first = futures_util::stream::once(async move {
        first_pull.fetch_add(head.len(), Ordering::SeqCst);
        Ok::<Bytes, std::io::Error>(Bytes::from(head))
    });
    let rest = futures_util::stream::unfold(pulled, |pulled| async move {
        pulled.fetch_add(CHUNK.len(), Ordering::SeqCst);
        Some((Ok::<Bytes, std::io::Error>(Bytes::from_static(&CHUNK)), pulled))
    });
    Body::from_stream(first.chain(rest))
}

/// The same, arriving a 16 KB piece at a time, as over a network: each piece is all there is until it is read.
fn trickle(parts: &[Part<'_>], pulled: Arc<AtomicUsize>) -> Body {
    let mut head = Vec::new();
    for part in parts {
        part_head(&mut head, part);
        if let Part::File(_, _, bytes) = part {
            head.extend_from_slice(bytes);
        }
    }
    let first_pull = pulled.clone();
    let first = futures_util::stream::once(async move {
        first_pull.fetch_add(head.len(), Ordering::SeqCst);
        Ok::<Bytes, std::io::Error>(Bytes::from(head))
    });
    let rest = futures_util::stream::unfold(pulled, |pulled| async move {
        tokio::task::yield_now().await;
        pulled.fetch_add(PIECE.len(), Ordering::SeqCst);
        Some((Ok::<Bytes, std::io::Error>(Bytes::from_static(&PIECE)), pulled))
    });
    Body::from_stream(first.chain(rest))
}

/// A PDF of 16 KB: as much of a file as fills what the service takes in before the session is checked.
fn padded_pdf() -> Vec<u8> {
    let mut file = PDF.to_vec();
    file.resize(BEFORE_SESSION, b' ');
    file
}

/// A form whose file stops partway until it is let go: the text parts, the file's headers and `padded_pdf()` (so
/// that the service asks for nothing more until it reads the file), then nothing until `go` is sent (for ever if
/// it is dropped), then the end of the form. `reading` is told when the service asks for more: the worker's
/// session has been checked, their upload counted, and a place for the file taken.
struct Held {
    body: Body,
    reading: Arc<Notify>,
    go: oneshot::Sender<()>,
}

fn held(texts: &[Part<'_>], file_name: &str) -> Held {
    let mut head = Vec::new();
    for part in texts {
        part_head(&mut head, part);
    }
    part_head(&mut head, &Part::File(file_name, "application/pdf", b""));
    head.extend_from_slice(&padded_pdf());
    let reading = Arc::new(Notify::new());
    let (go, wait) = oneshot::channel::<()>();
    enum Step {
        Head(Vec<u8>, Arc<Notify>, oneshot::Receiver<()>),
        Rest(Arc<Notify>, oneshot::Receiver<()>),
        Done,
    }
    let steps = futures_util::stream::unfold(Step::Head(head, reading.clone(), wait), |step| async move {
        match step {
            Step::Head(head, reading, wait) => Some((
                Ok::<Bytes, std::io::Error>(Bytes::from(head)),
                Step::Rest(reading, wait),
            )),
            Step::Rest(reading, wait) => {
                reading.notify_one();
                if wait.await.is_err() {
                    std::future::pending::<()>().await;
                }
                Some((Ok(Bytes::from(format!("\r\n--{BOUNDARY}--\r\n"))), Step::Done))
            }
            Step::Done => None,
        }
    });
    Held {
        body: Body::from_stream(steps),
        reading,
        go,
    }
}

fn request(uri: &str, body: Body, length: Option<usize>) -> Request<Body> {
    // the phone sends the publishable key as the bearer; the worker's session is in the form
    let mut req = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", format!("multipart/form-data; boundary={BOUNDARY}"))
        .header("apikey", ANON_KEY)
        .header("authorization", format!("Bearer {ANON_KEY}"));
    if let Some(length) = length {
        req = req.header("content-length", length);
    }
    req.body(body).unwrap()
}

async fn answer(res: axum::response::Response) -> Answer {
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

struct World {
    state: AppState,
    admin: PgPool,
    shelf: Arc<Shelf>,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
}

struct Worker {
    tenant: Uuid,
    employee: Uuid,
    token: String,
}

/// Connections, kept small: every test runs at once against the one development database, shared with other suites.
async fn world() -> World {
    let shelf = Arc::new(Shelf::default());
    let mut config = config();
    config.s3_endpoint = Some(store_stub(shelf.clone()).await);
    config.s3_bucket = Some("pc-test".into());
    config.s3_access_key_id = Some("AKIDTEST".into());
    config.s3_secret_access_key = Some("store-secret".into());
    let lazy = |url: &str, most: u32| {
        PgPoolOptions::new()
            .max_connections(most)
            .connect_lazy(url)
            .expect("a database address")
    };
    let admin_url = std::env::var("ADMIN_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://postgres:postgres@127.0.0.1:55432/postgres".into());
    World {
        admin: lazy(&admin_url, 2),
        state: AppState::new(
            lazy(&config.database_url, 4),
            lazy(&config.auth_database_url, 1),
            config,
        ),
        shelf,
        tenants: Mutex::default(),
        users: Mutex::default(),
    }
}

impl World {
    /// A transaction for fixtures, with the schema's triggers off (they would seed rows of their own).
    async fn fixture(&self) -> Transaction<'static, Postgres> {
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx
    }

    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        let mut tx = self.fixture().await;
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'WUP Harbour Care', $2)")
            .bind(tenant)
            .bind(format!("wup-{tenant}"))
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        self.tenants.lock().unwrap().push(tenant);
        tenant
    }

    async fn employee(&self, tenant: Uuid, name: &str) -> Uuid {
        let mut tx = self.fixture().await;
        let id = sqlx::query_scalar(
            "insert into public.employees (tenant_id, full_name, email) values ($1, $2, $3) returning id",
        )
        .bind(tenant)
        .bind(name)
        .bind(format!("wup-{}@example.test", Uuid::new_v4().simple()))
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        id
    }

    /// A PIN session for the employee: its token.
    async fn session(&self, tenant: Uuid, employee: Uuid) -> String {
        let token = format!("wup-{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let mut tx = self.fixture().await;
        sqlx::query(
            "insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash) \
             values ($1, $2, encode(digest($3, 'sha256'), 'hex'))",
        )
        .bind(tenant)
        .bind(employee)
        .bind(&token)
        .execute(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        token
    }

    async fn worker_in(&self, tenant: Uuid, name: &str) -> Worker {
        let employee = self.employee(tenant, name).await;
        let token = self.session(tenant, employee).await;
        Worker {
            tenant,
            employee,
            token,
        }
    }

    /// A worker of a new organisation that has a manager.
    async fn worker(&self) -> (Worker, Uuid) {
        let tenant = self.tenant().await;
        let manager = self.manager(tenant).await;
        (self.worker_in(tenant, "Jamie Smith").await, manager)
    }

    /// A login with the `manager` role in the organisation.
    async fn manager(&self, tenant: Uuid) -> Uuid {
        let id = Uuid::new_v4();
        self.users.lock().unwrap().push(id);
        sqlx::query(
            "insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at) \
             values ($1, 'authenticated', 'authenticated', $2, 'x', now(), '{\"full_name\":\"WUP Manager\"}', now(), now())",
        )
        .bind(id)
        .bind(format!("wup-manager-{}@example.test", id.simple()))
        .execute(&self.admin)
        .await
        .unwrap();
        sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
            .bind(id)
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        sqlx::query("insert into public.user_roles (user_id, role) values ($1, 'manager'::app_role)")
            .bind(id)
            .execute(&self.admin)
            .await
            .unwrap();
        id
    }

    /// A qualification of the employee's, checked by `verified_by` if given.
    async fn qualification(
        &self,
        w: &Worker,
        kind: &str,
        document_url: Option<&str>,
        verified_by: Option<Uuid>,
    ) -> Uuid {
        let mut tx = self.fixture().await;
        let id = sqlx::query_scalar(
            "insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date, \
                    document_url, verified_by, verified_at) \
             values ($1, $2, $3::qualification_type_enum, current_date + 200, $4, $5, case when $5 is not null then now() end) \
             returning id",
        )
        .bind(w.tenant)
        .bind(w.employee)
        .bind(kind)
        .bind(document_url)
        .bind(verified_by)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        id
    }

    async fn run(&self, sql: &'static str, id: Uuid) {
        let mut tx = self.fixture().await;
        sqlx::query(sql).bind(id).execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
    }

    async fn send(&self, uri: &str, body: Body, length: Option<usize>) -> Answer {
        let call = app(self.state.clone()).oneshot(request(uri, body, length));
        let res = tokio::time::timeout(Duration::from_secs(60), call)
            .await
            .expect("the service answered in time")
            .unwrap();
        answer(res).await
    }

    /// Send a form whose file is held partway (`held`), and wait until the service is reading the file.
    async fn start(&self, uri: &str, texts: &[Part<'_>]) -> (tokio::task::JoinHandle<Answer>, oneshot::Sender<()>) {
        let Held { body, reading, go } = held(texts, "held.pdf");
        let call = app(self.state.clone()).oneshot(request(uri, body, None));
        let task = tokio::spawn(async move { answer(call.await.unwrap()).await });
        tokio::time::timeout(Duration::from_secs(30), reading.notified())
            .await
            .expect("the service began reading the file");
        (task, go)
    }

    async fn post(&self, uri: &str, parts: &[Part<'_>]) -> Answer {
        let body = form(parts);
        let length = body.len();
        self.send(uri, Body::from(body), Some(length)).await
    }

    /// An "Other documents" upload as the phone sends it (`documentUploadForm`).
    async fn document(&self, token: &str, kind: &str, name: &str, expiry: Option<&str>, file: Part<'_>) -> Answer {
        let mut parts = vec![
            Part::Text("session_token", token),
            Part::Text("document_type", kind),
            Part::Text("document_name", name),
        ];
        if let Some(expiry) = expiry {
            parts.push(Part::Text("expiry_date", expiry));
        }
        parts.push(file);
        self.post(DOCUMENT, &parts).await
    }

    /// A certificate upload as the phone sends it (Profile).
    async fn certificate(&self, token: &str, qualification: &str, file: Part<'_>) -> Answer {
        self.post(
            QUALIFICATION,
            &[
                Part::Text("session_token", token),
                Part::Text("qualification_id", qualification),
                file,
            ],
        )
        .await
    }

    // ---- what the database and the store hold ------------------------------------------------------------------

    /// The bucket's files of an employee: (name, version, owner, mimetype, size, the upload fingerprint).
    async fn objects(&self, bucket: &str, w: &Worker) -> Vec<(String, String, Option<Uuid>, Value)> {
        sqlx::query_as(
            "select name, version, owner, jsonb_build_object('mimetype', metadata->'mimetype', 'size', metadata->'size', \
                    'fingerprint', user_metadata->'upload_fingerprint') \
               from storage.objects where bucket_id = $1 and starts_with(name, $2) order by created_at, name",
        )
        .bind(bucket)
        .bind(format!("{}/{}/", w.tenant, w.employee))
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// A stored file put straight in (its row and its bytes), as one left from before.
    async fn seed_object(&self, bucket: &str, name: &str) {
        let version = Uuid::new_v4().to_string();
        sqlx::query(
            "insert into storage.objects (bucket_id, name, version, metadata) \
             values ($1, $2, $3, '{\"mimetype\": \"application/pdf\"}')",
        )
        .bind(bucket)
        .bind(name)
        .bind(&version)
        .execute(&self.admin)
        .await
        .unwrap();
        self.shelf
            .objects
            .lock()
            .unwrap()
            .insert(format!("/pc-test/{bucket}/{version}"), Bytes::from_static(PDF));
    }

    async fn object_exists(&self, bucket: &str, name: &str) -> bool {
        sqlx::query_scalar("select exists (select 1 from storage.objects where bucket_id = $1 and name = $2)")
            .bind(bucket)
            .bind(name)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    async fn version(&self, bucket: &str, name: &str) -> String {
        sqlx::query_scalar("select version from storage.objects where bucket_id = $1 and name = $2")
            .bind(bucket)
            .bind(name)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    fn stored(&self, bucket: &str, version: &str) -> Option<Bytes> {
        self.shelf
            .objects
            .lock()
            .unwrap()
            .get(&format!("/pc-test/{bucket}/{version}"))
            .cloned()
    }

    /// The store's keys for a bucket, once every removal under way has finished (they finish after the answer).
    async fn settled_keys(&self, bucket: &str, expected: usize) -> Vec<String> {
        let prefix = format!("/pc-test/{bucket}/");
        let mut keys = Vec::new();
        for _ in 0..100 {
            keys = self
                .shelf
                .keys()
                .into_iter()
                .filter(|k| k.starts_with(&prefix))
                .collect();
            if keys.len() == expected {
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        keys
    }

    /// The upload scan's entry for a file: its status.
    async fn scan(&self, bucket: &str, name: &str) -> Option<String> {
        sqlx::query_scalar("select scan_status::text from public.upload_scans where bucket = $1 and path = $2")
            .bind(bucket)
            .bind(name)
            .fetch_optional(&self.admin)
            .await
            .unwrap()
    }

    /// The manager's notifications: (title, message, type, link).
    async fn notifications(&self, user: Uuid) -> Vec<(String, Option<String>, String, Option<String>)> {
        sqlx::query_as(
            "select title, message, type, link from public.notifications where user_id = $1 order by created_at, id",
        )
        .bind(user)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// A qualification's file and its manager's check: (document_url, verified_by, verified).
    async fn qualification_row(&self, id: Uuid) -> (Option<String>, Option<Uuid>, bool) {
        sqlx::query_as(
            "select document_url, verified_by, verified_at is not null from public.employee_qualifications where id = $1",
        )
        .bind(id)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    /// Wait until `count` requests are queued behind the lock server process `holder` holds (behind the first in
    /// the queue, the others wait on it, so the queue is followed through). The service gives up after 5 seconds.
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
        panic!("{count} requests never queued behind the held lock");
    }

    async fn documents(&self, employee: Uuid) -> i64 {
        sqlx::query_scalar("select count(*) from public.document_compliance where employee_id = $1")
            .bind(employee)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    /// Uses already made of a worker's upload limit, `ago` (an interval) ago.
    async fn used(&self, employee: Uuid, endpoint: &str, count: i32, ago: &str) {
        sqlx::query(
            "insert into public.rate_limit_log (identifier, endpoint, hit_at) \
             select $1, $2, now() - $4::interval from generate_series(1, $3)",
        )
        .bind(employee.to_string())
        .bind(endpoint)
        .bind(count)
        .bind(ago)
        .execute(&self.admin)
        .await
        .unwrap();
    }

    /// A login (no role) for the employee: their `user_id`.
    async fn login_for(&self, w: &Worker) -> Uuid {
        let id = Uuid::new_v4();
        self.users.lock().unwrap().push(id);
        sqlx::query(
            "insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at) \
             values ($1, 'authenticated', 'authenticated', $2, 'x', now(), now(), now())",
        )
        .bind(id)
        .bind(format!("wup-worker-{}@example.test", id.simple()))
        .execute(&self.admin)
        .await
        .unwrap();
        sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
            .bind(id)
            .bind(w.tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        let mut tx = self.fixture().await;
        sqlx::query("update public.employees set user_id = $2 where id = $1")
            .bind(w.employee)
            .bind(id)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        id
    }

    /// The audit entries of the worker phone's certificate uploads for a qualification: (user, old, new).
    async fn certificate_audit(&self, qualification: Uuid) -> Vec<(Option<Uuid>, Value, Value)> {
        sqlx::query_as(
            "select user_id, old_data, new_data from public.audit_logs \
              where action = 'worker_qualification_document_uploaded' and entity_type = 'employee_qualification' \
                and entity_id = $1 order by created_at, chain_seq",
        )
        .bind(qualification)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    async fn hits(&self, employee: Uuid, endpoint: &str) -> i64 {
        sqlx::query_scalar(
            "select count(*) from public.rate_limit_log where identifier = $1 and endpoint = $2 and hit_at > now() - interval '1 day'",
        )
        .bind(employee.to_string())
        .bind(endpoint)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    /// Take away everything the test put in the development database: only its own `wup-` organisations' rows and
    /// its own `wup-` logins.
    async fn done(self) {
        let tenants = self.tenants.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        let folders: Vec<String> = tenants.iter().map(Uuid::to_string).collect();
        let mut tx = self.fixture().await;
        sqlx::query(
            "delete from public.rate_limit_log where endpoint in ('worker-mobile-upload', 'worker-mobile-upload:day') \
               and identifier in (select id::text from public.employees where tenant_id = any($1))",
        )
        .bind(&tenants)
        .execute(&mut *tx)
        .await
        .unwrap();
        for sql in [
            "delete from public.upload_scans where bucket in ('worker-documents', 'qualification-documents') \
               and split_part(path, '/', 1) = any($1)",
            "delete from storage.objects where bucket_id in ('worker-documents', 'qualification-documents') \
               and split_part(name, '/', 1) = any($1)",
        ] {
            sqlx::query(sql).bind(&folders).execute(&mut *tx).await.unwrap();
        }
        for sql in [
            "delete from public.notifications where tenant_id = any($1)",
            "delete from public.audit_logs where tenant_id = any($1)",
            "delete from public.document_compliance where tenant_id = any($1)",
            "delete from public.employee_qualifications where tenant_id = any($1)",
            "delete from public.worker_mobile_sessions where tenant_id = any($1)",
            "delete from public.employees where tenant_id = any($1)",
            "delete from public.tenants where id = any($1) and slug like 'wup-%'",
        ] {
            sqlx::query(sql).bind(&tenants).execute(&mut *tx).await.unwrap();
        }
        for sql in [
            "delete from public.user_roles where user_id = any($1)",
            "delete from public.profiles where id = any($1)",
            "delete from auth.sessions where user_id = any($1)",
            "delete from auth.users where id = any($1) and email like 'wup-%'",
        ] {
            sqlx::query(sql).bind(&users).execute(&mut *tx).await.unwrap();
        }
        tx.commit().await.unwrap();
    }
}

fn pdf_file(name: &str) -> Part<'_> {
    Part::File(name, "application/pdf", PDF)
}

/// The text fields of an "Other documents" upload of a visa.
fn document_texts(token: &str) -> [Part<'_>; 3] {
    [
        Part::Text("session_token", token),
        Part::Text("document_type", "visa"),
        Part::Text("document_name", "Visa"),
    ]
}

// ---- worker-mobile-document-upload -------------------------------------------------------------------------------

#[tokio::test]
async fn a_document_is_filed_for_the_manager_to_check() {
    let w = world().await;
    let (me, manager) = w.worker().await;
    let (status, body) = w
        .document(
            &me.token,
            "car_insurance",
            "  Car insurance 2026–27 ",
            Some("2027-03-01"),
            pdf_file("Car insurance (AAMI).pdf"),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let id = Uuid::parse_str(body["id"].as_str().unwrap()).unwrap();
    assert_eq!(
        body,
        json!({ "ok": true, "id": id, "expiry_date": "2027-03-01", "issued_date": null, "ai_read": null })
    );

    // the record, as worker_mobile_add_document writes it
    let (row, path): (Value, String) = sqlx::query_as(
        "select jsonb_build_object('tenant_id', tenant_id, 'employee_id', employee_id, 'document_type', document_type, \
                'document_name', document_name, 'status', status, 'file_bucket', file_bucket, 'source', source, \
                'file_type', file_type, 'file_size', file_size, 'ai_read', ai_read, 'blocks_shifts', blocks_shifts, \
                'issued_date', issued_date, 'expiry_date', expiry_date), file_path \
           from public.document_compliance where id = $1",
    )
    .bind(id)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        row,
        json!({
            "tenant_id": me.tenant, "employee_id": me.employee, "document_type": "car_insurance",
            "document_name": "Car insurance 2026–27", "status": "pending_review", "file_bucket": "worker-documents",
            "source": "worker_mobile", "file_type": "application/pdf", "file_size": PDF.len(), "ai_read": null,
            "blocks_shifts": false, "issued_date": null, "expiry_date": "2027-03-01",
        })
    );
    // the worker's own folder, the time, the name made plain, the checked type's extension
    let folder = format!("{}/{}/worker-uploads/", me.tenant, me.employee);
    let stamp = path
        .strip_prefix(&folder)
        .unwrap()
        .strip_suffix("-Car_insurance_AAMI.pdf")
        .unwrap();
    assert!(stamp.len() == 13 && stamp.bytes().all(|b| b.is_ascii_digit()), "{path}");

    // the file: its row (no owner: the service stored it), its bytes, and its scan entry
    let objects = w.objects("worker-documents", &me).await;
    assert_eq!(objects.len(), 1);
    let (name, version, owner, meta) = &objects[0];
    assert_eq!((name.as_str(), *owner), (path.as_str(), None));
    assert_eq!(meta["mimetype"], json!("application/pdf"));
    assert_eq!(meta["size"], json!(PDF.len()));
    assert_eq!(meta["fingerprint"].as_str().map(str::len), Some(64));
    assert_eq!(w.stored("worker-documents", version).as_deref(), Some(PDF));
    assert_eq!(w.scan("worker-documents", &path).await.as_deref(), Some("pending"));

    // the audit entry and the managers' notification come from the database function
    let audit: Vec<(String, Value)> =
        sqlx::query_as("select action, new_data from public.audit_logs where tenant_id = $1 and entity_id = $2")
            .bind(me.tenant)
            .bind(id)
            .fetch_all(&w.admin)
            .await
            .unwrap();
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].0, "worker_document_uploaded");
    assert_eq!(audit[0].1["ai_read"], json!(false));
    assert_eq!(
        w.notifications(manager).await,
        vec![(
            "Document uploaded".to_string(),
            Some(
                "Jamie Smith uploaded Car insurance 2026–27 (expires 01 Mar 2027) — check it and tick it off."
                    .to_string()
            ),
            "info".to_string(),
            Some(format!("/hr/employees/{}?tab=documents", me.employee)),
        )]
    );

    // with no file name, the document's own name; a photo is stored as what its bytes are
    let (status, body) = w
        .document(
            &me.token,
            "drivers_licence",
            "Driver's licence",
            None,
            Part::File("", "image/jpeg", JPG),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["expiry_date"], Value::Null);
    let path: String = sqlx::query_scalar("select file_path from public.document_compliance where id = $1")
        .bind(Uuid::parse_str(body["id"].as_str().unwrap()).unwrap())
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert!(path.ends_with("-Driver_s_licence.jpg"), "{path}");
    assert_eq!(w.scan("worker-documents", &path).await.as_deref(), Some("pending"));
    w.done().await;
}

#[tokio::test]
async fn the_text_fields_are_checked_as_the_edge_function_checked_them() {
    let w = world().await;
    let (me, _) = w.worker().await;
    let t = me.token.as_str();
    for (kind, name, expiry, error) in [
        ("", "Visa", None, "Choose what kind of document this is."),
        ("police_check", "Visa", None, "Choose what kind of document this is."),
        ("visa", " V ", None, "Give the document a name (2–120 characters)."),
        (
            "visa",
            &"v".repeat(121),
            None,
            "Give the document a name (2–120 characters).",
        ),
        ("visa", "Visa", Some("01/03/2027"), "Dates must be YYYY-MM-DD."),
        // the right shape, but no such day: refused before the file is stored
        ("visa", "Visa", Some("2027-02-30"), "Dates must be YYYY-MM-DD."),
    ] {
        let answer = w.document(t, kind, name, expiry, pdf_file("v.pdf")).await;
        assert_eq!(
            answer,
            (StatusCode::BAD_REQUEST, refused(error)),
            "{kind} {name} {expiry:?}"
        );
    }
    // 120 characters as the browser counts them (UTF-16 units): two-unit characters count twice
    let answer = w.document(t, "visa", &"😀".repeat(61), None, pdf_file("v.pdf")).await;
    assert_eq!(
        answer,
        (
            StatusCode::BAD_REQUEST,
            refused("Give the document a name (2–120 characters).")
        )
    );
    // no file
    let answer = w
        .post(
            DOCUMENT,
            &[
                Part::Text("session_token", t),
                Part::Text("document_type", "visa"),
                Part::Text("document_name", "Visa"),
            ],
        )
        .await;
    assert_eq!(answer, (StatusCode::BAD_REQUEST, refused("Choose a file to upload.")));
    // not a form
    let answer = w.send(DOCUMENT, Body::from("{}"), None).await;
    assert_eq!(answer.0, StatusCode::BAD_REQUEST);
    // a text field longer than any the phone sends (4 KB) is not read, though it is within what is taken in before
    // the session is checked
    let long = "a".repeat(5000);
    let answer = w.document(t, "visa", &long, None, pdf_file("v.pdf")).await;
    assert_eq!(answer, (StatusCode::BAD_REQUEST, refused("Invalid form data")));
    let answer = w.document(t, &long, "Visa", None, pdf_file("v.pdf")).await;
    assert_eq!(answer, (StatusCode::BAD_REQUEST, refused("Invalid form data")));
    // a field sent twice: its first value is the one read (FormData.get)
    let answer = w
        .post(
            DOCUMENT,
            &[
                Part::Text("session_token", "wup-not-a-session"),
                Part::Text("session_token", t),
                Part::Text("document_type", "visa"),
                Part::Text("document_name", "Visa"),
                pdf_file("v.pdf"),
            ],
        )
        .await;
    assert_eq!(answer, (StatusCode::UNAUTHORIZED, refused(SESSION_ENDED)));
    // every refusal so far came before the file was read: nothing stored, nothing counted
    assert_eq!(w.shelf.count("PUT"), 0);
    assert!(w.objects("worker-documents", &me).await.is_empty());
    assert_eq!(w.hits(me.employee, "worker-mobile-upload").await, 0);
    assert_eq!(w.hits(me.employee, "worker-mobile-upload:day").await, 0);
    // a date the database refuses (more than ten years past): its refusal, in the module's words, and nothing kept
    let answer = w
        .document(t, "visa", "Visa", Some("2001-01-01"), pdf_file("v.pdf"))
        .await;
    assert_eq!(
        answer,
        (StatusCode::BAD_REQUEST, refused("That expiry date doesn't look right."))
    );
    assert_eq!(w.documents(me.employee).await, 0);
    assert!(w.objects("worker-documents", &me).await.is_empty());
    assert!(w.settled_keys("worker-documents", 0).await.is_empty());
    w.done().await;
}

/// A session that is missing, unknown, ended, or of a former worker: refused once the file's part has begun, with
/// the file not taken in (the body never ends, so an answer at all shows it was not waited for), nothing stored and
/// nothing counted.
#[tokio::test]
async fn a_document_without_a_live_session_is_refused_before_the_file_is_read() {
    let w = world().await;
    let (me, _) = w.worker().await;
    let revoked = w.worker_in(me.tenant, "Revoked Session").await;
    w.run(
        "update public.worker_mobile_sessions set revoked_at = now() where employee_id = $1",
        revoked.employee,
    )
    .await;
    let expired = w.worker_in(me.tenant, "Expired Session").await;
    w.run(
        "update public.worker_mobile_sessions set expires_at = now() - interval '1 minute' where employee_id = $1",
        expired.employee,
    )
    .await;
    let former = w.worker_in(me.tenant, "Former Worker").await;
    w.run(
        "update public.employees set is_active = false where id = $1",
        former.employee,
    )
    .await;
    let deleted = w.worker_in(me.tenant, "Deleted Worker").await;
    w.run(
        "update public.employees set deleted_at = now() where id = $1",
        deleted.employee,
    )
    .await;

    let tokens = [
        None,
        Some("wup-not-a-session".to_string()),
        Some("x".repeat(300)),
        Some(revoked.token.clone()),
        Some(expired.token.clone()),
        Some(former.token.clone()),
        Some(deleted.token.clone()),
    ];
    for token in &tokens {
        let mut parts = Vec::new();
        if let Some(token) = token {
            parts.push(Part::Text("session_token", token));
        }
        parts.push(Part::Text("document_type", "drivers_licence"));
        parts.push(Part::Text("document_name", "Licence"));
        parts.push(Part::File("licence.pdf", "application/pdf", b"%PDF-1.7\n"));
        let pulled = Arc::new(AtomicUsize::new(0));
        let answer = w.send(DOCUMENT, endless(&parts, pulled.clone()), None).await;
        assert_eq!(answer, (StatusCode::UNAUTHORIZED, refused(SESSION_ENDED)), "{token:?}");
        // at most what came before the file and one piece of it
        let taken = pulled.load(Ordering::SeqCst);
        assert!(taken <= 2 * CHUNK.len(), "{token:?}: {taken}");
    }
    // a token sent after the file is not read
    let answer = w
        .post(
            DOCUMENT,
            &[
                Part::Text("document_type", "visa"),
                Part::Text("document_name", "Visa"),
                pdf_file("visa.pdf"),
                Part::Text("session_token", &me.token),
            ],
        )
        .await;
    assert_eq!(answer, (StatusCode::UNAUTHORIZED, refused(SESSION_ENDED)));
    for worker in [&me, &revoked, &expired, &former, &deleted] {
        assert_eq!(w.hits(worker.employee, "worker-mobile-upload").await, 0);
    }
    assert_eq!(w.settled_keys("worker-documents", 0).await.len(), 0);
    assert_eq!(w.shelf.count("PUT"), 0);
    w.done().await;
}

#[tokio::test]
async fn an_oversized_file_is_refused_while_it_is_still_arriving() {
    let w = world().await;
    let (me, _) = w.worker().await;
    let qualification = w.qualification(&me, "first_aid", None, None).await.to_string();

    // a file that never ends, arriving a piece at a time: refused once it passes 10 MB, not at the request's limit,
    // without waiting for the rest
    for (uri, parts, error) in [
        (
            DOCUMENT,
            vec![
                Part::Text("session_token", me.token.as_str()),
                Part::Text("document_type", "visa"),
                Part::Text("document_name", "Visa"),
                Part::File("visa.pdf", "application/pdf", b"%PDF-1.7\n"),
            ],
            "File too large — max 10 MB.",
        ),
        (
            QUALIFICATION,
            vec![
                Part::Text("session_token", me.token.as_str()),
                Part::Text("qualification_id", qualification.as_str()),
                Part::File("first aid.pdf", "application/pdf", b"%PDF-1.7\n"),
            ],
            "File too large (max 10MB)",
        ),
    ] {
        let pulled = Arc::new(AtomicUsize::new(0));
        let answer = w.send(uri, trickle(&parts, pulled.clone()), None).await;
        assert_eq!(answer, (StatusCode::BAD_REQUEST, refused(error)), "{uri}");
        let taken = pulled.load(Ordering::SeqCst);
        assert!(
            taken > MAX_FILE && taken <= MAX_FILE + 2 * PIECE.len(),
            "{uri}: {taken}"
        );
        // sent as fast as it is read: still never more than the request's limit taken in
        let pulled = Arc::new(AtomicUsize::new(0));
        let answer = w.send(uri, endless(&parts, pulled.clone()), None).await;
        assert_eq!(answer, (StatusCode::BAD_REQUEST, refused(error)), "{uri}");
        let taken = pulled.load(Ordering::SeqCst);
        assert!(
            taken > MAX_FILE && taken <= MAX_FILE + 64 * 1024 + CHUNK.len(),
            "{uri}: {taken}"
        );

        // a stated length over the limit: refused before anything is read
        let pulled = Arc::new(AtomicUsize::new(0));
        let answer = w
            .send(uri, endless(&parts, pulled.clone()), Some(MAX_FILE + 65 * 1024))
            .await;
        assert_eq!(answer, (StatusCode::BAD_REQUEST, refused(error)), "{uri}");
        assert_eq!(pulled.load(Ordering::SeqCst), 0, "{uri}");
    }
    // exactly 10 MB is taken
    let mut big = PDF.to_vec();
    big.resize(MAX_FILE, b' ');
    let (status, body) = w
        .document(
            &me.token,
            "visa",
            "Visa",
            None,
            Part::File("visa.pdf", "application/pdf", &big),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(w.settled_keys("worker-documents", 1).await.len(), 1);
    assert_eq!(w.settled_keys("qualification-documents", 0).await.len(), 0);
    w.done().await;
}

#[tokio::test]
async fn a_file_of_a_type_not_taken_or_not_what_it_says_is_refused() {
    let w = world().await;
    let (me, _) = w.worker().await;
    let qualification = w.qualification(&me, "cpr", None, None).await.to_string();
    let t = me.token.as_str();
    let q = qualification.as_str();
    // (file name, declared type, bytes, the document upload's refusal, the certificate upload's)
    let files: [(&str, &str, &[u8], &str, &str); 11] = [
        // "Other documents" take no iPhone photos (their bucket does not); a certificate does, if its bytes are one
        ("IMG_0001.HEIC", "image/heic", PNG, WRONG_TYPE, NOT_WHAT_IT_SAYS),
        (
            "IMG_0001.HEIF",
            "image/heif",
            b"\0\0\0\x18ftypheic",
            WRONG_TYPE,
            NOT_WHAT_IT_SAYS,
        ),
        ("page.html", "text/html", b"<html>", WRONG_TYPE, TYPE_NOT_ALLOWED),
        ("x.pdf", "", b"%PDF-1.7", WRONG_TYPE, TYPE_NOT_ALLOWED),
        ("a.gif", "image/gif", GIF, WRONG_TYPE, TYPE_NOT_ALLOWED),
        ("a.jpg", "image/jpg", JPG, WRONG_TYPE, TYPE_NOT_ALLOWED),
        // renamed: the bytes are not what the declared type says
        (
            "licence.pdf",
            "application/pdf",
            PNG,
            NOT_WHAT_IT_SAYS,
            NOT_WHAT_IT_SAYS,
        ),
        ("licence.png", "image/png", JPG, NOT_WHAT_IT_SAYS, NOT_WHAT_IT_SAYS),
        (
            "licence.jpg",
            "image/jpeg",
            b"<svg onload=alert(1)>",
            NOT_WHAT_IT_SAYS,
            NOT_WHAT_IT_SAYS,
        ),
        (
            "photo.heic",
            "image/heic",
            b"%PDF-1.7 ftypheic....",
            WRONG_TYPE,
            NOT_WHAT_IT_SAYS,
        ),
        (
            "empty.pdf",
            "application/pdf",
            b"",
            "That file is empty.",
            "That file is empty.",
        ),
    ];
    for (name, kind, bytes, document_error, certificate_error) in files {
        let answer = w.document(t, "visa", "Visa", None, Part::File(name, kind, bytes)).await;
        assert_eq!(
            answer,
            (StatusCode::BAD_REQUEST, refused(document_error)),
            "document: {name}"
        );
        let answer = w.certificate(t, q, Part::File(name, kind, bytes)).await;
        assert_eq!(
            answer,
            (StatusCode::BAD_REQUEST, refused(certificate_error)),
            "certificate: {name}"
        );
    }
    // a type not taken is refused before the qualification's session is even checked, as the edge function did
    let answer = w
        .certificate("wup-not-a-session", q, Part::File("a.gif", "image/gif", GIF))
        .await;
    assert_eq!(answer, (StatusCode::BAD_REQUEST, refused(TYPE_NOT_ALLOWED)));
    assert_eq!(w.shelf.count("PUT"), 0);
    assert_eq!(w.documents(me.employee).await, 0);
    assert_eq!(w.qualification_row(Uuid::parse_str(q).unwrap()).await.0, None);

    // an iPhone photo is taken for a certificate, checked by its bytes and stored as what it is
    for (name, kind, extension) in [
        ("IMG_0042.HEIC", "image/heic", "heic"),
        ("IMG_0043.HEIF", "image/heif", "heif"),
    ] {
        let (status, body) = w.certificate(t, q, Part::File(name, kind, HEIC)).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let path = body["document_url"].as_str().unwrap().to_string();
        let stem = name.split('.').next().unwrap();
        assert!(path.ends_with(&format!("-{stem}.{extension}")), "{path}");
        assert_eq!(
            w.qualification_row(Uuid::parse_str(q).unwrap()).await.0,
            Some(path.clone())
        );
        let objects = w.objects("qualification-documents", &me).await;
        assert_eq!(objects.len(), 1, "the one it replaced is removed");
        assert_eq!(
            (objects[0].0.as_str(), &objects[0].3["mimetype"]),
            (path.as_str(), &json!(kind))
        );
        assert_eq!(
            w.stored("qualification-documents", &objects[0].1).as_deref(),
            Some(HEIC)
        );
    }
    w.done().await;
}

/// The phone gives up after 120 seconds and says the document was not filed; the worker tries again. The retry is
/// answered with the filing already made, and its copy of the file is not kept.
#[tokio::test]
async fn a_retried_document_is_filed_once() {
    let w = world().await;
    let (me, manager) = w.worker().await;
    let first = w
        .document(&me.token, "visa", "Visa", Some("2028-06-30"), pdf_file("visa.pdf"))
        .await;
    assert_eq!(first.0, StatusCode::OK, "{}", first.1);
    let again = w
        .document(&me.token, "visa", "Visa", Some("2028-06-30"), pdf_file("visa.pdf"))
        .await;
    assert_eq!(again, first);
    assert_eq!(w.documents(me.employee).await, 1);
    assert_eq!(w.objects("worker-documents", &me).await.len(), 1);
    assert_eq!(w.settled_keys("worker-documents", 1).await.len(), 1);
    assert_eq!(w.notifications(manager).await.len(), 1);

    // two at the same moment: one files, the other waits for it and is answered with it. They are held at the
    // worker's filing lock until both are there, so that they are filed at the same moment.
    let pdf2 = b"%PDF-1.4 another document";
    let mut holder = w.admin.begin().await.unwrap();
    let holder_pid: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&mut *holder)
        .await
        .unwrap();
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("worker-mobile-document-upload|{}", me.employee))
        .execute(&mut *holder)
        .await
        .unwrap();
    let release = async {
        w.wait_for_waiters(holder_pid, 2).await;
        holder.rollback().await.unwrap();
    };
    let (a, b, ()) = tokio::join!(
        w.document(
            &me.token,
            "car_insurance",
            "Car",
            None,
            Part::File("a.pdf", "application/pdf", pdf2)
        ),
        w.document(
            &me.token,
            "car_insurance",
            "Car",
            None,
            Part::File("b.pdf", "application/pdf", pdf2)
        ),
        release,
    );
    assert_eq!(a.0, StatusCode::OK, "{}", a.1);
    assert_eq!(a, b);
    assert_eq!(w.documents(me.employee).await, 2);
    assert_eq!(w.objects("worker-documents", &me).await.len(), 2);
    assert_eq!(w.settled_keys("worker-documents", 2).await.len(), 2);

    // anything different is a filing of its own: the file, the name, the dates
    for (name, expiry, bytes) in [
        ("Visa", Some("2028-06-30"), b"%PDF-1.7 renewed".as_slice()),
        ("Visa (renewed)", Some("2028-06-30"), PDF),
        ("Visa", Some("2029-06-30"), PDF),
        ("Visa", None, PDF),
    ] {
        let answer = w
            .document(
                &me.token,
                "visa",
                name,
                expiry,
                Part::File("visa.pdf", "application/pdf", bytes),
            )
            .await;
        assert_eq!(answer.0, StatusCode::OK, "{}", answer.1);
        assert_ne!(answer.1["id"], first.1["id"]);
    }
    assert_eq!(w.documents(me.employee).await, 6);
    // once a manager has dealt with it, the same file again is a new filing
    w.run(
        "update public.document_compliance set status = 'valid' where id = $1",
        Uuid::parse_str(first.1["id"].as_str().unwrap()).unwrap(),
    )
    .await;
    let after = w
        .document(&me.token, "visa", "Visa", Some("2028-06-30"), pdf_file("visa.pdf"))
        .await;
    assert_eq!(after.0, StatusCode::OK);
    assert_ne!(after.1["id"], first.1["id"]);
    assert_eq!(w.documents(me.employee).await, 7);
    // and a filing still waiting, but made more than 24 hours ago, is not what a retry repeats
    assert_eq!(
        w.document(&me.token, "visa", "Visa", Some("2028-06-30"), pdf_file("visa.pdf"))
            .await,
        after
    );
    w.run(
        "update public.document_compliance set created_at = now() - interval '25 hours' where id = $1",
        Uuid::parse_str(after.1["id"].as_str().unwrap()).unwrap(),
    )
    .await;
    let later = w
        .document(&me.token, "visa", "Visa", Some("2028-06-30"), pdf_file("visa.pdf"))
        .await;
    assert_eq!(later.0, StatusCode::OK, "{}", later.1);
    assert_ne!(later.1["id"], after.1["id"]);
    assert_eq!(w.documents(me.employee).await, 8);
    w.done().await;
}

/// A failure that is not a refusal (here the database gives up waiting for a lock) is 500 in plain words, and
/// nothing is kept: no record, no storage row, no bytes.
#[tokio::test]
async fn a_document_that_cannot_be_recorded_is_a_failure_and_leaves_nothing() {
    let w = world().await;
    let (me, _) = w.worker().await;
    // another filing of the worker's holds their lock for longer than the service waits
    let mut holder = w.admin.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("worker-mobile-document-upload|{}", me.employee))
        .execute(&mut *holder)
        .await
        .unwrap();
    let answer = w.document(&me.token, "visa", "Visa", None, pdf_file("visa.pdf")).await;
    holder.rollback().await.unwrap();
    assert_eq!(
        answer,
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            refused("Couldn't file the document — try again.")
        )
    );
    assert_eq!(w.documents(me.employee).await, 0);
    assert!(w.objects("worker-documents", &me).await.is_empty());
    assert!(w.settled_keys("worker-documents", 0).await.is_empty());
    assert_eq!(w.shelf.count("PUT"), 1);

    // the database function itself fails (its record cannot be written while the organisation's row is held):
    // the same, not a refusal
    let mut holder = w.admin.begin().await.unwrap();
    sqlx::query("select 1 from public.tenants where id = $1 for update")
        .bind(me.tenant)
        .execute(&mut *holder)
        .await
        .unwrap();
    let answer = w.document(&me.token, "visa", "Visa", None, pdf_file("visa.pdf")).await;
    holder.rollback().await.unwrap();
    assert_eq!(
        answer,
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            refused("Couldn't file the document — try again.")
        )
    );
    assert_eq!(w.documents(me.employee).await, 0);
    assert!(w.objects("worker-documents", &me).await.is_empty());
    assert!(w.settled_keys("worker-documents", 0).await.is_empty());
    assert_eq!(w.shelf.count("PUT"), 2);
    w.done().await;
}

// ---- worker-mobile-qualification-upload --------------------------------------------------------------------------

#[tokio::test]
async fn a_new_certificate_replaces_the_old_clears_the_check_and_tells_the_managers() {
    let w = world().await;
    let (me, manager) = w.worker().await;
    let worker_login = w.login_for(&me).await;
    let q = w.qualification(&me, "first_aid", None, Some(manager)).await;
    assert_eq!(w.qualification_row(q).await, (None, Some(manager), true));
    // read by AI under Supabase, from a file before this one
    let old_read = json!({ "document": "First aid", "number": "123", "expiry_date": "2028-01-01" });
    let mut tx = w.fixture().await;
    sqlx::query("update public.employee_qualifications set ai_read = $2, ai_read_at = now() where id = $1")
        .bind(q)
        .bind(&old_read)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let admin = &w.admin;
    let ai = |q: Uuid| async move {
        sqlx::query_as::<_, (Option<Value>, bool)>(
            "select ai_read, ai_read_at is not null from public.employee_qualifications where id = $1",
        )
        .bind(q)
        .fetch_one(admin)
        .await
        .unwrap()
    };
    assert_eq!(ai(q).await, (Some(old_read.clone()), true));

    let (status, body) = w
        .certificate(&me.token, &q.to_string(), pdf_file("First Aid 2026.pdf"))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let first = body["document_url"].as_str().unwrap().to_string();
    assert_eq!(body, json!({ "ok": true, "document_url": first, "ai_read": null }));
    let folder = format!("{}/{}/{q}/", me.tenant, me.employee);
    let stamp = first
        .strip_prefix(&folder)
        .unwrap()
        .strip_suffix("-First_Aid_2026.pdf")
        .unwrap();
    assert!(
        stamp.len() == 13 && stamp.bytes().all(|b| b.is_ascii_digit()),
        "{first}"
    );
    // a manager had ticked it off (with no file): the check was not of this file, so it is cleared, and the managers
    // are told so; there was no file before, so this is not "a new" one
    assert_eq!(w.qualification_row(q).await, (Some(first.clone()), None, false));
    let told = |message: &str| {
        (
            "Certificate uploaded".to_string(),
            Some(message.to_string()),
            "info".to_string(),
            Some(format!("/hr/employees/{}", me.employee)),
        )
    };
    let cleared = told("Jamie Smith uploaded a first aid — its check was cleared; tick it off when checked.");
    assert_eq!(w.notifications(manager).await, vec![cleared.clone()]);
    let first_version = w.version("qualification-documents", &first).await;
    assert_eq!(
        w.stored("qualification-documents", &first_version).as_deref(),
        Some(PDF)
    );
    assert_eq!(
        w.scan("qualification-documents", &first).await.as_deref(),
        Some("pending")
    );
    // the AI read of the file it replaced goes with it: no "Tick off" beside the old file's expiry and number
    assert_eq!(ai(q).await, (None, false));
    // the audit entry: who, what the qualification was (its check and AI read), and what it now names
    let audit = w.certificate_audit(q).await;
    assert_eq!(audit.len(), 1);
    let (user, old, new) = &audit[0];
    assert_eq!(*user, Some(worker_login));
    assert_eq!(old["document_url"], Value::Null);
    assert_eq!(old["verified_by"], json!(manager));
    assert!(old["verified_at"].is_string(), "{old}");
    assert_eq!(old["ai_read"], old_read);
    assert!(old["ai_read_at"].is_string(), "{old}");
    assert_eq!(
        *new,
        json!({
            "document_url": first, "file_type": "application/pdf", "file_size": PDF.len(),
            "verification_cleared": true, "ai_read_cleared": true, "via": "worker_mobile",
        })
    );

    // a certificate no manager has checked since; the scanner finds something in that file; the worker uploads a
    // renewal (a photo)
    assert_eq!(w.qualification_row(q).await, (Some(first.clone()), None, false));
    sqlx::query(
        "update public.upload_scans set scan_status = 'infected', scan_engine = 'clamav', \
                scan_detail = 'Win.Test.EICAR_HDB-1', scanned_at = now() \
          where bucket = 'qualification-documents' and path = $1",
    )
    .bind(&first)
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, body) = w
        .certificate(&me.token, &q.to_string(), Part::File("IMG_0042.JPG", "image/jpeg", JPG))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let second = body["document_url"].as_str().unwrap().to_string();
    assert!(
        second.starts_with(&folder) && second.ends_with("-IMG_0042.jpg"),
        "{second}"
    );
    // still unchecked; the managers are told of a new file (there was one before), with no check to clear, and to
    // tick it off, as worker_mobile_set_qualification_ai_read words it
    assert_eq!(w.qualification_row(q).await, (Some(second.clone()), None, false));
    assert_eq!(
        w.notifications(manager).await,
        vec![
            cleared,
            told("Jamie Smith uploaded a new first aid — tick it off when checked.")
        ]
    );
    // the previous file is gone, its row and its bytes; what the scanner found in it stays on record
    assert!(!w.object_exists("qualification-documents", &first).await);
    let verdict: (String, Option<String>, Option<String>) = sqlx::query_as(
        "select scan_status::text, scan_engine, scan_detail from public.upload_scans \
          where bucket = 'qualification-documents' and path = $1",
    )
    .bind(&first)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        verdict,
        (
            "infected".to_string(),
            Some("clamav".to_string()),
            Some("Win.Test.EICAR_HDB-1".to_string())
        )
    );
    let keys = w.settled_keys("qualification-documents", 1).await;
    let second_version = w.version("qualification-documents", &second).await;
    assert_eq!(keys, vec![format!("/pc-test/qualification-documents/{second_version}")]);
    assert_eq!(
        w.scan("qualification-documents", &second).await.as_deref(),
        Some("pending")
    );
    let audit = w.certificate_audit(q).await;
    assert_eq!(audit.len(), 2);
    let (_, old, new) = &audit[1];
    assert_eq!(
        (&old["document_url"], &old["verified_by"], &old["ai_read"]),
        (&json!(first), &Value::Null, &Value::Null)
    );
    assert_eq!(
        (
            &new["document_url"],
            &new["file_type"],
            &new["verification_cleared"],
            &new["ai_read_cleared"]
        ),
        (&json!(second), &json!("image/jpeg"), &json!(false), &json!(false))
    );
    // no AI read on this stack: none is written
    assert_eq!(ai(q).await, (None, false));
    w.done().await;
}

/// The update cannot be made (another writer holds the row longer than the service waits): the row keeps its file
/// and its manager's check, the previous file stays, the new one is not kept, and no manager is told. Tried again, it
/// is filed: a new file, and the check cleared.
#[tokio::test]
async fn a_failed_replacement_keeps_the_old_file_and_the_row() {
    let w = world().await;
    let (me, manager) = w.worker().await;
    let q = w.qualification(&me, "police_check", None, None).await;
    let (status, body) = w.certificate(&me.token, &q.to_string(), pdf_file("police.pdf")).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let kept = body["document_url"].as_str().unwrap().to_string();
    let told = |message: &str| {
        (
            "Certificate uploaded".to_string(),
            Some(message.to_string()),
            "info".to_string(),
            Some(format!("/hr/employees/{}", me.employee)),
        )
    };
    // no file before and no check: the first file, to be ticked off
    let first = told("Jamie Smith uploaded a police check — tick it off when checked.");
    assert_eq!(w.notifications(manager).await, vec![first.clone()]);
    sqlx::query("update public.employee_qualifications set verified_by = $2, verified_at = now() where id = $1")
        .bind(q)
        .bind(manager)
        .execute(&w.admin)
        .await
        .unwrap();
    let before = w.qualification_row(q).await;
    let told_before = w.notifications(manager).await.len();

    let mut holder = w.admin.begin().await.unwrap();
    sqlx::query("select 1 from public.employee_qualifications where id = $1 for update")
        .bind(q)
        .execute(&mut *holder)
        .await
        .unwrap();
    let answer = w
        .certificate(&me.token, &q.to_string(), pdf_file("police 2027.pdf"))
        .await;
    holder.rollback().await.unwrap();
    assert_eq!(answer, (StatusCode::INTERNAL_SERVER_ERROR, refused("Upload failed")));

    assert_eq!(w.qualification_row(q).await, before);
    assert_eq!(before, (Some(kept.clone()), Some(manager), true));
    assert_eq!(w.notifications(manager).await.len(), told_before);
    assert_eq!(w.certificate_audit(q).await.len(), 1, "only the first upload's");
    assert!(w.object_exists("qualification-documents", &kept).await);
    let version = w.version("qualification-documents", &kept).await;
    assert_eq!(w.stored("qualification-documents", &version).as_deref(), Some(PDF));
    assert_eq!(w.objects("qualification-documents", &me).await.len(), 1);
    assert_eq!(w.settled_keys("qualification-documents", 1).await.len(), 1);

    // tried again: a file was there before and a manager had ticked it off, so the managers are told of a new file
    // whose check was cleared
    let (status, body) = w
        .certificate(&me.token, &q.to_string(), pdf_file("police 2027.pdf"))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let renewed = body["document_url"].as_str().unwrap().to_string();
    assert_eq!(w.qualification_row(q).await, (Some(renewed), None, false));
    assert_eq!(
        w.notifications(manager).await,
        vec![
            first,
            told("Jamie Smith uploaded a new police check — its check was cleared; tick it off when checked.")
        ]
    );
    let audit = w.certificate_audit(q).await;
    assert_eq!(audit.len(), 2);
    assert_eq!(
        (&audit[1].1["document_url"], &audit[1].2["verification_cleared"]),
        (&json!(kept), &json!(true))
    );
    assert!(!w.object_exists("qualification-documents", &kept).await);
    w.done().await;
}

/// A qualification whose `document_url` is '' (an empty name, as a hand-made or legacy write can leave it) had no file:
/// its first certificate is "a" certificate, not "a new" one, and nothing is taken out for the empty name.
#[tokio::test]
async fn an_empty_file_name_before_counts_as_no_file() {
    let w = world().await;
    let (me, manager) = w.worker().await;
    let q = w.qualification(&me, "first_aid", Some(""), None).await;
    let (status, body) = w
        .certificate(&me.token, &q.to_string(), pdf_file("first aid.pdf"))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let path = body["document_url"].as_str().unwrap().to_string();
    assert_eq!(w.qualification_row(q).await, (Some(path.clone()), None, false));
    assert_eq!(
        w.notifications(manager).await,
        vec![(
            "Certificate uploaded".to_string(),
            Some("Jamie Smith uploaded a first aid — tick it off when checked.".to_string()),
            "info".to_string(),
            Some(format!("/hr/employees/{}", me.employee)),
        )]
    );
    let audit = w.certificate_audit(q).await;
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0].1["document_url"], json!(""));
    // the new file is the only one, and it stays
    assert_eq!(w.settled_keys("qualification-documents", 1).await.len(), 1);
    assert!(w.object_exists("qualification-documents", &path).await);
    w.done().await;
}

/// A connection of its own (not from a pool), for a test that holds a row lock in one session while another waits.
async fn session_of_its_own() -> sqlx::PgConnection {
    use sqlx::Connection;
    let url = std::env::var("ADMIN_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://postgres:postgres@127.0.0.1:55432/postgres".into());
    sqlx::PgConnection::connect(&url).await.unwrap()
}

/// Run `sql` (one statement, binding `id` and `text`) as a signed-in login, in a transaction of its own on a connection
/// of its own; answer the database's refusal, if any.
async fn as_login(user: Uuid, sql: &'static str, id: Uuid, text: String) -> Result<(), String> {
    let mut conn = session_of_its_own().await;
    let mut tx = sqlx::Connection::begin(&mut conn).await.unwrap();
    sqlx::query("select set_config('request.jwt.claims', $1, true), set_config('role', 'authenticated', true)")
        .bind(json!({ "sub": user, "role": "authenticated" }).to_string())
        .execute(&mut *tx)
        .await
        .unwrap();
    let ran = sqlx::query(sql).bind(id).bind(text).execute(&mut *tx).await;
    match ran {
        Ok(_) => {
            tx.commit().await.unwrap();
            Ok(())
        }
        Err(e) => Err(e
            .as_database_error()
            .map_or_else(|| e.to_string(), |d| d.message().to_string())),
    }
}

/// A manager's tick (verify_employee_qualification) and a new certificate at the same moment: the tick holds the row
/// against the upload, and an upload that holds it first is waited for, after which the tick sees the new file and is
/// refused ('certificate_changed'), ticking nothing. Without the tick's lock it read the file as it was before the
/// upload committed, then waited on the upload's lock at its own update and ticked the new file, unseen.
#[tokio::test]
async fn a_tick_waits_for_an_upload_holding_the_row_and_is_then_refused() {
    let w = world().await;
    let (me, manager) = w.worker().await;
    let seen = format!("{}/{}/{}/1-police.pdf", me.tenant, me.employee, Uuid::new_v4());
    let q = w.qualification(&me, "police_check", Some(&seen), None).await;
    let newer = format!("{}/{}/{q}/2-police.pdf", me.tenant, me.employee);

    // the upload's transaction (as point_at writes it, as the service): the new file, the check cleared
    let mut conn = session_of_its_own().await;
    let holder: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    let mut upload = sqlx::Connection::begin(&mut conn).await.unwrap();
    sqlx::query(
        "update public.employee_qualifications \
            set document_url = $2, ai_read = null, ai_read_at = null, verified_by = null, verified_at = null where id = $1",
    )
    .bind(q)
    .bind(&newer)
    .execute(&mut *upload)
    .await
    .unwrap();

    // the manager ticks the file the page showed while the upload is still being filed
    let tick = tokio::spawn(as_login(
        manager,
        "select public.verify_employee_qualification($1, $2)",
        q,
        seen.clone(),
    ));
    w.wait_for_waiters(holder, 1).await;
    upload.commit().await.unwrap();

    assert_eq!(tick.await.unwrap(), Err("certificate_changed".to_string()));
    assert_eq!(w.qualification_row(q).await, (Some(newer.clone()), None, false));
    let ticked: i64 = sqlx::query_scalar(
        "select count(*) from public.audit_logs where entity_id = $1 and action = 'qualification_verified'",
    )
    .bind(q)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(ticked, 0);
    // shown the new file, the manager ticks it
    assert_eq!(
        as_login(
            manager,
            "select public.verify_employee_qualification($1, $2)",
            q,
            newer.clone()
        )
        .await,
        Ok(())
    );
    assert_eq!(w.qualification_row(q).await, (Some(newer), Some(manager), true));
    w.done().await;
}

/// A worker replacing their own file through the web (set_qualification_document_url) while a manager's tick holds
/// the row: the replacement waits for the tick and then replaces the checked file, so the check is cleared and the
/// entry and the managers' notification say so. Without its lock it read the row as it was before the tick, and
/// recorded and told nothing of a check it cleared.
#[tokio::test]
async fn a_web_replacement_waits_for_a_tick_holding_the_row_and_says_the_check_was_cleared() {
    let w = world().await;
    let (me, manager) = w.worker().await;
    let worker_login = w.login_for(&me).await;
    let first = format!("{}/{}/{}/1-first-aid.pdf", me.tenant, me.employee, Uuid::new_v4());
    let q = w.qualification(&me, "first_aid", Some(&first), None).await;
    let second = format!("{}/{}/{q}/2-first-aid.pdf", me.tenant, me.employee);

    // the manager's tick, still being written
    let mut conn = session_of_its_own().await;
    let holder: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    let mut tick = sqlx::Connection::begin(&mut conn).await.unwrap();
    sqlx::query("update public.employee_qualifications set verified_by = $2, verified_at = now() where id = $1")
        .bind(q)
        .bind(manager)
        .execute(&mut *tick)
        .await
        .unwrap();

    let replace = tokio::spawn(as_login(
        worker_login,
        "select public.set_qualification_document_url($1, $2)",
        q,
        second.clone(),
    ));
    w.wait_for_waiters(holder, 1).await;
    tick.commit().await.unwrap();

    assert_eq!(replace.await.unwrap(), Ok(()));
    assert_eq!(w.qualification_row(q).await, (Some(second.clone()), None, false));
    let audit = w.certificate_audit(q).await;
    assert_eq!(audit.len(), 1);
    let (user, old, new) = &audit[0];
    assert_eq!(*user, Some(worker_login));
    assert_eq!(
        (&old["document_url"], &old["verified_by"]),
        (&json!(first), &json!(manager))
    );
    assert_eq!(
        *new,
        json!({ "document_url": second, "verification_cleared": true, "ai_read_cleared": false, "via": "web" })
    );
    assert_eq!(
        w.notifications(manager).await,
        vec![(
            "Certificate uploaded".to_string(),
            Some("Jamie Smith uploaded a new first aid — its check was cleared; tick it off when checked.".to_string()),
            "info".to_string(),
            Some(format!("/hr/employees/{}", me.employee)),
        )]
    );
    w.done().await;
}

/// A phone upload while a manager's tick holds the row: the upload waits for the tick and then replaces the checked
/// file, so the check is cleared and the entry and the managers' notification say so. Without point_at's lock it read
/// the row as it was before the tick (unchecked), then waited at its own update and cleared the check, recording
/// `verification_cleared: false` and telling the managers nothing of it.
#[tokio::test]
async fn a_phone_upload_waits_for_a_tick_holding_the_row_and_says_the_check_was_cleared() {
    let w = world().await;
    let (me, manager) = w.worker().await;
    let first = format!("{}/{}/{}/1-police.pdf", me.tenant, me.employee, Uuid::new_v4());
    let q = w.qualification(&me, "police_check", Some(&first), None).await;

    // the manager's tick, still being written
    let mut conn = session_of_its_own().await;
    let holder: i32 = sqlx::query_scalar("select pg_backend_pid()")
        .fetch_one(&mut conn)
        .await
        .unwrap();
    let mut tick = sqlx::Connection::begin(&mut conn).await.unwrap();
    sqlx::query("update public.employee_qualifications set verified_by = $2, verified_at = now() where id = $1")
        .bind(q)
        .bind(manager)
        .execute(&mut *tick)
        .await
        .unwrap();

    let body = form(&[
        Part::Text("session_token", &me.token),
        Part::Text("qualification_id", &q.to_string()),
        pdf_file("Police check.pdf"),
    ]);
    let length = body.len();
    let call = app(w.state.clone()).oneshot(request(QUALIFICATION, Body::from(body), Some(length)));
    let upload = tokio::spawn(async move { answer(call.await.unwrap()).await });
    w.wait_for_waiters(holder, 1).await;
    tick.commit().await.unwrap();

    let (status, body) = tokio::time::timeout(Duration::from_secs(60), upload)
        .await
        .expect("the service answered in time")
        .unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    let second = body["document_url"].as_str().unwrap().to_string();
    assert_eq!(w.qualification_row(q).await, (Some(second.clone()), None, false));
    let audit = w.certificate_audit(q).await;
    assert_eq!(audit.len(), 1);
    let (_, old, new) = &audit[0];
    assert_eq!(
        (&old["document_url"], &old["verified_by"]),
        (&json!(first), &json!(manager))
    );
    assert_eq!(new["verification_cleared"], json!(true), "{new}");
    assert_eq!(
        w.notifications(manager).await,
        vec![(
            "Certificate uploaded".to_string(),
            Some("Jamie Smith uploaded a new police check — its check was cleared; tick it off when checked.".to_string()),
            "info".to_string(),
            Some(format!("/hr/employees/{}", me.employee)),
        )]
    );
    w.done().await;
}

/// The file a qualification named before is removed only from the worker's own folder, and not while another
/// qualification still names it.
#[tokio::test]
async fn a_previous_file_outside_the_worker_s_folder_is_never_removed() {
    let w = world().await;
    let (me, _) = w.worker().await;
    let colleague = w.worker_in(me.tenant, "Sam Lee").await;
    let theirs = w.qualification(&colleague, "first_aid", None, None).await;
    let (status, body) = w
        .certificate(&colleague.token, &theirs.to_string(), pdf_file("sam.pdf"))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let colleague_file = body["document_url"].as_str().unwrap().to_string();

    // a file in the worker's own folder whose name reads as another folder once decoded
    let disguised = format!("{}/{}/%2e%2e/{}/x.pdf", me.tenant, me.employee, colleague.employee);
    w.seed_object("qualification-documents", &disguised).await;

    // files no qualification names, outside the worker's folder: a colleague's left behind, another organisation's
    let colleague_orphan = format!("{}/{}/{}/old.pdf", me.tenant, colleague.employee, Uuid::new_v4());
    let (elsewhere, _) = w.worker().await;
    let other_org = format!("{}/{}/{}/x.pdf", elsewhere.tenant, me.employee, Uuid::new_v4());
    for name in [&colleague_orphan, &other_org] {
        w.seed_object("qualification-documents", name).await;
    }

    for previous in [
        colleague_file.as_str(),
        disguised.as_str(),
        colleague_orphan.as_str(),
        other_org.as_str(),
    ] {
        let mine = w.qualification(&me, "cpr", Some(previous), None).await;
        let (status, body) = w.certificate(&me.token, &mine.to_string(), pdf_file("cpr.pdf")).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(
            w.qualification_row(mine).await.0.as_deref(),
            body["document_url"].as_str()
        );
        assert!(w.object_exists("qualification-documents", previous).await, "{previous}");
        w.run("delete from public.employee_qualifications where id = $1", mine)
            .await;
    }
    assert_eq!(w.qualification_row(theirs).await.0, Some(colleague_file.clone()));
    let version = w.version("qualification-documents", &colleague_file).await;
    assert_eq!(w.stored("qualification-documents", &version).as_deref(), Some(PDF));

    // a file of the worker's own that another of their qualifications also names stays
    let first_aid = w.qualification(&me, "first_aid", None, None).await;
    let (_, body) = w
        .certificate(&me.token, &first_aid.to_string(), pdf_file("both.pdf"))
        .await;
    let shared = body["document_url"].as_str().unwrap().to_string();
    let cpr = w.qualification(&me, "cpr", Some(&shared), None).await;
    let (status, _) = w
        .certificate(&me.token, &first_aid.to_string(), pdf_file("first aid.pdf"))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(w.object_exists("qualification-documents", &shared).await);
    // and goes once nothing names it any more
    let (status, _) = w.certificate(&me.token, &cpr.to_string(), pdf_file("cpr.pdf")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!w.object_exists("qualification-documents", &shared).await);
    w.done().await;
}

#[tokio::test]
async fn a_certificate_without_a_live_session_or_for_someone_else_s_qualification_is_refused_before_the_file_is_read() {
    let w = world().await;
    let (me, _) = w.worker().await;
    let mine = w
        .qualification(&me, "ndis_worker_screening", None, None)
        .await
        .to_string();
    let colleague = w.worker_in(me.tenant, "Sam Lee").await;
    let theirs = w
        .qualification(&colleague, "ndis_worker_screening", None, None)
        .await
        .to_string();
    let (elsewhere, _) = w.worker().await;
    let other_org = w
        .qualification(&elsewhere, "ndis_worker_screening", None, None)
        .await
        .to_string();
    // a row naming this worker but recorded under the other organisation
    let mixed = w.qualification(&me, "wwcc_nsw", None, None).await;
    sqlx::query("update public.employee_qualifications set tenant_id = $2 where id = $1")
        .bind(mixed)
        .bind(elsewhere.tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    let mixed = mixed.to_string();
    let deleted = w.qualification(&me, "cpr", None, None).await;
    w.run(
        "update public.employee_qualifications set deleted_at = now() where id = $1",
        deleted,
    )
    .await;
    let deleted = deleted.to_string();
    let former = w.worker_in(me.tenant, "Former Worker").await;
    let former_q = w.qualification(&former, "first_aid", None, None).await.to_string();
    w.run(
        "update public.employees set is_active = false where id = $1",
        former.employee,
    )
    .await;
    let revoked = w.worker_in(me.tenant, "Revoked Session").await;
    let revoked_q = w.qualification(&revoked, "first_aid", None, None).await.to_string();
    w.run(
        "update public.worker_mobile_sessions set revoked_at = now() where employee_id = $1",
        revoked.employee,
    )
    .await;

    let missing = (StatusCode::BAD_REQUEST, refused("session_token required"));
    let ended = (StatusCode::UNAUTHORIZED, refused("Invalid or expired session"));
    let not_yours = (StatusCode::NOT_FOUND, refused("Qualification not found or not yours"));
    for (token, qualification, expected) in [
        ("", mine.as_str(), missing),
        ("wup-not-a-session", mine.as_str(), ended.clone()),
        (former.token.as_str(), former_q.as_str(), ended.clone()),
        (revoked.token.as_str(), revoked_q.as_str(), ended),
        (me.token.as_str(), theirs.as_str(), not_yours.clone()),
        (me.token.as_str(), other_org.as_str(), not_yours.clone()),
        (me.token.as_str(), mixed.as_str(), not_yours.clone()),
        (me.token.as_str(), deleted.as_str(), not_yours.clone()),
        (me.token.as_str(), Uuid::new_v4().to_string().as_str(), not_yours),
    ] {
        let mut parts = Vec::new();
        if !token.is_empty() {
            parts.push(Part::Text("session_token", token));
        }
        parts.push(Part::Text("qualification_id", qualification));
        parts.push(Part::File("screening.pdf", "application/pdf", b"%PDF-1.7\n"));
        let pulled = Arc::new(AtomicUsize::new(0));
        let answer = w.send(QUALIFICATION, endless(&parts, pulled.clone()), None).await;
        assert_eq!(answer, expected, "{token} {qualification}");
        assert!(pulled.load(Ordering::SeqCst) <= 2 * CHUNK.len());
    }
    // an id that is not a UUID, though the edge function's pattern took it
    for bad in [
        "0123456789abcdef0123456789abcdef----",
        "------------------------------------",
        "",
        "x",
    ] {
        let answer = w.certificate(&me.token, bad, pdf_file("a.pdf")).await;
        assert_eq!(
            answer,
            (StatusCode::BAD_REQUEST, refused("qualification_id required")),
            "{bad:?}"
        );
    }
    let answer = w
        .post(
            QUALIFICATION,
            &[
                Part::Text("session_token", &me.token),
                Part::Text("qualification_id", &mine),
            ],
        )
        .await;
    assert_eq!(answer, (StatusCode::BAD_REQUEST, refused("file required")));
    assert_eq!(w.shelf.count("PUT"), 0);
    for id in [&theirs, &other_org, &mine, &mixed] {
        assert_eq!(w.qualification_row(Uuid::parse_str(id).unwrap()).await.0, None);
    }
    assert_eq!(w.hits(me.employee, "worker-mobile-upload").await, 0);
    w.done().await;
}

// ---- both ----------------------------------------------------------------------------------------------------------

/// Each worker may upload 30 files an hour and 60 a day, of both kinds together. A refused upload is not counted.
#[tokio::test]
async fn uploads_are_counted_per_worker() {
    let w = world().await;
    let (me, _) = w.worker().await;
    let q = w.qualification(&me, "first_aid", None, None).await.to_string();
    let (status, mine) = w.document(&me.token, "visa", "Visa", None, pdf_file("v.pdf")).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = w.certificate(&me.token, &q, pdf_file("fa.pdf")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(w.hits(me.employee, "worker-mobile-upload").await, 2);
    assert_eq!(w.hits(me.employee, "worker-mobile-upload:day").await, 2);

    w.used(me.employee, "worker-mobile-upload", 28, "0 seconds").await;
    let limited = (StatusCode::TOO_MANY_REQUESTS, refused(TOO_MANY));
    assert_eq!(
        w.document(&me.token, "visa", "Visa 2", None, pdf_file("v.pdf")).await,
        limited
    );
    assert_eq!(w.certificate(&me.token, &q, pdf_file("fa.pdf")).await, limited);
    assert_eq!(w.hits(me.employee, "worker-mobile-upload").await, 30);
    assert_eq!(w.hits(me.employee, "worker-mobile-upload:day").await, 2);

    // the day's limit, for another worker of the same organisation
    let other = w.worker_in(me.tenant, "Sam Lee").await;
    w.used(other.employee, "worker-mobile-upload:day", 60, "0 seconds")
        .await;
    assert_eq!(
        w.document(&other.token, "visa", "Visa", None, pdf_file("v.pdf")).await,
        limited
    );
    assert_eq!(w.hits(other.employee, "worker-mobile-upload").await, 0);
    // a worker's limit is their own; and the same document as a colleague's (type, name, file) is their own filing,
    // not an answer with the colleague's
    let third = w.worker_in(me.tenant, "Alex Kim").await;
    let (status, theirs) = w.document(&third.token, "visa", "Visa", None, pdf_file("v.pdf")).await;
    assert_eq!(status, StatusCode::OK, "{theirs}");
    assert_ne!(theirs["id"], mine["id"]);
    assert_eq!(w.documents(me.employee).await, 1);
    assert_eq!(w.documents(other.employee).await, 0);
    assert_eq!(w.documents(third.employee).await, 1);
    let filed_for: Uuid = sqlx::query_scalar("select employee_id from public.document_compliance where id = $1")
        .bind(Uuid::parse_str(theirs["id"].as_str().unwrap()).unwrap())
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(filed_for, third.employee);
    w.done().await;
}

/// The hour's limit counts the last hour and the day's the last 24 hours: uses older than that are not counted.
#[tokio::test]
async fn the_limits_count_the_last_hour_and_the_last_day() {
    let w = world().await;
    let tenant = w.tenant().await;
    let limited = (StatusCode::TOO_MANY_REQUESTS, refused(TOO_MANY));
    for (endpoint, count, ago, refused_now) in [
        ("worker-mobile-upload", 30, "59 minutes", true),
        ("worker-mobile-upload", 30, "61 minutes", false),
        ("worker-mobile-upload:day", 60, "23 hours", true),
        ("worker-mobile-upload:day", 60, "25 hours", false),
    ] {
        let worker = w.worker_in(tenant, "Jamie Smith").await;
        w.used(worker.employee, endpoint, count, ago).await;
        let answer = w.document(&worker.token, "visa", "Visa", None, pdf_file("v.pdf")).await;
        if refused_now {
            assert_eq!(answer, limited, "{endpoint} {ago}");
        } else {
            assert_eq!(answer.0, StatusCode::OK, "{endpoint} {ago}: {}", answer.1);
        }
    }
    w.done().await;
}

/// No one worker may hold more than two of the places for files in memory, and when all of them are taken an upload
/// waits a few seconds for one and is then told to try again: nothing is read meanwhile.
#[tokio::test]
async fn files_held_in_memory_are_limited_per_worker_and_in_all() {
    let w = world().await;
    let (first, _) = w.worker().await;
    let tenant = first.tenant;
    let mut workers = vec![first];
    for name in ["Sam Lee", "Alex Kim", "Robin Park", "Kai Wong"] {
        workers.push(w.worker_in(tenant, name).await);
    }
    let certificate_of = w.qualification(&workers[1], "first_aid", None, None).await.to_string();
    let mut holding = Vec::new();
    // the first worker's two: a third is refused at once
    for _ in 0..2 {
        holding.push(w.start(DOCUMENT, &document_texts(&workers[0].token)).await);
    }
    let answer = w
        .document(&workers[0].token, "visa", "Visa 3", None, pdf_file("v.pdf"))
        .await;
    assert_eq!(answer, (StatusCode::TOO_MANY_REQUESTS, refused(WORKER_BUSY)));
    // the second worker's two are certificates: the same shares and places
    for _ in 0..2 {
        let parts = [
            Part::Text("session_token", &workers[1].token),
            Part::Text("qualification_id", &certificate_of),
        ];
        holding.push(w.start(QUALIFICATION, &parts).await);
    }
    let answer = w
        .certificate(&workers[1].token, &certificate_of, pdf_file("fa.pdf"))
        .await;
    assert_eq!(answer, (StatusCode::TOO_MANY_REQUESTS, refused(WORKER_BUSY)));
    // two more workers' two each: all 8 places are held
    for worker in &workers[2..4] {
        for _ in 0..2 {
            holding.push(w.start(DOCUMENT, &document_texts(&worker.token)).await);
        }
    }
    // the fifth worker waits for a place, and is then told to try again
    let pulled = Arc::new(AtomicUsize::new(0));
    let parts = [
        Part::Text("session_token", workers[4].token.as_str()),
        Part::Text("document_type", "visa"),
        Part::Text("document_name", "Visa"),
        Part::File("visa.pdf", "application/pdf", b"%PDF-1.7\n"),
    ];
    let waited = std::time::Instant::now();
    let answer = w.send(DOCUMENT, endless(&parts, pulled.clone()), None).await;
    assert_eq!(answer, (StatusCode::SERVICE_UNAVAILABLE, refused(BUSY)));
    assert!(waited.elapsed() >= Duration::from_secs(4), "{:?}", waited.elapsed());
    assert!(pulled.load(Ordering::SeqCst) <= 2 * CHUNK.len());
    assert_eq!(w.shelf.count("PUT"), 0);

    // once the uploads held are given up, their places and shares come back
    for (task, go) in holding {
        drop(go);
        task.abort();
        let _ = task.await;
    }
    let (status, body) = w
        .document(&workers[4].token, "visa", "Visa", None, pdf_file("v.pdf"))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (status, body) = w
        .document(&workers[0].token, "visa", "Visa 4", None, pdf_file("v.pdf"))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    w.done().await;
}

/// The worker's session ends while the file is still arriving (the file may take two minutes): nothing is filed,
/// and the copy of the file is removed. For a certificate nothing in the database checks the session again.
#[tokio::test]
async fn a_session_that_ends_while_the_file_arrives_files_nothing() {
    let w = world().await;
    let (me, manager) = w.worker().await;

    // a certificate: the session is revoked meanwhile
    let q = w.qualification(&me, "police_check", None, Some(manager)).await;
    let q_text = q.to_string();
    let parts = [
        Part::Text("session_token", &me.token),
        Part::Text("qualification_id", &q_text),
    ];
    let (task, go) = w.start(QUALIFICATION, &parts).await;
    w.run(
        "update public.worker_mobile_sessions set revoked_at = now() where employee_id = $1",
        me.employee,
    )
    .await;
    go.send(()).unwrap();
    let answer = task.await.unwrap();
    assert_eq!(
        answer,
        (StatusCode::UNAUTHORIZED, refused("Invalid or expired session"))
    );
    assert_eq!(w.qualification_row(q).await, (None, Some(manager), true));
    assert!(w.notifications(manager).await.is_empty());
    assert!(w.certificate_audit(q).await.is_empty());
    assert_eq!(w.shelf.count("PUT"), 1);
    assert!(w.objects("qualification-documents", &me).await.is_empty());
    assert!(w.settled_keys("qualification-documents", 0).await.is_empty());

    // a document, a repeat of one already filed: the worker leaves meanwhile, and the repeat is refused, not
    // answered with the filing
    let colleague = w.worker_in(me.tenant, "Sam Lee").await;
    let padded = padded_pdf();
    let (status, filed) = w
        .document(
            &colleague.token,
            "visa",
            "Visa",
            None,
            Part::File("held.pdf", "application/pdf", &padded),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{filed}");
    let parts = [
        Part::Text("session_token", &colleague.token),
        Part::Text("document_type", "visa"),
        Part::Text("document_name", "Visa"),
    ];
    let (task, go) = w.start(DOCUMENT, &parts).await;
    w.run(
        "update public.employees set is_active = false where id = $1",
        colleague.employee,
    )
    .await;
    go.send(()).unwrap();
    let answer = task.await.unwrap();
    assert_eq!(answer, (StatusCode::UNAUTHORIZED, refused(SESSION_ENDED)));
    assert_eq!(w.documents(colleague.employee).await, 1);
    assert_eq!(w.objects("worker-documents", &colleague).await.len(), 1);
    assert_eq!(w.settled_keys("worker-documents", 1).await.len(), 1);
    // while the worker was still there, the same held upload was answered with the filing (the test's own check)
    w.run(
        "update public.employees set is_active = true where id = $1",
        colleague.employee,
    )
    .await;
    let (task, go) = w.start(DOCUMENT, &parts).await;
    go.send(()).unwrap();
    assert_eq!(task.await.unwrap(), (StatusCode::OK, filed));
    w.done().await;
}

/// Text fields, or the file's headers, that stop arriving are refused after 10 seconds (408), before any session is
/// looked up.
#[tokio::test(start_paused = true)]
async fn a_form_that_stops_before_its_file_is_refused_in_time() {
    let w = world().await;
    let stalled = |head: String| {
        let first = futures_util::stream::once(async move { Ok::<Bytes, std::io::Error>(Bytes::from(head)) });
        Body::from_stream(first.chain(futures_util::stream::pending()))
    };
    let a_field_partway =
        format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"session_token\"\r\n\r\nwup-partway");
    let file_headers_partway = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"session_token\"\r\n\r\nwup-x\r\n\
         --{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filena"
    );
    for uri in [DOCUMENT, QUALIFICATION] {
        for head in [&a_field_partway, &file_headers_partway] {
            let started = tokio::time::Instant::now();
            let answer = w.send(uri, stalled(head.clone()), None).await;
            assert_eq!(answer, (StatusCode::REQUEST_TIMEOUT, refused(TOO_SLOW)), "{uri} {head}");
            let took = started.elapsed();
            assert!(
                took >= Duration::from_secs(10) && took < Duration::from_secs(11),
                "{uri}: {took:?}"
            );
        }
    }
    // (nothing was put in the database: no clean-up)
}

/// A file that stops arriving is refused once an upload's two minutes are up (408), and nothing is kept.
#[tokio::test]
async fn a_file_that_stops_arriving_is_refused_after_two_minutes() {
    let w = world().await;
    let (me, _) = w.worker().await;
    let parts = [
        Part::Text("session_token", me.token.as_str()),
        Part::Text("document_type", "visa"),
        Part::Text("document_name", "Visa"),
    ];
    let (task, go) = w.start(DOCUMENT, &parts).await;
    drop(go);
    // the file is being read (the session checked, the database done with): the clock may run ahead from here
    tokio::time::pause();
    let started = tokio::time::Instant::now();
    let answer = task.await.unwrap();
    let took = started.elapsed();
    tokio::time::resume();
    assert_eq!(answer, (StatusCode::REQUEST_TIMEOUT, refused(TOO_SLOW)));
    assert!(
        took >= Duration::from_secs(110) && took <= Duration::from_secs(121),
        "{took:?}"
    );
    assert_eq!(w.shelf.count("PUT"), 0);
    assert_eq!(w.documents(me.employee).await, 0);
    w.done().await;
}
