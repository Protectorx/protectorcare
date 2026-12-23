//! The upload scanner end to end: files uploaded through the real routes, a stand-in object store, and a
//! stand-in for the ClamAV wrapper that reads the form as the wrapper does and answers as told.

use crate::common;

use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::scan::{Pass, scan_pending_under, waits_are_over};
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

/// Only one scanner runs at a time (that is one of the things tested), so these tests take turns.
static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const EICAR: &[u8] = b"%PDF-1.4 X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const PDF: &[u8] = b"%PDF-1.7 an ordinary document";
const POISON: &[u8] = b"%PDF-1.7 POISON: the scanner cannot get through this one";
const PNG: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

#[derive(Default)]
struct Scanner {
    /// (status, body) answers to give first, in order. After them: 502 for a file containing "POISON", FOUND for
    /// one containing "EICAR", else OK.
    script: Mutex<Vec<(u16, String)>>,
    /// What each request carried: the authorization header and the file taken out of the form.
    seen: Mutex<Vec<(String, Bytes)>>,
    delay_ms: AtomicU64,
}

/// The file inside a form with exactly one field, named "file", as the wrapper's form reader would take it.
/// `None` if the body is not such a form.
fn file_in_form(headers: &HeaderMap, body: &[u8]) -> Option<Bytes> {
    let content_type = headers.get("content-type")?.to_str().ok()?;
    let boundary = content_type.strip_prefix("multipart/form-data; boundary=")?;
    let opening = format!("--{boundary}\r\n");
    let closing = format!("\r\n--{boundary}--\r\n");
    let rest = body.strip_prefix(opening.as_bytes())?;
    let rest = rest.strip_suffix(closing.as_bytes())?;
    let end_of_headers = rest.windows(4).position(|w| w == b"\r\n\r\n")?;
    let part_headers = std::str::from_utf8(&rest[..end_of_headers]).ok()?;
    if !part_headers.contains("name=\"file\"") {
        return None;
    }
    let file = &rest[end_of_headers + 4..];
    // the boundary must not occur inside the file, or the reader would stop there
    let marker = format!("\r\n--{boundary}");
    if file.windows(marker.len()).any(|w| w == marker.as_bytes()) {
        return None;
    }
    Some(Bytes::copy_from_slice(file))
}

async fn scanner_stub(scanner: Arc<Scanner>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let router = axum::Router::new()
        .route(
            "/scan",
            axum::routing::post(move |headers: HeaderMap, body: Bytes| {
                let scanner = scanner.clone();
                async move {
                    let authorization = headers
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    let Some(file) = file_in_form(&headers, &body) else {
                        return (
                            StatusCode::BAD_REQUEST,
                            r#"{"Status":"ERROR","Description":"invalid multipart request"}"#.to_string(),
                        );
                    };
                    scanner.seen.lock().unwrap().push((authorization, file.clone()));
                    let delay = scanner.delay_ms.load(Ordering::Relaxed);
                    tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
                    let scripted = {
                        let mut script = scanner.script.lock().unwrap();
                        (!script.is_empty()).then(|| script.remove(0))
                    };
                    let has = |word: &[u8]| file.windows(word.len()).any(|w| w == word);
                    let (status, answer) = scripted.unwrap_or_else(|| {
                        if has(b"POISON") {
                            (
                                502,
                                r#"{"Status":"ERROR","Description":"clamd could not scan the stream"}"#.to_string(),
                            )
                        } else if has(b"EICAR") {
                            (
                                200,
                                r#"{"Status":"FOUND","Description":"Eicar-Test-Signature"}"#.to_string(),
                            )
                        } else {
                            (200, r#"{"Status":"OK"}"#.to_string())
                        }
                    });
                    (StatusCode::from_u16(status).unwrap(), answer)
                }
            }),
        )
        .layer(axum::extract::DefaultBodyLimit::disable());
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    address
}

struct World {
    state: AppState,
    admin: PgPool,
    shelf: Arc<Shelf>,
    scanner: Arc<Scanner>,
    tenant: Uuid,
    user: Uuid,
    token: String,
    _turn: tokio::sync::MutexGuard<'static, ()>,
}

async fn world() -> World {
    let turn = TURN.lock().await;
    let shelf = Arc::new(Shelf::default());
    let scanner = Arc::new(Scanner::default());
    let mut config = config();
    config.s3_endpoint = Some(store_stub(shelf.clone()).await);
    config.s3_bucket = Some("pc-test".into());
    config.s3_access_key_id = Some("AKIDTEST".into());
    config.s3_secret_access_key = Some("store-secret".into());
    config.av_clamav_url = Some(scanner_stub(scanner.clone()).await);
    config.av_clamav_token = Some("scanner-token".into());
    let state = state_with(config, 6).await;
    let admin = admin().await;
    let tenant = Uuid::new_v4();
    sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Scan Test', $2)")
        .bind(tenant)
        .bind(format!("scan-{tenant}"))
        .execute(&admin)
        .await
        .unwrap();
    let (account, session) = live_session(&admin).await;
    sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
        .bind(account.id)
        .bind(tenant)
        .execute(&admin)
        .await
        .unwrap();
    World {
        state,
        admin,
        shelf,
        scanner,
        tenant,
        user: account.id,
        token: sign(&claims(account.id, session), SECRET),
        _turn: turn,
    }
}

impl World {
    async fn send(&self, request: Request<Body>) -> (StatusCode, Bytes) {
        let response = app(self.state.clone()).oneshot(request).await.unwrap();
        let status = response.status();
        (status, response.into_body().collect().await.unwrap().to_bytes())
    }

    async fn upload(&self, bucket: &str, name: &str, content_type: &str, bytes: &[u8], replace: bool) -> StatusCode {
        let request = Request::builder()
            .method("POST")
            .uri(format!("/storage/v1/object/{bucket}/{name}"))
            .header("authorization", format!("Bearer {}", self.token))
            .header("content-type", content_type)
            .header("x-upsert", replace.to_string())
            .body(Body::from(bytes.to_vec()))
            .unwrap();
        self.send(request).await.0
    }

    /// Upload to `<tenant>/<file>` in the files bucket.
    async fn file(&self, file: &str, bytes: &[u8]) -> String {
        let name = format!("{}/{file}", self.tenant);
        let status = self
            .upload("files", &name, "application/octet-stream", bytes, false)
            .await;
        assert_eq!(status, StatusCode::OK, "{name}");
        name
    }

    /// A file as something other than this service would store it: a row written directly, bytes on the shelf.
    async fn stored_directly(&self, bucket: &str, name: &str, bytes: &[u8]) {
        let version = Uuid::new_v4();
        sqlx::query("insert into storage.objects (bucket_id, name, version) values ($1, $2, $3)")
            .bind(bucket)
            .bind(name)
            .bind(version.to_string())
            .execute(&self.admin)
            .await
            .unwrap();
        self.shelf
            .objects
            .lock()
            .unwrap()
            .insert(format!("/pc-test/{bucket}/{version}"), Bytes::copy_from_slice(bytes));
    }

    /// The scan entry of a file.
    async fn entry(&self, bucket: &str, name: &str) -> Value {
        let (row,): (Value,) = sqlx::query_as(
            "select jsonb_build_object('status', scan_status, 'detail', scan_detail, 'detected', detected_type, \
                    'sha256', sha256, 'size', size_bytes, 'engine', scan_engine, 'scanned', scanned_at is not null, \
                    'declared', declared_type) \
               from public.upload_scans where bucket = $1 and path = $2",
        )
        .bind(bucket)
        .bind(name)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        row
    }

    async fn status(&self, name: &str) -> String {
        self.entry("files", name).await["status"].as_str().unwrap().to_string()
    }

    /// Set a file's entry as an administrator would.
    async fn set_entry(&self, bucket: &str, name: &str, status: &str, detail: &str) {
        let set = sqlx::query(
            "update public.upload_scans set scan_status = $3::attachment_scan_status, scan_detail = $4 \
              where bucket = $1 and path = $2",
        )
        .bind(bucket)
        .bind(name)
        .bind(status)
        .bind(detail)
        .execute(&self.admin)
        .await
        .unwrap();
        assert_eq!(set.rows_affected(), 1);
    }

    /// One pass over this test's own files in the tenant's folder.
    async fn pass(&self) -> Pass {
        scan_pending_under(&self.state, &self.tenant.to_string()).await.unwrap()
    }

    /// One pass over this test's own files in the user's folder (avatars).
    async fn pass_over_avatars(&self) -> Pass {
        scan_pending_under(&self.state, &self.user.to_string()).await.unwrap()
    }

    /// A link to a file, and what following it answers.
    async fn through_a_link(&self, name: &str) -> StatusCode {
        let (status, body) = call(
            &self.state,
            "POST",
            &format!("/storage/v1/object/sign/files/{name}"),
            Some(&self.token),
            Some(json!({ "expiresIn": 60 })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let request = Request::builder()
            .uri(format!("/storage/v1{}", body["signedURL"].as_str().unwrap()))
            .body(Body::empty())
            .unwrap();
        self.send(request).await.0
    }

    async fn scanned(&self) -> usize {
        self.scanner.seen.lock().unwrap().len()
    }

    async fn done(self) {
        let prefixes = vec![self.tenant.to_string(), self.user.to_string()];
        for (table, column) in [("storage.objects", "name"), ("public.upload_scans", "path")] {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "delete from {table} where split_part({column}, '/', 1) = any($1)"
            )))
            .bind(&prefixes)
            .execute(&self.admin)
            .await
            .unwrap();
        }
    }
}

#[tokio::test]
async fn a_clean_file_is_cleared_and_an_infected_one_is_held_back() {
    let w = world().await;
    // a file whose bytes could be mistaken for the form's own framing arrives at the scanner whole
    let tricky: Vec<u8> = [PDF, b"\r\n--\r\n------pc-scan-0000\r\n\r\n--\0\0\r\n"].concat();
    let good = w.file("letter.pdf", &tricky).await;
    let bad = w.file("invoice.pdf", EICAR).await;
    assert_eq!(
        (w.status(&good).await.as_str(), w.status(&bad).await.as_str()),
        ("pending", "pending")
    );

    let pass = w.pass().await;
    assert_eq!(
        (pass.clean, pass.infected, pass.failed, pass.left, pass.stopped),
        (1, 1, 0, 0, None)
    );

    let entry = w.entry("files", &good).await;
    assert_eq!(entry["status"], json!("clean"));
    assert_eq!(entry["engine"], json!("clamav"));
    assert_eq!(entry["detected"], json!("pdf"));
    assert_eq!(entry["size"], json!(tricky.len()));
    assert_eq!(
        entry["sha256"],
        json!(hex::encode(<sha2::Sha256 as sha2::Digest>::digest(&tricky)))
    );
    assert_eq!(entry["scanned"], json!(true));
    let entry = w.entry("files", &bad).await;
    assert_eq!(
        (entry["status"].clone(), entry["detail"].clone()),
        (json!("infected"), json!("Eicar-Test-Signature"))
    );

    // the scanner was sent each file whole and nothing else, with its token
    let seen = w.scanner.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 2);
    assert!(
        seen.iter()
            .all(|(authorization, _)| authorization == "Bearer scanner-token")
    );
    let mut files: Vec<&[u8]> = seen.iter().map(|(_, file)| &file[..]).collect();
    files.sort();
    let mut expected: Vec<&[u8]> = vec![&tricky, EICAR];
    expected.sort();
    assert_eq!(files, expected);

    // what the verdict does: the clean file can be linked to, the infected one cannot be reached through a link
    assert_eq!(w.through_a_link(&good).await, StatusCode::OK);
    assert_eq!(w.through_a_link(&bad).await, StatusCode::NOT_FOUND);

    // a second pass has nothing to do and asks the scanner nothing
    assert_eq!(w.pass().await, Pass::default());
    assert_eq!(w.scanned().await, 2);
    w.done().await;
}

#[tokio::test]
async fn every_file_is_scanned_and_one_that_is_not_what_its_name_says_is_not_cleared() {
    let w = world().await;
    let disguised = w.file("statement.pdf", b"MZ\x90\0 this is a program").await;
    let page = w.file("photo.png", b"<html><script>alert(1)</script>").await;
    let unlisted = w.file("tool.exe", b"MZ\x90\0 this is a program").await;
    let honest = w.file("scan.png", &[&PNG[..], &[1, 2, 3]].concat()).await;
    let nameless = w.file("README", b"plain notes").await;
    // malware under a name its bytes do not match: it is still put to the scanner, and what the scanner finds is
    // what is recorded
    let renamed = w.file("holiday.png", EICAR).await;

    let pass = w.pass().await;
    assert_eq!((pass.clean, pass.infected, pass.failed, pass.left), (2, 1, 3, 0));
    assert_eq!(w.scanned().await, 6, "every one of them went to the scanner");
    let entry = w.entry("files", &disguised).await;
    assert_eq!(entry["status"], json!("error"));
    assert_eq!(entry["detail"], json!("type_mismatch declared=pdf detected=unknown"));
    assert!(entry["sha256"].is_string(), "what it was is still recorded");
    assert_eq!(w.status(&page).await, "error");
    assert_eq!(w.status(&unlisted).await, "error");
    assert_eq!(w.status(&honest).await, "clean");
    // a name with no extension promises nothing: the scanner alone decides
    assert_eq!(w.status(&nameless).await, "clean");
    let entry = w.entry("files", &renamed).await;
    assert_eq!(
        (entry["status"].clone(), entry["detail"].clone()),
        (json!("infected"), json!("Eicar-Test-Signature"))
    );
    assert_eq!(w.through_a_link(&renamed).await, StatusCode::NOT_FOUND);
    w.done().await;
}

#[tokio::test]
async fn no_answer_is_not_a_verdict_however_long_the_scanner_is_down() {
    let w = world().await;
    let mut names = Vec::new();
    for i in 0..5 {
        names.push(w.file(&format!("doc-{i}.pdf"), PDF).await);
    }
    let all_pending = || async {
        for name in &names {
            assert_eq!(w.status(name).await, "pending", "{name}");
        }
    };
    // Answers that are not a verdict, of every kind: the scanner refusing, failing, saying something that only
    // looks like OK, or saying OK under a status that is not success.
    let not_verdicts = [
        (503, r#"{"Status":"ERROR","Description":"clamd unavailable"}"#),
        (401, r#"{"Status":"OK"}"#),
        (500, r#"{"Status":"OK"}"#),
        (302, r#"{"Status":"OK"}"#),
        (400, r#"{"Status":"OK"}"#),
        (413, r#"{"Status":"OK"}"#),
        (200, r#"{"Status":"NOT OK"}"#),
        (200, "OK"),
        (200, "<html>OK</html>"),
        (200, ""),
    ];
    *w.scanner.script.lock().unwrap() = not_verdicts.iter().map(|(s, b)| (*s, b.to_string())).collect();

    // three failures in a row end a pass
    let pass = w.pass().await;
    assert_eq!((pass.clean, pass.failed, pass.left), (0, 0, 3));
    assert_eq!(pass.stopped, Some("scanner_or_store_unavailable"));
    assert_eq!(w.scanned().await, 3);
    all_pending().await;
    // the files just tried wait their turn out; the pass goes on to the two not yet tried
    let pass = w.pass().await;
    assert_eq!((pass.left, pass.stopped), (2, None));
    assert_eq!(w.scanned().await, 5);
    // and with every one of them waiting, a pass asks the scanner nothing
    assert_eq!(w.pass().await, Pass::default());
    assert_eq!(w.scanned().await, 5);

    // However many times they are tried while the scanner answers nobody, none is given up on.
    *w.scanner.script.lock().unwrap() = vec![(503, String::new()); 60];
    for _ in 0..12 {
        waits_are_over(&w.state);
        let pass = w.pass().await;
        assert_eq!(
            (pass.clean, pass.failed, pass.stopped),
            (0, 0, Some("scanner_or_store_unavailable"))
        );
    }
    all_pending().await;

    // back up: everything is scanned
    w.scanner.script.lock().unwrap().clear();
    waits_are_over(&w.state);
    let pass = w.pass().await;
    assert_eq!((pass.clean, pass.left, pass.stopped), (5, 0, None));

    // a failure here and there among answers is not an outage: the pass carries on to the end
    let mut mixed = Vec::new();
    for i in 0..5 {
        mixed.push(w.file(&format!("mixed-{i}.pdf"), PDF).await);
    }
    let ok = r#"{"Status":"OK"}"#;
    *w.scanner.script.lock().unwrap() = [(502, ""), (200, ok), (502, ""), (200, ok), (502, "")]
        .iter()
        .map(|(s, b)| (*s, b.to_string()))
        .collect();
    let pass = w.pass().await;
    assert_eq!((pass.clean, pass.left, pass.stopped), (2, 3, None));
    waits_are_over(&w.state);
    assert_eq!(w.pass().await.clean, 3);

    // the store being away is the same: nothing is settled
    let late = w.file("late.pdf", PDF).await;
    w.shelf.fail_gets.store(true, Ordering::Relaxed);
    let pass = w.pass().await;
    assert_eq!((pass.failed, pass.left), (0, 1));
    assert_eq!(w.status(&late).await, "pending");
    w.shelf.fail_gets.store(false, Ordering::Relaxed);
    waits_are_over(&w.state);
    assert_eq!(w.pass().await.clean, 1);
    w.done().await;
}

#[tokio::test]
async fn a_file_the_scanner_cannot_get_through_does_not_hold_up_the_others_and_is_given_up_in_the_end() {
    let w = world().await;
    // an older file, real malware, and then three newer ones the scanner fails on every time
    let malware = w.file("older.pdf", EICAR).await;
    let mut poison = Vec::new();
    for i in 0..3 {
        poison.push(w.file(&format!("poison-{i}.pdf"), POISON).await);
    }
    // bytes that never reached the store are in the same position
    let ghost = format!("{}/ghost.pdf", w.tenant);
    sqlx::query("insert into storage.objects (bucket_id, name, version) values ('files', $1, $2)")
        .bind(&ghost)
        .bind(Uuid::new_v4().to_string())
        .execute(&w.admin)
        .await
        .unwrap();

    // first pass: the newest are tried first, three fail, the pass stops; the malware has not been reached
    let pass = w.pass().await;
    assert_eq!(
        (pass.infected, pass.left, pass.stopped),
        (0, 3, Some("scanner_or_store_unavailable"))
    );
    assert_eq!(w.status(&malware).await, "pending");
    // next pass: the ones that failed are waiting, so the older file is reached and caught
    let pass = w.pass().await;
    assert_eq!(pass.infected, 1);
    assert_eq!(w.status(&malware).await, "infected");

    // The scanner is plainly working (it has just given a verdict), so the files it keeps failing on are given
    // up on after their attempts: recorded as not cleared, with the reason.
    let mut given_up = 0;
    for _ in 0..8 {
        waits_are_over(&w.state);
        given_up += w.pass().await.failed;
    }
    assert_eq!(given_up, 4, "the three poison files and the one with no bytes");
    for name in &poison {
        let entry = w.entry("files", name).await;
        assert_eq!(entry["status"], json!("error"), "{name}");
        assert_eq!(
            entry["detail"],
            json!("no verdict after 5 attempts: scanner answered 502")
        );
    }
    assert_eq!(
        w.entry("files", &ghost).await["detail"],
        json!("no verdict after 5 attempts: download_failed")
    );
    // five attempts each, no more
    let asked_about_poison = w
        .scanner
        .seen
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, file)| &file[..] == POISON)
        .count();
    assert_eq!(asked_about_poison, 15);
    assert_eq!(w.pass().await, Pass::default());
    w.done().await;
}

#[tokio::test]
async fn a_verdict_is_for_the_bytes_that_were_scanned() {
    let w = world().await;
    let png = |tail: &[u8]| [&PNG[..], tail].concat();
    // An avatar is the one kind of file that can be replaced in place.
    let avatar = format!("{}/me.png", w.user);
    assert_eq!(
        w.upload("avatars", &avatar, "image/png", &png(b"first face"), false)
            .await,
        StatusCode::OK
    );
    assert_eq!(w.pass_over_avatars().await.clean, 1);
    assert_eq!(w.entry("avatars", &avatar).await["status"], json!("clean"));

    // replaced: the old verdict does not carry over to the new bytes
    assert_eq!(
        w.upload("avatars", &avatar, "image/png", &png(b"EICAR in a new face"), true)
            .await,
        StatusCode::OK
    );
    let entry = w.entry("avatars", &avatar).await;
    assert_eq!(entry["status"], json!("pending"));
    assert!(entry["sha256"].is_null() && entry["scanned"] == json!(false) && entry["engine"].is_null());
    assert_eq!(w.pass_over_avatars().await.infected, 1);
    assert_eq!(w.entry("avatars", &avatar).await["status"], json!("infected"));

    // removed and put back under the same name: the same
    let name = w.file("reused.pdf", PDF).await;
    assert_eq!(w.pass().await.clean, 1);
    let (status, _) = call(
        &w.state,
        "DELETE",
        "/storage/v1/object/files",
        Some(&w.token),
        Some(json!({ "prefixes": [name] })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        w.upload("files", &name, "application/pdf", EICAR, false).await,
        StatusCode::OK
    );
    assert_eq!(w.status(&name).await, "pending");
    assert_eq!(w.pass().await.infected, 1);
    assert_eq!(w.through_a_link(&name).await, StatusCode::NOT_FOUND);

    // Replaced while the scanner is still looking at the old bytes: the late verdict is not written over the new
    // file, which is scanned in its own right on the next pass.
    let racing = format!("{}/racing.png", w.user);
    assert_eq!(
        w.upload("avatars", &racing, "image/png", &png(b"harmless"), false)
            .await,
        StatusCode::OK
    );
    w.scanner.delay_ms.store(700, Ordering::Relaxed);
    let replace_meanwhile = async {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        w.upload("avatars", &racing, "image/png", &png(b"EICAR swapped in"), true)
            .await
    };
    let (pass, replaced) = tokio::join!(w.pass_over_avatars(), replace_meanwhile);
    w.scanner.delay_ms.store(0, Ordering::Relaxed);
    assert_eq!(replaced, StatusCode::OK);
    assert_eq!(
        (pass.clean, pass.left),
        (0, 1),
        "the verdict on the old bytes was not recorded"
    );
    assert_eq!(w.entry("avatars", &racing).await["status"], json!("pending"));
    assert_eq!(w.pass_over_avatars().await.infected, 1);
    assert_eq!(w.entry("avatars", &racing).await["status"], json!("infected"));
    w.done().await;
}

#[tokio::test]
async fn the_schema_itself_puts_an_entry_back_to_waiting_when_bytes_change() {
    let w = world().await;
    // Files written by something other than this service's upload route (a function with the service's rights,
    // a script): the schema's trigger is what protects those.
    let name = format!("{}/form.pdf", w.tenant);
    w.stored_directly("intake-uploads", &name, PDF).await;
    let readable = || async {
        let (allowed,): (bool,) = sqlx::query_as(
            "select public.upload_read_allowed(bucket_id, name, created_at) from storage.objects \
              where bucket_id = 'intake-uploads' and name = $1",
        )
        .bind(&name)
        .fetch_one(&w.admin)
        .await
        .unwrap();
        allowed
    };
    // this bucket requires a clean scan: held back until the verdict, readable after
    assert!(!readable().await);
    assert_eq!(w.pass().await.clean, 1);
    assert!(readable().await);

    // new bytes in place (the row given a new version): waiting again, and held back again
    let version = Uuid::new_v4();
    w.shelf
        .objects
        .lock()
        .unwrap()
        .insert(format!("/pc-test/intake-uploads/{version}"), Bytes::from_static(EICAR));
    sqlx::query("update storage.objects set version = $2 where bucket_id = 'intake-uploads' and name = $1")
        .bind(&name)
        .bind(version.to_string())
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.entry("intake-uploads", &name).await["status"], json!("pending"));
    assert!(!readable().await);
    assert_eq!(w.pass().await.infected, 1);
    assert!(!readable().await);

    // removed and stored again under the same name: the same; and who the entry says the file belongs to is kept
    sqlx::query("update public.upload_scans set scan_status = 'clean', tenant_id = $2 where bucket = 'intake-uploads' and path = $1")
        .bind(&name)
        .bind(w.tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    sqlx::query("delete from storage.objects where bucket_id = 'intake-uploads' and name = $1")
        .bind(&name)
        .execute(&w.admin)
        .await
        .unwrap();
    w.stored_directly("intake-uploads", &name, EICAR).await;
    let entry = w.entry("intake-uploads", &name).await;
    assert_eq!(entry["status"], json!("pending"));
    assert!(entry["sha256"].is_null() && entry["scanned"] == json!(false));
    let (tenant,): (Option<Uuid>,) =
        sqlx::query_as("select tenant_id from public.upload_scans where bucket = 'intake-uploads' and path = $1")
            .bind(&name)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(tenant, Some(w.tenant));
    assert!(!readable().await);
    // a change to the row that is not new bytes leaves a verdict alone
    assert_eq!(w.pass().await.infected, 1);
    sqlx::query("update storage.objects set last_accessed_at = now() where bucket_id = 'intake-uploads' and name = $1")
        .bind(&name)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.entry("intake-uploads", &name).await["status"], json!("infected"));
    w.done().await;
}

#[tokio::test]
async fn a_late_verdict_does_not_overwrite_one_set_meanwhile_unless_it_is_infected() {
    let w = world().await;
    // An administrator settles a file by hand while its scan is in flight.
    let good = w.file("good.pdf", PDF).await;
    w.scanner.delay_ms.store(600, Ordering::Relaxed);
    let by_hand = async {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        w.set_entry("files", &good, "error", "held by an administrator").await;
    };
    let (pass, ()) = tokio::join!(w.pass(), by_hand);
    assert_eq!((pass.clean, pass.left), (0, 1));
    let entry = w.entry("files", &good).await;
    assert_eq!(
        (entry["status"].clone(), entry["detail"].clone()),
        (json!("error"), json!("held by an administrator")),
        "a clean verdict arriving late leaves it as it was set"
    );

    // But the scanner finding something in the very bytes always stands, even over a release by hand.
    let bad = w.file("bad.pdf", EICAR).await;
    let released = async {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        w.set_entry("files", &bad, "clean", "released by an administrator")
            .await;
    };
    let (pass, ()) = tokio::join!(w.pass(), released);
    w.scanner.delay_ms.store(0, Ordering::Relaxed);
    assert_eq!(pass.infected, 1);
    assert_eq!(w.status(&bad).await, "infected");
    w.done().await;
}

#[tokio::test]
async fn files_stored_before_scanning_began_are_picked_up_and_only_one_scanner_runs() {
    let w = world().await;
    // a file with no scan entry at all (stored before its bucket was scanned)
    let name = w.file("old.pdf", PDF).await;
    sqlx::query("delete from public.upload_scans where bucket = 'files' and path = $1")
        .bind(&name)
        .execute(&w.admin)
        .await
        .unwrap();
    // and one in a bucket that is not scanned at all is left alone
    let elsewhere = format!("{}/plan.pdf", w.tenant);
    w.stored_directly("pm-onboarding", &elsewhere, EICAR).await;

    // two instances at once: one scans, the other stands back
    w.scanner.delay_ms.store(400, Ordering::Relaxed);
    let (first, second) = tokio::join!(w.pass(), w.pass());
    w.scanner.delay_ms.store(0, Ordering::Relaxed);
    let mut stopped = [first.stopped, second.stopped];
    stopped.sort();
    assert_eq!(stopped, [None, Some("another_scanner_is_running")]);
    assert_eq!(first.clean + second.clean, 1);
    assert_eq!(
        w.scanned().await,
        1,
        "scanned once, and the other bucket's file not at all"
    );
    let entry = w.entry("files", &name).await;
    assert_eq!(
        (entry["status"].clone(), entry["declared"].clone()),
        (json!("clean"), json!("pdf"))
    );
    let (entries,): (i64,) =
        sqlx::query_as("select count(*) from public.upload_scans where bucket = 'pm-onboarding' and path = $1")
            .bind(&elsewhere)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(entries, 0);
    w.done().await;
}

#[tokio::test]
async fn without_a_scanner_nothing_is_scanned_or_settled() {
    let turn = TURN.lock().await;
    let shelf = Arc::new(Shelf::default());
    let mut config = config();
    config.s3_endpoint = Some(store_stub(shelf.clone()).await);
    config.s3_bucket = Some("pc-test".into());
    config.s3_access_key_id = Some("AKIDTEST".into());
    config.s3_secret_access_key = Some("store-secret".into());
    let state = state_with(config, 3).await;
    assert!(!protectorcare_api::scan::configured(&state));
    let pass = protectorcare_api::scan::scan_pending(&state).await.unwrap();
    assert_eq!(pass.stopped, Some("not_configured"));
    assert_eq!(shelf.count("GET"), 0);
    drop(turn);
}
