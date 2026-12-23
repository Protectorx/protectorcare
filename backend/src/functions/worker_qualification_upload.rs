//! `worker-mobile-qualification-upload`: a worker attaches the certificate file for one of their own qualifications
//! (first aid, police check, NDIS worker screening, licences) from the phone app's Profile.
//!
//! Ported from `supabase/functions/worker-mobile-qualification-upload`. Same request: a form
//! (`multipart/form-data`) with `session_token` (the worker's PIN session), `qualification_id` and `file`, in that
//! order (`src/pages/mobile/Profile.tsx`). Same answers: `{ ok: true, document_url, ai_read }`, or `{ error }`,
//! which the phone shows as it is.
//!
//! The file is stored in the private `qualification-documents` bucket under the worker's own folder,
//! `{tenant}/{employee}/{qualification}/{milliseconds}-{name}.{extension}` (as the service; the storage row's
//! trigger enters it for the upload scan), and the qualification is pointed at it.
//!
//! The file may be a PDF, a JPEG, a PNG, or an iPhone photo (HEIC or HEIF), as the edge function took (its
//! `ALLOWED`), as the bucket takes and as the phone's file picker offers; any other declared type is 400 "File type
//! not allowed", as before.
//!
//! Different from the edge function, on purpose:
//!
//! - **The previous file is removed only once the new one is recorded.** The edge function removed it before it
//!   updated the row, so when the update failed the row still named the file it had just removed (and the new one
//!   was removed too): the certificate was lost. Now the new file, the row's update, its audit entry and the
//!   managers' notification are one transaction; only after it is committed is the previous file taken out (its
//!   storage row, then its bytes; its upload scan entry stays, as the record of what was found in it). If anything
//!   fails first, the row and the previous file stay as they were and the new file's bytes are taken out again. The
//!   previous file is removed only if it is in this worker's own `{tenant}/{employee}/` folder
//!   (`storage_path::qualification_path_ok`, the edge function's `qualificationPathOk`) and no other qualification
//!   names it.
//! - **Every new file clears the manager's check and the AI read of the file it replaces, records an audit entry,
//!   and tells the managers.** The edge function cleared the check and told the managers only inside
//!   `worker_mobile_set_qualification_ai_read`, after an AI read that worked, so without one a worker could replace
//!   a certificate a manager had checked (a police check, a screening, a licence: what decides shift eligibility)
//!   and it stayed checked, with no manager told and nothing recorded. Now `verified_by` and `verified_at` are
//!   cleared (the check was of the previous file), and the employee page offers "Tick off" for any unchecked
//!   certificate that has a file, AI read or not (`src/components/employees/QualificationCheck.tsx`; it offered it
//!   only beside an AI read, which this stack does not write). The tick names the file the page showed
//!   (`verify_employee_qualification(_qualification_id, _document_url)`, migration `20261223194000_qualification_checks_follow_the_file`): a file filed
//!   here after the manager's page loaded, or while the tick waits on this transaction's row lock, makes the tick
//!   fail (`certificate_changed`), so no check is given to a file the manager did not see. `ai_read` and
//!   `ai_read_at` are cleared too (they describe the previous file: left in place, the employee page would show the
//!   old file's expiry and number beside the new file, and offer "Tick off" against them, whose audit entry would
//!   record them as what was checked). An audit entry (`worker_qualification_document_uploaded`, for the
//!   qualification, with the previous file, check and AI read in `old_data`, the new file and whether a check and an
//!   AI read were cleared in `new_data`) is written, and the organisation's managers are notified
//!   (`_notify_tenant_managers`, "Certificate uploaded": "<worker> uploaded a <type>" for a qualification that had
//!   no file, "<worker> uploaded a new <type>" for one that had, then " — its check was cleared; tick it off when
//!   checked." if a manager had ticked it off, else " — tick it off when checked.", as
//!   `worker_mobile_set_qualification_ai_read` words it), in the same transaction as the new `document_url`, as the
//!   service. (Migration `20261223194000_qualification_checks_follow_the_file` reserves the action's name for the server, and has
//!   `set_qualification_document_url` do the same for a worker's own file changed through a web login.)
//! - **The file's bytes must match its declared type**: PDF, JPEG and PNG as for "Other documents"
//!   (`crate::worker_document`), HEIC and HEIF by their `ftyp` box (there was no check). Otherwise 400 "That file
//!   isn't the type its name says — export it again as a PDF, JPG or PNG.", and an empty file 400 "That file is
//!   empty." (the edge function stored both). The stored name's extension is the checked type's.
//! - `qualification_id` must be a UUID (the edge function's pattern took any 36 hexadecimal digits and hyphens),
//!   and the qualification must be the worker's own, in the worker's own organisation.
//! - No error carries the database's words: a session that has ended (or whose worker is no longer active) is 401
//!   "Invalid or expired session" (the words the database's refusal had); any other failure is 500 "Upload
//!   failed", the cause logged (the edge function answered the database's own message, as 401 or 500).
//! - **The session is checked before the file is read** (see `worker_uploads`); the edge function read the whole
//!   form into memory first. Uploads are counted per worker (with `worker-mobile-document-upload`): 30 an hour and
//!   60 a day, then 429. Limits as for "Other documents": 10 MB and 64 KB a request, the text fields within 10
//!   seconds and the file within 2 minutes (408), one of storage's 8 upload places (503 after 5 seconds), at most
//!   two of them held by one worker (429).
//! - **No AI read.** This service has no client for an AI vision provider yet, so `ai_read` is always `null`, the
//!   answer the edge function gave when no provider was configured; nothing is read from the certificate.

use super::worker_uploads::{self as uploads, Intake, NoPlace, Unreadable, Values};
use super::{FnError, as_service, hyphenated_uuid};
use crate::worker_auth::{self, WorkerSession};
use crate::worker_document::{self, Kind};
use crate::{AppState, storage, storage_path};
use axum::Json;
use axum::body::Bytes;
use axum::extract::multipart::Field;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

const BUCKET: &str = "qualification-documents";
const TOKEN: &str = "session_token";
const QUALIFICATION: &str = "qualification_id";
const FIELDS: &[&str] = &[TOKEN, QUALIFICATION];

const NO_TOKEN: &str = "session_token required";
const NO_QUALIFICATION: &str = "qualification_id required";
const NO_FILE: &str = "file required";
const TOO_LARGE: &str = "File too large (max 10MB)";
const TYPE_NOT_ALLOWED: &str = "File type not allowed";
const SESSION_ENDED: &str = "Invalid or expired session";
const NOT_YOURS: &str = "Qualification not found or not yours";
const NOT_A_FORM: &str = "Invalid form data";
const UPLOAD_FAILED: &str = "Upload failed";
const TOO_SLOW: &str = "The upload took too long — try again.";
const TOO_MANY: &str = "You've uploaded a lot of files — try again later.";
/// The audit entry of a certificate filed from the phone (reserved for the server: `audit_server_only_actions`).
const AUDIT_ACTION: &str = "worker_qualification_document_uploaded";

fn refuse(status: StatusCode, words: &str) -> FnError {
    FnError::new(status, words, None)
}

fn unreadable(why: Unreadable) -> FnError {
    match why {
        Unreadable::TooLarge => refuse(StatusCode::BAD_REQUEST, TOO_LARGE),
        Unreadable::TooSlow => refuse(StatusCode::REQUEST_TIMEOUT, TOO_SLOW),
        Unreadable::NotAForm => refuse(StatusCode::BAD_REQUEST, NOT_A_FORM),
    }
}

fn no_place(why: NoPlace) -> FnError {
    match why {
        NoPlace::WorkersOwn => refuse(StatusCode::TOO_MANY_REQUESTS, uploads::WORKER_BUSY),
        NoPlace::AllTaken => refuse(StatusCode::SERVICE_UNAVAILABLE, uploads::BUSY),
    }
}

/// A failure that is no refusal: logged, and answered "Upload failed".
fn failed(what: &'static str) -> impl Fn(&dyn std::fmt::Display) -> FnError {
    move |e| {
        tracing::error!(error = %e, "worker-mobile-qualification-upload: {what}");
        refuse(StatusCode::INTERNAL_SERVER_ERROR, UPLOAD_FAILED)
    }
}

struct Ask {
    token: String,
    qualification: Uuid,
}

fn ask(values: &Values) -> Result<Ask, FnError> {
    let token = values.get(TOKEN);
    if token.is_empty() {
        return Err(refuse(StatusCode::BAD_REQUEST, NO_TOKEN));
    }
    let qualification =
        hyphenated_uuid(values.get(QUALIFICATION)).ok_or_else(|| refuse(StatusCode::BAD_REQUEST, NO_QUALIFICATION))?;
    Ok(Ask {
        token: token.to_string(),
        qualification,
    })
}

pub(crate) async fn handle(State(state): State<AppState>, request: Request) -> Result<Json<Value>, FnError> {
    let (mut form, intake) = uploads::open(&state, request).await.map_err(unreadable)?;
    let mut values = Values::new(FIELDS);
    for _ in 0..uploads::MAX_PARTS_BEFORE_FILE {
        let Some(mut field) = intake.next(&mut form).await.map_err(unreadable)? else {
            ask(&values)?;
            return Err(refuse(StatusCode::BAD_REQUEST, NO_FILE));
        };
        if uploads::is_file(&field) {
            let ask = ask(&values)?;
            return with_file(&state, &intake, ask, field).await;
        }
        let name = field.name().map(str::to_string);
        let value = intake.text(&mut field).await.map_err(unreadable)?;
        values.keep(name.as_deref(), value);
    }
    Err(refuse(StatusCode::BAD_REQUEST, NOT_A_FORM))
}

/// The declared type, then the session, the qualification and the worker's count before anything of the file is
/// read; then the file, then the filing.
async fn with_file(state: &AppState, intake: &Intake, ask: Ask, mut field: Field<'_>) -> Result<Json<Value>, FnError> {
    let declared = field.content_type().unwrap_or("").to_string();
    let file_name = field.file_name().unwrap_or("").to_string();
    let Some(kind) = Kind::of_declared_certificate(&declared) else {
        return Err(refuse(StatusCode::BAD_REQUEST, TYPE_NOT_ALLOWED));
    };
    let session = admit(state, &ask).await?;
    let place = uploads::hold(state, session.employee_id).await.map_err(no_place)?;
    // at most MAX_FILE_BYTES: refused, as before, in this function's own words
    let bytes = intake.file(&mut field).await.map_err(unreadable)?;
    drop(field);
    if bytes.is_empty() {
        return Err(refuse(StatusCode::BAD_REQUEST, worker_document::EMPTY));
    }
    if !kind.bytes_match(&bytes) {
        return Err(refuse(StatusCode::BAD_REQUEST, worker_document::NOT_WHAT_IT_SAYS));
    }
    let filing = Filing {
        session,
        token: ask.token,
        qualification: ask.qualification,
        kind,
        file_name,
        size: i32::try_from(bytes.len()).unwrap_or(i32::MAX),
    };
    // Once the file has arrived, filing it (and removing the file it replaces) is finished whether or not the
    // phone is still there.
    let state = state.clone();
    let task = tokio::spawn(async move {
        let _place = place;
        file_certificate(&state, filing, Bytes::from(bytes)).await
    });
    task.await.map_err(|e| failed("the filing did not finish")(&e))?
}

/// The worker behind the session, the qualification theirs, and this upload counted. Committed before the file is
/// read.
async fn admit(state: &AppState, ask: &Ask) -> Result<WorkerSession, FnError> {
    let db = failed("the session could not be checked");
    let mut tx = uploads::service(state).await.map_err(|e| db(&e))?;
    let Some(session) = worker_auth::session(&mut tx, &ask.token).await.map_err(|e| db(&e))? else {
        return Err(refuse(StatusCode::UNAUTHORIZED, SESSION_ENDED));
    };
    if own_qualification(&mut tx, &session, ask.qualification, false)
        .await
        .map_err(|e| db(&e))?
        .is_none()
    {
        return Err(refuse(StatusCode::NOT_FOUND, NOT_YOURS));
    }
    // (the worker's share and a place for the file are taken next, by the caller: an upload refused for want of
    // one is counted, as one that fails later is)
    if !uploads::count_upload(&mut tx, session.employee_id)
        .await
        .map_err(|e| db(&e))?
    {
        return Err(refuse(StatusCode::TOO_MANY_REQUESTS, TOO_MANY));
    }
    tx.commit().await.map_err(|e| db(&e))?;
    Ok(session)
}

/// A qualification as it is before a new file: its file, its type, and (for the audit entry) its file, manager's
/// check and AI read.
type Current = (Option<String>, String, Value);

/// The qualification, if it is the worker's own, in their own organisation, and not deleted. `lock`: held against
/// other changes until the transaction ends.
async fn own_qualification(
    tx: &mut Transaction<'_, Postgres>,
    session: &WorkerSession,
    qualification: Uuid,
    lock: bool,
) -> Result<Option<Current>, sqlx::Error> {
    macro_rules! own {
        ($tail:literal) => {
            concat!(
                "select document_url, qualification_type::text, \
                        jsonb_build_object('document_url', document_url, 'verified_by', verified_by, \
                                           'verified_at', verified_at, 'ai_read', ai_read, 'ai_read_at', ai_read_at) \
                   from public.employee_qualifications \
                  where id = $1 and employee_id = $2 and tenant_id = $3 and deleted_at is null",
                $tail
            )
        };
    }
    let statement = if lock { own!(" for update") } else { own!("") };
    sqlx::query_as(statement)
        .bind(qualification)
        .bind(session.employee_id)
        .bind(session.tenant_id)
        .fetch_optional(&mut **tx)
        .await
}

struct Filing {
    session: WorkerSession,
    token: String,
    qualification: Uuid,
    kind: Kind,
    file_name: String,
    /// The file's size in bytes, for the audit entry.
    size: i32,
}

/// Where the file is stored: the edge function's folder and time stamp, the name made plain as for "Other
/// documents", and the extension of the type its bytes were checked to be.
fn certificate_path(filing: &Filing, now_ms: i64) -> String {
    format!(
        "{}/{}/{}/{now_ms}-{}.{}",
        filing.session.tenant_id,
        filing.session.employee_id,
        filing.qualification,
        worker_document::plain_base(&filing.file_name),
        filing.kind.extension()
    )
}

/// Store the file, point the qualification at it (clearing the manager's check and the previous file's AI read, with
/// an audit entry, and telling the managers) in one transaction, and only then remove the file it replaces.
async fn file_certificate(state: &AppState, filing: Filing, bytes: Bytes) -> Result<Json<Value>, FnError> {
    let path = certificate_path(&filing, chrono::Utc::now().timestamp_millis());
    let mut stored = storage::store_as_service(state, BUCKET, &path, bytes, filing.kind.mimetype(), None)
        .await
        .map_err(|e| failed("the file was not stored")(&e))?;
    // not recorded: dropping the stored file takes its row back and its bytes out of the store
    let previous = point_at(stored.transaction(), &filing, &path).await?;
    stored
        .commit()
        .await
        .map_err(|e| failed("the new file was not recorded")(&e))?;
    if let Some(previous) = previous {
        remove_previous(state, &filing, &previous, &path).await;
    }
    Ok(Json(json!({ "ok": true, "document_url": path, "ai_read": null })))
}

/// In the new file's transaction, as the service: the qualification now names the new file, the manager's check
/// and the AI read of the file it replaces are cleared, the change is recorded in the audit log, and the
/// organisation's managers are told. Answers the file it named before.
async fn point_at(
    tx: &mut Transaction<'static, Postgres>,
    filing: &Filing,
    path: &str,
) -> Result<Option<String>, FnError> {
    let db = failed("the qualification was not updated");
    let session = &filing.session;
    as_service(tx).await.map_err(|e| db(&e))?;
    // The session again: it may have ended (or the worker left) while the file was arriving. Nothing in the
    // database checks it again for this upload.
    match worker_auth::session(tx, &filing.token).await.map_err(|e| db(&e))? {
        Some(now) if now.employee_id == session.employee_id && now.tenant_id == session.tenant_id => {}
        _ => return Err(refuse(StatusCode::UNAUTHORIZED, SESSION_ENDED)),
    }
    let Some((previous, kind, before)) = own_qualification(tx, session, filing.qualification, true)
        .await
        .map_err(|e| db(&e))?
    else {
        return Err(refuse(StatusCode::NOT_FOUND, NOT_YOURS));
    };
    // The manager's check was of the previous file, and the AI read (and its time) was read from it: both go with
    // it. Left in place, a replaced certificate would still count as checked, and a manager would be offered "Tick
    // off" against the old file's expiry and number. The employee page offers Tick off for an unchecked
    // certificate with a file, AI read or not.
    sqlx::query(
        "update public.employee_qualifications \
            set document_url = $2, ai_read = null, ai_read_at = null, verified_by = null, verified_at = null, \
                updated_at = now() \
          where id = $1",
    )
    .bind(filing.qualification)
    .bind(path)
    .execute(&mut **tx)
    .await
    .map_err(|e| db(&e))?;
    // The durable record that the file changed under the manager's check (a notification can be dismissed), as
    // worker_mobile_add_document records an "Other document".
    sqlx::query(
        "insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data) \
         values ($1, (select user_id from public.employees where id = $2), $3, 'employee_qualification', $4, $5, \
                 jsonb_build_object('document_url', $6::text, 'file_type', $7::text, 'file_size', $8::int, \
                                    'verification_cleared', ($5 ->> 'verified_at') is not null, \
                                    'ai_read_cleared', ($5 ->> 'ai_read') is not null, 'via', 'worker_mobile'))",
    )
    .bind(session.tenant_id)
    .bind(session.employee_id)
    .bind(AUDIT_ACTION)
    .bind(filing.qualification)
    .bind(&before)
    .bind(path)
    .bind(filing.kind.mimetype())
    .bind(filing.size)
    .execute(&mut **tx)
    .await
    .map_err(|e| db(&e))?;
    let previous = previous.filter(|p| !p.is_empty());
    // as worker_mobile_set_qualification_ai_read words it, without the AI read: "a new" certificate only where there
    // was a file before, and "its check was cleared" only where a manager had ticked it off (a qualification can be
    // ticked off with no file)
    sqlx::query(
        "select public._notify_tenant_managers($1, 'Certificate uploaded', \
           coalesce((select full_name from public.employees where id = $2), 'A worker') \
             || case when $4 then ' uploaded a new ' else ' uploaded a ' end || replace($3, '_', ' ') \
             || case when $5 then ' — its check was cleared; tick it off when checked.' \
                     else ' — tick it off when checked.' end, \
           'info', '/hr/employees/' || $2::text)",
    )
    .bind(session.tenant_id)
    .bind(session.employee_id)
    .bind(kind)
    .bind(previous.is_some())
    .bind(before.get("verified_at").is_some_and(|v| !v.is_null()))
    .execute(&mut **tx)
    .await
    .map_err(|e| db(&e))?;
    Ok(previous)
}

/// Remove the file a qualification named before, now that the new one is recorded: only one in the worker's own
/// folder, and not while another qualification still names it. A failure leaves a file nothing points to; the
/// upload stands.
async fn remove_previous(state: &AppState, filing: &Filing, previous: &str, path: &str) {
    let session = &filing.session;
    if previous == path {
        return;
    }
    if !storage_path::qualification_path_ok(previous, session.tenant_id, session.employee_id) {
        tracing::warn!(
            qualification = %filing.qualification,
            "worker-mobile-qualification-upload: the previous file is outside the worker's folder; not removed"
        );
        return;
    }
    let named = async {
        let mut tx = uploads::service(state).await?;
        let (named,): (bool,) =
            sqlx::query_as("select exists (select 1 from public.employee_qualifications where document_url = $1)")
                .bind(previous)
                .fetch_one(&mut *tx)
                .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(named)
    }
    .await;
    match named {
        Ok(false) => {}
        Ok(true) => return,
        Err(e) => {
            tracing::warn!(error = %e, "worker-mobile-qualification-upload: the previous file was not removed");
            return;
        }
    }
    if let Err(e) = storage::remove_as_service(state, BUCKET, previous).await {
        tracing::warn!(error = %e, "worker-mobile-qualification-upload: the previous file was not removed");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_certificate_is_stored_in_the_worker_s_folder_with_its_checked_extension() {
        let filing = |kind: Kind, file_name: &str| Filing {
            session: WorkerSession {
                session_id: Uuid::nil(),
                tenant_id: Uuid::from_u128(1),
                employee_id: Uuid::from_u128(5),
            },
            token: String::new(),
            qualification: Uuid::from_u128(9),
            kind,
            file_name: file_name.into(),
            size: 1,
        };
        let folder = "00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000005/\
                      00000000-0000-0000-0000-000000000009/";
        for (kind, file_name, stored) in [
            (
                Kind::Jpg,
                "First Aid (2026).HEIC.jpeg",
                "1712345678901-First_Aid_2026_HEIC.jpg",
            ),
            (Kind::Heic, "IMG_0042.HEIC", "1712345678901-IMG_0042.heic"),
            (Kind::Heif, "scan.jpg", "1712345678901-scan.heif"),
        ] {
            let filing = filing(kind, file_name);
            let path = certificate_path(&filing, 1_712_345_678_901);
            assert_eq!(path, format!("{folder}{stored}"));
            assert!(storage_path::qualification_path_ok(
                &path,
                filing.session.tenant_id,
                filing.session.employee_id
            ));
        }
    }
}
