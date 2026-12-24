//! `print-document`: the Print buttons. End to end through `/functions/v1`, with the real policies and a stand-in
//! for the object store.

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

const URL: &str = "/functions/v1/print-document";
const PDF: &[u8] = b"%PDF-1.7 a document to print";
const NDIS: &str = "430123456";
const NDIS_MASK: &str = "•••• 456";
const AGED: &str = "AC98765432";
const AGED_MASK: &str = "•••• 432";

enum Arg {
    Id(Uuid),
    MaybeId(Option<Uuid>),
    Text(String),
    Texts(Vec<String>),
}

struct Person {
    id: Uuid,
    token: String,
    session: Uuid,
}

/// An organisation with one of everything that can be printed.
struct Org {
    tenant: Uuid,
    manager: Person,
    /// A support worker (`employee`) with their own employee record.
    worker: Person,
    worker_emp: Uuid,
    /// Another support worker of the same organisation.
    colleague: Person,
    colleague_emp: Uuid,
    client: Uuid,
    invoice: Uuid,
    care_plan: Uuid,
    /// Reported by the worker, and by the colleague.
    incident_mine: Uuid,
    incident_other: Uuid,
    /// The worker's shift (with steps, attendance and notes), and the colleague's.
    shift_mine: Uuid,
    shift_other: Uuid,
    client_doc: Uuid,
    client_doc_path: String,
    /// A compliance document of the colleague's, filed by staff (compliance-docs), and where its file is.
    compliance_other: Uuid,
    compliance_other_path: String,
    /// The worker's own upload from their phone (worker-documents), and the colleague's (and where that is).
    upload_mine: Uuid,
    upload_other: Uuid,
    upload_other_path: String,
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
        state: state_with(config, 4).await,
        admin: admin().await,
        shelf,
        tenants: Mutex::default(),
        users: Mutex::default(),
    }
}

fn keys(v: &Value) -> Vec<String> {
    let mut keys: Vec<String> = v.as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
    keys.sort();
    keys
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
                Arg::Texts(v) => q.bind(v),
            };
        }
        q.execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
    }

    async fn tenant(&self, zone: &str) -> Uuid {
        let tenant = Uuid::new_v4();
        self.tenants.lock().unwrap().push(tenant);
        self.raw(
            "insert into public.tenants (id, name, slug, timezone) values ($1, 'Sunrise & Co', $2, $3)",
            vec![
                Arg::Id(tenant),
                Arg::Text(format!("print-{tenant}")),
                Arg::Text(zone.into()),
            ],
        )
        .await;
        self.raw(
            "insert into public.tenant_modules (tenant_id, module_id, is_enabled) \
             values ($1, 'auditor-portal', true), ($1, 'compliance-docs', true)",
            vec![Arg::Id(tenant)],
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
        let mut claims = claims(account.id, session);
        claims["email"] = json!(account.email);
        Person {
            id: account.id,
            token: sign(&claims, SECRET),
            session,
        }
    }

    /// An auditor with an assignment of this status, whose profile is stamped with `stamped` (as the portal leaves
    /// it, until the auditor next opens it).
    async fn auditor(&self, tenant: Uuid, status: &str, stamped: Option<Uuid>) -> Person {
        let auditor = self.person(stamped, &["auditor"]).await;
        self.raw(
            "insert into public.auditor_assignments (auditor_user_id, tenant_id, status) values ($1, $2, $3)",
            vec![Arg::Id(auditor.id), Arg::Id(tenant), Arg::Text(status.into())],
        )
        .await;
        auditor
    }

    async fn employee(&self, tenant: Uuid, user: Option<Uuid>, name: &str) -> Uuid {
        let id = Uuid::new_v4();
        self.raw(
            "insert into public.employees (id, tenant_id, user_id, full_name, position, schads_level) \
             values ($1, $2, $3, $4, 'Support Worker', 2)",
            vec![Arg::Id(id), Arg::Id(tenant), Arg::MaybeId(user), Arg::Text(name.into())],
        )
        .await;
        id
    }

    /// A participant whose NDIS and aged-care numbers are encrypted at rest, as the schema's trigger leaves them.
    async fn client(&self, tenant: Uuid) -> Uuid {
        let id = Uuid::new_v4();
        self.raw(
            "insert into public.clients (id, tenant_id, name, date_of_birth, status, \
                                         ndis_number_enc, ndis_number_mask, aged_care_number_enc, aged_care_number_mask) \
             values ($1, $2, 'Sam Participant', '1990-02-03', 'active', \
                     pgp_sym_encrypt($3, public._pii_key()), public._pii_mask($3), \
                     pgp_sym_encrypt($4, public._pii_key()), public._pii_mask($4))",
            vec![
                Arg::Id(id),
                Arg::Id(tenant),
                Arg::Text(NDIS.into()),
                Arg::Text(AGED.into()),
            ],
        )
        .await;
        id
    }

    /// A shift of this worker on this day, with completed steps (at most seven) at these moments.
    async fn shift(&self, tenant: Uuid, client: Uuid, employee: Uuid, day: &str, steps: &[String]) -> Uuid {
        let id = Uuid::new_v4();
        self.raw(
            "insert into public.client_shifts (id, tenant_id, client_id, employee_id, title, shift_date, start_time, \
                                               end_time, status, unit_price) \
             values ($1, $2, $3, $4, 'Morning support', $5::date, '09:00', '13:30', 'completed', 67.56)",
            vec![
                Arg::Id(id),
                Arg::Id(tenant),
                Arg::Id(client),
                Arg::Id(employee),
                Arg::Text(day.into()),
            ],
        )
        .await;
        self.raw(
            "insert into public.shift_completion_steps (tenant_id, shift_id, step_number, step_name, completed, completed_at) \
             select $1, $2, n, 'Step ' || n, true, t::timestamptz from unnest($3::text[]) with ordinality u(t, n)",
            vec![Arg::Id(tenant), Arg::Id(id), Arg::Texts(steps.to_vec())],
        )
        .await;
        id
    }

    async fn incident(&self, tenant: Uuid, client: Uuid, employee: Uuid, reported_at: &str) -> Uuid {
        let id = Uuid::new_v4();
        self.raw(
            "insert into public.incidents (id, tenant_id, client_id, employee_id, description, severity, reported_at) \
             values ($1, $2, $3, $4, 'Slipped in the kitchen', 'high', $5::timestamptz)",
            vec![
                Arg::Id(id),
                Arg::Id(tenant),
                Arg::Id(client),
                Arg::Id(employee),
                Arg::Text(reported_at.into()),
            ],
        )
        .await;
        id
    }

    /// A stored file, as an upload would have left it: its row (which enters it for the scan) and its bytes.
    async fn file(&self, bucket: &str, name: &str) {
        let version = Uuid::new_v4();
        sqlx::query("insert into storage.objects (bucket_id, name, version, metadata) values ($1, $2, $3, $4)")
            .bind(bucket)
            .bind(name)
            .bind(version.to_string())
            .bind(json!({ "mimetype": "application/pdf", "size": PDF.len() }))
            .execute(&self.admin)
            .await
            .unwrap();
        self.shelf
            .objects
            .lock()
            .unwrap()
            .insert(format!("/pc-test/{bucket}/{version}"), Bytes::from_static(PDF));
    }

    async fn infected(&self, bucket: &str, name: &str) {
        sqlx::query("update public.upload_scans set scan_status = 'infected' where bucket = $1 and path = $2")
            .bind(bucket)
            .bind(name)
            .execute(&self.admin)
            .await
            .unwrap();
    }

    async fn compliance(&self, tenant: Uuid, employee: Uuid, bucket: &str, name: &str) -> (Uuid, String) {
        let id = Uuid::new_v4();
        let path = format!("{tenant}/{employee}/{id}.pdf");
        self.raw(
            "insert into public.document_compliance (id, tenant_id, employee_id, document_type, document_name, \
                                                     file_bucket, file_path) \
             values ($1, $2, $3, 'other', $4, $5, $6)",
            vec![
                Arg::Id(id),
                Arg::Id(tenant),
                Arg::Id(employee),
                Arg::Text(name.into()),
                Arg::Text(bucket.into()),
                Arg::Text(path.clone()),
            ],
        )
        .await;
        self.file(bucket, &path).await;
        (id, path)
    }

    async fn client_document(&self, tenant: Uuid, client: Uuid, path: &str) -> Uuid {
        let id = Uuid::new_v4();
        self.raw(
            "insert into public.client_documents (id, tenant_id, client_id, file_name, file_path) \
             values ($1, $2, $3, 'Service agreement.pdf', $4)",
            vec![Arg::Id(id), Arg::Id(tenant), Arg::Id(client), Arg::Text(path.into())],
        )
        .await;
        id
    }

    async fn org(&self, zone: &str) -> Org {
        let tenant = self.tenant(zone).await;
        let manager = self.person(Some(tenant), &["manager"]).await;
        let worker = self.person(Some(tenant), &["employee"]).await;
        let colleague = self.person(Some(tenant), &["employee"]).await;
        let worker_emp = self.employee(tenant, Some(worker.id), "Wendy Worker").await;
        let colleague_emp = self.employee(tenant, Some(colleague.id), "Colin Colleague").await;
        let client = self.client(tenant).await;

        let partner = Uuid::new_v4();
        self.raw(
            "insert into public.partners (id, tenant_id, name, email, city, state) \
             values ($1, $2, 'Plan Partners', 'accounts@planpartners.test', 'Parramatta', 'NSW')",
            vec![Arg::Id(partner), Arg::Id(tenant)],
        )
        .await;
        let invoice = Uuid::new_v4();
        self.raw(
            "insert into public.invoices (id, tenant_id, invoice_number, status, partner_id, issued_date, subtotal, \
                                          tax_amount, total, funding_source) \
             values ($1, $2, 'INV-T1', 'paid', $3, '2026-12-01', 100, 10, 110, 'ndis')",
            vec![Arg::Id(invoice), Arg::Id(tenant), Arg::Id(partner)],
        )
        .await;
        self.raw(
            "insert into public.invoice_line_items (invoice_id, tenant_id, description, quantity, unit_price, sort_order) \
             values ($1, $2, 'Second line', 1, 40, 2), ($1, $2, 'First line', 2, 30, 1)",
            vec![Arg::Id(invoice), Arg::Id(tenant)],
        )
        .await;
        let care_plan = Uuid::new_v4();
        self.raw(
            "insert into public.care_plans (id, tenant_id, client_id, plan_type, status, total_budget) \
             values ($1, $2, $3, 'ndis', 'active', 85000)",
            vec![Arg::Id(care_plan), Arg::Id(tenant), Arg::Id(client)],
        )
        .await;
        self.raw(
            "insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text) values ($1, $2, 'Cook a meal each week')",
            vec![Arg::Id(tenant), Arg::Id(care_plan)],
        )
        .await;
        self.raw(
            "insert into public.client_contacts (tenant_id, client_id, name, relationship, is_emergency) \
             values ($1, $2, 'Alex Parent', 'Mother', true)",
            vec![Arg::Id(tenant), Arg::Id(client)],
        )
        .await;
        let incident_mine = self.incident(tenant, client, worker_emp, "2026-12-17T16:30:00Z").await;
        let incident_other = self
            .incident(tenant, client, colleague_emp, "2026-12-17T16:30:00Z")
            .await;
        let shift_mine = self
            .shift(
                tenant,
                client,
                worker_emp,
                "2026-12-17",
                &["2026-12-16T22:01:02Z".to_string()],
            )
            .await;
        let shift_other = self.shift(tenant, client, colleague_emp, "2026-12-18", &[]).await;
        // the worker's check-in and out, and two notes: the shift's own, and a later one from no shift
        self.raw(
            "insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, \
                                                   worked_hours, is_within_geofence) \
             values ($1, $2, $3, $4, '2026-12-16T22:00:00Z', '2026-12-17T14:00:00Z', 4.5, true)",
            vec![
                Arg::Id(tenant),
                Arg::Id(client),
                Arg::Id(worker_emp),
                Arg::Id(shift_mine),
            ],
        )
        .await;
        self.raw(
            "insert into public.client_notes (tenant_id, client_id, content, shift_id, created_at) \
             values ($1, $2, 'This shift: went for a walk', $3, now() - interval '1 day'), \
                    ($1, $2, 'A later note from another day', null, now())",
            vec![Arg::Id(tenant), Arg::Id(client), Arg::Id(shift_mine)],
        )
        .await;

        let client_doc_path = format!("client-docs/{tenant}/{client}/agreement.pdf");
        let client_doc = self.client_document(tenant, client, &client_doc_path).await;
        self.file("files", &client_doc_path).await;
        let (compliance_other, compliance_other_path) = self
            .compliance(tenant, colleague_emp, "compliance-docs", "First aid")
            .await;
        let (upload_mine, _) = self
            .compliance(tenant, worker_emp, "worker-documents", "Driver's licence")
            .await;
        let (upload_other, upload_other_path) = self
            .compliance(tenant, colleague_emp, "worker-documents", "Car insurance")
            .await;
        Org {
            tenant,
            manager,
            worker,
            worker_emp,
            colleague,
            colleague_emp,
            client,
            invoice,
            care_plan,
            incident_mine,
            incident_other,
            shift_mine,
            shift_other,
            client_doc,
            client_doc_path,
            compliance_other,
            compliance_other_path,
            upload_mine,
            upload_other,
            upload_other_path,
        }
    }

    /// A statement as a member's own client would send it through the data API: as `authenticated`, with their
    /// claims, so the schema's policies and triggers judge it. The rows it changed.
    async fn as_member(&self, user: Uuid, sql: &str, binds: Vec<Arg>) -> Result<u64, sqlx::Error> {
        let mut tx = self.admin.begin().await?;
        sqlx::query("select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)")
            .bind(json!({ "sub": user, "role": "authenticated" }).to_string())
            .execute(&mut *tx)
            .await?;
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
        for bind in binds {
            q = match bind {
                Arg::Id(v) => q.bind(v),
                Arg::MaybeId(v) => q.bind(v),
                Arg::Text(v) => q.bind(v),
                Arg::Texts(v) => q.bind(v),
            };
        }
        let changed = q.execute(&mut *tx).await?.rows_affected();
        tx.commit().await?;
        Ok(changed)
    }

    /// An auditor known only by `auditor_accounts` (no `auditor` role), with an assignment of this status, whose
    /// profile is stamped with the organisation.
    async fn listed_auditor(&self, tenant: Uuid, status: &str) -> Person {
        let auditor = self.person(Some(tenant), &[]).await;
        self.raw(
            "insert into public.auditor_accounts (user_id, source, first_tenant_id) values ($1, 'auditor_assignment', $2)",
            vec![Arg::Id(auditor.id), Arg::Id(tenant)],
        )
        .await;
        self.raw(
            "insert into public.auditor_assignments (auditor_user_id, tenant_id, status) values ($1, $2, $3)",
            vec![Arg::Id(auditor.id), Arg::Id(tenant), Arg::Text(status.into())],
        )
        .await;
        auditor
    }

    async fn print(&self, token: &str, kind: &str, id: Uuid) -> (StatusCode, Value) {
        call(
            &self.state,
            "POST",
            URL,
            Some(token),
            Some(json!({ "type": kind, "id": id })),
        )
        .await
    }

    /// The id the request names for each HTML type.
    fn html_ids(&self, o: &Org) -> [(&'static str, Uuid); 5] {
        [
            ("invoice", o.invoice),
            ("care_plan", o.care_plan),
            ("incident_report", o.incident_mine),
            ("shift_report", o.shift_mine),
            ("client_profile", o.client),
        ]
    }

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

    /// The print_jobs rows of an organisation: who, what, which, its title and status.
    async fn print_jobs(
        &self,
        tenant: Uuid,
    ) -> Vec<(Option<Uuid>, String, Option<Uuid>, Option<String>, Option<String>)> {
        sqlx::query_as(
            "select user_id, document_type, document_id, document_title, status from public.print_jobs \
              where tenant_id = $1 order by created_at, document_type",
        )
        .bind(tenant)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// The audit entries of one action in an organisation: who, what, which, and what was recorded.
    async fn audit(&self, tenant: Uuid, action: &str) -> Vec<(Option<Uuid>, Option<String>, Option<Uuid>, Value)> {
        sqlx::query_as(
            "select user_id, entity_type, entity_id, coalesce(new_data, 'null'::jsonb) from public.audit_logs \
              where tenant_id = $1 and action = $2 order by created_at, chain_seq",
        )
        .bind(tenant)
        .bind(action)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    async fn decrypts_by(&self, tenant: Uuid, user: Uuid) -> i64 {
        let (n,): (i64,) = sqlx::query_as(
            "select count(*) from public.audit_logs where tenant_id = $1 and action = 'client_pii_decrypt' and user_id = $2",
        )
        .bind(tenant)
        .bind(user)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        n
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
        let by_tenant = [
            "print_jobs",
            "audit_logs",
            "client_notes",
            "client_attendance",
            "shift_completion_steps",
            "client_shifts",
            "incidents",
            "invoice_line_items",
            "invoices",
            "partners",
            "care_plan_goals",
            "care_plan_supports",
            "care_plans",
            "client_contacts",
            "client_documents",
            "document_compliance",
            "clients",
            "employees",
            "auditor_assignments",
            "invoice_settings",
            "tenant_registrations",
            "tenant_modules",
        ];
        for table in by_tenant {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "delete from public.{table} where tenant_id::text = any($1::text[])"
            )))
            .bind(&prefixes)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
        for (sql, by_user) in [
            (
                "delete from storage.objects where split_part(name, '/', 1) = any($1::text[]) \
                    or split_part(name, '/', 2) = any($1::text[])",
                false,
            ),
            (
                "delete from public.upload_scans where split_part(path, '/', 1) = any($1::text[]) \
                    or split_part(path, '/', 2) = any($1::text[])",
                false,
            ),
            ("delete from public.tenants where id::text = any($1::text[])", false),
            ("delete from public.auditor_accounts where user_id = any($1)", true),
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

/// When a link stops working: the expiry its token carries.
fn link_expiry(link: &str) -> i64 {
    let token = link.split("token=").nth(1).unwrap().split('&').next().unwrap();
    token.split('.').next().unwrap().parse().unwrap()
}

fn not_found() -> Value {
    json!({ "error": "not_found", "detail": "That record could not be found, or you do not have access to it." })
}

/// The "Completed At" cells of a shift report, in step order.
fn completed_at_cells(html: &str) -> Vec<String> {
    html.split("<td style=\"font-size:10px;color:#6b7280\">")
        .skip(1)
        .map(|s| s.split("</td>").next().unwrap().to_string())
        .collect()
}

#[tokio::test]
async fn staff_print_every_type_with_full_numbers_and_each_print_recorded() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    // a verified organisation with a logo prints it
    w.raw(
        "insert into public.invoice_settings (tenant_id, logo_url) values ($1, 'https://cdn.example.test/logo.png')",
        vec![Arg::Id(o.tenant)],
    )
    .await;
    w.raw(
        "insert into public.tenant_registrations (tenant_id, program, status, verified_at) \
         values ($1, 'ndis', 'registered', now())",
        vec![Arg::Id(o.tenant)],
    )
    .await;

    let mut titles = Vec::new();
    for (kind, id) in w.html_ids(&o) {
        let (status, out) = w.print(&o.manager.token, kind, id).await;
        assert_eq!(status, StatusCode::OK, "{kind}: {out}");
        assert_eq!(keys(&out), ["html", "title"], "{kind}");
        let html = out["html"].as_str().unwrap();
        assert!(html.starts_with("<!DOCTYPE html>\n<html lang=\"en-AU\">"), "{kind}");
        assert!(
            html.contains(
                "<img class=\"brand-logo\" src=\"https://cdn.example.test/logo.png\" alt=\"Sunrise &amp; Co logo\""
            ),
            "{kind}"
        );
        assert!(html.contains("<div class=\"company\">Sunrise &amp; Co</div>"), "{kind}");
        assert!(!html.contains("TIER 1 AUDITOR"), "{kind}");
        if kind != "invoice" {
            // staff see the participant's number in full, never the mask
            assert!(
                html.contains(&format!("<div class=\"field-value\">{NDIS}</div>")),
                "{kind}"
            );
            assert!(!html.contains(NDIS_MASK), "{kind}");
        }
        titles.push((kind, id, out["title"].as_str().unwrap().to_string()));
    }
    assert_eq!(
        titles.iter().map(|(_, _, t)| t.as_str()).collect::<Vec<_>>(),
        [
            "Invoice INV-T1",
            "Care Plan — Sam Participant",
            "Incident Report",
            "Shift Report",
            "Client Profile — Sam Participant"
        ]
    );
    // the client profile has the aged-care number in full too
    let (_, profile) = w.print(&o.manager.token, "client_profile", o.client).await;
    assert!(profile["html"].as_str().unwrap().contains(&format!(">{AGED}</div>")));
    // the organisation's administrators are staff too
    for role in ["company_admin", "platform_admin"] {
        let admin = w.person(Some(o.tenant), &[role]).await;
        let (status, out) = w.print(&admin.token, "client_profile", o.client).await;
        assert_eq!(status, StatusCode::OK, "{role}: {out}");
        let html = out["html"].as_str().unwrap();
        assert!(
            html.contains(&format!(">{NDIS}</div>")) && html.contains(&format!(">{AGED}</div>")),
            "{role}"
        );
        assert_eq!(w.decrypts_by(o.tenant, admin.id).await, 1, "{role}");
    }

    // every print has its print_jobs row, as the person who printed it
    let jobs = w.print_jobs(o.tenant).await;
    assert_eq!(jobs.len(), 8);
    for (kind, id, title) in &titles {
        assert!(
            jobs.contains(&(
                Some(o.manager.id),
                kind.to_string(),
                Some(*id),
                Some(title.clone()),
                Some("sent".into())
            )),
            "{kind}: {jobs:?}"
        );
    }
    // each decryption is recorded against the person who printed (one for each print that shows a participant),
    // never without one
    assert_eq!(w.decrypts_by(o.tenant, o.manager.id).await, 5);
    let decrypts = w.audit(o.tenant, "client_pii_decrypt").await;
    assert_eq!(decrypts.len(), 7);
    assert!(decrypts.iter().all(|(user, ..)| user.is_some()));

    // the invoice's lines in their own order, its partner, its totals
    let (_, inv) = w.print(&o.manager.token, "invoice", o.invoice).await;
    let html = inv["html"].as_str().unwrap();
    let first = html.find("First line").unwrap();
    assert!(first < html.find("Second line").unwrap());
    assert!(html.contains("accounts@planpartners.test<br>Parramatta, NSW"));
    assert!(html.contains("<span style=\"color:#ec3013\">$110.00</span>"));
    // a 'high' incident carries the warning that it may have to be reported to the Commission
    let (_, inc) = w.print(&o.manager.token, "incident_report", o.incident_mine).await;
    assert!(
        inc["html"]
            .as_str()
            .unwrap()
            .contains("<div class=\"warn-box\"><strong>&#9888; Reportable Incident</strong>")
    );
    w.done().await;
}

#[tokio::test]
async fn a_support_worker_prints_only_what_the_policies_show_them_and_never_a_full_number() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    let token = &o.worker.token;

    // the schema lets every member of the organisation read invoices and care plans, and a support worker the
    // profile of a participant they care for (here, one they have a shift with)
    for (kind, id) in [
        ("invoice", o.invoice),
        ("care_plan", o.care_plan),
        ("client_profile", o.client),
    ] {
        let (status, out) = w.print(token, kind, id).await;
        assert_eq!(status, StatusCode::OK, "{kind}: {out}");
    }
    // their own incident and shift
    for (kind, id) in [("incident_report", o.incident_mine), ("shift_report", o.shift_mine)] {
        let (status, out) = w.print(token, kind, id).await;
        assert_eq!(status, StatusCode::OK, "{kind}: {out}");
        let html = out["html"].as_str().unwrap();
        // the masked number the app shows them, never the number itself
        assert!(
            html.contains(&format!("<div class=\"field-value\">{NDIS_MASK}</div>")),
            "{kind}"
        );
        assert!(!html.contains(NDIS), "{kind}");
    }
    let (_, profile) = w.print(token, "client_profile", o.client).await;
    let html = profile["html"].as_str().unwrap();
    assert!(html.contains(&format!(">{NDIS_MASK}</div>")) && html.contains(&format!(">{AGED_MASK}</div>")));
    assert!(!html.contains(NDIS) && !html.contains(AGED));
    // nothing was decrypted for them
    assert_eq!(w.decrypts_by(o.tenant, o.worker.id).await, 0);

    // a colleague's incident and shift, and a colleague's compliance documents, are not theirs to see: they are
    // answered as records that do not exist, and nothing is recorded
    let before = w.print_jobs(o.tenant).await.len();
    for (kind, id) in [
        ("incident_report", o.incident_other),
        ("shift_report", o.shift_other),
        ("document_compliance", o.compliance_other),
        ("document_compliance", o.upload_other),
    ] {
        assert_eq!(
            w.print(token, kind, id).await,
            (StatusCode::NOT_FOUND, not_found()),
            "{kind}"
        );
    }
    assert_eq!(w.print_jobs(o.tenant).await.len(), before);
    assert!(w.audit(o.tenant, "print_document_opened").await.is_empty());

    // their own upload from their phone opens
    let (status, out) = w.print(token, "document_compliance", o.upload_mine).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["title"], "Driver's licence");
    // and so does a compliance-docs file of their own, in their own folder
    let (compliance_mine, _) = w
        .compliance(o.tenant, o.worker_emp, "compliance-docs", "Police check")
        .await;
    let (status, out) = w.print(token, "document_compliance", compliance_mine).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert!(out["url"].as_str().unwrap().contains("/sign/compliance-docs/"), "{out}");
    assert_eq!(w.audit(o.tenant, "print_document_opened").await.len(), 2);

    // a member with no employee record reads every compliance row under the policies, but a compliance file opens
    // only for staff, its worker or a live auditor (the worker-documents bucket's rule; compliance-docs gives
    // members no read of worker files, only of purchased templates)
    let viewer = w.person(Some(o.tenant), &["viewer"]).await;
    for id in [o.upload_other, o.compliance_other, o.upload_mine] {
        assert_eq!(
            w.print(&viewer.token, "document_compliance", id).await,
            (StatusCode::NOT_FOUND, not_found())
        );
    }
    // nor does a member who is not staff and has an employee record of their own open a colleague's (the row's
    // policies hide it from them)
    let other_worker = w.person(Some(o.tenant), &["viewer"]).await;
    w.employee(o.tenant, Some(other_worker.id), "Olive Other").await;
    for id in [o.upload_other, o.upload_mine, o.compliance_other] {
        assert_eq!(
            w.print(&other_worker.token, "document_compliance", id).await,
            (StatusCode::NOT_FOUND, not_found())
        );
    }
    assert_eq!(w.audit(o.tenant, "print_document_opened").await.len(), 2);
    // staff open any of them
    for id in [o.upload_mine, o.upload_other, o.compliance_other] {
        let (status, out) = w.print(&o.manager.token, "document_compliance", id).await;
        assert_eq!(status, StatusCode::OK, "{out}");
    }
    let _ = (o.worker_emp, o.colleague_emp);
    w.done().await;
}

#[tokio::test]
async fn a_row_a_member_writes_opens_no_file_that_is_not_theirs() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    let gone = (
        StatusCode::NOT_FOUND,
        json!({ "error": "file_not_found", "detail": "The stored file for this document could not be found." }),
    );

    // the worker points a compliance row of their own at the colleague's phone upload, and at the compliance file
    // staff filed for the colleague: the schema lets them (their own row, a path in the organisation's folder)
    let (spare, _) = w
        .compliance(o.tenant, o.worker_emp, "worker-documents", "My spare")
        .await;
    for (bucket, path) in [
        ("worker-documents", &o.upload_other_path),
        ("compliance-docs", &o.compliance_other_path),
    ] {
        let changed = w
            .as_member(
                o.worker.id,
                "update public.document_compliance set file_bucket = $2, file_path = $3 where id = $1",
                vec![Arg::Id(spare), Arg::Text(bucket.into()), Arg::Text(path.clone())],
            )
            .await
            .unwrap();
        assert_eq!(changed, 1, "{bucket}");
        // but the file is not in their own folder, so it does not open
        assert_eq!(
            w.print(&o.worker.token, "document_compliance", spare).await,
            gone.clone(),
            "{bucket}"
        );
    }

    // any member may write a client document's path: one at a worker's private folder of the files bucket
    // ({tenant}/employee-docs/{employee}/..., staff's and that worker's alone) does not open for anyone else
    let private = format!(
        "{}/employee-docs/{}/1734400000000-medical.pdf",
        o.tenant, o.colleague_emp
    );
    w.file("files", &private).await;
    let forged = Uuid::new_v4();
    w.as_member(
        o.worker.id,
        "insert into public.client_documents (id, tenant_id, client_id, file_name, file_path) \
         values ($1, $2, $3, 'x.pdf', $4)",
        vec![
            Arg::Id(forged),
            Arg::Id(o.tenant),
            Arg::Id(o.client),
            Arg::Text(private.clone()),
        ],
    )
    .await
    .unwrap();
    assert_eq!(w.print(&o.worker.token, "client_document", forged).await, gone);
    let viewer = w.person(Some(o.tenant), &["viewer"]).await;
    assert_eq!(w.print(&viewer.token, "client_document", forged).await, gone);
    assert!(w.audit(o.tenant, "print_document_opened").await.is_empty());
    // the worker whose folder it is, and staff, open it
    for person in [&o.colleague, &o.manager] {
        let (status, out) = w.print(&person.token, "client_document", forged).await;
        assert_eq!(status, StatusCode::OK, "{out}");
        assert!(out["url"].as_str().unwrap().contains("/sign/files/"), "{out}");
    }
    // the worker's own phone upload still opens for them
    let (status, out) = w.print(&o.worker.token, "document_compliance", o.upload_mine).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    w.done().await;
}

#[tokio::test]
async fn stored_files_open_for_ten_minutes_once_recorded_and_never_when_held_back() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;

    let (status, out) = w.print(&o.manager.token, "client_document", o.client_doc).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let url = out["url"].as_str().unwrap().to_string();
    assert_eq!(out, json!({ "url": url, "title": "Service agreement.pdf" }));
    assert!(
        url.starts_with(&format!(
            "https://app.example.test/storage/v1/object/sign/files/client-docs/{}/{}/agreement.pdf?token=",
            o.tenant, o.client
        )),
        "{url}"
    );
    let lasts = link_expiry(&url) - now() as i64;
    assert!((595..=600).contains(&lasts), "{lasts}");
    let (status, headers, bytes) = w.open(url.strip_prefix("https://app.example.test").unwrap()).await;
    assert_eq!((status, &bytes[..]), (StatusCode::OK, PDF));
    assert!(headers["content-disposition"].to_str().unwrap().starts_with("inline;"));
    // recorded in audit_logs (print_jobs takes only the HTML types)
    assert_eq!(
        w.audit(o.tenant, "print_document_opened").await,
        vec![(
            Some(o.manager.id),
            Some("client_document".into()),
            Some(o.client_doc),
            json!({ "bucket": "files", "expires_in": 600 })
        )]
    );
    assert!(w.print_jobs(o.tenant).await.is_empty());

    // a compliance document, from its own bucket
    let (status, out) = w.print(&o.manager.token, "document_compliance", o.upload_other).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert!(out["url"].as_str().unwrap().contains("/sign/worker-documents/"));

    // found infected by the upload scan: not linked to, and nothing recorded
    w.infected("files", &o.client_doc_path).await;
    let held = json!({ "error": "file_unavailable", "detail": "This file cannot be opened: the upload scan has not cleared it." });
    assert_eq!(
        w.print(&o.manager.token, "client_document", o.client_doc).await,
        (StatusCode::CONFLICT, held.clone())
    );
    // and the link made before stops working too
    let (status, _, _) = w.open(url.strip_prefix("https://app.example.test").unwrap()).await;
    assert_ne!(status, StatusCode::OK);
    assert_eq!(w.audit(o.tenant, "print_document_opened").await.len(), 2);

    // a path outside the organisation's own folders, and a file that is not stored, are refused
    let elsewhere = Uuid::new_v4();
    let stray = w
        .client_document(o.tenant, o.client, &format!("client-docs/{elsewhere}/x.pdf"))
        .await;
    w.file("files", &format!("client-docs/{elsewhere}/x.pdf")).await;
    w.tenants.lock().unwrap().push(elsewhere); // so its file is taken away too
    let missing = w
        .client_document(o.tenant, o.client, &format!("client-docs/{}/missing.pdf", o.tenant))
        .await;
    let gone = json!({ "error": "file_not_found", "detail": "The stored file for this document could not be found." });
    for id in [stray, missing] {
        assert_eq!(
            w.print(&o.manager.token, "client_document", id).await,
            (StatusCode::NOT_FOUND, gone.clone())
        );
    }
    // compliance rows (written before the database's path guard, or past it) whose stored file is in another
    // organisation's folder, in either bucket
    let foreign = Uuid::new_v4();
    w.tenants.lock().unwrap().push(foreign); // so its files are taken away too
    for bucket in ["compliance-docs", "worker-documents"] {
        let id = Uuid::new_v4();
        let path = format!("{foreign}/{}/x.pdf", o.colleague_emp);
        w.raw(
            "insert into public.document_compliance (id, tenant_id, employee_id, document_type, document_name, \
                                                     file_bucket, file_path) \
             values ($1, $2, $3, 'other', 'Elsewhere', $4, $5)",
            vec![
                Arg::Id(id),
                Arg::Id(o.tenant),
                Arg::Id(o.colleague_emp),
                Arg::Text(bucket.into()),
                Arg::Text(path.clone()),
            ],
        )
        .await;
        w.file(bucket, &path).await;
        assert_eq!(
            w.print(&o.manager.token, "document_compliance", id).await,
            (StatusCode::NOT_FOUND, gone.clone()),
            "{bucket}"
        );
    }
    assert_eq!(w.audit(o.tenant, "print_document_opened").await.len(), 2);
    w.done().await;
}

#[tokio::test]
async fn an_auditor_prints_only_under_a_live_assignment_and_every_print_is_a_recorded_export() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    let auditor = w.auditor(o.tenant, "active", Some(o.tenant)).await;
    let (assignment,): (Uuid,) = sqlx::query_as("select id from public.auditor_assignments where auditor_user_id = $1")
        .bind(auditor.id)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    let (email,): (String,) = sqlx::query_as("select email::text from auth.users where id = $1")
        .bind(auditor.id)
        .fetch_one(&w.admin)
        .await
        .unwrap();

    for (kind, id) in w.html_ids(&o) {
        let (status, out) = w.print(&auditor.token, kind, id).await;
        assert_eq!(status, StatusCode::OK, "{kind}: {out}");
        let html = out["html"].as_str().unwrap();
        // the export, recorded before it was given
        let exports = w.audit(o.tenant, "auditor_export").await;
        let (user, entity, reference, data) = exports.last().unwrap().clone();
        assert_eq!((user, entity.as_deref()), (Some(auditor.id), Some("auditor_export")));
        assert_eq!(
            data,
            json!({ "kind": format!("print_{kind}"), "document_id": id, "watermarked": true, "assignment_id": assignment })
        );
        let (at,): (String,) = sqlx::query_as(
            "select to_char(created_at at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') from public.audit_logs \
              where entity_id = $1 and action = 'auditor_export'",
        )
        .bind(reference)
        .fetch_one(&w.admin)
        .await
        .unwrap();
        // watermarked, top and bottom, with who, where, when and the reference
        let banner = format!(
            "CONFIDENTIAL — TIER 1 AUDITOR EXPORT (READ-ONLY)<br>Exported by: Sign In Test &lt;{email}&gt;<br>\
             Organisation audited: Sunrise &amp; Co<br>Exported at: {at}<br>Export reference: {} (recorded in the audit log)",
            reference.unwrap()
        );
        assert_eq!(html.matches(&banner).count(), 2, "{kind}");
        assert!(
            html.contains(&format!("Sign In Test\nSunrise &amp; Co\n{at}</div></div>")),
            "{kind}"
        );
        // an auditor is not staff: masked numbers only
        if kind != "invoice" {
            assert!(html.contains(NDIS_MASK) && !html.contains(NDIS), "{kind}");
        }
        // and reads under the row-level policies, which show auditors no worker's employee record
        if kind == "shift_report" {
            assert!(html.contains(
                "<div class=\"field-label\">Support Worker</div><div class=\"field-value\">Unassigned</div>"
            ));
            assert!(!html.contains("Wendy Worker"));
        }
    }
    assert_eq!(w.audit(o.tenant, "auditor_export").await.len(), 5);
    assert_eq!(w.decrypts_by(o.tenant, auditor.id).await, 0);
    // the schema refuses an auditor's write to print_jobs: their prints are the export entries above
    assert!(w.print_jobs(o.tenant).await.is_empty());

    // a worker's upload: opened through auditor_open_worker_document, which records it, and exported
    let (status, out) = w.print(&auditor.token, "document_compliance", o.upload_mine).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let opened = w.audit(o.tenant, "auditor_document_opened").await;
    assert_eq!(opened.len(), 1);
    assert_eq!(opened[0].2, Some(o.upload_mine));
    let (_, _, _, data) = w.audit(o.tenant, "auditor_export").await.last().unwrap().clone();
    assert_eq!(
        data,
        json!({ "kind": "print_document_compliance", "document_id": o.upload_mine, "watermarked": false, "assignment_id": assignment })
    );
    // and a client document
    let (status, out) = w.print(&auditor.token, "client_document", o.client_doc).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(w.audit(o.tenant, "auditor_export").await.len(), 7);
    assert!(w.audit(o.tenant, "print_document_opened").await.is_empty());

    // an assignment whose result has been submitted is still live
    let submitted = w.auditor(o.tenant, "result_submitted", Some(o.tenant)).await;
    let (status, _) = w.print(&submitted.token, "invoice", o.invoice).await;
    assert_eq!(status, StatusCode::OK);
    w.done().await;
}

#[tokio::test]
async fn an_auditor_whose_assignment_has_ended_prints_nothing_even_while_still_stamped() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    let refused = json!({ "error": "forbidden",
        "detail": "Your audit assignment with this organisation is not active, so its records cannot be printed." });
    let all: Vec<(&str, Uuid)> = w
        .html_ids(&o)
        .into_iter()
        .chain([
            ("client_document", o.client_doc),
            ("document_compliance", o.upload_mine),
            ("document_compliance", o.compliance_other),
        ])
        .collect();

    // the profile still carries the organisation (the portal clears it only when the auditor next opens it), so
    // the row-level policies alone would let them read: the assignment is what refuses them
    for status in ["completed", "expired", "revoked", "requested"] {
        let ended = w.auditor(o.tenant, status, Some(o.tenant)).await;
        for (kind, id) in &all {
            assert_eq!(
                w.print(&ended.token, kind, *id).await,
                (StatusCode::FORBIDDEN, refused.clone()),
                "{status} {kind}"
            );
        }
    }
    // a live assignment with another organisation does not cover this one
    let other = w.tenant("Australia/Sydney").await;
    let elsewhere = w.auditor(other, "active", Some(o.tenant)).await;
    assert_eq!(
        w.print(&elsewhere.token, "invoice", o.invoice).await,
        (StatusCode::FORBIDDEN, refused.clone())
    );
    // nor does one while the organisation has the Auditor Portal switched off: the schema takes the stamp away
    // then (no organisation), and if a stamp were left behind, the assignment still refuses
    let live = w.auditor(o.tenant, "active", Some(o.tenant)).await;
    sqlx::query(
        "update public.tenant_modules set is_enabled = false where tenant_id = $1 and module_id = 'auditor-portal'",
    )
    .bind(o.tenant)
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        w.print(&live.token, "client_profile", o.client).await,
        (StatusCode::FORBIDDEN, json!({ "error": "no_tenant" }))
    );
    w.raw(
        "update public.profiles set tenant_id = $2 where id = $1",
        vec![Arg::Id(live.id), Arg::Id(o.tenant)],
    )
    .await;
    assert_eq!(
        w.print(&live.token, "client_profile", o.client).await,
        (StatusCode::FORBIDDEN, refused.clone())
    );
    // nothing was recorded or opened
    for action in ["auditor_export", "auditor_document_opened", "print_document_opened"] {
        assert!(w.audit(o.tenant, action).await.is_empty(), "{action}");
    }
    assert!(w.print_jobs(o.tenant).await.is_empty());
    w.done().await;
}

#[tokio::test]
async fn an_auditor_known_only_by_auditor_accounts_is_an_auditor_too() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    let refused = (
        StatusCode::FORBIDDEN,
        json!({ "error": "forbidden",
            "detail": "Your audit assignment with this organisation is not active, so its records cannot be printed." }),
    );
    // no `auditor` role, an ended assignment, a profile still stamped with the organisation: refused, every type
    let ended = w.listed_auditor(o.tenant, "completed").await;
    let all: Vec<(&str, Uuid)> = w
        .html_ids(&o)
        .into_iter()
        .chain([
            ("client_document", o.client_doc),
            ("document_compliance", o.upload_mine),
        ])
        .collect();
    for (kind, id) in &all {
        assert_eq!(w.print(&ended.token, kind, *id).await, refused, "{kind}");
    }
    assert!(w.audit(o.tenant, "auditor_export").await.is_empty());

    // under a live assignment, a print is an export: recorded, watermarked, masked numbers only
    let live = w.listed_auditor(o.tenant, "active").await;
    let (status, out) = w.print(&live.token, "client_profile", o.client).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let html = out["html"].as_str().unwrap();
    assert_eq!(
        html.matches("CONFIDENTIAL — TIER 1 AUDITOR EXPORT (READ-ONLY)").count(),
        2
    );
    assert!(html.contains(NDIS_MASK) && !html.contains(NDIS));
    let exports = w.audit(o.tenant, "auditor_export").await;
    assert_eq!(exports.len(), 1);
    assert_eq!(exports[0].0, Some(live.id));
    assert!(w.print_jobs(o.tenant).await.is_empty());
    w.done().await;
}

#[tokio::test]
async fn lists_are_printed_in_the_order_their_rows_were_added() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    // a second goal, support, contact and plan, each added a day before the first but written after it
    for sql in [
        "insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, created_at) \
         values ($1, $2, 'Catch the bus alone', now() - interval '1 day')",
        "insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, description, created_at) \
         values ($1, $2, 'Core', 'Support added later', now()), \
                ($1, $2, 'Core', 'Support added first', now() - interval '1 day')",
    ] {
        w.raw(sql, vec![Arg::Id(o.tenant), Arg::Id(o.care_plan)]).await;
    }
    for sql in [
        "insert into public.client_contacts (tenant_id, client_id, name, relationship, is_emergency, created_at) \
         values ($1, $2, 'Bea Earlier', 'Sister', false, now() - interval '1 day')",
        "insert into public.care_plans (tenant_id, client_id, plan_type, status, total_budget, created_at) \
         values ($1, $2, 'hcp', 'ended', 1000, now() - interval '1 day')",
    ] {
        w.raw(sql, vec![Arg::Id(o.tenant), Arg::Id(o.client)]).await;
    }
    let before = |html: &str, first: &str, second: &str| {
        let (a, b) = (html.find(first), html.find(second));
        assert!(a.is_some() && b.is_some() && a < b, "{first} before {second}");
    };
    let (_, plan) = w.print(&o.manager.token, "care_plan", o.care_plan).await;
    let html = plan["html"].as_str().unwrap();
    before(html, "Catch the bus alone", "Cook a meal each week");
    before(html, "Support added first", "Support added later");
    let (_, profile) = w.print(&o.manager.token, "client_profile", o.client).await;
    let html = profile["html"].as_str().unwrap();
    before(html, "<tr><td>Bea Earlier</td>", "<tr><td>Alex Parent</td>");
    before(html, "<tr><td>HCP</td>", "<tr><td>NDIS</td>");
    w.done().await;
}

#[tokio::test]
async fn a_participant_the_organisation_removed_is_still_named_on_their_records() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    // removed from the Clients tab: their records are kept, and their care plans and incidents still listed
    w.raw(
        "update public.clients set deleted_at = now() where id = $1",
        vec![Arg::Id(o.client)],
    )
    .await;
    for (kind, id, title) in [
        ("care_plan", o.care_plan, "Care Plan — Sam Participant"),
        ("incident_report", o.incident_mine, "Incident Report"),
        ("shift_report", o.shift_mine, "Shift Report"),
    ] {
        let (status, out) = w.print(&o.manager.token, kind, id).await;
        assert_eq!(status, StatusCode::OK, "{kind}: {out}");
        assert_eq!(out["title"], title, "{kind}");
        let html = out["html"].as_str().unwrap();
        assert!(html.contains("Sam Participant"), "{kind}");
        // staff still get the number in full, and the decryption is recorded against them
        assert!(
            html.contains(&format!("<div class=\"field-value\">{NDIS}</div>")),
            "{kind}"
        );
        if kind != "shift_report" {
            assert!(html.contains("<div class=\"field-value\">1990-02-03</div>"), "{kind}");
        }
    }
    assert_eq!(w.decrypts_by(o.tenant, o.manager.id).await, 3);
    // a support worker sees the mask on their own incident, as before the removal
    let (_, out) = w.print(&o.worker.token, "incident_report", o.incident_mine).await;
    let html = out["html"].as_str().unwrap();
    assert!(html.contains("Sam Participant") && html.contains(NDIS_MASK) && !html.contains(NDIS));
    // a support worker who never cared for them prints the care plan (care plans are the organisation's) without
    // the participant: they could not read the participant before the removal either (clients_select, Q23)
    let stranger = w.person(Some(o.tenant), &["employee"]).await;
    w.employee(o.tenant, Some(stranger.id), "Sally Stranger").await;
    let (status, out) = w.print(&stranger.token, "care_plan", o.care_plan).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["title"], "Care Plan — ");
    assert!(!out["html"].as_str().unwrap().contains("Sam Participant"));
    // the removed participant's own profile is not printed: no screen lists them any more
    assert_eq!(
        w.print(&o.manager.token, "client_profile", o.client).await,
        (StatusCode::NOT_FOUND, not_found())
    );
    // a participant of another organisation is never read in their place
    let other = w.org("Australia/Sydney").await;
    w.raw(
        "update public.clients set deleted_at = now() where id = $1",
        vec![Arg::Id(other.client)],
    )
    .await;
    w.raw(
        "update public.care_plans set client_id = $2 where id = $1",
        vec![Arg::Id(o.care_plan), Arg::Id(other.client)],
    )
    .await;
    let (status, out) = w.print(&o.manager.token, "care_plan", o.care_plan).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["title"], "Care Plan — ");
    assert!(!out["html"].as_str().unwrap().contains("Sam Participant"));
    w.done().await;
}

#[tokio::test]
async fn times_are_the_organisations_own_as_the_edge_function_meant_them() {
    let golden: Value = serde_json::from_str(include_str!("../fixtures/print_document_golden.json")).unwrap();
    let times = golden["times"].as_array().unwrap();
    let mut instants: Vec<String> = Vec::new();
    for t in times {
        let at = t["at"].as_str().unwrap().to_string();
        if !instants.contains(&at) {
            instants.push(at);
        }
    }
    let w = world().await;
    // each zone the node rendering was taken in, and one the database does not know (printed in Sydney time)
    let mut zones: Vec<(String, String)> = Vec::new();
    for t in times {
        let zone = t["zone"].as_str().unwrap().to_string();
        if !zones.iter().any(|(z, _)| *z == zone) {
            zones.push((zone.clone(), zone));
        }
    }
    zones.push(("Mars/Olympus_Mons".into(), "Australia/Sydney".into()));
    for (zone, shown_in) in &zones {
        let tenant = w.tenant(zone).await;
        let manager = w.person(Some(tenant), &["manager"]).await;
        let worker = w.employee(tenant, None, "Wendy Worker").await;
        let client = w.client(tenant).await;
        // a shift has at most seven steps: a shift a day for each seven moments
        let mut html = String::new();
        for (day, chunk) in instants.chunks(7).enumerate() {
            let date = format!("2026-11-{:02}", day + 1);
            let shift = w.shift(tenant, client, worker, &date, chunk).await;
            let (status, out) = w.print(&manager.token, "shift_report", shift).await;
            assert_eq!(status, StatusCode::OK, "{zone}: {out}");
            html = out["html"].as_str().unwrap().to_string();
            let expected: Vec<String> = chunk
                .iter()
                .map(|at| {
                    times
                        .iter()
                        .find(|t| t["at"] == *at && t["zone"] == *shown_in.as_str())
                        .unwrap()["local"]
                        .as_str()
                        .unwrap()
                        .to_string()
                })
                .collect();
            assert_eq!(completed_at_cells(&html), expected, "{zone}");
        }
        // the "Printed" date is today there, written as toLocaleDateString("en-AU", long month) writes it
        let (today,): (String,) = sqlx::query_as("select to_char(now() at time zone $1, 'DD FMMonth YYYY')")
            .bind(shown_in)
            .fetch_one(&w.admin)
            .await
            .unwrap();
        assert!(html.contains(&format!("Printed: {today}</div>")), "{zone}");
        assert!(html.contains(&format!("ProtectorCare on {today}.<br>")), "{zone}");
    }
    // the database writes days as the edge function's toLocaleDateString did, in every zone
    for t in times {
        let (day,): (String,) = sqlx::query_as("select to_char($1::timestamptz at time zone $2, 'DD FMMonth YYYY')")
            .bind(t["at"].as_str().unwrap())
            .bind(t["zone"].as_str().unwrap())
            .fetch_one(&w.admin)
            .await
            .unwrap();
        assert_eq!(day, t["day"].as_str().unwrap(), "{t}");
    }

    // an incident reported at 4:30 pm UTC on the 17th, and the attendance of a shift across midnight: in Perth it
    // is already the 18th (the edge function printed the 17th, in UTC)
    let o = w.org("Australia/Perth").await;
    let (_, inc) = w.print(&o.manager.token, "incident_report", o.incident_mine).await;
    assert!(inc["html"].as_str().unwrap().contains(
        "<div class=\"field-label\">Date Reported</div><div class=\"field-value\">18/12/2026, 12:30:00 am</div>"
    ));
    let (_, shift) = w.print(&o.manager.token, "shift_report", o.shift_mine).await;
    let html = shift["html"].as_str().unwrap();
    assert!(
        html.contains(
            "<div class=\"field-label\">Check-in</div><div class=\"field-value\">17/12/2026, 6:00:00 am</div>"
        )
    );
    assert!(html.contains(
        "<div class=\"field-label\">Check-out</div><div class=\"field-value\">17/12/2026, 10:00:00 pm</div>"
    ));
    assert_eq!(completed_at_cells(html), ["17/12/2026, 6:01:02 am"]);
    w.done().await;
}

#[tokio::test]
async fn the_printed_date_is_the_organisation_s_today_at_any_hour() {
    let w = world().await;
    // UTC+14 and UTC-11: at any moment at least one of them is on another day than UTC
    let mut another_day = false;
    for zone in ["Pacific/Kiritimati", "Pacific/Pago_Pago"] {
        let tenant = w.tenant(zone).await;
        let manager = w.person(Some(tenant), &["manager"]).await;
        let client = w.client(tenant).await;
        let (status, out) = w.print(&manager.token, "client_profile", client).await;
        assert_eq!(status, StatusCode::OK, "{zone}: {out}");
        let (today, utc): (String, String) = sqlx::query_as(
            "select to_char(now() at time zone $1, 'DD FMMonth YYYY'), \
                    to_char(now() at time zone 'UTC', 'DD FMMonth YYYY')",
        )
        .bind(zone)
        .fetch_one(&w.admin)
        .await
        .unwrap();
        assert!(
            out["html"]
                .as_str()
                .unwrap()
                .contains(&format!("Printed: {today}</div>")),
            "{zone}"
        );
        another_day |= today != utc;
    }
    assert!(another_day);
    w.done().await;
}

#[tokio::test]
async fn the_progress_note_is_the_one_written_for_that_shift() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    // a second check-in for the shift, earlier than the first one and recorded after it: the latest is shown
    w.raw(
        "insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, \
                                               worked_hours, is_within_geofence) \
         values ($1, $2, $3, $4, '2026-12-16T19:00:00Z', '2026-12-16T20:00:00Z', 1, false)",
        vec![
            Arg::Id(o.tenant),
            Arg::Id(o.client),
            Arg::Id(o.worker_emp),
            Arg::Id(o.shift_mine),
        ],
    )
    .await;
    let (_, out) = w.print(&o.manager.token, "shift_report", o.shift_mine).await;
    let html = out["html"].as_str().unwrap();
    assert!(html.contains(
        "<div class=\"section-title\">Progress Note</div><p style=\"color:#374151;line-height:1.7\">This shift: went for a walk</p>"
    ));
    assert!(!html.contains("A later note from another day"));
    assert!(
        html.contains(
            "<div class=\"field-label\">Check-in</div><div class=\"field-value\">17/12/2026, 9:00:00 am</div>"
        )
    );
    assert!(
        html.contains(
            "<div class=\"field-label\">Check-out</div><div class=\"field-value\">18/12/2026, 1:00:00 am</div>"
        )
    );
    assert!(!html.contains("6:00:00 am") && !html.contains("7:00:00 am"));
    // a shift with no note of its own has none (the edge function printed the participant's latest note)
    let (_, out) = w.print(&o.manager.token, "shift_report", o.shift_other).await;
    let html = out["html"].as_str().unwrap();
    assert!(!html.contains("Progress Note"));
    assert!(!html.contains("Attendance Record"));
    assert!(html.contains("No steps recorded"));
    w.done().await;
}

#[tokio::test]
async fn nothing_is_printed_unless_the_print_is_recorded() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    let tag = Uuid::new_v4().simple().to_string();
    // the database refuses this one print's print_jobs row, and every auditor export of this organisation
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "create function public.zz_print_test_{tag}() returns trigger language plpgsql as \
         $$ begin raise exception 'refused by the test'; end $$"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    for (table, when) in [
        ("print_jobs", format!("new.document_id = '{}'", o.care_plan)),
        (
            "audit_logs",
            format!("new.action = 'auditor_export' and new.tenant_id = '{}'", o.tenant),
        ),
    ] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "create trigger zz_print_test_{tag} before insert on public.{table} for each row when ({when}) \
             execute function public.zz_print_test_{tag}()"
        )))
        .execute(&w.admin)
        .await
        .unwrap();
    }
    let auditor = w.auditor(o.tenant, "active", Some(o.tenant)).await;
    let staff = w.print(&o.manager.token, "care_plan", o.care_plan).await;
    let audited = w.print(&auditor.token, "invoice", o.invoice).await;
    let stored = w.print(&auditor.token, "client_document", o.client_doc).await;
    for table in ["print_jobs", "audit_logs"] {
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "drop trigger zz_print_test_{tag} on public.{table}"
        )))
        .execute(&w.admin)
        .await
        .unwrap();
    }
    sqlx::query(sqlx::AssertSqlSafe(format!(
        "drop function public.zz_print_test_{tag}()"
    )))
    .execute(&w.admin)
    .await
    .unwrap();

    assert_eq!(
        staff,
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "print_not_recorded", "detail": "The print could not be recorded, so it was not made. Try again." })
        )
    );
    // the decryption made for it went with it
    assert_eq!(w.decrypts_by(o.tenant, o.manager.id).await, 0);
    let unrecorded = (
        StatusCode::INTERNAL_SERVER_ERROR,
        json!({ "error": "export_not_recorded" }),
    );
    assert_eq!(audited, unrecorded);
    assert_eq!(stored, unrecorded);
    assert!(w.print_jobs(o.tenant).await.is_empty());
    // the care plan prints once the row can be written
    let (status, _) = w.print(&o.manager.token, "care_plan", o.care_plan).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(w.print_jobs(o.tenant).await.len(), 1);
    w.done().await;
}

#[tokio::test]
async fn refusals_say_why_without_the_database_s_words() {
    let w = world().await;
    let o = w.org("Australia/Sydney").await;
    let unauthorized = (StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" }));
    let body = json!({ "type": "invoice", "id": o.invoice });

    // no sign-in, the public key, a token this service did not sign
    assert_eq!(w.send(None, body.to_string()).await, unauthorized);
    assert_eq!(w.send(Some(ANON_KEY), body.to_string()).await, unauthorized);
    assert_eq!(w.send(Some("not-a-token"), body.to_string()).await, unauthorized);

    let token = Some(o.manager.token.as_str());
    assert_eq!(
        w.send(token, "{not json").await,
        (StatusCode::BAD_REQUEST, json!({ "error": "invalid_json" }))
    );
    let required = (StatusCode::BAD_REQUEST, json!({ "error": "type and id are required" }));
    for bad in [
        json!({}),
        json!({ "type": "invoice" }),
        json!({ "id": o.invoice }),
        json!({ "type": "", "id": o.invoice }),
        json!({ "type": "invoice", "id": 7 }),
        json!(["invoice"]),
        json!(null),
    ] {
        assert_eq!(w.send(token, bad.to_string()).await, required, "{bad}");
    }
    assert_eq!(
        w.send(token, json!({ "type": "payslip", "id": o.invoice }).to_string())
            .await,
        (
            StatusCode::BAD_REQUEST,
            json!({ "error": "unknown document type: payslip" })
        )
    );
    // at most 4 KB
    let large = json!({ "type": "invoice", "id": o.invoice, "pad": "x".repeat(5000) });
    assert_eq!(
        w.send(token, large.to_string()).await,
        (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "payload_too_large" }))
    );
    // an id that is not one, one that names nothing, and one of another organisation are all "not found"
    let other = w.org("Australia/Sydney").await;
    for (kind, id) in [
        ("invoice", json!("not-an-id")),
        ("invoice", json!(Uuid::new_v4())),
        ("invoice", json!(other.invoice)),
        ("care_plan", json!(o.invoice)),
        ("client_profile", json!(other.client)),
        ("client_document", json!(other.client_doc)),
        ("document_compliance", json!(other.upload_mine)),
    ] {
        assert_eq!(
            w.send(token, json!({ "type": kind, "id": id }).to_string()).await,
            (StatusCode::NOT_FOUND, not_found()),
            "{kind} {id}"
        );
    }
    // a login with no organisation (the care app's participants and family): as before
    let portal = w.person(None, &["client"]).await;
    assert_eq!(
        w.print(&portal.token, "client_profile", o.client).await,
        (StatusCode::FORBIDDEN, json!({ "error": "no_tenant" }))
    );
    // a session that has ended
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(o.manager.session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.print(&o.manager.token, "invoice", o.invoice).await, unauthorized);
    // only POST
    let (status, _) = call(&w.state, "GET", URL, token, None).await;
    assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED);
    assert!(w.print_jobs(o.tenant).await.is_empty());
    w.done().await;
}
