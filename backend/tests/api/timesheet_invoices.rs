//! `public.invoice_timesheet_entries` (SEC18) with two invoicing runs at once, each as the organisation's manager
//! on a connection of its own, as two browser tabs (or a tab and the automation) would be. The function's SQL suite
//! (supabase/tests/timesheet_invoice_transaction_regression.sql) pins a single run: refusals, roles, all or nothing.

use crate::common;

use common::*;
use serde_json::{Value, json};
use sqlx::{PgPool, Postgres, Transaction};
use std::time::Duration;
use uuid::Uuid;

struct World {
    pool: PgPool,
    admin: PgPool,
    tenant: Uuid,
    manager: Uuid,
    project: Uuid,
}

async fn world() -> World {
    let state = state(3).await;
    let admin = admin().await;
    let tenant = Uuid::new_v4();
    sqlx::query("insert into public.tenants (id, name, slug) values ($1, 'Timesheet Invoice Test', $2)")
        .bind(tenant)
        .bind(format!("tsi-{tenant}"))
        .execute(&admin)
        .await
        .unwrap();
    let manager = account(&admin).await.id;
    sqlx::query("update public.profiles set tenant_id = $2 where id = $1")
        .bind(manager)
        .bind(tenant)
        .execute(&admin)
        .await
        .unwrap();
    sqlx::query("insert into public.user_roles (user_id, role) values ($1, 'manager'::app_role)")
        .bind(manager)
        .execute(&admin)
        .await
        .unwrap();
    let project = sqlx::query_scalar("insert into public.projects (tenant_id, name) values ($1, 'Two Runs') returning id")
        .bind(tenant)
        .fetch_one(&admin)
        .await
        .unwrap();
    World {
        pool: state.pool.clone(),
        admin,
        tenant,
        manager,
        project,
    }
}

impl World {
    /// n open billable entries of an hour each, in id order.
    async fn entries(&self, n: usize) -> Vec<Uuid> {
        let mut ids = Vec::new();
        for _ in 0..n {
            ids.push(
                sqlx::query_scalar(
                    "insert into public.timesheets (tenant_id, project_id, hours, is_billable) values ($1, $2, 1, true) returning id",
                )
                .bind(self.tenant)
                .bind(self.project)
                .fetch_one(&self.admin)
                .await
                .unwrap(),
            );
        }
        ids.sort();
        ids
    }

    /// A transaction as the manager, as the data API runs a request, and its connection's process id.
    async fn as_manager(&self) -> (Transaction<'static, Postgres>, i32) {
        let mut tx = self.pool.begin().await.unwrap();
        sqlx::query("set local role authenticated").execute(&mut *tx).await.unwrap();
        sqlx::query("select set_config('request.jwt.claims', $1, true)")
            .bind(json!({ "sub": self.manager, "role": "authenticated" }).to_string())
            .execute(&mut *tx)
            .await
            .unwrap();
        let pid = sqlx::query_scalar("select pg_backend_pid()").fetch_one(&mut *tx).await.unwrap();
        (tx, pid)
    }

    /// Waits until the connection is waiting for a lock another transaction holds.
    async fn waits_for_a_lock(&self, pid: i32) {
        for _ in 0..400 {
            let waiting: bool = sqlx::query_scalar(
                "select exists (select 1 from pg_stat_activity where pid = $1 and wait_event_type = 'Lock')",
            )
            .bind(pid)
            .fetch_one(&self.admin)
            .await
            .unwrap();
            if waiting {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("the second run never waited for the first");
    }

    /// The organisation's live invoices: number, total and the entry each is keyed to.
    async fn invoices(&self) -> Vec<(String, f64, Uuid)> {
        sqlx::query_as(
            "select invoice_number, total::float8, source_id from public.invoices \
              where tenant_id = $1 and deleted_at is null order by invoice_number",
        )
        .bind(self.tenant)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }

    /// Whether each entry is marked invoiced, in id order.
    async fn invoiced(&self, ids: &[Uuid]) -> Vec<bool> {
        sqlx::query_scalar("select invoiced from public.timesheets where id = any($1) order by id")
            .bind(ids.to_vec())
            .fetch_all(&self.admin)
            .await
            .unwrap()
    }
}

async fn invoice(tx: &mut Transaction<'static, Postgres>, ids: &[Uuid]) -> Result<Value, String> {
    sqlx::query_scalar::<_, Value>("select public.invoice_timesheet_entries($1, 80)")
        .bind(ids.to_vec())
        .fetch_one(&mut **tx)
        .await
        .map_err(|e| e.to_string())
}

#[tokio::test]
async fn a_second_run_with_any_of_the_same_entries_waits_for_the_first_and_is_then_refused() {
    let w = world().await;
    let e = w.entries(3).await;

    let (mut first, _) = w.as_manager().await;
    let billed = invoice(&mut first, &[e[0], e[1]]).await.unwrap();
    assert_eq!(billed["created"].as_array().map(Vec::len), Some(1), "{billed}");

    // the second run is given one of the first's entries (and one of its own, listed first) before the first commits
    let (mut second, pid) = w.as_manager().await;
    let ids = vec![e[2], e[1]];
    let second = tokio::spawn(async move {
        let result = invoice(&mut second, &ids).await;
        second.rollback().await.unwrap();
        result
    });
    w.waits_for_a_lock(pid).await;
    first.commit().await.unwrap();

    let error = second.await.unwrap().expect_err("the second run billed an entry the first had billed");
    assert!(error.contains("already invoiced"), "{error}");
    // one invoice, for the first run's entries; the second run's own entry is left open, not billed alone
    assert_eq!(w.invoices().await, vec![("TS-0001".to_owned(), 160.0, e[0])]);
    assert_eq!(w.invoiced(&e).await, vec![true, true, false]);
}

#[tokio::test]
async fn two_runs_at_once_with_different_entries_each_bill_their_own_once() {
    let w = world().await;
    let e = w.entries(3).await;

    let (mut first, _) = w.as_manager().await;
    invoice(&mut first, &[e[0], e[2]]).await.unwrap();

    // the second run waits for the organisation's invoice number, which the first holds until it commits
    let (mut second, pid) = w.as_manager().await;
    let ids = vec![e[1]];
    let second = tokio::spawn(async move {
        let result = invoice(&mut second, &ids).await;
        if result.is_ok() {
            second.commit().await.unwrap();
        }
        result
    });
    w.waits_for_a_lock(pid).await;
    first.commit().await.unwrap();

    let billed = second.await.unwrap().expect("the second run, with entries of its own, was refused");
    assert_eq!(billed["created"][0]["invoice_number"], "TS-0002", "{billed}");
    assert_eq!(
        w.invoices().await,
        vec![("TS-0001".to_owned(), 160.0, e[0]), ("TS-0002".to_owned(), 80.0, e[1])]
    );
    assert_eq!(w.invoiced(&e).await, vec![true, true, true]);
}
