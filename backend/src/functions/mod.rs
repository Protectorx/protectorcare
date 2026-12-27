//! The server-side functions the app calls by name at `/functions/v1/<name>`, ported from the edge functions in
//! `supabase/functions`. Each keeps the request and response shapes the screens already use. A name that has not
//! been ported yet answers 404.

mod auto_reorder;
mod calendar_feed;
mod compliance_business_profile;
mod compliance_identity;
mod compliance_verify_email;
mod demo_data;
mod demo_request;
mod demo_seed;
mod family;
mod family_chat;
mod family_data;
mod family_feedback;
mod ndis;
mod onboard;
mod participant_reports;
mod payslips;
mod portal_document;
mod price_catalogue;
mod price_guide;
mod print_document;
mod provider_register;
mod public_api;
mod qualification_link;
mod rate_limit;
mod reports;
mod send_family_access;
mod ses_feedback;
mod statement_resend;
mod submit_form;
mod super_batch;
mod transactional;
mod trial_plan;
mod unsubscribe;
mod worker_invite;
mod worker_pin_verify;
mod worker_setup;

pub(crate) use compliance_business_profile::{LogoSweep, sweep_old_logos_between};
pub(crate) use price_catalogue::Cache as PriceCatalogueCache;
pub(crate) use rate_limit::RateLimiter;
pub(crate) use ses_feedback::MAX_CERTIFICATE_FETCHES;
pub(crate) use submit_form::{MAX_FORM_DOCUMENTS_IN_PROGRESS, MAX_FORMS_BEING_CHECKED, NetworkTurns};

use crate::AppState;
use crate::auth::{Caller, SignedIn};
use crate::error::ApiError;
use axum::extract::DefaultBodyLimit;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};

/// The largest body the family portal's functions read: their longest field is a 2,000-character message or note.
/// Their credential (a legacy access token) is in the body, so it must be read before the caller is known.
/// `send-family-access` takes the same limit, but reads its body itself, once the caller has been checked.
pub(crate) const FAMILY_BODY_BYTES: usize = 64 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/rate-limit", post(rate_limit::handle))
        .route("/atomic-onboard", post(onboard::handle))
        .route("/provider-portal", post(ndis::provider_portal))
        .route("/ndis-admin", post(ndis::admin))
        .route(
            "/integration-health",
            get(reports::integration_health).post(reports::integration_health),
        )
        .route(
            "/security-scan",
            get(reports::security_scan).post(reports::security_scan),
        )
        .route("/sitemap-xml", get(reports::sitemap_xml))
        // public: a private calendar feed, opened only by the token in its path (P11)
        .route("/calendar-feed/{token}", get(calendar_feed::handle))
        // public: the national price limits only (no organisation's data), served from memory
        .route("/ndis-price-catalogue", get(price_catalogue::handle))
        .route("/generate-payslip", post(payslips::generate))
        .route("/deliver-payslips", post(payslips::deliver))
        .route("/mportal-statement-resend", post(statement_resend::handle))
        .route("/send-transactional-email", post(transactional::send))
        .route("/public-api/{*rest}", get(public_api::handle).post(public_api::handle))
        .route("/auto-reorder", post(auto_reorder::handle))
        // reads its request itself (at most `SMALL_REQUEST_BYTES`): which action decides what it may do
        .route("/seed-demo-data", post(demo_data::handle))
        // These read their requests themselves, once the caller has been checked, each with its own limit
        // (`SMALL_REQUEST_BYTES`; a 15 MB report as base64 for participant-reports).
        .route("/qualification-signed-url", post(qualification_link::handle))
        .route("/mportal-document-url", post(portal_document::handle))
        .route("/participant-reports", post(participant_reports::handle))
        .route("/trial-set-plan", post(trial_plan::handle))
        .route("/submit-super-batch", post(super_batch::handle))
        .route("/fetch-ndis-price-guide", post(price_guide::handle))
        .route("/submit-demo-request", post(demo_request::handle))
        // reads its request itself (at most `SMALL_REQUEST_BYTES`), once the caller has been checked
        .route("/refresh-provider-register", post(provider_register::handle))
        // The public forms: reads its request itself, within its own limits (a 10 MB document at most).
        .route(
            "/submit-form",
            post(submit_form::handle).layer(DefaultBodyLimit::max(submit_form::MAX_REQUEST_BYTES)),
        )
        .route(
            "/family-portal-data",
            post(family_data::handle).layer(DefaultBodyLimit::max(FAMILY_BODY_BYTES)),
        )
        .route(
            "/family-portal-chat",
            post(family_chat::handle).layer(DefaultBodyLimit::max(FAMILY_BODY_BYTES)),
        )
        .route(
            "/family-portal-feedback",
            post(family_feedback::handle).layer(DefaultBodyLimit::max(FAMILY_BODY_BYTES)),
        )
        // reads its body itself, once the caller has been checked (at most `FAMILY_BODY_BYTES`)
        .route("/send-family-access", post(send_family_access::handle))
        .route("/print-document", post(print_document::handle))
        .route(
            "/preview-transactional-email",
            get(transactional::preview).post(transactional::preview),
        )
        .route("/public-signup", post(crate::account::sign_up))
        .route("/ses-sns-events", post(ses_feedback::handle))
        .route(
            "/handle-email-unsubscribe",
            get(unsubscribe::check).post(unsubscribe::unsubscribe),
        )
        // The worker phone app's sign-in. Each reads its own small request (`SMALL_REQUEST_BYTES`); the invite only
        // once the caller has been checked.
        .route("/worker-mobile-pin-verify", post(worker_pin_verify::handle))
        .route("/worker-mobile-issue-invite", post(worker_invite::handle))
        .route(
            "/worker-mobile-setup/complete",
            post(worker_setup::complete).fallback(worker_setup::not_found),
        )
        .route(
            "/worker-mobile-setup/send-code",
            post(worker_setup::send_code).fallback(worker_setup::not_found),
        )
        .route(
            "/worker-mobile-setup/verify-code",
            post(worker_setup::verify_code).fallback(worker_setup::not_found),
        )
        .route(
            "/worker-mobile-setup/set-pin",
            post(worker_setup::set_pin).fallback(worker_setup::not_found),
        )
        // The compliance-template buyers' identity and business details. Each reads its own request (at most
        // `SMALL_REQUEST_BYTES`; `compliance_business_profile::MAX_BODY_BYTES`): the credential is in the body.
        .route("/compliance-verify-email", post(compliance_verify_email::handle))
        .route(
            "/compliance-business-profile",
            post(compliance_business_profile::handle),
        )
        .route("/worker-mobile-setup", any(worker_setup::not_found))
        .route("/worker-mobile-setup/{*rest}", any(worker_setup::not_found))
}

/// The signed-in user behind a request, or `None` for an anonymous caller or a token this service does not accept.
pub(crate) fn signed_in(caller: Result<Caller, ApiError>) -> Option<SignedIn> {
    caller.ok().and_then(|c| c.signed_in)
}

/// A transaction as the service (`service_role`), for a function that must act beyond the caller's own rights,
/// opened only once the caller's session is confirmed live. `Ok(None)`: the session has ended (signed out,
/// expired, or the account banned or deleted), which the function answers as it answers no token at all.
///
/// The service's own time limits apply, so a request that waits on a lock or runs long gives up instead of
/// holding a connection, and just-in-time compilation is off as for every request (see `db::begin`).
pub(crate) async fn service_transaction(
    state: &AppState,
    who: SignedIn,
) -> Result<Option<Transaction<'_, Postgres>>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    let (active,): (bool,) = sqlx::query_as("select auth.session_active($1, $2)")
        .bind(who.session_id)
        .bind(who.user_id)
        .fetch_one(&mut *tx)
        .await?;
    if !active {
        return Ok(None);
    }
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '15s', true), \
                set_config('lock_timeout', '5s', true), set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(Some(tx))
}

/// What SEC6's edge functions say when the organisation's subscription has ended (`_shared/tenant-access.ts`).
pub(crate) const READ_ONLY_MESSAGE: &str = "Your organisation's subscription has ended, so its records can be viewed and downloaded but not changed. Renew in Settings > Subscription.";

/// SEC6: an organisation whose subscription has ended (read-only for 30 days, then closed) creates and changes no
/// records. The schema holds a signed-in login to that (`tg_tenant_read_only_guard`), but a function that acts as
/// the service has no signed-in login in the database, so it asks here before it writes for the organisation, with
/// the edge functions' answer (`checkTenantWritable`): 403 `organisation_read_only`. No organisation: nothing to
/// hold. Fails closed: a check that fails refuses, 500 `entitlement_check_failed`.
pub(crate) async fn tenant_writable(
    tx: &mut Transaction<'_, Postgres>,
    tenant: Option<uuid::Uuid>,
) -> Result<(), FnError> {
    tenant_writable_saying(tx, tenant, READ_ONLY_MESSAGE).await
}

/// `tenant_writable`, with the message for a caller who is not one of the organisation's own (a member of the
/// public, a subcontractor filing into a participant's record).
pub(crate) async fn tenant_writable_saying(
    tx: &mut Transaction<'_, Postgres>,
    tenant: Option<uuid::Uuid>,
    message: &str,
) -> Result<(), FnError> {
    let Some(tenant) = tenant else {
        return Ok(());
    };
    match sqlx::query_scalar::<_, Option<bool>>("select public.tenant_access_open($1)")
        .bind(tenant)
        .fetch_one(&mut **tx)
        .await
    {
        Ok(Some(true)) => Ok(()),
        Ok(_) => Err(FnError::with_body(
            StatusCode::FORBIDDEN,
            json!({ "error": "organisation_read_only", "message": message }),
        )),
        Err(e) => {
            tracing::error!(error = %e, tenant = %tenant, "the organisation's access could not be checked");
            Err(FnError::with_body(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "entitlement_check_failed",
                        "message": "Could not check your organisation's subscription; try again." }),
            ))
        }
    }
}

/// Make an open transaction the service's (`service_role`), with the service's time limits, for work that has
/// already established who may ask for it.
pub(crate) async fn as_service(tx: &mut Transaction<'_, Postgres>) -> Result<(), sqlx::Error> {
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '15s', true), \
                set_config('lock_timeout', '5s', true), set_config('jit', 'off', true)",
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Make an open transaction the caller's again after a step as the service (`as_service`), with the caller's time
/// limit: the caller's claims were never taken away, so the schema's policies apply to the caller once more.
pub(crate) async fn as_caller(tx: &mut Transaction<'_, Postgres>, caller: &Caller) -> Result<(), sqlx::Error> {
    sqlx::query("select set_config('role', $1, true), set_config('statement_timeout', $2, true)")
        .bind(caller.role.as_str())
        .bind(caller.role.statement_timeout())
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Whether a signed-in caller's session is still live, for a function that must know before it reads a large
/// body (`db::begin` asks the same when a transaction is opened).
pub(crate) async fn session_live(state: &AppState, who: SignedIn) -> Result<bool, sqlx::Error> {
    let (active,): (bool,) = sqlx::query_as("select auth.session_active($1, $2)")
        .bind(who.session_id)
        .bind(who.user_id)
        .fetch_one(&state.pool)
        .await?;
    Ok(active)
}

/// The most a request to a function that is asked about one id may carry.
pub(crate) const SMALL_REQUEST_BYTES: usize = 4 * 1024;

/// A request's body, read only once the function has checked its caller: `None` if it is larger than `limit`
/// (or did not arrive whole).
pub(crate) async fn read_body(request: axum::extract::Request, limit: usize) -> Option<axum::body::Bytes> {
    axum::body::to_bytes(request.into_body(), limit).await.ok()
}

/// How long a small request (a form's few fields) may take to arrive.
pub(crate) const SMALL_RECEIVE_LIMIT: std::time::Duration = std::time::Duration::from_secs(10);

/// Why a request's body was not read.
pub(crate) enum Unread {
    /// Larger than the limit, or it did not arrive whole.
    TooLarge,
    /// It did not arrive in time.
    TooSlow,
}

/// A request's body, at most `limit` bytes, arriving within `within`. The sender decides how long a body takes, so
/// nothing the service has few of (a database connection, a transaction) may be held while it is read.
pub(crate) async fn receive(
    body: axum::body::Body,
    limit: usize,
    within: std::time::Duration,
) -> Result<axum::body::Bytes, Unread> {
    match tokio::time::timeout(within, axum::body::to_bytes(body, limit)).await {
        Ok(Ok(bytes)) => Ok(bytes),
        Ok(Err(_)) => Err(Unread::TooLarge),
        Err(_) => Err(Unread::TooSlow),
    }
}

/// An id written as the app writes them (`8-4-4-4-12` hexadecimal digits), as the edge functions checked it.
pub(crate) fn hyphenated_uuid(text: &str) -> Option<uuid::Uuid> {
    let bytes = text.as_bytes();
    let shaped = bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_hexdigit(),
        });
    if shaped { uuid::Uuid::parse_str(text).ok() } else { None }
}

/// Equality that takes as long whatever the content, for comparing a presented key with a secret.
pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        diff |= usize::from(a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0xff));
    }
    diff == 0
}

/// Whether a database error is a function's own refusal (`raise exception '<code>'`) carrying this code.
pub(crate) fn raised(e: &sqlx::Error, code: &str) -> bool {
    e.as_database_error()
        .is_some_and(|d| d.code().as_deref() == Some("P0001") && d.message().contains(code))
}

/// Whether a user holds one of these roles in `user_roles`: since MPW1 the roles that apply to them now (their active
/// organisation's, and the ones that belong to no organisation).
pub(crate) async fn has_any_role(
    tx: &mut Transaction<'_, Postgres>,
    user: uuid::Uuid,
    roles: &[&str],
) -> Result<bool, sqlx::Error> {
    let (held,): (bool,) =
        sqlx::query_as("select exists (select 1 from public.user_roles where user_id = $1 and role::text = any($2))")
            .bind(user)
            .bind(roles)
            .fetch_one(&mut **tx)
            .await?;
    Ok(held)
}

/// An answer in the shape the edge functions used: a status and a JSON body, usually `{ error, detail }`.
#[derive(Debug)]
pub(crate) struct FnError {
    status: StatusCode,
    body: Value,
}

impl FnError {
    pub(crate) fn new(status: StatusCode, error: &str, detail: Option<&str>) -> Self {
        let mut body = json!({ "error": error });
        if let Some(detail) = detail {
            body["detail"] = json!(detail);
        }
        Self { status, body }
    }
    pub(crate) fn with_body(status: StatusCode, body: Value) -> Self {
        Self { status, body }
    }
    pub(crate) fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "Unauthorized", None)
    }
}

impl From<sqlx::Error> for FnError {
    fn from(e: sqlx::Error) -> Self {
        // The cause goes to the log, never to the caller.
        tracing::error!(error = %e, "function failed on a database error");
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error", None)
    }
}

impl IntoResponse for FnError {
    fn into_response(self) -> Response {
        (self.status, Json(self.body)).into_response()
    }
}
