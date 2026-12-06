//! File storage end to end: the real routes and the real policies on `storage.objects`, with a stand-in for the
//! object store (an S3-shaped server in this process that keeps what it is given).

mod common;

use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Method, Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

#[derive(Default)]
struct Shelf {
    objects: Mutex<BTreeMap<String, Bytes>>,
    /// Every request the store received: method, path, headers.
    seen: Mutex<Vec<(String, String, HeaderMap)>>,
    fail_puts: AtomicBool,
    fail_deletes: AtomicBool,
    put_delay_ms: AtomicU64,
    delete_delay_ms: AtomicU64,
}

impl Shelf {
    fn keys(&self) -> Vec<String> {
        self.objects.lock().unwrap().keys().cloned().collect()
    }
    fn count(&self, method: &str) -> usize {
        self.seen.lock().unwrap().iter().filter(|(m, _, _)| m == method).count()
    }
}

async fn store_stub(shelf: Arc<Shelf>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let router = axum::Router::new().fallback(
        move |method: Method, uri: axum::http::Uri, headers: HeaderMap, body: Bytes| {
            let shelf = shelf.clone();
            async move {
                let path = uri.path().to_string();
                shelf
                    .seen
                    .lock()
                    .unwrap()
                    .push((method.to_string(), path.clone(), headers.clone()));
                match method.as_str() {
                    "PUT" => {
                        tokio::time::sleep(std::time::Duration::from_millis(
                            shelf.put_delay_ms.load(Ordering::Relaxed),
                        ))
                        .await;
                        if shelf.fail_puts.load(Ordering::Relaxed) {
                            return (StatusCode::INTERNAL_SERVER_ERROR, Bytes::new());
                        }
                        // as a real store does: the body must be what the signed header says it is
                        let claimed = headers
                            .get("x-amz-content-sha256")
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        if claimed != hex::encode(Sha256::digest(&body)) {
                            return (StatusCode::BAD_REQUEST, Bytes::new());
                        }
                        shelf.objects.lock().unwrap().insert(path, body);
                        (StatusCode::OK, Bytes::new())
                    }
                    "GET" => match shelf.objects.lock().unwrap().get(&path) {
                        Some(bytes) => (StatusCode::OK, bytes.clone()),
                        None => (StatusCode::NOT_FOUND, Bytes::new()),
                    },
                    "DELETE" => {
                        let delay = shelf.delete_delay_ms.load(Ordering::Relaxed);
                        tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
                        if shelf.fail_deletes.load(Ordering::Relaxed) {
                            return (StatusCode::INTERNAL_SERVER_ERROR, Bytes::new());
                        }
                        shelf.objects.lock().unwrap().remove(&path);
                        (StatusCode::NO_CONTENT, Bytes::new())
                    }
                    _ => (StatusCode::METHOD_NOT_ALLOWED, Bytes::new()),
                }
            }
        },
    );
    let router = router.layer(axum::extract::DefaultBodyLimit::disable());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

struct Member {
    id: Uuid,
    token: String,
}

struct World {
    state: AppState,
    admin: PgPool,
    shelf: Arc<Shelf>,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
}

async fn world() -> World {
    let shelf = Arc::new(Shelf::default());
    let mut config = config();
    config.s3_endpoint = Some(store_stub(shelf.clone()).await);
    config.s3_bucket = Some("pc-test".into());
    config.s3_access_key_id = Some("AKIDTEST".into());
    config.s3_secret_access_key = Some("store-secret".into());
    World {
        state: state_with(config, 6).await,
        admin: admin().await,
        shelf,
        tenants: Mutex::default(),
        users: Mutex::default(),
    }
}

impl World {
    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Storage Test', $2)")
            .bind(tenant)
            .bind(format!("storage-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        self.tenants.lock().unwrap().push(tenant);
        tenant
    }

    /// A signed-in user who belongs to `tenant`.
    async fn member(&self, tenant: Uuid) -> Member {
        let (account, session) = live_session(&self.admin).await;
        let placed = sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
            .bind(account.id)
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        assert_eq!(placed.rows_affected(), 1, "a new account has a profile");
        self.users.lock().unwrap().push(account.id);
        Member {
            id: account.id,
            token: sign(&claims(account.id, session), SECRET),
        }
    }

    async fn send(&self, request: Request<Body>) -> (StatusCode, HeaderMap, Bytes) {
        let response = app(self.state.clone()).oneshot(request).await.unwrap();
        let (parts, body) = response.into_parts();
        (parts.status, parts.headers, body.collect().await.unwrap().to_bytes())
    }

    /// Upload as the browser client does: a form with `cacheControl` and the file in a field with no name.
    async fn upload_with(
        &self,
        token: Option<&str>,
        bucket: &str,
        name: &str,
        mimetype: &str,
        bytes: &[u8],
        replace: bool,
    ) -> (StatusCode, Value) {
        let boundary = "----test-boundary-7MA4YWxkTrZu0gW";
        let mut body = Vec::new();
        body.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"cacheControl\"\r\n\r\n3600\r\n").as_bytes(),
        );
        body.extend_from_slice(
            format!(
                "--{boundary}\r\nContent-Disposition: form-data; name=\"\"; filename=\"blob\"\r\nContent-Type: {mimetype}\r\n\r\n"
            )
            .as_bytes(),
        );
        body.extend_from_slice(bytes);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let mut request = Request::builder()
            .method("POST")
            .uri(format!("/storage/v1/object/{bucket}/{}", enc(name)))
            .header("content-type", format!("multipart/form-data; boundary={boundary}"))
            .header("x-upsert", replace.to_string());
        if let Some(token) = token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        let (status, _, answer) = self.send(request.body(Body::from(body)).unwrap()).await;
        (status, serde_json::from_slice(&answer).unwrap_or(Value::Null))
    }

    async fn upload(
        &self,
        who: &Member,
        bucket: &str,
        name: &str,
        mimetype: &str,
        bytes: &[u8],
    ) -> (StatusCode, Value) {
        self.upload_with(Some(&who.token), bucket, name, mimetype, bytes, false)
            .await
    }

    async fn get(&self, token: Option<&str>, path: &str) -> (StatusCode, HeaderMap, Bytes) {
        let mut request = Request::builder().method("GET").uri(format!("/storage/v1{path}"));
        if let Some(token) = token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        self.send(request.body(Body::empty()).unwrap()).await
    }

    async fn json(&self, method: &str, token: Option<&str>, path: &str, body: Value) -> (StatusCode, Value) {
        call(&self.state, method, &format!("/storage/v1{path}"), token, Some(body)).await
    }

    /// A link to a file, as the client would build it from the answer (encoded, without its base address).
    async fn link(&self, who: &Member, bucket: &str, name: &str) -> String {
        let (status, body) = self
            .json(
                "POST",
                Some(&who.token),
                &format!("/object/sign/{bucket}/{}", enc(name)),
                json!({ "expiresIn": 600 }),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let signed = body["signedURL"].as_str().unwrap();
        let (path, query) = signed.split_once('?').unwrap();
        assert_eq!(path, format!("/object/sign/{bucket}/{name}"));
        format!("{}?{query}", enc(path))
    }

    /// The row of a file: its version (where its bytes are), owner and details.
    async fn row(&self, bucket: &str, name: &str) -> Option<(String, Option<Uuid>, Value)> {
        sqlx::query_as("select version, owner, metadata from storage.objects where bucket_id = $1 and name = $2")
            .bind(bucket)
            .bind(name)
            .fetch_optional(&self.admin)
            .await
            .unwrap()
    }

    /// Take away what the test put in the development database.
    async fn done(self) {
        let tenants = self.tenants.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        let mut prefixes: Vec<String> = tenants.iter().map(Uuid::to_string).collect();
        prefixes.extend(users.iter().map(Uuid::to_string));
        for table in ["storage.objects", "public.upload_scans"] {
            let column = if table == "storage.objects" { "name" } else { "path" };
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "delete from {table} where split_part({column}, '/', 1) = any($1) or split_part({column}, '/', 2) = any($1)"
            )))
            .bind(&prefixes)
            .execute(&self.admin)
            .await
            .unwrap();
        }
    }
}

/// A path as a browser would send it.
fn enc(path: &str) -> String {
    let mut out = String::new();
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"/._-".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn header(headers: &HeaderMap, name: &str) -> String {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string()
}

const PDF: &[u8] = b"%PDF-1.7 not really a pdf, but bytes all the same \x00\x01\x02\xff";

#[tokio::test]
async fn a_file_goes_up_is_recorded_and_comes_back_only_to_those_the_policies_allow() {
    let w = world().await;
    let (acme, other) = (w.tenant().await, w.tenant().await);
    let (alice, bob, mallory) = (w.member(acme).await, w.member(acme).await, w.member(other).await);
    let name = format!("{acme}/reports/Q3 résumé.pdf");

    let (status, body) = w.upload(&alice, "files", &name, "application/pdf", PDF).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["Key"], json!(format!("files/{name}")));

    // recorded: who, how big, what kind, and where the bytes are
    let (version, owner, metadata) = w.row("files", &name).await.expect("a row");
    assert_eq!(body["Id"].as_str().map(|s| s.len()), Some(36));
    assert_eq!(owner, Some(alice.id));
    assert_eq!(metadata["size"], json!(PDF.len()));
    assert_eq!(metadata["mimetype"], json!("application/pdf"));
    assert_eq!(metadata["cacheControl"], json!("max-age=3600"));
    // the bytes are under a key made here: the bucket and a random id, nothing of the file's name
    assert_eq!(w.shelf.keys(), [format!("/pc-test/files/{version}")]);
    assert!(Uuid::parse_str(&version).is_ok());
    // and the request that put them there was signed for the store, with the body's hash under the signature
    let (_, _, sent) = w
        .shelf
        .seen
        .lock()
        .unwrap()
        .iter()
        .find(|(m, _, _)| m == "PUT")
        .cloned()
        .unwrap();
    let authorization = header(&sent, "authorization");
    assert!(
        authorization.starts_with("AWS4-HMAC-SHA256 Credential=AKIDTEST/"),
        "{authorization}"
    );
    assert!(
        authorization.contains("/ap-southeast-2/s3/aws4_request"),
        "{authorization}"
    );
    assert!(
        authorization.contains("SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date"),
        "{authorization}"
    );
    assert_eq!(header(&sent, "x-amz-content-sha256"), hex::encode(Sha256::digest(PDF)));
    assert_eq!(header(&sent, "content-type"), "application/octet-stream");

    // the uploader, and a colleague in the same organisation, get it back byte for byte
    for who in [&alice, &bob] {
        let (status, headers, bytes) = w.get(Some(&who.token), &format!("/object/files/{}", enc(&name))).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(&bytes[..], PDF);
        assert_eq!(header(&headers, "content-type"), "application/pdf");
        assert_eq!(header(&headers, "x-content-type-options"), "nosniff");
        assert_eq!(header(&headers, "cache-control"), "no-store");
        assert_eq!(header(&headers, "content-length"), PDF.len().to_string());
    }
    // the other address the client may use for the same thing
    let (status, _, bytes) = w
        .get(Some(&bob.token), &format!("/object/authenticated/files/{}", enc(&name)))
        .await;
    assert_eq!((status, &bytes[..]), (StatusCode::OK, PDF));

    // someone from another organisation, or nobody at all, is told there is no such file, and the store is not
    // even asked
    let gets = w.shelf.count("GET");
    for token in [Some(mallory.token.as_str()), None, Some(ANON_KEY)] {
        let (status, _, bytes) = w.get(token, &format!("/object/files/{}", enc(&name))).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert!(!bytes.windows(4).any(|w| w == b"%PDF"));
    }
    assert_eq!(w.shelf.count("GET"), gets);
    // a token that is not one of ours is refused outright, never treated as nobody
    let (status, _, _) = w
        .get(Some("not-a-token"), &format!("/object/files/{}", enc(&name)))
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    w.done().await;
}

#[tokio::test]
async fn an_upload_the_policies_refuse_is_never_read_or_stored() {
    let w = world().await;
    let (acme, other) = (w.tenant().await, w.tenant().await);
    let (alice, mallory) = (w.member(acme).await, w.member(other).await);

    // into another organisation's folder; into a folder that is nobody's; signed out
    let foreign = format!("{acme}/planted.pdf");
    let (status, body) = w.upload(&mallory, "files", &foreign, "application/pdf", PDF).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    let (status, _) = w
        .upload(&mallory, "files", "loose/planted.pdf", "application/pdf", PDF)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    for token in [None, Some(ANON_KEY)] {
        let (status, _) = w
            .upload_with(token, "files", &foreign, "application/pdf", PDF, false)
            .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    // a folder the bucket's policy must read as an id, and cannot
    let (status, _) = w
        .upload(
            &alice,
            "qualification-documents",
            "not-an-id/x/cert.pdf",
            "application/pdf",
            PDF,
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // a bucket only the service itself may write to
    let (status, _) = w
        .upload(&alice, "compliance-logos", "logo.png", "image/png", b"png")
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // a bucket that does not exist, and words of the API that are not buckets
    for bucket in ["no-such-bucket", "sign", "list", "public"] {
        let (status, _) = w.upload(&alice, bucket, "a.pdf", "application/pdf", PDF).await;
        assert!(
            matches!(
                status,
                StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED | StatusCode::UNSUPPORTED_MEDIA_TYPE
            ),
            "{bucket}: {status}"
        );
    }
    // names that could be read as some other path
    for name in [
        format!("{acme}/../{other}/x.pdf"),
        format!("{acme}//x.pdf"),
        format!("{acme}/a\\b.pdf"),
    ] {
        let (status, _) = w.upload(&alice, "files", &name, "application/pdf", PDF).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{name}");
    }
    assert!(w.shelf.seen.lock().unwrap().is_empty(), "the store was never contacted");
    assert!(w.row("files", &foreign).await.is_none());
    w.done().await;
}

#[tokio::test]
async fn a_bucket_s_size_limit_and_allowed_types_hold() {
    let w = world().await;
    let acme = w.tenant().await;
    let alice = w.member(acme).await;
    let avatar = format!("{}/me.png", alice.id);

    // avatars: images only, five megabytes
    for kind in ["text/html", "image/svg+xml", "application/octet-stream", "nonsense"] {
        let (status, body) = w
            .upload(&alice, "avatars", &avatar, kind, b"<script>alert(1)</script>")
            .await;
        assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE, "{kind}: {body}");
    }
    let too_big = vec![7u8; 5 * 1024 * 1024 + 1];
    let (status, _) = w.upload(&alice, "avatars", &avatar, "image/png", &too_big).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(w.shelf.count("PUT"), 0);
    assert!(w.row("avatars", &avatar).await.is_none());

    // exactly at the limit is fine
    let at_limit = vec![7u8; 5 * 1024 * 1024];
    let (status, body) = w.upload(&alice, "avatars", &avatar, "image/png", &at_limit).await;
    assert_eq!(status, StatusCode::OK, "{body}");

    // nothing is larger than the service's own ceiling, whatever a bucket says
    let name = format!("{acme}/huge.bin");
    let huge = vec![1u8; 33 * 1024 * 1024];
    let (status, _) = w
        .upload(&alice, "files", &name, "application/octet-stream", &huge)
        .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(w.row("files", &name).await.is_none());
    assert_eq!(w.shelf.keys().len(), 1);
    w.done().await;
}

#[tokio::test]
async fn a_name_is_taken_once_and_replacing_needs_the_right_to_change() {
    let w = world().await;
    let acme = w.tenant().await;
    let (alice, bob) = (w.member(acme).await, w.member(acme).await);
    let name = format!("{acme}/once.pdf");

    assert_eq!(
        w.upload(&alice, "files", &name, "application/pdf", b"first").await.0,
        StatusCode::OK
    );
    let (status, body) = w.upload(&bob, "files", &name, "application/pdf", b"second").await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    // this bucket gives nobody the right to change a file, so "replace" is refused the same way
    let (status, _) = w
        .upload_with(Some(&bob.token), "files", &name, "application/pdf", b"second", true)
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(w.shelf.count("PUT"), 1, "the refused uploads were never stored");
    let (_, _, bytes) = w.get(Some(&alice.token), &format!("/object/files/{name}")).await;
    assert_eq!(&bytes[..], b"first");

    // an avatar may be replaced by its owner: the new bytes are served and the old ones are gone from the store
    let avatar = format!("{}/me.png", alice.id);
    assert_eq!(
        w.upload(&alice, "avatars", &avatar, "image/png", b"old face").await.0,
        StatusCode::OK
    );
    let (old_version, _, _) = w.row("avatars", &avatar).await.unwrap();
    let (status, body) = w
        .upload_with(Some(&alice.token), "avatars", &avatar, "image/png", b"new face", true)
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let (new_version, _, metadata) = w.row("avatars", &avatar).await.unwrap();
    assert_ne!(old_version, new_version);
    assert_eq!(metadata["size"], json!(8));
    let keys = w.shelf.keys();
    assert!(
        keys.contains(&format!("/pc-test/avatars/{new_version}"))
            && !keys.contains(&format!("/pc-test/avatars/{old_version}"))
    );
    // anyone may look at an avatar, signed in or not
    for token in [Some(bob.token.as_str()), None] {
        let (status, _, bytes) = w.get(token, &format!("/object/avatars/{avatar}")).await;
        assert_eq!((status, &bytes[..]), (StatusCode::OK, &b"new face"[..]));
    }
    // but not replace someone else's
    let (status, _) = w
        .upload_with(Some(&bob.token), "avatars", &avatar, "image/png", b"bob's face", true)
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (_, _, bytes) = w.get(None, &format!("/object/avatars/{avatar}")).await;
    assert_eq!(&bytes[..], b"new face");
    w.done().await;
}

#[tokio::test]
async fn bytes_whose_record_fails_are_removed_and_a_failing_store_leaves_no_record() {
    let w = world().await;
    let acme = w.tenant().await;
    let (alice, bob) = (w.member(acme).await, w.member(acme).await);
    let name = format!("{acme}/race.pdf");

    // Two people upload the same name at once. Both pass the first check, both store their bytes; one record
    // wins, and the loser's bytes are taken out of the store again.
    w.shelf.put_delay_ms.store(400, Ordering::Relaxed);
    let (first, second) = tokio::join!(
        w.upload(&alice, "files", &name, "application/pdf", b"alice's"),
        w.upload(&bob, "files", &name, "application/pdf", b"bob's"),
    );
    w.shelf.put_delay_ms.store(0, Ordering::Relaxed);
    let mut statuses = [first.0, second.0];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::CONFLICT]);
    assert_eq!(w.shelf.count("PUT"), 2);
    let (version, owner, _) = w.row("files", &name).await.unwrap();
    assert_eq!(
        w.shelf.keys(),
        [format!("/pc-test/files/{version}")],
        "only the winner's bytes remain"
    );
    let winner = if first.0 == StatusCode::OK { &alice } else { &bob };
    assert_eq!(owner, Some(winner.id));

    // the store refuses: the caller is told storage is unavailable, and nothing is recorded
    w.shelf.fail_puts.store(true, Ordering::Relaxed);
    let lost = format!("{acme}/lost.pdf");
    let (status, body) = w.upload(&alice, "files", &lost, "application/pdf", PDF).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert!(
        !body.to_string().contains("127.0.0.1"),
        "the store's address is not passed on"
    );
    assert!(w.row("files", &lost).await.is_none());
    w.shelf.fail_puts.store(false, Ordering::Relaxed);

    // a row whose bytes are missing from the store is "not found", not an error page
    w.shelf.objects.lock().unwrap().clear();
    let (status, _, _) = w.get(Some(&alice.token), &format!("/object/files/{name}")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // and a row this service did not write (no key of ours) has no bytes to give
    let alien = format!("{acme}/alien.pdf");
    sqlx::query("insert into storage.objects (bucket_id, name, version) values ('files', $1, '../avatars/x')")
        .bind(&alien)
        .execute(&w.admin)
        .await
        .unwrap();
    let gets = w.shelf.count("GET");
    let (status, _, _) = w.get(Some(&alice.token), &format!("/object/files/{alien}")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(w.shelf.count("GET"), gets);
    w.done().await;
}

#[tokio::test]
async fn a_link_serves_exactly_its_file_to_whoever_holds_it() {
    let w = world().await;
    let (acme, other) = (w.tenant().await, w.tenant().await);
    let (alice, mallory) = (w.member(acme).await, w.member(other).await);
    let name = format!("{acme}/plans/Care plan (v2).pdf");
    let second = format!("{acme}/plans/other.pdf");
    assert_eq!(
        w.upload(&alice, "files", &name, "application/pdf", PDF).await.0,
        StatusCode::OK
    );
    assert_eq!(
        w.upload(&alice, "files", &second, "application/pdf", b"second").await.0,
        StatusCode::OK
    );

    let link = w.link(&alice, "files", &name).await;
    // no sign-in at all: the link is the permission
    let (status, headers, bytes) = w.get(None, &link).await;
    assert_eq!((status, &bytes[..]), (StatusCode::OK, PDF));
    assert!(header(&headers, "content-disposition").starts_with("inline;"));
    assert_eq!(header(&headers, "cache-control"), "private, max-age=60");
    // asked for as a download, with and without a name of its own
    let (_, headers, _) = w.get(None, &format!("{link}&download=")).await;
    assert_eq!(
        header(&headers, "content-disposition"),
        "attachment; filename=\"Care plan _v2_.pdf\"; filename*=UTF-8''Care%20plan%20%28v2%29.pdf"
    );
    let (_, headers, _) = w.get(None, &format!("{link}&download=mine.pdf")).await;
    assert!(header(&headers, "content-disposition").starts_with("attachment; filename=\"mine.pdf\""));

    // the same token on another file, another bucket, or altered, opens nothing
    let token = link.split_once("?token=").unwrap().1;
    for path in [
        format!("/object/sign/files/{}?token={token}", enc(&second)),
        format!("/object/sign/avatars/{}?token={token}", enc(&name)),
        format!("{link}x"),
        format!(
            "/object/sign/files/{}?token=9999999999.{}",
            enc(&name),
            token.split_once('.').unwrap().1
        ),
        format!("/object/sign/files/{}", enc(&name)),
        format!("/object/sign/files/{}?token=", enc(&name)),
    ] {
        let (status, _, bytes) = w.get(None, &path).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
        assert!(!bytes.windows(4).any(|w| w == b"%PDF") && &bytes[..] != b"second");
    }
    // a link's token is not a sign-in, and a sign-in token is not a link
    let (status, _, _) = w.get(Some(token), &format!("/object/files/{}", enc(&name))).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _, _) = w
        .get(
            None,
            &format!("/object/sign/files/{}?token={}", enc(&name), alice.token),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // a link is made only for a file its maker can read, for a sensible time
    for (who, target) in [
        (Some(mallory.token.as_str()), name.clone()),
        (None, name.clone()),
        (Some(alice.token.as_str()), format!("{acme}/nothing.pdf")),
    ] {
        let (status, body) = w
            .json(
                "POST",
                who,
                &format!("/object/sign/files/{}", enc(&target)),
                json!({ "expiresIn": 600 }),
            )
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{body}");
        assert!(body.get("signedURL").is_none());
    }
    for bad in [json!(0), json!(-5), json!(10 * 366 * 24 * 3600 + 1)] {
        let (status, _) = w
            .json(
                "POST",
                Some(&alice.token),
                &format!("/object/sign/files/{}", enc(&name)),
                json!({ "expiresIn": bad }),
            )
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad}");
    }
    // ten years, which the app asks for on logos, is accepted
    let (status, _) = w
        .json(
            "POST",
            Some(&alice.token),
            &format!("/object/sign/files/{}", enc(&name)),
            json!({ "expiresIn": 315_360_000 }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    // found infected after the link was made: the link stops working
    let marked =
        sqlx::query("update public.upload_scans set scan_status = 'infected' where bucket = 'files' and path = $1")
            .bind(&name)
            .execute(&w.admin)
            .await
            .unwrap();
    assert_eq!(marked.rows_affected(), 1, "an upload is entered for scanning");
    let (status, _, _) = w.get(None, &link).await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // removed after the link was made: the same
    let other_link = w.link(&alice, "files", &second).await;
    assert_eq!(w.get(None, &other_link).await.0, StatusCode::OK);
    let (status, removed) = w
        .json(
            "DELETE",
            Some(&alice.token),
            "/object/files",
            json!({ "prefixes": [second] }),
        )
        .await;
    assert_eq!((status, removed.as_array().map(Vec::len)), (StatusCode::OK, Some(1)));
    assert_eq!(w.get(None, &other_link).await.0, StatusCode::NOT_FOUND);
    w.done().await;
}

#[tokio::test]
async fn in_a_bucket_that_requires_a_clean_scan_a_link_waits_for_it() {
    let w = world().await;
    let name = format!("{}/form.pdf", Uuid::new_v4());
    let (id, version) = (Uuid::new_v4(), Uuid::new_v4());
    // as the intake function would have stored it (callers cannot upload to this bucket themselves)
    sqlx::query(
        "insert into storage.objects (bucket_id, name, version, metadata, id) values ('intake-uploads', $1, $2, $3, $4)",
    )
    .bind(&name)
    .bind(version.to_string())
    .bind(json!({ "mimetype": "application/pdf", "size": PDF.len() }))
    .bind(id)
    .execute(&w.admin)
    .await
    .unwrap();
    w.shelf
        .objects
        .lock()
        .unwrap()
        .insert(format!("/pc-test/intake-uploads/{version}"), Bytes::from_static(PDF));
    let scan = |status: &'static str| {
        let (admin, name) = (w.admin.clone(), name.clone());
        async move {
            let set = sqlx::query(
                "update public.upload_scans set scan_status = $2::attachment_scan_status where bucket = 'intake-uploads' and path = $1",
            )
            .bind(&name)
            .bind(status)
            .execute(&admin)
            .await
            .unwrap();
            assert_eq!(
                set.rows_affected(),
                1,
                "the file was entered for scanning when it was stored"
            );
        }
    };
    // Nobody can be given a link to it through the API while it is unscanned...
    let acme = w.tenant().await;
    let alice = w.member(acme).await;
    let (status, _) = w
        .json(
            "POST",
            Some(&alice.token),
            &format!("/object/sign/intake-uploads/{name}"),
            json!({ "expiresIn": 60 }),
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    // ...so take the worst case: a genuine link, signed exactly as the service signs one (as if made earlier, or
    // by a member of staff who could read it then).
    let expires = now() + 600;
    let link = {
        use hmac::{Hmac, KeyInit, Mac};
        let mut derive = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
        derive.update(b"protectorcare file link v1");
        let mut mac = Hmac::<Sha256>::new_from_slice(&derive.finalize().into_bytes()).unwrap();
        mac.update(format!("{expires}\nintake-uploads\n{}\n{name}", id.simple()).as_bytes());
        use base64::Engine;
        let signature = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        format!(
            "/object/sign/intake-uploads/{name}?token={expires}.{}.{signature}",
            id.simple()
        )
    };
    let gets = w.shelf.count("GET");
    // not yet scanned: held back, and the store is not asked
    assert_eq!(w.get(None, &link).await.0, StatusCode::NOT_FOUND);
    scan("infected").await;
    assert_eq!(w.get(None, &link).await.0, StatusCode::NOT_FOUND);
    assert_eq!(w.shelf.count("GET"), gets);
    // scanned clean: served (which also shows the link above was a good one all along)
    scan("clean").await;
    let (status, _, bytes) = w.get(None, &link).await;
    assert_eq!((status, &bytes[..]), (StatusCode::OK, PDF));

    for statement in [
        "delete from storage.objects where bucket_id = 'intake-uploads' and name = $1",
        "delete from public.upload_scans where bucket = 'intake-uploads' and path = $1",
    ] {
        sqlx::query(statement).bind(&name).execute(&w.admin).await.unwrap();
    }
    w.done().await;
}

#[tokio::test]
async fn a_stored_file_can_never_be_a_page_of_this_site() {
    let w = world().await;
    let acme = w.tenant().await;
    let alice = w.member(acme).await;
    let page = b"<!doctype html><script>fetch('/rest/v1/profiles')</script>";
    for (file, declared) in [
        ("evil.html", "text/html"),
        ("evil.xhtml", "application/xhtml+xml"),
        ("evil.js", "text/javascript"),
        ("evil.bin", ""),
    ] {
        let name = format!("{acme}/{file}");
        assert_eq!(
            w.upload(&alice, "files", &name, declared, page).await.0,
            StatusCode::OK,
            "{file}"
        );
        let link = w.link(&alice, "files", &name).await;
        for (token, path) in [
            (None, link),
            (Some(alice.token.as_str()), format!("/object/files/{name}")),
        ] {
            let (status, headers, _) = w.get(token, &path).await;
            assert_eq!(status, StatusCode::OK);
            assert!(
                header(&headers, "content-disposition").starts_with("attachment;"),
                "{file}"
            );
            assert_eq!(header(&headers, "x-content-type-options"), "nosniff", "{file}");
            assert!(
                header(&headers, "content-security-policy").contains("sandbox"),
                "{file}"
            );
        }
    }
    // an SVG (which can carry script) is shown as an image, with scripts and loading switched off
    let name = format!("{acme}/logo.svg");
    let svg = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
    assert_eq!(
        w.upload(&alice, "files", &name, "image/svg+xml", svg).await.0,
        StatusCode::OK
    );
    let (_, headers, _) = w.get(None, &w.link(&alice, "files", &name).await).await;
    assert_eq!(header(&headers, "content-type"), "image/svg+xml");
    assert_eq!(
        header(&headers, "content-security-policy"),
        "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    );
    // a file declared as an image is served as that image type and never sniffed into something else
    let name = format!("{acme}/fake.png");
    assert_eq!(
        w.upload(&alice, "files", &name, "image/png", page).await.0,
        StatusCode::OK
    );
    let (_, headers, _) = w.get(None, &w.link(&alice, "files", &name).await).await;
    assert_eq!(
        (
            header(&headers, "content-type").as_str(),
            header(&headers, "x-content-type-options").as_str()
        ),
        ("image/png", "nosniff")
    );
    w.done().await;
}

#[tokio::test]
async fn removing_takes_only_what_the_caller_may_remove() {
    let w = world().await;
    let (acme, other) = (w.tenant().await, w.tenant().await);
    let (alice, mallory) = (w.member(acme).await, w.member(other).await);
    let mine = format!("{acme}/mine.pdf");
    let keep = format!("{acme}/keep.pdf");
    let theirs = format!("{other}/theirs.pdf");
    for (who, name) in [(&alice, &mine), (&alice, &keep), (&mallory, &theirs)] {
        assert_eq!(
            w.upload(who, "files", name, "application/pdf", PDF).await.0,
            StatusCode::OK
        );
    }
    let (mine_version, _, _) = w.row("files", &mine).await.unwrap();

    // signed out: nothing
    let (status, removed) = w
        .json("DELETE", None, "/object/files", json!({ "prefixes": [mine] }))
        .await;
    assert_eq!((status, removed), (StatusCode::OK, json!([])));
    // own file, someone else's, one that is not there, and a name that is no name
    let (status, removed) = w
        .json(
            "DELETE",
            Some(&alice.token),
            "/object/files",
            json!({ "prefixes": [mine, theirs, format!("{acme}/nothing.pdf"), "../x", ""] }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{removed}");
    let removed = removed.as_array().unwrap();
    assert_eq!(removed.len(), 1);
    assert_eq!(removed[0]["name"], json!(mine));
    assert!(w.row("files", &mine).await.is_none());
    assert!(w.row("files", &theirs).await.is_some() && w.row("files", &keep).await.is_some());
    let keys = w.shelf.keys();
    assert_eq!(keys.len(), 2);
    assert!(!keys.contains(&format!("/pc-test/files/{mine_version}")));
    // a name is a whole name: a folder's name removes nothing inside it
    let (_, removed) = w
        .json(
            "DELETE",
            Some(&alice.token),
            "/object/files",
            json!({ "prefixes": [acme.to_string()] }),
        )
        .await;
    assert_eq!(removed, json!([]));
    assert!(w.row("files", &keep).await.is_some());

    // too many names in one request
    let many: Vec<String> = (0..101).map(|i| format!("{acme}/{i}.pdf")).collect();
    let (status, _) = w
        .json(
            "DELETE",
            Some(&alice.token),
            "/object/files",
            json!({ "prefixes": many }),
        )
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // the store failing to drop the bytes does not bring the file back: the row is gone, the bytes unreachable
    w.shelf.fail_deletes.store(true, Ordering::Relaxed);
    let (status, removed) = w
        .json(
            "DELETE",
            Some(&alice.token),
            "/object/files",
            json!({ "prefixes": [keep] }),
        )
        .await;
    assert_eq!((status, removed.as_array().map(Vec::len)), (StatusCode::OK, Some(1)));
    assert!(w.row("files", &keep).await.is_none());
    assert_eq!(
        w.get(Some(&alice.token), &format!("/object/files/{keep}")).await.0,
        StatusCode::NOT_FOUND
    );
    w.done().await;
}

#[tokio::test]
async fn a_listing_shows_what_is_directly_inside_a_folder_of_what_the_caller_can_read() {
    let w = world().await;
    let (acme, other) = (w.tenant().await, w.tenant().await);
    let (alice, mallory) = (w.member(acme).await, w.member(other).await);
    for name in [
        "docs/b.pdf",
        "docs/a.pdf",
        "docs/sub/deep.pdf",
        "docs/sub/deeper/x.pdf",
        "elsewhere.pdf",
        "docs100%/x.pdf",
    ] {
        let name = format!("{acme}/{name}");
        assert_eq!(
            w.upload(&alice, "files", &name, "application/pdf", PDF).await.0,
            StatusCode::OK,
            "{name}"
        );
    }
    assert_eq!(
        w.upload(
            &mallory,
            "files",
            &format!("{other}/docs/secret.pdf"),
            "application/pdf",
            PDF
        )
        .await
        .0,
        StatusCode::OK
    );

    let folder = format!("{acme}/docs");
    let (status, listed) = w
        .json(
            "POST",
            Some(&alice.token),
            "/object/list/files",
            json!({ "prefix": folder }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{listed}");
    let names: Vec<&str> = listed
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["a.pdf", "b.pdf", "sub"]);
    // a file has its details; a folder is a name only
    assert!(listed[0]["id"].is_string() && listed[0]["metadata"]["size"] == json!(PDF.len()));
    assert!(listed[2]["id"].is_null() && listed[2]["metadata"].is_null());

    // newest first, as the worker's documents screen asks; folders after the files
    let (_, listed) = w
        .json(
            "POST",
            Some(&alice.token),
            "/object/list/files",
            json!({ "prefix": format!("{folder}/"), "limit": 100, "sortBy": { "column": "updated_at", "order": "desc" } }),
        )
        .await;
    let names: Vec<&str> = listed
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["a.pdf", "b.pdf", "sub"]);
    // pages
    let (_, listed) = w
        .json(
            "POST",
            Some(&alice.token),
            "/object/list/files",
            json!({ "prefix": folder, "limit": 1, "offset": 1 }),
        )
        .await;
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["name"], json!("b.pdf"));
    // the folder's name is taken as it is written, not as a pattern
    let (_, listed) = w
        .json(
            "POST",
            Some(&alice.token),
            "/object/list/files",
            json!({ "prefix": format!("{acme}/docs%") }),
        )
        .await;
    assert_eq!(listed, json!([]));
    let (_, listed) = w
        .json(
            "POST",
            Some(&alice.token),
            "/object/list/files",
            json!({ "prefix": format!("{acme}/doc") }),
        )
        .await;
    assert_eq!(listed, json!([]), "a folder is a whole name, not the start of one");
    // an order that is not one of the known ones is ignored, never run
    let (status, listed) = w
        .json(
            "POST",
            Some(&alice.token),
            "/object/list/files",
            json!({ "prefix": folder, "sortBy": { "column": "name; drop table storage.objects", "order": "desc; select 1" } }),
        )
        .await;
    assert_eq!((status, listed.as_array().map(Vec::len)), (StatusCode::OK, Some(3)));

    // someone else sees nothing of it: not in the folder, not at the top
    for prefix in [folder.clone(), String::new(), acme.to_string()] {
        let (status, listed) = w
            .json(
                "POST",
                Some(&mallory.token),
                "/object/list/files",
                json!({ "prefix": prefix }),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        let text = listed.to_string();
        assert!(
            !text.contains("a.pdf") && !text.contains(&acme.to_string()),
            "{prefix}: {text}"
        );
    }
    // signed out: no listing at all, of any bucket (not even the one whose files anyone may look at)
    for bucket in ["files", "avatars"] {
        for token in [None, Some(ANON_KEY)] {
            let (status, listed) = w
                .json(
                    "POST",
                    token,
                    &format!("/object/list/{bucket}"),
                    json!({ "prefix": "" }),
                )
                .await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{bucket}");
            assert!(!listed.is_array());
        }
    }
    w.done().await;
}

#[tokio::test]
async fn the_bare_bytes_are_accepted_too_and_a_session_that_has_ended_is_refused() {
    let w = world().await;
    let acme = w.tenant().await;
    let alice = w.member(acme).await;
    let name = format!("{acme}/raw.pdf");
    let request = Request::builder()
        .method("POST")
        .uri(format!("/storage/v1/object/files/{name}"))
        .header("authorization", format!("Bearer {}", alice.token))
        .header("content-type", "application/pdf")
        .header("cache-control", "max-age=120")
        .body(Body::from(PDF))
        .unwrap();
    let (status, _, _) = w.send(request).await;
    assert_eq!(status, StatusCode::OK);
    let (_, _, metadata) = w.row("files", &name).await.unwrap();
    assert_eq!(
        (metadata["mimetype"].clone(), metadata["cacheControl"].clone()),
        (json!("application/pdf"), json!("max-age=120"))
    );
    let (_, _, bytes) = w.get(Some(&alice.token), &format!("/object/files/{name}")).await;
    assert_eq!(&bytes[..], PDF);

    // signed out everywhere: the same token opens nothing more
    sqlx::query("delete from auth.sessions where user_id = $1")
        .bind(alice.id)
        .execute(&w.admin)
        .await
        .unwrap();
    let puts = w.shelf.count("PUT");
    assert_eq!(
        w.get(Some(&alice.token), &format!("/object/files/{name}")).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        w.upload(&alice, "files", &format!("{acme}/late.pdf"), "application/pdf", PDF)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let (status, _) = w
        .json(
            "POST",
            Some(&alice.token),
            &format!("/object/sign/files/{name}"),
            json!({ "expiresIn": 60 }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = w
        .json(
            "DELETE",
            Some(&alice.token),
            "/object/files",
            json!({ "prefixes": [name] }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _) = w
        .json(
            "POST",
            Some(&alice.token),
            "/object/list/files",
            json!({ "prefix": acme.to_string() }),
        )
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(w.shelf.count("PUT"), puts);
    assert!(w.row("files", &name).await.is_some());
    w.done().await;
}

#[tokio::test]
async fn without_a_store_set_up_nothing_is_served() {
    let state = state(2).await;
    let admin = admin().await;
    let (account, session) = live_session(&admin).await;
    let token = sign(&claims(account.id, session), SECRET);
    for (method, path, body) in [
        ("GET", "/storage/v1/object/files/a/b.pdf", None),
        ("GET", "/storage/v1/object/sign/files/a/b.pdf?token=1.x", None),
        ("POST", "/storage/v1/object/files/a/b.pdf", Some(json!({}))),
        (
            "POST",
            "/storage/v1/object/sign/files/a/b.pdf",
            Some(json!({ "expiresIn": 60 })),
        ),
        ("POST", "/storage/v1/object/list/files", Some(json!({ "prefix": "" }))),
        ("DELETE", "/storage/v1/object/files", Some(json!({ "prefixes": [] }))),
    ] {
        let (status, body) = call(&state, method, path, Some(&token), body).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{method} {path}: {body}");
    }
}

#[tokio::test]
async fn a_link_dies_with_its_file_even_when_the_name_is_used_again() {
    let w = world().await;
    let acme = w.tenant().await;
    let (alice, bob) = (w.member(acme).await, w.member(acme).await);
    let name = format!("{acme}/letter.pdf");
    assert_eq!(
        w.upload(&alice, "files", &name, "application/pdf", b"alice's letter")
            .await
            .0,
        StatusCode::OK
    );
    let link = w.link(&alice, "files", &name).await;
    assert_eq!(&w.get(None, &link).await.2[..], b"alice's letter");

    // the file is removed and someone else puts a different one under the same name
    let (status, _) = w
        .json(
            "DELETE",
            Some(&alice.token),
            "/object/files",
            json!({ "prefixes": [name] }),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        w.upload(&bob, "files", &name, "application/pdf", b"bob's payslip")
            .await
            .0,
        StatusCode::OK
    );
    let (status, _, bytes) = w.get(None, &link).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(
        !bytes.windows(3).any(|w| w == b"bob"),
        "the old link does not open the new file"
    );
    // a link made for the new file does
    let fresh = w.link(&bob, "files", &name).await;
    assert_eq!(&w.get(None, &fresh).await.2[..], b"bob's payslip");
    assert_ne!(link, fresh);
    w.done().await;
}

#[tokio::test]
async fn work_in_hand_is_finished_when_the_caller_goes_away() {
    let w = world().await;
    let acme = w.tenant().await;
    let alice = w.member(acme).await;
    let name = format!("{acme}/hang-up.pdf");

    // The caller hangs up while the bytes are on their way to the store: the upload is still finished, bytes and
    // record together.
    w.shelf.put_delay_ms.store(700, Ordering::Relaxed);
    let abandoned = tokio::time::timeout(
        std::time::Duration::from_millis(350),
        w.upload(&alice, "files", &name, "application/pdf", PDF),
    )
    .await;
    assert!(abandoned.is_err(), "the caller gave up before the answer");
    assert_eq!(w.shelf.count("PUT"), 1, "the bytes were already on their way");
    w.shelf.put_delay_ms.store(0, Ordering::Relaxed);
    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
    let (version, _, _) = w.row("files", &name).await.expect("recorded although nobody waited");
    assert_eq!(w.shelf.keys(), [format!("/pc-test/files/{version}")]);

    // The caller hangs up while a removed file's bytes are being taken out of the store: they are still taken out.
    w.shelf.delete_delay_ms.store(700, Ordering::Relaxed);
    let abandoned = tokio::time::timeout(
        std::time::Duration::from_millis(350),
        w.json(
            "DELETE",
            Some(&alice.token),
            "/object/files",
            json!({ "prefixes": [name] }),
        ),
    )
    .await;
    assert!(abandoned.is_err());
    assert!(w.row("files", &name).await.is_none(), "the row went first");
    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
    assert!(w.shelf.keys().is_empty(), "and the bytes followed");
    w.done().await;
}

#[tokio::test]
async fn the_caller_s_right_is_asked_again_once_the_bytes_have_arrived() {
    let w = world().await;
    let acme = w.tenant().await;
    let alice = w.member(acme).await;
    let name = format!("{acme}/too-late.pdf");

    // signed out everywhere while the file is on its way to the store
    w.shelf.put_delay_ms.store(600, Ordering::Relaxed);
    let (admin, id) = (w.admin.clone(), alice.id);
    let sign_out = async move {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        sqlx::query("delete from auth.sessions where user_id = $1")
            .bind(id)
            .execute(&admin)
            .await
            .unwrap();
    };
    let ((status, body), ()) = tokio::join!(w.upload(&alice, "files", &name, "application/pdf", PDF), sign_out);
    assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
    assert_eq!(w.shelf.count("PUT"), 1, "the bytes had been stored");
    assert!(w.row("files", &name).await.is_none(), "but were not recorded");
    assert!(w.shelf.keys().is_empty(), "and were taken out again");
    w.done().await;
}

#[tokio::test]
async fn only_an_upload_may_be_large_and_the_smaller_rules_hold() {
    let w = world().await;
    let acme = w.tenant().await;
    let alice = w.member(acme).await;

    // a request that is not a file is small, signed in or not
    let padding = "x".repeat(100 * 1024);
    for token in [None, Some(alice.token.as_str())] {
        for (method, path, body) in [
            ("POST", "/object/list/files".to_string(), json!({ "prefix": padding })),
            ("DELETE", "/object/files".to_string(), json!({ "prefixes": [padding] })),
            (
                "POST",
                format!("/object/sign/files/{acme}/a.pdf"),
                json!({ "expiresIn": 60, "pad": padding }),
            ),
        ] {
            let (status, _) = w.json(method, token, &path, body).await;
            assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{method} {path}");
        }
    }

    // the bare bytes are held to the bucket's limit as the form is
    let avatar = format!("{}/me.png", alice.id);
    let raw = |bytes: Vec<u8>| {
        Request::builder()
            .method("POST")
            .uri(format!("/storage/v1/object/avatars/{avatar}"))
            .header("authorization", format!("Bearer {}", alice.token))
            .header("content-type", "image/png")
            .body(Body::from(bytes))
            .unwrap()
    };
    assert_eq!(
        w.send(raw(vec![7u8; 5 * 1024 * 1024 + 1])).await.0,
        StatusCode::PAYLOAD_TOO_LARGE
    );
    assert!(w.row("avatars", &avatar).await.is_none());
    assert_eq!(w.send(raw(b"face".to_vec())).await.0, StatusCode::OK);

    // without "replace" a taken name is taken, even for the one person who could replace it
    let (status, _) = w.upload(&alice, "avatars", &avatar, "image/png", b"another").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(&w.get(None, &format!("/object/avatars/{avatar}")).await.2[..], b"face");

    // a name with hidden characters that change how it reads is not a name
    let (status, _) = w
        .upload(
            &alice,
            "files",
            &format!("{acme}/invoice-\u{202E}fdp.exe"),
            "application/pdf",
            PDF,
        )
        .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // a row whose version looks like one of ours but has no bytes (as rows copied from elsewhere would): asked
    // for once, not found; removing it removes the row and asks the store for that key only
    let ghost = format!("{acme}/ghost.pdf");
    let version = Uuid::new_v4();
    sqlx::query("insert into storage.objects (bucket_id, name, version) values ('files', $1, $2)")
        .bind(&ghost)
        .bind(version.to_string())
        .execute(&w.admin)
        .await
        .unwrap();
    let gets = w.shelf.count("GET");
    assert_eq!(
        w.get(Some(&alice.token), &format!("/object/files/{ghost}")).await.0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        w.shelf.count("GET"),
        gets + 1,
        "asked once: the row had not changed, so not again"
    );
    let (_, removed) = w
        .json(
            "DELETE",
            Some(&alice.token),
            "/object/files",
            json!({ "prefixes": [ghost] }),
        )
        .await;
    assert_eq!(removed.as_array().map(Vec::len), Some(1));
    let deletes: Vec<String> = w
        .shelf
        .seen
        .lock()
        .unwrap()
        .iter()
        .filter(|(method, _, _)| method == "DELETE")
        .map(|(_, path, _)| path.clone())
        .collect();
    assert_eq!(deletes, [format!("/pc-test/files/{version}")]);
    w.done().await;
}
