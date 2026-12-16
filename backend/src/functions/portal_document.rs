//! `mportal-document-url`: a participant, or a family member with full access, opens a document the provider
//! has shared with them, from the care app's Documents screen.
//!
//! Ported from `supabase/functions/mportal-document-url`. Same request (`{ document_id }`) and answer (`{ url,
//! name, expires_in: 300 }`: a link for five minutes that saves the file under its own name); refusals are `{
//! error }` with the edge function's codes and statuses.
//!
//! The decision is the database's: `mportal_document_access` runs as the caller, with the same consent rules as
//! every other `mportal_*` function (the participant, or a family contact with full access; only shared, filed
//! documents of their own participant, under `client-docs/{tenant}/{client}/`), and records the open in
//! `audit_logs`. Only then is the link made, with the service's rights (`crate::storage`).
//!
//! Different from the edge function, on purpose:
//!
//! - The open is recorded only if a link is given: the access check, its audit entry and the link are one
//!   transaction, committed once the link is made. When no link can be made (502 `file_unavailable`) nothing is
//!   recorded; the edge function's log showed an open that never happened.
//! - A file the upload scan is holding back (not yet clean where its bucket requires it, or found infected) is
//!   `file_unavailable`. The edge function signed it without asking the scan; the link itself also re-checks
//!   when it is used.
//! - A session that has ended, and an access token that is invalid or has expired, are `unauthenticated`, like no
//!   session (the edge function sent such a token on to the database, whose refusal it answered as 500
//!   `access_check_failed`).
//! - The link is to this service, at `SITE_URL` (see `crate::storage`). The file is saved under the document's
//!   name with any `/`, `\`, control character or character that changes how a name reads made `_` (see
//!   `crate::storage`); Supabase passed the name on as it was, for the browser to make safe.
//! - The request is read only once the caller has been checked, and may be at most 4 KB (413
//!   `payload_too_large` otherwise).
//! - Browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed
//!   any).
//!
//! Kept: a signed-out caller (the public key, or no token) is `unauthenticated` before anything is asked, and
//! a refusal by the database's privileges (`42501`, `permission denied for function`) is `unauthenticated` too.

use super::{FnError, SMALL_REQUEST_BYTES, as_service, hyphenated_uuid, read_body};
use crate::{AppState, auth::Caller, db, error::ApiError, storage, storage_path};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use serde_json::{Value, json};

const BUCKET: &str = "files";
/// How long a link lasts.
const LINK_SECONDS: i64 = 300;
/// The database's refusals that mean "no" rather than "broken", and how each is answered.
const DENIED: [(&str, StatusCode); 4] = [
    ("document_not_found", StatusCode::NOT_FOUND),
    ("family_access_care_only", StatusCode::FORBIDDEN),
    ("not_a_portal_user", StatusCode::FORBIDDEN),
    ("unauthenticated", StatusCode::UNAUTHORIZED),
];

fn error(status: StatusCode, code: &str) -> FnError {
    FnError::new(status, code, None)
}

fn check_failed(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "mportal-document-url: access check failed");
    error(StatusCode::INTERNAL_SERVER_ERROR, "access_check_failed")
}

/// What the database's refusal of the access check means for the caller.
fn refusal(e: sqlx::Error) -> FnError {
    let denied = e
        .as_database_error()
        .and_then(|d| denied(d.code().as_deref(), d.message()));
    denied.unwrap_or_else(|| check_failed(e))
}

/// The answer to a refusal by the database (its code and message) that means "no" rather than "broken"; `None`
/// for anything else, which is answered `access_check_failed` without the database's words.
fn denied(code: Option<&str>, message: &str) -> Option<FnError> {
    if code == Some("42501") && message.to_ascii_lowercase().contains("permission denied for function") {
        return Some(error(StatusCode::UNAUTHORIZED, "unauthenticated"));
    }
    if code == Some("P0001") {
        let (reason, status) = DENIED.iter().find(|(reason, _)| *reason == message)?;
        return Some(error(*status, reason));
    }
    None
}

/// `POST /functions/v1/mportal-document-url`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    request: Request,
) -> Result<Json<Value>, FnError> {
    let caller = match caller {
        Ok(caller) if caller.signed_in.is_some() => caller,
        _ => return Err(error(StatusCode::UNAUTHORIZED, "unauthenticated")),
    };
    let Some(body) = read_body(request, SMALL_REQUEST_BYTES).await else {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large"));
    };
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_json"));
    };
    let Some(document) = body
        .get("document_id")
        .and_then(Value::as_str)
        .and_then(hyphenated_uuid)
    else {
        return Err(error(StatusCode::BAD_REQUEST, "document_id_required"));
    };

    // The access check and its audit entry, as the caller; kept only if a link is given.
    let mut tx = db::begin(&state.pool, &caller).await.map_err(|e| match e {
        ApiError::Database(e) => check_failed(e),
        _ => error(StatusCode::UNAUTHORIZED, "unauthenticated"),
    })?;
    let (access,): (Option<Value>,) = sqlx::query_as("select public.mportal_document_access($1)")
        .bind(document)
        .fetch_one(&mut *tx)
        .await
        .map_err(refusal)?;
    let access = access.unwrap_or(Value::Null);
    let Some(path) = access.get("path").and_then(Value::as_str).filter(|p| !p.is_empty()) else {
        return Err(error(StatusCode::NOT_FOUND, "document_not_found"));
    };
    if !storage_path::object_path_ok(path) {
        return Err(error(StatusCode::NOT_FOUND, "document_not_found"));
    }
    let name = access.get("name").cloned().unwrap_or(Value::Null);

    // The link, in the same transaction, as the service: the caller has been found to be allowed this file.
    as_service(&mut tx).await.map_err(check_failed)?;
    let download_as = name.as_str().unwrap_or("");
    let link = match storage::sign_link_in(&mut tx, &state, BUCKET, path, LINK_SECONDS, Some(download_as)).await {
        Ok(link) => link,
        Err(e) => {
            // the transaction is dropped unfinished: the open is not recorded
            tracing::error!(error = %e, %document, "mportal-document-url: no link made");
            return Err(error(StatusCode::BAD_GATEWAY, "file_unavailable"));
        }
    };
    tx.commit().await.map_err(check_failed)?;
    Ok(Json(json!({ "url": link, "name": name, "expires_in": LINK_SECONDS })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(e: Option<FnError>) -> Option<(StatusCode, Value)> {
        e.map(|e| (e.status, e.body))
    }

    #[test]
    fn only_the_database_s_known_refusals_are_passed_on_and_never_its_other_words() {
        for (reason, status) in DENIED {
            assert_eq!(
                answer(denied(Some("P0001"), reason)),
                Some((status, json!({ "error": reason })))
            );
        }
        assert_eq!(
            answer(denied(
                Some("42501"),
                "Permission denied for function mportal_document_access"
            )),
            Some((StatusCode::UNAUTHORIZED, json!({ "error": "unauthenticated" })))
        );
        // anything else is "broken", answered in the function's own words (`check_failed`)
        for (code, message) in [
            (Some("P0001"), "client 7f3c… has no consent on file"),
            (Some("P0001"), "Document_Not_Found"),
            (Some("P0001"), ""),
            (Some("42501"), "permission denied for table client_documents"),
            (Some("P0002"), "document_not_found"),
            (None, "document_not_found"),
        ] {
            assert!(denied(code, message).is_none(), "{code:?} {message}");
        }
        let failed = check_failed(sqlx::Error::Protocol("secret detail".into()));
        assert_eq!(
            (failed.status, failed.body),
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "error": "access_check_failed" })
            )
        );
    }
}
