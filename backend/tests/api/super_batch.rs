//! `submit-super-batch`: a super clearing-house batch recorded for an approved pay run.

use crate::common;
use crate::forms_world;
use crate::memory;

use axum::body::{Body, Bytes};
use axum::http::{Request, StatusCode};
use common::*;
use forms_world::{Arg, Person, World};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::time::Duration;
use tower::ServiceExt;
use uuid::Uuid;

const URI: &str = "/functions/v1/submit-super-batch";

async fn world() -> World {
    World::new(state(8).await, admin().await).await
}

/// An organisation on Enterprise with its plan's modules switched on: super batches are payroll data, which needs
/// the payroll module (SEC6). Creating an organisation switches its plan's modules on (tenant_plan_sync_modules), but
/// the world writes with triggers off, so that is done here (SEC6B: without it every pay run looked missing).
async fn payroll_tenant(w: &World) -> Uuid {
    let tenant = w.tenant_with(", plan", ", 'enterprise'", vec![]).await;
    plan_modules_on(w, tenant).await;
    tenant
}

/// What tenant_plan_sync_modules does when an organisation is created: its plan's modules, switched on.
async fn plan_modules_on(w: &World, tenant: Uuid) {
    w.raw(
        "insert into public.tenant_modules (tenant_id, module_id, is_enabled) \
         select t.id, m, true from public.tenants t, unnest(public.plan_default_modules(t.plan::text)) m where t.id = $1 \
         on conflict (tenant_id, module_id) do update set is_enabled = true",
        vec![Arg::Id(tenant)],
    )
    .await;
}

/// A pay run of the organisation in `status`, with an employee's super records of these amounts.
struct Run {
    run: Uuid,
    records: Vec<Uuid>,
    employee: Uuid,
}

async fn run(w: &World, tenant: Uuid, status: &str, amounts: &[&str]) -> Run {
    let employee = Uuid::new_v4();
    w.raw(
        "insert into public.employees (id, tenant_id, full_name) values ($1, $2, 'Super Test Worker')",
        vec![Arg::Id(employee), Arg::Id(tenant)],
    )
    .await;
    let run = Uuid::new_v4();
    w.raw(
        "insert into public.payroll_runs (id, tenant_id, run_number, period_start, period_end, status) \
         values ($1, $2, 'PR-' || left($1::text, 8), current_date - 14, current_date - 1, $3)",
        vec![Arg::Id(run), Arg::Id(tenant), Arg::Text(status.into())],
    )
    .await;
    let mut records = Vec::new();
    for amount in amounts {
        let id = Uuid::new_v4();
        w.raw(
            "insert into public.super_records (id, tenant_id, employee_id, payroll_run_id, super_amount, fund_name) \
             values ($1, $2, $3, $4, $5::numeric, 'Test Super Fund')",
            vec![
                Arg::Id(id),
                Arg::Id(tenant),
                Arg::Id(employee),
                Arg::Id(run),
                Arg::Text(amount.to_string()),
            ],
        )
        .await;
        records.push(id);
    }
    Run { run, records, employee }
}

/// The records as the screen sends them.
fn records(r: &Run, amounts: &[f64]) -> Value {
    Value::Array(
        r.records
            .iter()
            .zip(amounts)
            .map(|(id, amount)| {
                json!({ "id": id, "employeeId": r.employee, "employeeName": "Super Test Worker", "superAmount": amount,
                        "sgAmount": amount, "salarySacrificeAmount": 0, "fundName": "Test Super Fund", "fundAbn": "",
                        "memberNumber": "" })
            })
            .collect(),
    )
}

async fn submit(w: &World, token: Option<&str>, body: Value) -> (StatusCode, Value) {
    call(&w.state, "POST", URI, token, Some(body)).await
}

/// The organisation's batches: pay run, provider, reference, total, count, status, key, made by.
type Batch = (Uuid, Uuid, String, String, String, i32, String, String, Option<Uuid>);

async fn batches(w: &World, tenant: Uuid) -> Vec<Batch> {
    sqlx::query_as(
        "select id, payroll_run_id, provider, provider_reference_id, total_amount::text, employee_count, status, \
                idempotency_key, created_by \
           from public.super_batches where tenant_id = $1 order by created_at, id",
    )
    .bind(tenant)
    .fetch_all(&w.admin)
    .await
    .unwrap()
}

async fn linked(w: &World, run: Uuid) -> Vec<Option<Uuid>> {
    sqlx::query_scalar("select batch_id from public.super_records where payroll_run_id = $1 order by id")
        .bind(run)
        .fetch_all(&w.admin)
        .await
        .unwrap()
}

async fn staff(w: &World, tenant: Uuid) -> Person {
    w.person(Some(tenant), &["manager"]).await
}

/// A super record added to a run after it was made (as `correct_payroll_entry` adds one), in `status`.
async fn later_record(w: &World, tenant: Uuid, r: &Run, amount: &str, status: &str) -> Uuid {
    let id = Uuid::new_v4();
    w.raw(
        "insert into public.super_records (id, tenant_id, employee_id, payroll_run_id, super_amount, fund_name, status) \
         values ($1, $2, $3, $4, $5::numeric, 'Test Super Fund', $6)",
        vec![
            Arg::Id(id),
            Arg::Id(tenant),
            Arg::Id(r.employee),
            Arg::Id(r.run),
            Arg::Text(amount.into()),
            Arg::Text(status.into()),
        ],
    )
    .await;
    id
}

async fn batch_of(w: &World, record: Uuid) -> Option<Uuid> {
    sqlx::query_scalar("select batch_id from public.super_records where id = $1")
        .bind(record)
        .fetch_one(&w.admin)
        .await
        .unwrap()
}

/// A request that says it carries 100 kB and never sends them.
fn never_arriving(token: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(URI)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .header("content-length", "100000")
        .body(Body::from_stream(futures_util::stream::pending::<
            Result<Bytes, std::io::Error>,
        >()))
        .unwrap()
}

async fn answer(res: axum::response::Response) -> (StatusCode, Value) {
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

/// This JSON text sent as the request.
async fn submit_text(w: &World, token: &str, json: String) -> (StatusCode, Value) {
    let request = Request::builder()
        .method("POST")
        .uri(URI)
        .header("authorization", format!("Bearer {token}"))
        .header("content-type", "application/json")
        .header("content-length", json.len().to_string())
        .body(Body::from(json))
        .unwrap();
    answer(protectorcare_api::app(w.state.clone()).oneshot(request).await.unwrap()).await
}

/// `key` with its first character written as a JSON unicode escape (backslash, `u`, four hex digits): the same key.
fn escaped(key: &str) -> String {
    let mut chars = key.chars();
    let first = chars.next().unwrap();
    format!("{}u{:04x}{}", char::from(92u8), u32::from(first), chars.as_str())
}

/// A JSON list of `n` zeros.
fn zeros(n: usize) -> String {
    let mut list = String::with_capacity(2 * n + 1);
    list.push('[');
    for i in 0..n {
        list.push_str(if i == 0 { "0" } else { ",0" });
    }
    list.push(']');
    list
}

fn already_batched() -> Value {
    json!({ "error": "super_already_batched",
            "detail": "This pay run's super is already in a clearing-house batch, or paid." })
}

#[tokio::test]
async fn a_manager_records_the_batch_once_per_run_and_provider() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["120.505", "80.10", "0.333"]).await;
    let untouched = run(&w, tenant, "approved", &["9", "8"]).await;
    let manager = staff(&w, tenant).await;
    let other_tenant = Uuid::new_v4();
    let body = json!({ "provider": "beam", "tenantId": other_tenant, "payrollRunId": r.run,
                       "records": records(&r, &[120.51, 80.10, 0.33]) });

    let (status, out) = submit(&w, Some(&manager.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let batch = Uuid::parse_str(out["batchId"].as_str().unwrap()).unwrap();
    let reference = out["providerReference"].as_str().unwrap().to_string();
    assert!(
        reference
            .strip_prefix("MANUAL-")
            .is_some_and(|ms| ms.len() >= 13 && ms.chars().all(|c| c.is_ascii_digit())),
        "{reference}"
    );
    assert_eq!(
        out,
        json!({ "batchId": batch, "providerReference": reference, "status": "manual_pending", "errors": [],
                "replayed": false })
    );
    // each amount to the cent, as the edge function rounded them; the organisation is the caller's own
    assert_eq!(
        batches(&w, tenant).await,
        vec![(
            batch,
            r.run,
            "beam".into(),
            reference.clone(),
            "200.94".into(),
            3,
            "manual_pending".into(),
            format!("{}:beam", r.run),
            Some(manager.id)
        )]
    );
    // the run's records are linked to it in the same transaction, and no other run's
    assert_eq!(linked(&w, r.run).await, vec![Some(batch); 3]);
    assert_eq!(linked(&w, untouched.run).await, vec![None; 2]);

    // again: the same batch, said to be a replay
    let (status, again) = submit(&w, Some(&manager.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        again,
        json!({ "batchId": batch, "providerReference": reference, "status": "manual_pending", "errors": [],
                "replayed": true })
    );
    // the run id written in capitals, or braced, is the same run: the same batch
    for written in [r.run.to_string().to_uppercase(), format!("{{{}}}", r.run)] {
        let mut b = body.clone();
        b["payrollRunId"] = json!(written);
        let (status, out) = submit(&w, Some(&manager.token), b).await;
        assert_eq!(status, StatusCode::OK, "{written}: {out}");
        assert_eq!((&out["batchId"], &out["replayed"]), (&json!(batch), &json!(true)));
    }
    // with no provider named, it is beam, as before
    let mut unnamed = body.clone();
    unnamed.as_object_mut().unwrap().remove("provider");
    let (_, out) = submit(&w, Some(&manager.token), unnamed).await;
    assert_eq!((&out["batchId"], &out["replayed"]), (&json!(batch), &json!(true)));
    // the other provider the screen offers, or a key of the caller's own, would be a second batch of the same
    // super (the edge function recorded it, and the screen then moved every record to it): refused
    let mut manual = body.clone();
    manual["provider"] = json!("manual");
    let mut keyed = body.clone();
    keyed["idempotency_key"] = json!("finance-again");
    for again in [manual, keyed] {
        let (status, out) = submit(&w, Some(&manager.token), again).await;
        assert_eq!((status, out), (StatusCode::CONFLICT, already_batched()));
    }
    assert_eq!(batches(&w, tenant).await.len(), 1);
    assert_eq!(linked(&w, r.run).await, vec![Some(batch); 3]);
    // an administrator may too, for a processed or paid run
    let admin = w.person(Some(tenant), &["company_admin"]).await;
    for state in ["processed", "paid"] {
        let later = run(&w, tenant, state, &["10"]).await;
        let (status, out) = submit(
            &w,
            Some(&admin.token),
            json!({ "provider": "beam", "payrollRunId": later.run, "records": records(&later, &[10.0]) }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{state}: {out}");
    }
    w.done().await;
}

#[tokio::test]
async fn the_totals_are_the_runs_own_records_not_the_request() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["100", "50"]).await;
    let manager = staff(&w, tenant).await;
    // the request claims one record of 999,999
    let mut forged = records(&r, &[999_999.0]);
    forged.as_array_mut().unwrap().truncate(1);
    let (status, out) = submit(
        &w,
        Some(&manager.token),
        json!({ "provider": "beam", "payrollRunId": r.run, "records": forged }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let b = &batches(&w, tenant).await[0];
    assert_eq!((b.4.as_str(), b.5), ("150.00", 2));

    // a worker with no super for the period has a record of 0: the run can still be batched (the edge function
    // refused the whole request)
    let with_zero = run(&w, tenant, "approved", &["10", "0"]).await;
    let (status, out) = submit(
        &w,
        Some(&manager.token),
        json!({ "provider": "beam", "payrollRunId": with_zero.run, "records": records(&with_zero, &[10.0, 0.0]) }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let b = &batches(&w, tenant).await[1];
    assert_eq!((b.1, b.4.as_str(), b.5), (with_zero.run, "10.00", 2));
    w.done().await;
}

#[tokio::test]
async fn a_run_with_a_batched_record_is_not_batched_again() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "processed", &["10", "20"]).await;
    let manager = staff(&w, tenant).await;
    let body = json!({ "provider": "beam", "payrollRunId": r.run, "records": records(&r, &[10.0, 20.0]) });
    let (status, out) = submit(&w, Some(&manager.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let first = Uuid::parse_str(out["batchId"].as_str().unwrap()).unwrap();

    // a correction adds a record to the run, and another record is paid already: the run is still not batched
    // again (the screen would link every one of the run's records, the first batch's too, to the new batch)
    let added = later_record(&w, tenant, &r, "5.555", "pending").await;
    let paid = later_record(&w, tenant, &r, "7", "paid").await;
    let mut manual = body.clone();
    manual["provider"] = json!("manual");
    let (status, out) = submit(&w, Some(&manager.token), manual.clone()).await;
    assert_eq!(
        (status, &out["error"]),
        (StatusCode::CONFLICT, &json!("super_already_batched")),
        "{out}"
    );
    let made = batches(&w, tenant).await;
    assert_eq!(
        made.iter()
            .map(|b| (b.0, b.2.as_str(), b.4.as_str(), b.5))
            .collect::<Vec<_>>(),
        vec![(first, "beam", "30.00", 2)]
    );
    // the first batch keeps its records; the late ones stay in no batch
    for record in &r.records {
        assert_eq!(batch_of(&w, *record).await, Some(first));
    }
    assert_eq!(batch_of(&w, added).await, None);
    assert_eq!(batch_of(&w, paid).await, None);
    // and the first request again is a replay
    let (_, out) = submit(&w, Some(&manager.token), body).await;
    assert_eq!((&out["batchId"], &out["replayed"]), (&json!(first), &json!(true)));
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_correction_under_way_is_waited_for_and_counted() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["100", "50"]).await;
    let manager = staff(&w, tenant).await;
    // a correction of one entry holds the run (as correct_payroll_entry does) and changes its super amount
    let mut correction = w.admin.begin().await.unwrap();
    sqlx::query("select 1 from public.payroll_runs where id = $1 for update")
        .bind(r.run)
        .execute(&mut *correction)
        .await
        .unwrap();
    sqlx::query("update public.super_records set super_amount = 75 where id = $1")
        .bind(r.records[0])
        .execute(&mut *correction)
        .await
        .unwrap();
    let submitted = {
        let (state, token) = (w.state.clone(), manager.token.clone());
        let body = json!({ "provider": "beam", "payrollRunId": r.run, "records": records(&r, &[100.0, 50.0]) });
        tokio::spawn(async move { call(&state, "POST", URI, Some(&token), Some(body)).await })
    };
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    assert!(!submitted.is_finished(), "the batch waits for the correction");
    correction.commit().await.unwrap();
    let (status, out) = submitted.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{out}");
    let b = &batches(&w, tenant).await[0];
    assert_eq!(
        (b.4.as_str(), b.5),
        ("125.00", 2),
        "the corrected amount is the one batched"
    );
    w.done().await;
}

#[tokio::test]
async fn an_organisation_that_may_not_use_payroll_is_told_so_and_nothing_is_recorded() {
    // SEC6B: the payroll module gate hides an organisation's pay runs when it may not use payroll; the function says
    // so in words instead of "payroll_run_not_found", and records nothing
    let w = world().await;
    let off = json!({ "error": "module_not_enabled", "module": "payroll",
                      "detail": "Payroll isn't available to your organisation: it is switched off, its plan doesn't include it, or its trial or payment has lapsed." });
    // on Enterprise, but payroll switched off
    let switched_off = payroll_tenant(&w).await;
    w.raw(
        "update public.tenant_modules set is_enabled = false where tenant_id = $1 and module_id = 'payroll'",
        vec![Arg::Id(switched_off)],
    )
    .await;
    // a plan without payroll, its modules on as at sign-up
    let no_payroll = w.tenant().await;
    plan_modules_on(&w, no_payroll).await;
    // on Enterprise, but created with no modules switched on at all (what the old fixture did)
    let none_on = w.tenant_with(", plan", ", 'enterprise'", vec![]).await;
    for tenant in [switched_off, no_payroll, none_on] {
        let r = run(&w, tenant, "approved", &["10"]).await;
        let manager = staff(&w, tenant).await;
        let body = json!({ "provider": "beam", "payrollRunId": r.run, "records": records(&r, &[10.0]) });
        let (status, out) = submit(&w, Some(&manager.token), body).await;
        assert_eq!((status, out), (StatusCode::FORBIDDEN, off.clone()), "{tenant}");
        assert!(batches(&w, tenant).await.is_empty());
        assert_eq!(linked(&w, r.run).await, vec![None]);
    }
    // switched back on, a run batches
    w.raw(
        "update public.tenant_modules set is_enabled = true where tenant_id = $1 and module_id = 'payroll'",
        vec![Arg::Id(switched_off)],
    )
    .await;
    let r = run(&w, switched_off, "approved", &["10"]).await;
    let manager = staff(&w, switched_off).await;
    let body = json!({ "provider": "beam", "payrollRunId": r.run, "records": records(&r, &[10.0]) });
    let (status, out) = submit(&w, Some(&manager.token), body.clone()).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(batches(&w, switched_off).await.len(), 1);
    // switched off again, even a replay of that batch is refused: a batch is payroll data
    w.raw(
        "update public.tenant_modules set is_enabled = false where tenant_id = $1 and module_id = 'payroll'",
        vec![Arg::Id(switched_off)],
    )
    .await;
    let (status, out) = submit(&w, Some(&manager.token), body).await;
    assert_eq!((status, out), (StatusCode::FORBIDDEN, off.clone()));
    // refused before the request is read: even a body that is not JSON gets the module answer
    let (status, out) = call(&w.state, "POST", URI, Some(&manager.token), None).await;
    assert_eq!((status, out), (StatusCode::FORBIDDEN, off.clone()));
    // the earlier refusals still come first in an organisation without payroll
    let auditor = w.person(Some(no_payroll), &["auditor"]).await;
    let worker = w.person(Some(no_payroll), &["employee"]).await;
    let r = run(&w, no_payroll, "approved", &["10"]).await;
    let body = json!({ "provider": "beam", "payrollRunId": r.run, "records": records(&r, &[10.0]) });
    let (status, out) = submit(&w, Some(&auditor.token), body.clone()).await;
    assert_eq!((status, &out["error"]), (StatusCode::FORBIDDEN, &json!("auditor_read_only")), "{out}");
    let (status, out) = submit(&w, Some(&worker.token), body).await;
    assert_eq!((status, &out["error"]), (StatusCode::FORBIDDEN, &json!("forbidden")), "{out}");
    w.done().await;
}

#[tokio::test]
async fn only_managers_and_administrators_who_are_not_auditors() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["10"]).await;
    let worker = w.person(Some(tenant), &["employee"]).await;
    let nobody = w.person(Some(tenant), &[]).await;
    let auditor = w.person(Some(tenant), &["auditor"]).await;
    let auditing_manager = w.person(Some(tenant), &["manager", "auditor"]).await;
    let homeless = w.person(None, &["manager"]).await;
    let ended = staff(&w, tenant).await;
    w.sign_out(&ended).await;
    let body = json!({ "provider": "beam", "payrollRunId": r.run, "records": records(&r, &[10.0]) });
    let read_only = json!({ "error": "auditor_read_only",
                            "message": "Tier 1 auditor access is read-only — this action cannot be performed." });
    let not_staff =
        json!({ "error": "forbidden", "detail": "Only managers and administrators can record super batches." });
    for (token, status, answer) in [
        (None, StatusCode::UNAUTHORIZED, json!({ "error": "unauthorized" })),
        (
            Some(ANON_KEY),
            StatusCode::UNAUTHORIZED,
            json!({ "error": "unauthorized" }),
        ),
        (
            Some("not-a-token"),
            StatusCode::UNAUTHORIZED,
            json!({ "error": "unauthorized" }),
        ),
        (
            Some(ended.token.as_str()),
            StatusCode::UNAUTHORIZED,
            json!({ "error": "unauthorized" }),
        ),
        (
            Some(homeless.token.as_str()),
            StatusCode::FORBIDDEN,
            json!({ "error": "no_tenant" }),
        ),
        (Some(auditor.token.as_str()), StatusCode::FORBIDDEN, read_only.clone()),
        (Some(auditing_manager.token.as_str()), StatusCode::FORBIDDEN, read_only),
        // the edge function let these through: any member who was not an auditor
        (Some(worker.token.as_str()), StatusCode::FORBIDDEN, not_staff.clone()),
        (Some(nobody.token.as_str()), StatusCode::FORBIDDEN, not_staff),
    ] {
        let (got, out) = submit(&w, token, body.clone()).await;
        assert_eq!((got, out), (status, answer), "{token:?}");
    }
    assert!(batches(&w, tenant).await.is_empty());
    assert_eq!(linked(&w, r.run).await, vec![None]);
    w.done().await;
}

#[tokio::test]
async fn what_is_refused_before_anything_is_recorded() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let other = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["10"]).await;
    let draft = run(&w, tenant, "draft", &["10"]).await;
    let empty = run(&w, tenant, "approved", &[]).await;
    let theirs = run(&w, other, "approved", &["10"]).await;
    let manager = staff(&w, tenant).await;
    let good = |run: &Run| json!({ "provider": "beam", "payrollRunId": run.run, "records": records(&r, &[10.0]) });
    let with = |field: &str, value: Value| {
        let mut b = good(&r);
        b[field] = value;
        b
    };
    let cases = [
        (Value::Null, StatusCode::BAD_REQUEST, json!({ "error": "invalid_json" })),
        (json!([1]), StatusCode::BAD_REQUEST, json!({ "error": "invalid_json" })),
        (
            with("provider", json!("stripe")),
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_provider" }),
        ),
        (
            with("provider", json!("")),
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_provider" }),
        ),
        (
            with("payrollRunId", json!("")),
            StatusCode::BAD_REQUEST,
            json!({ "error": "missing_payroll_run_id" }),
        ),
        (
            with("payrollRunId", json!(7)),
            StatusCode::BAD_REQUEST,
            json!({ "error": "missing_payroll_run_id" }),
        ),
        (
            with("records", json!([])),
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_records", "detail": "records is empty" }),
        ),
        (
            with(
                "records",
                json!([{ "id": "x", "employeeId": "e", "employeeName": "n", "superAmount": -1 }]),
            ),
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_records", "detail": "records[0].superAmount out of range" }),
        ),
        (
            with("idempotency_key", json!("k".repeat(201))),
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_idempotency_key" }),
        ),
        (
            with("idempotency_key", json!("key\u{0}with-nul")),
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_idempotency_key" }),
        ),
        (
            with("payrollRunId", json!("not-a-uuid")),
            StatusCode::NOT_FOUND,
            json!({ "error": "payroll_run_not_found" }),
        ),
        (
            good(&theirs),
            StatusCode::NOT_FOUND,
            json!({ "error": "payroll_run_not_found" }),
        ),
        (
            with("payrollRunId", json!(Uuid::new_v4())),
            StatusCode::NOT_FOUND,
            json!({ "error": "payroll_run_not_found" }),
        ),
        // a batch on a draft run would stop the draft from ever being discarded
        (
            good(&draft),
            StatusCode::CONFLICT,
            json!({ "error": "payroll_run_not_approved", "detail": "Approve the pay run before batching its super." }),
        ),
        (
            good(&empty),
            StatusCode::CONFLICT,
            json!({ "error": "no_super_records", "detail": "This pay run has no super records." }),
        ),
    ];
    for (body, status, answer) in cases {
        let (got, out) = submit(&w, Some(&manager.token), body.clone()).await;
        assert_eq!((got, out), (status, answer), "{body}");
    }
    let (got, out) = call(&w.state, "POST", URI, Some(&manager.token), None).await;
    assert_eq!(
        (got, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "invalid_json" }))
    );
    assert!(batches(&w, tenant).await.is_empty());
    assert!(batches(&w, other).await.is_empty());

    // a key of the caller's own is kept to the run it was first used for
    let (status, out) = submit(
        &w,
        Some(&manager.token),
        with("idempotency_key", json!("finance-2026-12")),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let second = run(&w, tenant, "approved", &["5"]).await;
    let mut reuse = good(&second);
    reuse["idempotency_key"] = json!("finance-2026-12");
    let (status, out) = submit(&w, Some(&manager.token), reuse).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::CONFLICT,
            json!({ "error": "idempotency_key_reused", "detail": "That idempotency key was used for another pay run." })
        )
    );
    assert_eq!(batches(&w, tenant).await.len(), 1);
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn submissions_at_the_same_moment_make_one_batch() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["10", "20"]).await;
    let manager = staff(&w, tenant).await;
    let body = json!({ "provider": "beam", "payrollRunId": r.run, "records": records(&r, &[10.0, 20.0]) });
    let start = std::sync::Arc::new(tokio::sync::Barrier::new(6));
    let answers = futures_util::future::join_all((0..6).map(|_| {
        let (state, token, body, start) = (w.state.clone(), manager.token.clone(), body.clone(), start.clone());
        tokio::spawn(async move {
            start.wait().await;
            call(&state, "POST", URI, Some(&token), Some(body)).await
        })
    }))
    .await;
    let made = batches(&w, tenant).await;
    assert_eq!(made.len(), 1);
    let mut fresh = 0;
    for answer in answers {
        let (status, out) = answer.unwrap();
        assert_eq!(status, StatusCode::OK, "{out}");
        assert_eq!(out["batchId"], json!(made[0].0));
        if out["replayed"] == json!(false) {
            fresh += 1;
        }
    }
    assert_eq!(fresh, 1);
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn submissions_with_different_keys_at_the_same_moment_make_one_batch() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let manager = staff(&w, tenant).await;
    // a race is not lost every time: several rounds, each with a new run
    for round in 0..3 {
        let r = run(&w, tenant, "approved", &["10", "20"]).await;
        let start = std::sync::Arc::new(tokio::sync::Barrier::new(6));
        let answers = futures_util::future::join_all((0..6).map(|i| {
            let (state, token, start) = (w.state.clone(), manager.token.clone(), start.clone());
            let provider = if i % 2 == 0 { "beam" } else { "manual" };
            let body = json!({ "provider": provider, "payrollRunId": r.run, "records": records(&r, &[10.0, 20.0]),
                               "idempotency_key": format!("round-{round}-{i}") });
            tokio::spawn(async move {
                start.wait().await;
                call(&state, "POST", URI, Some(&token), Some(body)).await
            })
        }))
        .await;
        let made: Vec<Batch> = batches(&w, tenant).await.into_iter().filter(|b| b.1 == r.run).collect();
        assert_eq!(made.len(), 1, "{made:?}");
        assert_eq!((made[0].4.as_str(), made[0].5), ("30.00", 2));
        assert_eq!(linked(&w, r.run).await, vec![Some(made[0].0); 2]);
        let mut fresh = 0;
        for answer in answers {
            let (status, out) = answer.unwrap();
            if status == StatusCode::OK {
                assert_eq!((&out["batchId"], &out["replayed"]), (&json!(made[0].0), &json!(false)));
                fresh += 1;
            } else {
                assert_eq!((status, out), (StatusCode::CONFLICT, already_batched()));
            }
        }
        assert_eq!(fresh, 1);
    }
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_loser_of_a_race_for_a_key_is_answered_with_the_winners_batch() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["10"]).await;
    let elsewhere = run(&w, tenant, "approved", &["10"]).await;
    let manager = staff(&w, tenant).await;
    for (winner_run, expected) in [(r.run, StatusCode::OK), (elsewhere.run, StatusCode::CONFLICT)] {
        let key = format!("race-{}", Uuid::new_v4());
        // another request with the same key is recording its batch, and has not finished
        let mut winner = w.admin.begin().await.unwrap();
        let winner_batch: Uuid = sqlx::query_scalar(
            "insert into public.super_batches (tenant_id, payroll_run_id, provider, provider_reference_id, \
                                                total_amount, employee_count, status, idempotency_key) \
             values ($1, $2, 'beam', 'MANUAL-1', 10, 1, 'manual_pending', $3) returning id",
        )
        .bind(tenant)
        .bind(winner_run)
        .bind(&key)
        .fetch_one(&mut *winner)
        .await
        .unwrap();
        let submitted = {
            let (state, token) = (w.state.clone(), manager.token.clone());
            let body = json!({ "provider": "beam", "payrollRunId": r.run, "records": records(&r, &[10.0]),
                               "idempotency_key": key });
            tokio::spawn(async move { call(&state, "POST", URI, Some(&token), Some(body)).await })
        };
        tokio::time::sleep(Duration::from_millis(700)).await;
        assert!(!submitted.is_finished(), "the request waits for the other to finish");
        winner.commit().await.unwrap();
        let (status, out) = submitted.await.unwrap();
        if expected == StatusCode::OK {
            assert_eq!(
                (status, out),
                (
                    StatusCode::OK,
                    json!({ "batchId": winner_batch, "providerReference": "MANUAL-1", "status": "manual_pending",
                            "errors": [], "replayed": true })
                )
            );
        } else {
            assert_eq!(
                (status, out),
                (
                    StatusCode::CONFLICT,
                    json!({ "error": "idempotency_key_reused",
                            "detail": "That idempotency key was used for another pay run." })
                )
            );
        }
    }
    // only the two batches put in here
    assert_eq!(batches(&w, tenant).await.len(), 2);
    w.done().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_caller_is_checked_before_the_request_is_read_and_nothing_is_held_while_it_arrives() {
    let w = world().await; // a pool of 8 connections
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["10"]).await;
    let manager = staff(&w, tenant).await;
    let worker = w.person(Some(tenant), &["employee"]).await;
    let auditor = w.person(Some(tenant), &["manager", "auditor"]).await;
    for (who, expected) in [
        (
            &worker,
            json!({ "error": "forbidden", "detail": "Only managers and administrators can record super batches." }),
        ),
        (
            &auditor,
            json!({ "error": "auditor_read_only",
                    "message": "Tier 1 auditor access is read-only — this action cannot be performed." }),
        ),
    ] {
        let res = tokio::time::timeout(
            Duration::from_secs(5),
            protectorcare_api::app(w.state.clone()).oneshot(never_arriving(&who.token)),
        )
        .await
        .expect("answered without waiting for the request")
        .unwrap();
        assert_eq!(answer(res).await, (StatusCode::FORBIDDEN, expected));
    }
    // more of a manager's requests that never arrive than the pool has connections
    let hanging: Vec<_> = (0..9)
        .map(|_| tokio::spawn(protectorcare_api::app(w.state.clone()).oneshot(never_arriving(&manager.token))))
        .collect();
    tokio::time::sleep(Duration::from_millis(500)).await;
    let (status, out) = tokio::time::timeout(
        Duration::from_secs(5),
        submit(
            &w,
            Some(&manager.token),
            json!({ "provider": "beam", "payrollRunId": r.run, "records": records(&r, &[10.0]) }),
        ),
    )
    .await
    .expect("not held up by requests still arriving");
    assert_eq!(status, StatusCode::OK, "{out}");
    assert!(hanging.iter().all(|h| !h.is_finished()));
    for h in hanging {
        h.abort();
    }
    w.done().await;
}

#[tokio::test]
async fn the_request_is_read_as_before_whatever_else_it_holds() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["10"]).await;
    let manager = staff(&w, tenant).await;
    let recs = records(&r, &[10.0]).to_string();
    let run = r.run;
    let bad = |detail: &str| json!({ "error": "invalid_records", "detail": detail });
    let mut too_many = String::from(r#"[1"#);
    for _ in 0..5000 {
        too_many.push_str(r#",{"id":"r","employeeId":"e","employeeName":"n","superAmount":1}"#);
    }
    too_many.push(']');
    for (body, status, expected) in [
        // the last of a field written twice is the one read, as JSON.parse reads it
        (
            format!(r#"{{"provider":"beam","provider":"stripe","payrollRunId":"{run}","records":{recs}}}"#),
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_provider" }),
        ),
        (
            format!(r#"{{"payrollRunId":"{run}","records":{recs},"payrollRunId":""}}"#),
            StatusCode::BAD_REQUEST,
            json!({ "error": "missing_payroll_run_id" }),
        ),
        // a provider that is not text is beam, a run id that is not text is none
        (
            format!(r#"{{"provider":5,"payrollRunId":7,"records":{recs}}}"#),
            StatusCode::BAD_REQUEST,
            json!({ "error": "missing_payroll_run_id" }),
        ),
        (
            format!(r#"{{"payrollRunId":"{run}","records":"x"}}"#),
            StatusCode::BAD_REQUEST,
            bad("records must be an array"),
        ),
        (
            format!(r#"{{"payrollRunId":"{run}","records":{{"0":{{}}}}}}"#),
            StatusCode::BAD_REQUEST,
            bad("records must be an array"),
        ),
        (
            format!(r#"{{"payrollRunId":"{run}","records":[[{{"id":"r"}}]]}}"#),
            StatusCode::BAD_REQUEST,
            bad("records[0] not an object"),
        ),
        (
            format!(
                r#"{{"payrollRunId":"{run}","records":[{{"id":"r","employeeId":"e","employeeName":"n","superAmount":1,"id":5}}]}}"#
            ),
            StatusCode::BAD_REQUEST,
            bad("records[0].id invalid"),
        ),
        (
            format!(
                r#"{{"payrollRunId":"{run}","records":[{{"id":"r","employeeId":"e","employeeName":"n","superAmount":[1]}}]}}"#
            ),
            StatusCode::BAD_REQUEST,
            bad("records[0].superAmount out of range"),
        ),
        // the number of records is checked before any record, as before
        (
            format!(r#"{{"payrollRunId":"{run}","records":{too_many}}}"#),
            StatusCode::BAD_REQUEST,
            bad("records exceeds maximum batch size of 5000"),
        ),
        // not JSON after all
        (
            format!(r#"{{"payrollRunId":"{run}","records":{recs}}} x"#),
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_json" }),
        ),
        (
            format!(r#"{{"payrollRunId":"{run}","records":{recs},"x":[1,}}"#),
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_json" }),
        ),
    ] {
        let (got, out) = submit_text(&w, &manager.token, body.clone()).await;
        assert_eq!((got, out), (status, expected), "{body}");
    }
    assert!(batches(&w, tenant).await.is_empty());

    // and a request the screen could send, with fields this does not read, a key written with an escape, and an
    // amount as text
    let key = escaped("payrollRunId");
    assert!(key.ends_with("u0070ayrollRunId"));
    let body = format!(
        r#"{{"tenantId":"{}","extra":{{"a":[1,2,{{"b":null}}]}},"provider":"stripe","provider":"manual","{key}":"{run}","records":[{{"id":"r","employeeId":"e","employeeName":"n","superAmount":" 7.5 ","fundName":{{"x":1}}}}]}}"#,
        Uuid::new_v4()
    );
    let (status, out) = submit_text(&w, &manager.token, body).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let made = batches(&w, tenant).await;
    assert_eq!(
        (made.len(), made[0].1, made[0].2.as_str(), made[0].7.as_str()),
        (1, run, "manual", format!("{run}:manual").as_str())
    );
    w.done().await;
}

#[tokio::test]
async fn what_the_request_holds_is_checked_as_it_is_read_and_never_built_in_memory() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["10"]).await;
    let manager = staff(&w, tenant).await;
    let run = r.run;
    // About 3 MB, the most a request may be: one and a half million numbers as the records, or beside the screen's
    // records in a field nobody reads. As JSON values they would take about 67 MB (32 bytes each, in a list grown
    // by doubling).
    let many = zeros(1_500_000);
    let recs = records(&r, &[10.0]).to_string();
    for (body, status, expected) in [
        (
            format!(r#"{{"provider":"beam","payrollRunId":"{run}","records":{many}}}"#),
            StatusCode::BAD_REQUEST,
            json!("invalid_records"),
        ),
        (
            format!(r#"{{"provider":"beam","payrollRunId":"{run}","records":{recs},"p":{many}}}"#),
            StatusCode::OK,
            Value::Null,
        ),
    ] {
        assert!(body.len() > 2_900_000 && body.len() <= 3 * 1024 * 1024);
        let ((got, out), most) = memory::peak(submit_text(&w, &manager.token, body)).await;
        assert_eq!((got, &out["error"]), (status, &expected), "{out}");
        assert!(most < 8 * 1024 * 1024, "{most} bytes held at once");
    }
    assert_eq!(batches(&w, tenant).await.len(), 1);
    w.done().await;
}

#[tokio::test]
async fn five_thousand_records_as_the_screen_sends_them_fit_and_a_larger_request_is_refused() {
    let w = world().await;
    let tenant = payroll_tenant(&w).await;
    let r = run(&w, tenant, "approved", &["10"]).await;
    let manager = staff(&w, tenant).await;
    // the screen sends every record of the run, nine fields each; long names, and amounts as JavaScript writes them
    let record = |i: usize| {
        json!({ "id": Uuid::new_v4(), "employeeId": Uuid::new_v4(), "employeeName": format!("Employee With A Long Name {i}"),
                "superAmount": 1234.56, "sgAmount": 1134.4599999999998, "salarySacrificeAmount": 100.1,
                "fundName": "Australian Retirement Trust - Super Savings Accumulation", "fundAbn": "60905115063",
                "memberNumber": "1234567890123" })
    };
    let body = json!({ "provider": "beam", "tenantId": tenant, "payrollRunId": r.run,
                       "records": (0..5000).map(record).collect::<Vec<_>>() });
    let text = body.to_string();
    assert!(text.len() > 1_750_000, "{}", text.len());
    let (status, out) = submit_text(&w, &manager.token, text).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    // the batch is the run's own record, whatever the request lists
    assert_eq!((batches(&w, tenant).await[0].5, linked(&w, r.run).await.len()), (1, 1));

    // over 3 MB is refused, as it is read
    let (status, out) = submit_text(&w, &manager.token, " ".repeat(3 * 1024 * 1024 + 1)).await;
    assert_eq!(
        (status, out),
        (StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "payload_too_large" }))
    );
    let (status, out) = submit_text(&w, &manager.token, " ".repeat(3 * 1024 * 1024)).await;
    assert_eq!(
        (status, out),
        (StatusCode::BAD_REQUEST, json!({ "error": "invalid_json" }))
    );
    w.done().await;
}
