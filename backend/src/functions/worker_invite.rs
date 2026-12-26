//! `worker-mobile-issue-invite`: staff invite a worker to the phone app. A 7-day link (a random token in
//! `worker_mobile_invites`) is emailed to the address on the worker's record.
//!
//! Ported from `supabase/functions/worker-mobile-issue-invite`. Same request (`{ employee_id }`, signed in) and
//! answer: `{ ok, invite_id, email_sent_to, email_queued, email_error, delivery_configured, setup_url }`. Who may
//! invite is unchanged: a manager, company administrator or platform administrator of the worker's own
//! organisation; or, for a worker of a subcontractor in a PRTCAS-managed space, an active owner or administrator
//! of that subcontractor (an approved space it has not left), and nobody else.
//!
//! The invitation is queued in-process as tracked email (`tracked_email`, idempotency key `wmi-{invite id}`),
//! from the platform's address as before (`templates::worker_mobile_invite`). `send-transactional-email` still
//! refuses this template, so a browser cannot send a sign-in link anywhere.
//!
//! Different from the edge function, on purpose:
//!
//! - `setup_url` (the link itself, which sets the worker's PIN and opens a session) goes back to a company or
//!   platform administrator of the organisation, the callers the schema lets read invite tokens (the
//!   `wmi_admin_all` policy), and, as the edge function had it, to the subcontractor's owner or administrator (no
//!   policy lets them read invites; kept so they can still hand a link over). A manager can still invite; their
//!   answer has `setup_url: null`, so the screens offer no "Copy link", and a manager cannot onboard a worker whose
//!   email is not delivered (no SES credentials, or a suppressed address) although the screens tell them to copy
//!   the link. This does not stop a manager taking over a worker's app access, in either of two ways: change the
//!   worker's email on the employee record and invite again; or link the employee record's `user_id` to a login
//!   of their own, open a worker session from it (`worker_mobile_session_from_login`) and set a new PIN
//!   (`worker-mobile-setup/set-pin`). Closing both needs the schema to stop managers changing `email` and `user_id`
//!   on a worker who has a PIN.
//! - Issuing an invite expires the worker's earlier unused ones (as Portals -> Remove does), so only the newest
//!   link works.
//! - A worker who is not an active employee cannot be invited (409); a deleted one is not found, as before.
//! - At most 5 invites per worker in 24 hours, 50 per caller in an hour and 200 per inviting organisation (the
//!   subcontractor, for its workers) in 24 hours (429), counted with the invite in one transaction, under a lock on
//!   the worker; a refused invite is not counted.
//! - The link is built on `SITE_URL`; with none configured nothing is issued (503), never a link to a guessed
//!   address.
//! - `delivery_configured` is whether this service can send email (its SES credentials).
//! - An address on the suppression list is not queued (`email_queued: false`, `email_error: "email not queued:
//!   email_suppressed"`), as `send-transactional-email` answered it; an address that is not one plain address
//!   is refused (400) before anything is issued.
//! - Requests are at most 4 KB, read once the caller's token has been checked and their session found live.
//!
//! Kept: administrators can still write and read invites, their tokens included, through the data API
//! (`wmi_admin_all`), so the rules above bind this function only.

use super::{
    FnError, SMALL_REQUEST_BYTES, has_any_role, hyphenated_uuid, read_body, service_transaction, session_live,
    tenant_writable,
};
use crate::tracked_email::{self, Sender, TrackedEmail};
use crate::{AppState, auth::Caller, email_dispatch, error::ApiError, templates, worker_auth};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use serde_json::{Map, Value, json};
use uuid::Uuid;

const SENDER_DOMAIN: &str = "notify.prtcas.com.au";
const TEMPLATE: &str = "worker-mobile-invite";
/// Invites one worker may be sent in a day.
pub(crate) const MAX_INVITES_PER_DAY: i64 = 5;
/// Invites one caller may send in an hour.
pub(crate) const MAX_INVITES_PER_CALLER_HOUR: i32 = 50;
/// Invites one organisation (a subcontractor, for its own workers) may send in a day.
pub(crate) const MAX_INVITES_PER_ORGANISATION_DAY: i32 = 200;

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

fn db(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "worker-mobile-issue-invite failed on a database error");
    error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to create invite")
}

/// `POST /functions/v1/worker-mobile-issue-invite` with `{ employee_id }`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    request: Request,
) -> Result<Json<Value>, FnError> {
    let who = match caller {
        Err(_) => return Err(error(StatusCode::UNAUTHORIZED, "Invalid session")),
        Ok(Caller { signed_in: None, .. }) => return Err(error(StatusCode::UNAUTHORIZED, "Missing authorization")),
        Ok(Caller {
            signed_in: Some(who), ..
        }) => who,
    };
    // a session that has ended is refused before its body is read
    if !session_live(&state, who).await.map_err(db)? {
        return Err(error(StatusCode::UNAUTHORIZED, "Invalid session"));
    }
    let Some(body) = read_body(request, SMALL_REQUEST_BYTES).await else {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "Request too large"));
    };
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid JSON"));
    };
    let Some(employee_id) = body
        .get("employee_id")
        .and_then(Value::as_str)
        .and_then(hyphenated_uuid)
    else {
        return Err(error(StatusCode::BAD_REQUEST, "employee_id required"));
    };
    let Some(site) = state.config.site_url.clone() else {
        tracing::error!("worker-mobile-issue-invite: SITE_URL is not configured, so no setup link can be made");
        return Err(error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Worker app invites are not available: the app's address is not configured",
        ));
    };
    let mut tx = service_transaction(&state, who)
        .await
        .map_err(db)?
        .ok_or_else(|| error(StatusCode::UNAUTHORIZED, "Invalid session"))?;

    // The worker first, then whose invite this is.
    type Employee = (Uuid, String, Option<String>, Option<Uuid>, bool);
    let employee: Option<Employee> = sqlx::query_as(
        "select tenant_id, coalesce(full_name, ''), nullif(btrim(email), ''), subcontractor_entity_id, is_active \
           from public.employees where id = $1 and deleted_at is null",
    )
    .bind(employee_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db)?;
    let Some((tenant_id, full_name, email, subcontractor, active)) = employee else {
        return Err(error(StatusCode::NOT_FOUND, "Employee not found"));
    };
    // the subcontractor's name for the email (none: the organisation's), the organisation whose invites these are
    // counted against, and whether this caller may see the link
    let (label, sender, may_see_link) = match subcontractor {
        Some(entity) => {
            // a PRTCAS-space worker: only an active owner or administrator of that subcontractor, in an activated
            // space of the worker's own organisation that it has not left
            let (member, in_space, label): (bool, bool, Option<String>) = sqlx::query_as(
                "select exists (select 1 from public.business_entity_members m \
                                 where m.entity_id = $1 and m.user_id = $2 and m.active and m.role in ('owner', 'admin')), \
                        exists (select 1 from public.business_entities b \
                                 where b.id = $1 and b.own_tenant_id is null and b.space_activated_at is not null \
                                   and b.exited_at is null and b.tenant_id = $3), \
                        (select coalesce(nullif(b.trading_name, ''), nullif(b.legal_name, '')) \
                           from public.business_entities b where b.id = $1)",
            )
            .bind(entity)
            .bind(who.user_id)
            .bind(tenant_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db)?;
            if !(member && in_space) {
                return Err(error(
                    StatusCode::FORBIDDEN,
                    "Only the subcontractor's owner can invite its workers",
                ));
            }
            (label, entity, true)
        }
        None => {
            let (caller_tenant, staff): (Option<Uuid>, Option<bool>) =
                sqlx::query_as("select public.get_user_tenant_id($1), public.is_tenant_staff($1)")
                    .bind(who.user_id)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(db)?;
            let Some(caller_tenant) = caller_tenant else {
                return Err(error(StatusCode::FORBIDDEN, "No tenant"));
            };
            if staff != Some(true) {
                return Err(error(StatusCode::FORBIDDEN, "Manager or admin role required"));
            }
            if caller_tenant != tenant_id {
                return Err(error(StatusCode::FORBIDDEN, "Employee not in your tenant"));
            }
            // wmi_admin_all: administrators of the organisation may read its invite tokens; managers may not
            let admin = has_any_role(&mut tx, who.user_id, &["company_admin", "platform_admin"])
                .await
                .map_err(db)?;
            (None, tenant_id, admin)
        }
    };
    // SEC6: not while the worker's organisation's subscription has ended (read-only or closed), as the edge function
    tenant_writable(&mut tx, Some(tenant_id)).await?;
    // as the edge function did, the organisation's own name when the subcontractor has none
    let organisation = match label {
        Some(label) => label,
        None => sqlx::query_scalar::<_, Option<String>>("select name from public.tenants where id = $1")
            .bind(tenant_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db)?
            .flatten()
            .unwrap_or_default(),
    };
    if !active {
        return Err(error(StatusCode::CONFLICT, "Employee is not active"));
    }
    let Some(email) = email else {
        return Err(error(StatusCode::BAD_REQUEST, "Employee has no email on file"));
    };
    if !email_dispatch::single_address(&email) {
        return Err(error(StatusCode::BAD_REQUEST, "Employee has no valid email on file"));
    }

    // One worker's invites are issued one at a time: the day's count, the expiry of the earlier ones and the new
    // one are a single step.
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('worker-mobile-invite:' || $1::text, 0))")
        .bind(employee_id)
        .execute(&mut *tx)
        .await
        .map_err(db)?;
    let today: i64 = sqlx::query_scalar(
        "select count(*) from public.worker_mobile_invites \
          where employee_id = $1 and created_at > now() - interval '1 day'",
    )
    .bind(employee_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db)?;
    if today >= MAX_INVITES_PER_DAY {
        return Err(error(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many invites for this worker in the last 24 hours. Try again later.",
        ));
    }
    // The caller's and the organisation's allowances, counted in this transaction: an invite refused here or later
    // is not counted.
    let within = worker_auth::within_limit(
        &mut tx,
        &who.user_id.to_string(),
        "worker-invite:caller",
        MAX_INVITES_PER_CALLER_HOUR,
        3600,
    )
    .await
    .map_err(db)?
        && worker_auth::within_limit(
            &mut tx,
            &sender.to_string(),
            "worker-invite:organisation",
            MAX_INVITES_PER_ORGANISATION_DAY,
            86_400,
        )
        .await
        .map_err(db)?;
    if !within {
        tracing::warn!(caller = %who.user_id, organisation = %sender, "worker-mobile-issue-invite: sending limit reached");
        return Err(error(
            StatusCode::TOO_MANY_REQUESTS,
            "Invite limit reached (50 an hour per person, 200 a day per organisation). Try again later.",
        ));
    }
    sqlx::query(
        "update public.worker_mobile_invites set expires_at = least(expires_at, now()) \
          where employee_id = $1 and used_at is null and expires_at > now()",
    )
    .bind(employee_id)
    .execute(&mut *tx)
    .await
    .map_err(db)?;
    let token = crate::signin::random_token();
    let invite_id: Uuid = sqlx::query_scalar(
        "insert into public.worker_mobile_invites (tenant_id, employee_id, invite_token, email_sent_to, created_by) \
         values ($1, $2, $3, $4, $5) returning id",
    )
    .bind(tenant_id)
    .bind(employee_id)
    .bind(&token)
    .bind(&email)
    .bind(who.user_id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db)?;
    tx.commit().await.map_err(db)?;

    // The invite exists from here on, whatever happens to its email: an administrator can hand the link over.
    let setup_url = format!("{site}/m/setup/{token}");
    let rendered = templates::worker_mobile_invite(&full_name, &organisation, &setup_url);
    let mail = TrackedEmail {
        to: email.clone(),
        from: format!("ProtectorCare <noreply@{SENDER_DOMAIN}>"),
        sender_domain: SENDER_DOMAIN.into(),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        label: TEMPLATE.into(),
        idempotency_key: format!("wmi-{invite_id}"),
        ref_type: "worker_mobile_invite",
        ref_id: invite_id,
        tenant_id,
        resend: false,
        requested_by: who.user_id,
        extra: Map::from_iter([("employee_id".to_string(), json!(employee_id))]),
    };
    // queued even if the caller hangs up meanwhile
    let task_state = state.clone();
    let queued = tokio::spawn(async move { queue(&task_state, &mail).await })
        .await
        .unwrap_or_else(|e| {
            tracing::error!(error = %e, "worker-mobile-issue-invite: the email task failed");
            Err("email not queued")
        });
    let (email_queued, email_error) = match queued {
        Ok(()) => (true, None),
        Err(why) => (false, Some(why)),
    };
    Ok(Json(json!({
        "ok": true,
        "invite_id": invite_id,
        "email_sent_to": email,
        "email_queued": email_queued,
        "email_error": email_error,
        "delivery_configured": email_dispatch::configured(&state),
        "setup_url": may_see_link.then_some(setup_url),
    })))
}

/// Queue the invitation, unless its address is on the suppression list. `Err`: why it was not queued, for the
/// answer.
async fn queue(state: &AppState, mail: &TrackedEmail) -> Result<(), &'static str> {
    let attempt = async {
        let mut tx = state.pool.begin().await?;
        super::as_service(&mut tx).await?;
        let suppressed: bool =
            sqlx::query_scalar("select exists (select 1 from public.suppressed_emails where email = lower($1))")
                .bind(&mail.to)
                .fetch_one(&mut *tx)
                .await?;
        if suppressed {
            sqlx::query(
                "insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key, metadata) \
                 values ($1, $2, $3, 'suppressed', $4, $5)",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(&mail.label)
            .bind(&mail.to)
            .bind(&mail.idempotency_key)
            .bind(json!({ "ref_type": mail.ref_type, "ref_id": mail.ref_id, "tenant_id": mail.tenant_id }))
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            return Ok(false);
        }
        tracked_email::enqueue_from(&mut tx, mail, Sender::Platform).await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(true)
    };
    match attempt.await {
        Ok(true) => Ok(()),
        Ok(false) => Err("email not queued: email_suppressed"),
        Err(e) => {
            tracing::error!(error = %e, invite = %mail.ref_id, "worker invite email not queued");
            tracked_email::record_not_queued(state, mail, "the invitation could not be queued").await;
            Err("email not queued")
        }
    }
}
