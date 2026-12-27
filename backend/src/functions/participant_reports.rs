//! `participant-reports`: a subcontractor, or a provider's field worker, files an external report (OT, physio, GP,
//! specialist) into the record of a participant they are actively engaged with, lists their own entity's
//! reports, and opens one. Used by the Provider Portal and the support coordination screens
//! (`src/components/entities/ParticipantReports.tsx`).
//!
//! Ported from `supabase/functions/participant-reports`. Same requests (`{ action, participant_id, ... }`, the
//! file as base64) and answers: `list` gives `{ reports }`, `sign` gives `{ url }` (a link for five minutes),
//! `upload` (any other action) gives `{ ok: true, document_id }`; refusals are `{ error }` with the edge
//! function's statuses.
//!
//! The report is filed in the participant's own organisation (the umbrella tenant), so this works across
//! organisations, with the service's rights, once the caller's engagement is established:
//! `_caller_delivery_entity(participant)`, run as the caller, names the caller's entity, and every report is
//! attributed to it (`uploaded_by = entity:<id>`). The file goes to the `files` bucket under
//! `{tenant}/participant-reports/{participant}/{random}-{name}`, with a `client_documents` row and an
//! `audit_logs` entry.
//!
//! Different from the edge function, on purpose:
//!
//! - **An upload that worked says so.** The edge function stored the file and its document row and then threw
//!   (it called `.catch` on a database request that has none), so every successful upload answered 500 and the
//!   audit entry was never written; a user who tried again filed the report twice. Now the file's row, the
//!   document row and the audit entry are one transaction, committed together, and the answer is `{ ok: true,
//!   document_id }`. If any part fails nothing is kept and the stored bytes are removed.
//! - **Only the file types the screen offers are taken**: PDF, Word (`.doc`, `.docx`), JPEG and PNG, as its file
//!   picker's `accept` list. The file's name must have one of those extensions, and the type the browser
//!   declared must be that extension's type or none at all (`application/octet-stream`); the type recorded is
//!   the extension's. Anything else is 415. (The edge function took any file with any declared type, so HTML,
//!   SVG or a program could be filed into a participant's record.) As for every stored file, the upload scan
//!   then checks the bytes, and the file is served so it cannot act as a page of the site.
//! - **Plan managers cannot file reports.** The engagement gate is a read gate: it admits any active
//!   engagement, plan management included. The schema already narrowed the other care-record write that uses it
//!   (`log_participant_note`, migration `20260804102000`): a plan-management entity administers funding and does
//!   not author care records. The same test is applied here, to uploads only: if the caller's entity is a
//!   `plan_management` one, 403. Listing and opening are unchanged.
//! - No error carries the database's or the store's own words (the edge function returned them as `detail`).
//! - A failure of the engagement check is 500, not "not engaged". A `participant_id` or `document_id` that is not
//!   an id is 400 and 403 `Not found` respectively (the edge function's failed lookup answered 403 "not engaged").
//! - The request may be at most 22 MB (a 15 MB file as base64, with room for the rest), and is refused before it
//!   is read if it says it is larger. The caller's token and session are checked before the body is read. A
//!   request that may be large (over 64 KB, or of unstated length) needs a place among the 8 uploads held in
//!   memory at once (shared with storage's own uploads): it waits up to 5 seconds for one and is then answered
//!   503, and one user may hold at most 2 (a third is 429), so no one login can hold them all. A request that
//!   takes longer than 2 minutes to arrive is 408.
//! - Every field but the file is read only if it is a string; anything else (a list, an object) is skipped as it
//!   is read, never built in memory, so a large request costs what its size is and no more.
//! - A file name longer than 200 characters keeps its extension: the part before it is cut instead (the edge
//!   function cut the end off, extension and all, which would now make the file a type the screen does not
//!   offer).
//! - A title with a NUL character in it is 400 (Postgres cannot store one; the upload failed after the file had
//!   been stored).
//! - Links are to this service, at `SITE_URL` (see `crate::storage`); a report the upload scan holds back cannot
//!   be opened.
//! - Browsers on other origins are not served (the service's `ALLOWED_ORIGINS` apply; the edge function allowed
//!   any).
//!
//! Kept, and an open question for the owner: `_caller_delivery_entity` picks one entity with `LIMIT 1` and no
//! order. A user who belongs to two entities engaged with the same participant may be given either, call to
//! call, so their uploads can be attributed to either and `list`/`sign` can miss reports filed under the other
//! (and, with the narrowing above, an upload can be refused or accepted depending on which comes back). Making
//! it choose the same entity every time needs a change to that database function, which `log_participant_note`
//! and the entity screens share.

use super::{FnError, as_service, hyphenated_uuid, session_live, tenant_writable_saying};
use crate::{AppState, auth::Caller, db, error::ApiError, storage, storage_path};

/// What the subcontractor is told when the participant's provider's subscription has ended (SEC6).
const NOT_FILED: &str =
    "The participant's provider's ProtectorCare subscription has ended, so reports can't be filed into its records.";
use axum::Json;
use axum::body::Bytes;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use base64::Engine;
use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use serde::Deserialize;
use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use uuid::Uuid;

const BUCKET: &str = "files";
/// The largest report.
pub(crate) const MAX_FILE_BYTES: usize = 15 * 1024 * 1024;
/// The largest request: a report of `MAX_FILE_BYTES` as base64 (20 MB) with its data-URL prefix and the other
/// fields.
const MAX_BODY_BYTES: usize = 22 * 1024 * 1024;
/// A request at most this large is read without taking an upload place: it cannot be carrying a report of any
/// size worth counting (`list` and `sign` are well under it).
const SMALL_BODY_BYTES: usize = 64 * 1024;
/// Requests that may be large one user may have in progress at once. The screen files one report at a time; this
/// keeps any one login from holding every upload place (which storage's uploads share) by sending slowly.
const LARGE_REQUESTS_PER_USER: usize = 2;
/// The longest file name kept, in the browser's characters (UTF-16 units), as the edge function cut it.
const LONGEST_FILE_NAME: usize = 200;
/// The longest extension a cut name keeps.
const LONGEST_EXTENSION: usize = 10;
/// How long a link lasts.
const LINK_SECONDS: i64 = 300;
const REPORT_TYPES: [&str; 6] = [
    "ot_report",
    "physio_report",
    "doctor_report",
    "specialist_report",
    "external_report",
    "other",
];
/// The file types the screen's picker offers (`accept=".pdf,.doc,.docx,.jpg,.jpeg,.png"`), by extension, with
/// the type each is recorded as.
const FILE_TYPES: [(&str, &str); 6] = [
    ("pdf", "application/pdf"),
    ("doc", "application/msword"),
    (
        "docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("png", "image/png"),
];
/// Decodes as the browser's `atob` does: padding optional, stray bits at the end ignored.
const FORGIVING_BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true),
);

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

fn unauthenticated() -> FnError {
    error(StatusCode::UNAUTHORIZED, "Not authenticated")
}

fn internal(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "participant-reports: database error");
    error(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error")
}

fn too_large() -> FnError {
    error(StatusCode::PAYLOAD_TOO_LARGE, "file must be between 1 byte and 15 MB")
}

/// A field of the request as the edge function read it: its text when it is a string, and nothing for anything
/// else (missing, `null`, a number, a list, an object). Whatever is not a string is skipped as it is read and
/// never built in memory: a request may be 22 MB, and that much list or object built as JSON values would take
/// gigabytes. A string is borrowed from the request where it can be (the file is most of the request).
#[derive(Default)]
struct Field<'a>(Option<Cow<'a, str>>);

impl Field<'_> {
    /// The text, unless it is empty.
    fn text(&self) -> Option<&str> {
        self.0.as_deref().filter(|s| !s.is_empty())
    }
}

impl<'de: 'a, 'a> Deserialize<'de> for Field<'a> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(FieldVisitor(std::marker::PhantomData))
    }
}

struct FieldVisitor<'a>(std::marker::PhantomData<&'a ()>);

impl<'de: 'a, 'a> Visitor<'de> for FieldVisitor<'a> {
    type Value = Field<'a>;

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("any JSON value")
    }
    fn visit_borrowed_str<E: de::Error>(self, v: &'de str) -> Result<Field<'a>, E> {
        Ok(Field(Some(Cow::Borrowed(v))))
    }
    fn visit_str<E: de::Error>(self, v: &str) -> Result<Field<'a>, E> {
        Ok(Field(Some(Cow::Owned(v.to_owned()))))
    }
    fn visit_string<E: de::Error>(self, v: String) -> Result<Field<'a>, E> {
        Ok(Field(Some(Cow::Owned(v))))
    }
    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Field<'a>, E> {
        Ok(Field(None))
    }
    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Field<'a>, E> {
        Ok(Field(None))
    }
    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Field<'a>, E> {
        Ok(Field(None))
    }
    fn visit_f64<E: de::Error>(self, _: f64) -> Result<Field<'a>, E> {
        Ok(Field(None))
    }
    fn visit_unit<E: de::Error>(self) -> Result<Field<'a>, E> {
        Ok(Field(None))
    }
    fn visit_none<E: de::Error>(self) -> Result<Field<'a>, E> {
        Ok(Field(None))
    }
    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<Field<'a>, D::Error> {
        Field::deserialize(deserializer)
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Field<'a>, A::Error> {
        while items.next_element::<IgnoredAny>()?.is_some() {}
        Ok(Field(None))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Field<'a>, A::Error> {
        while entries.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        Ok(Field(None))
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Ask<'a> {
    #[serde(borrow)]
    action: Field<'a>,
    #[serde(borrow)]
    participant_id: Field<'a>,
    #[serde(borrow)]
    document_id: Field<'a>,
    #[serde(borrow)]
    file_base64: Field<'a>,
    #[serde(borrow)]
    file_name: Field<'a>,
    #[serde(borrow)]
    mime_type: Field<'a>,
    #[serde(borrow)]
    report_type: Field<'a>,
    #[serde(borrow)]
    title: Field<'a>,
}

/// How many characters the browser counts in `text` (UTF-16 units).
fn browser_length(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

/// The first `units` characters of `text` as the browser's `slice` takes them: half of a character that takes
/// two units, cut at the end, is kept as a replacement character.
fn browser_slice(text: &str, units: usize) -> String {
    let mut cut = String::new();
    let mut taken = 0;
    for c in text.chars() {
        taken += c.len_utf16();
        if taken > units {
            if taken - c.len_utf16() < units {
                cut.push('\u{FFFD}');
            }
            break;
        }
        cut.push(c);
    }
    cut
}

/// Every run of characters other than letters, digits, `_`, `.`, `-`, `(`, `)` and space made one `_`.
fn cleaned(text: &str) -> String {
    let mut clean = String::with_capacity(text.len());
    let mut in_run = false;
    for c in text.chars() {
        if c.is_ascii_alphanumeric() || "_.-() ".contains(c) {
            clean.push(c);
            in_run = false;
        } else if !in_run {
            clean.push('_');
            in_run = true;
        }
    }
    clean
}

/// The file name as stored, as the edge function made it: at most 200 characters (as the browser counts them),
/// and every run of characters other than letters, digits, `_`, `.`, `-`, `(`, `)` and space made one `_`.
/// `report.pdf` when none was given. A longer name keeps its extension (what its type is judged by): the part
/// before it is cut to fit (the edge function cut the end off, extension and all).
fn clean_file_name(given: Option<&str>) -> String {
    let given = given.unwrap_or("report.pdf");
    if browser_length(given) <= LONGEST_FILE_NAME {
        return cleaned(given);
    }
    if let Some((stem, extension)) = given.rsplit_once('.')
        && !extension.is_empty()
        && browser_length(extension) <= LONGEST_EXTENSION
    {
        // the cleaned extension is no longer than it was, and every character of it is one unit
        let extension = cleaned(extension);
        let stem = browser_slice(stem, LONGEST_FILE_NAME - 1 - extension.len());
        return format!("{}.{extension}", cleaned(&stem));
    }
    cleaned(&browser_slice(given, LONGEST_FILE_NAME))
}

/// The type a report is recorded as, if it is one the screen offers: by its name's extension, with the declared
/// type that extension's or none.
fn report_file_type(file_name: &str, declared: Option<&str>) -> Option<&'static str> {
    let extension = file_name.rsplit_once('.')?.1.to_ascii_lowercase();
    let (_, recorded) = FILE_TYPES.iter().find(|(e, _)| *e == extension)?;
    let declared = declared
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let fits = declared.is_empty()
        || declared == "application/octet-stream"
        || declared == *recorded
        || (*recorded == "image/jpeg" && matches!(declared.as_str(), "image/jpg" | "image/pjpeg"));
    fits.then_some(*recorded)
}

#[derive(Debug, PartialEq)]
enum Decoded {
    File(Vec<u8>),
    /// Empty, or larger than a report may be.
    WrongSize,
    Invalid,
}

/// The file's bytes from what the screen sends (a data URL, or bare base64).
fn decode_file(encoded: &str) -> Decoded {
    let encoded = encoded.split_once(',').map_or(encoded, |(_, data)| data);
    // nothing longer can be a report: refused before any of it is decoded
    if encoded.len() > MAX_FILE_BYTES.div_ceil(3) * 4 + 1024 {
        return Decoded::WrongSize;
    }
    let encoded: Cow<str> = if encoded.bytes().any(|b| b.is_ascii_whitespace()) {
        Cow::Owned(encoded.chars().filter(|c| !c.is_ascii_whitespace()).collect())
    } else {
        Cow::Borrowed(encoded)
    };
    match FORGIVING_BASE64.decode(encoded.as_bytes()) {
        Ok(bytes) if bytes.is_empty() || bytes.len() > MAX_FILE_BYTES => Decoded::WrongSize,
        Ok(bytes) => Decoded::File(bytes),
        Err(_) => Decoded::Invalid,
    }
}

/// One of a user's requests in progress that may be large; given back when dropped. Counted across every function
/// that takes one (participant reports, the NDIS price guide import).
pub(super) struct UserShare {
    held: Arc<Mutex<HashMap<Uuid, usize>>>,
    user: Uuid,
}

impl UserShare {
    /// `None` when the user already has `LARGE_REQUESTS_PER_USER` in progress.
    pub(super) fn take(state: &AppState, user: Uuid) -> Option<Self> {
        let mut held = state.uploads_by_user.lock().unwrap_or_else(PoisonError::into_inner);
        let count = held.entry(user).or_default();
        if *count >= LARGE_REQUESTS_PER_USER {
            return None;
        }
        *count += 1;
        Some(Self {
            held: state.uploads_by_user.clone(),
            user,
        })
    }
}

impl Drop for UserShare {
    fn drop(&mut self) {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = held.get_mut(&self.user) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                held.remove(&self.user);
            }
        }
    }
}

/// What a request that may be large holds while it is in memory, until its file is in the store: the user's
/// share and a place among the uploads.
struct Place {
    _share: UserShare,
    _place: tokio::sync::OwnedSemaphorePermit,
}

/// `POST /functions/v1/participant-reports`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    request: Request,
) -> Result<Json<Value>, FnError> {
    // Who is asking, before any of the body is read.
    let Ok(caller) = caller else {
        return Err(unauthenticated());
    };
    let Some(who) = caller.signed_in else {
        return Err(unauthenticated());
    };
    let announced = request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok());
    if announced.is_some_and(|n| n > MAX_BODY_BYTES) {
        return Err(too_large());
    }
    if !session_live(&state, who).await.map_err(internal)? {
        return Err(unauthenticated());
    }
    // A request that may be large takes one of its user's shares, and waits for a place among the uploads held in
    // memory.
    let place = if announced.is_some_and(|n| n <= SMALL_BODY_BYTES) {
        None
    } else {
        let Some(share) = UserShare::take(&state, who.user_id) else {
            return Err(error(
                StatusCode::TOO_MANY_REQUESTS,
                "You have too many uploads in progress, try again shortly",
            ));
        };
        let Some(place) = storage::upload_place(&state).await else {
            return Err(error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Too many uploads in progress, try again shortly",
            ));
        };
        Some(Place {
            _share: share,
            _place: place,
        })
    };
    let body = match tokio::time::timeout(
        storage::RECEIVE_LIMIT,
        axum::body::to_bytes(request.into_body(), MAX_BODY_BYTES),
    )
    .await
    {
        Ok(Ok(body)) => body,
        Ok(Err(_)) => return Err(too_large()),
        Err(_) => {
            return Err(error(StatusCode::REQUEST_TIMEOUT, "The upload took too long to arrive"));
        }
    };
    // As the edge function: a body that is not JSON is read as an empty request.
    let ask: Ask = serde_json::from_slice(&body).unwrap_or_default();
    let action = ask.action.text().unwrap_or("upload");
    let Some(participant) = ask.participant_id.text().and_then(hyphenated_uuid) else {
        return Err(error(StatusCode::BAD_REQUEST, "participant_id required"));
    };

    // The engagement gate, as the caller: which entity of theirs is actively engaged with this participant.
    let mut tx = db::begin(&state.pool, &caller).await.map_err(|e| match e {
        ApiError::Database(e) => internal(e),
        _ => unauthenticated(),
    })?;
    let (entity,): (Option<Uuid>,) = sqlx::query_as("select public._caller_delivery_entity($1)")
        .bind(participant)
        .fetch_one(&mut *tx)
        .await
        .map_err(internal)?;
    tx.commit().await.map_err(internal)?;
    let Some(entity) = entity else {
        return Err(error(StatusCode::FORBIDDEN, "You're not engaged with this participant"));
    };
    let uploaded_by = format!("entity:{entity}");

    // The rest as the service: the participant's record is in another organisation.
    let mut tx = state.pool.begin().await.map_err(internal)?;
    as_service(&mut tx).await.map_err(internal)?;
    let tenant: Option<Uuid> =
        sqlx::query_scalar("select tenant_id from public.clients where id = $1 and deleted_at is null")
            .bind(participant)
            .fetch_optional(&mut *tx)
            .await
            .map_err(internal)?;
    let Some(tenant) = tenant else {
        return Err(error(StatusCode::NOT_FOUND, "Participant not found"));
    };

    match action {
        "list" => {
            let (reports,): (Value,) = sqlx::query_as(
                "select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'file_name', d.file_name, \
                          'document_type', d.document_type, 'created_at', d.created_at, 'notes', d.notes) \
                        order by d.created_at desc), '[]'::jsonb) \
                   from (select * from public.client_documents \
                          where tenant_id = $1 and client_id = $2 and uploaded_by = $3 \
                          order by created_at desc limit 100) d",
            )
            .bind(tenant)
            .bind(participant)
            .bind(&uploaded_by)
            .fetch_one(&mut *tx)
            .await
            .map_err(internal)?;
            tx.commit().await.map_err(internal)?;
            Ok(Json(json!({ "reports": reports })))
        }
        "sign" => {
            let Some(document) = ask.document_id.text() else {
                return Err(error(StatusCode::BAD_REQUEST, "document_id required"));
            };
            let not_found = || error(StatusCode::FORBIDDEN, "Not found");
            let document = hyphenated_uuid(document).ok_or_else(not_found)?;
            let found: Option<(Option<String>, Option<String>, Uuid)> =
                sqlx::query_as("select file_path, uploaded_by, client_id from public.client_documents where id = $1")
                    .bind(document)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(internal)?;
            let Some((Some(path), Some(by), client)) = found else {
                return Err(not_found());
            };
            if client != participant || by != uploaded_by {
                return Err(not_found());
            }
            // only where an upload below stores a report: the path comes from the row
            if !storage_path::participant_report_path_ok(&path, tenant, participant) {
                return Err(not_found());
            }
            match storage::sign_link_in(&mut tx, &state, BUCKET, &path, LINK_SECONDS, None).await {
                Ok(url) => {
                    tx.commit().await.map_err(internal)?;
                    Ok(Json(json!({ "url": url })))
                }
                Err(e) => {
                    tracing::error!(error = %e, %document, "participant-reports: no link made");
                    Err(error(StatusCode::INTERNAL_SERVER_ERROR, "Could not open the report"))
                }
            }
        }
        _ => {
            // A care record is for care deliverers: the narrowing `log_participant_note` applies, exactly.
            let (entity_type,): (Option<String>,) =
                sqlx::query_as("select (select entity_type from public.business_entities where id = $1)")
                    .bind(entity)
                    .fetch_one(&mut *tx)
                    .await
                    .map_err(internal)?;
            // SEC6: nothing is filed into an organisation whose subscription has ended (read-only or closed),
            // before the file is read or stored
            tenant_writable_saying(&mut tx, Some(tenant), NOT_FILED).await?;
            tx.commit().await.map_err(internal)?;
            if entity_type.as_deref() == Some("plan_management") {
                return Err(error(
                    StatusCode::FORBIDDEN,
                    "Plan managers cannot file reports into a participant's care record",
                ));
            }
            let file_name = clean_file_name(ask.file_name.text());
            let report_type = ask
                .report_type
                .text()
                .filter(|t| REPORT_TYPES.contains(t))
                .unwrap_or("external_report")
                .to_string();
            let title: Option<String> = ask.title.text().map(|t| t.chars().take(500).collect());
            // refused before anything is stored: the database cannot hold it
            if title.as_deref().is_some_and(|t| t.contains('\0')) {
                return Err(error(StatusCode::BAD_REQUEST, "title is not valid text"));
            }
            let Some(encoded) = ask.file_base64.text() else {
                return Err(error(StatusCode::BAD_REQUEST, "file_base64 required"));
            };
            let bytes = match decode_file(encoded) {
                Decoded::File(bytes) => bytes,
                Decoded::WrongSize => {
                    return Err(error(StatusCode::BAD_REQUEST, "file must be between 1 byte and 15 MB"));
                }
                Decoded::Invalid => return Err(error(StatusCode::BAD_REQUEST, "invalid file encoding")),
            };
            let Some(mime_type) = report_file_type(&file_name, ask.mime_type.text()) else {
                return Err(error(
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "Only PDF, Word (.doc, .docx), JPEG and PNG files can be uploaded",
                ));
            };
            // the request is no longer needed: only the file is kept in memory while it is stored
            drop(ask);
            drop(body);
            let path = format!(
                "{tenant}/participant-reports/{participant}/{}-{file_name}",
                Uuid::new_v4()
            );
            let report = Report {
                tenant,
                participant,
                entity,
                uploaded_by,
                user: who.user_id,
                file_name,
                path,
                mime_type,
                report_type,
                title,
            };
            // Once the file has arrived, filing it is finished whether or not the caller is still there.
            let task = tokio::spawn(async move {
                let _place = place;
                file_report(&state, report, Bytes::from(bytes)).await
            });
            let document = task
                .await
                .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, "Could not record the report"))??;
            Ok(Json(json!({ "ok": true, "document_id": document })))
        }
    }
}

struct Report {
    tenant: Uuid,
    participant: Uuid,
    entity: Uuid,
    uploaded_by: String,
    user: Uuid,
    file_name: String,
    path: String,
    mime_type: &'static str,
    report_type: String,
    title: Option<String>,
}

/// Store the file, and record it, its document row and the audit entry together.
async fn file_report(state: &AppState, report: Report, bytes: Bytes) -> Result<Uuid, FnError> {
    let size = i32::try_from(bytes.len()).unwrap_or(i32::MAX);
    let mut stored = storage::store_as_service(state, BUCKET, &report.path, bytes, report.mime_type, None)
        .await
        .map_err(|e| {
            tracing::error!(error = %e, "participant-reports: the report was not stored");
            error(StatusCode::INTERNAL_SERVER_ERROR, "Could not store the report")
        })?;
    let recorded = async {
        let (document,): (Uuid,) = sqlx::query_as(
            "insert into public.client_documents (tenant_id, client_id, file_name, file_path, file_size, mime_type, \
                    document_type, status, uploaded_by, notes) \
             values ($1, $2, $3, $4, $5, $6, $7, 'received', $8, $9) returning id",
        )
        .bind(report.tenant)
        .bind(report.participant)
        .bind(&report.file_name)
        .bind(&report.path)
        .bind(size)
        .bind(report.mime_type)
        .bind(&report.report_type)
        .bind(&report.uploaded_by)
        .bind(&report.title)
        .fetch_one(&mut **stored.transaction())
        .await?;
        sqlx::query(
            "insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data) \
             values ($1, $2, 'subcontractor_participant_report', 'client_documents', \
                     jsonb_build_object('participant_id', $3::uuid, 'entity_id', $4::uuid, \
                                        'document_id', $5::uuid, 'report_type', $6::text))",
        )
        .bind(report.tenant)
        .bind(report.user)
        .bind(report.participant)
        .bind(report.entity)
        .bind(document)
        .bind(&report.report_type)
        .execute(&mut **stored.transaction())
        .await?;
        Ok::<_, sqlx::Error>(document)
    }
    .await;
    let failed = |e: &dyn std::fmt::Display| {
        tracing::error!(error = %e, "participant-reports: the report was not recorded");
        error(StatusCode::INTERNAL_SERVER_ERROR, "Could not record the report")
    };
    // not recorded: dropping the stored file takes its bytes out again
    let document = recorded.map_err(|e| failed(&e))?;
    stored.commit().await.map_err(|e| failed(&e))?;
    Ok(document)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_name_is_cut_and_cleaned_as_the_edge_function_did() {
        assert_eq!(clean_file_name(None), "report.pdf");
        assert_eq!(clean_file_name(Some("OT report (v2).pdf")), "OT report (v2).pdf");
        assert_eq!(clean_file_name(Some("résumé/../../x.pdf")), "r_sum_.._.._x.pdf");
        assert_eq!(clean_file_name(Some("a<>b\u{202E}fdp.exe")), "a_b_fdp.exe");
        let long = "a".repeat(250);
        assert_eq!(clean_file_name(Some(&long)).len(), 200);
        // a character that takes two units in the browser, cut in half at the 200th: replaced
        let split = format!("{}😀b", "a".repeat(199));
        assert_eq!(clean_file_name(Some(&split)), format!("{}_", "a".repeat(199)));
        // exactly 200 units: kept whole
        let full = format!("{}.pdf", "a".repeat(196));
        assert_eq!(clean_file_name(Some(&full)), full);
    }

    #[test]
    fn a_long_file_name_keeps_its_extension() {
        // the edge function's cut gave `a…a.pd`, which is not a type the screen offers
        let long = format!("{}.pdf", "a".repeat(197));
        let kept = clean_file_name(Some(&long));
        assert_eq!(kept, format!("{}.pdf", "a".repeat(196)));
        assert_eq!(
            report_file_type(&kept, Some("application/pdf")),
            Some("application/pdf")
        );
        let words = format!(
            "OT functional capacity assessment {} (signed copy).PDF",
            "x".repeat(200)
        );
        let kept = clean_file_name(Some(&words));
        assert_eq!(kept.len(), 200);
        assert!(
            kept.starts_with("OT functional capacity assessment xxx") && kept.ends_with("xxx.PDF"),
            "{kept}"
        );
        // cut in the middle of a character that takes two units, and cleaned, before the extension
        let split = format!("{}😀b.docx", "é".repeat(194));
        assert_eq!(clean_file_name(Some(&split)), "_.docx");
        let split = format!("{}😀b.docx", "a".repeat(194));
        assert_eq!(clean_file_name(Some(&split)), format!("{}_.docx", "a".repeat(194)));
        // what follows the last dot is no extension when it is long: the name is cut as before
        let dotted = format!("v1.{}", "a".repeat(250));
        assert_eq!(clean_file_name(Some(&dotted)), format!("v1.{}", "a".repeat(197)));
        let hidden = format!("{}.pdf\u{202E}", "a".repeat(250));
        assert_eq!(clean_file_name(Some(&hidden)), format!("{}.pdf_", "a".repeat(195)));
    }

    #[test]
    fn only_strings_are_read_and_nothing_else_is_built() {
        let ask: Ask = serde_json::from_str(
            r#"{"action": "list", "participant_id": "a\"b", "document_id": 7, "file_base64": [1, [2, {"x": "y"}]],
                "file_name": {"a": [1, 2, 3]}, "mime_type": null, "report_type": true, "title": "",
                "unknown": [[[["deep"]]]]}"#,
        )
        .unwrap();
        assert_eq!(ask.action.text(), Some("list"));
        // with an escape in it, the string is the request's text decoded
        assert_eq!(ask.participant_id.text(), Some("a\"b"));
        for field in [
            &ask.document_id,
            &ask.file_base64,
            &ask.file_name,
            &ask.mime_type,
            &ask.report_type,
            &ask.title,
        ] {
            assert_eq!(field.text(), None);
        }
        // the file is borrowed from the request, not copied
        let body = r#"{"file_base64": "JVBERi0="}"#;
        let ask: Ask = serde_json::from_str(body).unwrap();
        assert!(matches!(ask.file_base64.0, Some(Cow::Borrowed("JVBERi0="))));
        // a list of a million numbers in a field the request does not use is skipped, and what follows it read
        let mut body = String::from(r#"{"title": ["#);
        body.push_str(&"0,".repeat(1_000_000));
        body.push_str(r#"0], "participant_id": "p"}"#);
        let ask: Ask = serde_json::from_str(&body).unwrap();
        assert_eq!((ask.title.text(), ask.participant_id.text()), (None, Some("p")));
    }

    #[test]
    fn only_the_types_the_screen_offers_are_taken() {
        assert_eq!(
            report_file_type("a.pdf", Some("application/pdf")),
            Some("application/pdf")
        );
        assert_eq!(report_file_type("a.PDF", None), Some("application/pdf"));
        assert_eq!(
            report_file_type("a.docx", Some("application/octet-stream")),
            Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        );
        assert_eq!(
            report_file_type("a.doc", Some("application/msword")),
            Some("application/msword")
        );
        assert_eq!(report_file_type("scan.jpg", Some("image/jpeg")), Some("image/jpeg"));
        assert_eq!(report_file_type("scan.jpeg", Some("image/pjpeg")), Some("image/jpeg"));
        assert_eq!(report_file_type("scan.png", Some("IMAGE/PNG; x=1")), Some("image/png"));
        for (name, declared) in [
            ("a.html", Some("text/html")),
            ("a.svg", Some("image/svg+xml")),
            ("a.exe", Some("application/octet-stream")),
            ("a", Some("application/pdf")),
            ("a.pdf", Some("text/html")),
            ("a.png", Some("image/svg+xml")),
            ("a.pdf.html", Some("application/pdf")),
        ] {
            assert_eq!(report_file_type(name, declared), None, "{name} {declared:?}");
        }
    }

    #[test]
    fn the_file_is_read_as_the_browser_wrote_it() {
        let pdf = Decoded::File(b"%PDF-".to_vec());
        assert_eq!(decode_file("data:application/pdf;base64,JVBERi0="), pdf);
        assert_eq!(decode_file("JVBERi0"), pdf);
        assert_eq!(decode_file("JVBE\nRi0="), pdf);
        assert_eq!(decode_file("not base64!"), Decoded::Invalid);
        assert_eq!(decode_file("data:application/pdf;base64,"), Decoded::WrongSize);
        // far too long to be a report: refused for its size without being decoded
        let huge = "A".repeat(MAX_FILE_BYTES / 3 * 4 + 8192);
        assert_eq!(decode_file(&huge), Decoded::WrongSize);
        // just over the limit once decoded
        let over = base64::engine::general_purpose::STANDARD.encode(vec![0u8; MAX_FILE_BYTES + 1]);
        assert_eq!(decode_file(&over), Decoded::WrongSize);
    }
}
