//! `send-family-access`: staff email a family contact their Family Portal link and access code.
//!
//! Ported from `supabase/functions/send-family-access`. Same requests and answers:
//!
//! - `{ family_user_id }`: the automatic access email when staff create a family record. Once per record (key
//!   `family-access-<id>-initial`): if it was already sent, or is still on its way, that is reported
//!   (`already_sent` / `already_queued`) and the token is not changed.
//! - `{ family_user_id, resend: true }`: "Send / Resend access email". A new token and a new email every time,
//!   unless another request for the same record went to the same address in the last 60 seconds (a double
//!   click), which is reported instead.
//!
//! The answer is `{ ok, status: "queued" | "already_sent" | "already_queued", emailed_to, message_id,
//! delivery_configured }`. Each send issues a new 90-day token, stored only as its hash, so the previous link
//! stops working. The email is tracked (`tracked_email`, `ref_type` family_portal_user), so the page shows its
//! delivery status. For a `platform_admin`, `company_admin` or `manager`, and only for a record of their own
//! organisation (`get_user_tenant_id`), as before.
//!
//! Different from the edge function, on purpose:
//!
//! - The check for an earlier send, the new token and the queued email are one transaction, under the tracked-email
//!   lock on the record (and a lock on its row). Two requests at once are decided one after the other, so they
//!   cannot both change the token (which left the first email carrying a dead link); and if the email cannot be
//!   queued, the token is not changed, so the link the contact already has keeps working (before, it was changed
//!   first and the contact was left with neither).
//! - A record whose request has not been approved (`approval_status` other than approved) is refused (409, with a
//!   sentence the page shows, `code` access_not_approved). Its token would not have opened the portal.
//! - A record whose participant has not consented to share their information with this contact is refused (409,
//!   with a sentence the page shows, `code` consent_required). Consent is either of the two records the schema
//!   keeps: a current consent to share with family (`has_active_consent(participant, 'share_information', null,
//!   'family', null)`, the question the staff page and `family-verify` ask before access is granted), or the
//!   participant's current choice for this contact (`family_portal_access`, `evidence_ref` the record's id,
//!   written by `mportal_set_family_access` when they choose in the app or staff record their choice on the
//!   contact's sharing setting). Each send is a new 90-day link (it also renews a record whose link has lapsed),
//!   so a consent withdrawn or expired since the record was created stops it; before, a resend after a
//!   withdrawal emailed a fresh link. Who is refused that the edge function emailed: a contact the participant
//!   nominated in the app, once approved, until the participant has chosen what to share with them (the schema
//!   says nothing is shared until they do); and a contact staff added for a participant with neither record
//!   (one created before the staff page asked for consent, or whose consent has since been withdrawn or has
//!   expired). A record with no participant is not asked about.
//! - The link is built on the app's own address (`SITE_URL`). Where that is not set nothing is sent (503
//!   `site_url_not_configured`); the edge function sent a relative link that opened nothing.
//! - A failure never carries the database's own error text.
//! - The body is read only once the caller has been checked (live session, role, organisation, in a transaction
//!   ended before the read and checked again after it), and may be at most 64 KB (413 `Request too large`).
//! - Origins are the service's `ALLOWED_ORIGINS`; the edge function allowed any.
//!
//! Kept on purpose: the token travels in the link's query string, as before. The portal page takes it out of the
//! address bar and history as soon as it has read it.

use super::family;
use super::{FAMILY_BODY_BYTES, FnError, has_any_role, service_transaction, signed_in, tenant_writable};
use crate::auth::{Caller, SignedIn};
use crate::templates::{FamilyAccess, family_access};
use crate::tracked_email::{self, Prior, TrackedEmail};
use crate::{AppState, email_dispatch, error::ApiError};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

const SENDER_DOMAIN: &str = "notify.prtcas.com.au";
const STAFF_ROLES: [&str; 3] = ["company_admin", "platform_admin", "manager"];
/// A re-send this soon after another request for the same record, to the same address, reports that request.
const RESEND_WINDOW_SECONDS: i64 = 60;

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

fn internal(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "send-family-access failed on a database error");
    error(StatusCode::INTERNAL_SERVER_ERROR, "internal_error")
}

/// Whether the participant has consented to their information being shared with this contact, in either of the
/// two ways the schema records it:
///
/// - a consent to share their information with family (`share_information`, shared with `family`): the question
///   the staff page asks before it creates a record, and `family-verify` before it grants access;
/// - their choice for this contact (`family_portal_access`, shared with `family`, `evidence_ref` the record's id):
///   what `mportal_set_family_access` writes when the participant chooses what to share in the app, or staff
///   record that choice from paper or verbal consent. The schema's own withdrawal (`mportal_revoke_family_access`)
///   closes exactly these records.
///
/// Either must be current (not withdrawn, not expired). Asked as the service (the schema's function recognises
/// the service by its claim, which a service transaction does not otherwise carry; the claim is set for this
/// question only).
async fn family_consent(
    tx: &mut Transaction<'_, Postgres>,
    participant: Uuid,
    contact: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query("select set_config('request.jwt.claim.role', 'service_role', true)")
        .execute(&mut **tx)
        .await?;
    let consented: Option<bool> = sqlx::query_scalar(
        "select public.has_active_consent($1, 'share_information', null, 'family', null) \
             or exists (select 1 from public.client_consents c \
                         where c.client_id = $1 and c.consent_type = 'family_portal_access' \
                           and c.share_with_kind = 'family' and c.evidence_ref = $2::text \
                           and c.revoked_at is null and (c.expires_at is null or c.expires_at > now()))",
    )
    .bind(participant)
    .bind(contact)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("select set_config('request.jwt.claim.role', '', true)")
        .execute(&mut **tx)
        .await?;
    Ok(consented == Some(true))
}

/// A transaction as the service for a caller whose session is live and who may send access emails, with their
/// organisation; or the refusal for one who may not.
async fn staff_transaction(state: &AppState, who: SignedIn) -> Result<(Transaction<'_, Postgres>, Uuid), FnError> {
    let mut tx = service_transaction(state, who)
        .await
        .map_err(internal)?
        .ok_or_else(|| error(StatusCode::UNAUTHORIZED, "Unauthorized"))?;
    if !has_any_role(&mut tx, who.user_id, &STAFF_ROLES)
        .await
        .map_err(internal)?
    {
        return Err(error(StatusCode::FORBIDDEN, "Admin/manager only"));
    }
    let tenant: Option<Uuid> = sqlx::query_scalar("select public.get_user_tenant_id($1)")
        .bind(who.user_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(internal)?;
    let Some(tenant) = tenant else {
        return Err(error(StatusCode::FORBIDDEN, "No tenant"));
    };
    // SEC6: not while the organisation's subscription has ended (read-only or closed), as the edge function
    tenant_writable(&mut tx, Some(tenant)).await?;
    Ok((tx, tenant))
}

/// `POST /functions/v1/send-family-access`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    request: Request,
) -> Result<Json<Value>, FnError> {
    // Who is asking, before anything else (the body is read only after).
    let anonymous = matches!(&caller, Ok(c) if c.signed_in.is_none());
    let Some(who) = signed_in(caller) else {
        return Err(if anonymous {
            error(StatusCode::UNAUTHORIZED, "Authentication required")
        } else {
            error(StatusCode::UNAUTHORIZED, "Unauthorized")
        });
    };
    // Checked in a transaction of its own, ended before the body is read so that no connection waits on a slow
    // body, and checked again in the transaction the work is done in.
    let (check, _) = staff_transaction(&state, who).await?;
    check.rollback().await.map_err(internal)?;
    let Ok(body) = axum::body::to_bytes(request.into_body(), FAMILY_BODY_BYTES).await else {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "Request too large"));
    };
    let (mut tx, tenant) = staff_transaction(&state, who).await?;
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid JSON"));
    };
    // as before: absent, null, false, 0 or "" is no id; anything else that is not a record id is not found
    let named = match body.get("family_user_id") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => None,
        Some(other) => Some(other.as_str().and_then(|s| Uuid::parse_str(s).ok())),
    };
    let not_found = || error(StatusCode::NOT_FOUND, "family_user_not_found");
    let fid = match named {
        None => return Err(error(StatusCode::BAD_REQUEST, "family_user_id required")),
        Some(None) => return Err(not_found()),
        Some(Some(id)) => id,
    };
    let resend = body.get("resend") == Some(&Value::Bool(true));

    // One request per record at a time, from here to the commit: the record is read under the lock (and its row
    // locked), so a revocation or another send cannot slip in between the checks and the new token.
    tracked_email::lock(&mut tx, &format!("family_portal_user:{fid}"))
        .await
        .map_err(internal)?;
    type Record = (String, String, bool, bool, String, Option<Uuid>, Option<String>);
    let record: Option<Record> = sqlx::query_as(
        "select coalesce(f.email, ''), f.name, f.revoked_at is not null, coalesce(f.is_active, true), \
                coalesce(f.approval_status, 'approved'), f.client_id, c.name \
           from public.family_portal_users f left join public.clients c on c.id = f.client_id \
          where f.id = $1 and f.tenant_id = $2 \
            for update of f",
    )
    .bind(fid)
    .bind(tenant)
    .fetch_optional(&mut *tx)
    .await
    .map_err(internal)?;
    let Some((email, name, revoked, active, approval, client, participant)) = record else {
        return Err(not_found());
    };
    if revoked {
        return Err(error(StatusCode::CONFLICT, "access_revoked"));
    }
    if email.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "no_email_on_record"));
    }
    if approval != "approved" {
        return Err(FnError::with_body(
            StatusCode::CONFLICT,
            json!({
                "error": "this family member's request has not been approved yet. Approve it first, then send the access email.",
                "code": "access_not_approved",
            }),
        ));
    }
    if !active {
        return Err(error(StatusCode::CONFLICT, "access_inactive"));
    }
    if let Some(client) = client
        && !family_consent(&mut tx, client, fid).await.map_err(internal)?
    {
        return Err(FnError::with_body(
            StatusCode::CONFLICT,
            json!({
                "error": "the participant has not consented to share their information with this family member. Once they choose what to share in the app, or you record their choice in this contact's sharing setting (or a consent shared with family under Client Management → Consent), send the access email.",
                "code": "consent_required",
            }),
        ));
    }

    // Already sent or on its way: reported, and the token is left alone (changing it would kill the link that
    // email carries).
    let base_key = format!("family-access-{fid}-initial");
    let prior = if resend {
        tracked_email::recent_request(
            &mut tx,
            "family_portal_user",
            fid,
            tenant,
            &email,
            RESEND_WINDOW_SECONDS,
        )
        .await
    } else {
        tracked_email::prior_by_key(&mut tx, &base_key).await
    }
    .map_err(|e| {
        tracing::error!(error = %e, "send-family-access: earlier sends not checked");
        error(StatusCode::INTERNAL_SERVER_ERROR, "prior_send_check_failed")
    })?;
    let configured = email_dispatch::configured(&state);
    let reported = |status: &str, message_id: Option<String>| {
        Json(
            json!({ "ok": true, "status": status, "emailed_to": email, "message_id": message_id,
                     "delivery_configured": configured }),
        )
    };
    match prior {
        Prior::Sent(id) => return Ok(reported("already_sent", id)),
        Prior::InFlight(id) => return Ok(reported("already_queued", id)),
        Prior::Nothing => {}
    }

    let Some(site) = state.config.site_url.as_deref() else {
        return Err(FnError::with_body(
            StatusCode::SERVICE_UNAVAILABLE,
            json!({
                "error": "site_url_not_configured",
                "detail": "The app's address (SITE_URL) is not set, so no access link can be built.",
            }),
        ));
    };
    let organisation: Option<String> = sqlx::query_scalar("select name from public.tenants where id = $1")
        .bind(tenant)
        .fetch_optional(&mut *tx)
        .await
        .map_err(internal)?;
    let organisation = organisation
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "ProtectorCare".into());

    // The new token and the email that carries it, in one transaction: if the email cannot be queued, neither
    // happens, and the link the contact already has keeps working.
    let token = family::issue_token(&mut tx, fid).await.map_err(|e| {
        tracing::error!(error = %e, "send-family-access: no new token");
        error(StatusCode::INTERNAL_SERVER_ERROR, "token_issue_failed")
    })?;
    let link = family::access_link(site, &token);
    let mail = family_access(&FamilyAccess {
        organisation: &organisation,
        name: &name,
        participant: participant
            .as_deref()
            .filter(|p| !p.is_empty())
            .unwrap_or("your family member"),
        link: &link,
        token: &token,
    });
    let tracked = TrackedEmail {
        to: email.clone(),
        from: format!("{organisation} <noreply@{SENDER_DOMAIN}>"),
        sender_domain: SENDER_DOMAIN.into(),
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        label: "family-portal-access".into(),
        idempotency_key: tracked_email::key(&base_key, resend.then(|| Uuid::new_v4().to_string()).as_deref()),
        ref_type: "family_portal_user",
        ref_id: fid,
        tenant_id: tenant,
        resend,
        requested_by: who.user_id,
        extra: Map::new(),
    };
    // the transaction ends here either way (committed, or rolled back as it is dropped), so its locks are
    // released before a failure is recorded
    let queued = async {
        let id = tracked_email::enqueue(&mut tx, &tracked).await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(id)
    }
    .await;
    match queued {
        Ok(message_id) => Ok(Json(json!({
            "ok": true,
            "status": "queued",
            "emailed_to": email,
            "message_id": message_id,
            // queued is not sent: mail leaves only where sending is set up
            "delivery_configured": configured,
        }))),
        Err(e) => {
            tracing::error!(error = %e, family_user = %fid, "send-family-access: not queued");
            tracked_email::record_not_queued(&state, &tracked, "the access email could not be queued").await;
            Err(error(StatusCode::INTERNAL_SERVER_ERROR, "enqueue_failed"))
        }
    }
}
