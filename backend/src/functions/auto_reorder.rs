//! `auto-reorder`: draft purchase orders for every product of the caller's organisation that has fallen to its
//! reorder rule's minimum.
//!
//! Ported from `supabase/functions/auto-reorder`. Same request (`POST`, any body) and answer
//! (`{ success, pos_created, details }`, the order numbers made). For each active rule of the organisation whose
//! product's stock is at or below the minimum, and which has no order still open for that product (draft, sent
//! or confirmed): a draft order `PO-AUTO-0001`, ... for the rule's quantity at the product's cost, from the
//! rule's vendor, with a note on its activity timeline.
//!
//! Different from the edge function, on purpose:
//!
//! - Staff only: a manager or administrator of the organisation (`is_tenant_staff`). The edge function let any
//!   member run it, a family-portal login included. It runs as the caller, so the schema's policies also decide
//!   what they may read and write. An auditor is still told plainly that auditors cannot (403
//!   `auditor_read_only`), and a write the policies refuse ends the run with 403 instead of passing as "nothing
//!   due". Any other rule that could not be ordered is counted in `failed` (new in the answer).
//! - A signed-out or expired session is refused (the edge function only read the token).
//! - One run at a time per organisation (another arriving meanwhile is told so: 409 `already_running`), and each
//!   rule's order is made whole or not at all (its order, its line, its total and its note together). Two runs at
//!   once could each make an order for the same product, and a failure part-way left an order with no line or no
//!   total.
//! - The order records who made it (`created_by`).
//! - An order that was deleted does not count as open for its product. The next number follows the highest
//!   `PO-AUTO-` number already used, so a deleted order does not make a duplicate.
//! - The rule's vendor must belong to the organisation (as before) and not be deleted, and so must the product.
//! - `POST` only.
//!
//! There is no schedule: nothing in the schema runs this on a timer, and nothing in the app calls it yet. (A
//! migration re-pointed an hourly `auto-reorder-check` job made in the hosted dashboard, if one existed; it posted
//! with the service key, which names no user, so the edge function always refused it. Reordering has never run
//! on a timer.)

use super::{FnError, READ_ONLY_MESSAGE};
use crate::{AppState, auth::Caller, db, error::ApiError};
use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Value, json};
use uuid::Uuid;

fn unauthorized() -> FnError {
    FnError::new(StatusCode::UNAUTHORIZED, "Unauthorized", None)
}

fn internal(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "auto-reorder failed on a database error");
    FnError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error", None)
}

/// One rule that is due: its product, quantities, price and vendor.
struct Due {
    rule: Uuid,
    product: Uuid,
    product_name: String,
    stock: i32,
    min_qty: i32,
    reorder_qty: i32,
    vendor: Option<Uuid>,
}

/// `POST /functions/v1/auto-reorder`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
) -> Result<Json<Value>, FnError> {
    let caller = caller.map_err(|_| unauthorized())?;
    let Some(who) = caller.signed_in else {
        return Err(unauthorized());
    };
    let mut tx = db::begin(&state.pool, &caller).await.map_err(|e| match e {
        ApiError::Database(e) => internal(e),
        _ => unauthorized(),
    })?;
    let (tenant, auditor): (Option<Uuid>, bool) =
        sqlx::query_as("select public.get_user_tenant_id(auth.uid()), public.current_user_is_auditor()")
            .fetch_one(&mut *tx)
            .await
            .map_err(internal)?;
    let Some(tenant) = tenant else {
        return Err(FnError::new(StatusCode::FORBIDDEN, "Forbidden: no tenant", None));
    };
    // SEC6: no orders while the organisation's subscription has ended (read-only or closed). The writes below are
    // the caller's, so the schema's own guard would refuse them too, but part-way and as an error; this answers as
    // the edge function does, before anything is written.
    // a failed check refuses, as the edge function's does
    let (open,): (Option<bool>,) = sqlx::query_as("select public.caller_access_open()")
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            tracing::error!(error = %e, "auto-reorder: the organisation's access could not be checked");
            FnError::with_body(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "entitlement_check_failed",
                        "message": "Could not check your organisation's subscription; try again." }),
            )
        })?;
    if open != Some(true) {
        return Err(FnError::with_body(
            StatusCode::FORBIDDEN,
            json!({ "error": "organisation_read_only", "message": READ_ONLY_MESSAGE }),
        ));
    }
    let (staff,): (bool,) = sqlx::query_as("select public.is_tenant_staff(auth.uid())")
        .fetch_one(&mut *tx)
        .await
        .map_err(internal)?;
    if auditor {
        return Err(FnError::with_body(
            StatusCode::FORBIDDEN,
            json!({ "error": "auditor_read_only",
                    "message": "Tier 1 auditor access is read-only — this action cannot be performed." }),
        ));
    }
    if !staff {
        return Err(FnError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            Some("Only managers and administrators can run reorders."),
        ));
    }
    // one run at a time for an organisation: two would each see no open order and both make one
    let (ours,): (bool,) =
        sqlx::query_as("select pg_try_advisory_xact_lock(hashtextextended('auto-reorder:' || $1::text, 0))")
            .bind(tenant)
            .fetch_one(&mut *tx)
            .await
            .map_err(internal)?;
    if !ours {
        return Err(FnError::new(
            StatusCode::CONFLICT,
            "already_running",
            Some("A reorder run for this organisation is already under way."),
        ));
    }
    // rule, product, product name, stock, minimum, quantity to order, vendor
    type Row = (Uuid, Uuid, String, i32, i32, i32, Option<Uuid>);
    let due: Vec<Row> = sqlx::query_as(
        "select r.id, p.id, p.name, p.stock_qty, r.min_qty, r.reorder_qty, r.vendor_id \
           from public.reorder_rules r \
           join public.products p on p.id = r.product_id and p.tenant_id = r.tenant_id and p.deleted_at is null \
           left join public.partners v on v.id = r.vendor_id \
          where r.tenant_id = $1 and r.is_active and p.stock_qty <= r.min_qty \
            and (r.vendor_id is null or (v.tenant_id = r.tenant_id and v.deleted_at is null)) \
            and not exists (select 1 from public.purchase_orders o \
                              join public.purchase_order_items i on i.order_id = o.id \
                             where o.tenant_id = r.tenant_id and o.deleted_at is null \
                               and o.status in ('draft', 'sent', 'confirmed') and i.product_id = p.id) \
          order by r.created_at, r.id",
    )
    .bind(tenant)
    .fetch_all(&mut *tx)
    .await
    .map_err(internal)?;
    let due: Vec<Due> = due
        .into_iter()
        .map(
            |(rule, product, product_name, stock, min_qty, reorder_qty, vendor)| Due {
                rule,
                product,
                product_name,
                stock,
                min_qty,
                reorder_qty,
                vendor,
            },
        )
        .collect();

    let mut made = Vec::new();
    let mut failed = 0;
    for rule in &due {
        // each order whole or not at all; one that fails is passed over and counted
        let mut savepoint = sqlx::Acquire::begin(&mut *tx).await.map_err(internal)?;
        match order(&mut savepoint, tenant, who.user_id, rule).await {
            Ok(number) => {
                savepoint.commit().await.map_err(internal)?;
                made.push(number);
            }
            Err(e) if e.as_database_error().and_then(|d| d.code()).as_deref() == Some("42501") => {
                // the schema refuses this caller the write: nothing is kept, and they are told
                return Err(FnError::new(
                    StatusCode::FORBIDDEN,
                    "forbidden",
                    Some("Your access does not allow creating purchase orders."),
                ));
            }
            Err(e) => {
                tracing::error!(error = %e, rule = %rule.rule, "auto-reorder: no order made for this rule");
                savepoint.rollback().await.map_err(internal)?;
                failed += 1;
            }
        }
    }
    tx.commit().await.map_err(internal)?;
    Ok(Json(
        json!({ "success": true, "pos_created": made.len(), "details": made, "failed": failed }),
    ))
}

async fn order(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    tenant: Uuid,
    user: Uuid,
    rule: &Due,
) -> Result<String, sqlx::Error> {
    let (number,): (String,) = sqlx::query_as(
        "select 'PO-AUTO-' || case when length(n) < 4 then lpad(n, 4, '0') else n end \
           from (select (greatest(count(*)::numeric, \
                         coalesce(max((substring(order_number from '^PO-AUTO-([0-9]+)$'))::numeric), 0)) + 1)::text as n \
                   from public.purchase_orders where tenant_id = $1) x",
    )
    .bind(tenant)
    .fetch_one(&mut **tx)
    .await?;
    let note = format!(
        "Auto-generated: {} stock ({}) below minimum ({})",
        rule.product_name, rule.stock, rule.min_qty
    );
    let (order,): (Uuid,) = sqlx::query_as(
        "insert into public.purchase_orders (tenant_id, partner_id, order_number, status, notes, created_by) \
         values ($1, $2, $3, 'draft', $4, $5) returning id",
    )
    .bind(tenant)
    .bind(rule.vendor)
    .bind(&number)
    .bind(&note)
    .bind(user)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query(
        "with line as ( \
           insert into public.purchase_order_items (order_id, product_id, quantity, unit_price, subtotal) \
           select $1, p.id, $3, p.cost, $3 * p.cost from public.products p where p.id = $2 \
           returning subtotal) \
         update public.purchase_orders set total = (select subtotal from line) where id = $1",
    )
    .bind(order)
    .bind(rule.product)
    .bind(rule.reorder_qty)
    .execute(&mut **tx)
    .await?;
    sqlx::query("update public.reorder_rules set last_triggered_at = now() where id = $1")
        .bind(rule.rule)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "insert into public.activities (tenant_id, entity_type, entity_id, activity_type, summary, created_by) \
         values ($1, 'purchase_order', $2, 'note', $3, $4)",
    )
    .bind(tenant)
    .bind(order)
    .bind(format!(
        "Auto-reorder: PO {number} created for {} (qty: {})",
        rule.product_name, rule.reorder_qty
    ))
    .bind(user)
    .execute(&mut **tx)
    .await?;
    Ok(number)
}
