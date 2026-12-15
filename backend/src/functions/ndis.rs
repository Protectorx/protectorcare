//! The NDIS provider layer: `provider-portal` (what a subcontractor or referrer provider sees) and `ndis-admin`
//! (the platform's own staff managing those providers).
//!
//! Ported from `supabase/functions/provider-portal` and `supabase/functions/ndis-admin`. Same requests, same
//! answers. The `ndis` schema is not exposed to the data API; everything goes through the schema's
//! `ndis_provider_portal_data` and `ndis_admin_*` functions, which only the service may run. So each request
//! checks the caller's token and live session itself, then runs as the service.
//!
//! Different from the edge functions, on purpose:
//!
//! - `allocate` takes only a participant of the caller's own organisation, the same list `allocatable_clients`
//!   offers. The edge function allocated whatever participant id it was sent, from any organisation, which
//!   would have shown that organisation's participant to the provider.
//! - Ids that are not ids (`provider_id`, `participant_id`, `allocation_id`), a provider kind or supplier type
//!   the schema does not know, and a provider with no name are refused with 400 `invalid_request`. The edge
//!   function passed them to the database and answered 500.
//! - A participant who has been archived (`deleted_at` set) is neither listed by `allocatable_clients` nor
//!   allocated. The edge function listed and allocated them.
//! - Refusals the database makes on purpose have their own answers: a subcontractor that has not finished
//!   onboarding (or is suspended) is 409 `subcontractor_not_onboarded`, and a provider that does not exist is
//!   404 `provider_not_found`. The edge function answered 500 to both.
//! - A session that has ended is refused like no session at all (401 `unauthenticated`).
//!
//! As before, `overview`, `oversight` and `end_allocation` cover every organisation's providers and
//! allocations: they are the platform operator's own view. Only `allocate` is held to the caller's organisation.

use super::{FnError, has_any_role, service_transaction, signed_in};
use crate::{AppState, auth::Caller, error::ApiError};
use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

const PROVIDER_KINDS: [&str; 3] = ["subcontractor", "marketplace", "external"];
const SUPPLIER_TYPES: [&str; 2] = ["organisation", "sole_trader"];
/// The most participants the allocation picker lists, as before.
const ALLOCATABLE_LIMIT: i64 = 500;

fn unauthenticated() -> FnError {
    FnError::new(StatusCode::UNAUTHORIZED, "unauthenticated", None)
}

fn server_error() -> FnError {
    FnError::new(StatusCode::INTERNAL_SERVER_ERROR, "server_error", None)
}

fn invalid(detail: &str) -> FnError {
    FnError::new(StatusCode::BAD_REQUEST, "invalid_request", Some(detail))
}

/// A database failure, logged with which function it was; the caller sees only `server_error`.
fn failed(what: &'static str) -> impl FnOnce(sqlx::Error) -> FnError {
    move |e| {
        tracing::error!(error = %e, "{what} failed on a database error");
        server_error()
    }
}

/// A refusal from allocating or linking: the database's own reasons get their own answers; anything else is a
/// failure.
fn refused(e: sqlx::Error) -> FnError {
    if let Some(db) = e.as_database_error() {
        match db.code().as_deref() {
            Some("23514") if db.message().starts_with("subcontractor_not_onboarded") => {
                return FnError::new(
                    StatusCode::CONFLICT,
                    "subcontractor_not_onboarded",
                    Some(
                        "This subcontractor cannot provide care services until it has completed onboarding and been approved.",
                    ),
                );
            }
            Some("23503") => return FnError::new(StatusCode::NOT_FOUND, "provider_not_found", None),
            _ => {}
        }
    }
    failed("ndis-admin")(e)
}

/// The signed-in caller's transaction as the service, or 401.
async fn open<'a>(
    state: &'a AppState,
    caller: Result<Caller, ApiError>,
    what: &'static str,
) -> Result<(Uuid, Transaction<'a, Postgres>), FnError> {
    let who = signed_in(caller).ok_or_else(unauthenticated)?;
    let tx = service_transaction(state, who)
        .await
        .map_err(failed(what))?
        .ok_or_else(unauthenticated)?;
    Ok((who.user_id, tx))
}

/// `POST /functions/v1/provider-portal`: the provider the caller belongs to, its active participants and its
/// remittances. A login that belongs to no provider gets `{ provider: null, participants: [] }`.
pub(crate) async fn provider_portal(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
) -> Result<Json<Value>, FnError> {
    let (user, mut tx) = open(&state, caller, "provider-portal").await?;
    let (data,): (Option<Value>,) = sqlx::query_as("select public.ndis_provider_portal_data($1)")
        .bind(user)
        .fetch_one(&mut *tx)
        .await
        .map_err(failed("provider-portal"))?;
    tx.commit().await.map_err(failed("provider-portal"))?;
    Ok(Json(match data {
        Some(data) if !data.is_null() => data,
        _ => json!({ "provider": null, "participants": [] }),
    }))
}

/// A string field of the request, or `default` when it is missing, empty or not a string.
fn text<'a>(body: &'a Value, field: &str, default: &'a str) -> &'a str {
    match body.get(field).and_then(Value::as_str) {
        Some(s) if !s.is_empty() => s,
        _ => default,
    }
}

fn id(body: &Value, field: &str) -> Result<Uuid, FnError> {
    body.get(field)
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| invalid(&format!("{field} must be an id")))
}

/// `POST /functions/v1/ndis-admin` with `{ action, ... }`: the platform's administrators only.
pub(crate) async fn admin(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    body: Bytes,
) -> Result<Json<Value>, FnError> {
    let (user, mut tx) = open(&state, caller, "ndis-admin").await?;
    let admin = has_any_role(&mut tx, user, &["platform_admin"])
        .await
        .map_err(failed("ndis-admin"))?;
    if !admin {
        return Err(FnError::new(StatusCode::FORBIDDEN, "forbidden", None));
    }
    // A body that is not a JSON object is an empty request, whose action is unknown (as before).
    let body: Value = serde_json::from_slice(&body)
        .ok()
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    let answer = act(&mut tx, user, &body).await?;
    tx.commit().await.map_err(failed("ndis-admin"))?;
    Ok(Json(answer))
}

async fn act(tx: &mut Transaction<'_, Postgres>, user: Uuid, body: &Value) -> Result<Value, FnError> {
    let one = |sql: &'static str| sqlx::query_as::<_, (Option<Value>,)>(sql);
    let db = failed("ndis-admin");
    Ok(match text(body, "action", "") {
        "overview" => {
            let (providers,) = one("select public.ndis_admin_overview()")
                .fetch_one(&mut **tx)
                .await
                .map_err(db)?;
            json!({ "providers": providers.unwrap_or_else(|| json!([])) })
        }
        "create_provider" => {
            let name = text(body, "entity_name", "").trim();
            if name.is_empty() {
                return Err(invalid("entity_name is required"));
            }
            let kind = text(body, "kind", "subcontractor");
            let supplier_type = text(body, "supplier_type", "organisation");
            if !PROVIDER_KINDS.contains(&kind) || !SUPPLIER_TYPES.contains(&supplier_type) {
                return Err(invalid("kind or supplier_type is not one the schema knows"));
            }
            let (id,): (Uuid,) = sqlx::query_as(
                "select public.ndis_admin_create_provider($1, $2, $3::ndis.provider_kind, $4::ndis.provider_supplier_type)",
            )
            .bind(name)
            .bind(text(body, "abn", ""))
            .bind(kind)
            .bind(supplier_type)
            .fetch_one(&mut **tx)
            .await
            .map_err(db)?;
            json!({ "id": id })
        }
        "link_user" => {
            let provider = id(body, "provider_id")?;
            let (out,) = one("select public.ndis_admin_link_user($1, $2)")
                .bind(provider)
                .bind(text(body, "email", ""))
                .fetch_one(&mut **tx)
                .await
                .map_err(refused)?;
            out.unwrap_or(Value::Null)
        }
        "allocate" => {
            let provider = id(body, "provider_id")?;
            let participant = id(body, "participant_id")?;
            // Only a participant of the caller's own organisation: the ones `allocatable_clients` lists.
            let (ours,): (bool,) = sqlx::query_as(
                "select exists (select 1 from public.clients c join public.profiles p on p.tenant_id = c.tenant_id \
                                 where c.id = $1 and p.id = $2 and c.deleted_at is null)",
            )
            .bind(participant)
            .bind(user)
            .fetch_one(&mut **tx)
            .await
            .map_err(failed("ndis-admin"))?;
            if !ours {
                return Err(FnError::new(StatusCode::NOT_FOUND, "participant_not_found", None));
            }
            let (out,) = one("select public.ndis_admin_allocate($1, $2, $3)")
                .bind(provider)
                .bind(participant)
                .bind(user)
                .fetch_one(&mut **tx)
                .await
                .map_err(refused)?;
            out.unwrap_or(Value::Null)
        }
        "end_allocation" => {
            let allocation = id(body, "allocation_id")?;
            let (out,) = one("select public.ndis_admin_end_allocation($1)")
                .bind(allocation)
                .fetch_one(&mut **tx)
                .await
                .map_err(db)?;
            out.unwrap_or(Value::Null)
        }
        "allocatable_clients" => {
            // Masked NDIS numbers only (the plain number is not kept at rest); the picker never needs the full one.
            let (clients,) = one(
                "select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'ndis_number', c.ndis_number_mask) \
                                           order by c.name), '[]'::jsonb) \
                   from (select c.id, c.name, c.ndis_number_mask from public.clients c \
                           join public.profiles p on p.tenant_id = c.tenant_id \
                          where p.id = $1 and c.deleted_at is null order by c.name limit $2) c",
            )
            .bind(user)
            .bind(ALLOCATABLE_LIMIT)
            .fetch_one(&mut **tx)
            .await
            .map_err(db)?;
            json!({ "clients": clients.unwrap_or_else(|| json!([])) })
        }
        "oversight" => {
            let (rows,) = one(
                "select coalesce(jsonb_agg(to_jsonb(o) order by o.entity_name), '[]'::jsonb) \
                   from public.ndis_contractor_oversight() o",
            )
            .fetch_one(&mut **tx)
            .await
            .map_err(db)?;
            json!({ "oversight": rows.unwrap_or_else(|| json!([])) })
        }
        _ => return Err(FnError::new(StatusCode::BAD_REQUEST, "unknown_action", None)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields() {
        let body = json!({ "kind": "", "abn": 51824753556u64, "entity_name": "  Acme  ", "provider_id": "nope" });
        assert_eq!(text(&body, "kind", "subcontractor"), "subcontractor");
        assert_eq!(text(&body, "abn", ""), "", "a number is not taken as text");
        assert_eq!(text(&body, "missing", "x"), "x");
        assert_eq!(text(&body, "entity_name", ""), "  Acme  ");
        assert!(id(&body, "provider_id").is_err());
        assert!(id(&json!({ "a": Uuid::nil().to_string() }), "a").is_ok());
    }
}
