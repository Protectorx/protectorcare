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
//! - A database failure while checking is 500, not a silent 403.
//! - Whether the qualification has a document is said only to a caller who may see the qualification.
//! - The link is to this service (see `crate::storage`), and a file the upload scan is holding back is refused
//!   here (500, as for any link that cannot be made) instead of being linked to.
//! - Browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed
//!   any).

use super::{FnError, hyphenated_uuid, service_transaction};
use crate::{AppState, auth::Caller, db, error::ApiError, storage, storage_path};
use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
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
    body: Bytes,
) -> Result<Json<Value>, FnError> {
    let caller = caller.map_err(|_| error(StatusCode::UNAUTHORIZED, "Invalid session"))?;
    let Some(who) = caller.signed_in else {
        return Err(error(StatusCode::UNAUTHORIZED, "Unauthorized"));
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

    // The qualification, and its worker's organisation (which must be its own).
    let Some(mut tx) = service_transaction(&state, who).await.map_err(internal)? else {
        return Err(error(StatusCode::UNAUTHORIZED, "Invalid session"));
    };
    let found: Option<(Uuid, Uuid, Option<String>)> = sqlx::query_as(
        "select q.tenant_id, q.employee_id, q.document_url \
           from public.employee_qualifications q \
           join public.employees e on e.id = q.employee_id and e.tenant_id = q.tenant_id \
          where q.id = $1 and q.deleted_at is null",
    )
    .bind(qualification)
    .fetch_optional(&mut *tx)
    .await
    .map_err(internal)?;
    tx.commit().await.map_err(internal)?;
    let Some((tenant, employee, document)) = found else {
        return Err(error(StatusCode::NOT_FOUND, "Qualification not found"));
    };

    // Would the caller's own list show it? Asked as the caller.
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
    tx.commit().await.map_err(internal)?;
    if !shown {
        return Err(error(StatusCode::FORBIDDEN, "Forbidden"));
    }

    let Some(path) = document.filter(|p| !p.is_empty()) else {
        return Err(error(StatusCode::NOT_FOUND, "No document on this qualification"));
    };
    if !storage_path::qualification_path_ok(&path, tenant, employee) {
        return Err(error(
            StatusCode::CONFLICT,
            "Document path does not belong to this qualification",
        ));
    }
    match storage::sign_link(&state, BUCKET, &path, LINK_SECONDS, None).await {
        Ok(url) => Ok(Json(json!({ "signed_url": url, "expires_in": LINK_SECONDS }))),
        Err(e) => {
            tracing::error!(error = %e, %qualification, "qualification-signed-url: no link made");
            Err(error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not generate signed URL",
            ))
        }
    }
}
