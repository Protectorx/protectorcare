//! File storage, in the shape the browser's storage client speaks (`/storage/v1`).
//!
//! A stored file is two things: a row in `storage.objects` (bucket, name, owner, size and type) and its bytes in
//! the object store (`s3`). Who may add, read or remove a file is decided by the schema's own row-level policies
//! on `storage.objects`, exactly as before: every route here does its work on that table as the caller, and
//! touches the bytes only after the database has agreed.
//!
//! What this module guarantees on top of the policies:
//! - **Bytes never outlive or precede their row in a way a caller can see.** An upload is checked against the
//!   policies before a byte is read, stored under a fresh random key, and only then recorded; if recording fails
//!   the bytes are removed. A delete removes the row first. At worst a failure leaves bytes nobody can reach.
//! - **Keys are made here**, never from a file's name, so no name can address another file's bytes.
//! - **A bucket's size limit and allowed types are enforced**, and no upload is larger than `MAX_FILE_BYTES`.
//! - **Files are served so they cannot act as a page of this site.** The API shares the app's origin, so an
//!   uploaded HTML or SVG file opened directly would otherwise run with a signed-in user's rights. Only images
//!   and PDFs are shown in place (images inside a sandbox with scripts off); anything else is a download; and
//!   the browser is told never to guess a type.
//! - **A link to a file** (`createSignedUrl`) is made only for a file the caller can read now, names exactly that
//!   bucket and file, expires, and is signed with a key that is not the one access tokens are signed with. When
//!   it is used, the file must still exist and must not be held back by the upload scan.
//!
//! # For server-side functions (in process)
//!
//! Some functions hand out or store files on behalf of a caller who is not, under the bucket's policies, allowed
//! to do it directly (an auditor, a portal user, a subcontractor filing into another organisation's record). The
//! function decides whether the caller may, and then uses these, which act as the service (`service_role`):
//!
//! - [`sign_link_in`], inside a transaction the function has open as the service: a link to a file, exactly as
//!   the `sign` route makes one, but without asking the policies. The function must already have established
//!   that its caller may read that file. The link is the same token, served by the same route, so everything
//!   checked when a link is used still applies: the very file it was made for must still be there, and the
//!   upload scan must not be holding it back. That is also checked when the link is made, so a function can say
//!   "not available" instead of handing out a link that would not open. The answer is
//!   `<SITE_URL>/storage/v1/object/sign/<bucket>/<name>?token=...` (encoded), with `&download=<name>` when the
//!   file is to be saved rather than shown: an absolute address, as Supabase's links were, so that it opens from
//!   a page on any allowed origin. This service is served at `SITE_URL` (the app's own address, which links in
//!   emails already use for it). Without `SITE_URL` the link is the path alone, which the browser reads against
//!   the page's own address.
//! - [`store_as_service`]: put bytes in the store under a fresh key and write the file's row as the service, with
//!   the bucket's size limit and allowed types applied (and never more than `MAX_FILE_BYTES`). The row is
//!   written by an ordinary insert, so the schema's trigger enters the file for the upload scan; an old verdict
//!   under the same name is put back to waiting in the same transaction, as for an upload. The answer
//!   ([`StoredFile`]) holds that transaction open: the function adds the rows that belong with the file (a
//!   document record, an audit entry) and commits, so the file and its records are kept together or not at all.
//!   If the row cannot be written, or the transaction is not committed (an error, or the function dropping it),
//!   the bytes are taken out of the store again. Storing and committing are finished even if the request that
//!   asked for them goes away meanwhile. A function that holds a large file in memory should take an upload
//!   place first ([`upload_place`]), as the upload route does; one that anyone may call without signing in
//!   (submit-form) takes one of its own instead (`AppState::form_documents`), so that it can never hold these.
//! - [`sign_upload`]: a signed upload, in the shape Supabase's `createSignedUploadUrl` answered (`signedUrl`,
//!   `token`): the browser `PUT`s the file to `<SITE_URL>/storage/v1/object/upload/sign/<bucket>/<name>?token=...`
//!   (the bare bytes with their `Content-Type`, or the storage client's form) with no sign-in. The token names the
//!   bucket and the file's name, the types the file may be declared as, the most bytes it may have, when it
//!   expires (at most a day) and whom it is for (its holder: a key the signing function chooses, of which the
//!   token, whose claims whoever has it can read, carries only a keyed hash made with a key of its own derived from
//!   the token secret; compliance-business-profile gives the buyer's email key, the plain hash its rate limits count
//!   the buyer under), signed with a key derived from the token secret (neither the token secret nor the key links
//!   are signed with). It is good for one file, once: the file is stored through [`store_as_service`] (so the
//!   bucket's limits apply and the file is entered for the upload scan), under a name that must not be taken, and
//!   the token's single use is recorded in the same transaction as the file's row (in `rate_limit_log`, under the
//!   token's own random id, looked for under a lock however long ago it was made), so it cannot be used again even
//!   once the file has been removed. A token may be tried at most 5 times (a failed try does not use it up; 429
//!   `too_many_attempts` after that), and a try is counted only once it holds a place, so a request refused before
//!   that (503 `busy`, 409 `in_progress`) costs the token nothing; a token used or tried out is refused at once
//!   (409 `duplicate`, 429), without waiting for a place. A token is tried once at a time (a second try while one
//!   is in progress is 409 `in_progress`), and so is a holder (a try with another of its tokens while one is in
//!   progress is 409 `in_progress` too, from any network), so one holder never has more than one place; no more is
//!   read of a request than the bytes it may carry and 64 KB for the form around them, whatever the request
//!   announces; files arriving this way hold at most [`MAX_SIGNED_UPLOADS_IN_PROGRESS`] of the places uploads
//!   share (503 `busy` unless one of those and one of the shared places have both come free within 5 seconds, one
//!   wait for the two), and those from one network (an IPv4 address, an IPv6 /48) at most
//!   [`MAX_SIGNED_UPLOADS_PER_NETWORK`] of them (503 `busy` at once beyond it); and once it has a place a request
//!   must arrive within 5 seconds and a second for every 85 KB it may carry (the 2 MB logo: 30 seconds), not the
//!   120 seconds of a signed-in upload (408 `too_slow`). A file whose first bytes say it is not the PNG, JPEG, GIF,
//!   WebP or PDF it was declared as is refused. The function that signs the upload decides who may have it.
//!   The places, and the tokens, holders and networks in progress, are counted in this process's memory: each
//!   replica of the service has its own, so with more than one replica every one of these limits is multiplied by
//!   the number of replicas.
//!   Open, an owner question: the two places can still be held by one person. A holder holds at most one, and a
//!   network at most one, but a dual-stack line is two networks (its IPv4 address and its IPv6 /48), and holders
//!   cost nothing to whoever can sign in (compliance-business-profile serves any confirmed login but an
//!   auditor's): with two logins on such a line one person can stall a try in each place for its full time (about
//!   30 seconds for a 2 MB logo; 5 tries a token, 10 tokens an hour a buyer), over and over, and every other
//!   signed upload is then 503 `busy`. And everyone behind one IPv4 address (an office or carrier NAT) or inside one
//!   IPv6 /48 shares one share, so a second of them uploading at the same moment is 503 `busy` at once. The options
//!   are more places, or a wait for the network's own share (as submit-form's turns wait) instead of 503 at once.
//!   And the time a request has assumes an uplink of about 0.7 Mbit/s: a 1.9 MB logo on a slower one is cut off
//!   (408, and the try is counted); giving it longer would hold a place longer. And a holder whose try stalls (a
//!   phone that moves from Wi-Fi to its mobile network mid-upload, leaving the old connection open) has every other
//!   token refused (409 `in_progress`) until that try's time is up (about 30 seconds for a 2 MB logo), and the form
//!   says only that the upload failed: a newer try could take the stalled one's place, or the form could try the
//!   same address again after a pause on 409 `in_progress` and 503 `busy`.
//!   (The worker phone's uploads take one of these only once the worker's PIN session has been checked, and at
//!   most two per worker.)
//! - [`remove_in`], inside a transaction the function has open as the service, and [`remove_as_service`], in one
//!   of its own: take a file's row out, then (once that is committed) its bytes. Its upload scan entry stays, as
//!   for any file removed through the storage routes: it is the record of what the scanner found in those bytes
//!   (an "infected" verdict above all), and nothing that removes the file may take that away. The function must
//!   already have established that the file may go (for a path read from a row, by the rules in `storage_path`);
//!   the same checks of the bucket and name as for storing apply ([`Removable`], the only way to name one).
//!
//! None of them ever returns the database's or the store's own error text: [`FileError`] says what kind of
//! failure it was, and the cause is logged.

use crate::net::ClientIp;
use crate::s3::{Store, StoreError};
use crate::{AppState, auth::Caller, db, error::ApiError};
use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, FromRequest, Multipart, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::Response;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// Files held in memory at once on their way to the store.
pub const MAX_UPLOADS_IN_PROGRESS: usize = 8;
/// Of those places, the most that files arriving through signed uploads may hold at once (a signed upload needs
/// no sign-in, so it must never be able to keep everyone else's uploads waiting). Per process, as all of these.
pub const MAX_SIGNED_UPLOADS_IN_PROGRESS: usize = 2;
/// Of those, the most that files from one network (an IPv4 address, an IPv6 /48: `net::ClientIp::widest`) may hold
/// at once, so that no one network can hold them all. (And one holder of signed uploads holds at most one: a try
/// of each of its tokens, one at a time.)
pub const MAX_SIGNED_UPLOADS_PER_NETWORK: usize = 1;
/// No file is larger than this, whatever its bucket allows.
pub const MAX_FILE_BYTES: usize = 32 * 1024 * 1024;
/// The longest a link to a file may last: ten years (the app asks for that for organisation logos).
pub const MAX_LINK_SECONDS: i64 = 10 * 366 * 24 * 3600;
/// The most files one delete request may name, and the most one listing returns.
pub const MAX_NAMES_PER_DELETE: usize = 100;
pub const MAX_LISTED: i64 = 1000;
const MAX_NAME_BYTES: usize = 512;
/// How long an upload waits for a place before the caller is asked to retry.
const UPLOAD_WAIT: std::time::Duration = std::time::Duration::from_secs(5);
/// How long a file may take to arrive once it has a place.
pub(crate) const RECEIVE_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);
/// How long a file arriving through a signed upload may take once it has a place: 5 seconds, and a second more for
/// every 85 KB the token lets the request carry (about 0.7 Mbit/s), so the 2 MB logo has 30 seconds; never more
/// than `RECEIVE_LIMIT`. See [`signed_receive_limit`].
const SIGNED_RECEIVE_FLOOR_MS: u64 = 5_000;
const SIGNED_RECEIVE_BYTES_PER_SECOND: u64 = 85 * 1024;
/// The largest request that is not a file (a list of names to remove, a folder to list).
const MAX_JSON_BYTES: usize = 64 * 1024;
/// Path words of this API that can therefore never be bucket names.
const RESERVED: [&str; 8] = [
    "sign",
    "list",
    "authenticated",
    "public",
    "info",
    "upload",
    "move",
    "copy",
];
/// Types shown in place. Everything else is handed over as a download.
const SHOWN_IN_PLACE: [&str; 6] = [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/svg+xml",
    "application/pdf",
];

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/object/sign/{bucket}/{*name}", post(sign).get(serve_signed))
        .route("/object/list/{bucket}", post(list))
        .route("/object/authenticated/{bucket}/{*name}", get(download))
        .route("/object/{bucket}", delete(remove))
        .layer(DefaultBodyLimit::max(MAX_JSON_BYTES))
        // only an upload may be large: room for the form's own framing around the largest file
        .route(
            "/object/{bucket}/{*name}",
            get(download)
                .post(upload)
                .layer(DefaultBodyLimit::max(MAX_FILE_BYTES + 64 * 1024)),
        )
        .route(
            "/object/upload/sign/{bucket}/{*name}",
            put(upload_signed).layer(DefaultBodyLimit::max(MAX_FILE_BYTES + 64 * 1024)),
        )
}

const fn refusal(status: StatusCode, code: &'static str, message: &'static str) -> ApiError {
    ApiError::refused(status, code, message)
}
fn not_found() -> ApiError {
    refusal(StatusCode::NOT_FOUND, "not_found", "Object not found")
}
fn not_allowed() -> ApiError {
    refusal(
        StatusCode::FORBIDDEN,
        "not_allowed",
        "new row violates row-level security policy",
    )
}
fn too_large() -> ApiError {
    refusal(
        StatusCode::PAYLOAD_TOO_LARGE,
        "too_large",
        "The object exceeded the maximum allowed size",
    )
}
fn bad_request(message: &'static str) -> ApiError {
    refusal(StatusCode::BAD_REQUEST, "invalid_request", message)
}
fn not_set_up() -> ApiError {
    refusal(
        StatusCode::SERVICE_UNAVAILABLE,
        "storage_unavailable",
        "File storage is not set up",
    )
}
fn store_failed(e: StoreError) -> ApiError {
    match e {
        StoreError::Missing => not_found(),
        StoreError::Failed(why) => {
            tracing::error!(error = why, "file storage: the object store failed");
            refusal(
                StatusCode::BAD_GATEWAY,
                "storage_unavailable",
                "File storage is unavailable",
            )
        }
    }
}

/// What the database said no to, as an answer for the caller: a policy's refusal, or a name already taken.
fn refused_by_database(e: sqlx::Error) -> ApiError {
    match e.as_database_error().and_then(|d| d.code()).as_deref() {
        // insufficient privilege (a policy said no); or a policy could not even read the name as it expects
        // (for example a folder that must be an id and is not): equally a refusal
        Some("42501" | "22P02") => not_allowed(),
        Some("23505") => refusal(StatusCode::CONFLICT, "duplicate", "The resource already exists"),
        _ => ApiError::Database(e),
    }
}

/// A bucket id this service will look up: the characters object keys are made of.
fn plain_bucket(bucket: &str) -> bool {
    !bucket.is_empty()
        && bucket.len() <= 63
        && bucket.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && !RESERVED.contains(&bucket)
}

/// Characters that are not shown but change how a name reads (text direction, zero width): with them a file
/// could show one extension and have another.
fn hidden(c: char) -> bool {
    matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
}

/// A file name: folders and a name, separated by `/`, with nothing that could be read as another path.
fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME_BYTES
        && !name.chars().any(|c| c.is_control() || c == '\\' || hidden(c))
        && name
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

fn checked(bucket: &str, name: &str) -> Result<(), ApiError> {
    if plain_bucket(bucket) && plain_name(name) {
        Ok(())
    } else {
        Err(not_found())
    }
}

/// A transaction as the service itself, for what no caller may read directly (a bucket's settings) and for
/// serving a link, where there is no caller.
async fn service_tx(state: &AppState) -> Result<Transaction<'static, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "select set_config('role', 'service_role', true), set_config('statement_timeout', '5s', true), \
                set_config('jit', 'off', true)",
    )
    .execute(&mut *tx)
    .await?;
    Ok(tx)
}

async fn as_service(state: &AppState) -> Result<Transaction<'static, Postgres>, ApiError> {
    Ok(service_tx(state).await?)
}

/// The largest file a bucket takes: its own limit, and never more than the service's.
fn size_limit(bucket_limit: Option<i64>) -> usize {
    bucket_limit
        .and_then(|l| usize::try_from(l).ok())
        .map_or(MAX_FILE_BYTES, |l| l.min(MAX_FILE_BYTES))
}

struct Bucket {
    size_limit: usize,
    allowed_types: Option<Vec<String>>,
}

/// A bucket's settings, or `None` when there is no such bucket.
async fn find_bucket(state: &AppState, bucket: &str) -> Result<Option<Bucket>, sqlx::Error> {
    let mut tx = service_tx(state).await?;
    let row: Option<(Option<i64>, Option<Vec<String>>)> =
        sqlx::query_as("select file_size_limit, allowed_mime_types from storage.buckets where id = $1")
            .bind(bucket)
            .fetch_optional(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(row.map(|(limit, allowed_types)| Bucket {
        size_limit: size_limit(limit),
        allowed_types: allowed_types.filter(|t| !t.is_empty()),
    }))
}

async fn bucket_settings(state: &AppState, bucket: &str) -> Result<Bucket, ApiError> {
    find_bucket(state, bucket)
        .await?
        .ok_or(refusal(StatusCode::NOT_FOUND, "not_found", "Bucket not found"))
}

/// The type a file was declared as, reduced to `type/subtype` in lower case. Anything else is "just bytes".
fn declared_type(value: Option<&str>) -> String {
    let essence = value
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let token = |s: &str| {
        !s.is_empty()
            && s.len() <= 100
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"!#$&-^_.+".contains(&b))
    };
    match essence.split_once('/') {
        Some((kind, subtype)) if token(kind) && token(subtype) => essence,
        _ => "application/octet-stream".into(),
    }
}

fn type_allowed(allowed: &Option<Vec<String>>, mimetype: &str) -> bool {
    let Some(allowed) = allowed else {
        return true;
    };
    allowed.iter().any(|pattern| {
        let pattern = pattern.to_ascii_lowercase();
        match pattern.strip_suffix("/*") {
            Some(kind) => mimetype.split_once('/').is_some_and(|(k, _)| k == kind),
            None => pattern == mimetype,
        }
    })
}

/// What the client asked files to be cached for, as a `Cache-Control` value. Recorded with the file.
fn cache_control(seconds: Option<&str>) -> String {
    let seconds = seconds
        .map(|s| s.trim().trim_start_matches("max-age="))
        .filter(|s| !s.is_empty() && s.len() <= 9 && s.bytes().all(|b| b.is_ascii_digit()))
        .unwrap_or("3600");
    format!("max-age={seconds}")
}

struct NewObject<'a> {
    bucket: &'a str,
    name: &'a str,
    owner: Option<Uuid>,
    metadata: &'a Value,
    version: Uuid,
    replace: bool,
}

/// Record a file as the caller, under the policies. Returns the row's id and, when an existing file was
/// replaced, the version (the bytes) it had before.
///
/// Nothing here asks the database to hand a row back (`returning`): a caller may be allowed to add a file they
/// are not yet allowed to read (one held for the upload scan), and asking for it back would turn that into a
/// refusal.
async fn record(
    tx: &mut Transaction<'_, Postgres>,
    new: &NewObject<'_>,
) -> Result<(Uuid, Option<String>), sqlx::Error> {
    if new.replace {
        // Only a file the policies let this caller change is found here. One that exists but may not be changed
        // is not found, and the insert below then fails on the name being taken.
        let existing: Option<(Uuid, Option<String>)> = sqlx::query_as(
            "select id, version from storage.objects where bucket_id = $1 and name = $2 collate \"C\" for update",
        )
        .bind(new.bucket)
        .bind(new.name)
        .fetch_optional(&mut **tx)
        .await?;
        if let Some((id, old_version)) = existing {
            let changed = sqlx::query(
                "update storage.objects set metadata = $2, version = $3, owner = $4, owner_id = $4::text, \
                        last_accessed_at = now() \
                  where id = $1",
            )
            .bind(id)
            .bind(new.metadata)
            .bind(new.version.to_string())
            .bind(new.owner)
            .execute(&mut **tx)
            .await?;
            if changed.rows_affected() != 1 {
                return Err(sqlx::Error::RowNotFound);
            }
            return Ok((id, old_version));
        }
    }
    let id = Uuid::new_v4();
    sqlx::query(
        "insert into storage.objects (id, bucket_id, name, owner, owner_id, metadata, version) \
         values ($1, $2, $3, $4, $4::text, $5, $6)",
    )
    .bind(id)
    .bind(new.bucket)
    .bind(new.name)
    .bind(new.owner)
    .bind(new.metadata)
    .bind(new.version.to_string())
    .execute(&mut **tx)
    .await?;
    Ok((id, None))
}

/// The key a file's bytes are kept under: its bucket and the random version recorded on its row.
fn key_for(bucket: &str, version: Option<&str>) -> Option<String> {
    let version = Uuid::parse_str(version?).ok()?;
    Some(format!("{bucket}/{version}"))
}

struct Received {
    bytes: Bytes,
    mimetype: String,
    cache_control: String,
}

/// Read the file out of the request: the form the browser client sends (a field named `cacheControl` and the
/// file itself in a field with an empty name), or the bare bytes.
async fn receive(state: &AppState, request: Request, limit: usize) -> Result<Received, ApiError> {
    let headers = request.headers().clone();
    let content_type = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok());
    let is_form = content_type.is_some_and(|t| t.trim_start().to_ascii_lowercase().starts_with("multipart/form-data"));
    if !is_form {
        let cache = headers.get(header::CACHE_CONTROL).and_then(|v| v.to_str().ok());
        let bytes = axum::body::to_bytes(request.into_body(), limit)
            .await
            .map_err(|_| too_large())?;
        return Ok(Received {
            bytes,
            mimetype: declared_type(content_type),
            cache_control: cache_control(cache),
        });
    }
    let mut form = Multipart::from_request(request, state)
        .await
        .map_err(|_| bad_request("The upload is not a form this service can read"))?;
    let mut cache = None;
    let mut file = None;
    // a form with a great many small fields is not an upload
    for _ in 0..8 {
        let Some(field) = form.next_field().await.map_err(|_| too_large())? else {
            break;
        };
        let field_name = field.name().unwrap_or("").to_string();
        if field_name == "cacheControl" {
            cache = Some(field.text().await.map_err(|_| too_large())?);
        } else if field_name.is_empty() || field.file_name().is_some() {
            let mimetype = declared_type(field.content_type());
            let bytes = field.bytes().await.map_err(|_| too_large())?;
            if bytes.len() > limit {
                return Err(too_large());
            }
            file = Some((bytes, mimetype));
            break;
        } else {
            // any other field (the client's own notes on the file) is not kept
            let _ = field.bytes().await.map_err(|_| too_large())?;
        }
    }
    let (bytes, mimetype) = file.ok_or(bad_request("The upload has no file in it"))?;
    Ok(Received {
        bytes,
        mimetype,
        cache_control: cache_control(cache.as_deref()),
    })
}

async fn upload(
    State(state): State<AppState>,
    caller: Caller,
    Path((bucket, name)): Path<(String, String)>,
    request: Request,
) -> Result<Json<Value>, ApiError> {
    Store::of(&state).ok_or(not_set_up())?;
    checked(&bucket, &name)?;
    let replace = request
        .headers()
        .get("x-upsert")
        .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"true"));
    let settings = bucket_settings(&state, &bucket).await?;
    let announced = request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok());
    if announced.is_some_and(|n| n > settings.size_limit + 64 * 1024) {
        return Err(too_large());
    }
    let owner = caller.signed_in.map(|s| s.user_id);

    // First, with nothing read and nothing stored: would the policies let this caller record this file? The
    // attempt is made for real and then undone.
    let placeholder = json!({});
    let new = NewObject {
        bucket: &bucket,
        name: &name,
        owner,
        metadata: &placeholder,
        version: Uuid::new_v4(),
        replace,
    };
    let mut trial = db::begin(&state.pool, &caller).await?;
    record(&mut trial, &new).await.map_err(refused_by_database)?;
    trial.rollback().await?;

    let Some(place) = upload_place(&state).await else {
        return Err(refusal(
            StatusCode::SERVICE_UNAVAILABLE,
            "busy",
            "Too many uploads in progress, try again shortly",
        ));
    };
    // A file that arrives too slowly gives its place up: a few stalled uploads must not hold every place.
    let Ok(received) = tokio::time::timeout(RECEIVE_LIMIT, receive(&state, request, settings.size_limit)).await else {
        return Err(refusal(
            StatusCode::REQUEST_TIMEOUT,
            "too_slow",
            "The upload took too long to arrive",
        ));
    };
    let received = received?;
    if !type_allowed(&settings.allowed_types, &received.mimetype) {
        return Err(refusal(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "invalid_mime_type",
            "mime type is not supported",
        ));
    }
    // From here the work is finished whatever the caller does: a caller who goes away must not be able to stop it
    // between the bytes and their record.
    let version = new.version;
    let task = tokio::spawn(async move {
        let _place = place;
        store_and_record(&state, &caller, &bucket, &name, version, replace, received).await
    });
    task.await.map_err(|_| ApiError::Internal)?
}

/// Put the bytes in the store, then record them as the caller; take the bytes out again if they were not
/// recorded.
async fn store_and_record(
    state: &AppState,
    caller: &Caller,
    bucket: &str,
    name: &str,
    version: Uuid,
    replace: bool,
    received: Received,
) -> Result<Json<Value>, ApiError> {
    let store = Store::of(state).ok_or(not_set_up())?;
    let metadata = object_metadata(
        version,
        received.bytes.len(),
        &received.mimetype,
        &received.cache_control,
    );
    let new = NewObject {
        bucket,
        name,
        owner: caller.signed_in.map(|s| s.user_id),
        metadata: &metadata,
        version,
        replace,
    };
    let key = key_for(bucket, Some(&version.to_string())).ok_or(ApiError::Internal)?;
    store.put(&key, received.bytes).await.map_err(store_failed)?;

    // The bytes are in place; now the record, as the caller, for real. The session and the policies are checked
    // again: anything may have changed while the file was arriving.
    let recorded = async {
        let mut tx = db::begin(&state.pool, caller).await?;
        let done = record(&mut tx, &new).await.map_err(refused_by_database)?;
        // A scan verdict is for the bytes that were scanned. If this name already has one (the file was
        // replaced, or removed and put back), it does not carry over to the new bytes: the entry is put back to
        // waiting, in the same transaction as the record, as the service (a caller may not write scan entries).
        // The schema's trigger does the same from migration 20261206100000 on; this makes it hold on a database
        // that has not had that migration yet. It is the last thing done in this transaction: nothing may be
        // added after it, since it would run with the service's rights.
        sqlx::query("select set_config('role', 'service_role', true)")
            .execute(&mut *tx)
            .await?;
        scan_again(&mut tx, bucket, name).await?;
        tx.commit().await?;
        Ok::<_, ApiError>(done)
    }
    .await;
    let (id, replaced) = match recorded {
        Ok(done) => done,
        Err(e) => {
            // Was it recorded after all? (An answer to "commit" can be lost on the way back.) Only when the
            // database says there is no row with these bytes are they removed.
            match recorded_id(state, bucket, name, version).await {
                Ok(Some(id)) => (id, None),
                Ok(None) => {
                    if let Err(e) = store.delete(&key).await {
                        tracing::warn!(key, error = ?e, "file storage: bytes of an upload that was not recorded were left behind");
                    }
                    return Err(e);
                }
                Err(_) => {
                    tracing::warn!(
                        key,
                        "file storage: could not tell whether an upload was recorded; its bytes are kept"
                    );
                    return Err(e);
                }
            }
        }
    };
    if let Some(old_key) = key_for(bucket, replaced.as_deref())
        && old_key != key
        && let Err(e) = store.delete(&old_key).await
    {
        tracing::warn!(key = old_key, error = ?e, "file storage: bytes of a replaced file were left behind");
    }
    Ok(Json(json!({ "Id": id, "Key": format!("{bucket}/{name}") })))
}

/// What a file's row records about it, in the shape Supabase's storage wrote.
fn object_metadata(version: Uuid, size: usize, mimetype: &str, cache_control: &str) -> Value {
    json!({
        "eTag": format!("\"{version}\""),
        "size": size,
        "mimetype": mimetype,
        "cacheControl": cache_control,
        "lastModified": chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        "contentLength": size,
        "httpStatusCode": 200,
    })
}

/// Put a name's scan entry back to waiting: a verdict is for the bytes that were scanned, and the name now has
/// new ones. As the service (a caller may not write scan entries), so the transaction must already be the
/// service's.
async fn scan_again(tx: &mut Transaction<'_, Postgres>, bucket: &str, name: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "update public.upload_scans set scan_status = 'pending', scan_engine = null, scan_detail = null, \
                detected_type = null, sha256 = null, size_bytes = null, scanned_at = null \
          where bucket = $1 and path = $2 and scan_status <> 'pending'",
    )
    .bind(bucket)
    .bind(name)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// A place among the uploads held in memory at once, waiting a few seconds for one; `None` if none came free.
/// Held until the file is in the store.
pub(crate) async fn upload_place(state: &AppState) -> Option<tokio::sync::OwnedSemaphorePermit> {
    tokio::time::timeout(UPLOAD_WAIT, state.uploads.clone().acquire_owned())
        .await
        .ok()?
        .ok()
}

/// The id of the row that holds exactly this version of this file, if there is one.
async fn recorded_id(state: &AppState, bucket: &str, name: &str, version: Uuid) -> Result<Option<Uuid>, sqlx::Error> {
    let mut tx = service_tx(state).await?;
    let row: Option<(Uuid,)> = sqlx::query_as(
        "select id from storage.objects where bucket_id = $1 and name = $2 collate \"C\" and version = $3",
    )
    .bind(bucket)
    .bind(name)
    .bind(version.to_string())
    .fetch_optional(&mut *tx)
    .await?;
    Ok(row.map(|(id,)| id))
}

/// A file name for a `Content-Disposition` header: a plain fallback, and the real name encoded beside it.
fn disposition(kind: &str, file_name: &str) -> String {
    let file_name = file_name.rsplit('/').next().unwrap_or("");
    let file_name = if file_name.is_empty() { "download" } else { file_name };
    let plain: String = file_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || "._- ".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut encoded = String::new();
    for byte in file_name.bytes() {
        if byte.is_ascii_alphanumeric() || b"._-".contains(&byte) {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    format!("{kind}; filename=\"{plain}\"; filename*=UTF-8''{encoded}")
}

/// The name a file is saved under when the link asks for one (`download=<name>`): the name asked for, with each
/// `/` or `\`, control character, and character that changes how a name reads (text direction, zero width) made
/// `_`, so that it is one plain name that shows what it is. `None`, for the file's own name, when nothing is
/// asked for or nothing usable is left.
fn download_name(chosen: &str) -> Option<String> {
    if chosen.len() > MAX_NAME_BYTES {
        return None;
    }
    let name: String = chosen
        .chars()
        .map(|c| {
            if c == '/' || c == '\\' || c.is_control() || hidden(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    (!name.trim().is_empty() && name != "." && name != "..").then_some(name)
}

/// The headers a file is served with: see the module's note on why a stored file must never be a page here.
fn presentation(headers: &mut HeaderMap, mimetype: &str, name: &str, download_as: Option<&str>) {
    let mimetype = declared_type(Some(mimetype));
    let in_place = download_as.is_none() && SHOWN_IN_PLACE.contains(&mimetype.as_str());
    let chosen = download_as.and_then(download_name);
    let shown_as = chosen.as_deref().unwrap_or(name);
    let value = disposition(if in_place { "inline" } else { "attachment" }, shown_as);
    if let Ok(value) = HeaderValue::from_str(&value) {
        headers.insert(header::CONTENT_DISPOSITION, value);
    }
    if let Ok(value) = HeaderValue::from_str(&mimetype) {
        headers.insert(header::CONTENT_TYPE, value);
    }
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    // a link is the permission to read the file: it is never passed on to wherever the file points
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    // An image runs nothing and loads nothing, whatever is inside it (an SVG can carry script). A PDF is left to
    // the browser's own viewer, which does not start inside a sandbox.
    if mimetype != "application/pdf" {
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
        );
    }
}

/// The stored bytes of a version, ready to stream.
async fn open(store: &Store<'_>, bucket: &str, version: Option<&str>) -> Result<reqwest::Response, StoreError> {
    // a row whose bytes this service did not store has none to give
    let key = key_for(bucket, version).ok_or(StoreError::Missing)?;
    store.get(&key).await
}

/// The answer that streams a file on to the caller.
fn respond(
    stored: reqwest::Response,
    name: &str,
    metadata: &Value,
    download_as: Option<&str>,
    caching: &'static str,
) -> Response {
    let mut response = Response::new(Body::empty());
    let headers = response.headers_mut();
    let mimetype = metadata.get("mimetype").and_then(Value::as_str).unwrap_or("");
    presentation(headers, mimetype, name, download_as);
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(caching));
    if let Some(length) = stored.content_length() {
        headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    }
    *response.body_mut() = Body::from_stream(stored.bytes_stream());
    response
}

#[derive(Deserialize)]
struct DownloadQuery {
    download: Option<String>,
}

/// A file, for a caller the policies let read it.
async fn download(
    State(state): State<AppState>,
    caller: Caller,
    Path((bucket, name)): Path<(String, String)>,
    Query(query): Query<DownloadQuery>,
) -> Result<Response, ApiError> {
    let store = Store::of(&state).ok_or(not_set_up())?;
    checked(&bucket, &name)?;
    // A file replaced between reading its row and fetching its bytes has new bytes under a new version: look once
    // more before saying it is not there.
    let mut tried: Option<Option<String>> = None;
    for _ in 0..2 {
        let mut tx = db::begin(&state.pool, &caller).await?;
        let row: Option<(Option<String>, Option<Value>)> = sqlx::query_as(
            "select version, metadata from storage.objects where bucket_id = $1 and name = $2 collate \"C\"",
        )
        .bind(&bucket)
        .bind(&name)
        .fetch_optional(&mut *tx)
        .await
        .map_err(refused_by_database)?;
        tx.commit().await?;
        let (version, metadata) = row.ok_or(not_found())?;
        if tried.as_ref() == Some(&version) {
            break;
        }
        match open(&store, &bucket, version.as_deref()).await {
            Ok(stored) => {
                return Ok(respond(
                    stored,
                    &name,
                    &metadata.unwrap_or(Value::Null),
                    query.download.as_deref(),
                    "no-store",
                ));
            }
            Err(StoreError::Missing) => tried = Some(version),
            Err(e) => return Err(store_failed(e)),
        }
    }
    Err(not_found())
}

/// Whether the file in row `o` of `storage.objects` may be served through a link now: the upload scan is not
/// holding it back (never scanned clean in a bucket that requires it, or found infected in any bucket). A
/// literal, so that it can be put into statements with `concat!`.
macro_rules! servable {
    () => {
        "(public.upload_read_allowed(o.bucket_id, o.name, o.created_at) \
          and not exists (select 1 from public.upload_scans s \
                           where s.bucket = o.bucket_id and s.path = o.name and s.scan_status = 'infected'))"
    };
}

/// The key links are signed with: made from the token secret, but not that secret, so a link's signature is
/// never a valid access token and an access token never a valid link.
fn link_mac(secret: &str, expires: i64, bucket: &str, id: Uuid, name: &str) -> Hmac<Sha256> {
    let mut derive = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes a key of any length");
    derive.update(b"protectorcare file link v1");
    let key = derive.finalize().into_bytes();
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).expect("HMAC takes a key of any length");
    // a bucket id has no line break in it, so the parts cannot run into one another
    mac.update(format!("{expires}\n{bucket}\n{}\n{name}", id.simple()).as_bytes());
    mac
}

/// A link's token: when it expires, which stored file it is for (the row's id, so that a different file later
/// put under the same name is not opened by it), and the signature over those with the bucket and name.
fn link_token(secret: &str, expires: i64, bucket: &str, id: Uuid, name: &str) -> String {
    let signature = link_mac(secret, expires, bucket, id, name).finalize().into_bytes();
    format!("{expires}.{}.{}", id.simple(), URL_SAFE_NO_PAD.encode(signature))
}

/// The file `token` is a link to, if it is one this service signed for exactly this bucket and name and it has
/// not expired at `now`.
fn link_target(secret: &str, token: &str, bucket: &str, name: &str, now: i64) -> Option<Uuid> {
    let mut parts = token.split('.');
    let (expires, id, signature) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some() {
        return None;
    }
    if expires.is_empty() || expires.len() > 12 || !expires.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return None;
    }
    let (expires, id) = (expires.parse::<i64>().ok()?, Uuid::parse_str(id).ok()?);
    let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
    // compared in constant time
    let genuine = link_mac(secret, expires, bucket, id, name)
        .verify_slice(&signature)
        .is_ok();
    (genuine && now < expires).then_some(id)
}

#[derive(Deserialize)]
struct SignRequest {
    #[serde(rename = "expiresIn")]
    expires_in: i64,
}

/// A link to a file the caller can read now.
async fn sign(
    State(state): State<AppState>,
    caller: Caller,
    Path((bucket, name)): Path<(String, String)>,
    Json(body): Json<SignRequest>,
) -> Result<Json<Value>, ApiError> {
    Store::of(&state).ok_or(not_set_up())?;
    checked(&bucket, &name)?;
    if !(1..=MAX_LINK_SECONDS).contains(&body.expires_in) {
        return Err(bad_request("expiresIn must be between one second and ten years"));
    }
    let mut tx = db::begin(&state.pool, &caller).await?;
    let readable: Option<(Uuid,)> =
        sqlx::query_as("select id from storage.objects where bucket_id = $1 and name = $2 collate \"C\"")
            .bind(&bucket)
            .bind(&name)
            .fetch_optional(&mut *tx)
            .await
            .map_err(refused_by_database)?;
    tx.commit().await?;
    let (id,) = readable.ok_or(not_found())?;
    let expires = chrono::Utc::now().timestamp() + body.expires_in;
    let token = link_token(&state.config.jwt_secret, expires, &bucket, id, &name);
    // the client puts its own base address in front and encodes the whole
    Ok(Json(
        json!({ "signedURL": format!("/object/sign/{bucket}/{name}?token={token}") }),
    ))
}

#[derive(Deserialize)]
struct SignedQuery {
    token: Option<String>,
    download: Option<String>,
}

/// A file, for whoever holds a link to it. There is no caller here: the link is the permission.
async fn serve_signed(
    State(state): State<AppState>,
    Path((bucket, name)): Path<(String, String)>,
    Query(query): Query<SignedQuery>,
) -> Result<Response, ApiError> {
    let store = Store::of(&state).ok_or(not_set_up())?;
    checked(&bucket, &name)?;
    let token = query.token.as_deref().unwrap_or("");
    let now = chrono::Utc::now().timestamp();
    let Some(id) = link_target(&state.config.jwt_secret, token, &bucket, &name, now) else {
        return Err(bad_request("The link is not valid or has expired"));
    };
    // The link was made for a file its maker could read then. Two things are asked again now, because they can
    // change after a link is made and a link may last years: that very file is still there (not another put
    // under its name since), and the upload scan is not holding it back (never scanned clean in a bucket that
    // requires it, or found infected in any bucket).
    let mut tx = as_service(&state).await?;
    let row: Option<(Option<String>, Option<Value>, bool)> = sqlx::query_as(concat!(
        "select o.version, o.metadata, ",
        servable!(),
        " from storage.objects o where o.bucket_id = $1 and o.name = $2 collate \"C\" and o.id = $3"
    ))
    .bind(&bucket)
    .bind(&name)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    let Some((version, metadata, true)) = row else {
        return Err(not_found());
    };
    let stored = open(&store, &bucket, version.as_deref()).await.map_err(store_failed)?;
    Ok(respond(
        stored,
        &name,
        &metadata.unwrap_or(Value::Null),
        query.download.as_deref(),
        "private, max-age=60",
    ))
}

#[derive(Deserialize)]
struct RemoveRequest {
    prefixes: Vec<String>,
}

/// Remove the named files the policies let the caller remove. Names that are not theirs to remove, or not
/// there, are passed over; the answer lists what was removed.
async fn remove(
    State(state): State<AppState>,
    caller: Caller,
    Path(bucket): Path<String>,
    Json(body): Json<RemoveRequest>,
) -> Result<Json<Value>, ApiError> {
    Store::of(&state).ok_or(not_set_up())?;
    if !plain_bucket(&bucket) {
        return Err(not_found());
    }
    if body.prefixes.len() > MAX_NAMES_PER_DELETE {
        return Err(bad_request("Too many files named in one request"));
    }
    let names: Vec<String> = body.prefixes.into_iter().filter(|n| plain_name(n)).collect();
    let mut tx = db::begin(&state.pool, &caller).await?;
    let removed: Vec<(Option<String>, Value)> = sqlx::query_as(
        "delete from storage.objects o where o.bucket_id = $1 and o.name collate \"C\" = any($2) \
         returning o.version, jsonb_build_object('id', o.id, 'name', o.name, 'bucket_id', o.bucket_id, \
           'owner', o.owner, 'created_at', o.created_at, 'updated_at', o.updated_at, \
           'last_accessed_at', o.last_accessed_at, 'metadata', o.metadata)",
    )
    .bind(&bucket)
    .bind(&names)
    .fetch_all(&mut *tx)
    .await
    .map_err(refused_by_database)?;
    tx.commit().await?;
    // The rows are gone, so nothing can reach these bytes any more; now the bytes themselves. This is finished
    // whatever the caller does: one who goes away must not leave removed files' bytes behind.
    let task = tokio::spawn(async move {
        let Some(store) = Store::of(&state) else {
            return Vec::new();
        };
        let mut answer = Vec::with_capacity(removed.len());
        for (version, row) in removed {
            if let Some(key) = key_for(&bucket, version.as_deref())
                && let Err(e) = store.delete(&key).await
            {
                tracing::warn!(key, error = ?e, "file storage: bytes of a removed file were left behind");
            }
            answer.push(row);
        }
        answer
    });
    Ok(Json(Value::Array(task.await.map_err(|_| ApiError::Internal)?)))
}

/// How many entries one listing returns: what was asked for, within bounds.
fn page_size(asked: Option<i64>) -> i64 {
    asked.unwrap_or(100).clamp(1, MAX_LISTED)
}

#[derive(Deserialize)]
struct SortBy {
    column: Option<String>,
    order: Option<String>,
}

#[derive(Deserialize)]
struct ListRequest {
    prefix: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
    #[serde(rename = "sortBy")]
    sort_by: Option<SortBy>,
}

/// What is directly inside a folder, of the files the caller can read: files with their details, and folders
/// by name only.
async fn list(
    State(state): State<AppState>,
    caller: Caller,
    Path(bucket): Path<String>,
    Json(body): Json<ListRequest>,
) -> Result<Json<Value>, ApiError> {
    Store::of(&state).ok_or(not_set_up())?;
    // Nothing in the app lists files signed out, and a listing is the costliest thing here to ask for.
    caller.require_signed_in()?;
    if !plain_bucket(&bucket) {
        return Err(not_found());
    }
    let folder = body.prefix.as_deref().unwrap_or("").trim_matches('/');
    if !folder.is_empty() && !plain_name(folder) {
        return Ok(Json(json!([])));
    }
    let folder = if folder.is_empty() {
        String::new()
    } else {
        format!("{folder}/")
    };
    // the order is one of a fixed set of phrases: nothing of the request's is put into the statement
    let column = match body.sort_by.as_ref().and_then(|s| s.column.as_deref()) {
        // folders have no times of their own: they come after the files
        Some("updated_at") => "(case when is_folder then null else updated_at end)",
        Some("created_at") => "(case when is_folder then null else created_at end)",
        Some("last_accessed_at") => "(case when is_folder then null else last_accessed_at end)",
        _ => "name",
    };
    let direction = match body.sort_by.as_ref().and_then(|s| s.order.as_deref()) {
        Some(order) if order.eq_ignore_ascii_case("desc") => "desc",
        _ => "asc",
    };
    let statement = format!(
        "with inside as ( \
           select o.id, o.updated_at, o.created_at, o.last_accessed_at, o.metadata, \
                  substr(o.name, char_length($2) + 1) as rest \
             from storage.objects o \
            where o.bucket_id = $1 and starts_with(o.name collate \"C\", $2) \
         ), entries as ( \
           select distinct on (is_folder, name) \
                  split_part(rest, '/', 1) as name, position('/' in rest) > 0 as is_folder, \
                  id, updated_at, created_at, last_accessed_at, metadata \
             from inside where rest <> '' \
            order by is_folder, name \
         ) \
         select jsonb_build_object('name', name, \
                  'id', case when is_folder then null else id end, \
                  'updated_at', case when is_folder then null else updated_at end, \
                  'created_at', case when is_folder then null else created_at end, \
                  'last_accessed_at', case when is_folder then null else last_accessed_at end, \
                  'metadata', case when is_folder then null else metadata end) \
           from entries \
          order by {column} {direction} nulls last, name \
          limit $3 offset $4"
    );
    let mut tx = db::begin(&state.pool, &caller).await?;
    let rows: Vec<(Value,)> = sqlx::query_as(sqlx::AssertSqlSafe(statement))
        .bind(&bucket)
        .bind(&folder)
        .bind(page_size(body.limit))
        .bind(body.offset.unwrap_or(0).max(0))
        .fetch_all(&mut *tx)
        .await
        .map_err(refused_by_database)?;
    tx.commit().await?;
    Ok(Json(Value::Array(rows.into_iter().map(|(row,)| row).collect())))
}

// ---- For server-side functions, in process (see the module's notes) --------------------------------------------

/// Why an in-process storage call did not do what was asked. Never shown to a caller as it is: a function answers
/// in its own words, and the cause has been logged.
#[derive(Debug)]
pub(crate) enum FileError {
    /// No object store is configured.
    NotSetUp,
    /// No such bucket, a bucket or name this service never serves, or (for a link) no file under that name.
    NotFound,
    /// The file is there, but the upload scan is holding it back, so a link to it would not open.
    HeldBack,
    /// Larger than the bucket (or the service) takes.
    TooLarge,
    /// A type the bucket does not take.
    TypeNotAllowed,
    /// The name is already taken.
    NameTaken,
    /// A link was asked for for less than a second or more than ten years (a signed upload: more than a day), or a
    /// signed upload for no type, no bytes or no holder.
    BadLifetime,
    /// The object store failed, or the work could not be finished.
    Unavailable,
    Database(sqlx::Error),
}

impl From<sqlx::Error> for FileError {
    fn from(e: sqlx::Error) -> Self {
        Self::Database(e)
    }
}

impl std::fmt::Display for FileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotSetUp => f.write_str("file storage is not set up"),
            Self::NotFound => f.write_str("no such file"),
            Self::HeldBack => f.write_str("the file is held back by the upload scan"),
            Self::TooLarge => f.write_str("the file is larger than its bucket takes"),
            Self::TypeNotAllowed => f.write_str("the file's type is not one its bucket takes"),
            Self::NameTaken => f.write_str("the name is taken"),
            Self::BadLifetime => f.write_str("a link was asked for with a lifetime or limits out of range"),
            Self::Unavailable => f.write_str("the object store failed"),
            Self::Database(e) => write!(f, "database: {e}"),
        }
    }
}

/// `text` as it goes into a URL: everything but the unreserved characters encoded, and `/` too unless
/// `keep_slash` (between the folders of a name).
fn url_encoded(text: &str, keep_slash: bool) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) || (keep_slash && byte == b'/') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// A link on this service: `site` (`SITE_URL`, if set) and the path. See the module's notes.
fn link_path(site: Option<&str>, bucket: &str, name: &str, token: &str, download_as: Option<&str>) -> String {
    let mut link = format!(
        "{}/storage/v1/object/sign/{bucket}/{}?token={token}",
        site.unwrap_or(""),
        url_encoded(name, true)
    );
    if let Some(download_as) = download_as {
        link.push_str("&download=");
        link.push_str(&url_encoded(download_as, false));
    }
    link
}

/// A link to a file, for a server-side function whose caller it has itself found may read that file: see the
/// module's notes. Made inside a transaction the function has open and has made the service's (`service_role`),
/// for example one in which it has just recorded that the file is being opened, so that the record is kept only
/// if a link is given. `download_as`: `None` to show the file in place where its type allows; `Some(name)` to
/// have it saved under that name, or under its own with `Some("")`.
pub(crate) async fn sign_link_in(
    tx: &mut Transaction<'_, Postgres>,
    state: &AppState,
    bucket: &str,
    name: &str,
    expires_in: i64,
    download_as: Option<&str>,
) -> Result<String, FileError> {
    Store::of(state).ok_or(FileError::NotSetUp)?;
    if !(plain_bucket(bucket) && plain_name(name)) {
        return Err(FileError::NotFound);
    }
    if !(1..=MAX_LINK_SECONDS).contains(&expires_in) {
        return Err(FileError::BadLifetime);
    }
    let row: Option<(Uuid, bool)> = sqlx::query_as(concat!(
        "select o.id, ",
        servable!(),
        " from storage.objects o where o.bucket_id = $1 and o.name = $2 collate \"C\""
    ))
    .bind(bucket)
    .bind(name)
    .fetch_optional(&mut **tx)
    .await?;
    let (id, servable) = row.ok_or(FileError::NotFound)?;
    if !servable {
        return Err(FileError::HeldBack);
    }
    let expires = chrono::Utc::now().timestamp() + expires_in;
    let token = link_token(&state.config.jwt_secret, expires, bucket, id, name);
    Ok(link_path(
        state.config.site_url.as_deref(),
        bucket,
        name,
        &token,
        download_as,
    ))
}

/// A file a server-side function has stored ([`store_as_service`]): its bytes are in the store and its row is
/// written, in a transaction (as the service) that is still open.
pub(crate) struct StoredFile {
    /// The file's row in `storage.objects`.
    pub(crate) id: Uuid,
    tx: Option<Transaction<'static, Postgres>>,
    /// Whether dropping this must take the bytes out of the store again: until `commit` takes over.
    owns_bytes: bool,
    state: AppState,
    bucket: String,
    name: String,
    version: Uuid,
}

impl StoredFile {
    /// The open transaction, as the service. Rows that belong with the file go in here, so that they and the
    /// file are recorded together or not at all.
    pub(crate) fn transaction(&mut self) -> &mut Transaction<'static, Postgres> {
        self.tx
            .as_mut()
            .expect("a stored file's transaction is open until it is committed")
    }

    /// Commit the file's row and whatever was added to its transaction, and answer the row's id. If the
    /// database does not record them, the bytes are taken out of the store again. Finished even if the caller
    /// goes away meanwhile.
    pub(crate) async fn commit(mut self) -> Result<Uuid, FileError> {
        let tx = self.tx.take().expect("a stored file is committed once");
        // From here the task below decides what becomes of the bytes; dropping `self` must not remove them.
        self.owns_bytes = false;
        let (state, bucket, name, version, id) = (
            self.state.clone(),
            self.bucket.clone(),
            self.name.clone(),
            self.version,
            self.id,
        );
        let task = tokio::spawn(async move {
            let Err(e) = tx.commit().await else {
                return Ok(id);
            };
            // Was it recorded after all? (An answer to "commit" can be lost on the way back.) Only when the
            // database says there is no row with these bytes are they removed.
            match recorded_id(&state, &bucket, &name, version).await {
                Ok(Some(_)) => Ok(id),
                Ok(None) => {
                    remove_bytes(&state, &bucket, version).await;
                    Err(FileError::Database(e))
                }
                Err(_) => {
                    tracing::warn!(
                        bucket,
                        %version,
                        "file storage: could not tell whether a stored file was recorded; its bytes are kept"
                    );
                    Err(FileError::Database(e))
                }
            }
        });
        task.await.map_err(|_| FileError::Unavailable)?
    }
}

impl Drop for StoredFile {
    fn drop(&mut self) {
        if !self.owns_bytes {
            return;
        }
        // Never committed: the transaction is rolled back as it is dropped, so no row will ever point to the
        // bytes. They are taken out of the store.
        let (state, bucket, version) = (self.state.clone(), self.bucket.clone(), self.version);
        match tokio::runtime::Handle::try_current() {
            Ok(runtime) => {
                runtime.spawn(async move { remove_bytes(&state, &bucket, version).await });
            }
            Err(_) => tracing::warn!(
                bucket,
                %version,
                "file storage: bytes of a file that was not recorded were left behind"
            ),
        }
    }
}

/// Take the bytes of one version of a file out of the store; a failure is logged and leaves bytes nothing points
/// to.
async fn remove_bytes(state: &AppState, bucket: &str, version: Uuid) {
    let (Some(store), Some(key)) = (Store::of(state), key_for(bucket, Some(&version.to_string()))) else {
        return;
    };
    if let Err(e) = store.delete(&key).await {
        tracing::warn!(key, error = ?e, "file storage: bytes of a file that was not recorded were left behind");
    }
}

/// Store a file as the service, for a server-side function: see the module's notes. Nothing is stored when the
/// bucket does not take the file. `mimetype` is what the file is recorded (and later served) as; `owner` the
/// user it is recorded as belonging to, if any.
pub(crate) async fn store_as_service(
    state: &AppState,
    bucket: &str,
    name: &str,
    bytes: Bytes,
    mimetype: &str,
    owner: Option<Uuid>,
) -> Result<StoredFile, FileError> {
    Store::of(state).ok_or(FileError::NotSetUp)?;
    if !(plain_bucket(bucket) && plain_name(name)) {
        return Err(FileError::NotFound);
    }
    let settings = find_bucket(state, bucket).await?.ok_or(FileError::NotFound)?;
    if bytes.len() > settings.size_limit {
        return Err(FileError::TooLarge);
    }
    let mimetype = declared_type(Some(mimetype));
    if !type_allowed(&settings.allowed_types, &mimetype) {
        return Err(FileError::TypeNotAllowed);
    }
    // From here the work is finished whatever the caller does: a caller who goes away must not be able to stop
    // it between the bytes and their row. (If nobody is left to commit, dropping the answer removes the bytes.)
    let (state, bucket, name) = (state.clone(), bucket.to_string(), name.to_string());
    let task = tokio::spawn(async move { store_and_open(state, bucket, name, bytes, mimetype, owner).await });
    task.await.map_err(|_| FileError::Unavailable)?
}

async fn store_and_open(
    state: AppState,
    bucket: String,
    name: String,
    bytes: Bytes,
    mimetype: String,
    owner: Option<Uuid>,
) -> Result<StoredFile, FileError> {
    let version = Uuid::new_v4();
    let metadata = object_metadata(version, bytes.len(), &mimetype, &cache_control(None));
    let key = key_for(&bucket, Some(&version.to_string())).ok_or(FileError::Unavailable)?;
    {
        let store = Store::of(&state).ok_or(FileError::NotSetUp)?;
        store.put(&key, bytes).await.map_err(|e| {
            tracing::error!(error = ?e, "file storage: the object store failed");
            FileError::Unavailable
        })?;
    }
    // The bytes are in the store: from here this answer owns them, and dropping it uncommitted removes them.
    let mut stored = StoredFile {
        id: Uuid::nil(),
        tx: None,
        owns_bytes: true,
        state,
        bucket,
        name,
        version,
    };
    let mut tx = service_tx(&stored.state).await?;
    let new = NewObject {
        bucket: &stored.bucket,
        name: &stored.name,
        owner,
        metadata: &metadata,
        version,
        replace: false,
    };
    let (id, _) =
        record(&mut tx, &new)
            .await
            .map_err(|e| match e.as_database_error().and_then(|d| d.code()).as_deref() {
                Some("23505") => FileError::NameTaken,
                _ => FileError::Database(e),
            })?;
    scan_again(&mut tx, &stored.bucket, &stored.name).await?;
    stored.id = id;
    stored.tx = Some(tx);
    Ok(stored)
}

/// A file a server-side function has taken out of the records ([`remove_in`]); its bytes are still in the store.
#[derive(Debug)]
pub(crate) struct RemovedFile {
    bucket: String,
    version: Option<String>,
}

/// A file a server-side function may remove: a bucket and a name of the shapes this service stores (the same
/// checks as for storing). The only way to name a file to [`remove_in`].
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Removable {
    bucket: String,
    name: String,
}

impl Removable {
    /// `None` for a bucket or name this service never stores (one that could be read as another path).
    pub(crate) fn new(bucket: &str, name: &str) -> Option<Self> {
        (plain_bucket(bucket) && plain_name(name)).then(|| Self {
            bucket: bucket.to_string(),
            name: name.to_string(),
        })
    }
}

/// Take a file's row out of `storage.objects` inside a transaction the function has open as the service, so that
/// it goes together with the function's own changes or not at all. `None` when there is no such file. Its upload
/// scan entry is left as it is: the record of what the scanner found in those bytes stays whatever becomes of
/// them (the schema's trigger puts it back to waiting if a file is ever stored under the name again). Once the
/// transaction is committed, [`RemovedFile::remove_bytes`] takes the bytes out of the store; until then nothing
/// can reach them but nothing is lost either.
pub(crate) async fn remove_in(
    tx: &mut Transaction<'_, Postgres>,
    file: &Removable,
) -> Result<Option<RemovedFile>, sqlx::Error> {
    let removed: Option<(Option<String>,)> = sqlx::query_as(
        "delete from storage.objects where bucket_id = $1 and name = $2 collate \"C\" returning version",
    )
    .bind(&file.bucket)
    .bind(&file.name)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(removed.map(|(version,)| RemovedFile {
        bucket: file.bucket.clone(),
        version,
    }))
}

impl RemovedFile {
    /// Take the bytes out of the store, once the removal of the row has been committed. Finished even if the
    /// caller goes away meanwhile; a failure is logged and leaves bytes nothing points to.
    pub(crate) async fn remove_bytes(self, state: &AppState) {
        let state = state.clone();
        let task = tokio::spawn(async move {
            let (Some(store), Some(key)) = (Store::of(&state), key_for(&self.bucket, self.version.as_deref())) else {
                return;
            };
            if let Err(e) = store.delete(&key).await {
                tracing::warn!(key, error = ?e, "file storage: bytes of a removed file were left behind");
            }
        });
        let _ = task.await;
    }
}

// ---- Signed uploads (`createSignedUploadUrl`) ------------------------------------------------------------------

/// The longest a signed upload may be used for: a day (its one use is remembered for as long).
pub(crate) const MAX_UPLOAD_LINK_SECONDS: i64 = 24 * 3600;
/// The name a signed upload's one use is recorded under (`rate_limit_log`, with the token's random id).
const UPLOAD_ONCE: &str = "storage-signed-upload";
/// The name its attempts are counted under, and how many it may have: a token is used up by its file, not by a
/// failed attempt, so without a count one token could be tried again and again until it expires. A try is counted
/// once it holds a place, not before.
const UPLOAD_ATTEMPT: &str = "storage-signed-upload-attempt";
pub(crate) const MAX_UPLOAD_ATTEMPTS: i32 = 5;
/// Room for the storage client's form around the file (its boundaries, headers and `cacheControl` field).
const FORM_FRAMING_BYTES: usize = 64 * 1024;
/// The longest token read.
const MAX_UPLOAD_TOKEN_CHARS: usize = 4096;

/// What a server-side function lets one signed upload put in the store.
pub(crate) struct UploadGrant<'a> {
    pub bucket: &'a str,
    pub name: &'a str,
    /// The types the file may be declared as (`type/subtype`).
    pub types: &'a [&'a str],
    /// The most bytes the file may have (the bucket's own limit applies as well).
    pub max_bytes: usize,
    /// For how many seconds the upload may be made: at most [`MAX_UPLOAD_LINK_SECONDS`].
    pub expires_in: i64,
    /// Whom the upload is for: a key the signing function chooses, the same for all of one holder's uploads. The
    /// token carries only a keyed hash of it ([`holder_claim`]), since whoever has the token can read its claims. A
    /// holder's tokens are tried one at a time, so one holder never has more than one of the places signed uploads
    /// share.
    pub holder: &'a str,
}

/// A signed upload, as Supabase's `createSignedUploadUrl` answered it: where to `PUT` the file, and the token in
/// that address.
#[derive(Debug)]
pub(crate) struct SignedUpload {
    pub signed_url: String,
    pub token: String,
}

/// What a signed upload's token says, and signs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct UploadClaims {
    #[serde(rename = "b")]
    bucket: String,
    #[serde(rename = "n")]
    name: String,
    #[serde(rename = "t")]
    types: Vec<String>,
    #[serde(rename = "m")]
    max_bytes: usize,
    #[serde(rename = "e")]
    expires: i64,
    /// The token's own random id: what its one use is recorded under.
    #[serde(rename = "j")]
    once: String,
    /// Whom it is for: a keyed hash of `UploadGrant::holder` ([`holder_claim`]), never the holder itself.
    #[serde(rename = "h")]
    holder: String,
}

/// The key signed uploads are signed with: made from the token secret, but neither that secret nor the key links
/// are signed with, so an upload token is never a link, a sign-in token, nor the reverse.
fn upload_mac(secret: &str, payload: &str) -> Hmac<Sha256> {
    let mut derive = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes a key of any length");
    derive.update(b"protectorcare signed upload v1");
    let key = derive.finalize().into_bytes();
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).expect("HMAC takes a key of any length");
    mac.update(payload.as_bytes());
    mac
}

/// What a token says of its holder (`UploadGrant::holder`): a keyed hash of it, with a key of its own made from the
/// token secret, as 64 hex digits. Whoever has the token can read its claims, so the holder itself is never in it:
/// not even a hash anyone could make (compliance-business-profile's holder, the buyer's email key, is a plain
/// SHA-256 of a fixed prefix and the email, which a reader could test guessed addresses against). The same holder
/// always gives the same claim, which is what a holder's tries in progress are known by.
fn holder_claim(secret: &str, holder: &str) -> String {
    let mut derive = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes a key of any length");
    derive.update(b"protectorcare signed upload holder v1");
    let key = derive.finalize().into_bytes();
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).expect("HMAC takes a key of any length");
    mac.update(holder.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn upload_token(secret: &str, claims: &UploadClaims) -> String {
    let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(claims).expect("plain fields always serialise"));
    let signature = upload_mac(secret, &payload).finalize().into_bytes();
    format!("{payload}.{}", URL_SAFE_NO_PAD.encode(signature))
}

/// What `token` lets be uploaded, if it is a signed upload this service made for exactly this bucket and name and
/// it has not expired at `now`.
fn upload_grant(secret: &str, token: &str, bucket: &str, name: &str, now: i64) -> Option<UploadClaims> {
    if token.len() > MAX_UPLOAD_TOKEN_CHARS {
        return None;
    }
    let (payload, signature) = token.split_once('.')?;
    let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
    // compared in constant time
    upload_mac(secret, payload).verify_slice(&signature).ok()?;
    let claims: UploadClaims = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    (claims.bucket == bucket && claims.name == name && now < claims.expires).then_some(claims)
}

/// What a signed upload's token says for `grant`, made at `now`: refused for a bucket or name this API cannot serve
/// (`NotFound`), for a lifetime out of range or a grant of no type, no bytes or no holder (`BadLifetime`), and for
/// more bytes than any file may have (`TooLarge`).
fn upload_claims(secret: &str, grant: &UploadGrant, now: i64) -> Result<UploadClaims, FileError> {
    if !(plain_bucket(grant.bucket) && plain_name(grant.name)) {
        return Err(FileError::NotFound);
    }
    if !(1..=MAX_UPLOAD_LINK_SECONDS).contains(&grant.expires_in)
        || grant.types.is_empty()
        || grant.max_bytes == 0
        || grant.holder.is_empty()
    {
        return Err(FileError::BadLifetime);
    }
    if grant.max_bytes > MAX_FILE_BYTES {
        return Err(FileError::TooLarge);
    }
    let mut once = [0u8; 16];
    rand::fill(&mut once);
    Ok(UploadClaims {
        bucket: grant.bucket.to_string(),
        name: grant.name.to_string(),
        types: grant.types.iter().map(|t| declared_type(Some(t))).collect(),
        max_bytes: grant.max_bytes,
        expires: now + grant.expires_in,
        once: hex::encode(once),
        holder: holder_claim(secret, grant.holder),
    })
}

/// A signed upload for one file, for a server-side function that has itself decided its caller may put that file
/// there: see the module's notes. The address is on this service (`SITE_URL`), as [`sign_link_in`]'s are.
pub(crate) fn sign_upload(state: &AppState, grant: &UploadGrant) -> Result<SignedUpload, FileError> {
    Store::of(state).ok_or(FileError::NotSetUp)?;
    let claims = upload_claims(&state.config.jwt_secret, grant, chrono::Utc::now().timestamp())?;
    let token = upload_token(&state.config.jwt_secret, &claims);
    let signed_url = format!(
        "{}/storage/v1/object/upload/sign/{}/{}?token={token}",
        state.config.site_url.as_deref().unwrap_or(""),
        grant.bucket,
        url_encoded(grant.name, true)
    );
    Ok(SignedUpload { signed_url, token })
}

/// Whether bytes declared as `mimetype` are that kind of file, for the kinds their first bytes tell apart (PNG,
/// JPEG, GIF, WebP and PDF, as the upload scanner reads them); any other type cannot be told, and passes.
fn bytes_are(mimetype: &str, bytes: &[u8]) -> bool {
    let expected = match mimetype {
        "image/png" => "png",
        "image/jpeg" => "jpeg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "application/pdf" => "pdf",
        _ => return true,
    };
    crate::scan::detected_type(bytes) == expected
}

fn upload_used_up() -> ApiError {
    refusal(
        StatusCode::CONFLICT,
        "duplicate",
        "The upload link has already been used",
    )
}

/// What an in-process store's failure is, said to the holder of a signed upload.
fn file_refused(e: FileError) -> ApiError {
    match e {
        FileError::NotSetUp => not_set_up(),
        FileError::NotFound => refusal(StatusCode::NOT_FOUND, "not_found", "Bucket not found"),
        FileError::TooLarge => too_large(),
        FileError::TypeNotAllowed => refusal(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "invalid_mime_type",
            "mime type is not supported",
        ),
        FileError::NameTaken => upload_used_up(),
        FileError::Database(e) => ApiError::Database(e),
        other => {
            tracing::error!(error = %other, "file storage: a signed upload was not stored");
            refusal(
                StatusCode::BAD_GATEWAY,
                "storage_unavailable",
                "File storage is unavailable",
            )
        }
    }
}

/// Whether a signed upload's one use has been made, at any time (rows of `rate_limit_log` are kept at least a day,
/// as long as a token lasts).
async fn upload_used_in(tx: &mut Transaction<'_, Postgres>, once: &str) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("select exists (select 1 from public.rate_limit_log where endpoint = $1 and identifier = $2)")
        .bind(UPLOAD_ONCE)
        .bind(once)
        .fetch_one(&mut **tx)
        .await
}

/// Before the file is read: whether the token's one use has been made already, and if not, whether it may be tried
/// again (fewer than `MAX_UPLOAD_ATTEMPTS` tries counted). With `count` this try is counted as well
/// (`check_rate_limit_window`, under its lock), which is done only once the try holds a place; without, it is a look
/// that counts nothing, made before waiting for a place, so a token that may not be tried is refused at once. The
/// use itself is recorded with the file.
async fn upload_may_be_tried(state: &AppState, once: &str, count: bool) -> Result<Result<(), ApiError>, sqlx::Error> {
    let mut tx = service_tx(state).await?;
    if upload_used_in(&mut tx, once).await? {
        return Ok(Err(upload_used_up()));
    }
    let window = i32::try_from(MAX_UPLOAD_LINK_SECONDS).unwrap_or(i32::MAX);
    let within: Option<bool> = if count {
        sqlx::query_scalar("select public.check_rate_limit_window($1, $2, $3, $4)")
            .bind(once)
            .bind(UPLOAD_ATTEMPT)
            .bind(MAX_UPLOAD_ATTEMPTS)
            .bind(window)
            .fetch_one(&mut *tx)
            .await?
    } else {
        sqlx::query_scalar(
            "select count(*) < $3 from public.rate_limit_log \
              where identifier = $1 and endpoint = $2 and hit_at > now() - make_interval(secs => $4)",
        )
        .bind(once)
        .bind(UPLOAD_ATTEMPT)
        .bind(i64::from(MAX_UPLOAD_ATTEMPTS))
        .bind(window)
        .fetch_one(&mut *tx)
        .await?
    };
    tx.commit().await?;
    if within != Some(true) {
        return Ok(Err(refusal(
            StatusCode::TOO_MANY_REQUESTS,
            "too_many_attempts",
            "The upload link has been tried too many times",
        )));
    }
    Ok(Ok(()))
}

/// Record a signed upload's one use, in the transaction its file is recorded in: `false` if it was made already.
/// Under the same lock `check_rate_limit_window` takes (`worker_auth::RATE_LIMIT_LOCK`), so two uploads with one
/// token cannot both be first.
async fn record_upload_use(tx: &mut Transaction<'_, Postgres>, once: &str) -> Result<bool, sqlx::Error> {
    sqlx::query(crate::worker_auth::RATE_LIMIT_LOCK)
        .bind(UPLOAD_ONCE)
        .bind(once)
        .execute(&mut **tx)
        .await?;
    if upload_used_in(tx, once).await? {
        return Ok(false);
    }
    sqlx::query("insert into public.rate_limit_log (identifier, endpoint) values ($1, $2)")
        .bind(once)
        .bind(UPLOAD_ONCE)
        .execute(&mut **tx)
        .await?;
    Ok(true)
}

/// A request body that fails as soon as more than `most` bytes have arrived, whatever was announced (a chunked
/// body announces nothing).
fn at_most(body: Body, most: usize) -> Body {
    use futures_util::StreamExt;
    let mut arrived = 0usize;
    Body::from_stream(body.into_data_stream().map(move |chunk| {
        let chunk = chunk.map_err(|e| std::io::Error::other(e.to_string()))?;
        arrived = arrived.saturating_add(chunk.len());
        if arrived > most {
            return Err(std::io::Error::other("the request is larger than it may be"));
        }
        Ok::<_, std::io::Error>(chunk)
    }))
}

/// How long a signed upload's request may take to arrive, for one that may carry `most` bytes (the file and the form
/// around it): see `SIGNED_RECEIVE_FLOOR_MS`.
fn signed_receive_limit(most: usize) -> std::time::Duration {
    let bytes = u64::try_from(most).unwrap_or(u64::MAX);
    let millis = SIGNED_RECEIVE_FLOOR_MS.saturating_add(bytes.saturating_mul(1000) / SIGNED_RECEIVE_BYTES_PER_SECOND);
    std::time::Duration::from_millis(millis).min(RECEIVE_LIMIT)
}

/// What the signed uploads in progress hold: each one's token (by its random id) and holder, and how many each
/// network has. In this process's memory: each replica of the service has its own.
#[derive(Default)]
pub(crate) struct SignedInProgress {
    tokens: std::collections::HashSet<String>,
    holders: std::collections::HashSet<String>,
    networks: std::collections::HashMap<String, usize>,
}

/// One signed upload in progress: its token, its holder, and one of its network's shares. Given back when dropped,
/// however the try ends (the file stored, refused, or the sender gone).
struct SignedTry {
    held: std::sync::Arc<std::sync::Mutex<SignedInProgress>>,
    once: String,
    holder: String,
    network: String,
}

impl SignedTry {
    /// Refused when this token is being tried already (409 `in_progress`: one try at a time, so one token cannot
    /// hold more than one place), when another token of its holder is (409 `in_progress`, from whatever network: so
    /// one holder cannot hold more than one place with several tokens), or when its network already has
    /// `MAX_SIGNED_UPLOADS_PER_NETWORK` in progress (503 `busy`, at once). None counts as one of the token's tries.
    fn take(state: &AppState, once: &str, holder: &str, network: &str) -> Result<Self, ApiError> {
        let mut held = state
            .signed_in_progress
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if held.tokens.contains(once) {
            return Err(refusal(
                StatusCode::CONFLICT,
                "in_progress",
                "The upload link is already being used",
            ));
        }
        if held.holders.contains(holder) {
            return Err(refusal(
                StatusCode::CONFLICT,
                "in_progress",
                "Another upload of yours is in progress",
            ));
        }
        if held.networks.get(network).copied().unwrap_or(0) >= MAX_SIGNED_UPLOADS_PER_NETWORK {
            return Err(busy());
        }
        held.tokens.insert(once.to_string());
        held.holders.insert(holder.to_string());
        *held.networks.entry(network.to_string()).or_default() += 1;
        Ok(Self {
            held: state.signed_in_progress.clone(),
            once: once.to_string(),
            holder: holder.to_string(),
            network: network.to_string(),
        })
    }
}

impl Drop for SignedTry {
    fn drop(&mut self) {
        let mut held = self.held.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        held.tokens.remove(&self.once);
        held.holders.remove(&self.holder);
        if let Some(count) = held.networks.get_mut(&self.network) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                held.networks.remove(&self.network);
            }
        }
    }
}

fn busy() -> ApiError {
    refusal(
        StatusCode::SERVICE_UNAVAILABLE,
        "busy",
        "Too many uploads in progress, try again shortly",
    )
}

/// A place for a file arriving through a signed upload: one of the few such uploads may have at once, then one of
/// the places every upload shares. `None` if both did not come free within `UPLOAD_WAIT` (one wait for the two, not
/// one each).
async fn signed_upload_place(
    state: &AppState,
) -> Option<(tokio::sync::OwnedSemaphorePermit, tokio::sync::OwnedSemaphorePermit)> {
    tokio::time::timeout(UPLOAD_WAIT, async {
        let signed = state.signed_uploads.clone().acquire_owned().await.ok()?;
        let shared = state.uploads.clone().acquire_owned().await.ok()?;
        Some((signed, shared))
    })
    .await
    .ok()?
}

#[derive(Deserialize)]
struct UploadQuery {
    token: Option<String>,
}

/// A file put through a signed upload ([`sign_upload`]). There is no caller: the token is the permission, for the
/// one file it names, of the types and size it names, once, until it expires. Answers `{ "Key": "<bucket>/<name>" }`
/// as Supabase's storage did.
async fn upload_signed(
    State(state): State<AppState>,
    ip: ClientIp,
    Path((bucket, name)): Path<(String, String)>,
    Query(query): Query<UploadQuery>,
    request: Request,
) -> Result<Json<Value>, ApiError> {
    Store::of(&state).ok_or(not_set_up())?;
    checked(&bucket, &name)?;
    let token = query.token.as_deref().unwrap_or("");
    let now = chrono::Utc::now().timestamp();
    let Some(grant) = upload_grant(&state.config.jwt_secret, token, &bucket, &name, now) else {
        return Err(bad_request("The upload link is not valid or has expired"));
    };
    // No more is read than the file it may carry and the form around it, announced or not.
    let most = grant.max_bytes + FORM_FRAMING_BYTES;
    let announced = request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok());
    if announced.is_some_and(|n| n > most) {
        return Err(too_large());
    }
    // One try of a token at a time, one of a holder's, and few of a network's: held until this try is over.
    let in_progress = SignedTry::take(&state, &grant.once, &grant.holder, &ip.widest())?;
    // A token that may not be tried is refused before it waits for a place (a look: nothing is counted).
    upload_may_be_tried(&state, &grant.once, false).await??;
    let Some(place) = signed_upload_place(&state).await else {
        // no place: not a try
        return Err(busy());
    };
    // Counted only now, with a place held, so that a request refused for want of one costs the token nothing.
    upload_may_be_tried(&state, &grant.once, true).await??;
    let (parts, body) = request.into_parts();
    let request = Request::from_parts(parts, at_most(body, most));
    // A file that arrives too slowly for its size gives its place up.
    let deadline = signed_receive_limit(most);
    let Ok(received) = tokio::time::timeout(deadline, receive(&state, request, grant.max_bytes)).await else {
        return Err(refusal(
            StatusCode::REQUEST_TIMEOUT,
            "too_slow",
            "The upload took too long to arrive",
        ));
    };
    let received = received?;
    if received.bytes.len() > grant.max_bytes {
        return Err(too_large());
    }
    if !grant.types.contains(&received.mimetype) {
        return Err(refusal(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "invalid_mime_type",
            "mime type is not supported",
        ));
    }
    if !bytes_are(&received.mimetype, &received.bytes) {
        return Err(refusal(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "invalid_mime_type",
            "The file is not of the type it was declared as",
        ));
    }
    // From here the work is finished whatever the caller does, as for an upload.
    let task = tokio::spawn(async move {
        let _held = (place, in_progress);
        let mut stored = store_as_service(&state, &bucket, &name, received.bytes, &received.mimetype, None)
            .await
            .map_err(file_refused)?;
        // The token's one use, recorded with the file's row, and looked for however long ago it was made.
        if !record_upload_use(stored.transaction(), &grant.once).await? {
            // dropping the stored file uncommitted takes its bytes out again
            return Err(upload_used_up());
        }
        stored.commit().await.map_err(file_refused)?;
        Ok(Json(json!({ "Key": format!("{bucket}/{name}") })))
    });
    task.await.map_err(|_| ApiError::Internal)?
}

/// Remove a file as the service, for a server-side function that has itself established that the file may go: its
/// row in a transaction of its own ([`remove_in`], with the same checks of the bucket and name as
/// [`store_as_service`]; its scan entry stays), then, once that is committed, its bytes. `Ok(false)` when there is
/// no such file (or the name is not one this service ever stores). Finished even if the caller goes away
/// meanwhile.
pub(crate) async fn remove_as_service(state: &AppState, bucket: &str, name: &str) -> Result<bool, FileError> {
    Store::of(state).ok_or(FileError::NotSetUp)?;
    let Some(file) = Removable::new(bucket, name) else {
        return Ok(false);
    };
    let owned = state.clone();
    let task = tokio::spawn(async move {
        let mut tx = service_tx(&owned).await?;
        let removed = remove_in(&mut tx, &file).await?;
        tx.commit().await?;
        let Some(removed) = removed else {
            return Ok(false);
        };
        removed.remove_bytes(&owned).await;
        Ok::<_, FileError>(true)
    });
    task.await.map_err(|_| FileError::Unavailable)?
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn names_and_buckets_that_could_be_read_as_another_path_are_refused() {
        for good in ["a.pdf", "tenant/folder/My file (1).pdf", "é/ü.png", "a%20b"] {
            assert!(plain_name(good), "{good}");
        }
        for bad in [
            "",
            "/a",
            "a/",
            "a//b",
            "../a",
            "a/../b",
            "a/./b",
            ".",
            "a\\b",
            "a\nb",
            "a\0b",
            // shown with the direction flipped back: one extension on screen, another in fact
            "invoice-\u{202E}fdp.exe",
            "a\u{200B}b",
            "\u{FEFF}a",
            &"a".repeat(513),
        ] {
            assert!(!plain_name(bad), "{bad:?}");
        }
        for good in ["files", "pm-invoices", "a1"] {
            assert!(plain_bucket(good), "{good}");
        }
        for bad in [
            "",
            "sign",
            "list",
            "authenticated",
            "public",
            "a/b",
            "a_b",
            "a.b",
            "a b",
            &"a".repeat(64),
        ] {
            assert!(!plain_bucket(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_function_may_name_for_removal_only_what_could_have_been_stored() {
        let bucket = "qualification-documents";
        let removable = Removable::new(bucket, "t/e/q/1712345678901-cert.pdf").unwrap();
        assert_eq!(
            removable,
            Removable {
                bucket: bucket.into(),
                name: "t/e/q/1712345678901-cert.pdf".into()
            }
        );
        for name in [
            "",
            "/t/e/x.pdf",
            "t/e/",
            "t//x.pdf",
            "t/e/../other/x.pdf",
            "../x.pdf",
            "t/./x.pdf",
            "t\\e\\x.pdf",
            "t/e/x\n.pdf",
            "t/e/x-\u{202E}fdp.exe",
        ] {
            assert_eq!(Removable::new(bucket, name), None, "{name:?}");
        }
        for bucket in ["", "sign", "a/b", "qualification_documents", "../files"] {
            assert_eq!(Removable::new(bucket, "t/e/x.pdf"), None, "{bucket:?}");
        }
    }

    #[test]
    fn a_declared_type_is_reduced_to_its_essence_or_to_plain_bytes() {
        assert_eq!(declared_type(Some("Image/PNG")), "image/png");
        assert_eq!(declared_type(Some("text/html; charset=utf-8")), "text/html");
        assert_eq!(declared_type(Some("image/svg+xml")), "image/svg+xml");
        for odd in [
            None,
            Some(""),
            Some("png"),
            Some("image/"),
            Some("/png"),
            Some("image/p ng"),
            Some("a/b/c\r\nx: y"),
        ] {
            assert_eq!(declared_type(odd), "application/octet-stream", "{odd:?}");
        }
    }

    #[test]
    fn a_bucket_takes_only_the_types_it_lists() {
        let images = Some(vec!["image/png".to_string(), "image/jpeg".to_string()]);
        assert!(type_allowed(&images, "image/png"));
        assert!(!type_allowed(&images, "image/svg+xml"));
        assert!(!type_allowed(&images, "application/octet-stream"));
        let any_image = Some(vec!["image/*".to_string()]);
        assert!(type_allowed(&any_image, "image/webp"));
        assert!(!type_allowed(&any_image, "imagex/webp"));
        assert!(!type_allowed(&any_image, "text/html"));
        assert!(type_allowed(&None, "text/html"));
    }

    #[test]
    fn only_images_and_pdfs_are_shown_in_place_and_nothing_can_be_a_page() {
        let shown = |mimetype: &str, download_as: Option<&str>| {
            let mut headers = HeaderMap::new();
            presentation(&mut headers, mimetype, "t/My résumé.html", download_as);
            let get = |name: header::HeaderName| headers.get(name).map(|v| v.to_str().unwrap().to_string());
            assert_eq!(get(header::X_CONTENT_TYPE_OPTIONS).as_deref(), Some("nosniff"));
            assert_eq!(get(header::REFERRER_POLICY).as_deref(), Some("no-referrer"));
            (
                get(header::CONTENT_TYPE).unwrap(),
                get(header::CONTENT_DISPOSITION).unwrap(),
                get(header::CONTENT_SECURITY_POLICY),
            )
        };
        for dangerous in [
            "text/html",
            "application/xhtml+xml",
            "text/xml",
            "application/javascript",
            "text/plain",
            "nonsense",
        ] {
            let (_, disposition, csp) = shown(dangerous, None);
            assert!(disposition.starts_with("attachment;"), "{dangerous}: {disposition}");
            assert!(csp.is_some_and(|c| c.contains("sandbox")), "{dangerous}");
        }
        for image in ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"] {
            let (content_type, disposition, csp) = shown(image, None);
            assert_eq!(content_type, image);
            assert!(disposition.starts_with("inline;"), "{image}");
            // an SVG can carry script: it is shown, but inside a sandbox with everything off
            let csp = csp.unwrap();
            assert!(csp.contains("default-src 'none'") && csp.contains("sandbox"), "{image}");
        }
        let (content_type, disposition, csp) = shown("application/pdf", None);
        assert_eq!((content_type.as_str(), csp), ("application/pdf", None));
        assert!(disposition.starts_with("inline;"));
        // asked for as a download: a download, under the name asked for or the file's own
        let (_, disposition, _) = shown("image/png", Some(""));
        assert_eq!(
            disposition,
            "attachment; filename=\"My r_sum_.html\"; filename*=UTF-8''My%20r%C3%A9sum%C3%A9.html"
        );
        let (_, disposition, _) = shown("image/png", Some("report \"final\".png"));
        assert_eq!(
            disposition,
            "attachment; filename=\"report _final_.png\"; filename*=UTF-8''report%20%22final%22.png"
        );
        // a name with a line break in it: the break never reaches a header, and the rest is only a file name
        let (_, disposition, _) = shown("image/png", Some("a\r\nSet-Cookie: x=1"));
        assert_eq!(
            disposition,
            "attachment; filename=\"a__Set-Cookie_ x_1\"; filename*=UTF-8''a__Set-Cookie%3A%20x%3D1"
        );
        // a name with folders in it, or with what could make it read as another: saved whole, made plain (it was
        // saved as `26.pdf`, or under the file's own name)
        for (asked, saved) in [
            ("Plan 2025/26.pdf", "Plan 2025_26.pdf"),
            ("a\\b.pdf", "a_b.pdf"),
            ("invoice-\u{202E}fdp.exe", "invoice-_fdp.exe"),
            ("zero\u{200B}width.pdf", "zero_width.pdf"),
            ("/", "_"),
        ] {
            let (_, disposition, _) = shown("application/pdf", Some(asked));
            assert!(
                disposition.starts_with(&format!("attachment; filename=\"{saved}\"; ")),
                "{asked:?}: {disposition}"
            );
        }
        // nothing usable: the file's own name
        for asked in ["", " ", ".", "..", &"a".repeat(513)] {
            let (_, disposition, _) = shown("application/pdf", Some(asked));
            assert!(
                disposition.starts_with("attachment; filename=\"My r_sum_.html\"; "),
                "{asked:?}: {disposition}"
            );
        }
    }

    #[test]
    fn a_link_is_good_only_for_its_own_file_until_it_expires() {
        let id = Uuid::parse_str("0b9f4c1e-6f0e-4c53-9d3a-0f6f3a2f6c11").unwrap();
        let other = Uuid::parse_str("1b9f4c1e-6f0e-4c53-9d3a-0f6f3a2f6c11").unwrap();
        let token = link_token(SECRET, 2_000, "files", id, "t/a.pdf");
        assert_eq!(link_target(SECRET, &token, "files", "t/a.pdf", 1_999), Some(id));
        assert_eq!(link_target(SECRET, &token, "files", "t/a.pdf", 2_000), None, "expired");
        assert_eq!(
            link_target(SECRET, &token, "files", "t/b.pdf", 1_999),
            None,
            "another file"
        );
        assert_eq!(
            link_target(SECRET, &token, "avatars", "t/a.pdf", 1_999),
            None,
            "another bucket"
        );
        assert_eq!(
            link_target("another-secret-another-secret-00", &token, "files", "t/a.pdf", 1_999),
            None
        );
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);
        // a later expiry, or another stored file, with the old signature
        assert_eq!(
            link_target(
                SECRET,
                &format!("9000.{}.{}", parts[1], parts[2]),
                "files",
                "t/a.pdf",
                1_999
            ),
            None
        );
        assert_eq!(
            link_target(
                SECRET,
                &format!("2000.{}.{}", other.simple(), parts[2]),
                "files",
                "t/a.pdf",
                1_999
            ),
            None
        );
        // where the parts meet cannot be moved
        assert_eq!(link_target(SECRET, &token, "files\nt", "a.pdf", 1_999), None);
        for junk in [
            "",
            ".",
            "..",
            "2000",
            "2000.",
            "2000..",
            ".abc",
            "x.y.z",
            &format!("-1.{}.{}", parts[1], parts[2]),
            &format!("2000.{}.!!!", parts[1]),
            &format!("2000.{}.{}", id, parts[2]),
            &format!("2000.{}.{}", parts[1].to_uppercase(), parts[2]),
            &format!("{token}x"),
            &format!("{token}.x"),
        ] {
            assert_eq!(link_target(SECRET, junk, "files", "t/a.pdf", 1_999), None, "{junk:?}");
        }
    }

    #[test]
    fn a_link_made_in_process_is_on_this_service_with_the_name_encoded() {
        let site = Some("https://app.example.test");
        assert_eq!(
            link_path(site, "files", "t/c/My file (1)?#%.pdf", "1.ab.cd-_", None),
            "https://app.example.test/storage/v1/object/sign/files/t/c/My%20file%20%281%29%3F%23%25.pdf?token=1.ab.cd-_"
        );
        assert_eq!(
            link_path(site, "files", "t/é.pdf", "x", Some("Care plan/é & co.pdf")),
            "https://app.example.test/storage/v1/object/sign/files/t/%C3%A9.pdf?token=x&download=Care%20plan%2F%C3%A9%20%26%20co.pdf"
        );
        // without SITE_URL, the path, read against the page's own address
        assert_eq!(
            link_path(None, "files", "t/a.pdf", "x", Some("")),
            "/storage/v1/object/sign/files/t/a.pdf?token=x&download="
        );
    }

    #[test]
    fn a_signed_upload_is_good_only_for_its_own_file_until_it_expires() {
        let claims = UploadClaims {
            bucket: "compliance-logos".into(),
            name: "a_x.com/logo-1.png".into(),
            types: vec!["image/png".into()],
            max_bytes: 1000,
            expires: 2_000,
            once: "00112233445566778899aabbccddeeff".into(),
            holder: "4f1c0a33c2a1e8a5ed5a6bfb5b0b2e6b5d2b8c9c2b3f8a4e6d7c1b2a3f4e5d6c".into(),
        };
        let token = upload_token(SECRET, &claims);
        let grant = |token: &str, bucket: &str, name: &str, now: i64| upload_grant(SECRET, token, bucket, name, now);
        assert_eq!(
            grant(&token, "compliance-logos", "a_x.com/logo-1.png", 1_999).as_ref(),
            Some(&claims)
        );
        assert_eq!(
            grant(&token, "compliance-logos", "a_x.com/logo-1.png", 2_000),
            None,
            "expired"
        );
        assert_eq!(
            grant(&token, "compliance-logos", "a_x.com/logo-2.png", 1_999),
            None,
            "another file"
        );
        assert_eq!(
            grant(&token, "avatars", "a_x.com/logo-1.png", 1_999),
            None,
            "another bucket"
        );
        assert_eq!(
            upload_grant(
                "another-secret-another-secret-00",
                &token,
                "compliance-logos",
                "a_x.com/logo-1.png",
                1
            ),
            None
        );
        // what it says cannot be changed under its signature: a larger size, another type, a later expiry, another
        // use, another holder (whose tries in progress would then not be its own)
        let (_, signature) = token.split_once('.').unwrap();
        for changed in [
            UploadClaims {
                max_bytes: 10_000_000,
                ..claims.clone()
            },
            UploadClaims {
                types: vec!["image/svg+xml".into()],
                ..claims.clone()
            },
            UploadClaims {
                expires: 9_000,
                ..claims.clone()
            },
            UploadClaims {
                once: "ffffffffffffffffffffffffffffffff".into(),
                ..claims.clone()
            },
            UploadClaims {
                holder: "someone-else".into(),
                ..claims.clone()
            },
        ] {
            let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&changed).unwrap());
            assert_eq!(
                grant(
                    &format!("{payload}.{signature}"),
                    "compliance-logos",
                    "a_x.com/logo-1.png",
                    1
                ),
                None
            );
        }
        // a link to a file is not an upload, nor the reverse
        let id = Uuid::parse_str("0b9f4c1e-6f0e-4c53-9d3a-0f6f3a2f6c11").unwrap();
        let link = link_token(SECRET, 2_000, "compliance-logos", id, "a_x.com/logo-1.png");
        assert_eq!(grant(&link, "compliance-logos", "a_x.com/logo-1.png", 1), None);
        assert_eq!(
            link_target(SECRET, &token, "compliance-logos", "a_x.com/logo-1.png", 1),
            None
        );
        for junk in [
            "",
            ".",
            "x.y",
            &format!("{token}.x"),
            &format!("{token}x"),
            &"a".repeat(5000),
        ] {
            assert_eq!(
                grant(junk, "compliance-logos", "a_x.com/logo-1.png", 1),
                None,
                "{junk:?}"
            );
        }
    }

    #[test]
    fn a_signed_upload_is_made_only_for_a_grant_in_range_and_names_its_holder_by_a_keyed_hash() {
        use sha2::Digest;
        let holder = "4f1c0a33c2a1e8a5ed5a6bfb5b0b2e6b5d2b8c9c2b3f8a4e6d7c1b2a3f4e5d6c";
        let grant = UploadGrant {
            bucket: "compliance-logos",
            name: "a_x.com/logo-1.png",
            types: &["image/png"],
            max_bytes: 1000,
            expires_in: 600,
            holder,
        };
        let claims = upload_claims(SECRET, &grant, 1_000).expect("a grant in range");
        assert_eq!(
            (
                claims.bucket.as_str(),
                claims.name.as_str(),
                claims.max_bytes,
                claims.expires
            ),
            ("compliance-logos", "a_x.com/logo-1.png", 1000, 1_600)
        );
        assert_eq!(claims.types, ["image/png"]);
        assert_eq!(claims.once.len(), 32);
        assert_ne!(
            claims.once,
            upload_claims(SECRET, &grant, 1_000).unwrap().once,
            "each its own id"
        );
        // The holder is in it only as a keyed hash: not the holder, nor anything made without the secret.
        assert_eq!(claims.holder, holder_claim(SECRET, holder));
        assert_eq!(claims.holder.len(), 64);
        assert!(claims.holder.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_ne!(claims.holder, holder);
        assert!(!claims.holder.contains(holder) && !holder.contains(&claims.holder));
        assert_ne!(claims.holder, hex::encode(Sha256::digest(holder.as_bytes())));
        assert_ne!(claims.holder, holder_claim("another-secret-another-secret-00", holder));
        // the same holder always gives the same claim (what its tries in progress are known by), another another
        assert_eq!(holder_claim(SECRET, holder), holder_claim(SECRET, holder));
        assert_ne!(holder_claim(SECRET, holder), holder_claim(SECRET, "another holder"));
        // nor is it what a signed upload's or a link's own key makes of it
        let payload_mac = hex::encode(upload_mac(SECRET, holder).finalize().into_bytes());
        assert_ne!(claims.holder, payload_mac);

        // Refused: no holder, no type, no bytes, a lifetime out of range; too many bytes; a name this API never serves.
        let refused = |grant: UploadGrant| upload_claims(SECRET, &grant, 1_000).unwrap_err();
        for out_of_range in [
            UploadGrant { holder: "", ..grant },
            UploadGrant { types: &[], ..grant },
            UploadGrant { max_bytes: 0, ..grant },
            UploadGrant { expires_in: 0, ..grant },
            UploadGrant {
                expires_in: MAX_UPLOAD_LINK_SECONDS + 1,
                ..grant
            },
        ] {
            assert!(matches!(refused(out_of_range), FileError::BadLifetime));
        }
        assert!(
            upload_claims(
                SECRET,
                &UploadGrant {
                    expires_in: MAX_UPLOAD_LINK_SECONDS,
                    ..grant
                },
                1_000
            )
            .is_ok()
        );
        assert!(matches!(
            refused(UploadGrant {
                max_bytes: MAX_FILE_BYTES + 1,
                ..grant
            }),
            FileError::TooLarge
        ));
        assert!(matches!(
            refused(UploadGrant {
                name: "../a_x.com/logo-1.png",
                ..grant
            }),
            FileError::NotFound
        ));
    }

    #[tokio::test]
    async fn a_signed_upload_reads_no_more_than_it_may() {
        async fn read(body: Body, most: usize) -> Option<Bytes> {
            axum::body::to_bytes(at_most(body, most), usize::MAX).await.ok()
        }
        assert_eq!(
            read(Body::from(vec![1u8; 10]), 10).await.as_deref(),
            Some(&[1u8; 10][..])
        );
        assert_eq!(read(Body::from(vec![1u8; 11]), 10).await, None);
        // in pieces, announcing nothing
        let pieces = || {
            futures_util::stream::iter([
                Ok::<_, std::io::Error>(Bytes::from_static(b"12345")),
                Ok(Bytes::from_static(b"678")),
            ])
        };
        assert_eq!(read(Body::from_stream(pieces()), 7).await, None);
        assert_eq!(
            read(Body::from_stream(pieces()), 8).await.as_deref(),
            Some(&b"12345678"[..])
        );
    }

    #[test]
    fn a_signed_upload_has_time_to_arrive_in_proportion_to_its_size() {
        use std::time::Duration;
        // the 2 MB logo and its form: within 30 seconds, and not much less
        let logo = signed_receive_limit(2 * 1024 * 1024 + FORM_FRAMING_BYTES);
        assert!(
            logo > Duration::from_secs(25) && logo <= Duration::from_secs(30),
            "{logo:?}"
        );
        // a tiny file: the floor and the form's allowance
        let tiny = signed_receive_limit(16 + FORM_FRAMING_BYTES);
        assert!(
            tiny >= Duration::from_secs(5) && tiny < Duration::from_secs(6),
            "{tiny:?}"
        );
        assert_eq!(signed_receive_limit(0), Duration::from_secs(5));
        // never longer than a signed-in upload has
        assert_eq!(signed_receive_limit(MAX_FILE_BYTES + FORM_FRAMING_BYTES), RECEIVE_LIMIT);
        assert_eq!(signed_receive_limit(usize::MAX), RECEIVE_LIMIT);
    }

    #[test]
    fn a_signed_upload_must_be_the_kind_of_file_it_was_declared_as() {
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0];
        let jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 0];
        assert!(bytes_are("image/png", &png));
        assert!(bytes_are("image/jpeg", &jpeg));
        assert!(!bytes_are("image/png", &jpeg));
        assert!(!bytes_are("image/jpeg", &png));
        assert!(!bytes_are("image/png", b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"));
        assert!(!bytes_are("application/pdf", b"<html>"));
        // a type whose first bytes say nothing cannot be told
        assert!(bytes_are("text/csv", b"a,b"));
    }

    #[test]
    fn a_link_signature_is_not_made_with_the_token_secret_itself() {
        let id = Uuid::parse_str("0b9f4c1e-6f0e-4c53-9d3a-0f6f3a2f6c11").unwrap();
        // what signing straight with the secret would give
        let mut direct = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
        direct.update(format!("2000\nfiles\n{}\nt/a.pdf", id.simple()).as_bytes());
        let direct = format!(
            "2000.{}.{}",
            id.simple(),
            URL_SAFE_NO_PAD.encode(direct.finalize().into_bytes())
        );
        assert_ne!(direct, link_token(SECRET, 2_000, "files", id, "t/a.pdf"));
        assert_eq!(link_target(SECRET, &direct, "files", "t/a.pdf", 1_999), None);
    }

    #[test]
    fn no_bucket_takes_more_than_the_service_s_own_ceiling() {
        assert_eq!(size_limit(Some(5 * 1024 * 1024)), 5 * 1024 * 1024);
        assert_eq!(size_limit(None), MAX_FILE_BYTES);
        assert_eq!(size_limit(Some(i64::MAX)), MAX_FILE_BYTES);
        assert_eq!(size_limit(Some(-1)), MAX_FILE_BYTES);
        assert_eq!(size_limit(Some(0)), 0);
    }

    #[test]
    fn a_listing_is_never_longer_than_the_most_allowed() {
        assert_eq!(page_size(None), 100);
        assert_eq!(page_size(Some(25)), 25);
        assert_eq!(page_size(Some(i64::MAX)), MAX_LISTED);
        assert_eq!(page_size(Some(0)), 1);
        assert_eq!(page_size(Some(-5)), 1);
    }

    #[test]
    fn bytes_are_kept_under_a_key_this_service_made() {
        let version = "0b9f4c1e-6f0e-4c53-9d3a-0f6f3a2f6c11";
        assert_eq!(
            key_for("files", Some(version)).as_deref(),
            Some("files/0b9f4c1e-6f0e-4c53-9d3a-0f6f3a2f6c11")
        );
        for not_ours in [None, Some(""), Some("../other/key"), Some("v1"), Some("files/0b9f4c1e")] {
            assert_eq!(key_for("files", not_ours), None, "{not_ours:?}");
        }
    }

    #[test]
    fn the_cache_time_recorded_is_a_plain_number_of_seconds() {
        assert_eq!(cache_control(Some("3600")), "max-age=3600");
        assert_eq!(cache_control(Some("max-age=60")), "max-age=60");
        for odd in [
            None,
            Some(""),
            Some("public"),
            Some("60, immutable"),
            Some("-1"),
            Some("99999999999"),
        ] {
            assert_eq!(cache_control(odd), "max-age=3600", "{odd:?}");
        }
    }
}
