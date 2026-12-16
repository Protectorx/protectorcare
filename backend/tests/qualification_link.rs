//! `qualification-signed-url`: an auditor opens a worker's qualification document from the Auditor Portal.
//! End to end through `/functions/v1`, with the real policies and a stand-in for the object store.

mod common;

use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Request, StatusCode};
use common::*;
use http_body_util::BodyExt;
use protectorcare_api::{AppState, app};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;
use uuid::Uuid;

const PDF: &[u8] = b"%PDF-1.7 a worker's first aid certificate";
const URL: &str = "/functions/v1/qualification-signed-url";

struct World {
    state: AppState,
    admin: PgPool,
    shelf: Arc<Shelf>,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
    /// A worker holds one live qualification of each type: each one made here is of a type not used yet.
    types_used: AtomicUsize,
}

/// Qualification types, for qualifications of the same worker.
const TYPES: [&str; 10] = [
    "first_aid",
    "cpr",
    "police_check",
    "manual_handling",
    "ndis_worker_screening",
    "mental_health_first_aid",
    "wwcc_nsw",
    "wwvp_act",
    "blue_card_qld",
    "wwcc_vic",
];

enum Arg {
    Id(Uuid),
    MaybeId(Option<Uuid>),
    Text(String),
    MaybeText(Option<String>),
    Flag(bool),
}

struct Person {
    id: Uuid,
    token: String,
    session: Uuid,
}

/// An organisation with a worker, a qualification whose document is stored, and an auditor assigned to it.
struct Audited {
    tenant: Uuid,
    employee: Uuid,
    qualification: Uuid,
    path: String,
    auditor: Person,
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
        types_used: AtomicUsize::new(0),
    }
}

impl World {
    /// Rows put in with the schema's triggers off (they want a whole organisation set up, and would write audit
    /// entries of their own).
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
                Arg::MaybeText(v) => q.bind(v),
                Arg::Flag(v) => q.bind(v),
            };
        }
        q.execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
    }

    async fn tenant(&self, modules_on: bool) -> Uuid {
        let tenant = Uuid::new_v4();
        self.tenants.lock().unwrap().push(tenant);
        let slug = format!("qual-{tenant}");
        self.raw(
            "insert into public.tenants (id, name, slug) values ($1, 'Qualification Test', $2)",
            vec![Arg::Id(tenant), Arg::Text(slug)],
        )
        .await;
        self.raw(
            "insert into public.tenant_modules (tenant_id, module_id, is_enabled) \
             values ($1, 'auditor-portal', $2), ($1, 'compliance-docs', $2)",
            vec![Arg::Id(tenant), Arg::Flag(modules_on)],
        )
        .await;
        tenant
    }

    async fn person(&self, tenant: Option<Uuid>, roles: &[&str]) -> Person {
        let (account, session) = live_session(&self.admin).await;
        self.users.lock().unwrap().push(account.id);
        self.raw(
            "update public.profiles set tenant_id = $2 where id = $1",
            vec![Arg::Id(account.id), Arg::MaybeId(tenant)],
        )
        .await;
        for role in roles {
            self.raw(
                "insert into public.user_roles (user_id, role) values ($1, $2::app_role)",
                vec![Arg::Id(account.id), Arg::Text(role.to_string())],
            )
            .await;
        }
        Person {
            id: account.id,
            token: sign(&claims(account.id, session), SECRET),
            session,
        }
    }

    async fn auditor(&self, tenant: Uuid, status: &str) -> Person {
        let auditor = self.person(None, &["auditor"]).await;
        self.raw(
            "insert into public.auditor_assignments (auditor_user_id, tenant_id, status) values ($1, $2, $3)",
            vec![Arg::Id(auditor.id), Arg::Id(tenant), Arg::Text(status.to_string())],
        )
        .await;
        auditor
    }

    async fn employee(&self, tenant: Uuid) -> Uuid {
        let id = Uuid::new_v4();
        self.raw(
            "insert into public.employees (id, tenant_id, full_name) values ($1, $2, 'Wendy Worker')",
            vec![Arg::Id(id), Arg::Id(tenant)],
        )
        .await;
        id
    }

    async fn qualification(&self, tenant: Uuid, employee: Uuid, document: Option<&str>) -> Uuid {
        let id = Uuid::new_v4();
        let kind = TYPES[self.types_used.fetch_add(1, Ordering::Relaxed) % TYPES.len()];
        self.raw(
            "insert into public.employee_qualifications (id, tenant_id, employee_id, qualification_type, expiry_date, document_url) \
             values ($1, $2, $3, $5::qualification_type_enum, current_date + 365, $4)",
            vec![
                Arg::Id(id),
                Arg::Id(tenant),
                Arg::Id(employee),
                Arg::MaybeText(document.map(str::to_string)),
                Arg::Text(kind.to_string()),
            ],
        )
        .await;
        id
    }

    /// A stored file, as an upload would have left it: its row (which enters it for the scan) and its bytes.
    async fn file(&self, bucket: &str, name: &str, bytes: &'static [u8]) {
        let version = Uuid::new_v4();
        sqlx::query("insert into storage.objects (bucket_id, name, version, metadata) values ($1, $2, $3, $4)")
            .bind(bucket)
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
            .insert(format!("/pc-test/{bucket}/{version}"), Bytes::from_static(bytes));
    }

    async fn audited(&self) -> Audited {
        let tenant = self.tenant(true).await;
        let employee = self.employee(tenant).await;
        let path = format!("{tenant}/{employee}/first aid (2026).pdf");
        let qualification = self.qualification(tenant, employee, Some(&path)).await;
        self.file("qualification-documents", &path, PDF).await;
        let auditor = self.auditor(tenant, "active").await;
        Audited {
            tenant,
            employee,
            qualification,
            path,
            auditor,
        }
    }

    async fn ask(&self, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(&self.state, "POST", URL, token, Some(body)).await
    }

    async fn open(&self, link: &str) -> (StatusCode, HeaderMap, Bytes) {
        let request = Request::builder().method("GET").uri(link).body(Body::empty()).unwrap();
        let response = app(self.state.clone()).oneshot(request).await.unwrap();
        let (parts, body) = response.into_parts();
        (parts.status, parts.headers, body.collect().await.unwrap().to_bytes())
    }

    /// Take away everything the test put in the development database.
    async fn done(self) {
        let tenants = self.tenants.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        let prefixes: Vec<String> = tenants.iter().map(Uuid::to_string).collect();
        let mut tx = self.admin.begin().await.unwrap();
        sqlx::query("set local session_replication_role = replica")
            .execute(&mut *tx)
            .await
            .unwrap();
        for (sql, by_user) in [
            (
                "delete from storage.objects where split_part(name, '/', 1) = any($1::text[])",
                false,
            ),
            (
                "delete from public.upload_scans where split_part(path, '/', 1) = any($1::text[])",
                false,
            ),
            (
                "delete from public.employee_qualifications where tenant_id::text = any($1::text[])",
                false,
            ),
            (
                "delete from public.employees where tenant_id::text = any($1::text[])",
                false,
            ),
            (
                "delete from public.auditor_assignments where tenant_id::text = any($1::text[])",
                false,
            ),
            (
                "delete from public.tenant_modules where tenant_id::text = any($1::text[])",
                false,
            ),
            ("delete from public.tenants where id::text = any($1::text[])", false),
            ("delete from public.user_roles where user_id = any($1)", true),
            ("delete from public.profiles where id = any($1)", true),
            ("delete from auth.sessions where user_id = any($1)", true),
            ("delete from auth.users where id = any($1)", true),
        ] {
            let q = sqlx::query(sql);
            let q = if by_user { q.bind(&users) } else { q.bind(&prefixes) };
            q.execute(&mut *tx).await.unwrap();
        }
        tx.commit().await.unwrap();
    }
}

#[tokio::test]
async fn an_auditor_opens_a_qualification_their_list_shows() {
    let w = world().await;
    let a = w.audited().await;
    let (status, out) = w
        .ask(Some(&a.auditor.token), json!({ "qualification_id": a.qualification }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let link = out["signed_url"].as_str().unwrap().to_string();
    assert_eq!(out, json!({ "signed_url": link, "expires_in": 900 }));
    // a path on this service, the name encoded
    let expected = format!(
        "/storage/v1/object/sign/qualification-documents/{}/{}/first%20aid%20%282026%29.pdf?token=",
        a.tenant, a.employee
    );
    assert!(link.starts_with(&expected), "{link}");
    // the link opens the file, with no sign-in, shown in place
    let (status, headers, bytes) = w.open(&link).await;
    assert_eq!((status, &bytes[..]), (StatusCode::OK, PDF));
    assert!(headers["content-disposition"].to_str().unwrap().starts_with("inline;"));

    // an assignment whose result has been submitted still sees the list, so it can open what is on it (it was
    // refused before)
    let submitted = w.auditor(a.tenant, "result_submitted").await;
    let (status, out) = w
        .ask(Some(&submitted.token), json!({ "qualification_id": a.qualification }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    w.done().await;
}

#[tokio::test]
async fn only_an_auditor_with_a_live_assignment_to_that_organisation_may() {
    let w = world().await;
    let a = w.audited().await;
    let forbidden = json!({ "error": "Forbidden" });
    let ask = |token: String| {
        let w = &w;
        let id = a.qualification;
        async move { w.ask(Some(&token), json!({ "qualification_id": id })).await }
    };

    // the organisation's own administrators and managers: the edge function's branch for them never worked and
    // no screen uses it (staff open documents through storage, under the bucket's policy)
    for role in ["company_admin", "manager"] {
        let staff = w.person(Some(a.tenant), &[role]).await;
        assert_eq!(
            ask(staff.token).await,
            (StatusCode::FORBIDDEN, forbidden.clone()),
            "{role}"
        );
    }
    // an assignment that is no longer live, or not yet
    for status in ["completed", "revoked", "expired", "requested"] {
        let old = w.auditor(a.tenant, status).await;
        assert_eq!(
            ask(old.token).await,
            (StatusCode::FORBIDDEN, forbidden.clone()),
            "{status}"
        );
    }
    // an auditor of another organisation
    let elsewhere = w.tenant(true).await;
    let other = w.auditor(elsewhere, "active").await;
    assert_eq!(ask(other.token).await, (StatusCode::FORBIDDEN, forbidden.clone()));

    // the organisation turns either module off: the list is refused, and so is the document (an auditor
    // holding the id could still have had links made)
    for module in ["auditor-portal", "compliance-docs"] {
        sqlx::query("update public.tenant_modules set is_enabled = false where tenant_id = $1 and module_id = $2")
            .bind(a.tenant)
            .bind(module)
            .execute(&w.admin)
            .await
            .unwrap();
        assert_eq!(
            ask(a.auditor.token.clone()).await,
            (StatusCode::FORBIDDEN, forbidden.clone()),
            "{module}"
        );
        sqlx::query("update public.tenant_modules set is_enabled = true where tenant_id = $1 and module_id = $2")
            .bind(a.tenant)
            .bind(module)
            .execute(&w.admin)
            .await
            .unwrap();
    }
    assert_eq!(ask(a.auditor.token.clone()).await.0, StatusCode::OK);

    // no sign-in, the public key, a token this service did not sign, a session that has ended
    let unauthorized = json!({ "error": "Unauthorized" });
    let invalid = json!({ "error": "Invalid session" });
    let body = json!({ "qualification_id": a.qualification });
    assert_eq!(
        w.ask(None, body.clone()).await,
        (StatusCode::UNAUTHORIZED, unauthorized.clone())
    );
    assert_eq!(
        w.ask(Some(ANON_KEY), body.clone()).await,
        (StatusCode::UNAUTHORIZED, unauthorized)
    );
    let forged = sign(
        &claims(a.auditor.id, a.auditor.session),
        "another-secret-another-secret-012345",
    );
    assert_eq!(
        w.ask(Some(&forged), body.clone()).await,
        (StatusCode::UNAUTHORIZED, invalid.clone())
    );
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(a.auditor.session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(
        w.ask(Some(&a.auditor.token), body).await,
        (StatusCode::UNAUTHORIZED, invalid)
    );
    w.done().await;
}

#[tokio::test]
async fn requests_that_are_not_for_a_qualification_with_a_document_are_refused() {
    let w = world().await;
    let a = w.audited().await;
    let token = Some(a.auditor.token.as_str());

    // not JSON; no id, or not an id
    let request = Request::builder()
        .method("POST")
        .uri(URL)
        .header("authorization", format!("Bearer {}", a.auditor.token))
        .body(Body::from("{not json"))
        .unwrap();
    let response = app(w.state.clone()).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let out: Value = serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(out, json!({ "error": "Invalid JSON" }));
    for body in [
        json!({}),
        json!({ "qualification_id": "" }),
        json!({ "qualification_id": "not-an-id" }),
        json!({ "qualification_id": 7 }),
        json!({ "qualification_id": "------------------------------------" }),
    ] {
        assert_eq!(
            w.ask(token, body.clone()).await,
            (StatusCode::BAD_REQUEST, json!({ "error": "qualification_id required" })),
            "{body}"
        );
    }

    // no such qualification, or one that was deleted
    let not_found = (StatusCode::NOT_FOUND, json!({ "error": "Qualification not found" }));
    assert_eq!(
        w.ask(token, json!({ "qualification_id": Uuid::new_v4() })).await,
        not_found
    );
    let deleted = w.qualification(a.tenant, a.employee, Some(&a.path)).await;
    sqlx::query("update public.employee_qualifications set deleted_at = now() where id = $1")
        .bind(deleted)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.ask(token, json!({ "qualification_id": deleted })).await, not_found);

    // no document: said only to a caller who may see the qualification
    let bare = w.qualification(a.tenant, a.employee, None).await;
    assert_eq!(
        w.ask(token, json!({ "qualification_id": bare })).await,
        (
            StatusCode::NOT_FOUND,
            json!({ "error": "No document on this qualification" })
        )
    );
    let stranger = w.auditor(w.tenant(true).await, "active").await;
    assert_eq!(
        w.ask(Some(&stranger.token), json!({ "qualification_id": bare })).await,
        (StatusCode::FORBIDDEN, json!({ "error": "Forbidden" }))
    );

    // a stored path outside the qualification's own folder (written before the database guarded it): no link is
    // made for it with the service's rights, even to a file that exists
    let colleague = w.employee(a.tenant).await;
    let theirs = format!("{}/{colleague}/police check.pdf", a.tenant);
    w.file("qualification-documents", &theirs, b"%PDF-1.7 someone else's")
        .await;
    let gets = w.shelf.count("GET");
    for path in [
        theirs.clone(),
        format!("{}/{}/%2e%2e/{colleague}/police check.pdf", a.tenant, a.employee),
        format!("{}/{}", a.tenant, a.employee),
    ] {
        let misfiled = w.qualification(a.tenant, a.employee, Some(&path)).await;
        assert_eq!(
            w.ask(token, json!({ "qualification_id": misfiled })).await,
            (
                StatusCode::CONFLICT,
                json!({ "error": "Document path does not belong to this qualification" })
            ),
            "{path}"
        );
    }
    assert_eq!(w.shelf.count("GET"), gets);

    // the path is right but there is no file there, or the scan found it infected: no link
    let missing = w
        .qualification(
            a.tenant,
            a.employee,
            Some(&format!("{}/{}/gone.pdf", a.tenant, a.employee)),
        )
        .await;
    let infected_path = format!("{}/{}/infected.pdf", a.tenant, a.employee);
    w.file("qualification-documents", &infected_path, PDF).await;
    let marked = sqlx::query(
        "update public.upload_scans set scan_status = 'infected' where bucket = 'qualification-documents' and path = $1",
    )
    .bind(&infected_path)
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(marked.rows_affected(), 1, "a stored file is entered for scanning");
    let infected = w.qualification(a.tenant, a.employee, Some(&infected_path)).await;
    for id in [missing, infected] {
        assert_eq!(
            w.ask(token, json!({ "qualification_id": id })).await,
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "Could not generate signed URL" })
            )
        );
    }
    w.done().await;
}
