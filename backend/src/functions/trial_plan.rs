//! `trial-set-plan`: during the 30-day trial with no card, an organisation's administrator switches its plan
//! (free, starter, professional or business) and billing cycle. No Stripe call is made.
//!
//! Ported from `supabase/functions/trial-set-plan`. Same request (`{ plan_code, billing_cycle? }`) and answers:
//! `{ ok, plan, plan_code, trial_ends_at }`, or `{ error, detail? }` with the edge function's codes (the app shows
//! `detail`). It writes `tenants.plan` (the schema's plan trigger then reallocates the modules) and keeps the
//! organisation's platform billing row (`subscriptions`, `is_platform_billing`) in status `trialing` with the plan,
//! cycle and trial end, as the settings page and the expiry job read them.
//!
//! Only while `tenant_trial_status` says `trial`: an expired trial goes through checkout, and a paid subscription
//! through billing.
//!
//! Different from the edge function, on purpose:
//!
//! - One transaction: the organisation's row and its platform billing rows are locked first, then the trial is
//!   checked, then the plan and the billing row change together. The edge function changed the plan before the
//!   billing row (a failure between left them disagreeing), and two switches at once could each find no billing
//!   row and add one, leaving two.
//! - A billing row that carries a Stripe subscription is never made `trialing`: it gets the plan and cycle, and
//!   keeps its status, dates and Stripe ids as Stripe left them. Such a row is in a state that is not paid
//!   (cancelled, incomplete), since a paid one would have ended the trial; the edge function made it `trialing`
//!   with its Stripe id in place, which made the organisation read as paid, on the chosen tier, with nothing being
//!   charged. The switch itself works as before.
//! - The caller is checked before the request is read, in a transaction of its own that is closed before the read
//!   (nothing is held while the request arrives, which must be within 10 seconds: 408 `too_slow`), and checked
//!   again in the transaction that makes the change.
//! - A session that has ended is refused like no session.
//! - A database failure is not described to the caller (the edge function passed its text on in `detail`).

use super::{FnError, SMALL_RECEIVE_LIMIT, Unread, has_any_role, receive, service_transaction};
use crate::auth::SignedIn;
use crate::{AppState, auth::Caller, error::ApiError};
use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// The plan codes a trial may switch to, which are also the `tenants.plan` values. Enterprise is contact-sales.
const TRIAL_PLANS: [&str; 4] = ["free", "starter", "professional", "business"];
/// The request is two short fields.
const MAX_BODY_BYTES: usize = 16 * 1024;

fn refuse(status: StatusCode, error: &str, detail: Option<&str>) -> FnError {
    FnError::new(status, error, detail)
}

fn failed(error: &'static str) -> impl Fn(sqlx::Error) -> FnError {
    move |e| {
        tracing::error!(error = %e, step = error, "trial-set-plan failed on a database error");
        refuse(StatusCode::INTERNAL_SERVER_ERROR, error, None)
    }
}

/// A transaction as the service once the caller's session is confirmed live, and the caller's organisation, if
/// the caller is its administrator.
async fn administrator(state: &AppState, who: SignedIn) -> Result<(Transaction<'_, Postgres>, Uuid), FnError> {
    let Some(mut tx) = service_transaction(state, who).await? else {
        return Err(FnError::unauthorized());
    };
    if !has_any_role(&mut tx, who.user_id, &["company_admin", "platform_admin"]).await? {
        return Err(refuse(StatusCode::FORBIDDEN, "Admin only", None));
    }
    let (tenant,): (Option<Uuid>,) = sqlx::query_as("select public.get_user_tenant_id($1)")
        .bind(who.user_id)
        .fetch_one(&mut *tx)
        .await?;
    let Some(tenant) = tenant else {
        return Err(refuse(StatusCode::FORBIDDEN, "No tenant", None));
    };
    Ok((tx, tenant))
}

/// `POST /functions/v1/trial-set-plan`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    body: Body,
) -> Result<Json<Value>, FnError> {
    let caller = caller.map_err(|_| FnError::unauthorized())?;
    let Some(who) = caller.signed_in else {
        return Err(refuse(StatusCode::UNAUTHORIZED, "Authentication required", None));
    };
    // Who is asking, before the request is read; nothing is kept open while it arrives.
    let (check, _) = administrator(&state, who).await?;
    check.rollback().await?;

    let invalid_json = || refuse(StatusCode::BAD_REQUEST, "Invalid JSON", None);
    let body = match receive(body, MAX_BODY_BYTES, SMALL_RECEIVE_LIMIT).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => return Err(invalid_json()),
        Err(Unread::TooSlow) => {
            return Err(refuse(
                StatusCode::REQUEST_TIMEOUT,
                "too_slow",
                Some("The request took too long to arrive."),
            ));
        }
    };
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(invalid_json());
    };
    let plan_code = body.get("plan_code").and_then(Value::as_str).unwrap_or_default();
    let cycle = match body.get("billing_cycle") {
        None | Some(Value::Null) => None,
        Some(Value::String(c)) if c == "monthly" || c == "annual" => Some(c.as_str()),
        Some(_) => return Err(refuse(StatusCode::BAD_REQUEST, "invalid_billing_cycle", None)),
    };
    if !TRIAL_PLANS.contains(&plan_code) {
        return Err(refuse(
            StatusCode::BAD_REQUEST,
            "plan_not_switchable",
            Some("Enterprise is contact-sales; other codes are unknown."),
        ));
    }

    // The change, with the caller checked again in its own transaction.
    let (mut tx, tenant) = administrator(&state, who).await?;
    // Everything below happens under the organisation's lock, so two switches at once run one after the other.
    let organisation: Option<(String, Option<chrono::DateTime<chrono::Utc>>, Option<Value>)> = sqlx::query_as(
        "select plan::text, trial_ends_at, to_jsonb(trial_ends_at) from public.tenants where id = $1 for update",
    )
    .bind(tenant)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((current_plan, trial_ends_at, trial_ends_at_json)) = organisation else {
        return Err(refuse(StatusCode::FORBIDDEN, "No tenant", None));
    };
    // The organisation's platform billing rows, locked before the trial is read from them; the oldest is the one
    // kept (as the payments webhook does).
    let billing: Option<(Uuid, Option<String>, Option<String>)> = sqlx::query_as(
        "select id, stripe_subscription_id, billing_cycle from public.subscriptions \
          where tenant_id = $1 and is_platform_billing order by created_at, id for update",
    )
    .bind(tenant)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .next();
    let (trial_state,): (Option<String>,) = sqlx::query_as("select public.tenant_trial_status($1) ->> 'state'")
        .bind(tenant)
        .fetch_one(&mut *tx)
        .await?;
    if trial_state.as_deref() != Some("trial") {
        let detail = match trial_state.as_deref() {
            Some("expired") => "Your trial has ended — add payment details to change plans.",
            Some("paid") => "Plan changes on a paid subscription go through billing.",
            _ => "This workspace is not on a trial.",
        };
        let mut answer = json!({ "error": "trial_not_active", "detail": detail });
        if let Some(s) = trial_state {
            answer["state"] = json!(s);
        }
        return Err(FnError::with_body(StatusCode::CONFLICT, answer));
    }

    if current_plan != plan_code {
        sqlx::query("update public.tenants set plan = $2::text::public.subscription_plan where id = $1")
            .bind(tenant)
            .bind(plan_code)
            .execute(&mut *tx)
            .await
            .map_err(failed("plan_update_failed"))?;
    }
    let stored_code = (plan_code != "free").then_some(plan_code);
    // The cycle chosen now is the one checkout bills after the trial (annual = 2 months free).
    let cycle = cycle.unwrap_or(match &billing {
        Some((_, _, Some(c))) if c == "annual" => "annual",
        _ => "monthly",
    });
    let written = match &billing {
        // A row with a Stripe subscription that is not paid (a paid one ends the trial above): the plan and cycle
        // only. Its status, dates and ids stay as Stripe left them, so it never reads as paid, and `updated_at`
        // too, since the latest Stripe row by `updated_at` is the one `tenant_trial_status` reads.
        Some((id, Some(_), _)) => {
            sqlx::query("update public.subscriptions set plan_code = $2, billing_cycle = $3 where id = $1")
                .bind(id)
                .bind(stored_code)
                .bind(cycle)
                .execute(&mut *tx)
                .await
        }
        Some((id, None, _)) => {
            sqlx::query(
                "update public.subscriptions set plan_code = $2, status = 'trialing', billing_cycle = $3, \
                        trial_ends_at = $4, updated_at = now() \
                  where id = $1",
            )
            .bind(id)
            .bind(stored_code)
            .bind(cycle)
            .bind(trial_ends_at)
            .execute(&mut *tx)
            .await
        }
        None => {
            sqlx::query(
                "insert into public.subscriptions \
                   (tenant_id, is_platform_billing, plan_code, status, billing_cycle, trial_ends_at, updated_at) \
                 values ($1, true, $2, 'trialing', $3, $4, now())",
            )
            .bind(tenant)
            .bind(stored_code)
            .bind(cycle)
            .bind(trial_ends_at)
            .execute(&mut *tx)
            .await
        }
    };
    written.map_err(failed("subscription_update_failed"))?;
    tx.commit().await.map_err(failed("subscription_update_failed"))?;

    Ok(Json(json!({
        "ok": true,
        "plan": plan_code,
        "plan_code": stored_code,
        // as the data API wrote it
        "trial_ends_at": trial_ends_at_json.unwrap_or(Value::Null),
    })))
}
