//! `family-portal-data`: what the web family portal shows a family contact about their participant.
//!
//! Ported from `supabase/functions/family-portal-data`. Same request (`{}` from a signed-in family login, or
//! `{ access_token }`, at least 10 characters) and answer:
//!
//! `{ family_user: { family_name, relationship, tenant_id, client_id, access_scope, access_decided }, kind:
//! "client", clients, shifts, schedule, care_plans, feedback }`: the participant (masked NDIS number), the last 30
//! completed visits and the next 7 days' (from today in UTC, as before) with each worker's name, the care plans'
//! dates and status (only once the participant has made their sharing choice), and the contact's own last 20
//! ratings. Only these fields: visit notes and the plans' clinical text are not sent. The contact is found as
//! `family` describes, and every read is scoped to their organisation and participant.
//!
//! Different from the edge function, on purpose:
//!
//! - A record with no participant answers 404 `Portal user has no subject` (it was 500), and `last_login` is
//!   stamped only once the record is known to have one (it was stamped first). The stamp is still best effort.
//! - Visits on the same day come in time order (the order within a day was left to the database).
//! - At most 20 loads a minute per contact (429; there was no limit, though the Admin page's security checklist
//!   says 20 a minute). The page loads once per visit, and again on returning to the tab after 30 seconds. Like
//!   any failure, a 429 makes the page forget a saved access token, so the contact opens their link again.
//! - Wrong access tokens are counted per network (`family`). Origins are the service's `ALLOWED_ORIGINS`, not any.
//!
//! Kept as it was: the participant's own row is returned whatever their sharing choice (only the care plans wait
//! for it), and consent is not looked up again on each read (a withdrawn consent takes effect when staff revoke
//! the contact). Both are the owner's to decide.

use super::FnError;
use super::family::{self, FamilyUser};
use crate::net::ClientIp;
use crate::{AppState, auth::Caller, error::ApiError};
use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// A legacy access token shorter than this is treated as none, as before.
const MIN_TOKEN_CHARS: usize = 10;
/// Loads per contact a minute.
const LOADS_PER_MINUTE: i32 = 20;

fn failed() -> FnError {
    FnError::new(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error", None)
}

/// A read that failed must never reach the portal as an empty list ("no visits", "no plans").
fn not_loaded(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "family-portal-data: read failed");
    FnError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "We couldn't load the portal right now — please try again.",
        None,
    )
}

/// `POST /functions/v1/family-portal-data`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    ip: ClientIp,
    body: Bytes,
) -> Result<Json<Value>, FnError> {
    // a body that is not JSON is read as no body, as before
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let family = family::resolve(&state, caller, &ip.bucket, body.get("access_token"), MIN_TOKEN_CHARS)
        .await
        .map_err(|e| {
            tracing::error!(error = %e, "family-portal-data: the contact could not be looked up");
            failed()
        })?;
    let (contact, mut tx) = family.contact()?;
    let Some(client) = contact.client_id else {
        // a guardian-only record has nothing to show here
        return Err(FnError::new(StatusCode::NOT_FOUND, "Portal user has no subject", None));
    };

    // Counted per contact in this transaction, so a load that fails is not counted.
    let (within,): (Option<bool>,) =
        sqlx::query_as("select public.check_rate_limit_window($1, 'family-portal-data:minute', $2, 60)")
            .bind(contact.id.to_string())
            .bind(LOADS_PER_MINUTE)
            .fetch_one(&mut *tx)
            .await
            .map_err(not_loaded)?;
    if within != Some(true) {
        return Err(FnError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many requests — please wait a minute and try again.",
            None,
        ));
    }

    stamp_last_login(&mut tx, contact.id).await.map_err(not_loaded)?;
    let answer = read(&mut tx, &contact, client).await.map_err(not_loaded)?;
    if let Err(e) = tx.commit().await {
        // everything was read; only the stamp (and this load's count) is lost
        tracing::error!(error = %e, "family-portal-data: last_login not recorded");
    }
    Ok(Json(answer))
}

/// When the contact last opened the portal. Best effort, as before: a failure is logged and the portal still loads.
async fn stamp_last_login(tx: &mut Transaction<'_, Postgres>, contact: Uuid) -> Result<(), sqlx::Error> {
    let mut savepoint = sqlx::Acquire::begin(&mut **tx).await?;
    match sqlx::query("update public.family_portal_users set last_login = now() where id = $1")
        .bind(contact)
        .execute(&mut *savepoint)
        .await
    {
        Ok(_) => savepoint.commit().await,
        Err(e) => {
            tracing::error!(error = %e, "family-portal-data: last_login not stamped");
            savepoint.rollback().await
        }
    }
}

/// Everything the portal shows, read in one statement.
async fn read(tx: &mut Transaction<'_, Postgres>, contact: &FamilyUser, client: Uuid) -> Result<Value, sqlx::Error> {
    // Attendance only: a visit's notes and compliance flag, and a care plan's notes, are not family information.
    let (clients, shifts, schedule, care_plans, feedback): (Value, Value, Value, Value, Value) = sqlx::query_as(
        "select \
           coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'segment', c.segment, \
                        'status', c.status, 'ndis_number', c.ndis_number_mask, 'date_of_birth', c.date_of_birth)) \
                       from public.clients c where c.id = $1 and c.tenant_id = $2), '[]'::jsonb), \
           coalesce((select jsonb_agg(to_jsonb(v) order by v.shift_date desc, v.start_time desc) from ( \
                       select s.id, s.shift_date, s.start_time, s.end_time, s.status, e.full_name as worker_name \
                         from public.client_shifts s left join public.employees e on e.id = s.employee_id \
                        where s.client_id = $1 and s.tenant_id = $2 and s.status = 'completed' \
                        order by s.shift_date desc, s.start_time desc limit 30) v), '[]'::jsonb), \
           coalesce((select jsonb_agg(to_jsonb(v) order by v.shift_date, v.start_time) from ( \
                       select s.id, s.shift_date, s.start_time, s.end_time, s.status, e.full_name as worker_name \
                         from public.client_shifts s left join public.employees e on e.id = s.employee_id \
                        where s.client_id = $1 and s.tenant_id = $2 and s.status in ('scheduled', 'approved') \
                          and s.shift_date >= (now() at time zone 'UTC')::date \
                          and s.shift_date <= ((now() + interval '7 days') at time zone 'UTC')::date) v), \
                    '[]'::jsonb), \
           case when $3 then coalesce((select jsonb_agg(to_jsonb(p) order by p.plan_start_date desc nulls first) from ( \
                       select cp.id, cp.plan_type, cp.status, cp.plan_start_date, cp.plan_end_date, cp.segment \
                         from public.care_plans cp where cp.client_id = $1 and cp.tenant_id = $2 \
                        order by cp.plan_start_date desc nulls first limit 5) p), '[]'::jsonb) \
                else '[]'::jsonb end, \
           coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc) from ( \
                       select f.id, f.rating, f.comments as comment, f.created_at \
                         from public.family_portal_feedback f where f.portal_user_id = $4 \
                        order by f.created_at desc limit 20) r), '[]'::jsonb)",
    )
    .bind(client)
    .bind(contact.tenant_id)
    // care information follows the participant's sharing choice: until it is made, visit times only
    .bind(contact.scope_decided)
    .bind(contact.id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(json!({
        "family_user": {
            "family_name": contact.name,
            "relationship": contact.relationship,
            "tenant_id": contact.tenant_id,
            "client_id": client,
            // 'care' (visits, notes, wellbeing) or 'full'; access_decided false: the participant has not chosen yet
            "access_scope": contact.access_scope,
            "access_decided": contact.scope_decided,
        },
        "kind": "client",
        "clients": clients,
        "shifts": shifts,
        "schedule": schedule,
        "care_plans": care_plans,
        "feedback": feedback,
    }))
}
