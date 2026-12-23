//! The compliance-template buyers' identity and business details, end to end through `/functions/v1`:
//! `compliance-verify-email` (an emailed code for a 24-hour session token) and `compliance-business-profile` (the
//! buyer's details and logo, by that token or a signed-in login), with the logo's signed upload
//! (`/storage/v1/object/upload/sign/...`) and a stand-in for the object store.
//!
//! The development database is shared: every buyer email, login and document made here starts `cbuy-`, and only
//! those are removed afterwards.

use crate::common;

use axum::body::{Body, Bytes};
use axum::http::{Request, StatusCode};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use common::*;
use hmac::{Hmac, KeyInit, Mac};
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

const IP_HEADER: &str = "x-test-client-ip";
const VERIFY: &str = "/functions/v1/compliance-verify-email";
const PROFILE: &str = "/functions/v1/compliance-business-profile";
const SITE: &str = "https://app.example.test";
const ON_ITS_WAY: &str = "If that email has compliance purchases, a 6-digit code is on its way.";
/// The rate-limit names this family counts under.
const LIMITS: [&str; 9] = [
    "compliance-otp-request:network",
    "compliance-otp-request:network56",
    "compliance-otp-request:network48",
    "compliance-otp-request:email-network",
    "compliance-otp-request:email",
    "compliance-otp-verify:network",
    "compliance-otp-verify:network56",
    "compliance-otp-verify:network48",
    "compliance-logo-upload",
];
/// What a signed upload's use and its attempts are counted under.
const UPLOAD_COUNTS: [&str; 2] = ["storage-signed-upload", "storage-signed-upload-attempt"];
/// A PNG's and a JPEG's first bytes, and a little more.
const PNG: [u8; 16] = [
    0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, b'I', b'H', b'D', b'R',
];
const JPEG: [u8; 8] = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, b'J', b'F'];

/// The edge function's code hash, written out the textbook way (RFC 8018 on the `hmac` crate), as WebCrypto's
/// `deriveBits` computes it: what a code stored by the edge function looks like.
fn edge_code_hash(code: &str, email: &str) -> String {
    let keyed = Hmac::<Sha256>::new_from_slice(code.as_bytes()).unwrap();
    let mut mac = keyed.clone();
    mac.update(format!("pc-compliance-otp-v1:{email}").as_bytes());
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
    hex::encode(out)
}

fn sha256_hex(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

/// What the service counts an email under.
fn email_key(email: &str) -> String {
    sha256_hex(&format!("pc-compliance-buyer-v1:{email}"))
}

/// What the service counts an email asked for from one network under.
fn pair_key(email: &str, ip: &str) -> String {
    email_key(&format!("{email}\n{ip}"))
}

/// What a signed upload's token says of its holder, written out as the service makes it: a keyed hash of the
/// holder, with a key of its own made from the token secret.
fn holder_claim(holder: &str) -> String {
    let mut derive = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    derive.update(b"protectorcare signed upload holder v1");
    let key = derive.finalize().into_bytes();
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).unwrap();
    mac.update(holder.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// What a signed upload's token says (its payload, which whoever has the token can read).
fn claims_of(token: &str) -> Value {
    let payload = token.split('.').next().unwrap();
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).unwrap()).unwrap()
}

fn random_ip() -> String {
    let b = Uuid::new_v4().into_bytes();
    format!("10.{}.{}.{}", b[0], b[1], b[2])
}

/// An IPv6 /48 of a test's own, as the first three groups, written as the service writes them: a unique local
/// `fdxx:xxxx:xxxx::/48`, with 40 random bits, so that no other test's or run's counts in the shared
/// `rate_limit_log` (which some tests count exactly) are under the same networks.
fn random_48() -> String {
    let b = Uuid::new_v4().into_bytes();
    format!(
        "fd{:02x}:{:x}:{:x}",
        b[0],
        u16::from_be_bytes([b[1], b[2]]),
        u16::from_be_bytes([b[3], b[4]])
    )
}

/// The logo folder the edge function's `complianceLogoFolder` makes of an email.
fn folder_of(email: &str) -> String {
    let mut folder = String::new();
    let mut run = false;
    for c in email.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-') {
            folder.push(c);
            run = false;
        } else if !run {
            folder.push('_');
            run = true;
        }
    }
    folder
}

type Answer = (StatusCode, Value);
type BodySender = tokio::sync::mpsc::UnboundedSender<Result<Bytes, std::io::Error>>;

/// One JSON request through the whole app, from a network.
async fn post_to(state: &AppState, uri: &str, ip: &str, bearer: Option<&str>, body: Value) -> Answer {
    let mut request = Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .header(IP_HEADER, ip);
    if let Some(token) = bearer {
        request = request.header("authorization", format!("Bearer {token}"));
    }
    let response = app(state.clone())
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

struct Login {
    id: Uuid,
    session: Uuid,
    token: String,
}

struct World {
    state: AppState,
    admin: PgPool,
    shelf: Arc<Shelf>,
    emails: Mutex<Vec<String>>,
    users: Mutex<Vec<Uuid>>,
    docs: Mutex<Vec<Uuid>>,
    ips: Mutex<Vec<String>>,
    /// IPv6 networks counted under (a /64, its /56 and its /48).
    networks: Mutex<Vec<String>>,
    /// The random ids of the signed uploads handed out (what their one use is recorded under).
    uploads: Mutex<Vec<String>>,
}

async fn world() -> World {
    let shelf = Arc::new(Shelf::default());
    let mut config = config();
    config.client_ip_header = Some(IP_HEADER.into());
    config.s3_endpoint = Some(store_stub(shelf.clone()).await);
    config.s3_bucket = Some("pc-test".into());
    config.s3_access_key_id = Some("AKIDTEST".into());
    config.s3_secret_access_key = Some("store-secret".into());
    // Connected as needed, and few: every test runs at once against the one development database.
    let lazy = |url: &str, most: u32| {
        PgPoolOptions::new()
            .max_connections(most)
            .connect_lazy(url)
            .expect("a database address")
    };
    let admin_url = std::env::var("ADMIN_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://postgres:postgres@127.0.0.1:55432/postgres".into());
    let state = AppState::new(
        lazy(&config.database_url, 3),
        lazy(&config.auth_database_url, 1),
        config,
    );
    // the tests hash codes at the same moment; a runner with few cores would answer some `busy`
    state.widen_pin_checks(16);
    World {
        state,
        admin: lazy(&admin_url, 2),
        shelf,
        emails: Mutex::default(),
        users: Mutex::default(),
        docs: Mutex::default(),
        ips: Mutex::default(),
        networks: Mutex::default(),
        uploads: Mutex::default(),
    }
}

impl World {
    /// A buyer's email of this test's own (lower case).
    fn email(&self, what: &str) -> String {
        let email = format!("cbuy-{what}-{}@example.test", Uuid::new_v4().simple());
        self.keep(&email);
        email
    }

    fn keep(&self, email: &str) {
        self.emails.lock().unwrap().push(email.to_lowercase());
    }

    /// A network of this test's own, so one test's counts do not reach another's.
    fn ip(&self) -> String {
        let ip = random_ip();
        self.ips.lock().unwrap().push(ip.clone());
        ip
    }

    /// An IPv6 address in the /64 `<prefix>:<group>::/64` (`prefix` from `random_48`), its networks kept for the
    /// cleanup: the /64, the /56 and the /48 it is counted under.
    fn ip6(&self, prefix: &str, group: u16) -> String {
        self.networks.lock().unwrap().extend([
            format!("{prefix}:{group:x}::/64"),
            format!("{prefix}:{:x}::/56", group & 0xff00),
            format!("{prefix}::/48"),
        ]);
        format!("{prefix}:{group:x}::1")
    }

    async fn send(&self, request: Request<Body>) -> Answer {
        let response = app(self.state.clone()).oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn post(&self, uri: &str, ip: &str, bearer: Option<&str>, body: Value) -> Answer {
        post_to(&self.state, uri, ip, bearer, body).await
    }

    async fn verify_email(&self, ip: &str, body: Value) -> Answer {
        self.post(VERIFY, ip, None, body).await
    }

    async fn profile(&self, bearer: Option<&str>, body: Value) -> Answer {
        let ip = self.ip();
        self.post(PROFILE, &ip, bearer, body).await
    }

    /// `PUT` a file to a signed upload's address, as the browser does (the bare bytes and their type), from a network
    /// of its own.
    async fn put(&self, signed_url: &str, content_type: &str, bytes: &[u8]) -> Answer {
        let path = signed_url.strip_prefix(SITE).expect("the upload is on this service");
        let request = Request::builder()
            .method("PUT")
            .uri(path)
            .header("content-type", content_type)
            .header(IP_HEADER, self.ip())
            .body(Body::from(Bytes::copy_from_slice(bytes)))
            .unwrap();
        self.send(request).await
    }

    /// A `PUT` to a signed upload's address from `ip` whose body arrives as the test sends it, the first `first`
    /// bytes of a PNG now: the sender (send the rest, then drop it to end the body) and the answer to come.
    fn held_put(&self, signed_url: &str, ip: &str, first: usize) -> (BodySender, tokio::task::JoinHandle<Answer>) {
        let path = signed_url.strip_prefix(SITE).expect("the upload is on this service");
        let (sender, receiver) = tokio::sync::mpsc::unbounded_channel::<Result<Bytes, std::io::Error>>();
        sender.send(Ok(Bytes::copy_from_slice(&PNG[..first]))).unwrap();
        let body = futures_util::stream::unfold(receiver, |mut receiver| async move {
            receiver.recv().await.map(|chunk| (chunk, receiver))
        });
        let request = Request::builder()
            .method("PUT")
            .uri(path)
            .header("content-type", "image/png")
            .header(IP_HEADER, ip)
            .body(Body::from_stream(body))
            .unwrap();
        let state = self.state.clone();
        let answer = tokio::spawn(async move {
            let response = app(state).oneshot(request).await.unwrap();
            let status = response.status();
            let bytes = response.into_body().collect().await.unwrap().to_bytes();
            (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
        });
        (sender, answer)
    }

    async fn entitle(&self, email: &str, scope: &str, document: Option<Uuid>) {
        self.entitle_as(email, scope, document, "active").await;
    }

    async fn entitle_as(&self, email: &str, scope: &str, document: Option<Uuid>, status: &str) {
        sqlx::query(
            "insert into public.compliance_doc_entitlements (email, scope, document_id, status, paddle_transaction_id) \
             values ($1, $2, $3, $4, $5)",
        )
        .bind(email)
        .bind(scope)
        .bind(document)
        .bind(status)
        .bind(format!("cbuy-{}", Uuid::new_v4().simple()))
        .execute(&self.admin)
        .await
        .unwrap();
    }

    async fn document(&self, title: &str, module: &str, active: bool) -> Uuid {
        let id: Uuid = sqlx::query_scalar(
            "insert into public.compliance_documents (title, module, category, is_active) \
             values ($1, $2, 'policy', $3) returning id",
        )
        .bind(format!("cbuy-{title}-{}", Uuid::new_v4().simple()))
        .bind(module)
        .bind(active)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        self.docs.lock().unwrap().push(id);
        id
    }

    /// A code for an email, stored as the edge function stored them.
    async fn seed_code(&self, email: &str, code: &str, minutes: i64) -> Uuid {
        sqlx::query_scalar(
            "insert into public.compliance_email_otps (email, code_hash, expires_at) \
             values ($1, $2, now() + make_interval(mins => $3)) returning id",
        )
        .bind(email)
        .bind(edge_code_hash(code, email))
        .bind(minutes as i32)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    /// A 24-hour compliance session for an email, as `compliance-verify-email` issues one: its token.
    async fn seed_session(&self, email: &str) -> String {
        let mut bytes = [0u8; 32];
        bytes.copy_from_slice(&[Uuid::new_v4().into_bytes(), Uuid::new_v4().into_bytes()].concat());
        let token = hex::encode(bytes);
        sqlx::query(
            "insert into public.compliance_sessions (email, token_hash, expires_at) \
             values ($1, $2, now() + interval '24 hours')",
        )
        .bind(email)
        .bind(sha256_hex(&token))
        .execute(&self.admin)
        .await
        .unwrap();
        token
    }

    /// A confirmed login with a live session, under a `cbuy-` email.
    async fn login(&self, what: &str) -> (Login, String) {
        let id = Uuid::new_v4();
        let email = format!("cbuy-{what}-{}@example.test", id.simple());
        self.keep(&email);
        sqlx::query(
            "insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at) \
             values ($1, 'authenticated', 'authenticated', $2, 'x', now(), '{\"full_name\":\"Compliance Buyer Test\"}', now(), now())",
        )
        .bind(id)
        .bind(&email)
        .execute(&self.admin)
        .await
        .unwrap();
        self.users.lock().unwrap().push(id);
        let session = Uuid::new_v4();
        sqlx::query(
            "insert into auth.sessions (id, user_id, idle_expires_at, expires_at) \
             values ($1, $2, now() + interval '1 day', now() + interval '7 days')",
        )
        .bind(session)
        .bind(id)
        .execute(&self.admin)
        .await
        .unwrap();
        // with the email, as the service's own tokens carry it (the table's read policy reads it)
        let mut claims = claims(id, session);
        claims["email"] = json!(email);
        let token = sign(&claims, SECRET);
        (Login { id, session, token }, email)
    }

    /// The codes queued to an email, once `expected` have been (the email is queued after the answer; on a busy
    /// machine running other suites against the same database that can take a while): the six digits of each
    /// message, oldest first.
    async fn mailed_codes(&self, email: &str, expected: usize) -> Vec<String> {
        let mut messages: Vec<Value> = Vec::new();
        for _ in 0..300 {
            messages = sqlx::query_scalar(
                "select message from pgmq.q_transactional_emails where message ->> 'to' = $1 order by msg_id",
            )
            .bind(email)
            .fetch_all(&self.admin)
            .await
            .unwrap();
            if messages.len() >= expected {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if expected == 0 {
            // time for anything queued after the answer to arrive
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            messages =
                sqlx::query_scalar("select message from pgmq.q_transactional_emails where message ->> 'to' = $1")
                    .bind(email)
                    .fetch_all(&self.admin)
                    .await
                    .unwrap();
        }
        assert_eq!(messages.len(), expected, "codes mailed to {email}");
        messages
            .iter()
            .map(|m| {
                assert_eq!(m["label"], "compliance-access-code");
                assert_eq!(m["email_category"], "platform", "platform mail, from no organisation");
                assert!(m.get("tenant_id").is_none());
                assert_eq!(m["subject"], "Your access code");
                let text = m["text"].as_str().unwrap();
                let code = text.split("\n\n").nth(2).unwrap().to_string();
                assert!(code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()), "{text}");
                code
            })
            .collect()
    }

    async fn codes_stored(&self, email: &str) -> i64 {
        sqlx::query_scalar("select count(*) from public.compliance_email_otps where lower(email) = lower($1)")
            .bind(email)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    /// The attempts recorded for an email: `(action, success)`, oldest first.
    async fn attempts(&self, email: &str) -> Vec<(String, bool)> {
        sqlx::query_as(
            "select action, success from public.compliance_access_attempts where email = $1 order by attempted_at, action",
        )
        .bind(email)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    async fn profile_row(&self, email: &str) -> Option<(Option<String>, Option<String>)> {
        sqlx::query_as("select business_name, logo_path from public.compliance_business_profiles where email = $1")
            .bind(email)
            .fetch_optional(&self.admin)
            .await
            .unwrap()
    }

    /// The stored logo's row: `(mimetype, version)`, if there is one.
    async fn logo_object(&self, name: &str) -> Option<(Option<String>, Option<String>)> {
        sqlx::query_as(
            "select metadata ->> 'mimetype', version from storage.objects where bucket_id = 'compliance-logos' and name = $1",
        )
        .bind(name)
        .fetch_optional(&self.admin)
        .await
        .unwrap()
    }

    /// Whether a logo's row is gone within 15 seconds (the sweep of old logos runs in the background).
    async fn logo_goes(&self, name: &str) -> bool {
        for _ in 0..150 {
            if self.logo_object(name).await.is_none() {
                return true;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        false
    }

    /// An old logo's row (from 1999, older than any other test's), with no bytes behind it.
    async fn old_logo(&self, name: &str) {
        sqlx::query(
            "insert into storage.objects (bucket_id, name, version, metadata, created_at) \
             values ('compliance-logos', $1, gen_random_uuid()::text, '{\"mimetype\":\"image/png\"}', \
                     timestamptz '1999-01-01 00:00:00+00')",
        )
        .bind(name)
        .execute(&self.admin)
        .await
        .unwrap();
    }

    /// `upload-logo`, remembering the upload's id for the cleanup.
    async fn upload_logo(&self, credential: (Option<&str>, Option<&str>), content_type: &str, size: Value) -> Answer {
        let (bearer, token) = credential;
        let mut body = json!({ "action": "upload-logo", "contentType": content_type, "sizeBytes": size });
        if let Some(token) = token {
            body["token"] = json!(token);
        }
        let answer = self.profile(bearer, body).await;
        self.record_upload(&answer.1);
        answer
    }

    /// Remember the id of the signed upload in an `upload-logo` answer, if there is one, for the cleanup.
    fn record_upload(&self, answer: &Value) {
        if let Some(token) = answer["token"].as_str() {
            let payload = token.split('.').next().unwrap();
            let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).unwrap()).unwrap();
            self.uploads
                .lock()
                .unwrap()
                .push(claims["j"].as_str().unwrap().to_string());
        }
    }

    async fn done(self) {
        let emails = self.emails.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        let docs = self.docs.lock().unwrap().clone();
        let mut ips = self.ips.lock().unwrap().clone();
        ips.extend(self.networks.lock().unwrap().iter().cloned());
        let uploads = self.uploads.lock().unwrap().clone();
        let mut keys: Vec<String> = emails.iter().map(|e| email_key(e)).collect();
        for email in &emails {
            keys.extend(ips.iter().map(|ip| pair_key(email, ip)));
        }
        let folders: Vec<String> = emails.iter().map(|e| folder_of(e)).collect();
        let mut tx = self.admin.begin().await.unwrap();
        for sql in [
            "delete from public.compliance_email_otps where lower(email) = any($1)",
            "delete from public.compliance_sessions where lower(email) = any($1)",
            "delete from public.compliance_access_attempts where lower(email) = any($1)",
            "delete from public.compliance_business_profiles where lower(email) = any($1)",
            "delete from public.compliance_doc_entitlements where lower(email) = any($1)",
            "delete from pgmq.q_transactional_emails where message ->> 'to' = any($1)",
            "delete from public.email_send_log where recipient_email = any($1)",
            "delete from public.suppressed_emails where email = any($1)",
        ] {
            sqlx::query(sql).bind(&emails).execute(&mut *tx).await.unwrap();
        }
        sqlx::query("delete from public.compliance_documents where id = any($1)")
            .bind(&docs)
            .execute(&mut *tx)
            .await
            .unwrap();
        for sql in [
            "delete from public.upload_scans where bucket = 'compliance-logos' and split_part(path, '/', 1) = any($1)",
            "delete from storage.objects where bucket_id = 'compliance-logos' and split_part(name, '/', 1) = any($1)",
        ] {
            sqlx::query(sql).bind(&folders).execute(&mut *tx).await.unwrap();
        }
        sqlx::query(
            "delete from public.rate_limit_log where (endpoint = any($1) and identifier = any($2 || $3)) \
                or (endpoint = any($4) and identifier = any($5))",
        )
        .bind(LIMITS)
        .bind(&ips)
        .bind(&keys)
        .bind(UPLOAD_COUNTS)
        .bind(&uploads)
        .execute(&mut *tx)
        .await
        .unwrap();
        // the auditor mark is append-only: removed with its trigger held off, as only a test may
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("delete from public.auditor_accounts where user_id = any($1)")
            .bind(&users)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("set local session_replication_role = origin")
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

fn wrong_code(remaining: i64) -> Value {
    json!({ "ok": false, "reason": "wrong_code", "remaining_attempts": remaining, "locked_until": null })
}

/// Whether `at` is an ISO time (as JavaScript's `toISOString` writes one) within `seconds` of now plus `ahead`.
fn about(at: &Value, ahead: i64, seconds: i64) -> bool {
    let at = at.as_str().unwrap();
    assert!(at.ends_with('Z') && at.len() == 24, "{at}");
    let at = chrono::DateTime::parse_from_rfc3339(at).unwrap().timestamp();
    (at - (now() as i64 + ahead)).abs() <= seconds
}

// ---- compliance-verify-email ----------------------------------------------------------------------------------

#[tokio::test]
async fn a_buyer_gets_a_code_and_then_a_session_with_their_documents() {
    let w = world().await;
    let email = w.email("happy");
    let core = w.document("core", "core", true).await;
    let both = w.document("both", "both", true).await;
    let sda = w.document("sda", "sda", true).await;
    let sda_bought = w.document("sda-bought", "sda", true).await;
    let withdrawn = w.document("withdrawn", "core", false).await;
    w.entitle(&email, "bundle_core", None).await;
    w.entitle(&email, "document", Some(sda_bought)).await;
    // what does not count: this buyer's purchases refunded or revoked, and another buyer's
    w.entitle_as(&email, "document", Some(sda), "refunded").await;
    w.entitle_as(&email, "bundle_both", None, "revoked").await;
    let someone_else = w.email("someone-else");
    w.entitle(&someone_else, "bundle_both", None).await;
    let ip = w.ip();

    // the address as typed: spaces and capitals do not matter
    let typed = format!("  {}  ", email.to_uppercase());
    let (status, body) = w
        .verify_email(&ip, json!({ "action": "request", "email": typed }))
        .await;
    assert_eq!(
        (status, body),
        (StatusCode::OK, json!({ "ok": true, "message": ON_ITS_WAY }))
    );
    let codes = w.mailed_codes(&email, 1).await;
    // stored only as its hash, the edge function's own, with the network that asked
    let (stored, from, ttl): (String, Option<String>, f64) = sqlx::query_as(
        "select code_hash, ip_address, extract(epoch from expires_at - created_at)::float8 \
           from public.compliance_email_otps where email = $1",
    )
    .bind(&email)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(stored, edge_code_hash(&codes[0], &email));
    assert_eq!(from.as_deref(), Some(ip.as_str()));
    assert!((ttl - 600.0).abs() < 2.0, "ten minutes: {ttl}");
    // the email's request, recorded and tracked, about the code and nobody else
    let (status_logged, template, metadata, otp): (String, String, Value, Uuid) = sqlx::query_as(
        "select l.status, l.template_name, l.metadata, o.id from public.email_send_log l \
           join public.compliance_email_otps o on o.email = l.recipient_email where l.recipient_email = $1",
    )
    .bind(&email)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        (status_logged.as_str(), template.as_str()),
        ("pending", "compliance-access-code")
    );
    assert_eq!(
        metadata,
        json!({ "ref_type": "compliance_email_otp", "ref_id": otp, "resend": false })
    );

    let (status, body) = w
        .verify_email(
            &ip,
            json!({ "action": "verify", "email": email, "code": format!(" {} ", codes[0]) }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let keys: Vec<&str> = body.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(keys, ["documents", "email", "expires_at", "ok", "token"]);
    assert_eq!(body["ok"], true);
    assert_eq!(body["email"], json!(email));
    assert!(about(&body["expires_at"], 24 * 3600, 60), "{}", body["expires_at"]);
    let token = body["token"].as_str().unwrap();
    assert!(token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()));
    // the documents: active ones the entitlements cover, each { id, title, module, category }, by title
    let documents = body["documents"].as_array().unwrap();
    let ids: Vec<Uuid> = documents
        .iter()
        .map(|d| Uuid::parse_str(d["id"].as_str().unwrap()).unwrap())
        .collect();
    for covered in [core, both, sda_bought] {
        assert!(ids.contains(&covered), "{covered} is covered");
    }
    for not_covered in [sda, withdrawn] {
        assert!(!ids.contains(&not_covered), "{not_covered} is not covered");
    }
    for d in documents {
        let mut fields: Vec<&str> = d.as_object().unwrap().keys().map(String::as_str).collect();
        fields.sort();
        assert_eq!(fields, ["category", "id", "module", "title"]);
    }
    let titles: Vec<&str> = documents.iter().map(|d| d["title"].as_str().unwrap()).collect();
    let ordered: Vec<String> = sqlx::query_scalar("select t from unnest($1::text[]) t order by t")
        .bind(&titles)
        .fetch_all(&w.admin)
        .await
        .unwrap();
    assert_eq!(titles, ordered, "by title, in the database's order");

    // the session: only the token's hash is kept; the code is used
    let (session_ip, consumed): (Option<String>, bool) = sqlx::query_as(
        "select s.ip_address, (select consumed_at is not null from public.compliance_email_otps where email = $2) \
           from public.compliance_sessions s where s.token_hash = $1",
    )
    .bind(sha256_hex(token))
    .bind(&email)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(session_ip.as_deref(), Some(ip.as_str()));
    assert!(consumed);
    // every attempt, with its real outcome
    assert_eq!(
        w.attempts(&email).await,
        [("otp_request".to_string(), true), ("otp_verify".to_string(), true)]
    );

    // the token is a buyer's identity
    let (status, body) = w.profile(None, json!({ "action": "get", "token": token })).await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "profile": null })));
    // and the code is spent
    let (status, body) = w
        .verify_email(&ip, json!({ "action": "verify", "email": email, "code": codes[0] }))
        .await;
    assert_eq!(
        (status, body),
        (StatusCode::BAD_REQUEST, json!({ "ok": false, "reason": "no_code" }))
    );
    w.done().await;
}

#[tokio::test]
async fn the_answer_is_the_same_whether_or_not_the_email_has_bought() {
    let w = world().await;
    let customer = w.email("customer");
    let stranger = w.email("stranger");
    let suppressed = w.email("suppressed");
    w.entitle(&customer, "bundle_both", None).await;
    w.entitle(&suppressed, "bundle_both", None).await;
    sqlx::query("insert into public.suppressed_emails (email, reason) values ($1, 'bounce')")
        .bind(&suppressed)
        .execute(&w.admin)
        .await
        .unwrap();
    let mut answers = Vec::new();
    for email in [&customer, &stranger, &suppressed] {
        let ip = w.ip();
        answers.push(
            w.verify_email(&ip, json!({ "action": "request", "email": email }))
                .await,
        );
    }
    for answer in &answers {
        assert_eq!(answer, &(StatusCode::OK, json!({ "ok": true, "message": ON_ITS_WAY })));
    }
    // a code for the customer only
    assert_eq!(w.codes_stored(&customer).await, 1);
    assert_eq!(w.codes_stored(&stranger).await, 0);
    w.mailed_codes(&customer, 1).await;
    w.mailed_codes(&stranger, 0).await;
    // a customer whose address is suppressed: a code, but no email (said the same way)
    assert_eq!(w.codes_stored(&suppressed).await, 1);
    w.mailed_codes(&suppressed, 0).await;
    // recorded as suppressed (after the answer, so looked for until it is there)
    let mut logged: Vec<String> = Vec::new();
    for _ in 0..300 {
        logged = sqlx::query_scalar("select status from public.email_send_log where recipient_email = $1")
            .bind(&suppressed)
            .fetch_all(&w.admin)
            .await
            .unwrap();
        if !logged.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(logged, ["suppressed"]);
    assert_eq!(w.attempts(&customer).await, [("otp_request".to_string(), true)]);
    assert_eq!(w.attempts(&stranger).await, [("otp_request".to_string(), false)]);

    // refusals before anything is looked up or counted (a NUL, which the database cannot hold, was a 500)
    let ip = w.ip();
    for bad in [
        "",
        "no-at-sign",
        "a@b",
        "a b@x.com",
        "50%@x.com",
        "a@b@x.com",
        "a\u{0}b@x.co",
        "a\u{7f}b@x.co",
    ] {
        for action in ["request", "verify"] {
            let (status, body) = w
                .verify_email(&ip, json!({ "action": action, "email": bad, "code": "123456" }))
                .await;
            assert_eq!(
                (status, body),
                (StatusCode::BAD_REQUEST, json!({ "error": "invalid email" })),
                "{action} {bad:?}"
            );
        }
    }
    let counted: i64 = sqlx::query_scalar("select count(*) from public.rate_limit_log where identifier = $1")
        .bind(&ip)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(counted, 0, "nothing was counted against the network");
    let (status, body) = w
        .send(
            Request::builder()
                .method("POST")
                .uri(VERIFY)
                .header(IP_HEADER, &ip)
                .body(Body::from("{not json"))
                .unwrap(),
        )
        .await;
    assert_eq!(
        (status, body),
        (StatusCode::BAD_REQUEST, json!({ "error": "Invalid JSON" }))
    );
    let (status, _) = w
        .verify_email(
            &ip,
            json!({ "action": "request", "email": format!("{}@x.com", "a".repeat(5000)) }),
        )
        .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    w.done().await;
}

#[tokio::test]
async fn a_purchase_refunded_or_revoked_gets_no_code() {
    let w = world().await;
    let email = w.email("refunded");
    w.entitle_as(&email, "bundle_both", None, "refunded").await;
    w.entitle_as(&email, "bundle_core", None, "revoked").await;
    let ip = w.ip();
    let (status, body) = w
        .verify_email(&ip, json!({ "action": "request", "email": email }))
        .await;
    assert_eq!(
        (status, body),
        (StatusCode::OK, json!({ "ok": true, "message": ON_ITS_WAY }))
    );
    assert_eq!(w.codes_stored(&email).await, 0);
    w.mailed_codes(&email, 0).await;
    assert_eq!(w.attempts(&email).await, [("otp_request".to_string(), false)]);
    w.done().await;
}

#[tokio::test]
async fn an_underscore_is_not_a_wildcard() {
    let w = world().await;
    let id = Uuid::new_v4().simple().to_string();
    let victim = format!("cbuy-jsmith-{id}@example.test");
    let lookalike = format!("cbuy-j_mith-{id}@example.test");
    w.keep(&victim);
    w.keep(&lookalike);
    w.entitle(&victim, "bundle_both", None).await;
    let ip = w.ip();

    // the edge function's ilike sent a code for the victim's purchases to the lookalike
    let (status, body) = w
        .verify_email(&ip, json!({ "action": "request", "email": lookalike }))
        .await;
    assert_eq!(
        (status, body),
        (StatusCode::OK, json!({ "ok": true, "message": ON_ITS_WAY }))
    );
    assert_eq!(w.codes_stored(&lookalike).await, 0);
    assert_eq!(w.codes_stored(&victim).await, 0);
    w.mailed_codes(&lookalike, 0).await;
    assert_eq!(w.attempts(&lookalike).await, [("otp_request".to_string(), false)]);

    // nor does the lookalike reach the victim's code, to use it or lock it
    w.seed_code(&victim, "135790", 10).await;
    for code in ["135790", "000000"] {
        let (status, body) = w
            .verify_email(&ip, json!({ "action": "verify", "email": lookalike, "code": code }))
            .await;
        assert_eq!(
            (status, body),
            (StatusCode::BAD_REQUEST, json!({ "ok": false, "reason": "no_code" }))
        );
    }
    let (failed, consumed): (i32, bool) = sqlx::query_as(
        "select failed_attempts, consumed_at is not null from public.compliance_email_otps where email = $1",
    )
    .bind(&victim)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!((failed, consumed), (0, false));
    w.done().await;
}

#[tokio::test]
async fn five_wrong_codes_lock_the_code() {
    let w = world().await;
    let email = w.email("lock");
    w.entitle(&email, "bundle_both", None).await;
    // a code stored by the edge function's own hashing verifies here
    w.seed_code(&email, "654321", 10).await;
    let ip = w.ip();
    let verify = |code: &'static str| w.verify_email(&ip, json!({ "action": "verify", "email": email, "code": code }));

    // not six digits: refused before anything is counted
    for bad in ["12345", "1234567", "12a456", ""] {
        let (status, body) = w
            .verify_email(&ip, json!({ "action": "verify", "email": email, "code": bad }))
            .await;
        assert_eq!(
            (status, body),
            (
                StatusCode::BAD_REQUEST,
                json!({ "ok": false, "reason": "invalid_code" })
            )
        );
    }
    for remaining in (1..=4).rev() {
        assert_eq!(verify("111111").await, (StatusCode::OK, wrong_code(remaining)));
    }
    let (status, body) = verify("111111").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (&body["reason"], &body["remaining_attempts"]),
        (&json!("wrong_code"), &json!(0))
    );
    assert!(about(&body["locked_until"], 15 * 60, 60), "{body}");
    // locked: even the right code is refused
    let (status, body) = verify("654321").await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(body["reason"], "locked");
    assert!(about(&body["locked_until"], 15 * 60, 60), "{body}");
    let failures: Vec<(String, bool)> = w.attempts(&email).await;
    assert_eq!(failures.len(), 6);
    assert!(failures.iter().all(|(action, ok)| action == "otp_verify" && !ok));

    // once the lock has passed, the right code works; one more wrong one locks it again
    sqlx::query("update public.compliance_email_otps set locked_until = now() - interval '1 second' where email = $1")
        .bind(&email)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, body) = verify("111111").await;
    assert_eq!((status, &body["remaining_attempts"]), (StatusCode::OK, &json!(0)));
    assert!(body["locked_until"].is_string());
    sqlx::query("update public.compliance_email_otps set locked_until = null where email = $1")
        .bind(&email)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, body) = verify("654321").await;
    assert_eq!((status, &body["ok"]), (StatusCode::OK, &json!(true)), "{body}");

    // an expired code
    w.seed_code(&email, "222222", -1).await;
    let (status, body) = verify("222222").await;
    assert_eq!(
        (status, body),
        (StatusCode::BAD_REQUEST, json!({ "ok": false, "reason": "expired" }))
    );
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn wrong_codes_sent_at_once_cannot_get_past_the_lockout() {
    let w = world().await;
    let email = w.email("burst");
    w.seed_code(&email, "246810", 10).await;
    let ip = w.ip();
    let mut tasks = tokio::task::JoinSet::new();
    for n in 0..8 {
        let (state, ip) = (w.state.clone(), ip.clone());
        let body = json!({ "action": "verify", "email": email, "code": format!("90000{n}") });
        tasks.spawn(async move { post_to(&state, VERIFY, &ip, None, body).await });
    }
    let answers = tasks.join_all().await;
    let wrong = answers.iter().filter(|(_, b)| b["reason"] == "wrong_code").count();
    let locked = answers.iter().filter(|(_, b)| b["reason"] == "locked").count();
    assert_eq!((wrong, locked), (5, 3), "{answers:?}");
    let failed: i32 = sqlx::query_scalar("select failed_attempts from public.compliance_email_otps where email = $1")
        .bind(&email)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(failed, 5);
    w.done().await;
}

#[tokio::test]
async fn checking_codes_is_limited_per_network() {
    let w = world().await;
    let email = w.email("throttle");
    w.entitle(&email, "bundle_both", None).await;
    w.seed_code(&email, "975310", 10).await;
    let ip = w.ip();
    // 20 checks from one network (each a different address with no code, so nothing gets locked)
    for n in 0..20 {
        let other = w.email(&format!("nocode{n}"));
        let (status, body) = w
            .verify_email(&ip, json!({ "action": "verify", "email": other, "code": "123456" }))
            .await;
        assert_eq!(
            (status, body),
            (StatusCode::BAD_REQUEST, json!({ "ok": false, "reason": "no_code" }))
        );
    }
    // the 21st is refused before any code is looked at: this buyer's code is not used up or locked from here
    let (status, body) = w
        .verify_email(&ip, json!({ "action": "verify", "email": email, "code": "111111" }))
        .await;
    assert_eq!(
        (status, body),
        (
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "ok": false, "reason": "rate_limited" })
        )
    );
    let failed: i32 = sqlx::query_scalar("select failed_attempts from public.compliance_email_otps where email = $1")
        .bind(&email)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(failed, 0);
    assert!(w.attempts(&email).await.is_empty(), "a refused check is not an attempt");
    // another network is not held back
    let other_ip = w.ip();
    let (status, body) = w
        .verify_email(
            &other_ip,
            json!({ "action": "verify", "email": email, "code": "975310" }),
        )
        .await;
    assert_eq!((status, &body["ok"]), (StatusCode::OK, &json!(true)));
    w.done().await;
}

#[tokio::test]
async fn requests_for_a_code_are_limited_per_network_and_per_email() {
    let w = world().await;
    let limited = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "error": "Too many requests. Please try again later." }),
    );
    // one network, five different emails, then a sixth
    let ip = w.ip();
    for n in 0..5 {
        let email = w.email(&format!("net{n}"));
        let (status, _) = w
            .verify_email(&ip, json!({ "action": "request", "email": email }))
            .await;
        assert_eq!(status, StatusCode::OK);
    }
    let sixth = w.email("net5");
    assert_eq!(
        w.verify_email(&ip, json!({ "action": "request", "email": sixth }))
            .await,
        limited
    );
    assert!(w.attempts(&sixth).await.is_empty());

    // One email: three times from one network, and a fourth is refused there. That refusal does not use up the
    // address's own allowance (one network cannot keep its owner from asking): seven more networks may still ask,
    // ten in all, and an eleventh is refused. A customer's address cannot be flooded, and an address that is no
    // customer's is counted the same way.
    let counted = |endpoint: &'static str, identifier: String| {
        let admin = w.admin.clone();
        async move {
            sqlx::query_scalar::<_, i64>(
                "select count(*) from public.rate_limit_log where endpoint = $1 and identifier = $2",
            )
            .bind(endpoint)
            .bind(identifier)
            .fetch_one(&admin)
            .await
            .unwrap()
        }
    };
    // An IPv6 network of its own /48 (so its /56 and /48 are counted too, by nobody else): what a request from it is
    // counted under for the networks, the /64, its /56 and its /48.
    let v6_network = || {
        let prefix = random_48();
        let ip = w.ip6(&prefix, 0x100);
        let counted_under = [
            ("compliance-otp-request:network", format!("{prefix}:100::/64")),
            ("compliance-otp-request:network56", format!("{prefix}:100::/56")),
            ("compliance-otp-request:network48", format!("{prefix}::/48")),
        ];
        (ip, counted_under)
    };
    for entitled in [true, false] {
        let email = w.email(if entitled { "flood" } else { "flood-stranger" });
        if entitled {
            w.entitle(&email, "bundle_both", None).await;
        }
        let (first, first_counted) = v6_network();
        for _ in 0..3 {
            let (status, _) = w
                .verify_email(&first, json!({ "action": "request", "email": email }))
                .await;
            assert_eq!(status, StatusCode::OK);
        }
        assert_eq!(
            w.verify_email(&first, json!({ "action": "request", "email": email }))
                .await,
            limited
        );
        // Refused for the address (3 from one network), the fourth is counted against no network: the /64, its /56
        // and its /48 hold the three let through, no more.
        for (endpoint, identifier) in first_counted.clone() {
            assert_eq!(
                counted(endpoint, identifier.clone()).await,
                3,
                "after the 4th: {endpoint} {identifier}"
            );
        }
        for _ in 0..7 {
            let ip = w.ip();
            let (status, _) = w
                .verify_email(&ip, json!({ "action": "request", "email": email }))
                .await;
            assert_eq!(status, StatusCode::OK);
        }
        let (last, last_counted) = v6_network();
        assert_eq!(
            w.verify_email(&last, json!({ "action": "request", "email": email }))
                .await,
            limited
        );
        // Refused for the address (10 in all), the eleventh is counted against no network either: its /64, /56 and
        // /48 have asked for nothing else, and hold nothing.
        for (endpoint, identifier) in last_counted.clone() {
            assert_eq!(
                counted(endpoint, identifier.clone()).await,
                0,
                "after the 11th: {endpoint} {identifier}"
            );
        }
        assert_eq!(
            counted(
                "compliance-otp-request:email-network",
                pair_key(&email, &last_counted[0].1)
            )
            .await,
            0
        );
        w.mailed_codes(&email, if entitled { 10 } else { 0 }).await;
        // the counts are kept under hashes, not the address
        assert_eq!(counted("compliance-otp-request:email", email_key(&email)).await, 10);
        assert_eq!(
            counted(
                "compliance-otp-request:email-network",
                pair_key(&email, &first_counted[0].1)
            )
            .await,
            3
        );
    }
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_ipv6_network_is_also_limited_by_its_56_and_48() {
    let w = world().await;
    let prefix = random_48();
    let limited = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "error": "Too many requests. Please try again later." }),
    );
    let customer = w.email("v6-customer");
    w.entitle(&customer, "bundle_both", None).await;
    let counted = |endpoint: &'static str, identifier: String| {
        let admin = w.admin.clone();
        async move {
            sqlx::query_scalar::<_, i64>(
                "select count(*) from public.rate_limit_log where endpoint = $1 and identifier = $2",
            )
            .bind(endpoint)
            .bind(identifier)
            .fetch_one(&admin)
            .await
            .unwrap()
        }
    };
    // Each /64 asks five times (its own limit), each time for an address that is no customer's, from several /64s at
    // once.
    let fill = |groups: Vec<u16>, action: &'static str, times: usize| {
        let w = &w;
        let ips: Vec<String> = groups.iter().map(|g| w.ip6(&prefix, *g)).collect();
        async move {
            let asks = ips.into_iter().map(|ip| async move {
                let mut statuses = Vec::new();
                for n in 0..times {
                    let email = w.email(&format!("v6-stranger{n}"));
                    let body = if action == "verify" {
                        json!({ "action": "verify", "email": email, "code": "123456" })
                    } else {
                        json!({ "action": "request", "email": email })
                    };
                    statuses.push(w.verify_email(&ip, body).await.0);
                }
                statuses
            });
            futures_util::future::join_all(asks).await.concat()
        }
    };

    // Requests: two /64s of one /56 use their own five each; a third /64 of that /56 is then refused, whoever the
    // address is (the same answer for a customer and for anyone else), and no code is sent.
    let statuses = fill(vec![0x100, 0x101], "request", 5).await;
    assert!(statuses.iter().all(|s| *s == StatusCode::OK), "{statuses:?}");
    let third = w.ip6(&prefix, 0x1ff);
    assert_eq!(
        w.verify_email(&third, json!({ "action": "request", "email": customer }))
            .await,
        limited
    );
    let stranger = w.email("v6-stranger");
    assert_eq!(
        w.verify_email(&third, json!({ "action": "request", "email": stranger }))
            .await,
        limited
    );
    w.mailed_codes(&customer, 0).await;
    assert_eq!(
        counted("compliance-otp-request:network56", format!("{prefix}:100::/56")).await,
        10
    );
    // A request refused there is counted nowhere: not against the /64's own allowance, nor the address's (its own
    // limit, or the one from this network), so neither keeps its owner waiting once the /56 frees.
    let refused_nowhere = |network: String, wider: Vec<(&'static str, String)>| {
        let (counted, customer) = (&counted, &customer);
        async move {
            for (endpoint, identifier) in [
                ("compliance-otp-request:network", network.clone()),
                ("compliance-otp-request:email", email_key(customer)),
                ("compliance-otp-request:email-network", pair_key(customer, &network)),
            ]
            .into_iter()
            .chain(wider)
            {
                assert_eq!(
                    counted(endpoint, identifier.clone()).await,
                    0,
                    "{endpoint} {identifier}"
                );
            }
        }
    };
    refused_nowhere(format!("{prefix}:1ff::/64"), vec![]).await;
    // Other /56s of the /48 are not held back by that one, but together four of them use the /48 up: a fifth /56 is
    // refused too, for a customer as for anyone.
    let statuses = fill(vec![0x200, 0x201, 0x300, 0x301, 0x400, 0x401], "request", 5).await;
    assert!(statuses.iter().all(|s| *s == StatusCode::OK), "{statuses:?}");
    assert_eq!(
        counted("compliance-otp-request:network48", format!("{prefix}::/48")).await,
        40
    );
    let fifth = w.ip6(&prefix, 0x500);
    for email in [&customer, &stranger] {
        assert_eq!(
            w.verify_email(&fifth, json!({ "action": "request", "email": email }))
                .await,
            limited
        );
    }
    w.mailed_codes(&customer, 0).await;
    // refused at the /48: counted against neither the /64 nor its /56, nor the address
    refused_nowhere(
        format!("{prefix}:500::/64"),
        vec![("compliance-otp-request:network56", format!("{prefix}:500::/56"))],
    )
    .await;
    // a network of another /48 is not held back
    let elsewhere = w.ip6(&random_48(), 0x100);
    let (status, _) = w
        .verify_email(&elsewhere, json!({ "action": "request", "email": customer }))
        .await;
    assert_eq!(status, StatusCode::OK);
    w.mailed_codes(&customer, 1).await;

    // Checks: two /64s of a /56 use their own twenty each, and a third /64 of it is refused.
    let rate_limited = (
        StatusCode::TOO_MANY_REQUESTS,
        json!({ "ok": false, "reason": "rate_limited" }),
    );
    let statuses = fill(vec![0x100, 0x101], "verify", 20).await;
    assert!(
        statuses.iter().all(|s| *s == StatusCode::BAD_REQUEST),
        "no code, not limited: {statuses:?}"
    );
    assert_eq!(
        w.verify_email(
            &third,
            json!({ "action": "verify", "email": customer, "code": "123456" })
        )
        .await,
        rate_limited
    );
    // The /48's 160: 40 counted above, and (standing in for three more households' 120) 119 more; one more check
    // from another /56 is let through, and then the /48 is used up.
    sqlx::query(
        "insert into public.rate_limit_log (identifier, endpoint) \
         select $1, 'compliance-otp-verify:network48' from generate_series(1, 119)",
    )
    .bind(format!("{prefix}::/48"))
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, _) = w
        .verify_email(
            &w.ip6(&prefix, 0x600),
            json!({ "action": "verify", "email": stranger, "code": "123456" }),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(
        w.verify_email(
            &w.ip6(&prefix, 0x700),
            json!({ "action": "verify", "email": stranger, "code": "123456" })
        )
        .await,
        rate_limited
    );
    w.done().await;
}

#[tokio::test]
async fn old_rows_are_removed_as_it_runs() {
    let w = world().await;
    let old = w.email("old");
    let recent = w.email("recent");
    for (email, age) in [(&old, "400 days"), (&recent, "1 hour")] {
        let age = format!("now() - interval '{age}'");
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "insert into public.compliance_email_otps (email, code_hash, expires_at, created_at) values ($1, 'x', {age}, {age})"
        )))
        .bind(email)
        .execute(&w.admin)
        .await
        .unwrap();
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "insert into public.compliance_sessions (email, token_hash, expires_at, created_at) values ($1, $2, {age}, {age})"
        )))
        .bind(email)
        .bind(Uuid::new_v4().to_string())
        .execute(&w.admin)
        .await
        .unwrap();
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "insert into public.compliance_access_attempts (ip_address, action, email, attempted_at) values ('10.0.0.1', 'otp_request', $1, {age})"
        )))
        .bind(email)
        .execute(&w.admin)
        .await
        .unwrap();
    }
    let ip = w.ip();
    let asker = w.email("asker");
    let (status, _) = w
        .verify_email(&ip, json!({ "action": "request", "email": asker }))
        .await;
    assert_eq!(status, StatusCode::OK);
    let left = |email: &str| {
        let email = email.to_string();
        let admin = w.admin.clone();
        async move {
            sqlx::query_as::<_, (i64, i64, i64)>(
                "select (select count(*) from public.compliance_email_otps where email = $1), \
                        (select count(*) from public.compliance_sessions where email = $1), \
                        (select count(*) from public.compliance_access_attempts where email = $1)",
            )
            .bind(email)
            .fetch_one(&admin)
            .await
            .unwrap()
        }
    };
    assert_eq!(left(&old).await, (0, 0, 0), "old rows are gone");
    assert_eq!(left(&recent).await, (1, 1, 1), "rows still in use are kept");
    w.done().await;
}

// ---- compliance-business-profile ------------------------------------------------------------------------------

const COLUMNS: [&str; 21] = [
    "abn",
    "acn",
    "address_line1",
    "address_line2",
    "business_name",
    "contact_person",
    "contact_role",
    "created_at",
    "email",
    "email_contact",
    "id",
    "logo_path",
    "ndis_provider_no",
    "phone",
    "postcode",
    "prefill_enabled",
    "state",
    "suburb",
    "trading_name",
    "updated_at",
    "website",
];

fn columns(profile: &Value) -> Vec<&str> {
    let mut keys: Vec<&str> = profile.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    keys
}

#[tokio::test]
async fn a_session_token_reads_and_saves_only_its_own_profile() {
    let w = world().await;
    let a = w.email("a");
    let b = w.email("b");
    sqlx::query(
        "insert into public.compliance_business_profiles (email, business_name, abn, address_line1) values ($1, 'B Co Pty Ltd', '11111111111', '1 B St')",
    )
    .bind(&b)
    .execute(&w.admin)
    .await
    .unwrap();
    let token = w.seed_session(&a).await;

    // A's token, asking with B's email: A has nothing yet
    let (status, body) = w
        .profile(None, json!({ "action": "get", "token": token, "email": b }))
        .await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "profile": null })));
    let touched: bool = sqlx::query_scalar(
        "select last_used_at > now() - interval '1 minute' from public.compliance_sessions where token_hash = $1",
    )
    .bind(sha256_hex(&token))
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert!(touched, "the session's use is recorded");

    // a save that names B lands on A
    let (status, body) = w
        .profile(
            None,
            json!({ "action": "upsert", "token": token, "email": b, "business_name": "  A Care Pty Ltd ",
                    "abn": "99999999999", "trading_name": "", "website": null, "prefill_enabled": true,
                    "logo_path": "someone/logo-1.png", "id": Uuid::new_v4() }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let profile = &body["profile"];
    assert_eq!(columns(profile), COLUMNS);
    assert_eq!(profile["email"], json!(a));
    assert_eq!(profile["business_name"], "A Care Pty Ltd");
    assert_eq!(profile["trading_name"], "");
    assert_eq!(
        (&profile["website"], &profile["logo_path"]),
        (&Value::Null, &Value::Null)
    );
    assert_eq!(profile["prefill_enabled"], true);
    assert_eq!(
        w.profile_row(&b).await,
        Some((Some("B Co Pty Ltd".into()), None)),
        "B is untouched"
    );
    // a field left out stays; null clears one
    let (status, body) = w
        .profile(
            None,
            json!({ "action": "upsert", "token": token, "suburb": "Parramatta", "abn": null }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (
            &body["profile"]["business_name"],
            &body["profile"]["suburb"],
            &body["profile"]["abn"]
        ),
        (&json!("A Care Pty Ltd"), &json!("Parramatta"), &Value::Null)
    );
    let (_, read) = w.profile(None, json!({ "token": token })).await;
    assert_eq!(read["profile"]["id"], body["profile"]["id"], "no action is get");
    assert_eq!(read["profile"]["suburb"], "Parramatta");

    // checked as the schema checked
    let (status, body) = w
        .profile(
            None,
            json!({ "action": "upsert", "token": token, "postcode": "12345678901", "prefill_enabled": "yes" }),
        )
        .await;
    assert_eq!(
        (status, body),
        (
            StatusCode::BAD_REQUEST,
            json!({ "error": { "formErrors": [], "fieldErrors": {
                "postcode": ["Too big: expected string to have <=10 characters"],
                "prefill_enabled": ["Invalid input: expected boolean, received string"],
            }}})
        )
    );
    for action in [json!("logo-url"), json!("delete"), json!(5)] {
        let (status, body) = w.profile(None, json!({ "action": action, "token": token })).await;
        assert_eq!(
            (status, body),
            (StatusCode::BAD_REQUEST, json!({ "error": "Unknown action" })),
            "{action}"
        );
    }
    // at most 16 KB a request
    let (status, body) = w
        .profile(
            None,
            json!({ "action": "upsert", "token": token, "business_name": "x", "padding": "p".repeat(16 * 1024) }),
        )
        .await;
    assert_eq!(
        (status, body),
        (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "Request too large" }))
    );
    assert_eq!(
        w.profile(None, json!({ "token": token })).await.1["profile"]["business_name"],
        "A Care Pty Ltd"
    );

    // no buyer: no token and no login, or a token that is not good (never passed over for a login)
    let unauthorized = (StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" }));
    assert_eq!(w.profile(None, json!({ "action": "get" })).await, unauthorized);
    assert_eq!(
        w.profile(Some(ANON_KEY), json!({ "action": "get" })).await,
        unauthorized
    );
    assert_eq!(
        w.profile(None, json!({ "action": "get", "token": "f".repeat(64) }))
            .await,
        unauthorized
    );
    let (login, _) = w.login("passed-over").await;
    assert_eq!(
        w.profile(Some(&login.token), json!({ "action": "get", "token": "f".repeat(64) }))
            .await,
        unauthorized
    );
    for (what, sql) in [
        (
            "revoked",
            "update public.compliance_sessions set revoked_at = now() where token_hash = $1",
        ),
        (
            "inactive",
            "update public.compliance_sessions set revoked_at = null, is_active = false where token_hash = $1",
        ),
        (
            "expired",
            "update public.compliance_sessions set is_active = true, expires_at = now() - interval '1 second' where token_hash = $1",
        ),
    ] {
        sqlx::query(sql)
            .bind(sha256_hex(&token))
            .execute(&w.admin)
            .await
            .unwrap();
        assert_eq!(
            w.profile(None, json!({ "action": "get", "token": token })).await,
            unauthorized,
            "{what}"
        );
    }
    w.done().await;
}

#[tokio::test]
async fn a_signed_in_buyer_is_known_by_the_email_on_their_login_while_their_session_lives() {
    let w = world().await;
    let (login, email) = w.login("signed-in").await;
    let (status, body) = w
        .profile(
            Some(&login.token),
            json!({ "action": "upsert", "business_name": "Login Co", "email": "x@y.z" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["profile"]["email"], json!(email));
    let (status, body) = w.profile(Some(&login.token), json!({ "action": "get" })).await;
    assert_eq!(
        (status, &body["profile"]["business_name"]),
        (StatusCode::OK, &json!("Login Co"))
    );

    // a login whose email is not confirmed is no buyer
    sqlx::query("update auth.users set email_confirmed_at = null where id = $1")
        .bind(login.id)
        .execute(&w.admin)
        .await
        .unwrap();
    let unauthorized = (StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" }));
    assert_eq!(
        w.profile(Some(&login.token), json!({ "action": "get" })).await,
        unauthorized
    );
    sqlx::query("update auth.users set email_confirmed_at = now() where id = $1")
        .bind(login.id)
        .execute(&w.admin)
        .await
        .unwrap();
    // nor is a deleted login
    sqlx::query("update auth.users set deleted_at = now() where id = $1")
        .bind(login.id)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(
        w.profile(Some(&login.token), json!({ "action": "get" })).await,
        unauthorized
    );
    sqlx::query("update auth.users set deleted_at = null where id = $1")
        .bind(login.id)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(
        w.profile(Some(&login.token), json!({ "action": "get" })).await.0,
        StatusCode::OK
    );
    // signed out: the token still verifies, but the session is over
    sqlx::query("update auth.sessions set ended_at = now() where id = $1")
        .bind(login.session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(
        w.profile(Some(&login.token), json!({ "action": "get" })).await,
        unauthorized
    );
    assert_eq!(
        w.profile(
            Some(&login.token),
            json!({ "action": "upsert", "business_name": "After sign-out" })
        )
        .await,
        unauthorized
    );
    assert_eq!(w.profile_row(&email).await, Some((Some("Login Co".into()), None)));
    // a token this service never signed
    assert_eq!(
        w.profile(
            Some(&sign(
                &claims(login.id, login.session),
                "another-secret-another-secret-0123"
            )),
            json!({})
        )
        .await,
        unauthorized
    );
    w.done().await;
}

#[tokio::test]
async fn an_auditor_login_is_no_buyer() {
    let w = world().await;
    // An auditor login is made already confirmed for any address an administrator types (create-auditor), and is
    // read-only (trg_auditor_read_only): known by its role, by the lasting mark, or by how it was made.
    let (by_role, role_email) = w.login("auditor-role").await;
    sqlx::query("insert into public.user_roles (user_id, role) values ($1, 'auditor')")
        .bind(by_role.id)
        .execute(&w.admin)
        .await
        .unwrap();
    let (by_mark, mark_email) = w.login("auditor-mark").await;
    sqlx::query("insert into public.auditor_accounts (user_id, source) values ($1, 'auditor_role')")
        .bind(by_mark.id)
        .execute(&w.admin)
        .await
        .unwrap();
    let (made, made_email) = w.login("auditor-made").await;
    sqlx::query(
        "update auth.users set raw_user_meta_data = raw_user_meta_data || '{\"account_type\":\"external_auditor\"}' \
          where id = $1",
    )
    .bind(made.id)
    .execute(&w.admin)
    .await
    .unwrap();
    // the profile of the address each was made for, whose owner bought templates
    for email in [&role_email, &mark_email, &made_email] {
        sqlx::query(
            "insert into public.compliance_business_profiles (email, business_name, abn) values ($1, 'Owner Co', '11111111111')",
        )
        .bind(email)
        .execute(&w.admin)
        .await
        .unwrap();
    }
    let unauthorized = (StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" }));
    for (login, email) in [(&by_role, &role_email), (&by_mark, &mark_email), (&made, &made_email)] {
        for body in [
            json!({ "action": "get" }),
            json!({ "action": "upsert", "business_name": "Taken Over" }),
            json!({ "action": "upload-logo", "contentType": "image/png", "sizeBytes": 100 }),
        ] {
            assert_eq!(
                w.profile(Some(&login.token), body.clone()).await,
                unauthorized,
                "{email} {body}"
            );
        }
        assert_eq!(w.profile_row(email).await, Some((Some("Owner Co".into()), None)));
    }
    // Nor does the data API give them the row of the address they were made for, nor that address's purchases
    // (migration 20261223181600: restrictive read policies, by the same rule), while a buyer's own login still reads
    // its own rows there, and an auditor login still reads a purchase made under its own login.
    let get = |path: &'static str, token: String| {
        let w = &w;
        async move {
            w.send(
                Request::builder()
                    .uri(path)
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
        }
    };
    const PROFILES: &str = "/rest/v1/compliance_business_profiles?select=business_name,abn";
    const PURCHASES: &str = "/rest/v1/compliance_doc_entitlements?select=email,scope,access_token&order=email";
    for email in [&role_email, &mark_email, &made_email] {
        w.entitle(email, "bundle_both", None).await;
    }
    let own_purchase = w.email("auditor-own-purchase");
    sqlx::query(
        "insert into public.compliance_doc_entitlements (email, scope, status, paddle_transaction_id, user_id) \
         values ($1, 'bundle_core', 'active', $2, $3)",
    )
    .bind(&own_purchase)
    .bind(format!("cbuy-{}", Uuid::new_v4().simple()))
    .bind(by_role.id)
    .execute(&w.admin)
    .await
    .unwrap();
    for (login, email) in [(&by_role, &role_email), (&by_mark, &mark_email), (&made, &made_email)] {
        assert_eq!(
            get(PROFILES, login.token.clone()).await,
            (StatusCode::OK, json!([])),
            "{email}"
        );
        let (status, purchases) = get(PURCHASES, login.token.clone()).await;
        assert_eq!(status, StatusCode::OK, "{email}");
        let seen: Vec<&str> = purchases
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["email"].as_str().unwrap())
            .collect();
        let expected: Vec<&str> = if login.id == by_role.id {
            vec![own_purchase.as_str()]
        } else {
            vec![]
        };
        assert_eq!(seen, expected, "{email}: {purchases}");
    }
    let (buyer, buyer_email) = w.login("buyer-reads-own").await;
    sqlx::query("insert into public.compliance_business_profiles (email, business_name, abn) values ($1, 'Buyer Co', '22222222222')")
        .bind(&buyer_email)
        .execute(&w.admin)
        .await
        .unwrap();
    w.entitle(&buyer_email, "bundle_sda", None).await;
    assert_eq!(
        get(PROFILES, buyer.token.clone()).await,
        (
            StatusCode::OK,
            json!([{ "business_name": "Buyer Co", "abn": "22222222222" }])
        )
    );
    let (status, purchases) = get(PURCHASES, buyer.token.clone()).await;
    assert_eq!(
        (
            status,
            purchases.as_array().map(Vec::len),
            &purchases[0]["email"],
            &purchases[0]["scope"]
        ),
        (StatusCode::OK, Some(1), &json!(buyer_email), &json!("bundle_sda")),
        "{purchases}"
    );
    // the owner of the address still gets in with the emailed code (a session)
    let token = w.seed_session(&role_email).await;
    let (status, body) = w.profile(None, json!({ "action": "get", "token": token })).await;
    assert_eq!(
        (status, &body["profile"]["business_name"]),
        (StatusCode::OK, &json!("Owner Co"))
    );
    w.done().await;
}

#[tokio::test]
async fn a_buyer_s_row_is_found_by_the_whole_address() {
    let w = world().await;
    // `_` would stand for any character in a pattern: a_b's request must never reach axb's row
    let id = Uuid::new_v4().simple().to_string();
    let underscore = format!("cbuy-a_b-{id}@example.test");
    let lookalike = format!("cbuy-axb-{id}@example.test");
    w.keep(&underscore);
    w.keep(&lookalike);
    sqlx::query("insert into public.compliance_business_profiles (email, business_name) values ($1, 'Lookalike Co')")
        .bind(&lookalike)
        .execute(&w.admin)
        .await
        .unwrap();
    let token = w.seed_session(&underscore).await;
    assert_eq!(
        w.profile(None, json!({ "action": "get", "token": token })).await,
        (StatusCode::OK, json!({ "profile": null }))
    );
    let (status, body) = w
        .profile(
            None,
            json!({ "action": "upsert", "token": token, "business_name": "Underscore Co" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["profile"]["email"], json!(underscore));
    assert_eq!(
        w.profile_row(&lookalike).await,
        Some((Some("Lookalike Co".into()), None))
    );
    assert_eq!(
        w.profile_row(&underscore).await,
        Some((Some("Underscore Co".into()), None))
    );
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn first_saves_at_once_make_one_profile() {
    let w = world().await;
    for round in 0..3 {
        let email = w.email(&format!("first-save{round}"));
        let token = w.seed_session(&email).await;
        let mut tasks = tokio::task::JoinSet::new();
        for n in 0..6 {
            let (state, ip) = (w.state.clone(), w.ip());
            let body = json!({ "action": "upsert", "token": token, "business_name": format!("Save {n}") });
            tasks.spawn(async move { post_to(&state, PROFILE, &ip, None, body).await });
        }
        for (status, body) in tasks.join_all().await {
            assert_eq!(status, StatusCode::OK, "{body}");
        }
        let rows: i64 =
            sqlx::query_scalar("select count(*) from public.compliance_business_profiles where lower(email) = $1")
                .bind(&email)
                .fetch_one(&w.admin)
                .await
                .unwrap();
        assert_eq!(rows, 1);
    }
    w.done().await;
}

#[tokio::test]
async fn a_logo_is_uploaded_once_attached_and_replaced() {
    let w = world().await;
    let email = w.email("logo");
    let token = w.seed_session(&email).await;
    let me = (None, Some(token.as_str()));

    // before the details are saved: the logo starts the profile
    let mut logo = PNG.to_vec();
    logo.extend_from_slice(&[7u8; 100]);
    let (status, init) = w.upload_logo(me, "image/png", json!(logo.len())).await;
    assert_eq!(status, StatusCode::OK, "{init}");
    let mut keys: Vec<&str> = init.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(keys, ["path", "signedUrl", "sizeBytes", "token"]);
    assert_eq!(init["sizeBytes"], json!(logo.len()));
    let path = init["path"].as_str().unwrap().to_string();
    let folder = folder_of(&email);
    assert!(
        path.starts_with(&format!("{folder}/logo-")) && path.ends_with(".png"),
        "{path}"
    );
    let signed_url = init["signedUrl"].as_str().unwrap();
    assert_eq!(
        signed_url,
        format!(
            "{SITE}/storage/v1/object/upload/sign/compliance-logos/{path}?token={}",
            init["token"].as_str().unwrap()
        )
    );
    // The token, which whoever has the address can read, names its holder (the buyer) only by a keyed hash of their
    // email key: not by the email, nor by anything made from it without the secret (the email key itself, a plain
    // hash, could be checked against guessed addresses).
    let claims = claims_of(init["token"].as_str().unwrap());
    assert_eq!(claims["h"], json!(holder_claim(&email_key(&email))), "{claims}");
    let said = claims.to_string();
    for telling in [email.clone(), email_key(&email), sha256_hex(&email)] {
        assert!(!said.contains(&telling), "{said} carries {telling}");
    }
    let stored_before = w.shelf.keys().len();
    assert_eq!(
        w.put(signed_url, "image/png", &logo).await,
        (StatusCode::OK, json!({ "Key": format!("compliance-logos/{path}") }))
    );
    assert_eq!(w.shelf.keys().len(), stored_before + 1);
    let (mimetype, version) = w.logo_object(&path).await.expect("the logo is recorded");
    assert_eq!(mimetype.as_deref(), Some("image/png"));
    let stored = w
        .shelf
        .objects
        .lock()
        .unwrap()
        .iter()
        .find(|(k, _)| k.ends_with(version.as_deref().unwrap()))
        .map(|(_, v)| v.clone());
    assert_eq!(stored.as_deref(), Some(&logo[..]));
    // entered for the upload scan
    let scan: Option<String> = sqlx::query_scalar(
        "select scan_status::text from public.upload_scans where bucket = 'compliance-logos' and path = $1",
    )
    .bind(&path)
    .fetch_optional(&w.admin)
    .await
    .unwrap();
    assert_eq!(scan.as_deref(), Some("pending"));
    // the upload is good once
    assert_eq!(w.put(signed_url, "image/png", &logo).await.0, StatusCode::CONFLICT);
    assert_eq!(w.shelf.keys().len(), stored_before + 1);

    assert_eq!(w.profile_row(&email).await, None);
    let (status, body) = w
        .profile(None, json!({ "action": "attach-logo", "token": token, "path": path }))
        .await;
    assert_eq!((status, body), (StatusCode::OK, json!({ "ok": true })));
    // no profile is made yet (the form would be emptied of what the buyer has typed and not saved): the logo
    // waits for the first save
    assert_eq!(w.profile_row(&email).await, None);
    assert_eq!(
        w.profile(None, json!({ "action": "get", "token": token })).await,
        (StatusCode::OK, json!({ "profile": null }))
    );
    let (_, body) = w
        .profile(
            None,
            json!({ "action": "upsert", "token": token, "business_name": "Logo Co", "prefill_enabled": true }),
        )
        .await;
    assert_eq!(body["profile"]["logo_path"], json!(path));
    assert_eq!(body["profile"]["business_name"], "Logo Co");

    // a JPEG replaces it, and the PNG goes from the store
    let (_, second) = w.upload_logo(me, "image/jpeg", json!(JPEG.len())).await;
    let second_path = second["path"].as_str().unwrap().to_string();
    assert!(second_path.ends_with(".jpg"));
    let (status, _) = w.put(second["signedUrl"].as_str().unwrap(), "image/jpeg", &JPEG).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = w
        .profile(
            None,
            json!({ "action": "attach-logo", "token": token, "path": second_path }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        w.profile_row(&email).await,
        Some((Some("Logo Co".into()), Some(second_path.clone())))
    );
    assert_eq!(w.logo_object(&path).await, None, "the replaced logo's row is gone");
    assert!(
        !w.shelf.keys().iter().any(|k| k.ends_with(version.as_deref().unwrap())),
        "and its bytes"
    );
    assert!(w.logo_object(&second_path).await.is_some());
    // attaching the same logo again changes nothing and removes nothing
    let (status, _) = w
        .profile(
            None,
            json!({ "action": "attach-logo", "token": token, "path": second_path }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert!(w.logo_object(&second_path).await.is_some());

    // a logo another profile names too (as the edge function's could) stays when it is replaced here
    let other = w.email("logo-sharer");
    sqlx::query("insert into public.compliance_business_profiles (email, logo_path) values ($1, $2)")
        .bind(&other)
        .bind(&second_path)
        .execute(&w.admin)
        .await
        .unwrap();
    let (_, third) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    let third_path = third["path"].as_str().unwrap().to_string();
    assert_eq!(
        w.put(third["signedUrl"].as_str().unwrap(), "image/png", &PNG).await.0,
        StatusCode::OK
    );
    let (status, _) = w
        .profile(
            None,
            json!({ "action": "attach-logo", "token": token, "path": third_path }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        w.profile_row(&email).await,
        Some((Some("Logo Co".into()), Some(third_path.clone())))
    );
    assert!(
        w.logo_object(&second_path).await.is_some(),
        "still named by the other profile"
    );
    assert_eq!(w.profile_row(&other).await, Some((None, Some(second_path))));
    w.done().await;
}

/// Once this service's sweeps of old logos are all finished (as many finished as begun, for a moment): how many.
async fn sweeps_settled(w: &World) -> u64 {
    for _ in 0..150 {
        let (begun, finished) = w.state.logo_sweeps();
        if begun == finished {
            return finished;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("the sweeps did not settle: {:?}", w.state.logo_sweeps());
}

/// Whether this service has finished `count` sweeps of old logos within 15 seconds.
async fn sweeps_finish(w: &World, count: u64) -> bool {
    for _ in 0..150 {
        if w.state.logo_sweeps().1 >= count {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    false
}

#[tokio::test]
async fn logos_nobody_uses_are_removed() {
    let w = world().await;
    let email = w.email("waiting");
    let token = w.seed_session(&email).await;
    let me = (None, Some(token.as_str()));
    let folder = folder_of(&email);
    let upload = |attach: bool| {
        let w = &w;
        let token = token.clone();
        async move {
            let (status, init) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
            assert_eq!(status, StatusCode::OK, "{init}");
            let path = init["path"].as_str().unwrap().to_string();
            assert_eq!(
                w.put(init["signedUrl"].as_str().unwrap(), "image/png", &PNG).await.0,
                StatusCode::OK
            );
            if attach {
                let (status, body) = w
                    .profile(None, json!({ "action": "attach-logo", "token": token, "path": path }))
                    .await;
                assert_eq!((status, body), (StatusCode::OK, json!({ "ok": true })));
            }
            path
        }
    };

    // Before the first save: each logo attached waits for it, and the one before goes.
    let first = upload(true).await;
    let second = upload(true).await;
    assert_eq!(w.logo_object(&first).await, None, "the first waiting logo is gone");
    assert!(w.logo_object(&second).await.is_some());
    assert_eq!(
        w.profile(None, json!({ "action": "get", "token": token })).await,
        (StatusCode::OK, json!({ "profile": null }))
    );
    let (status, body) = w
        .profile(
            None,
            json!({ "action": "upsert", "token": token, "business_name": "Waiting Co" }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["profile"]["logo_path"], json!(second));

    // Uploads never attached: each upload-logo keeps the newest and removes the rest.
    let third = upload(false).await;
    let fourth = upload(false).await;
    assert!(w.logo_object(&third).await.is_some(), "the newest was kept");
    let (status, _) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(w.logo_object(&third).await, None);
    assert!(w.logo_object(&fourth).await.is_some());
    assert!(w.logo_object(&second).await.is_some(), "the profile's logo stays");

    // Anyone's logo no profile names is removed once it is a day old (in the background, after upload-logo asks);
    // one a profile names is not.
    let stranger = w.email("old-logo-owner");
    let old_unnamed = format!("{}/logo-1000000000000.png", folder_of(&stranger));
    let old_named = format!("{folder}/logo-946684800000.png");
    w.old_logo(&old_unnamed).await;
    w.old_logo(&old_named).await;
    sqlx::query("update public.compliance_business_profiles set logo_path = $2 where email = $1")
        .bind(&email)
        .bind(&old_named)
        .execute(&w.admin)
        .await
        .unwrap();
    // (This service's own sweeps are counted: another test's sweep of the bucket may remove the logo first, so its
    // going alone would not show that this upload-logo asked for one, after the five before it.)
    let before = sweeps_settled(&w).await;
    assert!(before >= 1, "the upload-logo calls above swept: {before}");
    let (status, _) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        sweeps_finish(&w, before + 1).await,
        "this upload-logo's sweep did not run: {:?}",
        w.state.logo_sweeps()
    );
    assert!(w.logo_goes(&old_unnamed).await, "an old logo nobody uses is gone");
    assert!(w.logo_object(&old_named).await.is_some());
    let scans: i64 =
        sqlx::query_scalar("select count(*) from public.upload_scans where bucket = 'compliance-logos' and path = $1")
            .bind(&old_unnamed)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(scans, 1, "its scan entry stays, the record of what was found in it");
    w.done().await;
}

#[tokio::test]
async fn upload_logo_answers_without_waiting_for_the_sweep_of_old_logos() {
    let w = world().await;
    let email = w.email("no-wait");
    let token = w.seed_session(&email).await;
    // An old logo nobody uses (the oldest in the bucket, so in any sweep's batch), whose bytes this test's store is
    // slow to remove, as an S3 delete can be. (Its own folder: no other buyer's.)
    let stranger = w.email("slow-old-owner");
    let old = format!("{}/logo-1000000000001.png", folder_of(&stranger));
    sqlx::query(
        "insert into storage.objects (bucket_id, name, version, metadata, created_at) \
         values ('compliance-logos', $1, gen_random_uuid()::text, '{\"mimetype\":\"image/png\"}', \
                 timestamptz '1990-01-01 00:00:00+00')",
    )
    .bind(&old)
    .execute(&w.admin)
    .await
    .unwrap();
    let slow = std::time::Duration::from_secs(5);
    w.shelf
        .delete_delay_ms
        .store(5_000, std::sync::atomic::Ordering::Relaxed);

    let started = std::time::Instant::now();
    let (status, body) = w.upload_logo((None, Some(&token)), "image/png", json!(PNG.len())).await;
    let took = started.elapsed();
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(
        took < slow - std::time::Duration::from_secs(1),
        "upload-logo waited for the sweep: {took:?}"
    );
    // The sweep follows the answer. (The sweep is of the whole bucket: another test's may get to it first, and its
    // bytes are then removed through that test's store; either way the row goes.)
    assert!(w.logo_goes(&old).await, "the old logo is swept");
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sweep_asked_for_while_one_runs_follows_it() {
    let w = world().await;
    let email = w.email("sweep-again");
    let token = w.seed_session(&email).await;
    let me = (None, Some(token.as_str()));
    // This service's sweeps, not the bucket: other tests sweep the same bucket, which would hide a sweep that never
    // ran. The first is kept waiting at its start, so the second ask comes while it runs.
    let held = w.state.hold_logo_sweeps().await;
    assert_eq!(w.state.logo_sweeps(), (0, 0));
    let (status, _) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK);
    for _ in 0..100 {
        if w.state.logo_sweeps().0 == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(w.state.logo_sweeps(), (1, 0), "the first sweep runs, waiting");
    let (status, _) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK, "upload-logo does not wait for the sweep");
    assert_eq!(w.state.logo_sweeps(), (1, 0), "only one runs at a time");
    drop(held);
    // the first ends, and the one asked for meanwhile follows it; then no more than were asked for
    assert!(sweeps_finish(&w, 2).await, "{:?}", w.state.logo_sweeps());
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert_eq!(w.state.logo_sweeps(), (2, 2));
    // and once none runs, the next ask starts one at once
    let (status, _) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK);
    assert!(sweeps_finish(&w, 3).await, "{:?}", w.state.logo_sweeps());
    w.done().await;
}

#[tokio::test]
async fn no_sweep_starts_once_the_service_is_stopping() {
    let w = world().await;
    let email = w.email("sweep-stopping");
    let token = w.seed_session(&email).await;
    let me = (None, Some(token.as_str()));
    // upload-logo asks for a sweep, which runs
    let (status, body) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(sweeps_finish(&w, 1).await, "{:?}", w.state.logo_sweeps());
    let before = sweeps_settled(&w).await;
    // Once the service has been asked to stop, upload-logo still answers, and asks for none.
    w.state.begin_shutdown();
    let (status, body) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert_eq!(
        w.state.logo_sweeps(),
        (before, before),
        "a sweep started while the service was stopping"
    );
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn no_sweep_follows_one_in_progress_once_the_service_is_stopping() {
    let w = world().await;
    let email = w.email("sweep-stop-follow");
    let token = w.seed_session(&email).await;
    let me = (None, Some(token.as_str()));
    // A sweep in progress (kept waiting at its start), and another asked for meanwhile, which would follow it.
    let held = w.state.hold_logo_sweeps().await;
    let (status, body) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    for _ in 0..100 {
        if w.state.logo_sweeps().0 == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let (status, body) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(w.state.logo_sweeps(), (1, 0), "the first sweep runs, waiting");
    // The service is asked to stop; the sweep in progress ends, and the one asked for does not follow it.
    w.state.begin_shutdown();
    drop(held);
    assert!(sweeps_finish(&w, 1).await, "{:?}", w.state.logo_sweeps());
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert_eq!(
        w.state.logo_sweeps(),
        (1, 1),
        "a sweep followed one in progress once the service was stopping"
    );
    w.done().await;
}

#[tokio::test]
async fn a_sweep_removes_a_chosen_logo_only_if_no_profile_names_it_when_it_looks_again() {
    let w = world().await;
    // A batch of the sweep, run by the background sweep's own code, chooses (and locks) old logos no profile names;
    // before it looks at them again, a profile is made to name one of them and committed, as a request committed
    // while the choosing statement ran could have (that statement decides "no profile names it" as of when it began).
    // The one a profile names then stays; the other goes.
    let email = w.email("sweep-recheck");
    let folder = folder_of(&email);
    sqlx::query("insert into public.compliance_business_profiles (email, business_name) values ($1, 'Recheck Co')")
        .bind(&email)
        .execute(&w.admin)
        .await
        .unwrap();
    // Two old logos of this test's (from 1970, older than any other test's, so first in any batch). The bucket is
    // swept by every other test, run and batch at once, and theirs may take these first: then it tries again, with
    // two new ones.
    for attempt in 0..5 {
        let named = format!("{folder}/logo-{attempt}000000000001.png");
        let unnamed = format!("{folder}/logo-{attempt}000000000002.png");
        for name in [&named, &unnamed] {
            sqlx::query(
                "insert into storage.objects (bucket_id, name, version, metadata, created_at) \
                 values ('compliance-logos', $1, gen_random_uuid()::text, '{\"mimetype\":\"image/png\"}', \
                         timestamptz '1970-01-01 00:00:00+00')",
            )
            .bind(name)
            .execute(&w.admin)
            .await
            .unwrap();
        }
        let chosen: Arc<Mutex<Vec<String>>> = Arc::default();
        let between = {
            let (admin, email, named, unnamed, chosen) = (
                w.admin.clone(),
                email.clone(),
                named.clone(),
                unnamed.clone(),
                chosen.clone(),
            );
            move |picked: Vec<String>| async move {
                if picked.contains(&named) && picked.contains(&unnamed) {
                    sqlx::query("update public.compliance_business_profiles set logo_path = $2 where email = $1")
                        .bind(&email)
                        .bind(&named)
                        .execute(&admin)
                        .await
                        .unwrap();
                }
                *chosen.lock().unwrap() = picked;
            }
        };
        let removed = w.state.sweep_old_logos_between(between).await.unwrap();
        let picked = chosen.lock().unwrap().clone();
        if !(picked.contains(&named) && picked.contains(&unnamed)) {
            continue;
        }
        assert!(
            !removed.contains(&named),
            "a logo a profile named when the sweep looked again was removed: {removed:?}"
        );
        assert!(removed.contains(&unnamed), "{removed:?}");
        assert!(w.logo_object(&named).await.is_some());
        assert_eq!(w.logo_object(&unnamed).await, None);
        assert_eq!(
            w.profile_row(&email).await,
            Some((Some("Recheck Co".into()), Some(named)))
        );
        w.done().await;
        return;
    }
    panic!("other sweeps took this test's old logos first, five times");
}

/// Whether this service has begun `count` sweeps of old logos within 2 seconds.
async fn sweeps_begin(w: &World, count: u64) -> bool {
    for _ in 0..100 {
        if w.state.logo_sweeps().0 >= count {
            return true;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    false
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stop_waits_for_the_background_work_together_and_no_longer_than_its_deadline() {
    let w = world().await;
    let email = w.email("stop-wait");
    let token = w.seed_session(&email).await;
    let me = (None, Some(token.as_str()));
    let second = std::time::Duration::from_secs(1);
    let done = || tokio::spawn(async {});
    let slow = || tokio::spawn(tokio::time::sleep(std::time::Duration::from_secs(1)));
    let never = || tokio::spawn(std::future::pending::<()>());
    sweeps_settled(&w).await;

    // Each of the three is waited for: the dispatcher, the job runner, a sweep of old logos in progress.
    for what in ["dispatcher", "job runner"] {
        let (dispatcher, jobs) = if what == "dispatcher" {
            (slow(), Some(done()))
        } else {
            (done(), Some(slow()))
        };
        let started = std::time::Instant::now();
        let finished = tokio::time::timeout(10 * second, w.state.background_finished(5 * second, dispatcher, jobs))
            .await
            .expect("the stop did not end");
        assert!(finished, "{what}");
        assert!(
            started.elapsed() >= second - std::time::Duration::from_millis(100),
            "{what} was not waited for"
        );
    }
    let held = w.state.hold_logo_sweeps().await;
    let (status, body) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(sweeps_begin(&w, 1).await, "{:?}", w.state.logo_sweeps());
    let release = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        drop(held);
    });
    let started = std::time::Instant::now();
    let finished = tokio::time::timeout(10 * second, w.state.background_finished(5 * second, done(), None))
        .await
        .expect("the stop did not end");
    assert!(finished);
    assert!(
        started.elapsed() >= second - std::time::Duration::from_millis(100),
        "the sweep in progress was not waited for"
    );
    assert_eq!(w.state.logo_sweeps(), (1, 1));
    release.await.unwrap();

    // None of the three ends: the stop gives up at its deadline, one for all of them (1 second, not one each).
    let held = w.state.hold_logo_sweeps().await;
    let (status, body) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(sweeps_begin(&w, 2).await, "{:?}", w.state.logo_sweeps());
    let started = std::time::Instant::now();
    let finished = tokio::time::timeout(10 * second, w.state.background_finished(second, never(), Some(never())))
        .await
        .expect("the stop waited past its deadline");
    let took = started.elapsed();
    assert!(!finished);
    assert!(
        took >= second - std::time::Duration::from_millis(100) && took < 2 * second,
        "{took:?}"
    );
    drop(held);
    assert!(sweeps_finish(&w, 2).await, "{:?}", w.state.logo_sweeps());
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn buyers_whose_emails_share_a_logo_folder_take_turns() {
    let w = world().await;
    let id = Uuid::new_v4().simple().to_string();
    let plus = format!("cbuy-a+b-{id}@example.test");
    let underscore = format!("cbuy-a_b-{id}@example.test");
    w.keep(&plus);
    w.keep(&underscore);
    let folder = folder_of(&plus);
    assert_eq!(folder, folder_of(&underscore));
    let plus_token = w.seed_session(&plus).await;
    let underscore_token = w.seed_session(&underscore).await;

    // A logo of the underscore buyer's, uploaded, to attach below.
    let (status, init) = w
        .upload_logo((None, Some(&underscore_token)), "image/png", json!(PNG.len()))
        .await;
    assert_eq!(status, StatusCode::OK, "{init}");
    assert_eq!(
        w.put(init["signedUrl"].as_str().unwrap(), "image/png", &PNG).await.0,
        StatusCode::OK
    );
    let waiting_logo = init["path"].clone();

    // While the folder is held (as the plus buyer's request would hold it), the underscore buyer's requests wait for
    // it, whichever the action, though their email is another one. Held shared too: a request takes the folder for
    // itself alone, so it waits for a shared holder as well (one taking it shared would not, and two buyers of the
    // folder could then go at once, which the rounds below do not reliably catch).
    for body in [
        json!({ "action": "upsert", "business_name": "Underscore Co" }),
        json!({ "action": "upload-logo", "contentType": "image/png", "sizeBytes": PNG.len() }),
        json!({ "action": "attach-logo", "path": waiting_logo }),
    ] {
        for hold in ["pg_advisory_xact_lock", "pg_advisory_xact_lock_shared"] {
            let mut holder = w.admin.begin().await.unwrap();
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "select {hold}(hashtextextended('compliance-logo-folder:' || $1, 0))"
            )))
            .bind(&folder)
            .execute(&mut *holder)
            .await
            .unwrap();
            let mut body = body.clone();
            body["token"] = json!(underscore_token);
            let (state, ip) = (w.state.clone(), w.ip());
            let mut waiting = tokio::spawn(async move { post_to(&state, PROFILE, &ip, None, body).await });
            assert!(
                tokio::time::timeout(std::time::Duration::from_secs(1), &mut waiting)
                    .await
                    .is_err(),
                "the request did not wait for the folder held by {hold}"
            );
            holder.rollback().await.unwrap();
            let (status, answer) = waiting.await.unwrap();
            assert_eq!(status, StatusCode::OK, "{answer}");
            w.record_upload(&answer);
        }
    }

    // Both buyers at once, every action, several rounds: no request fails (two buyers of one folder could each lock
    // logos the other waited for, and one was refused with a deadlock).
    let round = |token: String| {
        let w = &w;
        let (a, b, c, d) = (w.ip(), w.ip(), w.ip(), w.ip());
        async move {
            let mut answers = Vec::new();
            for n in 0..3 {
                let (status, init) = w
                    .post(
                        PROFILE,
                        &a,
                        None,
                        json!({ "action": "upload-logo", "token": token, "contentType": "image/png", "sizeBytes": PNG.len() }),
                    )
                    .await;
                w.record_upload(&init);
                answers.push((status, init.clone()));
                let Some(url) = init["signedUrl"].as_str() else {
                    continue;
                };
                let request = Request::builder()
                    .method("PUT")
                    .uri(url.strip_prefix(SITE).unwrap())
                    .header("content-type", "image/png")
                    .header(IP_HEADER, &b)
                    .body(Body::from(Bytes::copy_from_slice(&PNG)))
                    .unwrap();
                answers.push(w.send(request).await);
                let path = init["path"].clone();
                answers.push(
                    w.post(
                        PROFILE,
                        &c,
                        None,
                        json!({ "action": "attach-logo", "token": token, "path": path }),
                    )
                    .await,
                );
                answers.push(
                    w.post(
                        PROFILE,
                        &d,
                        None,
                        json!({ "action": "upsert", "token": token, "business_name": format!("Round {n}") }),
                    )
                    .await,
                );
            }
            answers
        }
    };
    let (plus_answers, underscore_answers) = tokio::join!(round(plus_token.clone()), round(underscore_token.clone()));
    for answers in [&plus_answers, &underscore_answers] {
        assert_eq!(answers.len(), 12, "{answers:?}");
        for (status, body) in answers {
            assert_eq!(*status, StatusCode::OK, "{body}");
        }
    }
    // each kept its own logo
    for email in [&plus, &underscore] {
        let (_, logo) = w.profile_row(email).await.expect("a profile");
        let logo = logo.expect("a logo");
        assert!(logo.starts_with(&format!("{folder}/logo-")), "{logo}");
        assert!(w.logo_object(&logo).await.is_some());
    }
    let (_, plus_logo) = w.profile_row(&plus).await.unwrap();
    let (_, underscore_logo) = w.profile_row(&underscore).await.unwrap();
    assert_ne!(plus_logo, underscore_logo);
    w.done().await;
}

/// An upload token signed as the service signs them, saying whatever the test wants.
fn forged_upload(bucket: &str, name: &str, types: &[&str], max: usize, expires: i64, secret: &str) -> String {
    let payload = URL_SAFE_NO_PAD.encode(
        json!({ "b": bucket, "n": name, "t": types, "m": max, "e": expires, "j": Uuid::new_v4().simple().to_string() })
            .to_string(),
    );
    let mut derive = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    derive.update(b"protectorcare signed upload v1");
    let key = derive.finalize().into_bytes();
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).unwrap();
    mac.update(payload.as_bytes());
    format!("{payload}.{}", URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes()))
}

#[tokio::test]
async fn a_signed_upload_takes_only_what_it_was_signed_for() {
    let w = world().await;
    let email = w.email("upload-refusals");
    let token = w.seed_session(&email).await;
    let me = (None, Some(token.as_str()));

    // what upload-logo takes: PNG or JPEG, a whole number of bytes, at most 2 MB
    for (content_type, size, error) in [
        ("image/svg+xml", json!(100), "Unsupported logo type"),
        ("image/webp", json!(100), "Unsupported logo type"),
        ("", json!(100), "Unsupported logo type"),
        ("image/png", json!(0), "Invalid logo size"),
        ("image/png", json!(1.5), "Invalid logo size"),
        ("image/png", json!("100"), "Invalid logo size"),
        ("image/png", json!(2 * 1024 * 1024 + 1), "Logo must be under 2MB"),
    ] {
        let (status, body) = w.upload_logo(me, content_type, size.clone()).await;
        assert_eq!(
            (status, body),
            (StatusCode::BAD_REQUEST, json!({ "error": error })),
            "{content_type} {size}"
        );
    }
    let (status, init) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(status, StatusCode::OK);
    let path = init["path"].as_str().unwrap().to_string();
    let url = init["signedUrl"].as_str().unwrap().to_string();
    let before = w.shelf.keys().len();

    // another type than signed for; bytes that are not what they are declared as; more bytes than signed for
    assert_eq!(
        w.put(&url, "image/jpeg", &JPEG).await.0,
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    assert_eq!(
        w.put(&url, "image/png", b"<svg onload=x/>").await.0,
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    let mut bigger = PNG.to_vec();
    bigger.push(0);
    assert_eq!(w.put(&url, "image/png", &bigger).await.0, StatusCode::PAYLOAD_TOO_LARGE);
    // a token for another file, a changed token, an expired one, one signed with another key
    let query = |token: &str| format!("{SITE}/storage/v1/object/upload/sign/compliance-logos/{path}?token={token}");
    let real = init["token"].as_str().unwrap();
    let other_name = url.replace(&path, &format!("{}/logo-x.png", folder_of(&email)));
    let (payload, signature) = real.split_once('.').unwrap();
    let mut claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).unwrap()).unwrap();
    claims["m"] = json!(32 * 1024 * 1024);
    let changed = format!("{}.{signature}", URL_SAFE_NO_PAD.encode(claims.to_string()));
    let past = now() as i64 - 1;
    for bad in [
        other_name,
        query(&changed),
        query(&forged_upload(
            "compliance-logos",
            &path,
            &["image/png"],
            PNG.len(),
            past,
            SECRET,
        )),
        query(&forged_upload(
            "compliance-logos",
            &path,
            &["image/png"],
            PNG.len(),
            past + 3600,
            "another-secret-another-secret-0123",
        )),
        query(""),
        url.split('?').next().unwrap().to_string(),
    ] {
        let (status, body) = w.put(&bad, "image/png", &PNG).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}: {body}");
    }
    assert_eq!(w.shelf.keys().len(), before, "nothing was stored");
    assert_eq!(w.logo_object(&path).await, None);
    // and a link to download a file is not an upload
    let (status, _) = w
        .send(
            Request::builder()
                .method("POST")
                .uri(format!("/storage/v1/object/upload/sign/compliance-logos/{path}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
    // the real one still works, once
    assert_eq!(w.put(&url, "image/png", &PNG).await.0, StatusCode::OK);
    assert_eq!(w.put(&url, "image/png", &PNG).await.0, StatusCode::CONFLICT);
    // its one use is remembered even once the file is gone
    sqlx::query("delete from storage.objects where bucket_id = 'compliance-logos' and name = $1")
        .bind(&path)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.put(&url, "image/png", &PNG).await.0, StatusCode::CONFLICT);
    assert_eq!(w.logo_object(&path).await, None);

    // at most 10 logo uploads an hour per buyer (one was counted above; the refused ones were not)
    for _ in 0..9 {
        let (status, _) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
        assert_eq!(status, StatusCode::OK);
    }
    let (status, body) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    assert_eq!(
        (status, body),
        (
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "Too many logo uploads. Please try again later." })
        )
    );
    w.done().await;
}

/// A multipart form as the storage client sends one, with a field of `padding` bytes before the file.
fn form(padding: usize, content_type: &str, file: &[u8]) -> (String, Vec<u8>) {
    let boundary = "cbuy-boundary-7f3a";
    let mut body = Vec::new();
    body.extend_from_slice(
        format!("--{boundary}\r\nContent-Disposition: form-data; name=\"cacheControl\"\r\n\r\n3600\r\n").as_bytes(),
    );
    if padding > 0 {
        body.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"notes\"\r\n\r\n").as_bytes(),
        );
        body.extend(std::iter::repeat_n(b'n', padding));
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"\"; filename=\"logo\"\r\nContent-Type: {content_type}\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(file);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (format!("multipart/form-data; boundary={boundary}"), body)
}

#[tokio::test]
async fn a_signed_upload_reads_no_more_than_it_may_carry_and_is_tried_a_few_times() {
    let w = world().await;
    let email = w.email("upload-bounds");
    let token = w.seed_session(&email).await;
    let me = (None, Some(token.as_str()));

    // The storage client's form works.
    let (_, init) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    let path = init["path"].as_str().unwrap().to_string();
    let url = init["signedUrl"].as_str().unwrap().to_string();
    let (content_type, body) = form(0, "image/png", &PNG);
    assert_eq!(
        w.put(&url, &content_type, &body).await,
        (StatusCode::OK, json!({ "Key": format!("compliance-logos/{path}") }))
    );

    // A form that carries more than the file and its framing is refused as it arrives, whatever it announces
    // (here: nothing; it is sent in pieces), even when the file in it is small.
    let (_, init) = w.upload_logo(me, "image/png", json!(PNG.len())).await;
    let path = init["path"].as_str().unwrap().to_string();
    let url = init["signedUrl"].as_str().unwrap().to_string();
    let (content_type, body) = form(100 * 1024, "image/png", &PNG);
    let pieces: Vec<Result<Bytes, std::io::Error>> =
        body.chunks(8 * 1024).map(|c| Ok(Bytes::copy_from_slice(c))).collect();
    let request = Request::builder()
        .method("PUT")
        .uri(url.strip_prefix(SITE).unwrap())
        .header("content-type", &content_type)
        .body(Body::from_stream(futures_util::stream::iter(pieces)))
        .unwrap();
    assert!(request.headers().get("content-length").is_none());
    let (status, _) = w.send(request).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(w.logo_object(&path).await, None);
    // and one announced as larger is refused before it is read
    let (status, _) = w
        .send(
            Request::builder()
                .method("PUT")
                .uri(url.strip_prefix(SITE).unwrap())
                .header("content-type", "image/png")
                .header("content-length", (PNG.len() + 64 * 1024 + 1).to_string())
                .body(Body::from(vec![0u8; PNG.len() + 64 * 1024 + 1]))
                .unwrap(),
        )
        .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);

    // A token is used up by its file, not by a failed try, but it may be tried only five times. (The form above
    // was a try; the request announced as larger was refused before it could be one.)
    for _ in 0..4 {
        assert_eq!(
            w.put(&url, "image/jpeg", &JPEG).await.0,
            StatusCode::UNSUPPORTED_MEDIA_TYPE
        );
    }
    let (status, body) = w.put(&url, "image/png", &PNG).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{body}");
    assert_eq!(w.logo_object(&path).await, None);
    w.done().await;
}

/// Wait until `free` of the signed-upload places are free (an upload held mid-body has taken one).
async fn places_free(w: &World, free: usize) {
    for _ in 0..100 {
        if w.state.signed_upload_places_free() == free {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!(
        "{} signed-upload places free, not {free}",
        w.state.signed_upload_places_free()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_signed_upload_holds_a_place_once_per_token_and_network_and_not_for_long() {
    let w = world().await;
    // each of another buyer (one buyer's tokens are tried one at a time: see below)
    let urls = uploads_of_buyers(&w, "upload-places", 4).await;
    let (first_network, second_network, third_network) = (w.ip(), w.ip(), w.ip());

    // One upload from the first network, its body still arriving: it holds one of the two places.
    let (first, first_answer) = w.held_put(&urls[0], &first_network, 4);
    places_free(&w, 1).await;
    // The same token again, from anywhere, while that try is in progress: refused, and not counted as a try.
    let (status, body) = w.put(&urls[0], "image/png", &PNG).await;
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::CONFLICT, &json!("in_progress")),
        "{body}"
    );
    // Another token from the same network: refused at once, so one network cannot hold both places.
    let started = std::time::Instant::now();
    let (other, other_answer) = w.held_put(&urls[1], &first_network, 4);
    let (status, body) = other_answer.await.unwrap();
    drop(other);
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::SERVICE_UNAVAILABLE, &json!("busy")),
        "{body}"
    );
    assert!(started.elapsed() < std::time::Duration::from_secs(3));
    // From a second network it takes the other place; a third network's upload then finds none (503).
    let (second, second_answer) = w.held_put(&urls[1], &second_network, 4);
    places_free(&w, 0).await;
    let (third, third_answer) = w.held_put(&urls[2], &third_network, 4);
    let (status, body) = third_answer.await.unwrap();
    drop(third);
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::SERVICE_UNAVAILABLE, &json!("busy")),
        "{body}"
    );
    // The two held uploads arrive and are stored; the places are free again.
    for (sender, answer) in [(first, first_answer), (second, second_answer)] {
        sender.send(Ok(Bytes::copy_from_slice(&PNG[4..]))).unwrap();
        drop(sender);
        let (status, body) = answer.await.unwrap();
        assert_eq!(status, StatusCode::OK, "{body}");
    }
    places_free(&w, 2).await;
    assert_eq!(
        w.put(&urls[0], "image/png", &PNG).await.0,
        StatusCode::CONFLICT,
        "used once"
    );
    assert_eq!(w.put(&urls[2], "image/png", &PNG).await.0, StatusCode::OK);

    // A body that stops arriving gives its place up within the time its size allows (a 16-byte logo: about 6
    // seconds), not the two minutes a signed-in upload has.
    let started = std::time::Instant::now();
    let (stalled, stalled_answer) = w.held_put(&urls[3], &first_network, 4);
    let answer = tokio::time::timeout(std::time::Duration::from_secs(20), stalled_answer).await;
    drop(stalled);
    let (status, body) = answer.expect("the stalled upload was not cut off in time").unwrap();
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::REQUEST_TIMEOUT, &json!("too_slow")),
        "{body}"
    );
    assert!(started.elapsed() >= std::time::Duration::from_secs(5));
    places_free(&w, 2).await;
    w.done().await;
}

/// The random id of the signed upload at `signed_url` (what its use and its tries are counted under).
fn once_of(signed_url: &str) -> String {
    let token = signed_url.split("token=").nth(1).expect("a token");
    let payload = token.split('.').next().unwrap();
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).unwrap()).unwrap();
    claims["j"].as_str().unwrap().to_string()
}

/// `count` signed uploads for one buyer: their addresses.
async fn upload_urls(w: &World, what: &str, count: usize) -> Vec<String> {
    let email = w.email(what);
    let token = w.seed_session(&email).await;
    let mut urls = Vec::new();
    for _ in 0..count {
        let (status, init) = w.upload_logo((None, Some(&token)), "image/png", json!(PNG.len())).await;
        assert_eq!(status, StatusCode::OK, "{init}");
        urls.push(init["signedUrl"].as_str().unwrap().to_string());
    }
    urls
}

/// One signed upload for each of `count` buyers of their own: their addresses.
async fn uploads_of_buyers(w: &World, what: &str, count: usize) -> Vec<String> {
    let mut urls = Vec::new();
    for n in 0..count {
        urls.extend(upload_urls(w, &format!("{what}{n}"), 1).await);
    }
    urls
}

/// How many tries of the signed upload at `signed_url` have been counted.
async fn tries_of(w: &World, signed_url: &str) -> i64 {
    sqlx::query_scalar(
        "select count(*) from public.rate_limit_log where endpoint = 'storage-signed-upload-attempt' \
          and identifier = $1",
    )
    .bind(once_of(signed_url))
    .fetch_one(&w.admin)
    .await
    .unwrap()
}

/// The answer to a held upload, which must come within `seconds` (a refusal at once, not a place taken).
async fn answered_within(seconds: u64, answer: tokio::task::JoinHandle<Answer>) -> Answer {
    tokio::time::timeout(std::time::Duration::from_secs(seconds), answer)
        .await
        .expect("no answer in time: the upload took a place")
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_signed_upload_refused_for_want_of_a_place_is_no_try() {
    let w = world().await;
    let urls = upload_urls(&w, "upload-busy", 1).await;
    let url = &urls[0];
    // Every place signed uploads may hold is taken (as by uploads in progress from elsewhere): a try waits for one
    // and is then 503 `busy`. Five such refusals, as many tries as a token has, use none of them up.
    let held = w.state.hold_signed_upload_places().await;
    assert_eq!(w.state.signed_upload_places_free(), 0);
    for n in 0..5 {
        let (status, body) = w.put(url, "image/png", &PNG).await;
        assert_eq!(
            (status, &body["error_code"]),
            (StatusCode::SERVICE_UNAVAILABLE, &json!("busy")),
            "refusal {n}: {body}"
        );
    }
    assert_eq!(tries_of(&w, url).await, 0, "a refusal for want of a place is no try");
    // Once a place is free the token still works: its first counted try.
    drop(held);
    let (status, body) = w.put(url, "image/png", &PNG).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(tries_of(&w, url).await, 1);
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_signed_upload_waits_5_seconds_in_all_for_its_two_places() {
    let w = world().await;
    let urls = upload_urls(&w, "upload-one-wait", 1).await;
    // The signed-upload places are taken for 3 seconds, the places every upload shares throughout: the try waits
    // for both under one 5-second wait (503 `busy` after 5 seconds, not 3 and then 5 more), and is no try.
    let signed = w.state.hold_signed_upload_places().await;
    let shared = w.state.hold_upload_places().await;
    let release = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        drop(signed);
    });
    let started = std::time::Instant::now();
    let (status, body) = w.put(&urls[0], "image/png", &PNG).await;
    let took = started.elapsed();
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::SERVICE_UNAVAILABLE, &json!("busy")),
        "{body}"
    );
    assert!(
        took >= std::time::Duration::from_millis(4_500) && took < std::time::Duration::from_millis(6_500),
        "{took:?}"
    );
    assert_eq!(tries_of(&w, &urls[0]).await, 0);
    release.await.unwrap();
    drop(shared);
    // and once places are free it is stored
    let (status, body) = w.put(&urls[0], "image/png", &PNG).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_used_or_tried_out_token_is_refused_at_once_while_no_place_is_free() {
    let w = world().await;
    let urls = upload_urls(&w, "upload-spent", 2).await;
    // One token used (its file stored), one tried out (five tries refused for what they carried).
    assert_eq!(w.put(&urls[0], "image/png", &PNG).await.0, StatusCode::OK);
    for _ in 0..5 {
        assert_eq!(
            w.put(&urls[1], "image/jpeg", &JPEG).await.0,
            StatusCode::UNSUPPORTED_MEDIA_TYPE
        );
    }
    assert_eq!(tries_of(&w, &urls[1]).await, 5);
    // Every place signed uploads may hold is taken: each is refused at once for what it is (409, 429), not kept
    // waiting up to 5 seconds for a place and then told 503 `busy`; and no try is counted.
    let held = w.state.hold_signed_upload_places().await;
    for (url, status, code) in [
        (&urls[0], StatusCode::CONFLICT, "duplicate"),
        (&urls[1], StatusCode::TOO_MANY_REQUESTS, "too_many_attempts"),
    ] {
        let started = std::time::Instant::now();
        let (got, body) = tokio::time::timeout(std::time::Duration::from_secs(4), w.put(url, "image/png", &PNG))
            .await
            .expect("a spent token waited for a place");
        assert_eq!((got, &body["error_code"]), (status, &json!(code)), "{body}");
        assert!(
            started.elapsed() < std::time::Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
    }
    assert_eq!(tries_of(&w, &urls[0]).await, 1);
    assert_eq!(tries_of(&w, &urls[1]).await, 5);
    drop(held);
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_buyer_s_tokens_are_tried_one_at_a_time_from_any_network() {
    let w = world().await;
    // one buyer, two tokens
    let urls = upload_urls(&w, "upload-one-buyer", 2).await;
    let (first, first_answer) = w.held_put(&urls[0], &w.ip(), 4);
    places_free(&w, 1).await;
    // The buyer's other token, while the first is being tried: refused at once (409), from another network, IPv4 or
    // the IPv6 half of a dual-stack line, so one buyer cannot hold the second place too; and not counted.
    for network in [w.ip(), format!("{}:100::1", random_48())] {
        let (other, other_answer) = w.held_put(&urls[1], &network, 4);
        let (status, body) = answered_within(3, other_answer).await;
        drop(other);
        assert_eq!(
            (status, &body["error_code"]),
            (StatusCode::CONFLICT, &json!("in_progress")),
            "from {network}: {body}"
        );
        assert_eq!(w.state.signed_upload_places_free(), 1, "the other place is still free");
    }
    assert_eq!(tries_of(&w, &urls[1]).await, 0, "a refusal for the buyer is no try");
    // Another buyer takes the other place meanwhile.
    let others = upload_urls(&w, "upload-other-buyer", 1).await;
    let (second, second_answer) = w.held_put(&others[0], &w.ip(), 4);
    places_free(&w, 0).await;
    for (sender, answer) in [(first, first_answer), (second, second_answer)] {
        sender.send(Ok(Bytes::copy_from_slice(&PNG[4..]))).unwrap();
        drop(sender);
        let (status, body) = answer.await.unwrap();
        assert_eq!(status, StatusCode::OK, "{body}");
    }
    places_free(&w, 2).await;
    // Once the first try is over, the buyer's other token works.
    let (status, body) = w.put(&urls[1], "image/png", &PNG).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_signed_upload_counts_an_ipv6_48_as_one_network() {
    let w = world().await;
    let urls = uploads_of_buyers(&w, "upload-v6", 3).await;
    // Signed uploads from one IPv6 /48 share one network's share, whichever /64 (or /56) they come from: one
    // subscriber may hold the whole /48.
    let prefix = random_48();
    let (first, first_answer) = w.held_put(&urls[0], &format!("{prefix}:100::1"), 4);
    places_free(&w, 1).await;
    let (other, other_answer) = w.held_put(&urls[1], &format!("{prefix}:200::1"), 4);
    let (status, body) = answered_within(3, other_answer).await;
    drop(other);
    assert_eq!(
        (status, &body["error_code"]),
        (StatusCode::SERVICE_UNAVAILABLE, &json!("busy")),
        "another /64 of the same /48: {body}"
    );
    // a network of another /48 takes the other place
    let (second, second_answer) = w.held_put(&urls[1], &format!("{}:100::1", random_48()), 4);
    places_free(&w, 0).await;
    for (sender, answer) in [(first, first_answer), (second, second_answer)] {
        sender.send(Ok(Bytes::copy_from_slice(&PNG[4..]))).unwrap();
        drop(sender);
        let (status, body) = answer.await.unwrap();
        assert_eq!(status, StatusCode::OK, "{body}");
    }
    places_free(&w, 2).await;
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_signed_upload_s_shares_are_held_until_its_file_is_stored_and_a_refusal_is_no_try() {
    let w = world().await;
    // two buyers' (one buyer's tokens are tried one at a time anyway)
    let urls = uploads_of_buyers(&w, "upload-shares", 2).await;
    let network = w.ip();
    let in_progress = (StatusCode::CONFLICT, json!("in_progress"));
    let busy = (StatusCode::SERVICE_UNAVAILABLE, json!("busy"));

    // One try of a token in progress: more tries of it, more than a token may have, are each refused at once and
    // none is counted (the token's 5 are not used up by them).
    let (first, first_answer) = w.held_put(&urls[0], &network, 4);
    places_free(&w, 1).await;
    for n in 0..6 {
        let (status, body) = w.put(&urls[0], "image/png", &PNG).await;
        assert_eq!((status, body["error_code"].clone()), in_progress, "try {n}: {body}");
    }
    assert_eq!(tries_of(&w, &urls[0]).await, 1, "only the try in progress is counted");
    // another token from the same network: refused at once, and not counted either
    let (other, other_answer) = w.held_put(&urls[1], &network, 4);
    let (status, body) = answered_within(3, other_answer).await;
    drop(other);
    assert_eq!((status, body["error_code"].clone()), busy, "{body}");
    assert_eq!(tries_of(&w, &urls[1]).await, 0, "a refusal for the network is no try");

    // The file has arrived and is being stored (slowly, as a store can be): the token and the network's share are
    // still held until it is stored, not only the place.
    w.shelf.put_delay_ms.store(3_000, std::sync::atomic::Ordering::Relaxed);
    let puts = w.shelf.count("PUT");
    first.send(Ok(Bytes::copy_from_slice(&PNG[4..]))).unwrap();
    drop(first);
    for _ in 0..100 {
        if w.shelf.count("PUT") > puts {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(w.shelf.count("PUT") > puts, "the file is being stored");
    let (other, other_answer) = w.held_put(&urls[1], &network, 4);
    let (status, body) = answered_within(1, other_answer).await;
    drop(other);
    assert_eq!((status, body["error_code"].clone()), busy, "while stored: {body}");
    let (status, body) = tokio::time::timeout(std::time::Duration::from_secs(1), w.put(&urls[0], "image/png", &PNG))
        .await
        .expect("the same token was not refused at once while its file is stored");
    assert_eq!(
        (status, body["error_code"].clone()),
        in_progress,
        "while stored: {body}"
    );
    let (status, body) = first_answer.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    w.shelf.put_delay_ms.store(0, std::sync::atomic::Ordering::Relaxed);
    places_free(&w, 2).await;

    // and then the network may upload again, with the token it was refused for
    let (again, again_answer) = w.held_put(&urls[1], &network, 4);
    again.send(Ok(Bytes::copy_from_slice(&PNG[4..]))).unwrap();
    drop(again);
    let (status, body) = again_answer.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    w.done().await;
}

#[tokio::test]
async fn attach_logo_takes_only_a_path_issued_to_this_buyer() {
    let w = world().await;
    // two buyers whose logo folder is the same one
    let id = Uuid::new_v4().simple().to_string();
    let plus = format!("cbuy-a+b-{id}@example.test");
    let underscore = format!("cbuy-a_b-{id}@example.test");
    w.keep(&plus);
    w.keep(&underscore);
    assert_eq!(folder_of(&plus), folder_of(&underscore));
    let plus_token = w.seed_session(&plus).await;
    let underscore_token = w.seed_session(&underscore).await;
    sqlx::query("insert into public.compliance_business_profiles (email, business_name) values ($1, 'Underscore Co')")
        .bind(&underscore)
        .execute(&w.admin)
        .await
        .unwrap();

    let (_, init) = w
        .upload_logo((None, Some(&plus_token)), "image/png", json!(PNG.len()))
        .await;
    let path = init["path"].as_str().unwrap().to_string();
    // issued, not uploaded yet
    let (status, body) = w
        .profile(
            None,
            json!({ "action": "attach-logo", "token": plus_token, "path": path }),
        )
        .await;
    assert_eq!(
        (status, body),
        (
            StatusCode::BAD_REQUEST,
            json!({ "error": "The logo has not been uploaded" })
        )
    );
    assert_eq!(w.profile_row(&plus).await, None);
    let (status, _) = w.put(init["signedUrl"].as_str().unwrap(), "image/png", &PNG).await;
    assert_eq!(status, StatusCode::OK);

    // the other buyer of the same folder cannot take it
    let not_yours = (
        StatusCode::BAD_REQUEST,
        json!({ "error": "Logo path is not in your folder" }),
    );
    assert_eq!(
        w.profile(
            None,
            json!({ "action": "attach-logo", "token": underscore_token, "path": path })
        )
        .await,
        not_yours
    );
    // nor a file of the edge function's naming in their folder, nor anything else
    let folder = folder_of(&underscore);
    for forged in [
        format!("{folder}/logo-1734400000000.png"),
        format!("{folder}/logo-{}-{}.png", "0".repeat(24), "0".repeat(32)),
        path.replace(".png", ".jpg"),
        "other_example.test/logo-1.png".to_string(),
    ] {
        assert_eq!(
            w.profile(
                None,
                json!({ "action": "attach-logo", "token": underscore_token, "path": forged })
            )
            .await,
            not_yours,
            "{forged}"
        );
    }
    for bad in [json!(""), json!(null), json!(5), json!("x".repeat(501))] {
        let (status, body) = w
            .profile(
                None,
                json!({ "action": "attach-logo", "token": underscore_token, "path": bad }),
            )
            .await;
        assert_eq!(
            (status, body),
            (StatusCode::BAD_REQUEST, json!({ "error": "Invalid logo path" }))
        );
    }
    assert_eq!(
        w.profile_row(&underscore).await,
        Some((Some("Underscore Co".into()), None))
    );
    // nor does a third buyer of that folder, saving for the first time, take it while it waits
    let equals = format!("cbuy-a=b-{id}@example.test");
    w.keep(&equals);
    assert_eq!(folder_of(&equals), folder_of(&plus));
    let equals_token = w.seed_session(&equals).await;
    let (status, body) = w
        .profile(
            None,
            json!({ "action": "upsert", "token": equals_token, "business_name": "Equals Co" }),
        )
        .await;
    assert_eq!((status, &body["profile"]["logo_path"]), (StatusCode::OK, &Value::Null));
    // its own buyer can: it waits for their first save
    let (status, _) = w
        .profile(
            None,
            json!({ "action": "attach-logo", "token": plus_token, "path": path }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(w.profile_row(&plus).await, None);
    let (status, body) = w
        .profile(
            None,
            json!({ "action": "upsert", "token": plus_token, "business_name": "Plus Co" }),
        )
        .await;
    assert_eq!((status, &body["profile"]["logo_path"]), (StatusCode::OK, &json!(path)));
    assert_eq!(
        w.profile_row(&underscore).await,
        Some((Some("Underscore Co".into()), None))
    );
    w.done().await;
}
