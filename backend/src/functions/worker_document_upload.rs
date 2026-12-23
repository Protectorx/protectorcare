//! `worker-mobile-document-upload`: a worker files an "Other document" (driver's licence, car insurance,
//! registration, visa, signed contract, other) from the phone app's Profile.
//!
//! Ported from `supabase/functions/worker-mobile-document-upload`. Same request: a form (`multipart/form-data`) with
//! `session_token` (the worker's PIN session), `document_type`, `document_name`, optional `expiry_date` and
//! `issued_date` (`YYYY-MM-DD`), and `file`, in that order (`src/lib/worker-document-upload.ts`). Same answers:
//! `{ ok: true, id, expiry_date, issued_date, ai_read }`, or `{ error }` in the words of
//! `_shared/worker-document.ts` (ported in `crate::worker_document`), which the phone shows as they are.
//!
//! The file is checked by size, declared type and its leading bytes, stored in the private `worker-documents`
//! bucket under the worker's own `{tenant}/{employee}/worker-uploads/` folder (as the service: the bucket takes no
//! client writes; the storage row's trigger enters it for the upload scan), and recorded as `pending_review` by
//! `worker_mobile_add_document`, which also writes the audit entry and tells the organisation's managers. The file,
//! its record and the audit entry are one transaction: if recording fails, the bytes are taken out again.
//!
//! Different from the edge function, on purpose:
//!
//! - **The session is checked before the file is read** (see `worker_uploads`): the edge function read the whole
//!   form, file included, into memory first.
//! - **A retry is answered with the filing already made.** The phone gives up after 120 seconds and says the
//!   document was not filed, while the server may still file it; the retry was stored under a new name, so it
//!   filed a second `pending_review` row. Now each filing records a fingerprint of the request (the worker, the
//!   type, the name, the dates typed, the declared type and the SHA-256 of the bytes) on its storage row
//!   (`user_metadata.upload_fingerprint`), and a request with the same fingerprint as one of the worker's filings
//!   from the last 24 hours that is still `pending_review` is answered with that filing (same `id`), its copy of the
//!   file removed. One worker's filings are made one at a time (a lock for the worker), so a retry sent while the
//!   first is still being filed waits for it.
//! - **A refusal is told from a failure.** `worker_mobile_add_document`'s own refusals are answered in the module's
//!   words (401 for a session that has ended, 400 for the rest); anything else (the database down, a time-out) is
//!   500 "Couldn't file the document — try again.", the cause logged. The edge function answered every failure 400.
//! - **No AI read.** This service has no client for an AI vision provider yet, so `ai_read` is always `null`: the
//!   answer the edge function gave when no provider was configured. A manager checks every document either way.
//! - Uploads are counted per worker (with `worker-mobile-qualification-upload`): 30 an hour and 60 a day, then 429.
//! - A date that has the `YYYY-MM-DD` shape but is no date (`2026-02-30`) is refused before the file is read, in
//!   the same words as a date of the wrong shape (the database refused it after the file was stored).
//! - Limits: a request of at most 10 MB and 64 KB (a stated length over that is refused before anything is read);
//!   the text fields within 10 seconds and the file within 2 minutes (408); one of the 8 places for uploads held in
//!   memory, shared with storage, waited for up to 5 seconds (503), and at most two of them held by one worker at
//!   once (a third upload is 429 "Your other uploads are still going — try again when they finish."). Fields sent
//!   after the file are not read.

use super::worker_uploads::{self as uploads, Intake, NoPlace, Unreadable, Values};
use super::{FnError, as_service};
use crate::worker_auth::{self, WorkerSession};
use crate::worker_document::{self, Kind, WORKER_DOCUMENT_BUCKET};
use crate::{AppState, storage};
use axum::Json;
use axum::body::Bytes;
use axum::extract::multipart::Field;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use chrono::NaiveDate;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

const TOKEN: &str = "session_token";
const TYPE: &str = "document_type";
const NAME: &str = "document_name";
const EXPIRY: &str = "expiry_date";
const ISSUED: &str = "issued_date";
const FIELDS: &[&str] = &[TOKEN, TYPE, NAME, EXPIRY, ISSUED];

const SESSION_ENDED: &str = "Your session has ended — sign in again.";
const NO_TYPE: &str = "Choose what kind of document this is.";
const NO_NAME: &str = "Give the document a name (2–120 characters).";
const BAD_DATE: &str = "Dates must be YYYY-MM-DD.";
const NO_FILE: &str = "Choose a file to upload.";
const NOT_A_FORM: &str = "Invalid form data";
const UPLOAD_FAILED: &str = "Upload failed — try again.";
const NOT_FILED: &str = "Couldn't file the document — try again.";
const TOO_SLOW: &str = "The upload took too long — try again.";
const TOO_MANY: &str = "You've uploaded a lot of files — try again later.";

/// `worker_mobile_add_document`'s own refusals (`raise exception '<code>'`), each answered in the module's words.
const REFUSALS: [&str; 9] = [
    "invalid_document_type",
    "invalid_document_name",
    "invalid_file_type",
    "invalid_file_size",
    "invalid_file_path",
    "file_not_uploaded",
    "file_already_filed",
    "invalid_expiry",
    "invalid_issue_date",
];

fn refuse(status: StatusCode, words: &str) -> FnError {
    FnError::new(status, words, None)
}

fn unreadable(why: Unreadable) -> FnError {
    match why {
        Unreadable::TooLarge => refuse(StatusCode::BAD_REQUEST, worker_document::TOO_LARGE),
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

/// A failure that is no refusal: logged, and answered in words that carry nothing of it.
fn failed(what: &'static str, words: &'static str) -> impl Fn(&dyn std::fmt::Display) -> FnError {
    move |e| {
        tracing::error!(error = %e, "worker-mobile-document-upload: {what}");
        refuse(StatusCode::INTERNAL_SERVER_ERROR, words)
    }
}

/// What the text fields ask for, checked as the edge function checked them, in its order.
struct Ask {
    token: String,
    kind: String,
    name: String,
    expiry: Option<NaiveDate>,
    issued: Option<NaiveDate>,
}

/// `YYYY-MM-DD` (ASCII digits, as the edge function's `\d` read them) and a real date; `None` for an empty field.
fn date(text: &str) -> Result<Option<NaiveDate>, FnError> {
    if text.is_empty() {
        return Ok(None);
    }
    let b = text.as_bytes();
    let shaped = b.len() == 10
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        });
    shaped
        .then(|| NaiveDate::parse_from_str(text, "%Y-%m-%d").ok())
        .flatten()
        .map(Some)
        .ok_or_else(|| refuse(StatusCode::BAD_REQUEST, BAD_DATE))
}

fn ask(values: &Values) -> Result<Ask, FnError> {
    let token = values.get(TOKEN);
    if token.is_empty() {
        return Err(refuse(StatusCode::UNAUTHORIZED, SESSION_ENDED));
    }
    let kind = values.get(TYPE);
    if !worker_document::is_worker_document_type(kind) {
        return Err(refuse(StatusCode::BAD_REQUEST, NO_TYPE));
    }
    // measured as the browser measures it, in UTF-16 units
    let name = uploads::js_trim(values.get(NAME));
    if !(2..=120).contains(&name.encode_utf16().count()) {
        return Err(refuse(StatusCode::BAD_REQUEST, NO_NAME));
    }
    let (expiry, issued) = (date(values.get(EXPIRY))?, date(values.get(ISSUED))?);
    Ok(Ask {
        token: token.to_string(),
        kind: kind.to_string(),
        name: name.to_string(),
        expiry,
        issued,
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

/// The session (and the worker's count) before anything of the file is read, then the file, then the filing.
async fn with_file(state: &AppState, intake: &Intake, ask: Ask, mut field: Field<'_>) -> Result<Json<Value>, FnError> {
    let declared = field.content_type().unwrap_or("").to_string();
    let file_name = field.file_name().unwrap_or("").to_string();
    let session = admit(state, &ask.token).await?;
    // A type that is not taken is refused without reading the file; its size and bytes once it is in.
    if Kind::of_declared(&declared).is_none() {
        return Err(refuse(StatusCode::BAD_REQUEST, worker_document::WRONG_TYPE));
    }
    let place = uploads::hold(state, session.employee_id).await.map_err(no_place)?;
    let bytes = intake.file(&mut field).await.map_err(unreadable)?;
    drop(field);
    let kind = worker_document::check(&declared, &bytes).map_err(|words| refuse(StatusCode::BAD_REQUEST, words))?;
    let filing = Filing {
        session,
        ask,
        kind,
        file_name,
    };
    // Once the file has arrived, filing it is finished whether or not the phone is still there.
    let state = state.clone();
    let task = tokio::spawn(async move {
        let _place = place;
        file_document(&state, filing, Bytes::from(bytes)).await
    });
    task.await
        .map_err(|e| failed("the filing did not finish", NOT_FILED)(&e))?
}

/// The worker behind the session, with this upload counted. Committed before the file is read.
async fn admit(state: &AppState, token: &str) -> Result<WorkerSession, FnError> {
    let db = failed("the session could not be checked", UPLOAD_FAILED);
    let mut tx = uploads::service(state).await.map_err(|e| db(&e))?;
    let Some(session) = worker_auth::session(&mut tx, token).await.map_err(|e| db(&e))? else {
        return Err(refuse(StatusCode::UNAUTHORIZED, SESSION_ENDED));
    };
    if !uploads::count_upload(&mut tx, session.employee_id)
        .await
        .map_err(|e| db(&e))?
    {
        return Err(refuse(StatusCode::TOO_MANY_REQUESTS, TOO_MANY));
    }
    tx.commit().await.map_err(|e| db(&e))?;
    Ok(session)
}

struct Filing {
    session: WorkerSession,
    ask: Ask,
    kind: Kind,
    file_name: String,
}

impl Filing {
    /// What a retry of this request has in common with it: the worker, what they typed, and the file itself.
    fn fingerprint(&self, bytes: &[u8]) -> String {
        let day = |d: Option<NaiveDate>| d.map(|d| d.to_string()).unwrap_or_default();
        let parts = json!([
            "worker-mobile-document-upload v1",
            self.session.employee_id,
            self.ask.kind,
            self.ask.name,
            day(self.ask.expiry),
            day(self.ask.issued),
            self.kind.mimetype(),
            hex::encode(Sha256::digest(bytes)),
        ]);
        hex::encode(Sha256::digest(parts.to_string().as_bytes()))
    }
}

fn answer(id: Uuid, expiry: Option<String>, issued: Option<String>) -> Json<Value> {
    Json(json!({ "ok": true, "id": id, "expiry_date": expiry, "issued_date": issued, "ai_read": null }))
}

/// Store the file and record it, or answer with the filing this request repeats.
async fn file_document(state: &AppState, filing: Filing, bytes: Bytes) -> Result<Json<Value>, FnError> {
    let fingerprint = filing.fingerprint(&bytes);
    let size = i32::try_from(bytes.len()).unwrap_or(i32::MAX);
    let named = if filing.file_name.is_empty() {
        filing.ask.name.as_str()
    } else {
        filing.file_name.as_str()
    };
    let session = &filing.session;
    let path = worker_document::document_path(
        session.tenant_id,
        session.employee_id,
        filing.kind,
        named,
        chrono::Utc::now().timestamp_millis(),
    );
    let mut stored = storage::store_as_service(
        state,
        WORKER_DOCUMENT_BUCKET,
        &path,
        bytes,
        filing.kind.mimetype(),
        None,
    )
    .await
    .map_err(|e| failed("the file was not stored", UPLOAD_FAILED)(&e))?;
    let object = stored.id;
    match record(stored.transaction(), &filing, &path, size, &fingerprint, object).await? {
        Recorded::Filed(answer) => {
            stored
                .commit()
                .await
                .map_err(|e| failed("the filing was not committed", NOT_FILED)(&e))?;
            Ok(answer)
        }
        // this copy is not kept: dropping it takes its row back and its bytes out of the store
        Recorded::AlreadyFiled(answer) => Ok(answer),
    }
}

enum Recorded {
    Filed(Json<Value>),
    AlreadyFiled(Json<Value>),
}

/// The record of a stored file, in the file's own transaction (as the service).
async fn record(
    tx: &mut Transaction<'static, Postgres>,
    filing: &Filing,
    path: &str,
    size: i32,
    fingerprint: &str,
    object: Uuid,
) -> Result<Recorded, FnError> {
    let db = failed("the document could not be recorded", NOT_FILED);
    let employee = filing.session.employee_id;
    as_service(tx).await.map_err(|e| db(&e))?;
    // One filing per worker at a time: a retry sent while the first is still being filed waits for it here.
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("worker-mobile-document-upload|{employee}"))
        .execute(&mut **tx)
        .await
        .map_err(|e| db(&e))?;
    // The session again: it may have ended (or the worker left) while the file was arriving.
    match worker_auth::session(tx, &filing.ask.token).await.map_err(|e| db(&e))? {
        Some(now) if now.employee_id == employee => {}
        _ => return Err(refuse(StatusCode::UNAUTHORIZED, SESSION_ENDED)),
    }
    // A retry: the same request as one of the worker's filings of the last 24 hours, still waiting for a manager.
    // (Each of those filings' files is looked up by its name in the "C" collation of the storage indexes: compared
    // in the database's own, a name cannot use them and every file in the bucket would be read.)
    let earlier: Option<(Uuid, Option<String>, Option<String>)> = sqlx::query_as(
        "select d.id, d.expiry_date::text, d.issued_date::text \
           from public.document_compliance d \
           join storage.objects o on o.bucket_id = $3 and o.name = d.file_path collate \"C\" \
          where d.employee_id = $1 and d.tenant_id = $2 and d.file_bucket = $3 and d.source = 'worker_mobile' \
            and d.status = 'pending_review' and d.created_at > now() - interval '24 hours' \
            and o.user_metadata ->> 'upload_fingerprint' = $4 \
          order by d.created_at desc limit 1",
    )
    .bind(employee)
    .bind(filing.session.tenant_id)
    .bind(WORKER_DOCUMENT_BUCKET)
    .bind(fingerprint)
    .fetch_optional(&mut **tx)
    .await
    .map_err(|e| db(&e))?;
    if let Some((id, expiry, issued)) = earlier {
        tracing::info!(%id, "worker-mobile-document-upload: a retry of a filing already made");
        return Ok(Recorded::AlreadyFiled(answer(id, expiry, issued)));
    }
    sqlx::query(
        "update storage.objects set user_metadata = coalesce(user_metadata, '{}'::jsonb) \
                || jsonb_build_object('upload_fingerprint', $2::text) where id = $1",
    )
    .bind(object)
    .bind(fingerprint)
    .execute(&mut **tx)
    .await
    .map_err(|e| db(&e))?;
    let added: Result<Uuid, sqlx::Error> =
        sqlx::query_scalar("select public.worker_mobile_add_document($1, $2, $3, $4, $5, $6, $7, $8, null)")
            .bind(&filing.ask.token)
            .bind(&filing.ask.kind)
            .bind(&filing.ask.name)
            .bind(path)
            .bind(filing.kind.mimetype())
            .bind(size)
            .bind(filing.ask.issued)
            .bind(filing.ask.expiry)
            .fetch_one(&mut **tx)
            .await;
    let id = match added {
        Ok(id) => id,
        Err(e) => return Err(add_refused(&e).unwrap_or_else(|| db(&e))),
    };
    let (expiry, issued): (Option<String>, Option<String>) =
        sqlx::query_as("select expiry_date::text, issued_date::text from public.document_compliance where id = $1")
            .bind(id)
            .fetch_one(&mut **tx)
            .await
            .map_err(|e| db(&e))?;
    Ok(Recorded::Filed(answer(id, expiry, issued)))
}

/// `worker_mobile_add_document`'s own refusal, in the module's words; `None` for any other failure.
fn add_refused(e: &sqlx::Error) -> Option<FnError> {
    let raised = e.as_database_error().filter(|d| d.code().as_deref() == Some("P0001"))?;
    let code = raised.message();
    if code == "Invalid or expired session" {
        return Some(refuse(StatusCode::UNAUTHORIZED, SESSION_ENDED));
    }
    REFUSALS
        .contains(&code)
        .then(|| refuse(StatusCode::BAD_REQUEST, worker_document::refusal_words(code)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_are_the_shape_the_edge_function_took_and_real() {
        assert_eq!(date("").unwrap(), None);
        assert_eq!(
            date("2027-03-01").unwrap(),
            Some(NaiveDate::from_ymd_opt(2027, 3, 1).unwrap())
        );
        for bad in [
            "2027-3-01",
            "2027-02-30",
            "27-03-01",
            "2027/03/01",
            "2027-03-01 ",
            "２０２７-03-01",
            "x",
        ] {
            assert!(date(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn a_retry_has_the_same_fingerprint_and_a_different_request_does_not() {
        let filing = |name: &str, expiry: Option<NaiveDate>| Filing {
            session: WorkerSession {
                session_id: Uuid::nil(),
                tenant_id: Uuid::nil(),
                employee_id: Uuid::from_u128(5),
            },
            ask: Ask {
                token: "t".into(),
                kind: "visa".into(),
                name: name.into(),
                expiry,
                issued: None,
            },
            kind: Kind::Pdf,
            file_name: "a.pdf".into(),
        };
        let day = NaiveDate::from_ymd_opt(2027, 3, 1);
        let one = filing("Visa", day).fingerprint(b"%PDF-1");
        assert_eq!(one, filing("Visa", day).fingerprint(b"%PDF-1"));
        assert_ne!(one, filing("Visa", day).fingerprint(b"%PDF-2"));
        assert_ne!(one, filing("Visa 2", day).fingerprint(b"%PDF-1"));
        assert_ne!(one, filing("Visa", None).fingerprint(b"%PDF-1"));
    }
}
