//! `generate-payslip` and `deliver-payslips`, end to end through `/functions/v1`.

use crate::common;

use axum::http::StatusCode;
use common::*;
use protectorcare_api::AppState;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

struct World {
    state: AppState,
    admin: PgPool,
}

async fn world() -> World {
    World {
        state: state(4).await,
        admin: admin().await,
    }
}

struct Person {
    id: Uuid,
    token: String,
    session: Uuid,
}

struct Payroll {
    tenant: Uuid,
    run: Uuid,
    run_number: String,
    /// An entry for an employee with an email address, linked to a login.
    entry: Uuid,
    employee: Uuid,
    worker: Person,
    /// An entry for an employee with no email address.
    no_email_entry: Uuid,
}

impl World {
    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        sqlx::query(
            // Enterprise: payslips need the payroll module (SEC6), which the plan switches on
            "insert into public.tenants (id, name, legal_name, abn, slug, plan) \
             values ($1, 'Harbour Care', 'Harbour Care Pty Ltd', '51 824 753 556', $2, 'enterprise')",
        )
        .bind(tenant)
        .bind(format!("payslips-{tenant}"))
        .execute(&self.admin)
        .await
        .unwrap();
        tenant
    }

    async fn person(&self, tenant: Option<Uuid>, roles: &[&str]) -> Person {
        let (account, session) = live_session(&self.admin).await;
        sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
            .bind(account.id)
            .bind(tenant)
            .execute(&self.admin)
            .await
            .unwrap();
        for role in roles {
            sqlx::query("insert into public.user_roles (user_id, role) values ($1, $2::app_role)")
                .bind(account.id)
                .bind(role)
                .execute(&self.admin)
                .await
                .unwrap();
        }
        Person {
            id: account.id,
            token: sign(&claims(account.id, session), SECRET),
            session,
        }
    }

    async fn employee(&self, tenant: Uuid, name: &str, email: Option<&str>, user: Option<Uuid>) -> Uuid {
        sqlx::query_scalar(
            "insert into public.employees (tenant_id, full_name, email, user_id, department, schads_level, super_fund_name) \
             values ($1, $2, $3, $4, 'Community', 2, 'Hostplus') returning id",
        )
        .bind(tenant)
        .bind(name)
        .bind(email)
        .bind(user)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    /// A run with two entries. `approve`: the run is approved (otherwise it stays a draft).
    async fn payroll(&self, approve: bool) -> Payroll {
        let tenant = self.tenant().await;
        let worker = self.person(Some(tenant), &["employee"]).await;
        let employee = self
            .employee(tenant, "Alice <Johnson>", Some("alice@example.test"), Some(worker.id))
            .await;
        let quiet = self.employee(tenant, "Bob No-Email", None, None).await;
        let run_number = format!("PAY-{}", &Uuid::new_v4().simple().to_string()[..6]);
        let run: Uuid = sqlx::query_scalar(
            "insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status) \
             values ($1, $2, '2026-09-01', '2026-09-14', 'draft') returning id",
        )
        .bind(tenant)
        .bind(&run_number)
        .fetch_one(&self.admin)
        .await
        .unwrap();
        let breakdown = json!({ "superRate": 0.12, "shifts": [
            { "date": "2026-09-01", "hours": 3, "dayType": "weekday", "effectiveRate": 32.1, "total": 96.3 }
        ] });
        let mut entries = Vec::new();
        for emp in [employee, quiet] {
            let id: Uuid = sqlx::query_scalar(
                "insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, total_hours, gross_pay, \
                    tax_amount, super_amount, net_pay, breakdown_json) \
                 values ($1, $2, $3, 3, 2000, 300, 240, 1525.34, $4) returning id",
            )
            .bind(tenant)
            .bind(run)
            .bind(emp)
            .bind(&breakdown)
            .fetch_one(&self.admin)
            .await
            .unwrap();
            entries.push(id);
        }
        if approve {
            sqlx::query("update public.payroll_runs set status = 'approved', approved_at = '2026-09-16T01:00:00Z' where id = $1")
                .bind(run)
                .execute(&self.admin)
                .await
                .unwrap();
        }
        Payroll {
            tenant,
            run,
            run_number,
            entry: entries[0],
            employee,
            worker,
            no_email_entry: entries[1],
        }
    }

    async fn generate(&self, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(&self.state, "POST", "/functions/v1/generate-payslip", token, Some(body)).await
    }

    /// What the Payroll page shows for an entry's payslip email: `email_delivery_status`, read as the page reads
    /// it (through the data API, as the signed-in manager).
    async fn delivery_status(&self, token: &str, entry: Uuid) -> Option<(String, bool)> {
        let (status, rows) = call(
            &self.state,
            "POST",
            "/rest/v1/rpc/email_delivery_status",
            Some(token),
            Some(json!({ "p_ref_type": "payroll_entry", "p_ref_ids": [entry] })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{rows}");
        rows.as_array()?.first().map(|r| {
            (
                r["status"].as_str().unwrap_or_default().to_string(),
                r["resend"].as_bool().unwrap_or(false),
            )
        })
    }

    async fn deliver(&self, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(&self.state, "POST", "/functions/v1/deliver-payslips", token, Some(body)).await
    }

    async fn views(&self, entry: Uuid) -> Vec<Option<Uuid>> {
        sqlx::query_scalar(
            "select user_id from public.audit_logs where action = 'payslip_generated' and entity_id = $1 order by created_at",
        )
        .bind(entry)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// The queued messages for an entry's payslip: (message_id, idempotency key, the message).
    async fn queued(&self, entry: Uuid) -> Vec<(String, String, Value)> {
        sqlx::query_as(
            "select l.message_id, l.idempotency_key, q.message from public.email_send_log l \
               join pgmq.q_transactional_emails q on q.message ->> 'message_id' = l.message_id \
              where l.status = 'pending' and l.metadata ->> 'ref_id' = $1 order by l.created_at",
        )
        .bind(entry.to_string())
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }
}

// ---- generate-payslip ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn a_manager_and_the_employee_get_the_payslip_and_each_view_is_recorded() {
    let w = world().await;
    let p = w.payroll(true).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;

    let (status, out) = w
        .generate(Some(&manager.token), json!({ "payroll_entry_id": p.entry }))
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["employee_name"], "Alice <Johnson>");
    assert_eq!(out["run_number"], json!(p.run_number));
    let html = out["html"].as_str().unwrap();
    assert!(html.contains("Harbour Care Pty Ltd (trading as Harbour Care)"));
    assert!(html.contains("ABN 51 824 753 556"));
    assert!(html.contains("Alice &lt;Johnson&gt;") && !html.contains("<Johnson>"));
    assert!(html.contains("2026-09-01 to 2026-09-14"));
    assert!(html.contains(">2026-09-16<"), "the payment date");
    assert!(html.contains("Net pay") && html.contains("$1525.34"));
    let (today,): (String,) =
        sqlx::query_as("select to_char((now() at time zone 'Australia/Sydney')::date, 'DD/MM/YYYY')")
            .fetch_one(&w.admin)
            .await
            .unwrap();
    assert!(
        html.contains(&format!(" on {today}.<br>")),
        "issued on the organisation's own date"
    );

    let (status, _) = w
        .generate(Some(&p.worker.token), json!({ "payroll_entry_id": p.entry }))
        .await;
    assert_eq!(status, StatusCode::OK, "the employee's own payslip");
    assert_eq!(w.views(p.entry).await, vec![Some(manager.id), Some(p.worker.id)]);

    for roles in [&["company_admin"][..], &["platform_admin"]] {
        let admin = w.person(Some(p.tenant), roles).await;
        let (status, _) = w
            .generate(Some(&admin.token), json!({ "payroll_entry_id": p.entry }))
            .await;
        assert_eq!(status, StatusCode::OK, "{roles:?}");
    }
}

#[tokio::test]
async fn nobody_else_gets_a_payslip_and_nothing_about_it_is_given_away() {
    let w = world().await;
    let p = w.payroll(true).await;
    let draft = w.payroll(false).await;
    let entry = json!({ "payroll_entry_id": p.entry });

    // a colleague, and a member with no employee record of their own
    let colleague = w.person(Some(p.tenant), &["employee"]).await;
    w.employee(p.tenant, "Colleague", Some("c@example.test"), Some(colleague.id))
        .await;
    let member = w.person(Some(p.tenant), &[]).await;
    // a manager of another organisation, and one of none
    let elsewhere = w.person(Some(w.tenant().await), &["manager", "company_admin"]).await;
    let nowhere = w.person(None, &["platform_admin"]).await;
    for (who, token) in [
        ("colleague", &colleague.token),
        ("member", &member.token),
        ("elsewhere", &elsewhere.token),
        ("nowhere", &nowhere.token),
    ] {
        // as if the entry did not exist: nothing about it is given away
        let (status, out) = w.generate(Some(token), entry.clone()).await;
        assert_eq!(
            (status, out),
            (StatusCode::NOT_FOUND, json!({ "error": "Payroll entry not found" })),
            "{who}"
        );
        // a draft run elsewhere: still "not found", not "not finalised"
        let (status, _) = w
            .generate(Some(token), json!({ "payroll_entry_id": draft.entry }))
            .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{who}");
    }
    assert!(w.views(p.entry).await.is_empty());

    // who is asking comes first: without a token, an entry that exists and one that does not answer alike
    for id in [p.entry, Uuid::new_v4()] {
        let (status, out) = w.generate(None, json!({ "payroll_entry_id": id })).await;
        assert_eq!(
            (status, out),
            (StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" }))
        );
    }
    let (status, out) = w.generate(Some("not-a-token"), entry.clone()).await;
    assert_eq!(
        (status, out),
        (StatusCode::UNAUTHORIZED, json!({ "error": "Invalid token" }))
    );
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(p.worker.session)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, _) = w.generate(Some(&p.worker.token), entry.clone()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "signed out");

    // the organisation's own manager: a draft run, an unknown entry, no entry
    let manager = w.person(Some(draft.tenant), &["manager"]).await;
    let (status, out) = w
        .generate(Some(&manager.token), json!({ "payroll_entry_id": draft.entry }))
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::CONFLICT, json!({ "error": "payroll_run_not_finalised" }))
    );
    assert!(w.views(draft.entry).await.is_empty());
    for id in [json!(Uuid::new_v4()), json!("not-an-id")] {
        let (status, out) = w
            .generate(Some(&manager.token), json!({ "payroll_entry_id": id }))
            .await;
        assert_eq!(
            (status, out),
            (StatusCode::NOT_FOUND, json!({ "error": "Payroll entry not found" }))
        );
    }
    let (status, out) = w.generate(Some(&manager.token), json!({})).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "payroll_entry_id required" }))
    );
}

#[tokio::test]
async fn the_mobile_app_gets_its_own_workers_payslip() {
    let w = world().await;
    let p = w.payroll(true).await;
    let session = |employee: Uuid, revoked: bool| {
        let (admin, tenant) = (w.admin.clone(), p.tenant);
        async move {
            let token = format!("wm-{}", Uuid::new_v4().simple());
            sqlx::query(
                "insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, revoked_at) \
                 values ($1, $2, encode(digest($3, 'sha256'), 'hex'), case when $4 then now() end)",
            )
            .bind(tenant)
            .bind(employee)
            .bind(&token)
            .bind(revoked)
            .execute(&admin)
            .await
            .unwrap();
            token
        }
    };
    let mine = session(p.employee, false).await;
    let (status, out) = w
        .generate(
            None,
            json!({ "payroll_entry_id": p.entry, "worker_session_token": mine }),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert!(out["html"].as_str().unwrap().contains("Alice &lt;Johnson&gt;"));
    assert_eq!(
        w.views(p.entry).await,
        vec![Some(p.worker.id)],
        "recorded against the worker's login"
    );

    // a valid session, but for another of the organisation's workers, or another organisation's: as if the
    // entry did not exist
    let other = w.employee(p.tenant, "Someone Else", None, None).await;
    let theirs = session(other, false).await;
    let elsewhere = w.payroll(true).await;
    let foreign = format!("wm-{}", Uuid::new_v4().simple());
    sqlx::query(
        "insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash) \
         values ($1, $2, encode(digest($3, 'sha256'), 'hex'))",
    )
    .bind(elsewhere.tenant)
    .bind(elsewhere.employee)
    .bind(&foreign)
    .execute(&w.admin)
    .await
    .unwrap();
    for token in [theirs.as_str(), foreign.as_str()] {
        let (status, out) = w
            .generate(
                None,
                json!({ "payroll_entry_id": p.entry, "worker_session_token": token }),
            )
            .await;
        assert_eq!(
            (status, out),
            (StatusCode::NOT_FOUND, json!({ "error": "Payroll entry not found" })),
            "{token}"
        );
    }
    // no valid session at all: revoked, expired, or made up
    let revoked = session(p.employee, true).await;
    let expired = session(p.employee, false).await;
    sqlx::query(
        "update public.worker_mobile_sessions set expires_at = now() - interval '1 minute' \
                  where session_token_hash = encode(digest($1, 'sha256'), 'hex')",
    )
    .bind(&expired)
    .execute(&w.admin)
    .await
    .unwrap();
    for token in [revoked.as_str(), expired.as_str(), "wm-guess"] {
        let (status, out) = w
            .generate(
                None,
                json!({ "payroll_entry_id": p.entry, "worker_session_token": token }),
            )
            .await;
        assert_eq!(
            (status, out),
            (StatusCode::FORBIDDEN, json!({ "error": "Access denied" })),
            "{token}"
        );
    }
    assert_eq!(w.views(p.entry).await.len(), 1);
}

// ---- deliver-payslips ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn a_paid_run_emails_each_payslip_once() {
    let w = world().await;
    let p = w.payroll(true).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;
    let token = Some(manager.token.as_str());

    let (status, out) = w.deliver(token, json!({ "run_id": p.run })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        (
            &out["ok"],
            &out["enqueued"],
            &out["skipped_no_email"],
            &out["failed"],
            &out["delivery_configured"]
        ),
        (&json!(true), &json!(1), &json!(1), &json!(0), &json!(false))
    );
    let queued = w.queued(p.entry).await;
    assert_eq!(queued.len(), 1);
    let (message_id, key, message) = &queued[0];
    assert_eq!(key, &format!("payslip-{}", p.entry));
    assert_eq!(message["to"], "alice@example.test");
    assert_eq!(message["from"], "Harbour Care <noreply@notify.prtcas.com.au>");
    assert_eq!(
        message["subject"],
        format!("Your payslip — {} (2026-09-01 to 2026-09-14)", p.run_number)
    );
    assert_eq!(
        message["text"],
        format!("Your payslip for {} is attached. Net pay: $1525.34.", p.run_number)
    );
    assert_eq!(
        (&message["tenant_id"], &message["email_category"]),
        (&json!(p.tenant), &json!("transactional"))
    );
    assert!(message["html"].as_str().unwrap().contains("Alice &lt;Johnson&gt;"));
    let results = out["results"].as_array().unwrap();
    let mine = results.iter().find(|r| r["entry_id"] == json!(p.entry)).unwrap();
    assert_eq!(
        (&mine["status"], &mine["message_id"]),
        (&json!("queued"), &json!(message_id))
    );
    let quiet = results
        .iter()
        .find(|r| r["entry_id"] == json!(p.no_email_entry))
        .unwrap();
    assert_eq!(quiet, &json!({ "entry_id": p.no_email_entry, "status": "no_email" }));
    let (metadata,): (Value,) = sqlx::query_as("select metadata from public.email_send_log where message_id = $1")
        .bind(message_id)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert_eq!(
        metadata,
        json!({ "ref_type": "payroll_entry", "ref_id": p.entry, "tenant_id": p.tenant, "resend": false,
                "requested_by": manager.id, "run_id": p.run })
    );

    // again: it is already on its way
    let (status, out) = w.deliver(token, json!({ "run_id": p.run })).await;
    assert_eq!(
        (status, &out["enqueued"], &out["already_queued"]),
        (StatusCode::OK, &json!(0), &json!(1))
    );
    assert_eq!(
        w.delivery_status(&manager.token, p.entry).await,
        Some(("pending".into(), false)),
        "the page shows it queued"
    );
    // and once the dispatcher has sent it, it is said to be sent
    sqlx::query(
        "insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key) \
         values ($1, 'payslip', 'alice@example.test', 'sent', $2)",
    )
    .bind(message_id)
    .bind(key)
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, out) = w.deliver(token, json!({ "run_id": p.run })).await;
    assert_eq!(
        (status, &out["already_sent"], &out["enqueued"]),
        (StatusCode::OK, &json!(1), &json!(0))
    );
    assert_eq!(w.queued(p.entry).await.len(), 1, "never a second copy");
}

#[tokio::test]
async fn two_deliveries_at_the_same_moment_queue_one_email() {
    let w = world().await;
    let p = w.payroll(true).await;
    let admin = w.person(Some(p.tenant), &["company_admin"]).await;
    let body = json!({ "run_id": p.run, "entry_ids": [p.entry] });
    let (a, b) = tokio::join!(
        w.deliver(Some(&admin.token), body.clone()),
        w.deliver(Some(&admin.token), body)
    );
    assert_eq!((a.0, b.0), (StatusCode::OK, StatusCode::OK));
    let enqueued = a.1["enqueued"].as_i64().unwrap() + b.1["enqueued"].as_i64().unwrap();
    assert_eq!(enqueued, 1, "{} {}", a.1, b.1);
    assert_eq!(w.queued(p.entry).await.len(), 1);
}

#[tokio::test]
async fn a_resend_is_a_new_email_but_not_twice_in_a_minute() {
    let w = world().await;
    let p = w.payroll(true).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;
    let token = Some(manager.token.as_str());
    assert_eq!(w.deliver(token, json!({ "run_id": p.run })).await.0, StatusCode::OK);
    let resend = json!({ "run_id": p.run, "entry_ids": [p.entry], "resend": true });
    let (status, out) = w.deliver(token, resend.clone()).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    // the first (automatic) request is less than a minute old and still on its way: reported, not repeated
    assert_eq!((&out["enqueued"], &out["already_queued"]), (&json!(0), &json!(1)));

    // a minute later, a resend is a deliberate new email with a key of its own
    sqlx::query("update public.email_send_log set created_at = created_at - interval '2 minutes' where metadata ->> 'ref_id' = $1")
        .bind(p.entry.to_string())
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w.deliver(token, resend.clone()).await;
    assert_eq!(
        (status, &out["enqueued"], &out["resend"]),
        (StatusCode::OK, &json!(1), &json!(true))
    );
    let queued = w.queued(p.entry).await;
    assert_eq!(queued.len(), 2);
    assert!(
        queued[1].1.starts_with(&format!("payslip-{}:resend:", p.entry)),
        "{}",
        queued[1].1
    );
    // and a double click on Resend sends it once
    let (_, out) = w.deliver(token, resend).await;
    assert_eq!((&out["enqueued"], &out["already_queued"]), (&json!(0), &json!(1)));
}

#[tokio::test]
async fn deliver_payslips_is_for_managers_of_the_runs_organisation() {
    let w = world().await;
    let p = w.payroll(true).await;
    let body = json!({ "run_id": p.run });
    let (status, out) = w.deliver(None, body.clone()).await;
    assert_eq!(
        (status, out),
        (StatusCode::UNAUTHORIZED, json!({ "error": "Authentication required" }))
    );
    let (status, out) = w.deliver(Some("nope"), body.clone()).await;
    assert_eq!(
        (status, out),
        (StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" }))
    );
    let (status, out) = w.deliver(Some(&p.worker.token), body.clone()).await;
    assert_eq!(
        (status, out),
        (StatusCode::FORBIDDEN, json!({ "error": "Admin/manager only" }))
    );
    let homeless = w.person(None, &["company_admin"]).await;
    let (status, out) = w.deliver(Some(&homeless.token), body.clone()).await;
    assert_eq!((status, out), (StatusCode::FORBIDDEN, json!({ "error": "No tenant" })));
    let other = w.payroll(true).await;
    let elsewhere = w.person(Some(other.tenant), &["manager"]).await;
    let (status, out) = w.deliver(Some(&elsewhere.token), body.clone()).await;
    assert_eq!(
        (status, out),
        (StatusCode::NOT_FOUND, json!({ "error": "run_not_found" }))
    );
    assert!(w.queued(p.entry).await.is_empty());
}

#[tokio::test]
async fn deliver_payslips_checks_what_it_is_asked() {
    let w = world().await;
    let p = w.payroll(true).await;
    let draft = w.payroll(false).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;
    let token = Some(manager.token.as_str());
    let refused = [
        (json!({}), StatusCode::BAD_REQUEST, "run_id required"),
        (
            json!({ "run_id": p.run, "resend": true }),
            StatusCode::BAD_REQUEST,
            "entry_ids required to resend",
        ),
        (
            json!({ "run_id": p.run, "entry_ids": [] }),
            StatusCode::BAD_REQUEST,
            "entry_ids must be 1–500 payroll entry ids",
        ),
        (
            json!({ "run_id": p.run, "entry_ids": ["x"] }),
            StatusCode::BAD_REQUEST,
            "entry_ids must be 1–500 payroll entry ids",
        ),
        (
            json!({ "run_id": p.run, "entry_ids": [draft.entry] }),
            StatusCode::NOT_FOUND,
            "entry_not_in_run",
        ),
        (json!({ "run_id": "not-a-run" }), StatusCode::NOT_FOUND, "run_not_found"),
    ];
    for (body, status, error) in refused {
        let (got, out) = w.deliver(token, body.clone()).await;
        assert_eq!((got, &out["error"]), (status, &json!(error)), "{body}");
    }
    let too_many: Vec<Uuid> = (0..501).map(|_| Uuid::new_v4()).collect();
    let (status, _) = w
        .deliver(token, json!({ "run_id": p.run, "entry_ids": too_many }))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, out) = call(&w.state, "POST", "/functions/v1/deliver-payslips", token, None).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "Invalid JSON" }))
    );

    let draft_manager = w.person(Some(draft.tenant), &["manager"]).await;
    let (status, out) = w
        .deliver(Some(&draft_manager.token), json!({ "run_id": draft.run }))
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::CONFLICT, json!({ "error": "payroll_run_not_finalised" }))
    );
    assert!(w.queued(draft.entry).await.is_empty());
}

#[tokio::test]
async fn what_the_dispatcher_recorded_decides_whether_a_payslip_is_queued_again() {
    let w = world().await;
    let p = w.payroll(true).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;
    let token = Some(manager.token.as_str());
    let deliver = || w.deliver(token, json!({ "run_id": p.run, "entry_ids": [p.entry] }));
    let record = |message: String, status: &'static str| {
        let (admin, key) = (w.admin.clone(), format!("payslip-{}", p.entry));
        async move {
            sqlx::query(
                "insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key, created_at) \
                 values ($1, 'payslip', 'alice@example.test', $2, $3, now() + interval '1 second')",
            )
            .bind(message)
            .bind(status)
            .bind(key)
            .execute(&admin)
            .await
            .unwrap();
        }
    };
    let age = || {
        let admin = w.admin.clone();
        let entry = p.entry.to_string();
        async move {
            sqlx::query("update public.email_send_log set created_at = created_at - interval '5 minutes' where metadata ->> 'ref_id' = $1")
                .bind(entry)
                .execute(&admin)
                .await
                .unwrap();
        }
    };
    assert_eq!(deliver().await.1["enqueued"], 1);
    let first = w.queued(p.entry).await[0].0.clone();
    // tried and failed, to be tried again: still on its way
    record(first.clone(), "failed").await;
    age().await;
    assert_eq!(deliver().await.1["already_queued"], 1);
    // given up on (dead-letter): nothing is on its way, so it is queued again
    record(first, "dlq").await;
    age().await;
    let (_, out) = deliver().await;
    assert_eq!(out["enqueued"], 1, "{out}");
    assert_eq!(w.queued(p.entry).await.len(), 2);
}

#[tokio::test]
async fn a_payslip_that_cannot_be_queued_shows_as_failed() {
    let w = world().await;
    let p = w.payroll(true).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;
    let address = format!("refused-{}@example.test", Uuid::new_v4().simple());
    sqlx::query("update public.employees set email = $2 where id = $1")
        .bind(p.employee)
        .bind(&address)
        .execute(&w.admin)
        .await
        .unwrap();
    // the queue refuses messages to that one address
    let function = format!("refuse_{}", Uuid::new_v4().simple());
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "create function public.{function}() returns trigger language plpgsql as $$ begin \
           if new.message ->> 'to' = '{address}' then raise exception 'queue refused for a test'; end if; return new; end $$; \
         create trigger {function} before insert on pgmq.q_transactional_emails for each row execute function public.{function}();"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    let (status, out) = w.deliver(Some(&manager.token), json!({ "run_id": p.run })).await;
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "drop trigger {function} on pgmq.q_transactional_emails; drop function public.{function}();"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{out}");
    assert_eq!(
        (&out["ok"], &out["failed"], &out["error"]),
        (
            &json!(false),
            &json!(1),
            &json!("1 payslip email(s) could not be queued")
        )
    );
    let mine = out["results"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["entry_id"] == json!(p.entry))
        .unwrap()
        .clone();
    assert_eq!(mine["status"], "failed");
    assert!(w.queued(p.entry).await.is_empty(), "nothing queued");
    assert_eq!(
        w.delivery_status(&manager.token, p.entry).await,
        Some(("dlq".into(), false)),
        "the page shows the failure"
    );
}

#[tokio::test]
async fn an_automatic_delivery_and_a_resend_at_the_same_moment_queue_one_email() {
    let w = world().await;
    let p = w.payroll(true).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;
    let token = Some(manager.token.as_str());
    let (a, b) = tokio::join!(
        w.deliver(token, json!({ "run_id": p.run, "entry_ids": [p.entry] })),
        w.deliver(
            token,
            json!({ "run_id": p.run, "entry_ids": [p.entry], "resend": true })
        ),
    );
    let enqueued = a.1["enqueued"].as_i64().unwrap() + b.1["enqueued"].as_i64().unwrap();
    assert_eq!(enqueued, 1, "{} {}", a.1, b.1);
    assert_eq!(w.queued(p.entry).await.len(), 1);
}

#[tokio::test]
async fn a_resend_to_a_corrected_address_goes_at_once() {
    let w = world().await;
    let p = w.payroll(true).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;
    let token = Some(manager.token.as_str());
    assert_eq!(w.deliver(token, json!({ "run_id": p.run })).await.1["enqueued"], 1);
    sqlx::query("update public.employees set email = 'alice.corrected@example.test' where id = $1")
        .bind(p.employee)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w
        .deliver(
            token,
            json!({ "run_id": p.run, "entry_ids": [p.entry], "resend": true }),
        )
        .await;
    assert_eq!((status, &out["enqueued"]), (StatusCode::OK, &json!(1)), "{out}");
    let queued = w.queued(p.entry).await;
    assert_eq!(queued[1].2["to"], "alice.corrected@example.test");
    assert_eq!(
        w.delivery_status(&manager.token, p.entry).await,
        Some(("pending".into(), true))
    );
}

#[tokio::test]
async fn only_this_runs_entries_and_only_an_approved_run_are_emailed() {
    let w = world().await;
    let p = w.payroll(true).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;
    let token = Some(manager.token.as_str());
    // a second run in the same organisation
    let second: Uuid = sqlx::query_scalar(
        "insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status) \
         values ($1, 'PAY-OTHER', '2026-09-15', '2026-09-28', 'draft') returning id",
    )
    .bind(p.tenant)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    let other_entry: Uuid = sqlx::query_scalar(
        "insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, gross_pay, net_pay) \
         values ($1, $2, $3, 100, 90) returning id",
    )
    .bind(p.tenant)
    .bind(second)
    .bind(p.employee)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    // marked approved without an approval date: its figures are not settled, so nothing is sent
    sqlx::query("update public.payroll_runs set status = 'approved' where id = $1")
        .bind(second)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w.deliver(token, json!({ "run_id": second })).await;
    assert_eq!(
        (status, out),
        (StatusCode::CONFLICT, json!({ "error": "payroll_run_not_finalised" }))
    );
    assert!(w.queued(other_entry).await.is_empty());

    // the first run's delivery is the first run's entries, and naming the second run's entry is refused
    let (status, out) = w.deliver(token, json!({ "run_id": p.run })).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let entries: Vec<&Value> = out["results"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| &r["entry_id"])
        .collect();
    assert_eq!(entries.len(), 2);
    assert!(!entries.contains(&&json!(other_entry)), "{out}");
    let (status, out) = w
        .deliver(token, json!({ "run_id": p.run, "entry_ids": [other_entry] }))
        .await;
    assert_eq!(
        (status, out),
        (StatusCode::NOT_FOUND, json!({ "error": "entry_not_in_run" }))
    );
    assert!(w.queued(other_entry).await.is_empty());
}

#[tokio::test]
async fn payslips_need_payroll_switched_on_in_the_plan_and_an_open_subscription() {
    let w = world().await;
    let p = w.payroll(true).await;
    let manager = w.person(Some(p.tenant), &["manager"]).await;
    let body = json!({ "payroll_entry_id": p.entry });
    let set = |sql: &'static str| {
        let admin = w.admin.clone();
        let tenant = p.tenant;
        async move { sqlx::query(sql).bind(tenant).execute(&admin).await.unwrap(); }
    };

    let (status, out) = w.generate(Some(&manager.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK, "{out}");

    // payroll switched off
    set("update public.tenant_modules set is_enabled = false where tenant_id = $1 and module_id = 'payroll'").await;
    let (status, out) = w.generate(Some(&manager.token), body.clone()).await;
    assert_eq!((status, out["error"].as_str()), (StatusCode::FORBIDDEN, Some("module_not_enabled")), "{out}");
    let (status, out) = w.generate(Some(&p.worker.token), body.clone()).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "not the employee's own either: {out}");
    let (status, out) = w.deliver(Some(&manager.token), json!({ "run_id": p.run })).await;
    assert_eq!((status, out["error"].as_str()), (StatusCode::FORBIDDEN, Some("module_not_enabled")), "{out}");

    // a downgrade to Business (the plan sync switches payroll off), then back
    set("update public.tenant_modules set is_enabled = true where tenant_id = $1 and module_id = 'payroll'").await;
    set("update public.tenants set plan = 'business' where id = $1").await;
    // switched back on by hand: only the plan check can refuse now
    set("insert into public.tenant_modules (tenant_id, module_id, is_enabled) values ($1, 'payroll', true) \
         on conflict (tenant_id, module_id) do update set is_enabled = true").await;
    let (status, _) = w.generate(Some(&manager.token), body.clone()).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "payroll is not in Business");
    set("update public.tenants set plan = 'enterprise' where id = $1").await;
    let (status, out) = w.generate(Some(&manager.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK, "back on Enterprise: {out}");

    // a failed payment whose grace has run out: the 30-day read-only window, so a payslip still opens (a read), but
    // none is emailed (an action)
    sqlx::query("insert into public.subscriptions (tenant_id, name, status, is_platform_billing, stripe_subscription_id, past_due_since) \
         values ($1, 'Platform', 'past_due', true, $2, now() - interval '15 days')")
        .bind(p.tenant)
        .bind(format!("sub_payslips_sec6_{}", Uuid::new_v4()))
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w.generate(Some(&manager.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK, "read-only window: a payslip still opens: {out}");
    let (status, out) = w.deliver(Some(&manager.token), json!({ "run_id": p.run })).await;
    assert_eq!((status, out["error"].as_str()), (StatusCode::FORBIDDEN, Some("module_not_enabled")), "read-only window: {out}");

    // the window has ended (opened after the lapse began, closed an hour ago): nothing opens
    set("insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at) \
         values ($1, 'payment_failed', now() - interval '4 days', now() - interval '1 hour')").await;
    let (status, out) = w.generate(Some(&manager.token), body.clone()).await;
    assert_eq!((status, out["error"].as_str()), (StatusCode::FORBIDDEN, Some("module_not_enabled")), "closed: {out}");
}
