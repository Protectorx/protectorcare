//! `seed-demo-data`: an administrator loads the sample data into their organisation, or clears it.

use crate::common;

use axum::http::StatusCode;
use common::*;
use protectorcare_api::AppState;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::collections::BTreeMap;
use std::sync::Mutex;
use uuid::Uuid;

const URI: &str = "/functions/v1/seed-demo-data";

/// The titles of the seed's own notifications.
const SEED_TITLES: [&str; 3] = [
    "Welcome to your demo workspace",
    "Demo: 2 onboarding submissions awaiting review",
    "Demo: 1 invoice overdue",
];

struct World {
    state: AppState,
    admin: PgPool,
    tenants: Mutex<Vec<Uuid>>,
    users: Mutex<Vec<Uuid>>,
}

struct Member {
    token: String,
    id: Uuid,
    session: Uuid,
}

async fn world() -> World {
    World {
        state: state(4).await,
        admin: admin().await,
        tenants: Mutex::new(Vec::new()),
        users: Mutex::new(Vec::new()),
    }
}

/// What a full load writes, by table.
fn full_set() -> Value {
    json!({
        "partners": 5, "crm_contacts": 5, "crm_deals": 6, "clients": 6, "client_contacts": 4, "client_consents": 6,
        "referrals": 3, "care_plans": 2, "care_plan_goals": 4, "care_plan_supports": 4, "funding_buckets": 4,
        "budget_ledger": 5, "client_intake_progress": 7, "employees": 5, "employee_qualifications": 15,
        "client_shifts": 14, "client_notes": 4, "client_attendance": 4, "shift_completion_steps": 28, "products": 8,
        "invoices": 8, "projects": 3, "tasks": 12, "incidents": 4, "knowledge_articles": 5, "notifications": 3,
    })
}

impl World {
    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Demo Seed Test', $2)")
            .bind(tenant)
            .bind(format!("demo-seed-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        self.tenants.lock().unwrap().push(tenant);
        tenant
    }

    async fn member(&self, tenant: Option<Uuid>, roles: &[&str]) -> Member {
        let (account, session) = live_session(&self.admin).await;
        self.users.lock().unwrap().push(account.id);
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
        Member {
            token: sign(&claims(account.id, session), SECRET),
            id: account.id,
            session,
        }
    }

    /// An organisation and its company administrator.
    async fn organisation(&self) -> (Uuid, Member) {
        let tenant = self.tenant().await;
        let admin = self.member(Some(tenant), &["company_admin"]).await;
        (tenant, admin)
    }

    async fn ask(&self, token: Option<&str>, body: Value) -> (StatusCode, Value) {
        call(&self.state, "POST", URI, token, Some(body)).await
    }

    async fn load(&self, token: &str) -> (StatusCode, Value) {
        self.ask(Some(token), json!({ "action": "load" })).await
    }

    async fn clear(&self, token: &str) -> (StatusCode, Value) {
        self.ask(Some(token), json!({ "action": "clear" })).await
    }

    /// Every demo row the organisation holds, by table: rows flagged `is_demo_data` in any table, its worker
    /// qualifications (they belong to demo workers only in these tests), and the seed's notifications.
    async fn demo_rows(&self, tenant: Uuid) -> BTreeMap<String, i64> {
        let tables: Vec<String> = sqlx::query_scalar(
            "select c.table_name::text from information_schema.columns c \
               join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name \
              where c.table_schema = 'public' and c.column_name = 'is_demo_data' and t.table_type = 'BASE TABLE' \
                and exists (select 1 from information_schema.columns x where x.table_schema = 'public' \
                             and x.table_name = c.table_name and x.column_name = 'tenant_id') \
              order by 1",
        )
        .fetch_all(&self.admin)
        .await
        .unwrap();
        let mut found = BTreeMap::new();
        for table in tables {
            let n: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "select count(*) from public.{table} where tenant_id = $1 and is_demo_data"
            )))
            .bind(tenant)
            .fetch_one(&self.admin)
            .await
            .unwrap();
            if n > 0 {
                found.insert(table, n);
            }
        }
        let quals: i64 = sqlx::query_scalar("select count(*) from public.employee_qualifications where tenant_id = $1")
            .bind(tenant)
            .fetch_one(&self.admin)
            .await
            .unwrap();
        if quals > 0 {
            found.insert("employee_qualifications".into(), quals);
        }
        let notes: i64 =
            sqlx::query_scalar("select count(*) from public.notifications where tenant_id = $1 and title = any($2)")
                .bind(tenant)
                .bind(&SEED_TITLES[..])
                .fetch_one(&self.admin)
                .await
                .unwrap();
        if notes > 0 {
            found.insert("notifications".into(), notes);
        }
        found
    }

    /// The organisation's settings document (`null` when it has no row).
    async fn settings(&self, tenant: Uuid) -> Value {
        sqlx::query_scalar::<_, Value>("select settings from public.tenant_settings where tenant_id = $1")
            .bind(tenant)
            .fetch_optional(&self.admin)
            .await
            .unwrap()
            .unwrap_or(Value::Null)
    }

    async fn set_settings(&self, tenant: Uuid, settings: Value) {
        sqlx::query(
            "insert into public.tenant_settings (tenant_id, settings) values ($1, $2) \
             on conflict (tenant_id) do update set settings = excluded.settings",
        )
        .bind(tenant)
        .bind(settings)
        .execute(&self.admin)
        .await
        .unwrap();
    }

    /// A row trigger on `table`, fired `timing` (e.g. `before insert`), running `body` (PL/pgSQL; `{name}` in it
    /// is the trigger's name), for one test. Returns its name, for `drop_refusal`.
    async fn trigger(&self, table: &str, timing: &str, body: &str) -> String {
        let function = format!("refuse_{}", Uuid::new_v4().simple());
        let body = body.replace("{name}", &function);
        ddl(
            &self.admin,
            &format!(
                "create function public.{function}() returns trigger language plpgsql as $$ begin {body} end $$; \
                 create trigger {function} {timing} on public.{table} for each row execute function public.{function}();"
            ),
        )
        .await;
        function
    }

    /// A trigger that refuses this organisation's rows in `table` (as a guard would), with words that must not
    /// reach the caller. Returns its name, for `drop_refusal`.
    async fn refuse(&self, table: &str, tenant_column: &str, value: Uuid) -> String {
        self.trigger(
            table,
            "before insert",
            &format!(
                "if new.{tenant_column} = '{value}' then raise exception 'internal detail {{name}}'; end if; return new;"
            ),
        )
        .await
    }

    async fn drop_refusal(&self, table: &str, function: &str) {
        ddl(
            &self.admin,
            &format!("drop trigger {function} on public.{table}; drop function public.{function}();"),
        )
        .await;
    }

    /// Every row the test made, except each organisation and its audit trail, which is append-only by design.
    async fn clean(&self) {
        let tenants = self.tenants.lock().unwrap().clone();
        let users = self.users.lock().unwrap().clone();
        for tenant in &tenants {
            let cleared: Value = sqlx::query_scalar("select public.clear_demo_data($1, null, $2)")
                .bind(tenant)
                .bind(&SEED_TITLES[..])
                .fetch_one(&self.admin)
                .await
                .unwrap();
            assert_eq!(cleared["success"], true, "{cleared}");
        }
        for sql in [
            "delete from public.notifications where tenant_id = any($1)",
            "delete from public.tenant_settings where tenant_id = any($1)",
            "delete from public.tenant_capabilities where tenant_id = any($1)",
        ] {
            sqlx::query(sql).bind(&tenants).execute(&self.admin).await.unwrap();
        }
        for sql in [
            "delete from public.user_roles where user_id = any($1)",
            "delete from auth.sessions where user_id = any($1)",
            "delete from auth.users where id = any($1)",
        ] {
            sqlx::query(sql).bind(&users).execute(&self.admin).await.unwrap();
        }
    }
}

/// Run a test's change to a shared table's definition (its triggers) without holding up other tests: a DDL statement
/// waiting for a table's lock holds up every query on that table behind it, so each try waits at most 200 ms, and
/// it is tried again until it gets through.
async fn ddl(admin: &PgPool, sql: &str) {
    for attempt in 0.. {
        let mut tx = admin.begin().await.unwrap();
        sqlx::query("select set_config('lock_timeout', '200ms', true)")
            .execute(&mut *tx)
            .await
            .unwrap();
        match sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string()))
            .execute(&mut *tx)
            .await
        {
            Ok(_) => return tx.commit().await.unwrap(),
            Err(e) if e.as_database_error().and_then(|d| d.code()).as_deref() == Some("55P03") && attempt < 600 => {
                drop(tx);
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            Err(e) => panic!("{sql}: {e}"),
        }
    }
}

/// An organisation's real (not demo) incidents and participants, with the regulator notifications filed for them.
/// Incidents and those notifications are kept for their statutory retention period, so they are removed as the
/// retention job would remove them.
async fn remove_real_incidents(admin: &PgPool, tenant: Uuid) {
    let mut tx = admin.begin().await.unwrap();
    sqlx::query("select set_config('app.retention_destruction', 'on', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    for sql in [
        "delete from public.regulatory_notifications where tenant_id = $1",
        "delete from public.incidents where tenant_id = $1 and not is_demo_data",
        "delete from public.clients where tenant_id = $1 and not is_demo_data",
    ] {
        sqlx::query(sql).bind(tenant).execute(&mut *tx).await.unwrap();
    }
    tx.commit().await.unwrap();
}

#[tokio::test]
async fn load_then_clear_leaves_no_demo_row() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    // a setting saved before the load must survive both the load's record and the clear
    w.set_settings(tenant, json!({ "keep": "me" })).await;

    let (status, out) = w.load(&admin.token).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({ "success": true, "demo_seeded": true, "seed_status": "complete", "inserted": full_set() })
    );
    let expected: BTreeMap<String, i64> = full_set()
        .as_object()
        .unwrap()
        .iter()
        .map(|(t, n)| (t.clone(), n.as_i64().unwrap()))
        .collect();
    assert_eq!(
        w.demo_rows(tenant).await,
        expected,
        "every row the seed wrote is marked as demo data"
    );

    // the recorded outcome, beside the setting that was there
    let settings = w.settings(tenant).await;
    assert_eq!(settings["keep"], "me");
    let seed = &settings["demo_seed"];
    assert_eq!(
        (&seed["status"], &seed["failed"], &seed["message"], &seed["inserted"]),
        (&json!("complete"), &json!({}), &Value::Null, &full_set())
    );
    assert!(seed["at"].as_str().is_some_and(|at| at.ends_with('Z')), "{seed}");

    // the same rows and values as the edge function wrote, a few of them
    // number, status, subtotal, tax, total, source, funding source
    type Invoice = (String, String, f64, f64, f64, Option<Uuid>, String);
    let invoices: Vec<Invoice> = sqlx::query_as(
        "select invoice_number, status::text, subtotal::float8, tax_amount::float8, total::float8, source_id, funding_source::text \
           from public.invoices where tenant_id = $1 order by invoice_number",
    )
    .bind(tenant)
    .fetch_all(&w.admin)
    .await
    .unwrap();
    let summary: Vec<(&str, &str, f64, f64, f64, bool, &str)> = invoices
        .iter()
        .map(|i| (i.0.as_str(), i.1.as_str(), i.2, i.3, i.4, i.5.is_some(), i.6.as_str()))
        .collect();
    assert_eq!(
        summary,
        vec![
            ("INV-DEMO-1000", "paid", 267.12, 0.0, 267.12, true, "ndis"),
            ("INV-DEMO-1001", "sent", 267.12, 0.0, 267.12, true, "ndis"),
            ("INV-DEMO-1002", "paid", 267.12, 0.0, 267.12, true, "ndis"),
            ("INV-DEMO-1003", "overdue", 267.12, 0.0, 267.12, true, "ndis"),
            ("INV-DEMO-1004", "draft", 1150.0, 115.0, 1265.0, false, "private"),
            ("INV-DEMO-1005", "paid", 1325.0, 132.5, 1457.5, false, "private"),
            ("INV-DEMO-1006", "draft", 1500.0, 150.0, 1650.0, false, "private"),
            ("INV-DEMO-1007", "paid", 1675.0, 167.5, 1842.5, false, "private"),
        ]
    );
    let (rostered, unrostered_pending, quals, debit): (i64, i64, Vec<String>, f64) = sqlx::query_as(
        "select (select count(distinct employee_id) from public.client_shifts where tenant_id = $1 and employee_id is not null), \
                (select count(*) from public.employees e where e.tenant_id = $1 and not e.is_active \
                    and not exists (select 1 from public.client_shifts s where s.employee_id = e.id)), \
                (select array_agg(qualification_number order by qualification_number) from public.employee_qualifications where tenant_id = $1), \
                (select amount::float8 from public.budget_ledger where tenant_id = $1 and entry_type = 'debit')",
    )
    .bind(tenant)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        (rostered, unrostered_pending),
        (3, 2),
        "only the active workers are rostered"
    );
    assert_eq!(quals.len(), 15);
    assert_eq!(
        (quals[0].as_str(), quals[14].as_str()),
        ("DEMO-SAMPLE-11", "DEMO-SAMPLE-35")
    );
    assert_eq!(
        debit, 267.12,
        "the paid shift invoice is debited from the participant's first bucket"
    );
    let notes: Vec<(String, String, Uuid)> = sqlx::query_as(
        "select title, type, user_id from public.notifications where tenant_id = $1 and title = any($2) order by title",
    )
    .bind(tenant)
    .bind(&SEED_TITLES[..])
    .fetch_all(&w.admin)
    .await
    .unwrap();
    assert_eq!(notes.len(), 3);
    assert!(notes.iter().all(|n| n.2 == admin.id), "for the admin who asked");

    // clear: everything demo goes, and nothing else of the organisation's settings
    let (status, out) = w.clear(&admin.token).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["success"], true);
    let cleared = out["cleared"].as_object().unwrap();
    for (table, n) in full_set().as_object().unwrap() {
        if table != "employee_qualifications" {
            assert_eq!(cleared.get(table), Some(n), "{table}: {out}");
        }
    }
    assert!(w.demo_rows(tenant).await.is_empty(), "{:?}", w.demo_rows(tenant).await);
    assert_eq!(w.settings(tenant).await, json!({ "keep": "me" }));
    // recorded in the audit trail, as the administrator who asked, with what was removed
    let audit: Vec<(Option<Uuid>, String, Option<Uuid>, Value)> = sqlx::query_as(
        "select user_id, entity_type, entity_id, new_data -> 'deleted' from public.audit_logs \
          where tenant_id = $1 and action = 'demo_data_cleared'",
    )
    .bind(tenant)
    .fetch_all(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        audit,
        vec![(
            Some(admin.id),
            "tenant".to_string(),
            Some(tenant),
            out["cleared"].clone()
        )]
    );

    // and it can be loaded again
    let (status, out) = w.load(&admin.token).await;
    assert_eq!(
        (status, &out["seed_status"]),
        (StatusCode::OK, &json!("complete")),
        "{out}"
    );
    w.clean().await;
}

#[tokio::test]
async fn a_second_load_is_refused_and_changes_nothing() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    let (status, out) = w.load(&admin.token).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let before = (w.demo_rows(tenant).await, w.settings(tenant).await);

    let (status, out) = w.load(&admin.token).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        out,
        json!({ "success": false, "demo_seeded": false, "reason": "already_loaded",
                "error": "This workspace already has demo data. Clear it first, then load it again." })
    );
    assert_eq!((w.demo_rows(tenant).await, w.settings(tenant).await), before);

    // any demo row in a table the seed writes is enough (here: one demo product, nothing recorded)
    let (other, other_admin) = w.organisation().await;
    sqlx::query("insert into public.products (tenant_id, name, is_demo_data) values ($1, 'Left over', true)")
        .bind(other)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w.load(&other_admin.token).await;
    assert_eq!(
        (status, &out["reason"]),
        (StatusCode::CONFLICT, &json!("already_loaded"))
    );
    assert_eq!(w.demo_rows(other).await, BTreeMap::from([("products".to_string(), 1)]));
    // a demo worker alone, and a demo row in a flagged table the seed does not write (a pay run), are enough too:
    // whatever "Clear demo data" would remove
    for (table, insert) in [
        (
            "employees",
            "insert into public.employees (tenant_id, full_name, is_demo_data) values ($1, 'Left over', true)",
        ),
        (
            "payroll_runs",
            "insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, is_demo_data) \
             values ($1, 'DEMO-LEFT-OVER', current_date - 14, current_date, true)",
        ),
    ] {
        let (lone, lone_admin) = w.organisation().await;
        sqlx::query(insert).bind(lone).execute(&w.admin).await.unwrap();
        let (status, out) = w.load(&lone_admin.token).await;
        assert_eq!(
            (status, &out["reason"]),
            (StatusCode::CONFLICT, &json!("already_loaded")),
            "{table}: {out}"
        );
        assert_eq!(w.demo_rows(lone).await, BTreeMap::from([(table.to_string(), 1)]));
    }

    // and so is a recorded complete load with no rows (they were removed by hand); a recorded failure is not
    let (third, third_admin) = w.organisation().await;
    w.set_settings(third, json!({ "demo_seed": { "status": "complete" } }))
        .await;
    let (status, out) = w.load(&third_admin.token).await;
    assert_eq!(
        (status, &out["reason"]),
        (StatusCode::CONFLICT, &json!("already_loaded"))
    );
    assert!(w.demo_rows(third).await.is_empty());
    w.set_settings(
        third,
        json!({ "demo_seed": { "status": "failed", "message": "earlier" } }),
    )
    .await;
    let (status, out) = w.load(&third_admin.token).await;
    assert_eq!(
        (status, &out["seed_status"]),
        (StatusCode::OK, &json!("complete")),
        "{out}"
    );
    w.clean().await;
}

#[tokio::test]
async fn a_failure_part_way_leaves_nothing() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    w.set_settings(tenant, json!({ "keep": "me" })).await;
    // invoices come late in the seed: partners, participants, workers, shifts and the rest are written before
    let refusal = w.refuse("invoices", "tenant_id", tenant).await;
    let (status, out) = w.load(&admin.token).await;
    w.drop_refusal("invoices", &refusal).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(
        out,
        json!({
            "success": false,
            "demo_seeded": false,
            "seed_status": "failed",
            "error": "The sample data couldn't be loaded: invoices (refused by a data rule)",
            "seed_failed": { "invoices": "refused by a data rule" },
            "inserted": {},
        })
    );
    assert!(!out.to_string().contains("internal detail"), "no database words");
    assert!(w.demo_rows(tenant).await.is_empty(), "{:?}", w.demo_rows(tenant).await);
    // the failure is recorded for the demo banner, beside the other settings
    let settings = w.settings(tenant).await;
    assert_eq!(settings["keep"], "me");
    assert_eq!(
        (
            &settings["demo_seed"]["status"],
            &settings["demo_seed"]["message"],
            &settings["demo_seed"]["inserted"]
        ),
        (&json!("failed"), &out["error"], &json!({}))
    );
    assert!(!settings.to_string().contains("internal detail"));

    // a time zone Postgres does not know stops it before anything is written
    sqlx::query("update public.tenants set timezone = 'Nowhere/Atlantis' where id = $1")
        .bind(tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w.load(&admin.token).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(
        (&out["error"], &out["seed_failed"]),
        (
            &json!("The sample data couldn't be loaded: seeding stopped (the database refused it)"),
            &json!({ "_seed": "the database refused it" })
        )
    );
    assert!(w.demo_rows(tenant).await.is_empty());

    // once the cause is gone, a load works: a recorded failure does not block it
    sqlx::query("update public.tenants set timezone = 'Australia/Sydney' where id = $1")
        .bind(tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w.load(&admin.token).await;
    assert_eq!((status, &out["inserted"]), (StatusCode::OK, &full_set()), "{out}");
    assert_eq!(w.settings(tenant).await["demo_seed"]["status"], "complete");
    w.clean().await;
}

#[tokio::test]
async fn a_failure_outside_the_seed_is_undone_and_said_plainly() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    w.set_settings(tenant, json!({ "keep": "me" })).await;
    // the whole set is written, then recording it as complete is refused (as a lock timeout or a guard would)
    let refusal = w
        .trigger(
            "tenant_settings",
            "before insert or update",
            &format!(
                "if new.tenant_id = '{tenant}' and new.settings -> 'demo_seed' ->> 'status' = 'complete' then \
                   raise exception 'internal detail {{name}}'; end if; return new;"
            ),
        )
        .await;
    let (status, out) = w.load(&admin.token).await;
    w.drop_refusal("tenant_settings", &refusal).await;
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(
        out,
        json!({
            "success": false,
            "demo_seeded": false,
            "seed_status": "failed",
            "error": "The sample data couldn't be loaded: seeding stopped (refused by a data rule)",
            "seed_failed": { "_seed": "refused by a data rule" },
            "inserted": {},
        })
    );
    assert!(!out.to_string().contains("internal detail"), "no database words");
    assert!(w.demo_rows(tenant).await.is_empty(), "{:?}", w.demo_rows(tenant).await);
    // recorded as failed for the demo banner, beside the other settings
    let settings = w.settings(tenant).await;
    assert_eq!(settings["keep"], "me");
    assert_eq!(
        (
            &settings["demo_seed"]["status"],
            &settings["demo_seed"]["message"],
            &settings["demo_seed"]["failed"],
            &settings["demo_seed"]["inserted"]
        ),
        (&json!("failed"), &out["error"], &out["seed_failed"], &json!({}))
    );

    // and once the cause is gone it loads
    let (status, out) = w.load(&admin.token).await;
    assert_eq!(
        (status, &out["seed_status"]),
        (StatusCode::OK, &json!("complete")),
        "{out}"
    );
    w.clean().await;
}

#[tokio::test]
async fn one_load_at_a_time() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    // another load holds the organisation's seed lock
    let mut other = w.admin.acquire().await.unwrap();
    sqlx::query("select pg_advisory_lock(hashtextextended('demo-seed:' || $1::text, 0))")
        .bind(tenant)
        .execute(&mut *other)
        .await
        .unwrap();
    let (status, out) = w.load(&admin.token).await;
    sqlx::query("select pg_advisory_unlock(hashtextextended('demo-seed:' || $1::text, 0))")
        .bind(tenant)
        .execute(&mut *other)
        .await
        .unwrap();
    drop(other);
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(
        out,
        json!({ "success": false, "demo_seeded": false, "reason": "already_running",
                "error": "Demo data is already being loaded into this workspace. Wait a moment, then reload the page." })
    );
    assert!(w.demo_rows(tenant).await.is_empty());
    assert_eq!(w.settings(tenant).await, Value::Null, "nothing recorded");

    // two at once: one loads, the other is refused, and the set is there once
    let (a, b) = tokio::join!(w.load(&admin.token), w.load(&admin.token));
    let mut statuses = [a.0, b.0];
    statuses.sort();
    assert_eq!(statuses, [StatusCode::OK, StatusCode::CONFLICT], "{} {}", a.1, b.1);
    assert_eq!(w.demo_rows(tenant).await["clients"], 6);
    w.clean().await;
}

#[tokio::test]
async fn dates_and_times_are_the_organisations() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    // far from Sydney, so its date is often another one
    sqlx::query("update public.tenants set timezone = 'Pacific/Honolulu' where id = $1")
        .bind(tenant)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, out) = w.load(&admin.token).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let (first_shift, today_shifts, at_rostered, consents_at_nine, overdue_yesterday): (bool, i64, i64, bool, bool) =
        sqlx::query_as(
            "with z as (select (now() at time zone 'Pacific/Honolulu')::date as today) \
             select (select min(shift_date) from public.client_shifts where tenant_id = $1) = z.today - 7, \
                    (select count(*) from public.client_shifts where tenant_id = $1 and shift_date = z.today), \
                    (select count(*) from public.client_attendance a join public.client_shifts s on s.id = a.shift_id \
                      where a.tenant_id = $1 \
                        and a.check_in = (s.shift_date + s.start_time) at time zone 'Pacific/Honolulu' \
                        and a.check_out = (s.shift_date + s.end_time) at time zone 'Pacific/Honolulu'), \
                    (select bool_and(granted_at = ((z.today - 30) + time '09:00') at time zone 'Pacific/Honolulu') \
                       from public.client_consents where tenant_id = $1), \
                    (select due_date = z.today - 1 from public.invoices where tenant_id = $1 and status = 'overdue') \
               from z",
        )
        .bind(tenant)
        .fetch_one(&w.admin)
        .await
        .unwrap();
    assert!(first_shift, "a week before the organisation's today");
    assert_eq!(today_shifts, 2);
    assert_eq!(
        at_rostered, 4,
        "attendance at the rostered instants, in the organisation's zone"
    );
    assert!(consents_at_nine && overdue_yesterday);
    w.clean().await;
}

#[tokio::test]
async fn load_is_closed_in_production_unless_allowed() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    let mut config = config();
    config.environment = "production".into();
    let production = state_with(config, 2).await;

    for body in [json!({}), json!({ "action": "load" }), json!(null)] {
        for token in [None, Some(admin.token.as_str())] {
            let (status, out) = call(&production, "POST", URI, token, Some(body.clone())).await;
            assert_eq!(
                (status, &out),
                (StatusCode::NOT_FOUND, &json!({ "error": "not_found" })),
                "{body}"
            );
        }
    }
    // no body at all is a load too
    let (status, _) = call(&production, "POST", URI, Some(&admin.token), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(w.demo_rows(tenant).await.is_empty());

    // clearing is offered everywhere
    let (status, out) = call(
        &production,
        "POST",
        URI,
        Some(&admin.token),
        Some(json!({ "action": "clear" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["success"], true);

    // an unknown action is refused before anything else, wherever
    for body in [
        json!({ "action": "reset" }),
        json!({ "action": null }),
        json!({ "action": ["clear"] }),
    ] {
        let (status, out) = call(&production, "POST", URI, None, Some(body.clone())).await;
        assert_eq!(
            (status, &out),
            (StatusCode::BAD_REQUEST, &json!({ "error": "invalid_action" })),
            "{body}"
        );
    }

    // opened explicitly for a controlled production demo organisation
    let mut config = common::config();
    config.environment = "production".into();
    config.allow_demo_seed = true;
    let allowed = state_with(config, 2).await;
    let (status, out) = call(&allowed, "POST", URI, Some(&admin.token), Some(json!({}))).await;
    assert_eq!(
        (status, &out["seed_status"]),
        (StatusCode::OK, &json!("complete")),
        "{out}"
    );
    w.clean().await;
}

#[tokio::test]
async fn who_may_load_or_clear() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;

    for action in ["load", "clear"] {
        let body = json!({ "action": action });
        // not signed in, or only the public key
        for token in [None, Some(ANON_KEY)] {
            let (status, out) = w.ask(token, body.clone()).await;
            assert_eq!(
                (status, &out),
                (StatusCode::UNAUTHORIZED, &json!({ "error": "Unauthorized" })),
                "{action}"
            );
        }
        // staff who are not administrators, and members with no role
        for roles in [&["manager"][..], &["employee"][..], &[][..]] {
            let member = w.member(Some(tenant), roles).await;
            let (status, out) = w.ask(Some(&member.token), body.clone()).await;
            assert_eq!(
                (status, &out),
                (StatusCode::FORBIDDEN, &json!({ "error": "forbidden" })),
                "{action} {roles:?}"
            );
        }
        // an administrator with no organisation
        let homeless = w.member(None, &["company_admin"]).await;
        let (status, out) = w.ask(Some(&homeless.token), body.clone()).await;
        assert_eq!(
            (status, &out),
            (StatusCode::BAD_REQUEST, &json!({ "error": "No tenant" })),
            "{action}"
        );
    }
    // a session that has ended
    let ended = w.member(Some(tenant), &["company_admin"]).await;
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(ended.session)
        .execute(&w.admin)
        .await
        .unwrap();
    let (status, _) = w.load(&ended.token).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(w.demo_rows(tenant).await.is_empty(), "no refusal wrote anything");

    // an oversized request
    let (status, out) = w
        .ask(Some(&admin.token), json!({ "action": "load", "pad": "x".repeat(5000) }))
        .await;
    assert_eq!(
        (status, &out["error"]),
        (StatusCode::PAYLOAD_TOO_LARGE, &json!("payload_too_large"))
    );
    // POST only
    for (method, body) in [
        ("GET", None),
        ("PUT", Some(json!({ "action": "clear" }))),
        ("DELETE", None),
    ] {
        let (status, _) = call(&w.state, method, URI, Some(&admin.token), body).await;
        assert_eq!(status, StatusCode::METHOD_NOT_ALLOWED, "{method}");
    }

    // a platform administrator works on their own organisation
    let (platform_tenant, _) = w.organisation().await;
    let platform = w.member(Some(platform_tenant), &["platform_admin"]).await;
    let (status, out) = w.load(&platform.token).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(w.demo_rows(platform_tenant).await["clients"], 6);
    assert!(w.demo_rows(tenant).await.is_empty(), "and only that one");
    let (status, out) = w.clear(&platform.token).await;
    assert_eq!((status, &out["success"]), (StatusCode::OK, &json!(true)), "{out}");
    assert!(w.demo_rows(platform_tenant).await.is_empty());

    // the organisation is always the caller's own: one named in the request is not touched
    let (other, other_admin) = w.organisation().await;
    let (status, _) = w.load(&other_admin.token).await;
    assert_eq!(status, StatusCode::OK);
    let other_rows = w.demo_rows(other).await;
    for action in ["load", "clear"] {
        let (status, out) = w
            .ask(Some(&admin.token), json!({ "action": action, "tenant_id": other }))
            .await;
        assert_eq!(
            (status, &out["success"]),
            (StatusCode::OK, &json!(true)),
            "{action}: {out}"
        );
        assert_eq!(w.demo_rows(other).await, other_rows, "{action}");
        let own = w.demo_rows(tenant).await.get("clients").copied();
        assert_eq!(own, (action == "load").then_some(6), "{action}: the caller's own");
    }
    w.clean().await;
}

#[tokio::test]
async fn a_refused_clear_says_why_and_removes_nothing() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    let (status, _) = w.load(&admin.token).await;
    assert_eq!(status, StatusCode::OK);
    // a real shift for a demo participant
    let client: Uuid = sqlx::query_scalar(
        "select id from public.clients where tenant_id = $1 and is_demo_data and name = 'Daniel Kowalski'",
    )
    .bind(tenant)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    let real: Uuid = sqlx::query_scalar(
        "insert into public.client_shifts (tenant_id, client_id, title, shift_date, start_time, end_time, status) \
         values ($1, $2, 'Real visit', current_date + 30, '10:00', '11:00', 'draft') returning id",
    )
    .bind(tenant)
    .bind(client)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    let before = w.demo_rows(tenant).await;
    let (status, out) = w.clear(&admin.token).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(out["success"], false);
    assert_eq!(out["reason"], "real_records_linked");
    assert_eq!(
        out["error"],
        "Demo data wasn't cleared: 1 shifts not tagged DEMO is linked to demo clients. Real records are never removed \
         with the demo data: delete them or move them off the demo records, then clear again. Nothing was removed."
    );
    assert_eq!(
        out["links"],
        json!([{ "table": "client_shifts", "column": "client_id", "references": "clients", "rows": 1 }])
    );
    assert_eq!((&out["step"], &out["left"]), (&Value::Null, &json!({})));
    assert_eq!(w.demo_rows(tenant).await, before, "nothing was removed");
    sqlx::query("delete from public.client_shifts where id = $1")
        .bind(real)
        .execute(&w.admin)
        .await
        .unwrap();

    // a delete is refused part way (as a guard would): the step and a plain reason, nothing removed
    let refusal = w
        .trigger(
            "knowledge_articles",
            "before delete",
            &format!(
                "if old.tenant_id = '{tenant}' then raise exception 'internal detail {{name}}'; end if; return old;"
            ),
        )
        .await;
    let (status, out) = w.clear(&admin.token).await;
    w.drop_refusal("knowledge_articles", &refusal).await;
    assert_eq!(
        (status, &out),
        (
            StatusCode::CONFLICT,
            &json!({
                "success": false,
                "error": "Demo data wasn't cleared: removing knowledge articles was refused (refused by a data rule). Nothing was removed.",
                "reason": "delete_refused",
                "links": [],
                "step": "knowledge_articles",
                "left": {},
            })
        )
    );
    assert_eq!(w.demo_rows(tenant).await, before, "nothing was removed");

    // the clear itself fails (an assertion, which clear_demo_data does not catch, as it does not catch a statement
    // timeout): said plainly, without the database's words, and nothing removed
    let failure = w
        .trigger(
            "knowledge_articles",
            "before delete",
            &format!("assert old.tenant_id <> '{tenant}', 'internal detail {{name}}'; return old;"),
        )
        .await;
    let (status, out) = w.clear(&admin.token).await;
    w.drop_refusal("knowledge_articles", &failure).await;
    assert_eq!(
        (status, &out),
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            &json!({ "success": false, "error": "Demo data couldn't be cleared: the request failed on the server." })
        )
    );
    assert_eq!(w.demo_rows(tenant).await, before, "nothing was removed");
    w.clean().await;
}

/// What the regulator path did for an organisation: regulator notifications filed, incidents routed or given a
/// clock, and "Reportable incident" alerts sent.
async fn reported(admin: &PgPool, tenant: Uuid) -> (i64, i64, i64) {
    sqlx::query_as(
        "select (select count(*) from public.regulatory_notifications where tenant_id = $1), \
                (select count(*) from public.incidents where tenant_id = $1 \
                    and (triage_status <> 'not_required' or notification_due_at is not null)), \
                (select count(*) from public.notifications where tenant_id = $1 and title like 'Reportable incident%')",
    )
    .bind(tenant)
    .fetch_one(admin)
    .await
    .unwrap()
}

/// Migration 20261217120000: a demo incident is never reported to a regulator, whether the organisation has one care
/// programme switched on (every free-plan onboarding) or none, while a real incident still is. Before it, the sample
/// "behaviour" incident (high severity) had a pending reportable-incident notification filed and the managers
/// alerted, and because that notification is kept for its retention period every later clear was refused.
#[tokio::test]
async fn a_demo_incident_is_never_reported_to_a_regulator() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    sqlx::query(
        "insert into public.tenant_capabilities (tenant_id, capability, enabled, enabled_at) values ($1, 'care.ndis', true, now())",
    )
    .bind(tenant)
    .execute(&w.admin)
    .await
    .unwrap();
    // and one with no care programme, where a reportable incident would need triage
    let (bare, bare_admin) = w.organisation().await;
    for (t, a) in [(tenant, &admin), (bare, &bare_admin)] {
        let (status, out) = w.load(&a.token).await;
        assert_eq!(status, StatusCode::OK, "{out}");
        assert_eq!(reported(&w.admin, t).await, (0, 0, 0));
    }
    // a change that runs the routing again does not route a demo incident either
    sqlx::query(
        "update public.incidents set severity = 'critical' where tenant_id = $1 and is_demo_data and incident_type = 'behaviour'",
    )
    .bind(tenant)
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(reported(&w.admin, tenant).await, (0, 0, 0));

    // which is safe only because a signed-in user cannot make an incident a demo one
    let demo_client: Uuid =
        sqlx::query_scalar("select id from public.clients where tenant_id = $1 and is_demo_data limit 1")
            .bind(tenant)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    let mut tx = w.admin.begin().await.unwrap();
    sqlx::query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true), \
                set_config('role', 'authenticated', true)",
    )
    .bind(json!({ "sub": admin.id, "role": "authenticated" }).to_string())
    .bind(admin.id.to_string())
    .execute(&mut *tx)
    .await
    .unwrap();
    let refused = sqlx::query(
        "insert into public.incidents (tenant_id, client_id, incident_type, description, severity, status, is_demo_data) \
         values ($1, $2, 'behaviour', 'Hidden from the regulator', 'high', 'open', true)",
    )
    .bind(tenant)
    .bind(demo_client)
    .execute(&mut *tx)
    .await
    .unwrap_err();
    let refused = refused.as_database_error().unwrap();
    assert_eq!(refused.code().as_deref(), Some("42501"));
    assert!(
        refused.message().contains("only the demo workspace seed"),
        "{}",
        refused.message()
    );
    drop(tx);

    // a real incident is reported as before
    let client: Uuid =
        sqlx::query_scalar("insert into public.clients (tenant_id, name) values ($1, 'Real Participant') returning id")
            .bind(tenant)
            .fetch_one(&w.admin)
            .await
            .unwrap();
    sqlx::query(
        "insert into public.incidents (tenant_id, client_id, incident_type, description, severity, status) \
         values ($1, $2, 'behaviour', 'A real incident', 'high', 'open')",
    )
    .bind(tenant)
    .bind(client)
    .execute(&w.admin)
    .await
    .unwrap();
    let filed: Vec<(String, String, bool)> = sqlx::query_as(
        "select r.regulator, r.status, i.is_demo_data from public.regulatory_notifications r \
           join public.incidents i on i.id = r.incident_id where r.tenant_id = $1",
    )
    .bind(tenant)
    .fetch_all(&w.admin)
    .await
    .unwrap();
    assert_eq!(filed, vec![("ndis_commission".into(), "pending".into(), false)]);
    assert_eq!(
        reported(&w.admin, tenant).await,
        (1, 1, 1),
        "routed, with its clock, and the administrator told"
    );

    // and "Clear demo data" works, leaving the real incident and its notification
    for (t, a) in [(tenant, &admin), (bare, &bare_admin)] {
        let (status, out) = w.clear(&a.token).await;
        assert_eq!((status, &out["success"]), (StatusCode::OK, &json!(true)), "{out}");
        assert_eq!(out["cleared"]["incidents"], 4);
        assert!(w.demo_rows(t).await.is_empty());
    }
    assert_eq!(reported(&w.admin, tenant).await, (1, 1, 1));
    remove_real_incidents(&w.admin, tenant).await;
    w.clean().await;
}

#[tokio::test]
async fn nothing_is_loaded_or_cleared_once_the_subscription_has_ended() {
    let w = world().await;
    let (tenant, admin) = w.organisation().await;
    let (status, out) = w.load(&admin.token).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    let loaded = w.demo_rows(tenant).await;
    // read-only, then closed: the edge function's answer, and the demo rows stay as they were
    for closed in [false, true] {
        assert_eq!(lapse(&w.admin, tenant, closed).await, if closed { "closed" } else { "read_only" });
        for action in ["clear", "load"] {
            let (status, out) = w.ask(Some(&admin.token), json!({ "action": action })).await;
            assert_eq!((status, out), (StatusCode::FORBIDDEN, read_only_refusal()), "{action}, closed: {closed}");
        }
        assert_eq!(w.demo_rows(tenant).await, loaded);
    }
    // renewed: cleared again
    assert_eq!(renew(&w.admin, tenant).await, "open");
    let (status, out) = w.clear(&admin.token).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    w.clean().await;
}
