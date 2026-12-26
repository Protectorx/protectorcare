//! `public-api`: the API integrations call (`/functions/v1/public-api/v1/...`).
//!
//! Ported from `supabase/functions/public-api`. The same contract:
//!
//! - OAuth2 client credentials: `POST /v1/oauth/token` with `{ client_id, client_secret }` gives an access token
//!   for an hour, scoped. Secrets and tokens are kept hashed (`issue_api_token`, `resolve_api_token`).
//! - Every other route takes `Authorization: Bearer <access_token>` and acts for the token's organisation only.
//! - Errors are RFC 7807 problem documents (`application/problem+json`).
//! - Lists are paged by an opaque cursor (`next_cursor`), `limit` 1 to 100 (25 by default).
//! - 60 requests a minute per client; past that, 429 with `Retry-After: 60`.
//! - `POST /v1/bookings` requires an `Idempotency-Key`; the same key again returns the original answer, marked
//!   `Idempotent-Replay: true`. A sandbox client gets real reads and simulated writes: nothing is created.
//!
//! Different from the edge function, on purpose:
//!
//! - The per-client limit is exact: each request is counted under a lock on its client before it is served, so
//!   requests arriving together cannot all slip under it. (The edge function counted, served, and logged
//!   afterwards.) Every request after the token check is logged, including one that fails part-way.
//! - The token endpoint, which checks a secret with bcrypt in the database, takes at most 30 requests a minute
//!   from one network (as the hosting layer reports it: `CLIENT_IP_HEADER`). It had no limit.
//! - A booking is created and its idempotency key recorded in one transaction, under a lock on the key, so two
//!   requests with one key create one booking. (The edge function created both and deleted the loser.)
//! - A booking's times must be date-times with an end after the start, its text fields must be text (at most
//!   500 characters; the clinic name 200, as before), and `booking_url` must be an `http`/`https` address: the
//!   app opens it in a new window, where a `javascript:` address would run. These are 422 `validation_failed`;
//!   before, most reached the database and answered 500.
//! - A failure says `server_error` and nothing more: the edge function returned the database's own error text.
//! - Cursors are compared with bound values in SQL, never spliced into a filter.
//! - Text containing a NUL character is refused (422); before, it reached the database and answered 500.
//! - The API answers no browser across origins: the service's own CORS settings apply (`ALLOWED_ORIGINS`), where
//!   the edge function allowed any origin. It is for servers; a browser integration would need its own origin
//!   allowed.
//! - Appointment times must carry their time zone (RFC 3339, `2027-01-10T09:00:00+11:00`). The edge function took
//!   a time without one as UTC, 10 or 11 hours off for Australia. A sandbox answer gives them back in UTC.
//! - The keys of a problem document, `/v1/provider` and a sandbox booking come in alphabetical order; rows in
//!   lists come as before.
//! - `/v1/provider` reads the registration number from the organisation's NDIS registration and the ABN from
//!   the organisation. The edge function read them from `compliance_business_profiles`, which is kept per email
//!   address (it belongs to the compliance-pack purchase), so its lookup always failed: it answered both as
//!   null and never showed verified credentials.
//! - An organisation whose access has ended (SEC6: its subscription lapsed and its 30-day read-only window is over,
//!   `tenant_access_state` closed) is refused on every route, 403 `organisation_closed`, and its client gets no new
//!   token (`issue_api_token`). In the read-only window reads go on, but a booking is refused, 403
//!   `organisation_read_only`, sandbox or not (Q57). The edge function now does the same; before, both served
//!   every state.

use crate::AppState;
use crate::net::ClientIp;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, NaiveDate, Utc};
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use std::collections::HashMap;
use uuid::Uuid;

const RATE_LIMIT_PER_MINUTE: i64 = 60;
const TOKEN_REQUESTS_PER_MINUTE: i32 = 30;
const KNOWN_ROUTES: &str = "Known routes: POST /v1/oauth/token, GET /v1/provider, GET /v1/shifts, GET /v1/claims, GET /v1/participants, POST /v1/bookings";
const MAX_TEXT: usize = 500;
const CLOSED_DETAIL: &str = "the organisation's access has ended: its subscription lapsed and its read-only period is over. It returns if the organisation renews";
const READ_ONLY_DETAIL: &str =
    "the organisation's subscription has ended, so its records can be read but not changed until it renews";

/// An RFC 7807 problem document.
fn problem(status: StatusCode, title: &str, detail: Option<&str>) -> Response {
    let mut body = json!({ "type": "about:blank", "title": title, "status": status.as_u16() });
    if let Some(detail) = detail {
        body["detail"] = json!(detail);
    }
    let mut response = (status, body.to_string()).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/problem+json"),
    );
    response
}

fn ok(status: StatusCode, body: &Value) -> Response {
    let mut response = (status, body.to_string()).into_response();
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    response
}

fn server_error(e: impl std::fmt::Display) -> Response {
    tracing::error!(error = %e, "public-api failed");
    problem(StatusCode::INTERNAL_SERVER_ERROR, "server_error", None)
}

async fn as_service(tx: &mut Transaction<'_, Postgres>) -> Result<(), sqlx::Error> {
    super::as_service(tx).await
}

/// Who a token speaks for.
struct Client {
    tenant: Uuid,
    id: Uuid,
    scopes: Vec<String>,
    sandbox: bool,
    access: Access,
}

/// The organisation's access when the token was checked (SEC6, `tenant_access_state`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Access {
    Open,
    ReadOnly,
    Closed,
}

impl Access {
    /// Anything but `open` or `read_only`, or no answer, is closed: the check fails closed.
    fn from_state(state: Option<&str>) -> Access {
        match state {
            Some("open") => Access::Open,
            Some("read_only") => Access::ReadOnly,
            _ => Access::Closed,
        }
    }
}

// ---- cursors ----------------------------------------------------------------------------------------------------

/// A cursor is base64 of a small JSON object of strings. Each value is checked for its shape; a cursor that is
/// not one is treated as none (the first page), as before.
fn decode_cursor(raw: Option<&str>) -> Option<HashMap<String, String>> {
    let bytes = STANDARD.decode(raw?).ok()?;
    let map: Map<String, Value> = serde_json::from_slice(&bytes).ok()?;
    let mut out = HashMap::new();
    for (k, v) in map {
        out.insert(k, v.as_str()?.to_string());
    }
    if let Some(id) = out.get("id") {
        Uuid::parse_str(id).ok()?;
    }
    if out.get("pn").is_some_and(|pn| pn.chars().count() > 500) {
        return None;
    }
    if let Some(d) = out.get("d") {
        NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()?;
    }
    if let Some(c) = out.get("c").filter(|c| !c.is_empty()) {
        timestamp(c)?;
    }
    Some(out)
}

fn timestamp(text: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(&text.replacen(' ', "T", 1))
        .ok()
        .map(|t| t.with_timezone(&Utc))
}

fn encode_cursor(pairs: &[(&str, &str)]) -> String {
    let map: Map<String, Value> = pairs.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
    STANDARD.encode(Value::Object(map).to_string())
}

/// `?limit=`: 1 to 100, 25 when missing or not a number.
fn page_size(query: &HashMap<String, String>) -> i64 {
    let asked = query
        .get("limit")
        .and_then(|l| l.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite() && *n != 0.0);
    asked.map(|n| n.clamp(1.0, 100.0).floor() as i64).unwrap_or(25)
}

// ---- the handler ------------------------------------------------------------------------------------------------

pub(crate) async fn handle(
    State(state): State<AppState>,
    method: Method,
    Path(rest): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    ip: ClientIp,
    body: Bytes,
) -> Response {
    let path = format!("/{rest}");
    if method == Method::POST && path == "/v1/oauth/token" {
        return token(&state, &ip, &body).await;
    }

    // Everything else: our own bearer token.
    let Some(bearer) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
    else {
        return problem(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            Some("send Bearer <access_token> from /v1/oauth/token"),
        );
    };
    let client = match resolve(&state, bearer).await {
        Ok(Some(client)) => client,
        Ok(None) => {
            return problem(
                StatusCode::UNAUTHORIZED,
                "unauthorized",
                Some("the token is invalid or expired"),
            );
        }
        Err(e) => return server_error(e),
    };

    // Counted, under a lock on the client, before anything is served; the entry is completed with the status.
    let entry = match admit(&state, &client, method.as_str(), &path).await {
        Ok(Some(entry)) => entry,
        Ok(None) => {
            let mut response = problem(
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                Some("60 requests per minute per client"),
            );
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
            return response;
        }
        Err(e) => return server_error(e),
    };
    let response = route(&state, &client, &method, &path, &query, &headers, &body).await;
    let status = i32::from(response.status().as_u16());
    let logged = async {
        let mut tx = state.pool.begin().await?;
        as_service(&mut tx).await?;
        sqlx::query("update public.api_request_log set status = $2 where id = $1")
            .bind(entry)
            .bind(status)
            .execute(&mut *tx)
            .await?;
        tx.commit().await
    };
    if let Err(e) = logged.await {
        tracing::error!(error = %e, "public-api: request not logged");
    }
    response
}

async fn route(
    state: &AppState,
    client: &Client,
    method: &Method,
    path: &str,
    query: &HashMap<String, String>,
    headers: &HeaderMap,
    body: &Bytes,
) -> Response {
    // SEC6 (Q57): once the organisation's read-only window has ended, nothing is served
    if client.access == Access::Closed {
        return problem(StatusCode::FORBIDDEN, "organisation_closed", Some(CLOSED_DETAIL));
    }
    let need = |scope: &str| -> Option<Response> {
        (!client.scopes.iter().any(|s| s == scope)).then(|| {
            problem(
                StatusCode::FORBIDDEN,
                "insufficient_scope",
                Some(&format!("this token lacks the {scope} scope")),
            )
        })
    };
    let result = match (method.as_str(), path) {
        ("GET", "/v1/provider") => match need("provider:read") {
            Some(refused) => return refused,
            None => provider(state, client).await,
        },
        ("GET", "/v1/shifts") => match need("roster:read") {
            Some(refused) => return refused,
            None => shifts(state, client, query).await,
        },
        ("GET", "/v1/claims") => match need("claims:read") {
            Some(refused) => return refused,
            None => claims(state, client, query).await,
        },
        ("GET", "/v1/participants") => match need("participants:read") {
            Some(refused) => return refused,
            None => participants(state, client, query).await,
        },
        ("POST", "/v1/bookings") => match need("bookings:write") {
            Some(refused) => return refused,
            None => bookings(state, client, headers, body).await,
        },
        _ => return problem(StatusCode::NOT_FOUND, "not_found", Some(KNOWN_ROUTES)),
    };
    result.unwrap_or_else(server_error)
}

// ---- tokens -----------------------------------------------------------------------------------------------------

async fn token(state: &AppState, ip: &ClientIp, body: &Bytes) -> Response {
    let body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let field = |k: &str| body.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
    let (Some(client_id), Some(secret)) = (field("client_id"), field("client_secret")) else {
        return problem(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            Some("client_id and client_secret are required"),
        );
    };
    let issued = async {
        let mut tx = state.pool.begin().await?;
        as_service(&mut tx).await?;
        let (within,): (Option<bool>,) =
            sqlx::query_as("select public.check_rate_limit_window($1, 'public-api:token', $2, 60)")
                .bind(&ip.bucket)
                .bind(TOKEN_REQUESTS_PER_MINUTE)
                .fetch_one(&mut *tx)
                .await?;
        // counted and committed before the (slow) secret check, so the limit's lock is not held through it
        tx.commit().await?;
        if within != Some(true) {
            return Ok(None);
        }
        let mut tx = state.pool.begin().await?;
        as_service(&mut tx).await?;
        let (issued,): (Option<Value>,) = sqlx::query_as("select public.issue_api_token($1, $2)")
            .bind(client_id)
            .bind(secret)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(Some(issued.unwrap_or(Value::Null)))
    };
    match issued.await {
        Err(e) => server_error(e),
        Ok(None) => {
            let mut response = problem(
                StatusCode::TOO_MANY_REQUESTS,
                "rate_limited",
                Some("too many token requests from this network; try again in a minute"),
            );
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
            response
        }
        Ok(Some(issued)) if issued.get("error").and_then(Value::as_str) == Some("organisation_closed") => {
            problem(StatusCode::FORBIDDEN, "organisation_closed", Some(CLOSED_DETAIL))
        }
        Ok(Some(issued)) if issued.get("error").is_some() || issued.get("access_token").is_none() => problem(
            StatusCode::UNAUTHORIZED,
            "invalid_client",
            Some("client credentials were not accepted"),
        ),
        Ok(Some(issued)) => ok(StatusCode::OK, &issued),
    }
}

async fn resolve(state: &AppState, bearer: &str) -> Result<Option<Client>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    as_service(&mut tx).await?;
    let (resolved,): (Option<Value>,) = sqlx::query_as("select public.resolve_api_token($1)")
        .bind(bearer)
        .fetch_one(&mut *tx)
        .await?;
    let Some(r) = resolved.filter(|r| !r.is_null()) else {
        return Ok(None);
    };
    let id = |k: &str| r.get(k).and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok());
    let (Some(tenant), Some(id)) = (id("tenant_id"), id("api_client_id")) else {
        return Ok(None);
    };
    let (state,): (Option<String>,) = sqlx::query_as("select public.tenant_access_state($1)")
        .bind(tenant)
        .fetch_one(&mut *tx)
        .await?;
    tx.rollback().await?;
    Ok(Some(Client {
        tenant,
        id,
        scopes: r
            .get("scopes")
            .and_then(Value::as_array)
            .map(|s| s.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default(),
        sandbox: r.get("sandbox").and_then(Value::as_bool).unwrap_or(false),
        access: Access::from_state(state.as_deref()),
    }))
}

/// Count the request against its client's minute, under a lock on the client, and log it. `None`: over the limit.
async fn admit(state: &AppState, client: &Client, method: &str, path: &str) -> Result<Option<i64>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    as_service(&mut tx).await?;
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('public-api:' || $1::text, 0))")
        .bind(client.id)
        .execute(&mut *tx)
        .await?;
    let (recent,): (i64,) = sqlx::query_as(
        "select count(*) from public.api_request_log where api_client_id = $1 and created_at > now() - interval '1 minute'",
    )
    .bind(client.id)
    .fetch_one(&mut *tx)
    .await?;
    if recent >= RATE_LIMIT_PER_MINUTE {
        return Ok(None);
    }
    let (entry,): (i64,) = sqlx::query_as(
        "insert into public.api_request_log (api_client_id, tenant_id, method, path) values ($1, $2, $3, $4) returning id",
    )
    .bind(client.id)
    .bind(client.tenant)
    .bind(method)
    .bind(path.chars().take(200).collect::<String>())
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(entry))
}

// ---- reads ------------------------------------------------------------------------------------------------------

/// `GET /v1/provider`: the provider's registration credentials (NDIS Act s73D, from 1 January 2027: platforms
/// show each provider's registration). "Verified" is our own check of the register entry, never assumed.
async fn provider(state: &AppState, client: &Client) -> Result<Response, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    as_service(&mut tx).await?;
    let (name, status, verified, number, abn): (Option<String>, Option<String>, bool, Option<String>, Option<String>) =
        sqlx::query_as(
            "select t.name, r.status, coalesce(r.verified_at is not null, false), nullif(btrim(r.registration_number), ''), \
                    nullif(btrim(t.abn), '') \
               from public.tenants t \
               left join lateral (select status, verified_at, registration_number from public.tenant_registrations \
                                   where tenant_id = t.id and program = 'ndis' order by created_at limit 1) r on true \
              where t.id = $1",
        )
        .bind(client.tenant)
        .fetch_one(&mut *tx)
        .await?;
    tx.rollback().await?;
    let display = match (&number, verified) {
        (Some(number), true) => format!(
            "{} is a registered NDIS provider (registration {number}).",
            name.as_deref().unwrap_or("null")
        ),
        _ => format!(
            "{} is not showing verified NDIS registration credentials.",
            name.as_deref().unwrap_or("This provider")
        ),
    };
    Ok(ok(
        StatusCode::OK,
        &json!({
            "business_name": name,
            "ndis_registration_number": number,
            "abn": abn,
            "registration_status": status.unwrap_or_else(|| "unregistered".into()),
            "registration_verified": verified,
            "credential_display": display,
        }),
    ))
}

/// A page of rows and the next cursor. Each row is passed on as the database wrote it (`row_to_json`): its
/// columns in their order and its numbers as they are kept (`10.00` stays `10.00`), as the data API did.
async fn page(
    state: &AppState,
    sql: &'static str,
    bind: impl FnOnce(
        sqlx::query::QueryAs<'_, Postgres, (String,), sqlx::postgres::PgArguments>,
    ) -> sqlx::query::QueryAs<'_, Postgres, (String,), sqlx::postgres::PgArguments>,
    limit: i64,
    cursor_of: impl Fn(&Value) -> String,
) -> Result<Response, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    as_service(&mut tx).await?;
    let rows: Vec<(String,)> = bind(sqlx::query_as(sql)).fetch_all(&mut *tx).await?;
    tx.rollback().await?;
    let mut rows: Vec<String> = rows.into_iter().map(|(r,)| r).collect();
    let more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    let next = if more {
        rows.last()
            .and_then(|r| serde_json::from_str::<Value>(r).ok())
            .map(|r| cursor_of(&r))
    } else {
        None
    };
    let body = format!(
        "{{\"data\":[{}],\"next_cursor\":{}}}",
        rows.join(","),
        serde_json::to_string(&next).unwrap_or_else(|_| "null".into())
    );
    let mut response = (StatusCode::OK, body).into_response();
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    Ok(response)
}

fn text_of(row: &Value, k: &str) -> String {
    row.get(k).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// `GET /v1/shifts`: newest first, by date then id.
async fn shifts(state: &AppState, client: &Client, query: &HashMap<String, String>) -> Result<Response, sqlx::Error> {
    let limit = page_size(query);
    let cursor =
        decode_cursor(query.get("cursor").map(String::as_str)).filter(|c| c.contains_key("d") && c.contains_key("id"));
    let after = cursor.map(|c| {
        (
            NaiveDate::parse_from_str(&c["d"], "%Y-%m-%d").unwrap(),
            Uuid::parse_str(&c["id"]).unwrap(),
        )
    });
    page(
        state,
        "select row_to_json(s)::text from (select id, client_id, employee_id, shift_date, start_time, end_time, status, \
                is_sleepover, created_at from public.client_shifts \
          where tenant_id = $1 and ($2::date is null or (shift_date, id) < ($2, $3)) \
          order by shift_date desc, id desc limit $4) s",
        |q| q.bind(client.tenant).bind(after.map(|a| a.0)).bind(after.map(|a| a.1)).bind(limit + 1),
        limit,
        |row| encode_cursor(&[("d", &text_of(row, "shift_date")), ("id", &text_of(row, "id"))]),
    )
    .await
}

/// `GET /v1/claims`: newest first, by creation then id; a claim with no creation time comes last. (The edge
/// function put those first, and a page that ended on one gave a cursor that led back to the first page.)
async fn claims(state: &AppState, client: &Client, query: &HashMap<String, String>) -> Result<Response, sqlx::Error> {
    let limit = page_size(query);
    let cursor =
        decode_cursor(query.get("cursor").map(String::as_str)).filter(|c| c.contains_key("c") && c.contains_key("id"));
    // (created at, or none for a claim without one; id)
    let after = cursor.and_then(|c| {
        let at = if c["c"].is_empty() {
            None
        } else {
            Some(timestamp(&c["c"])?)
        };
        Some((at, Uuid::parse_str(&c["id"]).ok()?))
    });
    page(
        state,
        "select row_to_json(c)::text from (select id, client_id, support_item_number, quantity, unit_price, total, status, \
                payment_status, claim_date, supports_delivered_from, supports_delivered_to, claim_reference, claim_type, \
                created_at from public.ndis_claims \
          where tenant_id = $1 \
            and (not $4 \
                 or ($2::timestamptz is not null and (created_at < $2 or (created_at = $2 and id < $3) or created_at is null)) \
                 or ($2::timestamptz is null and created_at is null and id < $3)) \
          order by created_at desc nulls last, id desc limit $5) c",
        |q| {
            q.bind(client.tenant)
                .bind(after.and_then(|a| a.0))
                .bind(after.map(|a| a.1))
                .bind(after.is_some())
                .bind(limit + 1)
        },
        limit,
        |row| encode_cursor(&[("c", &text_of(row, "created_at")), ("id", &text_of(row, "id"))]),
    )
    .await
}

/// `GET /v1/participants`: ids and display names only, by name then id. No NDIS numbers.
async fn participants(
    state: &AppState,
    client: &Client,
    query: &HashMap<String, String>,
) -> Result<Response, sqlx::Error> {
    let limit = page_size(query);
    let cursor = decode_cursor(query.get("cursor").map(String::as_str)).filter(|c| c.contains_key("id"));
    let after_id = cursor.as_ref().map(|c| Uuid::parse_str(&c["id"]).unwrap());
    let after_name = cursor.as_ref().map(|c| c.get("pn").cloned().unwrap_or_default());
    page(
        state,
        "select row_to_json(p)::text from public.api_list_participants($1, $2, $3, $4::int) p",
        |q| q.bind(client.tenant).bind(after_name).bind(after_id).bind(limit + 1),
        limit,
        |row| encode_cursor(&[("pn", &text_of(row, "name")), ("id", &text_of(row, "id"))]),
    )
    .await
}

// ---- bookings ---------------------------------------------------------------------------------------------------

fn invalid(detail: &str) -> Response {
    problem(StatusCode::UNPROCESSABLE_ENTITY, "validation_failed", Some(detail))
}

/// A text field: missing or null is nothing; anything else must be text of at most `max` characters.
fn optional_text(body: &Value, k: &str, max: usize) -> Result<Option<String>, Response> {
    match body.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.chars().count() <= max && !s.contains('\0') => Ok(Some(s.clone())),
        Some(_) => Err(invalid(&format!(
            "{k} must be text of at most {max} characters, with no NUL"
        ))),
    }
}

/// `POST /v1/bookings`: a clinical appointment, created as a draft for the care team to hand off.
async fn bookings(
    state: &AppState,
    client: &Client,
    headers: &HeaderMap,
    body: &Bytes,
) -> Result<Response, sqlx::Error> {
    let Some(key) = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|k| !k.is_empty())
    else {
        return Ok(problem(
            StatusCode::BAD_REQUEST,
            "idempotency_key_required",
            Some("POST /v1/bookings requires an Idempotency-Key header — retries must be safe by construction"),
        ));
    };
    if key.len() > 255 {
        return Ok(problem(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            Some("the Idempotency-Key is too long"),
        ));
    }

    let mut tx = state.pool.begin().await?;
    as_service(&mut tx).await?;
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('public-api:booking:' || $1::text || ':' || $2, 0))")
        .bind(client.id)
        .bind(key)
        .execute(&mut *tx)
        .await?;
    // the same key again: the original answer
    let prior: Option<(i32, Value)> = sqlx::query_as(
        "select response_status, response_body from public.api_idempotency_keys \
          where api_client_id = $1 and endpoint = '/v1/bookings' and idem_key = $2",
    )
    .bind(client.id)
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some((status, body)) = prior {
        let mut response = ok(StatusCode::from_u16(status as u16).unwrap_or(StatusCode::OK), &body);
        response
            .headers_mut()
            .insert("idempotent-replay", HeaderValue::from_static("true"));
        return Ok(response);
    }
    // SEC6 (Q57): a booking is a write, so none while the organisation is not open. Asked in the booking's own
    // transaction, so a lapse after the token was checked is still caught; a sandbox gets the answer the real call
    // would. Nothing is recorded under the key, so it can be sent again after the organisation renews.
    let (open,): (Option<bool>,) = sqlx::query_as("select public.tenant_access_open($1)")
        .bind(client.tenant)
        .fetch_one(&mut *tx)
        .await?;
    if open != Some(true) {
        return Ok(problem(
            StatusCode::FORBIDDEN,
            "organisation_read_only",
            Some(READ_ONLY_DETAIL),
        ));
    }

    let body: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let record = match booking_record(client, &body) {
        Ok(record) => record,
        Err(refused) => return Ok(refused),
    };
    let (participant,): (bool,) = sqlx::query_as(
        "select exists (select 1 from public.clients where id = $1 and tenant_id = $2 and deleted_at is null)",
    )
    .bind(record.client_id)
    .bind(client.tenant)
    .fetch_one(&mut *tx)
    .await?;
    if !participant {
        return Ok(invalid("client_id is not a participant of this organisation"));
    }

    let would_create = json!({
        "tenant_id": client.tenant, "client_id": record.client_id, "clinic_name": record.clinic_name,
        "practitioner": record.practitioner, "discipline": record.discipline, "clinic_address": record.clinic_address,
        "booking_url": record.booking_url, "appointment_start": record.start, "appointment_end": record.end,
        "state": "draft", "tier": "C", "funding_item": record.funding_item, "funded": record.funding_item.is_some(),
        "escort_requested": record.escort_requested, "notes": "created via public API",
    });
    let (status, answer) = if client.sandbox {
        // real validation, simulated write: nothing is created
        (
            StatusCode::ACCEPTED,
            json!({ "sandbox": true, "created": false, "would_create": would_create }),
        )
    } else {
        let mut savepoint = sqlx::Acquire::begin(&mut *tx).await?;
        let created: Result<(Uuid, String), sqlx::Error> = sqlx::query_as(
            "insert into public.clinical_appointments (tenant_id, client_id, clinic_name, practitioner, discipline, \
                clinic_address, booking_url, appointment_start, appointment_end, state, tier, funding_item, funded, \
                escort_requested, notes) \
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', 'C', $10, $11, $12, 'created via public API') \
             returning id, state",
        )
        .bind(client.tenant)
        .bind(record.client_id)
        .bind(&record.clinic_name)
        .bind(&record.practitioner)
        .bind(&record.discipline)
        .bind(&record.clinic_address)
        .bind(&record.booking_url)
        .bind(record.start)
        .bind(record.end)
        .bind(&record.funding_item)
        .bind(record.funding_item.is_some())
        .bind(record.escort_requested)
        .fetch_one(&mut *savepoint)
        .await;
        match created {
            Ok((id, state)) => {
                savepoint.commit().await?;
                (
                    StatusCode::CREATED,
                    json!({ "id": id, "state": state, "sandbox": false }),
                )
            }
            Err(e)
                if e.as_database_error()
                    .and_then(|d| d.code())
                    .is_some_and(|c| c == "23514" || c == "23503") =>
            {
                savepoint.rollback().await?;
                tracing::info!(error = %e, "public-api: booking refused by the database");
                return Ok(invalid("the booking was refused: check the participant and the times"));
            }
            Err(e) => return Err(e),
        }
    };
    sqlx::query(
        "insert into public.api_idempotency_keys (api_client_id, tenant_id, idem_key, endpoint, response_status, response_body) \
         values ($1, $2, $3, '/v1/bookings', $4, $5)",
    )
    .bind(client.id)
    .bind(client.tenant)
    .bind(key)
    .bind(i32::from(status.as_u16()))
    .bind(&answer)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(ok(status, &answer))
}

struct Booking {
    client_id: Uuid,
    clinic_name: String,
    practitioner: Option<String>,
    discipline: Option<String>,
    clinic_address: Option<String>,
    booking_url: Option<String>,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    funding_item: Option<String>,
    escort_requested: bool,
}

fn booking_record(client: &Client, body: &Value) -> Result<Booking, Response> {
    let _ = client;
    let present = |k: &str| match body.get(k) {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    };
    if !["client_id", "clinic_name", "appointment_start", "appointment_end"]
        .iter()
        .all(|k| present(k))
    {
        return Err(invalid(
            "client_id, clinic_name, appointment_start and appointment_end are required",
        ));
    }
    let client_id = body["client_id"]
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| invalid("client_id is not a participant of this organisation"))?;
    let clinic_name = match &body["clinic_name"] {
        Value::String(s) if !s.contains('\0') => s.chars().take(200).collect(),
        _ => return Err(invalid("clinic_name must be text")),
    };
    let time = |k: &str| body[k].as_str().and_then(timestamp);
    let (Some(start), Some(end)) = (time("appointment_start"), time("appointment_end")) else {
        return Err(invalid(
            "appointment_start and appointment_end must be date-times with a time zone (RFC 3339)",
        ));
    };
    if end <= start {
        return Err(invalid("appointment_end must be after appointment_start"));
    }
    let booking_url = optional_text(body, "booking_url", MAX_TEXT)?;
    if let Some(u) = &booking_url {
        let web = url::Url::parse(u).is_ok_and(|p| matches!(p.scheme(), "http" | "https") && p.host_str().is_some());
        if !web {
            return Err(invalid("booking_url must be an http or https address"));
        }
    }
    Ok(Booking {
        client_id,
        clinic_name,
        practitioner: optional_text(body, "practitioner", MAX_TEXT)?,
        discipline: optional_text(body, "discipline", MAX_TEXT)?,
        clinic_address: optional_text(body, "clinic_address", MAX_TEXT)?,
        booking_url,
        start,
        end,
        funding_item: optional_text(body, "funding_item", MAX_TEXT)?.filter(|f| !f.is_empty()),
        escort_requested: body.get("escort_requested") != Some(&Value::Bool(false)),
    })
}

#[cfg(test)]
mod tests {
    use super::Access;

    #[test]
    fn only_open_and_read_only_are_not_closed() {
        assert_eq!(Access::from_state(Some("open")), Access::Open);
        assert_eq!(Access::from_state(Some("read_only")), Access::ReadOnly);
        for state in [Some("closed"), Some("OPEN"), Some(""), Some("unknown"), None] {
            assert_eq!(Access::from_state(state), Access::Closed, "{state:?}");
        }
    }
}
