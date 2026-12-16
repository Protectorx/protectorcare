//! `mportal-statement-resend`: a participant, or a family contact with full access, asks from the care app for a
//! month's statement to be emailed to them.
//!
//! Ported from `supabase/functions/mportal-statement-resend`. Same request (`{ month: "YYYY-MM-DD" }`) and answers:
//!
//! 1. `mportal_request_statement_resend` runs as the caller, so the same consent rules apply as to the statement
//!    in the app. It files the portal request and returns the statement's lines and the caller's login email.
//! 2. The statement is queued to that address as tracked email (`tracked_email`).
//! 3. `statement_resend_outcome` records how that went: queued where sending is set up, the request is
//!    completed; otherwise it stays with the care team, who are told to send it another way.
//!
//! The answer says which of those happened: queued is not "sent".
//!
//! Different from the edge function, on purpose:
//!
//! - A month that is not a real date (`2026-02-30`) is refused as `invalid_month` (the edge function passed it
//!   to the database and answered 500), and a session that has ended is refused like no session.
//! - Once filed, the request is followed through (queued, its outcome recorded) even if the app hangs up.
//! - Recording the outcome is tried twice; if it still fails, `request_status` is `unknown`, not `pending`.

use super::FnError;
use crate::statement_email::{Row, Statement, statement_email};
use crate::tracked_email::{self, TrackedEmail};
use crate::{AppState, auth::Caller, db, email_dispatch, error::ApiError};
use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::StatusCode;
use chrono::NaiveDate;
use serde_json::{Map, Value, json};
use uuid::Uuid;

const SENDER_DOMAIN: &str = "notify.prtcas.com.au";
/// Refusals from the database that are the caller's to put right, passed back as they are (the app words them).
const CALLER_ERRORS: [&str; 7] = [
    "invalid_month",
    "no_statement_for_month",
    "request_already_open",
    "no_email_on_login",
    "family_access_care_only",
    "not_a_portal_user",
    "unauthenticated",
];

fn error(status: StatusCode, code: &str) -> FnError {
    FnError::new(status, code, None)
}

/// `POST /functions/v1/mportal-statement-resend`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), FnError> {
    let caller = caller.map_err(|_| error(StatusCode::UNAUTHORIZED, "unauthenticated"))?;
    let Some(who) = caller.signed_in else {
        return Err(error(StatusCode::UNAUTHORIZED, "unauthenticated"));
    };
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_json"));
    };
    let month = match &body.get("month") {
        Some(Value::String(m)) if m.len() == 10 => NaiveDate::parse_from_str(m, "%Y-%m-%d").ok(),
        _ => None,
    };
    let Some(month) = month else {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_month"));
    };

    // 1. Filed as the caller: the schema decides whether they may have this statement.
    let mut tx = db::begin(&state.pool, &caller).await.map_err(|e| match e {
        ApiError::Database(e) => FnError::from(e),
        _ => error(StatusCode::UNAUTHORIZED, "unauthenticated"),
    })?;
    let filed: Result<(Value,), sqlx::Error> = sqlx::query_as("select public.mportal_request_statement_resend($1)")
        .bind(month)
        .fetch_one(&mut *tx)
        .await;
    let filed = match filed {
        Ok((filed,)) => filed,
        Err(e) => {
            let refusal = e
                .as_database_error()
                .filter(|d| d.code().as_deref() == Some("P0001"))
                .map(|d| d.message().to_string());
            return match refusal {
                Some(reason) if CALLER_ERRORS.contains(&reason.as_str()) => {
                    Err(error(StatusCode::BAD_REQUEST, &reason))
                }
                _ => {
                    tracing::error!(error = %e, "statement re-send: filing failed");
                    Err(error(StatusCode::INTERNAL_SERVER_ERROR, "request_failed"))
                }
            };
        }
    };
    tx.commit().await.map_err(|e| {
        tracing::error!(error = %e, "statement re-send: filing not committed");
        error(StatusCode::INTERNAL_SERVER_ERROR, "request_failed")
    })?;

    let text = |k: &str| filed.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    let request_id: Uuid = text("id")
        .parse()
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "request_failed"))?;
    let tenant_id: Uuid = text("tenant_id")
        .parse()
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "request_failed"))?;
    let filed_month = NaiveDate::parse_from_str(&text("month"), "%Y-%m-%d").unwrap_or(month);
    let email = text("email");
    let provider = text("provider");
    let rows: Vec<Row> = filed
        .get("rows")
        .and_then(Value::as_array)
        .map(|r| r.iter().map(Row::from_json).collect())
        .unwrap_or_default();
    let month_label = filed_month.format("%B %Y").to_string();
    let funding = text("funding");
    let person = text("person");
    let mail = statement_email(&Statement {
        rows: &rows,
        funding: &funding,
        month_label: &month_label,
        provider: &provider,
        person: &person,
    });

    // 2. Queued as tracked email, as the service.
    let tracked = TrackedEmail {
        to: email.clone(),
        from: format!("{provider} <noreply@{SENDER_DOMAIN}>"),
        sender_domain: SENDER_DOMAIN.into(),
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        label: "statement-resend".into(),
        idempotency_key: tracked_email::key(&format!("statement-resend-{request_id}"), None),
        ref_type: "portal_request",
        ref_id: request_id,
        tenant_id,
        resend: true,
        requested_by: who.user_id,
        extra: Map::from_iter([("month".to_string(), json!(filed_month))]),
    };
    // Steps 2 and 3 run to the end once the request is filed, even if the app hangs up meanwhile (backgrounded,
    // out of signal): otherwise a filed request could be left with no email and nobody told, while for ten
    // minutes the app is told the request is already with the care team.
    let task_state = state.clone();
    let finishing = tokio::spawn(async move {
        let state = task_state;
        let queued = async {
            let mut tx = state.pool.begin().await?;
            as_service(&mut tx).await?;
            let id = tracked_email::enqueue(&mut tx, &tracked).await?;
            tx.commit().await?;
            Ok::<_, sqlx::Error>(id)
        }
        .await;
        if let Err(e) = &queued {
            tracing::error!(error = %e, "statement re-send: not queued");
            tracked_email::record_not_queued(&state, &tracked, "the statement could not be queued").await;
        }
        let configured = email_dispatch::configured(&state);

        // 3. What became of the request: tried twice, since the care team is told through it.
        let mut request_status = None;
        for attempt in 1..=2 {
            let outcome = async {
                let mut tx = state.pool.begin().await?;
                as_service(&mut tx).await?;
                let (outcome,): (Option<Value>,) =
                    sqlx::query_as("select public.statement_resend_outcome($1, $2, $3, $4, $5)")
                        .bind(request_id)
                        .bind(queued.is_ok())
                        .bind(configured)
                        .bind(queued.as_ref().ok())
                        .bind(queued.as_ref().err().map(|_| "enqueue_failed"))
                        .fetch_one(&mut *tx)
                        .await?;
                tx.commit().await?;
                Ok::<_, sqlx::Error>(outcome)
            }
            .await;
            match outcome {
                Ok(o) => {
                    request_status = Some(
                        o.and_then(|o| o.get("status").and_then(Value::as_str).map(str::to_string))
                            .unwrap_or_else(|| "pending".into()),
                    );
                    break;
                }
                Err(e) => tracing::error!(error = %e, attempt, "statement re-send: outcome not recorded"),
            }
        }
        (queued.map_err(|_| ()), configured, request_status)
    });
    let (queued, configured, request_status) = finishing.await.map_err(|e| {
        tracing::error!(error = %e, "statement re-send: the task failed");
        error(StatusCode::INTERNAL_SERVER_ERROR, "request_failed")
    })?;
    // Not recorded: the request is filed, but what became of it is not known. Said so, rather than "pending"
    // (which the app reads as "not set up, the care team will send it").
    let request_status = request_status.unwrap_or_else(|| "unknown".into());

    Ok(match queued {
        Ok(_) => (
            StatusCode::OK,
            Json(
                json!({ "ok": true, "request_id": request_id, "status": "queued", "emailed_to": email,
                         "delivery_configured": configured, "request_status": request_status }),
            ),
        ),
        Err(_) => (
            StatusCode::BAD_GATEWAY,
            Json(
                json!({ "ok": false, "request_id": request_id, "error": "email_not_queued",
                         "request_status": request_status }),
            ),
        ),
    })
}

async fn as_service(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>) -> Result<(), sqlx::Error> {
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '15s', true), \
                set_config('lock_timeout', '5s', true), set_config('jit', 'off', true)",
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}
