//! `submit-form`: the public front door. End to end through `/functions/v1`, against the development database, with
//! a stand-in for the object store. The hosting layer's address header is `X-Forwarded-For` here, as on a host that
//! appends what it saw to it. Requests carry the app's `apikey` header, as `supabase.functions.invoke` sends it.

use crate::common;
use crate::forms_world;

use axum::body::{Body, Bytes};
use axum::http::{Request, StatusCode};
use common::{ANON_KEY, Shelf, lapse_paid, pay, store_stub};
use forms_world::{Arg, PLATFORM, Person, World};
use futures_util::Stream;
use http_body_util::BodyExt;
use protectorcare_api::app;
use serde_json::{Value, json};
use sha2::Digest;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;
use tower::ServiceExt;
use uuid::Uuid;

const URI: &str = "/functions/v1/submit-form";
const AGENT: &str = "SubmitFormTest/1.0";
const PDF: &[u8] = b"%PDF-1.7 a receipt for a support";
const PNG: &[u8] = &[
    0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, b'I', b'H', b'D', b'R',
];
const JPEG: &[u8] = &[0xff, 0xd8, 0xff, 0xe0, 0, 16, b'J', b'F', b'I', b'F', 0];
const MAX_FILE: usize = 10 * 1024 * 1024;
/// The largest request: the document, 60 KB of form JSON, and 64 KB of framing.
const MAX_REQUEST: usize = MAX_FILE + 60_000 + 64 * 1024;

struct Sf {
    /// Taken by `done`; if a test ends before that (a failed assertion), dropping it cleans up instead.
    w: Option<World>,
    shelf: Arc<Shelf>,
    /// Networks this test counted submissions under.
    networks: Mutex<Vec<String>>,
    /// Submissions it made.
    submissions: Mutex<Vec<Uuid>>,
    /// Triggers it put in to make a write fail: (table, name).
    triggers: Mutex<Vec<(String, String)>>,
}

impl std::ops::Deref for Sf {
    type Target = World;
    fn deref(&self) -> &World {
        self.w.as_ref().expect("the test's world, until it is done")
    }
}

/// What a test put in the development database besides its organisations' rows.
struct Leftovers {
    triggers: Vec<(String, String)>,
    networks: Vec<String>,
    submissions: Vec<String>,
    tenants: Vec<Uuid>,
    users: Vec<Uuid>,
}

impl Leftovers {
    async fn remove(self, admin: &sqlx::PgPool) {
        for (table, name) in &self.triggers {
            for sql in [
                format!("drop trigger if exists {name} on public.{table}"),
                format!("drop function if exists public.{name}()"),
            ] {
                sqlx::query(sqlx::AssertSqlSafe(sql)).execute(admin).await.unwrap();
            }
        }
        sqlx::query("delete from public.rate_limit_log where endpoint like 'submit-form%' and identifier = any($1)")
            .bind(&self.networks)
            .execute(admin)
            .await
            .unwrap();
        for sql in [
            "delete from public.upload_scans where bucket = 'intake-uploads' and split_part(path, '/', 2) = any($1)",
            "delete from storage.objects where bucket_id = 'intake-uploads' and split_part(name, '/', 2) = any($1)",
        ] {
            sqlx::query(sqlx::AssertSqlSafe(sql))
                .bind(&self.submissions)
                .execute(admin)
                .await
                .unwrap();
        }
        // every row in its organisations (submissions, events, reimbursements, applicants, ...), and its people
        World::remove(admin, &self.tenants, &self.users).await;
    }
}

impl Drop for Sf {
    fn drop(&mut self) {
        let Some(leftovers) = self.leftovers() else {
            return;
        };
        // The test ended early. Its own runtime may be unwinding: clean up on a runtime and connection of its own.
        let _ = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                let admin = common::admin().await;
                leftovers.remove(&admin).await;
            });
        })
        .join();
    }
}

async fn world() -> Sf {
    let shelf = Arc::new(Shelf::default());
    let mut config = common::config();
    config.client_ip_header = Some("x-forwarded-for".into());
    config.s3_endpoint = Some(store_stub(shelf.clone()).await);
    config.s3_bucket = Some("pc-test".into());
    config.s3_access_key_id = Some("AKIDTEST".into());
    config.s3_secret_access_key = Some("store-secret".into());
    Sf {
        w: Some(World::new(common::state_with(config, 8).await, common::admin().await).await),
        shelf,
        networks: Mutex::default(),
        submissions: Mutex::default(),
        triggers: Mutex::default(),
    }
}

/// The form's JSON as the browser sends it.
fn payload(form_type: &str, fields: Value) -> Value {
    json!({ "formType": form_type, "fields": fields, "hp": "", "idempotencyKey": Uuid::new_v4().to_string() })
}

/// A form as the browser sends one: the JSON in `payload`, then the document in `file`. Content type and body.
fn multipart(payload: &Value, file: Option<(&str, &str, &[u8])>) -> (String, Vec<u8>) {
    let boundary = format!("----sf-test-{}", Uuid::new_v4().simple());
    let mut body = Vec::new();
    body.extend_from_slice(
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"payload\"\r\n\r\n").as_bytes(),
    );
    body.extend_from_slice(payload.to_string().as_bytes());
    body.extend_from_slice(b"\r\n");
    if let Some((name, content_type, bytes)) = file {
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\
                 Content-Type: {content_type}\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}

fn request(address: Option<&str>, bearer: Option<&str>, content_type: &str) -> axum::http::request::Builder {
    let mut r = Request::builder()
        .method("POST")
        .uri(URI)
        .header("content-type", content_type)
        .header("user-agent", AGENT)
        .header("apikey", ANON_KEY);
    if let Some(address) = address {
        r = r.header("x-forwarded-for", address);
    }
    if let Some(token) = bearer {
        r = r.header("authorization", format!("Bearer {token}"));
    }
    r
}

/// How an endless body arrives after its first bytes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Pace {
    /// As fast as it is read: everything is always there.
    Flood,
    /// One piece at a time, as over a network.
    Paced,
    /// Not at all: it stops.
    Stall,
}

/// A body that sends `prefix`, then `chunk` without end, counting the bytes taken from it.
struct Endless {
    prefix: Option<Bytes>,
    chunk: Bytes,
    pace: Pace,
    waited: bool,
    taken: Arc<AtomicUsize>,
}

impl Stream for Endless {
    type Item = Result<Bytes, std::io::Error>;
    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let next = match self.prefix.take() {
            Some(prefix) => prefix,
            None if self.pace == Pace::Stall => return Poll::Pending,
            None if self.pace == Pace::Paced && !self.waited => {
                self.waited = true;
                cx.waker().wake_by_ref();
                return Poll::Pending;
            }
            None => {
                self.waited = false;
                self.chunk.clone()
            }
        };
        self.taken.fetch_add(next.len(), Ordering::Relaxed);
        Poll::Ready(Some(Ok(next)))
    }
}

fn endless(prefix: Vec<u8>, chunk: Vec<u8>, pace: Pace) -> (Body, Arc<AtomicUsize>) {
    let taken = Arc::new(AtomicUsize::new(0));
    let stream = Endless {
        prefix: Some(prefix.into()),
        chunk: chunk.into(),
        pace,
        waited: false,
        taken: taken.clone(),
    };
    (Body::from_stream(stream), taken)
}

/// Takes the platform flag off the test's organisation if the test ends before its clean-up (a failed assertion),
/// so that the tests after it are not left waiting for the only platform organisation there may be.
struct Unflag(Uuid);

impl Drop for Unflag {
    fn drop(&mut self) {
        let id = self.0;
        let _ = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                let admin = common::admin().await;
                let _ = sqlx::query("update public.tenants set is_platform = false where id = $1")
                    .bind(id)
                    .execute(&admin)
                    .await;
            });
        })
        .join();
    }
}

/// A stored submission: organisation, form type, participant, email, payload, status, key, article, address,
/// user agent.
type Row = (
    Uuid,
    String,
    Option<Uuid>,
    Option<String>,
    Value,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// A document's scan entry: status, organisation, submission, checksum, declared type, size.
type Scan = (
    String,
    Option<Uuid>,
    Option<Uuid>,
    Option<String>,
    Option<String>,
    Option<i64>,
);

impl Sf {
    /// An IPv6 network no other test uses (its /48's third group is odd; `subscriber`'s are even): an address in
    /// it. Its /64, /56 and /48 are cleaned up afterwards.
    fn network(&self) -> String {
        let b = Uuid::new_v4().into_bytes();
        let part = |i: usize| u16::from_be_bytes([b[i], b[i + 1]]) | 1;
        let (third, fourth) = (part(0), part(2));
        let mut networks = self.networks.lock().unwrap();
        networks.push(format!("2001:db8:{third:x}::/48"));
        networks.push(format!("2001:db8:{third:x}:{:x}::/56", fourth & 0xff00));
        // (last: `last_network` is the /64)
        networks.push(format!("2001:db8:{third:x}:{fourth:x}::/64"));
        format!("2001:db8:{third:x}:{fourth:x}::{:x}", part(4))
    }

    /// The /64 of the network made last.
    fn last_network(&self) -> String {
        self.networks.lock().unwrap().last().unwrap().clone()
    }

    async fn send(&self, request: Request<Body>) -> (StatusCode, Value) {
        let res = tokio::time::timeout(Duration::from_secs(60), app(self.state.clone()).oneshot(request))
            .await
            .expect("an answer within a minute")
            .unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let out: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        if let Some(id) = out.get("id").and_then(Value::as_str) {
            self.submissions.lock().unwrap().push(id.parse().unwrap());
        }
        (status, out)
    }

    async fn post(&self, address: Option<&str>, bearer: Option<&str>, body: &Value) -> (StatusCode, Value) {
        self.send(
            request(address, bearer, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
    }

    async fn post_form(
        &self,
        address: Option<&str>,
        payload: &Value,
        file: Option<(&str, &str, &[u8])>,
    ) -> (StatusCode, Value) {
        let (content_type, body) = multipart(payload, file);
        self.send(
            request(address, None, &content_type)
                .header("content-length", body.len())
                .body(Body::from(body))
                .unwrap(),
        )
        .await
    }

    /// The platform organisation, flagged for this test only, and the guard that unflags it if the test fails.
    /// Another session's may be there for a moment. One a test run left flagged long ago (a test binary that was
    /// stopped, which no guard survives) is unflagged.
    async fn platform(&self) -> (Uuid, Unflag) {
        sqlx::query(
            "update public.tenants set is_platform = false \
              where is_platform and slug like 'forms-%' and created_at < now() - interval '15 minutes'",
        )
        .execute(&self.admin)
        .await
        .unwrap();
        for _ in 0..120 {
            let existing: Option<Uuid> = sqlx::query_scalar("select id from public.tenants where is_platform")
                .fetch_optional(&self.admin)
                .await
                .unwrap();
            if existing.is_none() {
                let id = self
                    .tenant_with(", plan, is_platform", ", 'enterprise', true", vec![])
                    .await;
                return (id, Unflag(id));
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        panic!("another session's platform organisation stayed in the development database; try again");
    }

    async fn row(&self, id: Uuid) -> Row {
        sqlx::query_as(
            "select tenant_id, form_type::text, participant_id, submitted_by_email, payload, status, idempotency_key, \
                    source_article_slug, host(ip), user_agent \
               from public.form_submissions where id = $1",
        )
        .bind(id)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    async fn events(&self, id: Uuid) -> Vec<(String, String, Value)> {
        sqlx::query_as(
            "select event_type, actor, detail from public.submission_events where submission_id = $1 \
              order by occurred_at, event_type",
        )
        .bind(id)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// Submissions in an organisation whose payload has `field` = `value`.
    async fn stored_with(&self, tenant: Uuid, field: &str, value: &str) -> i64 {
        sqlx::query_scalar("select count(*) from public.form_submissions where tenant_id = $1 and payload->>$2 = $3")
            .bind(tenant)
            .bind(field)
            .bind(value)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    async fn counted(&self, network: &str) -> i64 {
        sqlx::query_scalar(
            "select count(*) from public.rate_limit_log where identifier = $1 and endpoint like 'submit-form%'",
        )
        .bind(network)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    /// From now on, an insert into `table` whose `column` is `marker` fails.
    async fn fail_inserts(&self, table: &str, column: &str, marker: &str) {
        self.on_insert(
            table,
            &format!("new.{column} = '{marker}'"),
            "raise exception 'a test failure'",
        )
        .await;
    }

    /// From now on, before an insert into `table` for which `when` holds, `then` is done (plpgsql, over `new`).
    async fn on_insert(&self, table: &str, when: &str, then: &str) {
        let name = format!("sf_test_fail_{}", Uuid::new_v4().simple());
        self.triggers.lock().unwrap().push((table.into(), name.clone()));
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "create function public.{name}() returns trigger language plpgsql as $f$ \
             begin if {when} then {then}; end if; return new; end $f$"
        )))
        .execute(&self.admin)
        .await
        .unwrap();
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "create trigger {name} before insert on public.{table} for each row execute function public.{name}()"
        )))
        .execute(&self.admin)
        .await
        .unwrap();
    }

    /// A participant record in `tenant`.
    async fn client(&self, tenant: Uuid, user: Option<Uuid>, status: &str, created: &str, ndis: Option<&str>) -> Uuid {
        let id = Uuid::new_v4();
        self.raw(
            "insert into public.clients (id, tenant_id, name, user_id, status, created_at, ndis_number_enc) \
             values ($1, $2, 'Submit Form Participant', $3, $4, $5::timestamptz, \
                     case when $6::text is null then null else public.pgp_sym_encrypt($6::text, public._pii_key()) end)",
            vec![
                Arg::Id(id),
                Arg::Id(tenant),
                Arg::MaybeId(user),
                Arg::Text(status.into()),
                Arg::Text(created.into()),
                Arg::MaybeText(ndis.map(str::to_string)),
            ],
        )
        .await;
        id
    }

    /// An organisation that advertises a position (Recruitment and HR on): the organisation and the position.
    async fn employer(&self, status: &str) -> (Uuid, Uuid) {
        let org = self.tenant().await;
        for module in ["recruitment", "hr"] {
            self.raw(
                "insert into public.tenant_modules (tenant_id, module_id, is_enabled) values ($1, $2, true)",
                vec![Arg::Id(org), Arg::Text(module.into())],
            )
            .await;
        }
        let position = Uuid::new_v4();
        self.raw(
            "insert into public.job_positions (id, tenant_id, title, is_published, status, published_at) \
             values ($1, $2, 'Support Worker', true, $3, now())",
            vec![Arg::Id(position), Arg::Id(org), Arg::Text(status.into())],
        )
        .await;
        (org, position)
    }

    /// The stored document's row, by its path: owner, type, size and version.
    async fn object(&self, path: &str) -> Option<(Option<Uuid>, String, i64, String)> {
        sqlx::query_as(
            "select owner, metadata->>'mimetype', (metadata->>'size')::bigint, version from storage.objects \
              where bucket_id = 'intake-uploads' and name = $1",
        )
        .bind(path)
        .fetch_optional(&self.admin)
        .await
        .unwrap()
    }

    async fn scan(&self, path: &str) -> Option<Scan> {
        sqlx::query_as(
            "select scan_status::text, tenant_id, submission_id, sha256, declared_type, size_bytes \
               from public.upload_scans where bucket = 'intake-uploads' and path = $1",
        )
        .bind(path)
        .fetch_optional(&self.admin)
        .await
        .unwrap()
    }

    /// Wait for the store to hold exactly `n` files (bytes are taken out after the answer).
    async fn store_holds(&self, n: usize) -> bool {
        for _ in 0..100 {
            if self.shelf.keys().len() == n {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        false
    }

    /// What the test put in, once: `None` after the first call.
    fn leftovers(&mut self) -> Option<Leftovers> {
        let w = self.w.take()?;
        let (tenants, users) = w.created();
        Some(Leftovers {
            triggers: self.triggers.lock().unwrap().clone(),
            networks: self.networks.lock().unwrap().clone(),
            submissions: self.submissions.lock().unwrap().iter().map(Uuid::to_string).collect(),
            tenants,
            users,
        })
    }

    async fn done(mut self) {
        let admin = self.admin.clone();
        if let Some(leftovers) = self.leftovers() {
            leftovers.remove(&admin).await;
        }
    }
}

fn id_of(out: &Value) -> Uuid {
    out["id"].as_str().expect("an id").parse().unwrap()
}

fn same_address(stored: Option<&str>, sent: &str) -> bool {
    stored.and_then(|s| s.parse::<IpAddr>().ok()) == sent.parse::<IpAddr>().ok()
}

fn sha256(bytes: &[u8]) -> String {
    hex::encode(sha2::Sha256::digest(bytes))
}

/// A minimal Word document: a ZIP with the parts a `.docx` has.
fn word_zip() -> Vec<u8> {
    let names = ["[Content_Types].xml", "_rels/.rels", "word/document.xml"];
    let mut out = Vec::new();
    let mut directory = Vec::new();
    for name in names {
        let offset = out.len() as u32;
        out.extend_from_slice(b"PK\x03\x04\x14\0\0\0\0\0\0\0\0\0");
        out.extend_from_slice(&[0; 12]);
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&[0, 0]);
        out.extend_from_slice(name.as_bytes());
        directory.extend_from_slice(b"PK\x01\x02\x14\0\x14\0\0\0\0\0\0\0\0\0");
        directory.extend_from_slice(&[0; 12]);
        directory.extend_from_slice(&(name.len() as u16).to_le_bytes());
        directory.extend_from_slice(&[0; 12]);
        directory.extend_from_slice(&offset.to_le_bytes());
        directory.extend_from_slice(name.as_bytes());
    }
    let at = out.len() as u32;
    out.extend_from_slice(&directory);
    out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
    out.extend_from_slice(&(names.len() as u16).to_le_bytes());
    out.extend_from_slice(&(names.len() as u16).to_le_bytes());
    out.extend_from_slice(&(directory.len() as u32).to_le_bytes());
    out.extend_from_slice(&at.to_le_bytes());
    out.extend_from_slice(&[0, 0]);
    out
}

/// A ZIP with no `word/` part (a spreadsheet's, say).
fn zip_without_word() -> Vec<u8> {
    let mut zip = word_zip();
    while let Some(at) = zip.windows(5).position(|w| w == b"word/") {
        zip[at..at + 5].copy_from_slice(b"xl/wb");
    }
    zip
}

#[tokio::test]
async fn every_form_type_is_received_where_it_belongs() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let forms = [
        (
            "enquiry",
            json!({ "name": "Ada", "email": "Ada@Example.test", "phone": "0400 000 000", "message": "Do you cover Parramatta?" }),
        ),
        (
            "incident",
            json!({ "involvement": "worker", "reporter_name": "Sam", "email": "sam@example.test", "participant_name": "P",
                    "incident_date": "2026-12-01", "incident_time": "3:30 PM", "location": "Home", "incident_type": "injury",
                    "severity": "low", "description": "A fall in the kitchen", "immediate_action": "First aid", "witnesses": "None",
                    "consent": "true" }),
        ),
        (
            "whistleblower",
            json!({ "concern_type": "fraud_financial", "disclosure": "Invoices for shifts never worked", "persons_involved": "Team B",
                    "when_occurred": "Since June", "evidence_note": "Rosters" }),
        ),
        (
            "participant_referral",
            json!({ "referrer_name": "Rae", "organisation": "Allied Health Co", "email": "rae@example.test", "phone": "0400",
                    "participant_name": "Pat", "support_needs": "Daily personal care", "consent": "true" }),
        ),
        (
            "provider_registration",
            json!({ "name": "Nina", "email": "nina@example.test", "provider_name": "Allied Co", "provider_abn": "12 345 678 901",
                    "provider_contact": "02 9999 0000", "supports": "Physiotherapy" }),
        ),
        (
            "ndis_intake",
            json!({ "completing_for": "Participant", "first_name": "Ivy", "last_name": "Lee", "phone": "0400 111 222",
                    "email": "ivy@example.test", "requires_interpreter": "No", "conditions": "Autism", "plan_type": "Plan-managed" }),
        ),
        (
            "plan_review",
            json!({ "name": "Pam", "email": "pam@example.test", "participant_name": "Pam", "plan_end_date": "2027-01-31",
                    "review_type": "change of circumstances", "description": "Needs have increased" }),
        ),
    ];
    for (form_type, fields) in forms {
        let address = sf.network();
        let (status, out) = sf.post(Some(&address), None, &payload(form_type, fields.clone())).await;
        assert_eq!(status, StatusCode::OK, "{form_type}: {out}");
        let id = id_of(&out);
        assert_eq!(
            out,
            json!({ "ok": true, "id": id, "attachment": "none" }),
            "{form_type}"
        );
        let (tenant, stored_type, participant, email, stored, state, key, article, ip, agent) = sf.row(id).await;
        assert_eq!((tenant, stored_type.as_str(), participant), (platform, form_type, None));
        assert_eq!(stored, fields, "{form_type}: every field it sends is kept as sent");
        assert_eq!(email, fields["email"].as_str().map(str::to_lowercase));
        assert_eq!(state, "received");
        assert!(key.is_some_and(|k| k.starts_with("sf1:") && k.len() == 68));
        assert_eq!(article, None);
        assert!(same_address(ip.as_deref(), &address), "{ip:?}");
        assert_eq!(agent.as_deref(), Some(AGENT));
        assert_eq!(
            sf.events(id).await,
            vec![("received".into(), "public".into(), json!({ "form_type": form_type }))]
        );
    }

    // A privacy complaint, as its page sends it (`what_happened`), is received and reaches the privacy register.
    let fields = json!({ "acting_for_individual": "no", "name": "Pia", "email": "pia@example.test",
                         "what_happened": "My file was emailed to the wrong person", "information_involved": "Health",
                         "occurred_on": "2026-11-30", "desired_outcome": "An apology" });
    let (status, out) = sf
        .post(Some(&sf.network()), None, &payload("privacy_complaint", fields.clone()))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.row(id_of(&out)).await.4, fields);
    let (what, name, occurred): (String, Option<String>, Option<chrono::NaiveDate>) = sqlx::query_as(
        "select what_happened, complainant_name, occurred_on from public.privacy_complaints where tenant_id = $1",
    )
    .bind(platform)
    .fetch_one(&sf.admin)
    .await
    .unwrap();
    assert_eq!(
        (what.as_str(), name.as_deref(), occurred),
        (
            "My file was emailed to the wrong person",
            Some("Pia"),
            chrono::NaiveDate::from_ymd_opt(2026, 11, 30)
        )
    );

    // A reimbursement makes its claim, awaiting approval: the amount as the form wrote it, the receipt's date.
    let fields = json!({ "name": "Rob", "email": "Rob@Example.test", "participant_name": "Rob", "supplier": "Chemist",
                         "amount": "$1,234.50", "service_date": "2026-12-02", "receipt_number": "R-77",
                         "description": "Continence aids" });
    let (status, out) = sf
        .post(Some(&sf.network()), None, &payload("reimbursement", fields))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let id = id_of(&out);
    assert_eq!(out["attachment"], "none");
    type Claim = (
        Uuid,
        Option<Uuid>,
        i64,
        Option<String>,
        Option<chrono::NaiveDate>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        String,
    );
    let claim: Claim = sqlx::query_as(
        "select tenant_id, participant_id, claimable_amount_cents, receipt_number, payment_date, evidence_ref, reason, \
                submitted_by_email, submitted_by_name, status \
           from public.reimbursements where submission_id = $1",
    )
    .bind(id)
    .fetch_one(&sf.admin)
    .await
    .unwrap();
    assert_eq!(
        claim,
        (
            platform,
            None,
            123_450,
            Some("R-77".into()),
            chrono::NaiveDate::from_ymd_opt(2026, 12, 2),
            None,
            Some("Continence aids".into()),
            Some("rob@example.test".into()),
            Some("Rob".into()),
            "submitted".into()
        )
    );
    // a date shaped right that is not a date is left empty, and the claim is still made
    let fields = json!({ "name": "Rob", "amount": "12", "service_date": "2026-02-30", "description": "Taxi" });
    let (status, out) = sf
        .post(Some(&sf.network()), None, &payload("reimbursement", fields))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let (cents, date): (i64, Option<chrono::NaiveDate>) = sqlx::query_as(
        "select claimable_amount_cents, payment_date from public.reimbursements where submission_id = $1",
    )
    .bind(id_of(&out))
    .fetch_one(&sf.admin)
    .await
    .unwrap();
    assert_eq!((cents, date), (1200, None));
    sf.done().await;
}

#[tokio::test]
async fn feedback_and_complaints_go_to_their_own_table() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let marker = format!("feedback {}", Uuid::new_v4());
    for (fields, want) in [
        (
            json!({ "feedback_type": "complaint", "involvement": "family_or_carer", "name": "Fay", "email": "Fay@Example.test",
                    "phone": "0400", "message": format!("{marker} 1"), "confidential": "true" }),
            (
                "complaint",
                Some("family_or_carer"),
                Some("Fay"),
                Some("fay@example.test"),
                true,
            ),
        ),
        (
            // a type or connection the form does not offer is plain feedback, from nobody in particular
            json!({ "feedback_type": "praise", "involvement": "inspector", "message": format!("{marker} 2"), "confidential": "no" }),
            ("feedback", None, None, None, false),
        ),
    ] {
        let text = fields["message"].as_str().unwrap().to_string();
        let (status, out) = sf.post(Some(&sf.network()), None, &payload("feedback", fields)).await;
        assert_eq!((status, out), (StatusCode::OK, json!({ "ok": true })));
        let row: (Uuid, String, Option<String>, Option<String>, Option<String>, bool) = sqlx::query_as(
            "select tenant_id, submission_type::text, involvement::text, name, email, is_confidential \
               from public.feedback_submissions where body = $1",
        )
        .bind(&text)
        .fetch_one(&sf.admin)
        .await
        .unwrap();
        assert_eq!(
            (
                row.0,
                row.1.as_str(),
                row.2.as_deref(),
                row.3.as_deref(),
                row.4.as_deref(),
                row.5
            ),
            (platform, want.0, want.1, want.2, want.3, want.4)
        );
    }
    sf.done().await;
}

#[tokio::test]
async fn documents_are_stored_held_for_the_scan_and_attributed() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let docx = word_zip();
    /// A form type, its fields, its document (name, declared type, bytes), the field the path is recorded in,
    /// and the type the document is stored as.
    type Case<'a> = (&'a str, Value, (&'a str, &'a str, &'a [u8]), &'a str, &'a str);
    let cases: [Case; 4] = [
        (
            "ndis_intake",
            json!({ "first_name": "Ivy", "phone": "0400", "plan_file": "elsewhere/secret.pdf", "plan_file_name": "x" }),
            ("My NDIS Plan.docx", "application/octet-stream", docx.as_slice()),
            "plan_file",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ),
        (
            "reimbursement",
            json!({ "name": "Rob", "amount": "20", "description": "Taxi to therapy", "claim_file": "claims/other/x.pdf" }),
            ("receipt.PDF", "application/pdf", PDF),
            "claim_file",
            "application/pdf",
        ),
        (
            "plan_review",
            json!({ "name": "Pam", "description": "Needs changed" }),
            ("letter.png", "image/png", PNG),
            "claim_file",
            "image/png",
        ),
        (
            "provider_invoice",
            json!({ "provider_name": "Allied", "abn": "1", "email": "a@b.co", "participant_name": "P", "notes": "1 hour" }),
            ("invoice.jpg", "image/jpeg", JPEG),
            "claim_file",
            "image/jpeg",
        ),
    ];
    for (form_type, fields, (name, declared, bytes), key, mimetype) in cases {
        let (status, out) = sf
            .post_form(
                Some(&sf.network()),
                &payload(form_type, fields),
                Some((name, declared, bytes)),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{form_type}: {out}");
        let id = id_of(&out);
        assert_eq!(out, json!({ "ok": true, "id": id, "attachment": "stored" }));
        let stored = sf.row(id).await.4;
        let path = stored[key].as_str().expect("the path is recorded").to_string();
        let folder = if form_type == "ndis_intake" {
            "ndis-intake"
        } else {
            "claims"
        };
        let parts: Vec<&str> = path.split('/').collect();
        let extension = name.rsplit_once('.').unwrap().1.to_lowercase();
        assert_eq!(
            (parts.len(), parts[0], parts[1]),
            (3, folder, id.to_string().as_str()),
            "{path}"
        );
        assert!(parts[2].ends_with(&format!(".{extension}")), "{path}");
        assert_eq!(stored[format!("{key}_name")], json!(name), "the name it was sent under");
        // the file's row, as the service, with the extension's type whatever the browser declared
        let (owner, recorded_type, size, version) = sf.object(&path).await.expect("the file's row");
        assert_eq!(
            (owner, recorded_type.as_str(), size),
            (None, mimetype, bytes.len() as i64)
        );
        let kept = sf
            .shelf
            .objects
            .lock()
            .unwrap()
            .get(&format!("/pc-test/intake-uploads/{version}"))
            .cloned();
        assert_eq!(kept.as_deref(), Some(bytes), "the bytes are in the store");
        // held for the scan, and attributed to the organisation and submission
        let (scan, tenant, submission, sha, declared_type, scanned_size) = sf.scan(&path).await.expect("a scan entry");
        assert_eq!(
            (
                scan.as_str(),
                tenant,
                submission,
                declared_type.as_deref(),
                scanned_size
            ),
            (
                "pending",
                Some(platform),
                Some(id),
                Some(extension.as_str()),
                Some(bytes.len() as i64)
            )
        );
        assert_eq!(sha, Some(sha256(bytes)));
        if form_type == "reimbursement" {
            let evidence: Option<String> =
                sqlx::query_scalar("select evidence_ref from public.reimbursements where submission_id = $1")
                    .bind(id)
                    .fetch_one(&sf.admin)
                    .await
                    .unwrap();
            assert_eq!(evidence.as_deref(), Some(path.as_str()));
        }
    }

    // The rows that go with a stored document are written under the service's own time limits (15 seconds a
    // statement), not the store's (5).
    let marker = format!("limits {}", Uuid::new_v4());
    sf.on_insert(
        "form_submissions",
        &format!("new.payload->>'description' = '{marker}' and current_setting('statement_timeout') <> '15s'"),
        "raise exception 'written under another time limit'",
    )
    .await;
    let (status, out) = sf
        .post_form(
            Some(&sf.network()),
            &payload("reimbursement", json!({ "description": marker, "amount": "3" })),
            Some(("r.pdf", "application/pdf", PDF)),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["attachment"], "stored");

    // A form that takes no document stores none, even if one is sent.
    let puts = sf.shelf.count("PUT");
    let (status, out) = sf
        .post_form(
            Some(&sf.network()),
            &payload("enquiry", json!({ "message": "hello" })),
            Some(("a.pdf", "application/pdf", PDF)),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["attachment"], "none");
    assert_eq!(sf.shelf.count("PUT"), puts);

    // If the store fails, the submission still stands and the answer says the file did not.
    sf.shelf.fail_puts.store(true, Ordering::Relaxed);
    let (status, out) = sf
        .post_form(
            Some(&sf.network()),
            &payload("reimbursement", json!({ "amount": "5", "description": "Parking" })),
            Some(("r.pdf", "application/pdf", PDF)),
        )
        .await;
    sf.shelf.fail_puts.store(false, Ordering::Relaxed);
    assert_eq!(status, StatusCode::OK, "{out}");
    let id = id_of(&out);
    assert_eq!(out, json!({ "ok": true, "id": id, "attachment": "failed" }));
    assert!(sf.row(id).await.4.get("claim_file").is_none());
    let events: Vec<String> = sf.events(id).await.into_iter().map(|e| e.0).collect();
    assert_eq!(events, ["attachment_failed", "received"]);
    sf.done().await;
}

#[tokio::test]
async fn refusals_store_nothing_and_count_nothing() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let address = sf.network();
    let bucket = sf.last_network();
    let marker = format!("refused {}", Uuid::new_v4());
    let message = json!({ "message": marker });
    let json_cases = [
        (json!({ "fields": message }), "invalid_form_type"),
        (payload("complaint", message.clone()), "invalid_form_type"),
        (payload("enquiry", json!({ "name": marker })), "empty_submission"),
        (
            payload("enquiry", json!({ "message": marker, "email": "nobody@nowhere" })),
            "invalid_email",
        ),
        (payload("provider_invoice", json!({ "notes": marker })), "file_required"),
        (
            payload(
                "reimbursement",
                json!({ "description": marker, "amount": "1".repeat(25) }),
            ),
            "invalid_amount",
        ),
        (
            payload(
                "job_application",
                json!({ "message": marker, "name": "Al", "email": "a@b.co", "position_id": "x" }),
            ),
            "invalid_position",
        ),
        (
            payload(
                "job_application",
                json!({ "message": marker, "email": "a@b.co", "position_id": Uuid::new_v4() }),
            ),
            "name_and_email_required",
        ),
    ];
    for (body, code) in json_cases {
        let (status, out) = sf.post(Some(&address), None, &body).await;
        assert_eq!(
            (status, out),
            (StatusCode::BAD_REQUEST, json!({ "error": code })),
            "{body}"
        );
    }
    let raw = |body: &'static str| {
        request(Some(&address), None, "application/json")
            .body(Body::from(body))
            .unwrap()
    };
    for body in ["{", "null", "[1]"] {
        assert_eq!(
            sf.send(raw(body)).await,
            (StatusCode::BAD_REQUEST, json!({ "error": "bad_json" })),
            "{body}"
        );
    }
    // 20,000 characters is the most, as before
    let long = json!({ "formType": "enquiry", "fields": { "message": "x".repeat(20_000) } }).to_string();
    let (status, out) = sf
        .send(
            request(Some(&address), None, "application/json")
                .body(Body::from(long))
                .unwrap(),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "payload_too_large" }))
    );
    // a form that cannot be read
    let (status, out) = sf
        .send(
            request(Some(&address), None, "multipart/form-data; boundary=nothere")
                .body(Body::from("garbage"))
                .unwrap(),
        )
        .await;
    assert_eq!((status, out), (StatusCode::BAD_REQUEST, json!({ "error": "bad_form" })));
    // a document before the form's own fields
    let boundary = "b0undary";
    let body = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.pdf\"\r\n\r\n%PDF\r\n\
         --{boundary}\r\nContent-Disposition: form-data; name=\"payload\"\r\n\r\n{}\r\n--{boundary}--\r\n",
        payload("reimbursement", message.clone())
    );
    let (status, out) = sf
        .send(
            request(
                Some(&address),
                None,
                &format!("multipart/form-data; boundary={boundary}"),
            )
            .body(Body::from(body))
            .unwrap(),
        )
        .await;
    assert_eq!((status, out), (StatusCode::BAD_REQUEST, json!({ "error": "bad_form" })));

    // Documents: a type not taken, bytes that are not what the name says, a Word document that is not one.
    let puts = sf.shelf.count("PUT");
    let spreadsheet = zip_without_word();
    for (file, code) in [
        (("tool.exe", "application/pdf", PDF), "invalid_file"),
        (("page.html", "text/html", b"<html>".as_slice()), "invalid_file"),
        (("scan.pdf", "application/pdf", PNG), "invalid_file_content"),
        (("photo.png", "image/png", &PNG[..4]), "invalid_file_content"),
        (
            ("letter.docx", "application/zip", spreadsheet.as_slice()),
            "invalid_file_content",
        ),
    ] {
        let body = payload("reimbursement", json!({ "description": marker, "amount": "1" }));
        let (status, out) = sf.post_form(Some(&address), &body, Some(file)).await;
        assert_eq!(
            (status, out),
            (StatusCode::BAD_REQUEST, json!({ "error": code })),
            "{:?}",
            file.0
        );
    }
    // an empty document is no document, and the provider invoice needs one
    let body = payload("provider_invoice", json!({ "notes": marker }));
    let (status, out) = sf
        .post_form(Some(&address), &body, Some(("inv.pdf", "application/pdf", b"")))
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "file_required" }))
    );
    assert_eq!(sf.shelf.count("PUT"), puts, "nothing refused was stored");

    for field in ["message", "description", "notes"] {
        assert_eq!(sf.stored_with(platform, field, &marker).await, 0, "{field}");
    }
    // Only the requests whose document turned out wrong (and the empty one) were counted: they had passed every
    // check that can be made before the document is read.
    assert_eq!(sf.counted(&bucket).await, 4);
    sf.done().await;
}

#[tokio::test]
async fn the_honeypot_answers_ok_and_stores_nothing() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let address = sf.network();
    let bucket = sf.last_network();
    let marker = format!("bot {}", Uuid::new_v4());
    let mut body = payload("enquiry", json!({ "message": marker }));
    body["hp"] = json!("https://cheap-pills.example");
    assert_eq!(
        sf.post(Some(&address), None, &body).await,
        (StatusCode::OK, json!({ "ok": true }))
    );
    let mut body = payload("reimbursement", json!({ "description": marker, "amount": "3" }));
    body["hp"] = json!("filled");
    let (status, out) = sf
        .post_form(Some(&address), &body, Some(("r.pdf", "application/pdf", PDF)))
        .await;
    assert_eq!((status, out), (StatusCode::OK, json!({ "ok": true })));
    let mut body = payload("feedback", json!({ "message": marker }));
    body["hp"] = json!("x");
    assert_eq!(
        sf.post(Some(&address), None, &body).await,
        (StatusCode::OK, json!({ "ok": true }))
    );
    assert_eq!(sf.stored_with(platform, "message", &marker).await, 0);
    assert_eq!(sf.stored_with(platform, "description", &marker).await, 0);
    let feedback: i64 = sqlx::query_scalar("select count(*) from public.feedback_submissions where body = $1")
        .bind(&marker)
        .fetch_one(&sf.admin)
        .await
        .unwrap();
    assert_eq!(feedback, 0);
    assert_eq!(sf.shelf.count("PUT"), 0);
    assert_eq!(sf.counted(&bucket).await, 0);
    sf.done().await;
}

#[tokio::test]
async fn an_oversized_body_is_refused_before_it_is_read_in_full() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;

    // JSON of no stated length that never ends: refused once past what 20,000 characters can take
    let (body, taken) = endless(
        br#"{"formType":"enquiry","fields":{"message":""#.to_vec(),
        vec![b'a'; 8 * 1024],
        Pace::Flood,
    );
    let (status, out) = sf
        .send(
            request(Some(&sf.network()), None, "application/json")
                .body(body)
                .unwrap(),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "payload_too_large" }))
    );
    let read = taken.load(Ordering::Relaxed);
    assert!(read <= 60_000 + 16 * 1024, "{read}");

    // a stated length over the limit: refused before a byte is read
    for (content_type, code, stated) in [
        ("application/json", "payload_too_large", "60001"),
        ("multipart/form-data; boundary=x", "file_too_large", "20000000"),
    ] {
        let (body, taken) = endless(b"{".to_vec(), vec![b'a'; 1024], Pace::Flood);
        let (status, out) = sf
            .send(
                request(Some(&sf.network()), None, content_type)
                    .header("content-length", stated)
                    .body(body)
                    .unwrap(),
            )
            .await;
        assert_eq!((status, out), (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": code })));
        assert_eq!(taken.load(Ordering::Relaxed), 0, "{content_type}");
    }

    // A document that never ends: refused once it passes 10 MB, while it is still arriving. Arriving a piece at a
    // time, the document's own limit stops it; all there at once, the request's (10 MB and the rest of the form).
    let (content_type, mut prefix) = multipart(
        &payload("reimbursement", json!({ "description": "big", "amount": "1" })),
        Some(("big.pdf", "application/pdf", b"%PDF-1.7 ")),
    );
    // keep everything up to the document's first bytes; the rest of the document never stops coming
    let last = prefix.windows(2).rposition(|w| w == b"\r\n").unwrap();
    let cut = prefix[..last].windows(2).rposition(|w| w == b"\r\n").unwrap();
    prefix.truncate(cut);
    assert!(prefix.ends_with(b"%PDF-1.7 "));
    let chunk = 64 * 1024;
    let puts = sf.shelf.count("PUT");
    for (pace, most) in [
        (Pace::Paced, MAX_FILE + 2 * chunk + prefix.len()),
        (Pace::Flood, MAX_REQUEST + chunk),
    ] {
        let (body, taken) = endless(prefix.clone(), vec![b'x'; chunk], pace);
        let (status, out) = sf
            .send(request(Some(&sf.network()), None, &content_type).body(body).unwrap())
            .await;
        assert_eq!(
            (status, out),
            (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "file_too_large" }))
        );
        let read = taken.load(Ordering::Relaxed);
        assert!(read > MAX_FILE && read <= most, "{read}");
    }
    assert_eq!(sf.shelf.count("PUT"), puts);
    sf.done().await;
}

#[tokio::test]
async fn a_network_holds_at_most_two_large_forms_at_once() {
    let sf = world().await;
    let address = sf.network();
    let stalled_form = |address: &str| {
        let (body, _) = endless(b"--x\r\n".to_vec(), Vec::new(), Pace::Stall);
        request(Some(address), None, "multipart/form-data; boundary=x")
            .body(body)
            .unwrap()
    };
    // two forms of no stated length that stop arriving: each holds one of the network's shares
    let mut stalled = Vec::new();
    for _ in 0..2 {
        let (state, req) = (sf.state.clone(), stalled_form(&address));
        stalled.push(tokio::spawn(async move { app(state).oneshot(req).await }));
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (status, out) = sf.send(stalled_form(&address)).await;
    assert_eq!(
        (status, out),
        (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "too_many_uploads" }))
    );
    // another network is not held up
    let (state, req) = (sf.state.clone(), stalled_form(&sf.network()));
    let reading = tokio::spawn(async move { app(state).oneshot(req).await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!reading.is_finished(), "it is being read, not refused");
    reading.abort();
    for task in stalled {
        task.abort();
    }
    // the shares are given back with the requests
    tokio::time::sleep(Duration::from_millis(100)).await;
    let (state, req) = (sf.state.clone(), stalled_form(&address));
    let again = tokio::spawn(async move { app(state).oneshot(req).await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!again.is_finished(), "a share was free again");
    again.abort();
    sf.done().await;
}

#[tokio::test]
async fn a_network_may_submit_ten_an_hour_and_feedback_ten_while_its_forms_last() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    let limited = (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "rate_limited" }));
    let send = |address: String, form_type: &'static str, i: usize| {
        // (each form keeps the one it takes)
        let text = format!("{form_type} {i}");
        let body = payload(form_type, json!({ "message": text, "description": text }));
        let sf = &sf;
        async move { sf.post(Some(&address), None, &body).await }
    };

    // Feedback has its own 10, under the edge function's own name for it, and does not use up the forms'.
    let address = sf.network();
    for i in 0..10 {
        let (status, out) = send(address.clone(), "feedback", i).await;
        assert_eq!(status, StatusCode::OK, "{i}: {out}");
    }
    assert_eq!(send(address.clone(), "feedback", 10).await, limited);
    for i in 0..10 {
        let (status, out) = send(address.clone(), "enquiry", i).await;
        assert_eq!(status, StatusCode::OK, "{i}: {out}");
    }
    assert_eq!(send(address.clone(), "incident", 10).await, limited);
    // another address in the same IPv6 /64 is the same network; another network is not
    let neighbour = address.rsplit_once("::").map(|(p, _)| format!("{p}::beef")).unwrap();
    assert_eq!(send(neighbour, "enquiry", 11).await.0, StatusCode::TOO_MANY_REQUESTS);

    // A network that has used up the forms' 10 may send no feedback either, as before (the edge function counted
    // the network's stored submissions before it took feedback); that refusal uses none of feedback's 10.
    let other = sf.network();
    let bucket = sf.last_network();
    for i in 0..10 {
        let (status, out) = send(other.clone(), "enquiry", i).await;
        assert_eq!(status, StatusCode::OK, "{i}: {out}");
    }
    assert_eq!(send(other.clone(), "feedback", 0).await, limited);
    let feedback_counted: i64 = sqlx::query_scalar(
        "select count(*) from public.rate_limit_log where identifier = $1 and endpoint = 'submit-form:feedback:ip'",
    )
    .bind(&bucket)
    .fetch_one(&sf.admin)
    .await
    .unwrap();
    assert_eq!(feedback_counted, 0);
    let (status, out) = send(sf.network(), "feedback", 0).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    sf.done().await;
}

#[tokio::test]
async fn a_burst_from_one_network_gets_exactly_its_allowance() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let address = sf.network();
    let marker = format!("burst {}", Uuid::new_v4());
    let mut tasks = Vec::new();
    for _ in 0..16 {
        let req = request(Some(&address), None, "application/json")
            .body(Body::from(payload("enquiry", json!({ "message": marker })).to_string()))
            .unwrap();
        let state = sf.state.clone();
        tasks.push(tokio::spawn(async move {
            let res = app(state).oneshot(req).await.unwrap();
            let status = res.status();
            let bytes = res.into_body().collect().await.unwrap().to_bytes();
            (status, serde_json::from_slice::<Value>(&bytes).unwrap())
        }));
    }
    let (mut ok, mut limited) = (0, 0);
    for task in tasks {
        let (status, out) = task.await.unwrap();
        match status {
            StatusCode::OK => {
                ok += 1;
                sf.submissions.lock().unwrap().push(id_of(&out));
            }
            StatusCode::TOO_MANY_REQUESTS => limited += 1,
            other => panic!("{other}: {out}"),
        }
    }
    assert_eq!((ok, limited), (10, 6));
    assert_eq!(sf.stored_with(platform, "message", &marker).await, 10);
    sf.done().await;
}

#[tokio::test]
async fn a_made_up_forwarded_for_does_not_change_the_network() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    let address = sf.network();
    for i in 0..12 {
        // what the sender wrote comes first; the hosting layer appends what it saw
        let header = format!("198.51.100.{i}, 203.0.113.{i}, {address}");
        let (status, out) = sf
            .post(Some(&header), None, &payload("enquiry", json!({ "message": "spoof" })))
            .await;
        if i < 10 {
            assert_eq!(status, StatusCode::OK, "{i}: {out}");
            let ip = sf.row(id_of(&out)).await.8;
            assert!(
                same_address(ip.as_deref(), &address),
                "the address the hosting layer saw: {ip:?}"
            );
        } else {
            assert_eq!(
                (status, out),
                (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "rate_limited" }))
            );
        }
    }
    sf.done().await;
}

#[tokio::test]
async fn a_request_with_no_address_shares_the_unknown_allowance() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    sqlx::query("delete from public.rate_limit_log where identifier = 'unknown' and endpoint like 'submit-form%'")
        .execute(&sf.admin)
        .await
        .unwrap();
    sf.networks.lock().unwrap().push("unknown".into());
    for i in 0..11 {
        let (status, out) = sf
            .post(None, None, &payload("enquiry", json!({ "message": "no address" })))
            .await;
        if i < 10 {
            assert_eq!(status, StatusCode::OK, "{i}: {out}");
            assert_eq!(sf.row(id_of(&out)).await.8, None, "no address is stored");
        } else {
            assert_eq!(
                (status, out),
                (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "rate_limited" }))
            );
        }
    }
    sf.done().await;
}

#[tokio::test]
async fn a_repeat_is_dropped_only_from_the_same_browser() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let key = Uuid::new_v4().to_string();
    let marker = format!("repeat {}", Uuid::new_v4());
    let mut body = payload("reimbursement", json!({ "description": marker, "amount": "9.90" }));
    body["idempotencyKey"] = json!(key);
    let file = Some(("r.pdf", "application/pdf", PDF));

    let home = sf.network();
    let (status, first) = sf.post_form(Some(&home), &body, file).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(first["attachment"], "stored");
    // the same browser trying again (a double click, a retry): received once
    let (status, again) = sf.post_form(Some(&home), &body, file).await;
    assert_eq!(
        (status, again),
        (StatusCode::OK, json!({ "ok": true, "deduped": true }))
    );
    assert_eq!(sf.stored_with(platform, "description", &marker).await, 1);
    let claims: i64 = sqlx::query_scalar("select count(*) from public.reimbursements where reason = $1")
        .bind(&marker)
        .fetch_one(&sf.admin)
        .await
        .unwrap();
    assert_eq!(claims, 1);
    assert!(
        sf.store_holds(1).await,
        "the repeat's bytes were taken out again: {:?}",
        sf.shelf.keys()
    );
    let stored_key = sf.row(id_of(&first)).await.6.unwrap();
    assert!(
        stored_key.starts_with("sf1:") && !stored_key.contains(&key),
        "{stored_key}"
    );

    // Someone else using the same key (guessed, or reused by a script) from another network is not dropped.
    let (status, other) = sf.post_form(Some(&sf.network()), &body, file).await;
    assert_eq!(status, StatusCode::OK, "{other}");
    assert_ne!(other["id"], first["id"]);
    assert_eq!(other["attachment"], "stored");
    // ...nor is the same key on another form from the same network.
    let mut review = payload("plan_review", json!({ "description": marker }));
    review["idempotencyKey"] = json!(key);
    let (status, out) = sf.post(Some(&home), None, &review).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.stored_with(platform, "description", &marker).await, 3);
    sf.done().await;
}

#[tokio::test]
async fn a_failure_part_way_leaves_nothing() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let marker = format!("fail {}", Uuid::new_v4());
    // the claim is the last row written: it fails after the submission, its event, the file and its scan entry
    sf.fail_inserts("reimbursements", "reason", &marker).await;
    let document = format!("%PDF-1.7 {marker}").into_bytes();
    let body = payload("reimbursement", json!({ "description": marker, "amount": "40" }));
    let (status, out) = sf
        .post_form(
            Some(&sf.network()),
            &body,
            Some(("r.pdf", "application/pdf", &document)),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "server_error" }))
    );
    assert_eq!(sf.shelf.count("PUT"), 1, "the file was stored on the way");
    assert!(sf.store_holds(0).await, "and taken out again: {:?}", sf.shelf.keys());
    assert_eq!(sf.stored_with(platform, "description", &marker).await, 0);
    let leftovers: (i64, i64, i64) = sqlx::query_as(
        "select (select count(*) from public.submission_events where tenant_id = $1), \
                (select count(*) from public.upload_scans where bucket = 'intake-uploads' and sha256 = $2), \
                (select count(*) from storage.objects where bucket_id = 'intake-uploads' \
                    and (metadata->>'size')::bigint = $3 and created_at > now() - interval '5 minutes' \
                    and name like 'claims/%' \
                    and not exists (select 1 from public.form_submissions f where f.id::text = split_part(name, '/', 2)))",
    )
    .bind(platform)
    .bind(sha256(&document))
    .bind(document.len() as i64)
    .fetch_one(&sf.admin)
    .await
    .unwrap();
    assert_eq!(leftovers, (0, 0, 0));

    // A job application whose applicant cannot be made leaves no submission behind either.
    let (org, position) = sf.employer("open").await;
    let name = format!("Applicant {}", Uuid::new_v4().simple());
    sf.fail_inserts("applicants", "name", &name).await;
    let body = payload(
        "job_application",
        json!({ "position_id": position, "name": name, "email": "a@b.co", "message": "Hire me" }),
    );
    let (status, out) = sf.post(Some(&sf.network()), None, &body).await;
    assert_eq!(
        (status, out),
        (StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "server_error" }))
    );
    assert_eq!(sf.stored_with(org, "name", &name).await, 0);
    sf.done().await;
}

#[tokio::test]
async fn a_signed_in_participant_is_linked_to_their_own_record() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let provider = sf.tenant().await;
    let claim_of = |id: Uuid| {
        let admin = sf.admin.clone();
        async move {
            sqlx::query_scalar::<_, Option<Uuid>>(
                "select participant_id from public.reimbursements where submission_id = $1",
            )
            .bind(id)
            .fetch_one(&admin)
            .await
            .unwrap()
        }
    };

    // A participant whose record is their provider's (as a participant portal login's is): their plan review and
    // their claim, which go to the platform, are linked to it, so their provider and their portal see them.
    // (Of two active records the oldest; a deleted one is never linked.)
    // (A deleted record in another organisation does not count as being there.)
    let elsewhere = sf.tenant().await;
    let person: Person = sf.person(Some(provider), &[]).await;
    sf.client(provider, Some(person.id), "active", "2020-01-01", None).await;
    for tenant in [provider, elsewhere] {
        let gone = sf.client(tenant, Some(person.id), "active", "2017-01-01", None).await;
        sf.raw(
            "update public.clients set deleted_at = now() where id = $1",
            vec![Arg::Id(gone)],
        )
        .await;
    }
    let theirs = sf.client(provider, Some(person.id), "active", "2018-01-01", None).await;
    let review = payload("plan_review", json!({ "description": "My plan ends soon" }));
    let (status, out) = sf.post(Some(&sf.network()), Some(&person.token), &review).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.row(id_of(&out)).await.2, Some(theirs));
    let claim = payload("reimbursement", json!({ "description": "Taxi", "amount": "12" }));
    let (status, out) = sf.post(Some(&sf.network()), Some(&person.token), &claim).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let id = id_of(&out);
    assert_eq!((sf.row(id).await.2, claim_of(id).await), (Some(theirs), Some(theirs)));

    // Records with two providers, none where the submission goes: which provider it is for cannot be told, and
    // linking one would show it to that provider, so neither is (the edge function linked none of two either).
    let torn: Person = sf.person(Some(provider), &[]).await;
    sf.client(provider, Some(torn.id), "active", "2020-01-01", None).await;
    sf.client(elsewhere, Some(torn.id), "pending", "2019-01-01", None).await;
    let (status, out) = sf.post(Some(&sf.network()), Some(&torn.token), &claim).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let id = id_of(&out);
    assert_eq!((sf.row(id).await.2, claim_of(id).await), (None, None));

    // A participant who moved provider: linked to the one they are with now, never the one they left, which sees
    // nothing they send once they have left it.
    let moved: Person = sf.person(Some(provider), &[]).await;
    sf.client(provider, Some(moved.id), "inactive", "2015-01-01", None)
        .await;
    let now_with = sf
        .client(elsewhere, Some(moved.id), "pending", "2025-01-01", None)
        .await;
    let (status, out) = sf.post(Some(&sf.network()), Some(&moved.token), &review).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.row(id_of(&out)).await.2, Some(now_with));
    // (also from the platform's own care, where the submission goes)
    let moved: Person = sf.person(Some(provider), &[]).await;
    sf.client(platform, Some(moved.id), "inactive", "2015-01-01", None)
        .await;
    let now_with = sf.client(provider, Some(moved.id), "active", "2025-01-01", None).await;
    let (status, out) = sf.post(Some(&sf.network()), Some(&moved.token), &review).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.row(id_of(&out)).await.2, Some(now_with));
    let left: Person = sf.person(Some(provider), &[]).await;
    sf.client(provider, Some(left.id), "inactive", "2015-01-01", None).await;
    let (status, out) = sf.post(Some(&sf.network()), Some(&left.token), &review).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.row(id_of(&out)).await.2, None);

    // Someone with a current record where the submission goes is linked to one there first, whatever their
    // others; there, the active one before an older one that is not.
    let person: Person = sf.person(Some(platform), &[]).await;
    sf.client(provider, Some(person.id), "active", "2010-01-01", None).await;
    sf.client(platform, Some(person.id), "inactive", "2021-01-01", None)
        .await;
    let mine = sf.client(platform, Some(person.id), "active", "2024-01-01", None).await;
    let (status, out) = sf.post(Some(&sf.network()), Some(&person.token), &review).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.row(id_of(&out)).await.2, Some(mine));

    // Their own record, not the participant whose NDIS number the form carries.
    let n = u32::from_be_bytes(Uuid::new_v4().as_bytes()[..4].try_into().unwrap()) % 10_000_000;
    let digits = format!("44{n:07}");
    sf.client(platform, None, "active", "2024-01-01", Some(&digits)).await;
    for form_type in ["plan_review", "reimbursement"] {
        let body = payload(
            form_type,
            json!({ "ndis_number": digits, "description": "Mine", "amount": "5" }),
        );
        let (status, out) = sf.post(Some(&sf.network()), Some(&person.token), &body).await;
        assert_eq!(status, StatusCode::OK, "{out}");
        let id = id_of(&out);
        assert_eq!(sf.row(id).await.2, Some(mine), "{form_type}");
        if form_type == "reimbursement" {
            assert_eq!(claim_of(id).await, Some(mine));
        }
    }

    // A job application is about no one's care: it is linked to no one, not even at the employer.
    let (org, position) = sf.employer("open").await;
    sf.client(org, Some(person.id), "active", "2024-01-01", None).await;
    let body = payload(
        "job_application",
        json!({ "position_id": position, "name": "Jo Bloggs", "email": "jo@example.test", "message": "Hire me" }),
    );
    let (status, out) = sf.post(Some(&sf.network()), Some(&person.token), &body).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.row(id_of(&out)).await.2, None);

    // the public key, a token that is not one, and an ended session are all no one: nothing is linked
    let stranger = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bm90IGEgc2lnbmF0dXJl";
    sf.sign_out(&person).await;
    for bearer in [ANON_KEY, stranger, person.token.as_str()] {
        let (status, out) = sf.post(Some(&sf.network()), Some(bearer), &review).await;
        assert_eq!(status, StatusCode::OK, "{out}");
        assert_eq!(sf.row(id_of(&out)).await.2, None);
    }
    sf.done().await;
}

#[tokio::test]
async fn an_ndis_number_links_a_claim_to_that_participant_as_before() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let elsewhere = sf.tenant().await;
    let n = u32::from_be_bytes(Uuid::new_v4().as_bytes()[..4].try_into().unwrap()) % 10_000_000;
    let digits = format!("43{n:07}");
    let theirs = sf.client(platform, None, "active", "2024-01-01", Some(&digits)).await;
    let spaced = format!("{} {} {}", &digits[..3], &digits[3..6], &digits[6..]);
    let (status, out) = sf
        .post(
            Some(&sf.network()),
            None,
            &payload("plan_review", json!({ "ndis_number": spaced, "description": "Review" })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.row(id_of(&out)).await.2, Some(theirs));
    let (status, out) = sf
        .post(
            Some(&sf.network()),
            None,
            &payload(
                "reimbursement",
                json!({ "ndis_number": digits, "description": "Taxi", "amount": "10" }),
            ),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let id = id_of(&out);
    let claim: Option<Uuid> =
        sqlx::query_scalar("select participant_id from public.reimbursements where submission_id = $1")
            .bind(id)
            .fetch_one(&sf.admin)
            .await
            .unwrap();
    assert_eq!((sf.row(id).await.2, claim), (Some(theirs), Some(theirs)));
    let looked_up = || async {
        sqlx::query_scalar::<_, i64>(
            "select count(*) from public.audit_logs \
              where tenant_id = $1 and action = 'client_ndis_lookup' and entity_id = $2",
        )
        .bind(platform)
        .bind(theirs)
        .fetch_one(&sf.admin)
        .await
        .unwrap()
    };
    assert_eq!(looked_up().await, 2, "each lookup is on the record");
    // A repeat is dropped, and its lookup, which was made, stays on the record, as before.
    let address = sf.network();
    let body = payload(
        "reimbursement",
        json!({ "ndis_number": digits, "description": "Taxi again", "amount": "10" }),
    );
    let (status, out) = sf.post(Some(&address), None, &body).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        sf.post(Some(&address), None, &body).await,
        (StatusCode::OK, json!({ "ok": true, "deduped": true }))
    );
    assert_eq!(looked_up().await, 4);

    // only within the organisation the submission goes to, and only for the claim forms
    let other_digits = format!("43{:07}", (n + 1) % 10_000_000);
    sf.client(elsewhere, None, "active", "2024-01-01", Some(&other_digits))
        .await;
    let (_, out) = sf
        .post(
            Some(&sf.network()),
            None,
            &payload(
                "plan_review",
                json!({ "ndis_number": other_digits, "description": "R" }),
            ),
        )
        .await;
    assert_eq!(sf.row(id_of(&out)).await.2, None);
    let (_, out) = sf
        .post(
            Some(&sf.network()),
            None,
            &payload(
                "ndis_intake",
                json!({ "first_name": "A", "phone": "1", "ndis_number": digits }),
            ),
        )
        .await;
    assert_eq!(sf.row(id_of(&out)).await.2, None);
    sf.done().await;
}

#[tokio::test]
async fn a_job_application_goes_to_the_organisation_that_published_it() {
    // no platform organisation is needed: the position decides
    let sf = world().await;
    let (org, position) = sf.employer("open").await;
    let fields = json!({ "position_id": position.to_string().to_uppercase(), "applying_for": "Support Worker",
                         "name": "Jo Bloggs", "email": "Jo@Example.test", "phone": "0400 000 000",
                         "message": "Five years in disability support", "resume_link": "https://example.test/jo" });
    let (status, out) = sf
        .post(Some(&sf.network()), None, &payload("job_application", fields.clone()))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let id = id_of(&out);
    assert_eq!(out, json!({ "ok": true, "id": id }));
    let (tenant, form_type, _, email, stored, ..) = sf.row(id).await;
    assert_eq!(
        (tenant, form_type.as_str(), email.as_deref()),
        (org, "job_application", Some("jo@example.test"))
    );
    assert_eq!(stored, fields);
    let applicant: (Uuid, Option<Uuid>, String, Option<String>, Option<String>, Option<String>) = sqlx::query_as(
        "select tenant_id, job_position_id, name, email, phone, source from public.applicants where job_position_id = $1",
    )
    .bind(position)
    .fetch_one(&sf.admin)
    .await
    .unwrap();
    assert_eq!(
        applicant,
        (
            org,
            Some(position),
            "Jo Bloggs".into(),
            Some("jo@example.test".into()),
            Some("0400 000 000".into()),
            Some("Careers page".into())
        )
    );
    assert_eq!(sf.events(id).await.len(), 1);

    // a position that has closed: refused before anything is counted or stored
    let (_, closed) = sf.employer("closed").await;
    let other = sf.network();
    let bucket = sf.last_network();
    let mut body = payload("job_application", fields);
    body["fields"]["position_id"] = json!(closed);
    let (status, out) = sf.post(Some(&other), None, &body).await;
    assert_eq!((status, out), (StatusCode::GONE, json!({ "error": "position_closed" })));
    assert_eq!(sf.counted(&bucket).await, 0);
    sf.done().await;
}

#[tokio::test]
async fn only_a_published_article_is_credited_with_the_referral() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let slug = format!("plan-reviews-{}", Uuid::new_v4().simple());
    let draft = format!("draft-{}", Uuid::new_v4().simple());
    for (s, published) in [(&slug, true), (&draft, false)] {
        sf.raw(
            "insert into public.knowledge_articles (tenant_id, title, slug, is_public, is_published) \
             values ($1, 'Plan reviews', $2, true, $3)",
            vec![Arg::Id(platform), Arg::Text(s.to_string()), Arg::Flag(published)],
        )
        .await;
    }
    for (given, want) in [
        (slug.to_uppercase(), Some(slug.clone())),
        (draft.clone(), None),
        ("not a slug!".to_string(), None),
    ] {
        let mut body = payload(
            "participant_referral",
            json!({ "support_needs": "Support coordination" }),
        );
        body["sourceArticle"] = json!(given);
        let (status, out) = sf.post(Some(&sf.network()), None, &body).await;
        assert_eq!(status, StatusCode::OK, "{out}");
        assert_eq!(sf.row(id_of(&out)).await.7, want, "{given}");
    }
    sf.done().await;
}

/// A form of no stated length (as the browser sends it) whose document never stops coming after its first bytes:
/// the request, and the count of bytes taken from its body.
fn endless_document(address: &str, body: &Value, pace: Pace) -> (Request<Body>, Arc<AtomicUsize>) {
    let (content_type, mut prefix) = multipart(body, Some(("big.pdf", "application/pdf", b"%PDF-1.7 ")));
    let last = prefix.windows(2).rposition(|w| w == b"\r\n").unwrap();
    let cut = prefix[..last].windows(2).rposition(|w| w == b"\r\n").unwrap();
    prefix.truncate(cut);
    assert!(prefix.ends_with(b"%PDF-1.7 "));
    let (body, taken) = endless(prefix, vec![b'x'; 64 * 1024], pace);
    (request(Some(address), None, &content_type).body(body).unwrap(), taken)
}

#[tokio::test]
async fn a_page_on_another_site_cannot_post_a_form() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let address = sf.network();
    let bucket = sf.last_network();
    let marker = format!("cross-site {}", Uuid::new_v4());
    let body = payload("enquiry", json!({ "message": marker }));
    // What a page on another site can send without the browser asking this service first: none of the app's
    // headers, and a body the browser deems safe (text, or a form).
    let (form_type, form) = multipart(&body, None);
    for (content_type, bytes) in [
        ("text/plain;charset=UTF-8", body.to_string().into_bytes()),
        (form_type.as_str(), form),
    ] {
        let request = Request::builder()
            .method("POST")
            .uri(URI)
            .header("content-type", content_type)
            .header("origin", "https://elsewhere.example")
            .header("x-forwarded-for", &address)
            .body(Body::from(bytes))
            .unwrap();
        assert_eq!(
            sf.send(request).await,
            (StatusCode::FORBIDDEN, json!({ "error": "forbidden" })),
            "{content_type}"
        );
    }
    assert_eq!(sf.stored_with(platform, "message", &marker).await, 0);
    assert_eq!(sf.counted(&bucket).await, 0);

    // To send them it must ask first, and only the app's own origins are told yes.
    for (origin, allowed) in [("https://elsewhere.example", false), ("https://app.example.test", true)] {
        let preflight = Request::builder()
            .method("OPTIONS")
            .uri(URI)
            .header("origin", origin)
            .header("access-control-request-method", "POST")
            .header(
                "access-control-request-headers",
                "apikey, authorization, content-type, x-client-info",
            )
            .body(Body::empty())
            .unwrap();
        let res = app(sf.state.clone()).oneshot(preflight).await.unwrap();
        let told = res
            .headers()
            .get("access-control-allow-origin")
            .map(|v| v.to_str().unwrap().to_string());
        assert_eq!(told.as_deref(), allowed.then_some(origin), "{origin}");
    }

    // Any one of the app's headers will do (its bearer, here).
    let request = Request::builder()
        .method("POST")
        .uri(URI)
        .header("content-type", "application/json")
        .header("authorization", format!("Bearer {ANON_KEY}"))
        .header("x-forwarded-for", &address)
        .body(Body::from(body.to_string()))
        .unwrap();
    let (status, out) = sf.send(request).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    sf.done().await;
}

#[tokio::test]
async fn a_form_is_taken_in_no_further_than_its_payload_until_it_is_counted() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let address = sf.network();
    let bucket = sf.last_network();
    let marker = format!("ahead {}", Uuid::new_v4());
    // the payload, the framing and the document's headers, and what one read may bring in past them
    let most = 60_000 + 64 * 1024 + 2 * 64 * 1024;

    // A document that comes all at once without end, behind a payload that is refused: only the payload was read.
    let refused = payload(
        "reimbursement",
        json!({ "description": marker, "amount": "1", "email": "nobody@nowhere" }),
    );
    let (request, taken) = endless_document(&address, &refused, Pace::Flood);
    assert_eq!(
        sf.send(request).await,
        (StatusCode::BAD_REQUEST, json!({ "error": "invalid_email" }))
    );
    let read = taken.load(Ordering::Relaxed);
    assert!(read <= most, "{read}");
    assert_eq!(sf.counted(&bucket).await, 0);

    // Behind a form that takes no document, it is never read: the form is received without it.
    let (request, taken) = endless_document(&address, &payload("enquiry", json!({ "message": marker })), Pace::Flood);
    let (status, out) = sf.send(request).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["attachment"], "none");
    let read = taken.load(Ordering::Relaxed);
    assert!(read <= most, "{read}");
    assert_eq!(sf.stored_with(platform, "message", &marker).await, 1);
    sf.done().await;
}

#[tokio::test]
async fn forms_that_stop_arriving_hold_no_upload_place() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    // More forms that stop arriving, each from a network of its own, than there are places for documents (the
    // forms' 4, or storage's 8).
    let mut stalled = Vec::new();
    for _ in 0..10 {
        let (body, _) = endless(b"--x\r\n".to_vec(), Vec::new(), Pace::Stall);
        let req = request(Some(&sf.network()), None, "multipart/form-data; boundary=x")
            .body(body)
            .unwrap();
        let state = sf.state.clone();
        stalled.push(tokio::spawn(async move { app(state).oneshot(req).await }));
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    // A document that may be large (over 64 KB) from someone else is still taken at once.
    let mut big = PDF.to_vec();
    big.resize(100 * 1024, b' ');
    let started = std::time::Instant::now();
    let (status, out) = sf
        .post_form(
            Some(&sf.network()),
            &payload("reimbursement", json!({ "description": "Receipt", "amount": "4" })),
            Some(("r.pdf", "application/pdf", &big)),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["attachment"], "stored");
    assert!(started.elapsed() < Duration::from_secs(4), "{:?}", started.elapsed());
    assert!(
        stalled.iter().all(|t| !t.is_finished()),
        "the others still wait for theirs"
    );
    for task in stalled {
        task.abort();
    }
    sf.done().await;
}

/// A large `fetch-ndis-price-guide` import that never arrives: a signed-in request that holds one of storage's upload
/// places (a manager may have two at once).
fn import_never_arriving(token: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri("/functions/v1/fetch-ndis-price-guide")
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .header("content-length", (1024 * 1024).to_string())
        .body(Body::from_stream(futures_util::stream::pending::<
            Result<Bytes, std::io::Error>,
        >()))
        .unwrap()
}

type Sent = tokio::task::JoinHandle<Result<axum::response::Response, std::convert::Infallible>>;

/// Wait (up to 30 seconds) until `refused` of the requests sent have been answered, then: their answers, and the
/// requests still waiting.
async fn once_refused(sent: Vec<Sent>, refused: usize) -> (Vec<(StatusCode, Value)>, Vec<Sent>) {
    for _ in 0..300 {
        if sent.iter().filter(|t| t.is_finished()).count() >= refused {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // (any other that was going to be answered as well would have been by now)
    tokio::time::sleep(Duration::from_millis(300)).await;
    let (mut answers, mut waiting) = (Vec::new(), Vec::new());
    for task in sent {
        if task.is_finished() {
            let res = task.await.unwrap().unwrap();
            let status = res.status();
            let out: Value = serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
            answers.push((status, out));
        } else {
            waiting.push(task);
        }
    }
    (answers, waiting)
}

#[tokio::test]
async fn forms_documents_have_places_of_their_own() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    let tenant = sf.tenant().await;
    let mut managers = Vec::new();
    for _ in 0..5 {
        managers.push(sf.person(Some(tenant), &["manager"]).await);
    }
    // Nine signed-in imports that never arrive, two from each of four managers and one from a fifth: eight take
    // every one of storage's 8 upload places, and the ninth waits 5 seconds for one and is told it is busy.
    let fill_storage = || async {
        let mut sent = Vec::new();
        for (i, manager) in managers.iter().enumerate() {
            for _ in 0..if i < 4 { 2 } else { 1 } {
                let (state, req) = (sf.state.clone(), import_never_arriving(&manager.token));
                sent.push(tokio::spawn(async move { app(state).oneshot(req).await }));
            }
        }
        let (answers, holding) = once_refused(sent, 1).await;
        assert_eq!(
            answers,
            [(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "error": "busy", "detail": "Too many uploads in progress, try again shortly." })
            )]
        );
        assert_eq!(holding.len(), 8);
        holding
    };

    // While signed-in requests hold every one of storage's places, a public form's large document is still taken
    // at once, in a place of the forms' own.
    let holding = fill_storage().await;
    let mut big = PDF.to_vec();
    big.resize(100 * 1024, b' ');
    let started = std::time::Instant::now();
    let (status, out) = sf
        .post_form(
            Some(&sf.network()),
            &payload("reimbursement", json!({ "description": "Receipt", "amount": "4" })),
            Some(("r.pdf", "application/pdf", &big)),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["attachment"], "stored");
    assert!(started.elapsed() < Duration::from_secs(4), "{:?}", started.elapsed());
    for task in holding {
        task.abort();
    }
    tokio::time::sleep(Duration::from_millis(200)).await;

    // Counted forms whose documents stop arriving, eight from four networks, hold the forms' 4 places and no more:
    // the other four wait for one, and are told the service is busy ...
    let mut sent = Vec::new();
    for _ in 0..4 {
        let address = sf.network();
        for _ in 0..2 {
            let body = payload("reimbursement", json!({ "description": "A slow scan", "amount": "4" }));
            let (req, _) = endless_document(&address, &body, Pace::Stall);
            let state = sf.state.clone();
            sent.push(tokio::spawn(async move { app(state).oneshot(req).await }));
        }
    }
    let (answers, stalled) = once_refused(sent, 4).await;
    assert_eq!(
        answers,
        vec![(StatusCode::SERVICE_UNAVAILABLE, json!({ "error": "busy" })); 4]
    );
    assert_eq!(stalled.len(), 4);
    // ... while every one of storage's 8 places is still free for signed-in requests.
    let holding = fill_storage().await;
    for task in holding.into_iter().chain(stalled) {
        task.abort();
    }
    sf.done().await;
}

#[tokio::test]
async fn a_document_may_be_10_mb_and_no_more() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    let mut document = PDF.to_vec();
    document.resize(MAX_FILE, b'x');
    let body = payload("reimbursement", json!({ "description": "A long scan", "amount": "8" }));
    let (status, out) = sf
        .post_form(
            Some(&sf.network()),
            &body,
            Some(("scan.pdf", "application/pdf", &document)),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["attachment"], "stored");
    let path = sf.row(id_of(&out)).await.4["claim_file"].as_str().unwrap().to_string();
    assert_eq!(sf.object(&path).await.expect("the file's row").2, MAX_FILE as i64);

    let puts = sf.shelf.count("PUT");
    document.push(b'x');
    let (status, out) = sf
        .post_form(
            Some(&sf.network()),
            &body,
            Some(("scan.pdf", "application/pdf", &document)),
        )
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "file_too_large" }))
    );
    assert_eq!(sf.shelf.count("PUT"), puts);
    sf.done().await;
}

#[tokio::test]
async fn a_count_that_cannot_be_made_refuses_the_form() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let address = sf.network();
    let bucket = sf.last_network();
    sf.fail_inserts("rate_limit_log", "identifier", &bucket).await;
    let marker = format!("uncounted {}", Uuid::new_v4());
    let unavailable = (
        StatusCode::SERVICE_UNAVAILABLE,
        json!({ "error": "rate_limit_unavailable" }),
    );
    for form_type in ["enquiry", "feedback"] {
        assert_eq!(
            sf.post(Some(&address), None, &payload(form_type, json!({ "message": marker })))
                .await,
            unavailable,
            "{form_type}"
        );
    }
    assert_eq!(sf.stored_with(platform, "message", &marker).await, 0);
    let feedback: i64 = sqlx::query_scalar("select count(*) from public.feedback_submissions where body = $1")
        .bind(&marker)
        .fetch_one(&sf.admin)
        .await
        .unwrap();
    assert_eq!(feedback, 0);
    sf.done().await;
}

#[tokio::test]
async fn forms_take_turns_to_be_checked() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    // Four forms, from four networks, whose count takes 8 seconds hold every turn.
    let slow: Vec<String> = (0..4).map(|_| sf.network()).collect();
    let buckets: Vec<String> = slow.iter().map(|a| bucket_of(a)).collect();
    let list = buckets.iter().map(|b| format!("'{b}'")).collect::<Vec<_>>().join(", ");
    sf.on_insert(
        "rate_limit_log",
        &format!("new.identifier in ({list})"),
        "perform pg_sleep(8)",
    )
    .await;
    let mut slowed = Vec::new();
    for address in slow {
        let req = request(Some(&address), None, "application/json")
            .body(Body::from(payload("enquiry", json!({ "message": "slow" })).to_string()))
            .unwrap();
        let state = sf.state.clone();
        slowed.push(tokio::spawn(
            async move { app(state).oneshot(req).await.unwrap().status() },
        ));
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    // Another waits a while for its turn, then is asked to try again, without being counted.
    let other = sf.network();
    let bucket = sf.last_network();
    let started = std::time::Instant::now();
    let answer = sf
        .post(Some(&other), None, &payload("enquiry", json!({ "message": "waiting" })))
        .await;
    let waited = started.elapsed();
    // (the slow ones finish before anything is asserted: a test that stopped here would leave them holding locks
    // its clean-up needs)
    let mut statuses = Vec::new();
    for task in slowed {
        statuses.push(task.await.unwrap());
    }
    assert_eq!(answer, (StatusCode::SERVICE_UNAVAILABLE, json!({ "error": "busy" })));
    assert!(waited >= Duration::from_secs(4), "{waited:?}");
    assert_eq!(sf.counted(&bucket).await, 0);
    assert_eq!(statuses, [StatusCode::OK; 4]);
    sf.done().await;
}

impl Sf {
    /// Forms from each of `addresses`, whose count is made to take `seconds`, started now; their answers.
    async fn slow_forms(&self, addresses: &[String], seconds: u32) -> Vec<tokio::task::JoinHandle<StatusCode>> {
        let buckets: Vec<String> = addresses.iter().map(|a| bucket_of(a)).collect();
        let list = buckets.iter().map(|b| format!("'{b}'")).collect::<Vec<_>>().join(", ");
        self.on_insert(
            "rate_limit_log",
            &format!("new.identifier in ({list})"),
            &format!("perform pg_sleep({seconds})"),
        )
        .await;
        let mut slowed = Vec::new();
        for address in addresses {
            let req = request(Some(address), None, "application/json")
                .body(Body::from(payload("enquiry", json!({ "message": "slow" })).to_string()))
                .unwrap();
            let state = self.state.clone();
            slowed.push(tokio::spawn(
                async move { app(state).oneshot(req).await.unwrap().status() },
            ));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        slowed
    }

    /// An IPv6 /48 no other test uses: a function giving an address in its `n`th /64 (the /56s of `n`s that share
    /// their high byte are the same; all cleaned up afterwards).
    fn subscriber(&self) -> impl Fn(u16) -> String + '_ {
        let b = Uuid::new_v4().into_bytes();
        let prefix = format!("2001:db8:{:x}", u16::from_be_bytes([b[0], b[1]]) & !1);
        self.networks.lock().unwrap().push(format!("{prefix}::/48"));
        move |n| {
            let mut networks = self.networks.lock().unwrap();
            networks.push(format!("{prefix}:{:x}::/56", n & 0xff00));
            networks.push(format!("{prefix}:{n:x}::/64"));
            format!("{prefix}:{n:x}::1")
        }
    }
}

/// The /56 and /48 an IPv6 address made by `Sf::network` or `Sf::subscriber` is in.
fn wider_of(address: &str) -> (String, String) {
    let ip: std::net::Ipv6Addr = address.parse().unwrap();
    let s = ip.segments();
    (
        format!("{:x}:{:x}:{:x}:{:x}::/56", s[0], s[1], s[2], s[3] & 0xff00),
        format!("{:x}:{:x}:{:x}::/48", s[0], s[1], s[2]),
    )
}

/// The /64 an IPv6 address made by `Sf::network` or `Sf::subscriber` counts under.
fn bucket_of(address: &str) -> String {
    let ip: std::net::Ipv6Addr = address.parse().unwrap();
    let s = ip.segments();
    format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
}

async fn finished(slowed: Vec<tokio::task::JoinHandle<StatusCode>>) -> Vec<StatusCode> {
    let mut statuses = Vec::new();
    for task in slowed {
        statuses.push(task.await.unwrap());
    }
    statuses
}

#[tokio::test]
async fn a_network_that_asks_too_often_is_refused_before_its_turn() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    // Job applications for a position that has closed are never counted against the hourly allowance; still, one
    // network may have only 30 forms a minute checked.
    let (_, closed) = sf.employer("closed").await;
    let body = payload(
        "job_application",
        json!({ "position_id": closed, "name": "Jo Bloggs", "email": "jo@example.test", "message": "Hire me" }),
    );
    let address = sf.network();
    let bucket = sf.last_network();
    for _ in 0..30 {
        let answer = sf.post(Some(&address), None, &body).await;
        assert_eq!(answer, (StatusCode::GONE, json!({ "error": "position_closed" })));
    }
    // The 31st is refused at once, without waiting for a turn, even while every turn is held.
    let slow: Vec<String> = (0..4).map(|_| sf.network()).collect();
    let slowed = sf.slow_forms(&slow, 4).await;
    let started = std::time::Instant::now();
    let answer = sf.post(Some(&address), None, &body).await;
    let waited = started.elapsed();
    let statuses = finished(slowed).await;
    assert_eq!(
        answer,
        (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "rate_limited" }))
    );
    assert!(waited < Duration::from_secs(2), "{waited:?}");
    assert_eq!(statuses, [StatusCode::OK; 4]);
    assert_eq!(sf.counted(&bucket).await, 0);
    // Another network is not held back by it.
    let answer = sf.post(Some(&sf.network()), None, &body).await;
    assert_eq!(answer, (StatusCode::GONE, json!({ "error": "position_closed" })));
    sf.done().await;
}

#[tokio::test]
async fn a_household_or_subscriber_cannot_spread_over_its_networks() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    let (_, closed) = sf.employer("closed").await;
    let body = payload(
        "job_application",
        json!({ "position_id": closed, "name": "Jo Bloggs", "email": "jo@example.test", "message": "Hire me" }),
    );
    let gone = (StatusCode::GONE, json!({ "error": "position_closed" }));
    let limited = (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "rate_limited" }));
    let at = sf.subscriber();
    let checked = |address: String, times: usize| {
        let (sf, body, gone) = (&sf, &body, &gone);
        async move {
            for _ in 0..times {
                assert_eq!(&sf.post(Some(&address), None, body).await, gone);
            }
        }
    };
    // Two /64s of one /56 may each have 30 checked a minute, the /56's 60; a third /64 of it then has none.
    checked(at(0x0001), 30).await;
    checked(at(0x0002), 30).await;
    assert_eq!(sf.post(Some(&at(0x0003)), None, &body).await, limited);
    // Other /56s of the /48 have their own: three more fill the /48's 240, and a /64 of a fifth then has none.
    for household in 1..4u16 {
        checked(at(household << 8), 30).await;
        checked(at((household << 8) | 1), 30).await;
    }
    assert_eq!(sf.post(Some(&at(0x0401)), None, &body).await, limited);
    // Another /48 is not held back by it.
    let other = sf.subscriber();
    assert_eq!(sf.post(Some(&other(1)), None, &body).await, gone);
    drop((at, other));
    sf.done().await;
}

#[tokio::test]
async fn a_network_has_at_most_two_forms_being_checked_at_once() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    // Two forms from one /48 whose checks are slow hold its own two turns (of the four)...
    let at = sf.subscriber();
    let slowed = sf.slow_forms(&[at(1), at(2)], 8).await;
    // ...so two more from it, even from another of its /56s, wait for one of them (holding none of the two turns
    // left), then are asked to try again, uncounted...
    let (third, fourth) = (at(0x0103), at(0x0104));
    let started = std::time::Instant::now();
    let mut waiting = Vec::new();
    for address in [&third, &fourth] {
        let req = request(Some(address), None, "application/json")
            .body(Body::from(
                payload("enquiry", json!({ "message": "waiting" })).to_string(),
            ))
            .unwrap();
        let state = sf.state.clone();
        waiting.push(tokio::spawn(async move {
            let res = app(state).oneshot(req).await.unwrap();
            let status = res.status();
            let bytes = res.into_body().collect().await.unwrap().to_bytes();
            (
                status,
                serde_json::from_slice::<Value>(&bytes).unwrap(),
                started.elapsed(),
            )
        }));
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    // ...while another network gets one of the turns left at once.
    let quick = std::time::Instant::now();
    let (status, out) = sf
        .post(
            Some(&sf.network()),
            None,
            &payload("enquiry", json!({ "message": "elsewhere" })),
        )
        .await;
    let took = quick.elapsed();
    let mut answers = Vec::new();
    for task in waiting {
        answers.push(task.await.unwrap());
    }
    let statuses = finished(slowed).await;
    assert_eq!(
        (status, took < Duration::from_secs(2)),
        (StatusCode::OK, true),
        "{out} {took:?}"
    );
    for (status, out, waited) in answers {
        assert_eq!(
            (status, out),
            (StatusCode::SERVICE_UNAVAILABLE, json!({ "error": "busy" }))
        );
        assert!(waited >= Duration::from_secs(4), "{waited:?}");
    }
    assert_eq!(
        sf.counted(&bucket_of(&third)).await + sf.counted(&bucket_of(&fourth)).await,
        0
    );
    assert_eq!(statuses, [StatusCode::OK; 2]);
    drop(at);
    sf.done().await;
}

#[tokio::test]
async fn a_household_is_stored_at_most_sixty_times_an_hour_however_many_networks_it_uses() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let (platform, _flag) = sf.platform().await;
    let marker = format!("wide {}", Uuid::new_v4());
    let body = || payload("enquiry", json!({ "message": marker }));
    let stored = |address: String| {
        let (sf, body) = (&sf, &body);
        async move {
            let (status, out) = sf.post(Some(&address), None, &body()).await;
            assert_eq!(status, StatusCode::OK, "{out}");
            sf.submissions.lock().unwrap().push(id_of(&out));
        }
    };
    // A /56 that has had 55 this hour (well within its minute)...
    let at = sf.subscriber();
    let (at_56, at_48) = wider_of(&at(1));
    sf.raw(
        "insert into public.rate_limit_log (identifier, endpoint) \
         select $1, 'submit-form:ip56' from generate_series(1, 55)",
        vec![Arg::Text(at_56.clone())],
    )
    .await;
    // ...has five more, from any of its /64s...
    for n in 1..=5 {
        stored(at(n)).await;
    }
    // ...and then none: a sixth /64 of it, with its own ten untouched, is refused, and nothing is counted for it.
    let sixth = at(6);
    assert_eq!(
        sf.post(Some(&sixth), None, &body()).await,
        (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "rate_limited" }))
    );
    assert_eq!(sf.counted(&bucket_of(&sixth)).await, 0);
    assert_eq!((sf.counted(&at_56).await, sf.counted(&at_48).await), (60, 5));
    assert_eq!(sf.stored_with(platform, "message", &marker).await, 5);
    // Another /56 of the same /48, and another /48, are not held back by it.
    stored(at(0x0101)).await;
    stored(sf.network()).await;
    drop(at);
    sf.done().await;
}

#[tokio::test]
async fn a_full_household_or_subscriber_refuses_any_submission_and_counts_nothing() {
    let _turn = PLATFORM.lock().await;
    let sf = world().await;
    let _flag = sf.platform().await.1;
    let limited = (StatusCode::TOO_MANY_REQUESTS, json!({ "error": "rate_limited" }));
    let fill = |identifier: String, endpoint: &'static str, hits: i32| {
        let sf = &sf;
        async move {
            sf.raw(
                "insert into public.rate_limit_log (identifier, endpoint) \
                 select $1, $2 from generate_series(1, $3::int)",
                vec![
                    Arg::Text(identifier),
                    Arg::Text(endpoint.into()),
                    Arg::Text(hits.to_string()),
                ],
            )
            .await;
        }
    };
    let at = sf.subscriber();
    // A /56 that has had its 60 this hour: feedback and forms from any of its /64s alike are refused.
    let (first, second) = (at(0x0001), at(0x0002));
    let (at_56, at_48) = wider_of(&first);
    fill(at_56.clone(), "submit-form:ip56", 60).await;
    let feedback = payload("feedback", json!({ "message": "full household" }));
    assert_eq!(sf.post(Some(&first), None, &feedback).await, limited);
    let enquiry = payload("enquiry", json!({ "message": "full household" }));
    assert_eq!(sf.post(Some(&second), None, &enquiry).await, limited);
    assert_eq!(
        sf.counted(&bucket_of(&first)).await + sf.counted(&bucket_of(&second)).await,
        0
    );
    assert_eq!((sf.counted(&at_56).await, sf.counted(&at_48).await), (60, 0));
    // A /48 that has had its 300 this hour: a /64 of another /56 of it is refused too, and nothing is counted.
    fill(at_48.clone(), "submit-form:ip48", 300).await;
    let elsewhere = at(0x0101);
    assert_eq!(sf.post(Some(&elsewhere), None, &enquiry).await, limited);
    let (other_56, _) = wider_of(&elsewhere);
    assert_eq!(
        sf.counted(&bucket_of(&elsewhere)).await + sf.counted(&other_56).await,
        0
    );
    assert_eq!(sf.counted(&at_48).await, 300);
    // Another /48 is not held back by it.
    let (status, out) = sf.post(Some(&sf.network()), None, &enquiry).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    sf.submissions.lock().unwrap().push(id_of(&out));
    drop(at);
    sf.done().await;
}

#[tokio::test]
async fn an_application_to_an_organisation_whose_subscription_has_ended_is_refused_and_nothing_is_kept() {
    let sf = world().await;
    let (org, position) = sf.employer("open").await;
    let name = format!("Applicant {}", Uuid::new_v4().simple());
    let body = payload(
        "job_application",
        json!({ "position_id": position, "name": name, "email": "jo@example.test", "message": "Hire me" }),
    );
    let network = sf.network();
    let refusal = json!({ "error": "organisation_read_only",
        "message": "This organisation isn't taking submissions through ProtectorCare at the moment." });
    for closed in [false, true] {
        assert_eq!(lapse_paid(&sf.admin, org, closed).await, if closed { "closed" } else { "read_only" });
        let (status, out) = sf.post(Some(&network), None, &body).await;
        assert_eq!((status, out), (StatusCode::FORBIDDEN, refusal.clone()), "closed: {closed}");
    }
    // nothing saved, and the refusals were not counted against the network
    assert_eq!(sf.stored_with(org, "name", &name).await, 0);
    assert_eq!(sf.counted(&network).await, 0);
    // paid again: received
    assert_eq!(pay(&sf.admin, org).await, "open");
    let (status, out) = sf.post(Some(&network), None, &body).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(sf.stored_with(org, "name", &name).await, 1);
    sf.done().await;
}
