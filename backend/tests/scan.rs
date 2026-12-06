//! The upload scanner end to end: files uploaded through the real routes, a stand-in object store, and a
//! stand-in for the ClamAV wrapper that answers as told.

mod common;

use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::scan::{Pass, scan_pending};
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

/// The scanner finds every waiting file in the database, so these tests take turns.
static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

const EICAR: &[u8] = b"%PDF-1.4 X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const PDF: &[u8] = b"%PDF-1.7 an ordinary document";

#[derive(Default)]
struct Scanner {
    /// (status, body) answers to give first, in order. After them: FOUND for a file containing "EICAR", else OK.
    script: Mutex<Vec<(u16, String)>>,
    /// What each request carried: the authorization header and the whole body.
    seen: Mutex<Vec<(String, Bytes)>>,
    delay_ms: AtomicU64,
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
                    scanner.seen.lock().unwrap().push((authorization, body.clone()));
                    tokio::time::sleep(std::time::Duration::from_millis(
                        scanner.delay_ms.load(Ordering::Relaxed),
                    ))
                    .await;
                    let scripted = {
                        let mut script = scanner.script.lock().unwrap();
                        (!script.is_empty()).then(|| script.remove(0))
                    };
                    let (status, answer) = scripted.unwrap_or_else(|| {
                        if body.windows(5).any(|w| w == b"EICAR") {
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
    // nothing left waiting by anything else: each test sees only its own files
    sqlx::query("delete from storage.objects o where not exists (select 1 from public.upload_scans s where s.bucket = o.bucket_id and s.path = o.name and s.scan_status <> 'pending')")
        .execute(&admin)
        .await
        .unwrap();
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

    /// Upload the bare bytes to `<tenant>/<file>` in the files bucket (or to the user's avatar folder).
    async fn upload(&self, bucket: &str, name: &str, bytes: &[u8], replace: bool) -> StatusCode {
        let request = Request::builder()
            .method("POST")
            .uri(format!("/storage/v1/object/{bucket}/{name}"))
            .header("authorization", format!("Bearer {}", self.token))
            .header("content-type", "application/octet-stream")
            .header("x-upsert", replace.to_string())
            .body(Body::from(bytes.to_vec()))
            .unwrap();
        self.send(request).await.0
    }

    async fn file(&self, file: &str, bytes: &[u8]) -> String {
        let name = format!("{}/{file}", self.tenant);
        assert_eq!(
            self.upload("files", &name, bytes, false).await,
            StatusCode::OK,
            "{name}"
        );
        name
    }

    /// The scan entry of a file: status, detail, detected type, sha256, size, engine.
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

    async fn pass(&self) -> Pass {
        scan_pending(&self.state).await.unwrap()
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
    let good = w.file("letter.pdf", PDF).await;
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
    assert_eq!(entry["size"], json!(PDF.len()));
    assert_eq!(
        entry["sha256"],
        json!(hex::encode(<sha2::Sha256 as sha2::Digest>::digest(PDF)))
    );
    assert_eq!(entry["scanned"], json!(true));
    let entry = w.entry("files", &bad).await;
    assert_eq!(
        (entry["status"].clone(), entry["detail"].clone()),
        (json!("infected"), json!("Eicar-Test-Signature"))
    );

    // the scanner was sent each file whole, in a form field named "file", with its token
    let seen = w.scanner.seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 2);
    for (authorization, body) in &seen {
        assert_eq!(authorization, "Bearer scanner-token");
        let text = String::from_utf8_lossy(body);
        assert!(text.contains("Content-Disposition: form-data; name=\"file\""), "{text}");
        assert!(
            !text.contains(&w.tenant.to_string()),
            "the file's name and owner are not sent"
        );
    }
    assert!(seen.iter().any(|(_, body)| body.windows(PDF.len()).any(|w| w == PDF)));

    // what the verdict does: the clean file can be linked to, the infected one cannot be reached through a link
    assert_eq!(w.through_a_link(&good).await, StatusCode::OK);
    assert_eq!(w.through_a_link(&bad).await, StatusCode::NOT_FOUND);

    // a second pass has nothing to do and asks the scanner nothing
    assert_eq!(w.pass().await, Pass::default());
    assert_eq!(w.scanner.seen.lock().unwrap().len(), 2);
    w.done().await;
}

#[tokio::test]
async fn only_an_explicit_clean_answer_clears_a_file() {
    let w = world().await;
    let answers = [
        (200, r#"{"Status":"NOT OK"}"#),
        (
            200,
            r#"{"Status":"ERROR","Description":"clamd could not scan the stream"}"#,
        ),
        (200, "OK"),
        (200, ""),
        (413, r#"{"Status":"ERROR","Description":"file exceeds scan limit"}"#),
        (400, r#"{"Status":"OK"}"#),
    ];
    let mut names = Vec::new();
    for (i, _) in answers.iter().enumerate() {
        names.push(w.file(&format!("doc-{i}.pdf"), PDF).await);
    }
    // newest first is the order they are scanned in: one scripted answer each
    *w.scanner.script.lock().unwrap() = answers.iter().rev().map(|(s, b)| (*s, b.to_string())).collect();
    let pass = w.pass().await;
    assert_eq!((pass.clean, pass.infected, pass.failed, pass.left), (0, 0, 6, 0));
    for name in &names {
        let entry = w.entry("files", name).await;
        assert_eq!(entry["status"], json!("error"), "{name}: {entry}");
        assert!(entry["detail"].as_str().is_some_and(|d| !d.is_empty()));
    }
    // settled as "not cleared": not asked about again by itself
    assert_eq!(w.pass().await, Pass::default());
    w.done().await;
}

#[tokio::test]
async fn a_file_that_is_not_what_its_name_says_is_not_cleared_whatever_the_scanner_would_say() {
    let w = world().await;
    let disguised = w.file("statement.pdf", b"MZ\x90\0 this is a program").await;
    let page = w.file("photo.png", b"<html><script>alert(1)</script>").await;
    let unlisted = w.file("tool.exe", b"MZ\x90\0 this is a program").await;
    let honest = w
        .file("scan.png", &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
        .await;
    let nameless = w.file("README", b"plain notes").await;

    let pass = w.pass().await;
    assert_eq!((pass.clean, pass.failed), (2, 3));
    let entry = w.entry("files", &disguised).await;
    assert_eq!(entry["status"], json!("error"));
    assert_eq!(entry["detail"], json!("type_mismatch declared=pdf detected=unknown"));
    assert!(entry["sha256"].is_string(), "what it was is still recorded");
    assert_eq!(w.status(&page).await, "error");
    assert_eq!(w.status(&unlisted).await, "error");
    assert_eq!(w.status(&honest).await, "clean");
    // a name with no extension promises nothing: the scanner alone decides
    assert_eq!(w.status(&nameless).await, "clean");
    // the mismatched files were never sent to the scanner
    assert_eq!(w.scanner.seen.lock().unwrap().len(), 2);
    w.done().await;
}

#[tokio::test]
async fn a_scanner_that_is_down_is_not_a_verdict() {
    let w = world().await;
    let mut names = Vec::new();
    for i in 0..5 {
        names.push(w.file(&format!("doc-{i}.pdf"), PDF).await);
    }
    // down: every answer a failure
    *w.scanner.script.lock().unwrap() =
        vec![(503, r#"{"Status":"ERROR","Description":"clamd unavailable"}"#.into()); 10];
    let pass = w.pass().await;
    assert_eq!((pass.clean, pass.failed, pass.left), (0, 0, 3));
    assert_eq!(pass.stopped, Some("scanner_or_store_unavailable"));
    assert_eq!(
        w.scanner.seen.lock().unwrap().len(),
        3,
        "it stopped asking after three failures in a row"
    );
    for name in &names {
        assert_eq!(w.status(name).await, "pending", "{name}");
    }
    // the token refused, or an OK under a status that is not success: equally no verdict
    *w.scanner.script.lock().unwrap() = vec![
        (401, r#"{"Status":"OK"}"#.into()),
        (500, r#"{"Status":"OK"}"#.into()),
        (302, r#"{"Status":"OK"}"#.into()),
    ];
    let pass = w.pass().await;
    assert_eq!(
        (pass.clean, pass.left, pass.stopped),
        (0, 3, Some("scanner_or_store_unavailable"))
    );

    // back up: everything is scanned, and one hiccup in the middle does not stop the pass
    *w.scanner.script.lock().unwrap() = vec![(200, r#"{"Status":"OK"}"#.into()), (502, String::new())];
    let pass = w.pass().await;
    assert_eq!((pass.clean, pass.left, pass.stopped), (4, 1, None));
    let pass = w.pass().await;
    assert_eq!((pass.clean, pass.left), (1, 0));
    for name in &names {
        assert_eq!(w.status(name).await, "clean", "{name}");
    }

    // the store being away is the same: nothing is settled
    let late = w.file("late.pdf", PDF).await;
    w.shelf.fail_gets.store(true, Ordering::Relaxed);
    let pass = w.pass().await;
    assert_eq!((pass.failed, pass.left), (0, 1));
    assert_eq!(w.status(&late).await, "pending");
    w.shelf.fail_gets.store(false, Ordering::Relaxed);
    // but bytes that are simply not there settle it: there is nothing to clear
    w.shelf.objects.lock().unwrap().clear();
    let pass = w.pass().await;
    assert_eq!((pass.failed, pass.left), (1, 0));
    assert_eq!(w.entry("files", &late).await["detail"], json!("download_failed"));
    w.done().await;
}

#[tokio::test]
async fn a_verdict_is_for_the_bytes_that_were_scanned() {
    let w = world().await;
    // An avatar is the one kind of file that can be replaced in place.
    let avatar = format!("{}/me.png", w.user);
    let png = |tail: &[u8]| [&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a][..], tail].concat();
    let upload_avatar = |bytes: Vec<u8>, replace: bool| {
        let (state, token, avatar) = (w.state.clone(), w.token.clone(), avatar.clone());
        async move {
            let request = Request::builder()
                .method("POST")
                .uri(format!("/storage/v1/object/avatars/{avatar}"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", "image/png")
                .header("x-upsert", replace.to_string())
                .body(Body::from(bytes))
                .unwrap();
            app(state).oneshot(request).await.unwrap().status()
        }
    };
    assert_eq!(upload_avatar(png(b"first face"), false).await, StatusCode::OK);
    assert_eq!(w.pass().await.clean, 1);
    assert_eq!(w.entry("avatars", &avatar).await["status"], json!("clean"));

    // replaced: the old verdict does not carry over to the new bytes
    assert_eq!(upload_avatar(png(b"EICAR in a new face"), true).await, StatusCode::OK);
    let entry = w.entry("avatars", &avatar).await;
    assert_eq!(entry["status"], json!("pending"));
    assert!(entry["sha256"].is_null() && entry["scanned"] == json!(false) && entry["engine"].is_null());
    assert_eq!(w.pass().await.infected, 1);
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
    assert_eq!(w.upload("files", &name, EICAR, false).await, StatusCode::OK);
    assert_eq!(w.status(&name).await, "pending");
    assert_eq!(
        w.through_a_link(&name).await,
        StatusCode::OK,
        "this bucket only records; the verdict is what matters next"
    );
    assert_eq!(w.pass().await.infected, 1);
    assert_eq!(w.through_a_link(&name).await, StatusCode::NOT_FOUND);

    // Replaced while the scanner is still looking at the old bytes: the late verdict is not written over the new
    // file, which is scanned in its own right on the next pass.
    let racing = format!("{}/racing.png", w.user);
    let upload_racing = |bytes: Vec<u8>, replace: bool| {
        let (state, token, racing) = (w.state.clone(), w.token.clone(), racing.clone());
        async move {
            let request = Request::builder()
                .method("POST")
                .uri(format!("/storage/v1/object/avatars/{racing}"))
                .header("authorization", format!("Bearer {token}"))
                .header("content-type", "image/png")
                .header("x-upsert", replace.to_string())
                .body(Body::from(bytes))
                .unwrap();
            app(state).oneshot(request).await.unwrap().status()
        }
    };
    assert_eq!(upload_racing(png(b"harmless"), false).await, StatusCode::OK);
    w.scanner.delay_ms.store(700, Ordering::Relaxed);
    let replace_meanwhile = async {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        upload_racing(png(b"EICAR swapped in"), true).await
    };
    let (pass, replaced) = tokio::join!(w.pass(), replace_meanwhile);
    w.scanner.delay_ms.store(0, Ordering::Relaxed);
    assert_eq!(replaced, StatusCode::OK);
    assert_eq!(
        (pass.clean, pass.left),
        (0, 1),
        "the verdict on the old bytes was not recorded"
    );
    assert_eq!(w.entry("avatars", &racing).await["status"], json!("pending"));
    assert_eq!(w.pass().await.infected, 1);
    assert_eq!(w.entry("avatars", &racing).await["status"], json!("infected"));
    w.done().await;
}

#[tokio::test]
async fn files_stored_before_scanning_began_are_picked_up_and_only_one_scanner_runs() {
    let w = world().await;
    // a file with no scan entry at all (stored before the bucket was scanned)
    let name = w.file("old.pdf", PDF).await;
    sqlx::query("delete from public.upload_scans where bucket = 'files' and path = $1")
        .bind(&name)
        .execute(&w.admin)
        .await
        .unwrap();
    // and one in a bucket whose scanning is off is left alone
    sqlx::query("update public.upload_scan_policy set mode = 'off' where bucket = 'avatars'")
        .execute(&w.admin)
        .await
        .unwrap();
    let avatar = format!("{}/me.png", w.user);
    let request = Request::builder()
        .method("POST")
        .uri(format!("/storage/v1/object/avatars/{avatar}"))
        .header("authorization", format!("Bearer {}", w.token))
        .header("content-type", "image/png")
        .body(Body::from(vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]))
        .unwrap();
    assert_eq!(w.send(request).await.0, StatusCode::OK);

    // two instances at once: one scans, the other stands back
    w.scanner.delay_ms.store(400, Ordering::Relaxed);
    let (first, second) = tokio::join!(w.pass(), w.pass());
    w.scanner.delay_ms.store(0, Ordering::Relaxed);
    sqlx::query("update public.upload_scan_policy set mode = 'record' where bucket = 'avatars'")
        .execute(&w.admin)
        .await
        .unwrap();
    let mut stopped = [first.stopped, second.stopped];
    stopped.sort();
    assert_eq!(stopped, [None, Some("another_scanner_is_running")]);
    assert_eq!(first.clean + second.clean, 1);
    assert_eq!(
        w.scanner.seen.lock().unwrap().len(),
        1,
        "scanned once, and the avatar not at all"
    );
    let entry = w.entry("files", &name).await;
    assert_eq!(
        (entry["status"].clone(), entry["declared"].clone()),
        (json!("clean"), json!("pdf"))
    );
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
    let pass = scan_pending(&state).await.unwrap();
    assert_eq!(pass.stopped, Some("not_configured"));
    assert_eq!(shelf.count("GET"), 0);
    drop(turn);
}
