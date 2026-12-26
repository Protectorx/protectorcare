//! `auto-reorder`: draft purchase orders for products at or below their reorder minimum.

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

impl World {
    async fn tenant(&self) -> Uuid {
        let tenant = Uuid::new_v4();
        // Enterprise: stock and purchase orders need the inventory and purchase modules (SEC6), which the plan switches on
        sqlx::query("insert into public.tenants (id, name, slug, plan) values ($1, 'Stock Test', $2, 'enterprise')")
            .bind(tenant)
            .bind(format!("reorder-{tenant}"))
            .execute(&self.admin)
            .await
            .unwrap();
        tenant
    }

    async fn member(&self, tenant: Option<Uuid>, roles: &[&str]) -> (String, Uuid) {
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
        (sign(&claims(account.id, session), SECRET), session)
    }

    async fn product(&self, tenant: Uuid, name: &str, stock: i32, cost: f64) -> Uuid {
        sqlx::query_scalar(
            "insert into public.products (tenant_id, name, stock_qty, cost) values ($1, $2, $3, $4::numeric) returning id",
        )
        .bind(tenant)
        .bind(name)
        .bind(stock)
        .bind(cost)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    async fn vendor(&self, tenant: Uuid) -> Uuid {
        sqlx::query_scalar("insert into public.partners (tenant_id, name) values ($1, 'Supplies Co') returning id")
            .bind(tenant)
            .fetch_one(&self.admin)
            .await
            .unwrap()
    }

    async fn rule(&self, tenant: Uuid, product: Uuid, min: i32, qty: i32, vendor: Option<Uuid>, active: bool) -> Uuid {
        sqlx::query_scalar(
            "insert into public.reorder_rules (tenant_id, product_id, min_qty, reorder_qty, vendor_id, is_active) \
             values ($1, $2, $3, $4, $5, $6) returning id",
        )
        .bind(tenant)
        .bind(product)
        .bind(min)
        .bind(qty)
        .bind(vendor)
        .bind(active)
        .fetch_one(&self.admin)
        .await
        .unwrap()
    }

    async fn run(&self, token: Option<&str>) -> (StatusCode, Value) {
        call(
            &self.state,
            "POST",
            "/functions/v1/auto-reorder",
            token,
            Some(json!({})),
        )
        .await
    }

    /// The organisation's orders: number, vendor, status, total, and its one line (product, quantity, price).
    async fn orders(&self, tenant: Uuid) -> Vec<(String, Option<Uuid>, String, f64, Uuid, i32, f64)> {
        sqlx::query_as(
            "select o.order_number, o.partner_id, o.status::text, o.total::float8, i.product_id, i.quantity, i.unit_price::float8 \
               from public.purchase_orders o join public.purchase_order_items i on i.order_id = o.id \
              where o.tenant_id = $1 order by o.order_number",
        )
        .bind(tenant)
        .fetch_all(&self.admin)
        .await
        .unwrap()
    }
}

#[tokio::test]
async fn products_at_their_minimum_get_a_draft_order_once() {
    let w = world().await;
    let tenant = w.tenant().await;
    let vendor = w.vendor(tenant).await;
    let gloves = w.product(tenant, "Gloves", 5, 12.5).await;
    let masks = w.product(tenant, "Masks", 10, 3.2).await;
    let wipes = w.product(tenant, "Wipes", 50, 1.0).await;
    let gloves_rule = w.rule(tenant, gloves, 5, 20, Some(vendor), true).await;
    w.rule(tenant, masks, 10, 100, None, true).await;
    w.rule(tenant, wipes, 10, 30, None, true).await; // well stocked
    let (token, _) = w.member(Some(tenant), &["manager"]).await;

    let (status, out) = w.run(Some(&token)).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({ "success": true, "pos_created": 2, "details": ["PO-AUTO-0001", "PO-AUTO-0002"], "failed": 0 })
    );
    assert_eq!(
        w.orders(tenant).await,
        vec![
            (
                "PO-AUTO-0001".into(),
                Some(vendor),
                "draft".into(),
                250.0,
                gloves,
                20,
                12.5
            ),
            ("PO-AUTO-0002".into(), None, "draft".into(), 320.0, masks, 100, 3.2),
        ]
    );
    let (notes, triggered): (Vec<String>, bool) = sqlx::query_as(
        "select array_agg(o.notes order by o.order_number), \
                (select last_triggered_at is not null from public.reorder_rules where id = $2) \
           from public.purchase_orders o where o.tenant_id = $1",
    )
    .bind(tenant)
    .bind(gloves_rule)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(notes[0], "Auto-generated: Gloves stock (5) below minimum (5)");
    assert!(triggered);
    let (summary,): (String,) = sqlx::query_as(
        "select summary from public.activities where tenant_id = $1 and entity_type = 'purchase_order' order by created_at limit 1",
    )
    .bind(tenant)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert!(summary.starts_with("Auto-reorder: PO PO-AUTO-000"), "{summary}");

    // again: their orders are still open
    let (_, out) = w.run(Some(&token)).await;
    assert_eq!(out["pos_created"], 0);
    // once the gloves have arrived, and the masks order was deleted, both are ordered again, numbered on
    sqlx::query(
        "update public.purchase_orders set status = 'received' where tenant_id = $1 and order_number = 'PO-AUTO-0001'",
    )
    .bind(tenant)
    .execute(&w.admin)
    .await
    .unwrap();
    sqlx::query(
        "update public.purchase_orders set deleted_at = now() where tenant_id = $1 and order_number = 'PO-AUTO-0002'",
    )
    .bind(tenant)
    .execute(&w.admin)
    .await
    .unwrap();
    let (_, out) = w.run(Some(&token)).await;
    assert_eq!(out["details"], json!(["PO-AUTO-0003", "PO-AUTO-0004"]));
}

#[tokio::test]
async fn only_this_organisations_active_rules_with_its_own_products_and_vendors() {
    let w = world().await;
    let tenant = w.tenant().await;
    let other = w.tenant().await;
    let theirs = w.vendor(other).await;
    let a = w.product(tenant, "Inactive rule", 0, 1.0).await;
    let b = w.product(tenant, "Foreign vendor", 0, 1.0).await;
    let c = w.product(tenant, "Deleted product", 0, 1.0).await;
    w.rule(tenant, a, 5, 1, None, false).await;
    w.rule(tenant, b, 5, 1, Some(theirs), true).await;
    w.rule(tenant, c, 5, 1, None, true).await;
    sqlx::query("update public.products set deleted_at = now() where id = $1")
        .bind(c)
        .execute(&w.admin)
        .await
        .unwrap();
    let other_product = w.product(other, "Theirs", 0, 1.0).await;
    w.rule(other, other_product, 5, 1, None, true).await;
    // a rule that points at another organisation's product
    let foreign_product = w.product(other, "Not ours", 0, 1.0).await;
    sqlx::query("insert into public.reorder_rules (tenant_id, product_id, min_qty, reorder_qty) values ($1, $2, 5, 1)")
        .bind(tenant)
        .bind(foreign_product)
        .execute(&w.admin)
        .await
        .ok(); // the schema may refuse it outright; either way nothing is ordered
    let (token, _) = w.member(Some(tenant), &["manager"]).await;
    let (status, out) = w.run(Some(&token)).await;
    assert_eq!(
        (status, out),
        (
            StatusCode::OK,
            json!({ "success": true, "pos_created": 0, "details": [], "failed": 0 })
        )
    );
    assert!(
        w.orders(other).await.is_empty(),
        "another organisation's rules are not run"
    );
}

#[tokio::test]
async fn two_runs_at_once_order_each_product_once() {
    let w = world().await;
    let tenant = w.tenant().await;
    for n in 0..3 {
        let p = w.product(tenant, &format!("Item {n}"), 0, 2.0).await;
        w.rule(tenant, p, 1, 5, None, true).await;
    }
    let (token, _) = w.member(Some(tenant), &["company_admin"]).await;
    let (a, b) = tokio::join!(w.run(Some(&token)), w.run(Some(&token)));
    // each is either served, or told another run is under way; between them each product is ordered once
    let mut created = 0;
    for (status, out) in [&a, &b] {
        match *status {
            StatusCode::OK => created += out["pos_created"].as_i64().unwrap(),
            StatusCode::CONFLICT => assert_eq!(out["error"], "already_running"),
            other => panic!("{other}: {out}"),
        }
    }
    assert!(a.0 == StatusCode::OK || b.0 == StatusCode::OK, "{a:?} {b:?}");
    assert_eq!(created, 3);
    let numbers: Vec<String> = w.orders(tenant).await.into_iter().map(|o| o.0).collect();
    assert_eq!(numbers, ["PO-AUTO-0001", "PO-AUTO-0002", "PO-AUTO-0003"]);
}

#[tokio::test]
async fn who_may_run_it() {
    let w = world().await;
    let tenant = w.tenant().await;
    let p = w.product(tenant, "Gloves", 0, 1.0).await;
    w.rule(tenant, p, 5, 1, None, true).await;
    for token in [None, Some(ANON_KEY), Some("not-a-token")] {
        let (status, out) = w.run(token).await;
        assert_eq!(
            (status, out),
            (StatusCode::UNAUTHORIZED, json!({ "error": "Unauthorized" })),
            "{token:?}"
        );
    }
    let (token, _) = w.member(None, &["manager"]).await;
    let (status, out) = w.run(Some(&token)).await;
    assert_eq!(
        (status, out),
        (StatusCode::FORBIDDEN, json!({ "error": "Forbidden: no tenant" }))
    );
    let (token, _) = w.member(Some(tenant), &["auditor"]).await;
    let (status, out) = w.run(Some(&token)).await;
    assert_eq!(
        (status, &out["error"]),
        (StatusCode::FORBIDDEN, &json!("auditor_read_only"))
    );
    let (token, session) = w.member(Some(tenant), &["manager"]).await;
    sqlx::query("delete from auth.sessions where id = $1")
        .bind(session)
        .execute(&w.admin)
        .await
        .unwrap();
    assert_eq!(w.run(Some(&token)).await.0, StatusCode::UNAUTHORIZED, "signed out");
    assert!(
        w.orders(tenant).await.is_empty(),
        "nothing was ordered by any refused run"
    );
}

#[tokio::test]
async fn only_managers_and_administrators_may_run_it() {
    let w = world().await;
    let tenant = w.tenant().await;
    let p = w.product(tenant, "Gloves", 0, 1.0).await;
    w.rule(tenant, p, 5, 1, None, true).await;
    for roles in [&["employee"][..], &["family"], &["viewer"], &[]] {
        let (token, _) = w.member(Some(tenant), roles).await;
        let (status, out) = w.run(Some(&token)).await;
        assert_eq!(
            (status, &out["error"]),
            (StatusCode::FORBIDDEN, &json!("forbidden")),
            "{roles:?}"
        );
    }
    assert!(w.orders(tenant).await.is_empty());
}

#[tokio::test]
async fn a_run_already_under_way_is_said_so() {
    let w = world().await;
    let tenant = w.tenant().await;
    let p = w.product(tenant, "Gloves", 0, 1.0).await;
    w.rule(tenant, p, 5, 1, None, true).await;
    let (token, _) = w.member(Some(tenant), &["manager"]).await;
    // another run holds the organisation's turn
    let mut other_run = w.admin.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('auto-reorder:' || $1::text, 0))")
        .bind(tenant)
        .execute(&mut *other_run)
        .await
        .unwrap();
    let (status, out) = w.run(Some(&token)).await;
    assert_eq!(
        (status, &out["error"]),
        (StatusCode::CONFLICT, &json!("already_running"))
    );
    other_run.rollback().await.unwrap();
    let (status, out) = w.run(Some(&token)).await;
    assert_eq!((status, &out["pos_created"]), (StatusCode::OK, &json!(1)));
}

#[tokio::test]
async fn a_rule_that_cannot_be_ordered_is_counted_and_leaves_nothing() {
    let w = world().await;
    let tenant = w.tenant().await;
    let good = w.product(tenant, "Good", 0, 1.0).await;
    let bad = w.product(tenant, "Bad", 0, 1.0).await;
    let bad_rule = w.rule(tenant, bad, 5, 1, None, true).await;
    w.rule(tenant, good, 5, 1, None, true).await;
    let function = format!("refuse_{}", Uuid::new_v4().simple());
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "create function public.{function}() returns trigger language plpgsql as $$ begin \
           if new.product_id = '{bad}' then raise exception 'no line for this product'; end if; return new; end $$; \
         create trigger {function} before insert on public.purchase_order_items for each row execute function public.{function}();"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    let (token, _) = w.member(Some(tenant), &["manager"]).await;
    let (status, out) = w.run(Some(&token)).await;
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "drop trigger {function} on public.purchase_order_items; drop function public.{function}();"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!((&out["pos_created"], &out["failed"]), (&json!(1), &json!(1)));
    let orders = w.orders(tenant).await;
    assert_eq!(orders.len(), 1);
    assert_eq!(orders[0].4, good);
    let (bare, triggered, notes): (i64, bool, i64) = sqlx::query_as(
        "select (select count(*) from public.purchase_orders where tenant_id = $1), \
                (select last_triggered_at is not null from public.reorder_rules where id = $2), \
                (select count(*) from public.activities where tenant_id = $1 and entity_type = 'purchase_order')",
    )
    .bind(tenant)
    .bind(bad_rule)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        (bare, triggered, notes),
        (1, false, 1),
        "nothing of the failed rule's order is kept"
    );
}

#[tokio::test]
async fn which_orders_count_as_open_and_how_numbers_go_on() {
    let w = world().await;
    let tenant = w.tenant().await;
    let (token, _) = w.member(Some(tenant), &["company_admin"]).await;
    let manager_id: Uuid = sqlx::query_scalar(
        "select p.id from public.profiles p join public.user_roles r on r.user_id = p.id \
          where p.tenant_id = $1 and r.role = 'company_admin'",
    )
    .bind(tenant)
    .fetch_one(&w.admin)
    .await
    .unwrap();
    // one product per status of an existing order for it; and a hand-made order numbered out of sequence
    let mut expected_due = Vec::new();
    for (n, status) in ["draft", "sent", "confirmed", "received", "billed", "cancelled"]
        .iter()
        .enumerate()
    {
        let product = w.product(tenant, &format!("P{n} {status}"), 0, 1.0).await;
        w.rule(tenant, product, 1, 1, None, true).await;
        let order: Uuid = sqlx::query_scalar(
            "insert into public.purchase_orders (tenant_id, order_number, status) values ($1, $2, $3::purchase_status) returning id",
        )
        .bind(tenant)
        .bind(if n == 0 { "PO-AUTO-0041".to_string() } else { format!("HAND-{n}") })
        .bind(status)
        .fetch_one(&w.admin)
        .await
        .unwrap();
        sqlx::query("insert into public.purchase_order_items (order_id, product_id, quantity) values ($1, $2, 1)")
            .bind(order)
            .bind(product)
            .execute(&w.admin)
            .await
            .unwrap();
        if ["received", "billed", "cancelled"].contains(status) {
            expected_due.push(product);
        }
    }
    let (status, out) = w.run(Some(&token)).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(
        out["details"],
        json!(["PO-AUTO-0042", "PO-AUTO-0043", "PO-AUTO-0044"]),
        "after the highest used"
    );
    let made: Vec<(Uuid, Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
        "select i.product_id, o.created_by, a.created_by from public.purchase_orders o \
           join public.purchase_order_items i on i.order_id = o.id \
           left join public.activities a on a.entity_id = o.id and a.entity_type = 'purchase_order' \
          where o.tenant_id = $1 and o.order_number like 'PO-AUTO-004_' and o.order_number <> 'PO-AUTO-0041' \
          order by o.order_number",
    )
    .bind(tenant)
    .fetch_all(&w.admin)
    .await
    .unwrap();
    assert_eq!(made.iter().map(|m| m.0).collect::<Vec<_>>(), expected_due);
    assert!(
        made.iter().all(|m| m.1 == Some(manager_id) && m.2 == Some(manager_id)),
        "made by the caller"
    );
}

#[tokio::test]
async fn a_deleted_vendor_is_not_ordered_from() {
    let w = world().await;
    let tenant = w.tenant().await;
    let vendor = w.vendor(tenant).await;
    sqlx::query("update public.partners set deleted_at = now() where id = $1")
        .bind(vendor)
        .execute(&w.admin)
        .await
        .unwrap();
    let p = w.product(tenant, "Gloves", 0, 1.0).await;
    w.rule(tenant, p, 5, 1, Some(vendor), true).await;
    let (token, _) = w.member(Some(tenant), &["manager"]).await;
    let (status, out) = w.run(Some(&token)).await;
    assert_eq!((status, &out["pos_created"]), (StatusCode::OK, &json!(0)));
}

#[tokio::test]
async fn a_write_the_schema_refuses_ends_the_run() {
    let w = world().await;
    let tenant = w.tenant().await;
    let p = w.product(tenant, "Gloves", 0, 1.0).await;
    let q = w.product(tenant, "Masks", 0, 1.0).await;
    w.rule(tenant, p, 5, 1, None, true).await;
    w.rule(tenant, q, 5, 1, None, true).await;
    // the schema refuses this organisation's purchase orders (as a policy or a guard would)
    let function = format!("deny_{}", Uuid::new_v4().simple());
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "create function public.{function}() returns trigger language plpgsql as $$ begin \
           if new.tenant_id = '{tenant}' and new.order_number <> 'x' then \
             raise exception 'not allowed' using errcode = '42501'; end if; return new; end $$; \
         create trigger {function} before insert on public.purchase_orders for each row execute function public.{function}();"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    let (token, _) = w.member(Some(tenant), &["manager"]).await;
    let (status, out) = w.run(Some(&token)).await;
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "drop trigger {function} on public.purchase_orders; drop function public.{function}();"
    )))
    .execute(&w.admin)
    .await
    .unwrap();
    assert_eq!(
        (status, &out["error"]),
        (StatusCode::FORBIDDEN, &json!("forbidden")),
        "{out}"
    );
    assert!(w.orders(tenant).await.is_empty());
}

#[tokio::test]
async fn no_order_is_drafted_once_the_subscription_has_ended() {
    let w = world().await;
    let tenant = w.tenant().await;
    let gloves = w.product(tenant, "Gloves", 5, 12.5).await;
    w.rule(tenant, gloves, 5, 20, None, true).await;
    let (token, _) = w.member(Some(tenant), &["manager"]).await;
    for closed in [false, true] {
        assert_eq!(lapse_paid(&w.admin, tenant, closed).await, if closed { "closed" } else { "read_only" });
        let (status, out) = w.run(Some(&token)).await;
        assert_eq!((status, out), (StatusCode::FORBIDDEN, read_only_refusal()), "closed: {closed}");
    }
    assert!(w.orders(tenant).await.is_empty());
    // paid again: drafted
    assert_eq!(pay(&w.admin, tenant).await, "open");
    let (status, out) = w.run(Some(&token)).await;
    assert_eq!(status, StatusCode::OK, "{out}");
    assert_eq!(out["pos_created"], 1);
}
