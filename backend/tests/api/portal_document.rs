//! `mportal-document-url`: a participant or full-access family member opens a document the provider has shared
//! with them. End to end through `/functions/v1`, with the real access check and a stand-in for the object store.

use crate::common;

use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

const PDF: &[u8] = b"%PDF-1.7 a care plan";
const URL: &str = "/functions/v1/mportal-document-url";

struct World {
    state: AppState,
    admin: PgPool,
    shelf: Arc<Shelf>,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
}

enum Arg {
    Id(Uuid),
    MaybeId(Option<Uuid>),
    Text(String),
    Flag(bool),
}

struct Person {
    id: Uuid,
    token: String,
    session: Uuid,
}

/// An organisation, a participant with a portal login, and a document shared with them, stored.
struct Shared {
    tenant: Uuid,
    client: Uuid,
    document: Uuid,
    participant: Person,
}

async fn world() -> World {
    let shelf = Arc::new(Shelf::default());
    let mut config = config();
    config.s3_endpoint = Some(store_stub(shelf.clone()).await);
    config.s3_bucket = Some("pc-test".into());
    config.s3_access_key_id = Some("AKIDTEST".into());
    config.s3_secret_access_key = Some("store-secret".into());
    World {
        state: state_with(config, 4).await,
        admin: admin().await,
        shelf,
        tenants: Mutex::default(),
        users: Mutex::default(),
    }
}

impl World {
    /// Rows put in with the schema's triggers off (they want a whole organisation set up, would write audit
    /// entries of their own, and would not let a document be put in already shared).
    async fn raw(&self, sql: &str, binds: Vec<Arg>) {
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
        for bind in binds {
            q = match bind {
                Arg::Id(v) => q.bind(v),
                Arg::MaybeId(v) => q.bind(v),
                Arg::Text(v) => q.bind(v),
                Arg::Flag(v) => q.bind(v),
            };
        }
        q.execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
    }

    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        self.tenants.lock().unwrap().push(tenant);
        self.raw(
            "insert into public.tenants (id, name, slug) values ($1, 'Harbour Care', $2)",
            vec![Arg::Id(tenant), Arg::Text(format!("portal-doc-{tenant}"))],
        )
        .await;
        tenant
    }

    async fn person(&self, tenant: Option<Uuid>) -> Person {
        let (account, session) = live_session(&self.admin).await;
        self.users.lock().unwrap().push(account.id);
        self.raw(
            "update public.profiles set tenant_id = $2 where id = $1",
            vec![Arg::Id(account.id), Arg::MaybeId(tenant)],
        )
        .await;
        Person {
            id: account.id,
            token: sign(&claims(account.id, session), SECRET),
            session,
        }
    }

    /// A participant of `tenant`, with a portal login if one is given.
    async fn client(&self, tenant: Uuid, login: Option<Uuid>) -> Uuid {
        let client = Uuid::new_v4();
        self.raw(
            "insert into public.clients (id, tenant_id, name, user_id) values ($1, $2, 'Sarah O''Neil', $3)",
            vec![Arg::Id(client), Arg::Id(tenant), Arg::MaybeId(login)],
        )
        .await;
        client
    }

    async fn family(&self, tenant: Uuid, client: Uuid, scope: &str) -> Person {
        let person = self.person(None).await;
        self.raw(
            "insert into public.family_portal_users (tenant_id, client_id, email, name, user_id, access_scope) \
             values ($1, $2, 'family@example.test', 'Fran Family', $3, $4)",
            vec![
                Arg::Id(tenant),
                Arg::Id(client),
                Arg::Id(person.id),
                Arg::Text(scope.into()),
            ],
        )
        .await;
        person
    }

    /// A document of the participant's, shared with them or not, at `path` in the files bucket.
    async fn document(&self, tenant: Uuid, client: Uuid, name: &str, path: &str, shared: bool) -> Uuid {
        let id = Uuid::new_v4();
        self.raw(
            "insert into public.client_documents (id, tenant_id, client_id, file_name, file_path, mime_type, \
                    shared_with_client, shared_at) \
             values ($1, $2, $3, $4, $5, 'application/pdf', $6, now())",
            vec![
                Arg::Id(id),
                Arg::Id(tenant),
                Arg::Id(client),
                Arg::Text(name.into()),
                Arg::Text(path.into()),
                Arg::Flag(shared),
            ],
        )
        .await;
        id
    }

    /// A stored file, as an upload would have left it: its row (which enters it for the scan) and its bytes.
    async fn file(&self, name: &str, bytes: &'static [u8]) {
        let version = Uuid::new_v4();
        sqlx::query("insert into storage.objects (bucket_id, name, version, metadata) values ('files', $1, $2, $3)")
            .bind(name)
            .bind(version.to_string())
            .bind(json!({ "mimetype": "application/pdf", "size": bytes.len() }))
            .execute(&self.admin)
            .await
            .unwrap();
        self.shelf
            .objects
            .lock()
            .unwrap()
            .insert(format!("/pc-test/files/{version}"), Bytes::from_static(bytes));
    }

    async fn shared(&self) -> Shared {
        let tenant = self.tenant().await;
        let participant = self.person(None).await;
        let client = self.client(tenant, Some(participant.id)).await;
        let path = format!("client-docs/{tenant}/{client}/1712-care-plan.pdf");
        let document = self.document(tenant, client, "Care plan (2026).pdf", &path, true).await;
        self.file(&path, PDF).await;
        Shared {
            tenant,
            client,
            document,
            participant,
        }
    }

    async fn ask(&self, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(&self.state, "POST", URL, token, Some(body)).await
    }

    /// A request with this body as it is, and its answer.
    async fn send(&self, token: Option<&str>, body: impl Into<Body>) -> (StatusCode, Value) {
        let mut request = Request::builder().method("POST").uri(URL);
        if let Some(token) = token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        let response = app(self.state.clone())
            .oneshot(request.body(body.into()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn open(&self, link: &str) -> (StatusCode, HeaderMap, Bytes) {
        let request = Request::builder().method("GET").uri(link).body(Body::empty()).unwrap();
        let response = app(self.state.clone()).oneshot(request).await.unwrap();
        let (parts, body) = response.into_parts();
        (parts.status, parts.headers, body.collect().await.unwrap().to_bytes())
    }

    /// The opens recorded for a document: who opened it, and as what.
    async fn opens(&self, document: Uuid) -> Vec<(Option<Uuid>, Value)> {
        sqlx::query_as(
            "select user_id, new_data from public.audit_logs \
              where action = 'client_document_opened_in_app' and entity_id = $1 order by created_at",
        )
        .bind(document)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// Take away everything the test put in the development database.
    async fn done(self) {
        let tenants = self.tenants.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        for (sql, by_user) in [
            (
                "delete from storage.objects where bucket_id = 'files' and split_part(name, '/', 2) = any($1::text[])",
                false,
            ),
            (
                "delete from public.upload_scans where bucket = 'files' and split_part(path, '/', 2) = any($1::text[])",
                false,
            ),
            (
                "delete from public.audit_logs where tenant_id::text = any($1::text[])",
                false,
            ),
            (
                "delete from public.client_documents where tenant_id::text = any($1::text[])",
                false,
            ),
            (
                "delete from public.family_portal_users where tenant_id::text = any($1::text[])",
                false,
            ),
            (
                "delete from public.clients where tenant_id::text = any($1::text[])",
                false,
            ),
            ("delete from public.tenants where id::text = any($1::text[])", false),
            ("delete from public.profiles where id = any($1)", true),
            ("delete from auth.sessions where user_id = any($1)", true),
            ("delete from auth.users where id = any($1)", true),
        ] {
            let q = sqlx::query(sql);
            let tenants: Vec<String> = tenants.iter().map(Uuid::to_string).collect();
            let q = if by_user { q.bind(&users) } else { q.bind(tenants) };
            q.execute(&mut *tx).await.unwrap();
        }
        tx.commit().await.unwrap();
    }
}

#[tokio::test]
async fn a_participant_opens_a_shared_document_and_the_open_is_recorded() {
    let w = world().await;
    let s = w.shared().await;
    let (status, out) = w
        .ask(Some(&s.participant.token), json!({ "document_id": s.document }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let link = out["url"].as_str().unwrap().to_string();
    assert_eq!(
        out,
        json!({ "url": link, "name": "Care plan (2026).pdf", "expires_in": 300 })
    );
    // on this service, at the app's address, to exactly that file, saved under the document's own name
    let expected = format!(
        "https://app.example.test/storage/v1/object/sign/files/client-docs/{}/{}/1712-care-plan.pdf?token=",
        s.tenant, s.client
    );
    assert!(link.starts_with(&expected), "{link}");
    assert!(link.ends_with("&download=Care%20plan%20%282026%29.pdf"), "{link}");
    // it lasts the five minutes the answer says, and no longer
    let token = link.split("token=").nth(1).unwrap().split('&').next().unwrap();
    let expires: i64 = token.split('.').next().unwrap().parse().unwrap();
    let lasts = expires - now() as i64;
    assert!((295..=300).contains(&lasts), "{lasts}");
    let (status, headers, bytes) = w.open(&link).await;
    assert_eq!((status, &bytes[..]), (StatusCode::OK, PDF));
    assert_eq!(
        headers["content-disposition"].to_str().unwrap(),
        "attachment; filename=\"Care plan _2026_.pdf\"; filename*=UTF-8''Care%20plan%20%282026%29.pdf"
    );
    // the open is in the audit log, once, as the participant
    let opens = w.opens(s.document).await;
    assert_eq!(opens.len(), 1);
    assert_eq!(opens[0].0, Some(s.participant.id));
    assert_eq!(opens[0].1["viewer_role"], "participant");

    // a family member with full access may too; one with care updates only may not
    let full = w.family(s.tenant, s.client, "full").await;
    let (status, out) = w.ask(Some(&full.token), json!({ "document_id": s.document })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(w.opens(s.document).await.len(), 2);
    let care = w.family(s.tenant, s.client, "care").await;
    assert_eq!(
        w.ask(Some(&care.token), json!({ "document_id": s.document })).await,
        (StatusCode::FORBIDDEN, json!({ "error": "family_access_care_only" }))
    );
    assert_eq!(w.opens(s.document).await.len(), 2);

    // a document whose name has a folder in it, or characters that would make it read as another: saved under
    // that name made plain (Supabase passed it on as it was, for the browser to make safe)
    for (name, saved) in [
        ("Plan 2025/26.pdf", "Plan 2025_26.pdf"),
        ("Plan \u{202E}fdp.exe", "Plan _fdp.exe"),
    ] {
        let path = format!("client-docs/{}/{}/{}.pdf", s.tenant, s.client, Uuid::new_v4());
        let document = w.document(s.tenant, s.client, name, &path, true).await;
        w.file(&path, PDF).await;
        let (status, out) = w
            .ask(Some(&s.participant.token), json!({ "document_id": document }))
            .await;
        assert_eq!(status, StatusCode::OK, "{out}");
        assert_eq!(out["name"], name);
        let (status, headers, _) = w.open(out["url"].as_str().unwrap()).await;
        assert_eq!(status, StatusCode::OK);
        let disposition = headers["content-disposition"].to_str().unwrap();
        assert!(
            disposition.starts_with(&format!("attachment; filename=\"{saved}\"; ")),
            "{disposition}"
        );
    }
    w.done().await;
}

#[tokio::test]
async fn only_the_participant_s_own_shared_documents_are_given() {
    let w = world().await;
    let s = w.shared().await;
    let token = Some(s.participant.token.as_str());
    let not_found = (StatusCode::NOT_FOUND, json!({ "error": "document_not_found" }));

    // not shared; another participant's (even of the same organisation, and shared with them); no such document
    let private_path = format!("client-docs/{}/{}/private.pdf", s.tenant, s.client);
    let private = w
        .document(s.tenant, s.client, "Private.pdf", &private_path, false)
        .await;
    w.file(&private_path, PDF).await;
    let neighbour = w.client(s.tenant, None).await;
    let theirs_path = format!("client-docs/{}/{neighbour}/plan.pdf", s.tenant);
    let theirs = w.document(s.tenant, neighbour, "Plan.pdf", &theirs_path, true).await;
    w.file(&theirs_path, PDF).await;
    for id in [private, theirs, Uuid::new_v4()] {
        assert_eq!(w.ask(token, json!({ "document_id": id })).await, not_found);
    }
    // a shared document whose path is not in the participant's own folder
    let elsewhere = w
        .document(
            s.tenant,
            s.client,
            "Elsewhere.pdf",
            &format!("{}/elsewhere.pdf", s.tenant),
            true,
        )
        .await;
    assert_eq!(w.ask(token, json!({ "document_id": elsewhere })).await, not_found);
    // in the folder as text, but not a plain name once Supabase's storage had decoded it
    let escaped = format!(
        "client-docs/{}/{}/%2e%2e/%2e%2e/{neighbour}/plan.pdf",
        s.tenant, s.client
    );
    let escaping = w.document(s.tenant, s.client, "Escaping.pdf", &escaped, true).await;
    assert_eq!(w.ask(token, json!({ "document_id": escaping })).await, not_found);

    // someone who is not a portal user at all (a member of staff)
    let staff = w.person(Some(s.tenant)).await;
    assert_eq!(
        w.ask(Some(&staff.token), json!({ "document_id": s.document })).await,
        (StatusCode::FORBIDDEN, json!({ "error": "not_a_portal_user" }))
    );
    for id in [private, theirs, elsewhere, escaping, s.document] {
        assert!(w.opens(id).await.is_empty(), "nothing was opened");
    }

    // signed out: no token, the public key, a token this service did not sign, a session that has ended
    let unauthenticated = (StatusCode::UNAUTHORIZED, json!({ "error": "unauthenticated" }));
    let body = json!({ "document_id": s.document });
    assert_eq!(w.ask(None, body.clone()).await, unauthenticated);
    assert_eq!(w.ask(Some(ANON_KEY), body.clone()).await, unauthenticated);
    let forged = sign(
        &claims(s.participant.id, s.participant.session),
        "another-secret-another-secret-012345",
    );
    assert_eq!(w.ask(Some(&forged), body.clone()).await, unauthenticated);
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(s.participant.session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.ask(token, body).await, unauthenticated);
    assert!(w.opens(s.document).await.is_empty());

    // signed out, the request is not even read: not JSON, or far too long, it is still `unauthenticated`
    let padded = format!(r#"{{"document_id": "{}", "pad": "{}"}}"#, s.document, "x".repeat(4096));
    for signed_out in [None, Some(ANON_KEY)] {
        for body in ["{not json".to_string(), padded.clone()] {
            assert_eq!(w.send(signed_out, body).await, unauthenticated);
        }
    }

    // requests that are not for a document
    let other = w.person(None).await;
    let token = Some(other.token.as_str());
    assert_eq!(
        w.send(token, "{not json").await,
        (StatusCode::BAD_REQUEST, json!({ "error": "invalid_json" }))
    );
    // more than the request ever needs is not read
    assert_eq!(
        w.send(token, padded).await,
        (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "payload_too_large" }))
    );
    for body in [
        json!({}),
        json!({ "document_id": "" }),
        json!({ "document_id": "x" }),
        json!({ "document_id": 5 }),
        json!({ "document_id": Uuid::new_v4().simple().to_string() }),
    ] {
        assert_eq!(
            w.ask(token, body.clone()).await,
            (StatusCode::BAD_REQUEST, json!({ "error": "document_id_required" })),
            "{body}"
        );
    }
    w.done().await;
}

#[tokio::test]
async fn no_link_no_record_of_an_open() {
    let w = world().await;
    let s = w.shared().await;
    let token = Some(s.participant.token.as_str());
    let unavailable = (StatusCode::BAD_GATEWAY, json!({ "error": "file_unavailable" }));

    // shared, but its file is not in storage
    let missing = w
        .document(
            s.tenant,
            s.client,
            "Missing.pdf",
            &format!("client-docs/{}/{}/missing.pdf", s.tenant, s.client),
            true,
        )
        .await;
    assert_eq!(w.ask(token, json!({ "document_id": missing })).await, unavailable);
    // found infected by the upload scan: not linked to (the edge function signed it without asking)
    let infected_path = format!("client-docs/{}/{}/infected.pdf", s.tenant, s.client);
    let infected = w
        .document(s.tenant, s.client, "Infected.pdf", &infected_path, true)
        .await;
    w.file(&infected_path, PDF).await;
    let marked =
        sqlx::query("update public.upload_scans set scan_status = 'infected' where bucket = 'files' and path = $1")
            .bind(&infected_path)
            .execute(&w.admin)
            .await
            .unwrap();
    assert_eq!(marked.rows_affected(), 1, "a stored file is entered for scanning");
    assert_eq!(w.ask(token, json!({ "document_id": infected })).await, unavailable);
    // in neither case is an open recorded (the edge function's log showed opens that never happened)
    assert!(w.opens(missing).await.is_empty());
    assert!(w.opens(infected).await.is_empty());

    // a link made before the file was found infected stops working too
    let (status, out) = w.ask(token, json!({ "document_id": s.document })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let path = format!("client-docs/{}/{}/1712-care-plan.pdf", s.tenant, s.client);
    sqlx::query("update public.upload_scans set scan_status = 'infected' where bucket = 'files' and path = $1")
        .bind(&path)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.open(out["url"].as_str().unwrap()).await.0, StatusCode::NOT_FOUND);
    w.done().await;
}
