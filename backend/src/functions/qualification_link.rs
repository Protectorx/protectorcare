//! `qualification-signed-url`: an auditor opens a worker's qualification document (a licence, a screening check)
//! from the Auditor Portal's Employees tab.
//!
//! Ported from `supabase/functions/qualification-signed-url`. Same request (`{ qualification_id }`) and answer
//! (`{ signed_url, expires_in: 900 }`, a link for fifteen minutes); refusals are `{ error }` with the edge
//! function's statuses and words.
//!
//! Who may: a signed-in auditor whose live assignment is with the organisation of the qualification's worker,
//! by the rule the tab's own list uses. The list comes from `list_employee_qualifications_for_auditor`, whose
//! gate is `_auditor_live_assignment` (status `active` or `result_submitted`, in an organisation with both the
//! Auditor Portal and Compliance Docs modules on). This asks that same function, as the caller, whether it shows
//! this qualification: View opens exactly what the list shows, and nothing else.
//!
//! The document's stored path must lie in the qualification's own `{tenant}/{employee}/` folder (the edge
//! function's `qualificationPathOk`, `crate::storage_path`), because the link is made with the service's rights.
//!
//! Different from the edge function, on purpose:
//!
//! - The branch for the organisation's administrators and managers is gone. It read a `tenant_id` column that
//!   `user_roles` does not have, so it never admitted anyone; no screen relies on it (staff open qualification
//!   documents through storage directly, under the bucket's own policy).
//! - The auditor's gate is the list's (above). An assignment in `result_submitted` can open what it is shown
//!   (it was refused), and once the organisation turns the Auditor Portal or Compliance Docs module off nothing
//!   can be opened (an auditor holding an id could still have links made).
//! - Nothing about a qualification is said to a caller whose list would not show it, not even whether it exists:
//!   no such qualification, a deleted one, one whose worker is missing or in another organisation, and one the
//!   caller may not see are all 403 `Forbidden` (the edge function answered 404 `Qualification not found` for
//!   the first ones, to anyone signed in). Whether it has a document is likewise said only to a caller who may
//!   see it.
//! - Every open is recorded in `audit_logs` (`auditor_document_opened`, as the schema records an auditor's open
//!   of any other worker document: `auditor_open_worker_document`), in the transaction that makes the link, so
//!   an open is recorded only if a link is given. The edge function recorded nothing.
//! - A database failure while checking is 500, not a silent 403.
//! - The link is to this service, at `SITE_URL` (see `crate::storage`), and a file the upload scan is holding
//!   back is refused here (500, as for any link that cannot be made) instead of being linked to.
//! - The request is read only once the caller has been checked, and may be at most 4 KB (413 otherwise).
//! - Browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed
//!   any).

use super::{FnError, SMALL_REQUEST_BYTES, as_service, hyphenated_uuid, read_body, service_transaction};
use crate::{AppState, auth::Caller, db, error::ApiError, storage, storage_path};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use serde_json::{Value, json};
use uuid::Uuid;

const BUCKET: &str = "qualification-documents";
/// How long a link lasts.
const LINK_SECONDS: i64 = 900;

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

fn internal(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "qualification-signed-url: database error");
    error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
}

/// `POST /functions/v1/qualification-signed-url`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    request: Request,
) -> Result<Json<Value>, FnError> {
    let caller = caller.map_err(|_| error(StatusCode::UNAUTHORIZED, "Invalid session"))?;
    let Some(who) = caller.signed_in else {
        return Err(error(StatusCode::UNAUTHORIZED, "Unauthorized"));
    };
    let Some(body) = read_body(request, SMALL_REQUEST_BYTES).await else {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "Request too large"));
    };
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid JSON"));
    };
    let Some(qualification) = body
        .get("qualification_id")
        .and_then(Value::as_str)
        .and_then(hyphenated_uuid)
    else {
        return Err(error(StatusCode::BAD_REQUEST, "qualification_id required"));
    };

    // The qualification, and its worker's organisation (which must be its own), as the service once the caller's
    // session is confirmed live. Nothing is said about it until the caller is found to be shown it.
    let Some(mut tx) = service_transaction(&state, who).await.map_err(internal)? else {
        return Err(error(StatusCode::UNAUTHORIZED, "Invalid session"));
    };
    let found: Option<(Uuid, Uuid, Option<String>, String)> = sqlx::query_as(
        "select q.tenant_id, q.employee_id, q.document_url, q.qualification_type::text \
           from public.employee_qualifications q \
           join public.employees e on e.id = q.employee_id and e.tenant_id = q.tenant_id \
          where q.id = $1 and q.deleted_at is null",
    )
    .bind(qualification)
    .fetch_optional(&mut *tx)
    .await
    .map_err(internal)?;
    tx.commit().await.map_err(internal)?;

    // Would the caller's own list show it? Asked as the caller, and asked also when there is no such
    // qualification, so that the answer takes the same course either way.
    let employee = found.as_ref().map_or(Uuid::nil(), |(_, employee, ..)| *employee);
    let mut tx = db::begin(&state.pool, &caller).await.map_err(|e| match e {
        ApiError::Database(e) => internal(e),
        _ => error(StatusCode::UNAUTHORIZED, "Invalid session"),
    })?;
    let (shown,): (bool,) = sqlx::query_as(
        "select exists (select 1 from public.list_employee_qualifications_for_auditor($1) l where l.id = $2)",
    )
    .bind(employee)
    .bind(qualification)
    .fetch_one(&mut *tx)
    .await
    .map_err(internal)?;
    let Some((tenant, employee, document, kind)) = found.filter(|_| shown) else {
        return Err(error(StatusCode::FORBIDDEN, "Forbidden"));
    };

    let Some(path) = document.filter(|p| !p.is_empty()) else {
        return Err(error(StatusCode::NOT_FOUND, "No document on this qualification"));
    };
    if !storage_path::qualification_path_ok(&path, tenant, employee) {
        return Err(error(
            StatusCode::CONFLICT,
            "Document path does not belong to this qualification",
        ));
    }

    // The link and the record of the open, in the same transaction, as the service (the caller has been found to
    // be shown this qualification; who the caller is stays known): an open is recorded only if a link is given.
    as_service(&mut tx).await.map_err(internal)?;
    let (assignment,): (Option<Uuid>,) = sqlx::query_as("select (public._auditor_live_assignment()).id")
        .fetch_one(&mut *tx)
        .await
        .map_err(internal)?;
    let url = match storage::sign_link_in(&mut tx, &state, BUCKET, &path, LINK_SECONDS, None).await {
        Ok(url) => url,
        Err(e) => {
            // the transaction is dropped unfinished: nothing is recorded
            tracing::error!(error = %e, %qualification, "qualification-signed-url: no link made");
            return Err(error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not generate signed URL",
            ));
        }
    };
    sqlx::query(
        "insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data) \
         values ($1, $2, 'auditor_document_opened', 'employee_qualifications', $3, \
                 jsonb_build_object('tier', 1, 'access', 'read_only', 'assignment_id', $4::uuid, \
                                    'employee_id', $5::uuid, 'bucket', $6::text, 'qualification_type', $7::text))",
    )
    .bind(tenant)
    .bind(who.user_id)
    .bind(qualification)
    .bind(assignment)
    .bind(employee)
    .bind(BUCKET)
    .bind(&kind)
    .execute(&mut *tx)
    .await
    .map_err(internal)?;
    tx.commit().await.map_err(internal)?;
    Ok(Json(json!({ "signed_url": url, "expires_in": LINK_SECONDS })))
}
