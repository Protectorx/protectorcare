//! `family-portal-chat`: the family portal's live chat with the care team (who answer from Live Chat).
//!
//! Ported from `supabase/functions/family-portal-chat`. Same requests and answers. The contact is found as
//! `family` describes (a signed-in family login, or `access_token` in the body); a chat belongs to the contact who
//! started it (`chat_sessions.family_user_id`), and nobody reads or writes another's.
//!
//! - `{ action: "open" }`: the contact's chat that has not ended, `{ session_id, messages }`, or
//!   `{ session_id: null, messages: [] }`. Opening never starts one.
//! - `{ action: "send", message, session_id? }`: a message (1 to 2,000 characters, trimmed) from the family;
//!   `{ ok: true, session_id, messages }`. Without `session_id` it goes to the contact's open chat, or starts one.
//! - `{ action: "poll", session_id }`: `{ session_id, status, messages }`.
//!
//! `messages` are `{ id, sender_type, body, created_at }`, oldest first. A family message is assessed by Laya
//! where the organisation has it on, through the database trigger on `chat_messages`, as before; nothing here
//! waits on it.
//!
//! Different from the edge function, on purpose:
//!
//! - `messages` are the newest 200, oldest first. The edge function returned the oldest 200, so in a longer chat
//!   the family never saw new replies.
//! - A send without `session_id` goes to the contact's chat that has not ended, if there is one, and the contact's
//!   sends are decided one at a time, so two first messages at once (two tabs, a retry) start one chat between
//!   them. Before, every such send started another chat, and the care team saw duplicates.
//! - At most 12 messages a minute and 100 an hour per contact (429). One contact could otherwise flood the care
//!   team and use up the organisation's Laya allowance (600 checks an hour).
//! - `message` must be text (a number or object was written as text), with no NUL character. Origins are the
//!   service's `ALLOWED_ORIGINS`, not any.
//!
//! The widget shows none of the new refusals' words (it reads `error` only from a successful answer): a 429 or a
//! 400 appears as a generic failure, and the message stays in the box.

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

const MAX_MESSAGE_CHARS: usize = 2000;
/// The newest this many messages are returned.
const MESSAGES_SHOWN: i64 = 200;
/// Sends per contact: (endpoint, most, window in seconds).
const SEND_LIMITS: [(&str, i32, i32); 2] = [
    ("family-portal-chat:send:minute", 12, 60),
    ("family-portal-chat:send:hour", 100, 3600),
];

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

/// A write that failed, in the edge function's words; the cause goes to the log.
fn failed(message: &'static str) -> impl Fn(sqlx::Error) -> FnError {
    move |e| {
        tracing::error!(error = %e, "family-portal-chat: {message}");
        error(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
}

fn internal(what: &'static str) -> impl Fn(sqlx::Error) -> FnError {
    move |e| {
        tracing::error!(error = %e, "family-portal-chat: {what}");
        error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
    }
}

/// `POST /functions/v1/family-portal-chat`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    ip: ClientIp,
    body: Bytes,
) -> Result<Json<Value>, FnError> {
    let body: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    let family = family::resolve(&state, caller, &ip.bucket, body.get("access_token"), 1)
        .await
        .map_err(internal("the contact could not be looked up"))?;
    let (contact, mut tx) = family.contact()?;

    match body.get("action").and_then(Value::as_str) {
        Some("open") => {
            let open = open_session(&mut tx, contact.id).await.map_err(internal("open"))?;
            let answer = match open {
                Some((id, _)) => {
                    let messages = messages(&mut tx, id).await.map_err(internal("open"))?;
                    json!({ "session_id": id, "messages": messages })
                }
                None => json!({ "session_id": null, "messages": [] }),
            };
            Ok(Json(answer))
        }
        Some("send") => send(tx, &contact, &body).await,
        Some("poll") => {
            if !named(body.get("session_id")) {
                return Err(error(StatusCode::BAD_REQUEST, "session_id required"));
            }
            let Some((id, status)) = own_session(&mut tx, contact.id, body.get("session_id"))
                .await
                .map_err(internal("poll"))?
            else {
                return Err(error(StatusCode::NOT_FOUND, "Session not found"));
            };
            let messages = messages(&mut tx, id).await.map_err(internal("poll"))?;
            Ok(Json(
                json!({ "session_id": id, "status": status, "messages": messages }),
            ))
        }
        _ => Err(error(StatusCode::BAD_REQUEST, "Unknown action")),
    }
}

async fn send(mut tx: Transaction<'_, Postgres>, contact: &FamilyUser, body: &Value) -> Result<Json<Value>, FnError> {
    let db = internal("send");
    let text = match body.get("message") {
        Some(Value::String(m)) => m.trim(),
        _ => "",
    };
    if text.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "Message required"));
    }
    // counted as the app counts it (UTF-16 units)
    if text.encode_utf16().count() > MAX_MESSAGE_CHARS {
        return Err(error(StatusCode::BAD_REQUEST, "Message too long"));
    }
    if text.contains('\0') {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Message contains a character that cannot be sent",
        ));
    }

    // The session named, which must be the contact's own and still open.
    let session = if named(body.get("session_id")) {
        let Some((id, status)) = own_session(&mut tx, contact.id, body.get("session_id"))
            .await
            .map_err(&db)?
        else {
            return Err(error(StatusCode::NOT_FOUND, "Session not found"));
        };
        if status == "ended" {
            return Err(error(StatusCode::CONFLICT, "This chat has ended"));
        }
        Some(id)
    } else {
        None
    };

    // Counted per contact, in this transaction: a send that fails is not counted.
    for (endpoint, most, window) in SEND_LIMITS {
        let (within,): (Option<bool>,) = sqlx::query_as("select public.check_rate_limit_window($1, $2, $3, $4)")
            .bind(contact.id.to_string())
            .bind(endpoint)
            .bind(most)
            .bind(window)
            .fetch_one(&mut *tx)
            .await
            .map_err(&db)?;
        if within != Some(true) {
            return Err(error(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many messages — please wait a moment before sending another.",
            ));
        }
    }

    let session =
        match session {
            Some(id) => id,
            None => {
                // One send at a time per contact decides whether a chat is started, so two first messages at once
                // start one chat between them.
                sqlx::query("select pg_advisory_xact_lock(hashtextextended('family-portal-chat:' || $1::text, 0))")
                    .bind(contact.id)
                    .execute(&mut *tx)
                    .await
                    .map_err(&db)?;
                match open_session(&mut tx, contact.id).await.map_err(&db)? {
                Some((id, _)) => id,
                None => sqlx::query_scalar(
                    "insert into public.chat_sessions (tenant_id, family_user_id, visitor_name, status, started_at) \
                     values ($1, $2, $3, 'waiting', now()) returning id",
                )
                .bind(contact.tenant_id)
                .bind(contact.id)
                .bind(Some(contact.name.as_str()).filter(|n| !n.is_empty()).unwrap_or("Family member"))
                .fetch_one(&mut *tx)
                .await
                .map_err(failed("Could not start chat"))?,
            }
            }
        };

    // The message carries its chat's organisation (the session's, as before).
    let written = sqlx::query(
        "insert into public.chat_messages (session_id, tenant_id, sender_type, body) \
         select s.id, s.tenant_id, 'family', $2 from public.chat_sessions s where s.id = $1",
    )
    .bind(session)
    .bind(text)
    .execute(&mut *tx)
    .await
    .map_err(failed("Could not send message"))?;
    if written.rows_affected() != 1 {
        return Err(error(StatusCode::NOT_FOUND, "Session not found"));
    }
    let messages = messages(&mut tx, session).await.map_err(&db)?;
    tx.commit().await.map_err(failed("Could not send message"))?;
    Ok(Json(json!({ "ok": true, "session_id": session, "messages": messages })))
}

/// Whether the request names a session: anything but absent, null, false, 0 or "" (the edge function's test).
fn named(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(_) => true,
    }
}

/// The contact's chat that has not ended, the newest: its id and status.
async fn open_session(
    tx: &mut Transaction<'_, Postgres>,
    contact: Uuid,
) -> Result<Option<(Uuid, String)>, sqlx::Error> {
    sqlx::query_as(
        "select id, status from public.chat_sessions where family_user_id = $1 and status <> 'ended' \
          order by started_at desc limit 1",
    )
    .bind(contact)
    .fetch_optional(&mut **tx)
    .await
}

/// The session named, if it is the contact's: its id and status. A value that is not a session id names none.
async fn own_session(
    tx: &mut Transaction<'_, Postgres>,
    contact: Uuid,
    named: Option<&Value>,
) -> Result<Option<(Uuid, String)>, sqlx::Error> {
    let Some(id) = named.and_then(Value::as_str).and_then(|s| Uuid::parse_str(s).ok()) else {
        return Ok(None);
    };
    sqlx::query_as("select id, status from public.chat_sessions where id = $1 and family_user_id = $2")
        .bind(id)
        .bind(contact)
        .fetch_optional(&mut **tx)
        .await
}

/// The newest messages of a session, oldest first.
async fn messages(tx: &mut Transaction<'_, Postgres>, session: Uuid) -> Result<Value, sqlx::Error> {
    sqlx::query_scalar(
        "select coalesce(jsonb_agg(to_jsonb(m) order by m.created_at, m.id), '[]'::jsonb) from ( \
           select id, sender_type, body, created_at from public.chat_messages where session_id = $1 \
            order by created_at desc, id desc limit $2) m",
    )
    .bind(session)
    .bind(MESSAGES_SHOWN)
    .fetch_one(&mut **tx)
    .await
}
