//! `participant-reports`: a subcontractor files an external report into an engaged participant's record, lists
//! their entity's reports and opens one. End to end through `/functions/v1`, with the real engagement gate and
//! a stand-in for the object store.

use crate::common;

use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Request, StatusCode};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tower::ServiceExt;
use uuid::Uuid;

const PDF: &[u8] = b"%PDF-1.7 an occupational therapy report";
const URL: &str = "/functions/v1/participant-reports";
const MAX_FILE: usize = 15 * 1024 * 1024;

struct World {
    state: AppState,
    admin: PgPool,
    shelf: Arc<Shelf>,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
    entities: Mutex<Vec<Uuid>>,
}

enum Arg {
    Id(Uuid),
    MaybeId(Option<Uuid>),
    Text(String),
}

struct Person {
    id: Uuid,
    token: String,
    session: Uuid,
}

/// The umbrella organisation, a participant of it, and a support coordinator engaged with them.
struct Engaged {
    tenant: Uuid,
    participant: Uuid,
    entity: Uuid,
    coordinator: Person,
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
        entities: Mutex::default(),
    }
}

fn data_url(mimetype: &str, bytes: &[u8]) -> String {
    format!("data:{mimetype};base64,{}", STANDARD.encode(bytes))
}

impl World {
    /// Rows put in with the schema's triggers off (they want a whole platform organisation set up, and would
    /// write audit entries of their own).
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
            };
        }
        q.execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
    }

    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        self.tenants.lock().unwrap().push(tenant);
        self.raw(
            "insert into public.tenants (id, name, slug) values ($1, 'Umbrella Care', $2)",
            vec![Arg::Id(tenant), Arg::Text(format!("participant-reports-{tenant}"))],
        )
        .await;
        tenant
    }

    async fn person(&self) -> Person {
        let (account, session) = live_session(&self.admin).await;
        self.users.lock().unwrap().push(account.id);
        Person {
            id: account.id,
            token: sign(&claims(account.id, session), SECRET),
            session,
        }
    }

    async fn participant(&self, tenant: Uuid) -> Uuid {
        let client = Uuid::new_v4();
        self.raw(
            "insert into public.clients (id, tenant_id, name) values ($1, $2, 'Pat Participant')",
            vec![Arg::Id(client), Arg::Id(tenant)],
        )
        .await;
        client
    }

    /// An entity of `kind` with `member` as an active member, actively engaged with `participant` (or with
    /// nobody).
    async fn entity(&self, tenant: Uuid, kind: &str, member: Uuid, participant: Option<Uuid>) -> Uuid {
        let entity = Uuid::new_v4();
        self.entities.lock().unwrap().push(entity);
        self.raw(
            "insert into public.business_entities (id, tenant_id, entity_type, legal_name, status, onboarding_status) \
             values ($1, $2, $3, 'Allied Health Pty Ltd', 'active', 'active')",
            vec![Arg::Id(entity), Arg::Id(tenant), Arg::Text(kind.into())],
        )
        .await;
        self.raw(
            "insert into public.business_entity_members (entity_id, user_id, role, active) values ($1, $2, 'owner', true)",
            vec![Arg::Id(entity), Arg::Id(member)],
        )
        .await;
        if participant.is_some() {
            self.raw(
                "insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) \
                 values ($1, $2, $3, $4, 'active')",
                vec![Arg::Id(tenant), Arg::MaybeId(participant), Arg::Id(entity), Arg::Text(kind.into())],
            )
            .await;
        }
        entity
    }

    async fn engaged(&self) -> Engaged {
        let tenant = self.tenant().await;
        let participant = self.participant(tenant).await;
        let coordinator = self.person().await;
        let entity = self
            .entity(tenant, "support_coordination", coordinator.id, Some(participant))
            .await;
        Engaged {
            tenant,
            participant,
            entity,
            coordinator,
        }
    }

    async fn ask(&self, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(&self.state, "POST", URL, token, Some(body)).await
    }

    async fn upload(
        &self,
        token: &str,
        participant: Uuid,
        name: &str,
        mimetype: &str,
        bytes: &[u8],
    ) -> (StatusCode, Value) {
        self.ask(
            Some(token),
            json!({ "action": "upload", "participant_id": participant, "file_base64": data_url(mimetype, bytes),
                    "file_name": name, "mime_type": mimetype, "report_type": "ot_report", "title": null }),
        )
        .await
    }

    async fn send(&self, request: Request<Body>) -> (StatusCode, HeaderMap, Bytes) {
        let response = app(self.state.clone()).oneshot(request).await.unwrap();
        let (parts, body) = response.into_parts();
        (parts.status, parts.headers, body.collect().await.unwrap().to_bytes())
    }

    /// A request that says how long it is (as a browser's does), so that it needs no upload place when it is
    /// small.
    async fn small(&self, token: &str, body: Value) -> (StatusCode, Value) {
        let body = body.to_string();
        let request = Request::builder()
            .method("POST")
            .uri(URL)
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .header("content-length", body.len().to_string())
            .body(Body::from(body))
            .unwrap();
        let (status, _, bytes) = self.send(request).await;
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn open(&self, link: &str) -> (StatusCode, HeaderMap, Bytes) {
        self.send(Request::builder().method("GET").uri(link).body(Body::empty()).unwrap())
            .await
    }

    /// The participant's documents: name, path, size, type, kind, status, by whom, notes.
    #[allow(clippy::type_complexity)]
    async fn documents(
        &self,
        participant: Uuid,
    ) -> Vec<(
        Uuid,
        String,
        String,
        Option<i32>,
        Option<String>,
        String,
        String,
        Option<String>,
        Option<String>,
    )> {
        sqlx::query_as(
            "select id, file_name, file_path, file_size, mime_type, document_type, status, uploaded_by, notes \
               from public.client_documents where client_id = $1 order by created_at",
        )
        .bind(participant)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    async fn audit(&self, tenant: Uuid) -> Vec<(Option<Uuid>, String, Value)> {
        sqlx::query_as(
            "select user_id, entity_type, new_data from public.audit_logs \
              where tenant_id = $1 and action = 'subcontractor_participant_report' order by created_at",
        )
        .bind(tenant)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    async fn stored(&self, tenant: Uuid) -> Vec<(String, Option<Uuid>, Value, String)> {
        sqlx::query_as(
            "select name, owner, metadata, version from storage.objects \
              where bucket_id = 'files' and split_part(name, '/', 1) = $1 order by created_at",
        )
        .bind(tenant.to_string())
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// Take away everything the test put in the development database.
    async fn done(self) {
        let tenants: Vec<String> = self.tenants.lock().unwrap().iter().map(Uuid::to_string).collect();
        let users = self.users.lock().unwrap().clone();
        let entities = self.entities.lock().unwrap().clone();
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        for sql in [
            "delete from storage.objects where bucket_id = 'files' and split_part(name, '/', 1) = any($1::text[])",
            "delete from public.upload_scans where bucket = 'files' and split_part(path, '/', 1) = any($1::text[])",
            "delete from storage.objects where bucket_id = 'files' and split_part(name, '/', 1) = 'client-docs' \
               and split_part(name, '/', 2) = any($1::text[])",
            "delete from public.upload_scans where bucket = 'files' and split_part(path, '/', 1) = 'client-docs' \
               and split_part(path, '/', 2) = any($1::text[])",
            "delete from public.audit_logs where tenant_id::text = any($1::text[])",
            "delete from public.client_documents where tenant_id::text = any($1::text[])",
            "delete from public.participant_engagements where tenant_id::text = any($1::text[])",
            "delete from public.clients where tenant_id::text = any($1::text[])",
        ] {
            sqlx::query(sql).bind(&tenants).execute(&mut *tx).await.unwrap();
        }
        for sql in [
            "delete from public.business_entity_members where entity_id = any($1)",
            "delete from public.business_entities where id = any($1)",
        ] {
            sqlx::query(sql).bind(&entities).execute(&mut *tx).await.unwrap();
        }
        sqlx::query("delete from public.tenants where id::text = any($1::text[])")
            .bind(&tenants)
            .execute(&mut *tx)
            .await
            .unwrap();
        for sql in [
            "delete from public.profiles where id = any($1)",
            "delete from auth.sessions where user_id = any($1)",
            "delete from auth.users where id = any($1)",
        ] {
            sqlx::query(sql).bind(&users).execute(&mut *tx).await.unwrap();
        }
        tx.commit().await.unwrap();
    }
}

/// A request that says it carries `length` bytes and never sends them.
fn never_arriving(token: &str, length: usize) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(URL)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .header("content-length", length.to_string())
        .body(Body::from_stream(futures_util::stream::pending::<
            Result<Bytes, std::io::Error>,
        >()))
        .unwrap()
}

#[tokio::test]
async fn a_report_is_filed_once_with_its_record_and_audit_entry_and_can_be_listed_and_opened() {
    let w = world().await;
    let e = w.engaged().await;
    let token = e.coordinator.token.as_str();
    let (status, out) = w
        .ask(
            Some(token),
            json!({ "action": "upload", "participant_id": e.participant,
                    "file_base64": data_url("application/pdf", PDF), "file_name": "OT report (v2) <final>.pdf",
                    "mime_type": "application/pdf", "report_type": "ot_report", "title": "Initial OT assessment" }),
        )
        .await;
    // a successful upload answers success (the edge function answered 500 after filing it)
    assert_eq!(status, StatusCode::OK, "{out}");
    let document: Uuid = out["document_id"].as_str().unwrap().parse().unwrap();
    assert_eq!(out, json!({ "ok": true, "document_id": document }));

    // the document row, attributed to the coordinator's entity, under the participant's own organisation
    let documents = w.documents(e.participant).await;
    assert_eq!(documents.len(), 1);
    let (id, name, path, size, mimetype, kind, status, by, notes) = documents[0].clone();
    assert_eq!(id, document);
    assert_eq!(name, "OT report (v2) _final_.pdf");
    let folder = format!("{}/participant-reports/{}/", e.tenant, e.participant);
    let random = path
        .strip_prefix(&folder)
        .and_then(|rest| rest.strip_suffix("-OT report (v2) _final_.pdf"));
    assert!(random.is_some_and(|r| Uuid::parse_str(r).is_ok()), "{path}");
    assert_eq!(
        (size, mimetype.as_deref(), kind.as_str(), status.as_str()),
        (Some(PDF.len() as i32), Some("application/pdf"), "ot_report", "received")
    );
    assert_eq!(by, Some(format!("entity:{}", e.entity)));
    assert_eq!(notes.as_deref(), Some("Initial OT assessment"));

    // the file: its row and its bytes, entered for the upload scan
    let stored = w.stored(e.tenant).await;
    assert_eq!(stored.len(), 1);
    let (stored_name, owner, metadata, version) = stored[0].clone();
    assert_eq!((stored_name.as_str(), owner), (path.as_str(), None));
    assert_eq!(
        (metadata["mimetype"].as_str(), metadata["size"].as_u64()),
        (Some("application/pdf"), Some(PDF.len() as u64))
    );
    assert_eq!(
        w.shelf
            .objects
            .lock()
            .unwrap()
            .get(&format!("/pc-test/files/{version}"))
            .map(|b| b.to_vec()),
        Some(PDF.to_vec())
    );
    let (scan,): (String,) =
        sqlx::query_as("select scan_status::text from public.upload_scans where bucket = 'files' and path = $1")
            .bind(&path)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert_eq!(scan, "pending");

    // the audit entry the edge function never got to write
    assert_eq!(
        w.audit(e.tenant).await,
        vec![(
            Some(e.coordinator.id),
            "client_documents".to_string(),
            json!({ "participant_id": e.participant, "entity_id": e.entity, "document_id": document, "report_type": "ot_report" })
        )]
    );

    // listed back, newest first, exactly as the screen reads it
    let (status, second) = w
        .upload(
            token,
            e.participant,
            "physio.png",
            "image/png",
            b"\x89PNG\r\n\x1a\nphysio",
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{second}");
    let (status, out) = w
        .ask(
            Some(token),
            json!({ "action": "list", "participant_id": e.participant }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let reports = out["reports"].as_array().unwrap();
    assert_eq!(reports.len(), 2);
    assert_eq!(reports[0]["id"], second["document_id"]);
    let created_at = reports[1]["created_at"].as_str().unwrap().to_string();
    assert!(
        chrono::DateTime::parse_from_rfc3339(&created_at).is_ok(),
        "{created_at}"
    );
    assert_eq!(
        reports[1],
        json!({ "id": document, "file_name": "OT report (v2) _final_.pdf", "document_type": "ot_report",
                "created_at": created_at, "notes": "Initial OT assessment" })
    );
    assert_eq!(reports[0]["notes"], Value::Null);

    // opened through a link to exactly that file, shown in place
    let (status, out) = w
        .ask(
            Some(token),
            json!({ "action": "sign", "participant_id": e.participant, "document_id": document }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let link = out["url"].as_str().unwrap();
    assert_eq!(out, json!({ "url": link }));
    assert!(
        link.starts_with(&format!(
            "https://app.example.test/storage/v1/object/sign/files/{}/participant-reports/",
            e.tenant
        )),
        "{link}"
    );
    // for the five minutes the edge function's links lasted, and no longer
    let token = link.split("token=").nth(1).unwrap();
    let expires: i64 = token.split('.').next().unwrap().parse().unwrap();
    let lasts = expires - now() as i64;
    assert!((295..=300).contains(&lasts), "{lasts}");
    let (status, headers, bytes) = w.open(link).await;
    assert_eq!((status, &bytes[..]), (StatusCode::OK, PDF));
    assert!(headers["content-disposition"].to_str().unwrap().starts_with("inline;"));
    w.done().await;
}

#[tokio::test]
async fn only_an_engaged_care_deliverer_may_file_and_only_its_own_reports_are_seen() {
    let w = world().await;
    let e = w.engaged().await;
    let (status, out) = w
        .upload(&e.coordinator.token, e.participant, "ot.pdf", "application/pdf", PDF)
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let filed = out["document_id"].clone();

    // not engaged with this participant (or engaged with another one only)
    let not_engaged = (
        StatusCode::FORBIDDEN,
        json!({ "error": "You're not engaged with this participant" }),
    );
    let stranger = w.person().await;
    let other_participant = w.participant(e.tenant).await;
    w.entity(e.tenant, "provider", stranger.id, Some(other_participant))
        .await;
    for action in ["upload", "list", "sign"] {
        assert_eq!(
            w.ask(
                Some(&stranger.token),
                json!({ "action": action, "participant_id": e.participant, "document_id": filed })
            )
            .await,
            not_engaged,
            "{action}"
        );
    }
    // a former member of the engaged entity
    let former = w.person().await;
    w.raw(
        "insert into public.business_entity_members (entity_id, user_id, role, active) values ($1, $2, 'staff', false)",
        vec![Arg::Id(e.entity), Arg::Id(former.id)],
    )
    .await;
    assert_eq!(
        w.ask(
            Some(&former.token),
            json!({ "action": "list", "participant_id": e.participant })
        )
        .await,
        not_engaged
    );

    // a plan manager administers funding and authors no care records: the narrowing log_participant_note has
    // (migration 20260804102000), applied to uploads; reading is unchanged
    let manager = w.person().await;
    w.entity(e.tenant, "plan_management", manager.id, Some(e.participant))
        .await;
    let (status, out) = w
        .upload(&manager.token, e.participant, "invoice.pdf", "application/pdf", PDF)
        .await;
    assert_eq!(
        (status, out),
        (
            StatusCode::FORBIDDEN,
            json!({ "error": "Plan managers cannot file reports into a participant's care record" })
        )
    );
    let (status, out) = w
        .ask(
            Some(&manager.token),
            json!({ "action": "list", "participant_id": e.participant }),
        )
        .await;
    // the coordinator's report is not the plan manager's to see
    assert_eq!((status, out), (StatusCode::OK, json!({ "reports": [] })));
    assert_eq!(
        w.ask(
            Some(&manager.token),
            json!({ "action": "sign", "participant_id": e.participant, "document_id": filed })
        )
        .await,
        (StatusCode::FORBIDDEN, json!({ "error": "Not found" }))
    );
    assert_eq!(w.documents(e.participant).await.len(), 1);
    assert_eq!(w.audit(e.tenant).await.len(), 1);

    // opening: only the entity's own reports, of this participant, where an upload stores them
    let coordinator = Some(e.coordinator.token.as_str());
    let sign_body =
        |document: Value| json!({ "action": "sign", "participant_id": e.participant, "document_id": document });
    let not_found = (StatusCode::FORBIDDEN, json!({ "error": "Not found" }));
    let staff_document = Uuid::new_v4();
    let misfiled = Uuid::new_v4();
    for (id, path, by) in [
        (
            staff_document,
            format!("{}/participant-reports/{}/x-staff.pdf", e.tenant, e.participant),
            "staff".to_string(),
        ),
        (
            misfiled,
            format!("client-docs/{}/{}/other.pdf", e.tenant, e.participant),
            format!("entity:{}", e.entity),
        ),
    ] {
        // the file is there: only the rules about the row refuse it
        sqlx::query("insert into storage.objects (bucket_id, name, version, metadata) values ('files', $1, $2, $3)")
            .bind(&path)
            .bind(Uuid::new_v4().to_string())
            .bind(json!({ "mimetype": "application/pdf", "size": 1 }))
            .execute(&w.admin)
            .await
            .unwrap();
        w.raw(
            "insert into public.client_documents (id, tenant_id, client_id, file_name, file_path, uploaded_by) \
             values ($1, $2, $3, 'x.pdf', $4, $5)",
            vec![
                Arg::Id(id),
                Arg::Id(e.tenant),
                Arg::Id(e.participant),
                Arg::Text(path),
                Arg::Text(by),
            ],
        )
        .await;
    }
    for document in [
        json!(staff_document),
        json!(misfiled),
        json!(Uuid::new_v4()),
        json!("not-an-id"),
        json!(filed.as_str().unwrap().replace('-', "")),
    ] {
        assert_eq!(
            w.ask(coordinator, sign_body(document.clone())).await,
            not_found,
            "{document}"
        );
    }
    // the entity's own report, asked for under another participant it is engaged with
    let second = w.participant(e.tenant).await;
    w.raw(
        "insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) \
         values ($1, $2, $3, 'support_coordination', 'active')",
        vec![Arg::Id(e.tenant), Arg::Id(second), Arg::Id(e.entity)],
    )
    .await;
    assert_eq!(
        w.ask(
            coordinator,
            json!({ "action": "sign", "participant_id": second, "document_id": filed })
        )
        .await,
        not_found
    );
    assert_eq!(
        w.ask(
            coordinator,
            json!({ "action": "sign", "participant_id": e.participant })
        )
        .await,
        (StatusCode::BAD_REQUEST, json!({ "error": "document_id required" }))
    );

    // the participant's record has been archived
    sqlx::query("update public.clients set deleted_at = now() where id = $1")
        .bind(second)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(
        w.ask(coordinator, json!({ "action": "list", "participant_id": second }))
            .await,
        (StatusCode::NOT_FOUND, json!({ "error": "Participant not found" }))
    );

    // no participant, or not an id; not JSON at all (read as an empty request, as before)
    for body in [
        json!({ "action": "list" }),
        json!({ "participant_id": "x" }),
        json!({ "participant_id": 5 }),
        json!({ "participant_id": [e.participant] }),
        json!({ "action": "list", "participant_id": e.participant.simple().to_string() }),
    ] {
        assert_eq!(
            w.ask(coordinator, body.clone()).await,
            (StatusCode::BAD_REQUEST, json!({ "error": "participant_id required" })),
            "{body}"
        );
    }
    let (status, _, bytes) = w
        .send(
            Request::builder()
                .method("POST")
                .uri(URL)
                .header("authorization", format!("Bearer {}", e.coordinator.token))
                .body(Body::from("{not json"))
                .unwrap(),
        )
        .await;
    assert_eq!(
        (status, serde_json::from_slice::<Value>(&bytes).unwrap()),
        (StatusCode::BAD_REQUEST, json!({ "error": "participant_id required" }))
    );

    // signed out: no token, the public key, a token this service did not sign, a session that has ended
    let unauthenticated = (StatusCode::UNAUTHORIZED, json!({ "error": "Not authenticated" }));
    let body = json!({ "action": "list", "participant_id": e.participant });
    assert_eq!(w.ask(None, body.clone()).await, unauthenticated);
    assert_eq!(w.ask(Some(ANON_KEY), body.clone()).await, unauthenticated);
    let forged = sign(
        &claims(e.coordinator.id, e.coordinator.session),
        "another-secret-another-secret-012345",
    );
    assert_eq!(w.ask(Some(&forged), body.clone()).await, unauthenticated);
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(e.coordinator.session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.ask(coordinator, body).await, unauthenticated);
    w.done().await;
}

#[tokio::test]
async fn only_the_file_types_and_sizes_the_screen_offers_are_taken() {
    let w = world().await;
    let e = w.engaged().await;
    let token = e.coordinator.token.as_str();
    let puts = w.shelf.count("PUT");
    let unsupported = (
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        json!({ "error": "Only PDF, Word (.doc, .docx), JPEG and PNG files can be uploaded" }),
    );
    for (name, mimetype) in [
        ("page.html", "text/html"),
        ("drawing.svg", "image/svg+xml"),
        ("setup.exe", "application/octet-stream"),
        ("report", "application/pdf"),
        // a name the picker allows, with a type that says otherwise
        ("report.pdf", "text/html"),
        ("scan.png", "image/svg+xml"),
    ] {
        assert_eq!(
            w.upload(token, e.participant, name, mimetype, PDF).await,
            unsupported,
            "{name}"
        );
    }
    let bad = |body: Value, message: &str| {
        let w = &w;
        let expected = (StatusCode::BAD_REQUEST, json!({ "error": message }));
        async move { assert_eq!(w.ask(Some(token), body.clone()).await, expected, "{body}") }
    };
    bad(
        json!({ "participant_id": e.participant, "file_name": "a.pdf" }),
        "file_base64 required",
    )
    .await;
    bad(
        json!({ "participant_id": e.participant, "file_base64": "", "file_name": "a.pdf" }),
        "file_base64 required",
    )
    .await;
    bad(json!({ "participant_id": e.participant, "file_base64": "data:application/pdf;base64,***", "file_name": "a.pdf" }), "invalid file encoding").await;
    bad(
        json!({ "participant_id": e.participant, "file_base64": "data:application/pdf;base64,", "file_name": "a.pdf" }),
        "file must be between 1 byte and 15 MB",
    )
    .await;
    let over = vec![b'%'; MAX_FILE + 1];
    assert_eq!(
        w.upload(token, e.participant, "big.pdf", "application/pdf", &over)
            .await,
        (
            StatusCode::BAD_REQUEST,
            json!({ "error": "file must be between 1 byte and 15 MB" })
        )
    );
    // a request that says it is too large is refused before it is read; one that turns out to be is refused too
    let too_large = json!({ "error": "file must be between 1 byte and 15 MB" });
    for (announced, body) in [
        (Some("30000000"), Vec::from(&b"{}"[..])),
        (None, vec![b' '; 23 * 1024 * 1024]),
    ] {
        let mut request = Request::builder()
            .method("POST")
            .uri(URL)
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json");
        if let Some(length) = announced {
            request = request.header("content-length", length);
        }
        let (status, _, bytes) = w.send(request.body(Body::from(body)).unwrap()).await;
        assert_eq!(
            (status, serde_json::from_slice::<Value>(&bytes).unwrap()),
            (StatusCode::PAYLOAD_TOO_LARGE, too_large.clone())
        );
    }
    // a title the database could not hold: refused before anything is stored (it was stored, and then failed)
    assert_eq!(
        w.ask(
            Some(token),
            json!({ "participant_id": e.participant, "file_base64": data_url("application/pdf", PDF),
                    "file_name": "ot.pdf", "mime_type": "application/pdf", "title": "nul \u{0} here" })
        )
        .await,
        (StatusCode::BAD_REQUEST, json!({ "error": "title is not valid text" }))
    );
    assert_eq!(w.shelf.count("PUT"), puts, "nothing refused was stored");
    assert!(w.documents(e.participant).await.is_empty());

    // the largest report the screen allows fits, as do Word files whose type the browser did not know
    let mut largest = b"%PDF-1.7 ".to_vec();
    largest.resize(MAX_FILE, b'x');
    let (status, out) = w
        .upload(token, e.participant, "largest.pdf", "application/pdf", &largest)
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    const LETTER: &[u8] = b"PK\x03\x04 a letter";
    let (status, out) = w.upload(token, e.participant, "letter.DOCX", "", LETTER).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    // a name longer than the 200 characters kept keeps its extension (the edge function's cut lost it)
    let long_name = format!(
        "OT functional capacity assessment {} (signed copy).pdf",
        "x".repeat(200)
    );
    let (status, out) = w.upload(token, e.participant, &long_name, "application/pdf", PDF).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let kept_name = format!("OT functional capacity assessment {}.pdf", "x".repeat(162));
    let types: Vec<(String, Option<i32>, Option<String>)> = w
        .documents(e.participant)
        .await
        .into_iter()
        .map(|d| (d.1, d.3, d.4))
        .collect();
    assert_eq!(
        types,
        vec![
            (
                "largest.pdf".to_string(),
                Some(MAX_FILE as i32),
                Some("application/pdf".to_string())
            ),
            (
                "letter.DOCX".to_string(),
                Some(LETTER.len() as i32),
                Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document".to_string())
            ),
            (kept_name, Some(PDF.len() as i32), Some("application/pdf".to_string())),
        ]
    );
    w.done().await;
}

#[tokio::test]
async fn what_the_request_names_is_made_safe_and_what_is_not_text_is_read_as_nothing() {
    let w = world().await;
    let e = w.engaged().await;
    let token = e.coordinator.token.as_str();

    // a name that reaches for other folders stays one name in the participant's own folder
    let (status, out) = w
        .upload(token, e.participant, "../../../etc/passwd.pdf", "application/pdf", PDF)
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    // a kind of report the screen does not offer is filed as "other report"; fields that are not text (here a
    // list of a hundred thousand numbers, which is skipped as it is read) are read as nothing
    let (status, out) = w
        .ask(
            Some(token),
            json!({ "participant_id": e.participant, "file_base64": data_url("application/pdf", PDF),
                    "file_name": "gp.pdf", "mime_type": "application/pdf", "report_type": "bogus",
                    "title": vec![0; 100_000] }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let (status, out) = w
        .ask(
            Some(token),
            json!({ "participant_id": e.participant, "file_base64": data_url("application/pdf", PDF),
                    "file_name": { "name": "x.html" }, "mime_type": ["text/html"],
                    "report_type": { "type": "ot_report" }, "title": 5 }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let documents = w.documents(e.participant).await;
    let folder = format!("{}/participant-reports/{}/", e.tenant, e.participant);
    let filed: Vec<(String, usize, String, Option<String>)> = documents
        .iter()
        .map(|d| {
            assert!(d.2.starts_with(&folder), "{}", d.2);
            (d.1.clone(), d.2.split('/').count(), d.5.clone(), d.8.clone())
        })
        .collect();
    assert_eq!(
        filed,
        vec![
            (".._.._.._etc_passwd.pdf".to_string(), 4, "ot_report".to_string(), None),
            ("gp.pdf".to_string(), 4, "external_report".to_string(), None),
            ("report.pdf".to_string(), 4, "external_report".to_string(), None),
        ]
    );
    let stored: Vec<String> = w.stored(e.tenant).await.into_iter().map(|s| s.0).collect();
    assert_eq!(stored, documents.iter().map(|d| d.2.clone()).collect::<Vec<_>>());
    w.done().await;
}

#[tokio::test]
async fn reports_are_listed_and_opened_only_under_the_participant_they_were_filed_for() {
    let w = world().await;
    let e = w.engaged().await;
    let token = e.coordinator.token.as_str();
    let second = w.participant(e.tenant).await;
    w.raw(
        "insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) \
         values ($1, $2, $3, 'support_coordination', 'active')",
        vec![Arg::Id(e.tenant), Arg::Id(second), Arg::Id(e.entity)],
    )
    .await;
    let (status, first_report) = w
        .upload(token, e.participant, "first.pdf", "application/pdf", PDF)
        .await;
    assert_eq!(status, StatusCode::OK, "{first_report}");
    let (status, second_report) = w.upload(token, second, "second.pdf", "application/pdf", PDF).await;
    assert_eq!(status, StatusCode::OK, "{second_report}");

    // each participant's list has only their own
    for (participant, report, name) in [
        (e.participant, &first_report, "first.pdf"),
        (second, &second_report, "second.pdf"),
    ] {
        let (status, out) = w
            .small(token, json!({ "action": "list", "participant_id": participant }))
            .await;
        assert_eq!(status, StatusCode::OK, "{out}");
        let reports = out["reports"].as_array().unwrap();
        assert_eq!(reports.len(), 1, "{out}");
        assert_eq!(
            (&reports[0]["id"], &reports[0]["file_name"]),
            (&report["document_id"], &json!(name))
        );
    }

    // a record of the second participant's that points at the first one's report (only possible past the
    // schema's guards): not opened under either, though the file is there and in the first one's folder
    let path = w.documents(e.participant).await[0].2.clone();
    let crossed = Uuid::new_v4();
    w.raw(
        "insert into public.client_documents (id, tenant_id, client_id, file_name, file_path, uploaded_by) \
         values ($1, $2, $3, 'first.pdf', $4, $5)",
        vec![
            Arg::Id(crossed),
            Arg::Id(e.tenant),
            Arg::Id(second),
            Arg::Text(path),
            Arg::Text(format!("entity:{}", e.entity)),
        ],
    )
    .await;
    for participant in [e.participant, second] {
        assert_eq!(
            w.small(
                token,
                json!({ "action": "sign", "participant_id": participant, "document_id": crossed })
            )
            .await,
            (StatusCode::FORBIDDEN, json!({ "error": "Not found" })),
            "{participant}"
        );
    }

    // at most the newest hundred are listed
    let third = w.participant(e.tenant).await;
    w.raw(
        "insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) \
         values ($1, $2, $3, 'support_coordination', 'active')",
        vec![Arg::Id(e.tenant), Arg::Id(third), Arg::Id(e.entity)],
    )
    .await;
    w.raw(
        "insert into public.client_documents (tenant_id, client_id, file_name, file_path, uploaded_by, document_type, \
                created_at) \
         select $1, $2, 'report ' || g || '.pdf', \
                $1::text || '/participant-reports/' || $2::text || '/' || g || '.pdf', $3, 'ot_report', \
                now() - g * interval '1 minute' \
           from generate_series(1, 101) g",
        vec![
            Arg::Id(e.tenant),
            Arg::Id(third),
            Arg::Text(format!("entity:{}", e.entity)),
        ],
    )
    .await;
    let (status, out) = w
        .small(token, json!({ "action": "list", "participant_id": third }))
        .await;
    assert_eq!(status, StatusCode::OK);
    let names: Vec<&str> = out["reports"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["file_name"].as_str().unwrap())
        .collect();
    let newest: Vec<String> = (1..=100).map(|g| format!("report {g}.pdf")).collect();
    assert_eq!(names, newest);
    w.done().await;
}

#[tokio::test]
async fn large_requests_share_the_upload_places_and_no_one_holds_more_than_two() {
    let w = world().await;
    let e = w.engaged().await;
    const LARGE: usize = 1024 * 1024;
    let busy = (
        StatusCode::SERVICE_UNAVAILABLE,
        json!({ "error": "Too many uploads in progress, try again shortly" }),
    );

    // a session that has ended is refused before a byte of the request is read or a place is taken
    let ended = w.person().await;
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(ended.session)
        .execute(&w.admin)
        .await
        .unwrap();
    let response = tokio::time::timeout(
        Duration::from_secs(5),
        app(w.state.clone()).oneshot(never_arriving(&ended.token, LARGE)),
    )
    .await
    .expect("answered without waiting for the request")
    .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    // four users each send two large requests that never finish arriving: every place is held
    let mut holding = Vec::new();
    for _ in 0..4 {
        let user = w.person().await;
        for _ in 0..2 {
            holding.push(tokio::spawn(
                app(w.state.clone()).oneshot(never_arriving(&user.token, LARGE)),
            ));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
        // a third from the same user is refused at once
        let response = tokio::time::timeout(
            Duration::from_secs(2),
            app(w.state.clone()).oneshot(never_arriving(&user.token, LARGE)),
        )
        .await
        .expect("refused without waiting")
        .unwrap();
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        let out: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(
            out,
            json!({ "error": "You have too many uploads in progress, try again shortly" })
        );
    }
    assert!(holding.iter().all(|h| !h.is_finished()), "all eight are held");

    // anyone else's large request waits a few seconds for a place, and is then asked to try again
    let started = Instant::now();
    assert_eq!(
        w.upload(&e.coordinator.token, e.participant, "ot.pdf", "application/pdf", PDF)
            .await,
        busy
    );
    assert!(started.elapsed() >= Duration::from_secs(4));
    // a request that says it is small needs no place
    assert_eq!(
        w.small(
            &e.coordinator.token,
            json!({ "action": "list", "participant_id": e.participant })
        )
        .await,
        (StatusCode::OK, json!({ "reports": [] }))
    );

    // the places come free when the requests holding them go away
    for held in &holding {
        held.abort();
    }
    let (status, out) = w
        .upload(&e.coordinator.token, e.participant, "ot.pdf", "application/pdf", PDF)
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    w.done().await;
}

#[tokio::test]
async fn a_report_that_is_not_recorded_leaves_nothing_behind() {
    let w = world().await;
    let e = w.engaged().await;
    let token = e.coordinator.token.as_str();

    // the store fails: nothing is recorded
    w.shelf.fail_puts.store(true, Ordering::Relaxed);
    assert_eq!(
        w.upload(token, e.participant, "ot.pdf", "application/pdf", PDF).await,
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Could not store the report" })
        )
    );
    w.shelf.fail_puts.store(false, Ordering::Relaxed);
    assert!(w.stored(e.tenant).await.is_empty());

    // the bytes are stored but the records cannot be written (the participant's row is held locked meanwhile,
    // so the document's record waits past the database's time limit): the file's row, the document and the audit
    // entry are all left out, and the bytes are taken away again
    let puts = w.shelf.count("PUT");
    let mut lock = w.admin.begin().await.unwrap();
    sqlx::query("select 1 from public.clients where id = $1 for update")
        .bind(e.participant)
        .execute(&mut *lock)
        .await
        .unwrap();
    let (status, out) = w.upload(token, e.participant, "ot.pdf", "application/pdf", PDF).await;
    lock.rollback().await.unwrap();
    assert_eq!(
        (status, out),
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "Could not record the report" })
        )
    );
    assert_eq!(w.shelf.count("PUT"), puts + 1, "the bytes were stored");
    let mut removed = false;
    for _ in 0..50 {
        if w.shelf.keys().is_empty() {
            removed = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(removed, "the bytes were taken out again: {:?}", w.shelf.keys());
    assert!(w.stored(e.tenant).await.is_empty());
    assert!(w.documents(e.participant).await.is_empty());
    assert!(w.audit(e.tenant).await.is_empty());
    let (scans,): (i64,) = sqlx::query_as(
        "select count(*) from public.upload_scans where bucket = 'files' and split_part(path, '/', 1) = $1",
    )
    .bind(e.tenant.to_string())
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(scans, 0, "no scan entry for a file that was never recorded");
    w.done().await;
}

#[tokio::test]
async fn no_report_is_filed_once_the_providers_subscription_has_ended() {
    let w = world().await;
    let e = w.engaged().await;
    let token = e.coordinator.token.as_str();
    let refusal = json!({ "error": "organisation_read_only",
        "message": "The participant's provider's ProtectorCare subscription has ended, so reports can't be filed into its records." });
    for closed in [false, true] {
        assert_eq!(lapse_paid(&w.admin, e.tenant, closed).await, if closed { "closed" } else { "read_only" });
        let (status, out) = w.upload(token, e.participant, "report.pdf", "application/pdf", PDF).await;
        assert_eq!((status, out), (StatusCode::FORBIDDEN, refusal.clone()), "closed: {closed}");
        // the entity's own reports are a read: still listed
        let (status, out) = w
            .ask(Some(token), json!({ "action": "list", "participant_id": e.participant }))
            .await;
        assert_eq!(status, StatusCode::OK, "{out}");
    }
    // nothing filed, nothing stored
    assert!(w.documents(e.participant).await.is_empty());
    assert!(w.stored(e.tenant).await.is_empty());
    // paid again: filed
    assert_eq!(pay(&w.admin, e.tenant).await, "open");
    let (status, out) = w.upload(token, e.participant, "report.pdf", "application/pdf", PDF).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(w.documents(e.participant).await.len(), 1);
    w.done().await;
}
