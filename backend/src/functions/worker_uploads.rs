//! What the worker phone's two uploads share (`worker-mobile-document-upload` and
//! `worker-mobile-qualification-upload`): reading the form the phone sends, with the worker's PIN session checked
//! before the file is taken in; the count of each worker's uploads; and the limits.
//!
//! The phone sends a form (`multipart/form-data`) built with `FormData.append`, which keeps the order it is built
//! in: the session token first, then the other text fields, the file last. So the text fields are read up to the
//! file's part (only its headers), the function checks the session, and only then is the file let in. Until then a
//! form is taken in no further than `BEFORE_SESSION_BYTES` (and whatever the network handed over in one piece),
//! whatever the sender sends; past it nothing more is read from the connection until the session has been checked.
//! A field sent after the file is not read (the phone sends none). A request is at most the 10 MB file and 64 KB
//! of form around it; a stated length over that is refused before anything is read, and a file is refused the
//! moment it passes 10 MB, while it is still arriving.
//!
//! While its file is in memory, an upload holds one of the places for uploads held in memory (shared with storage,
//! `storage::upload_place`) and one of its worker's two shares of them (`Held`), so that no one worker's session
//! can hold them all.

use super::participant_reports::UserShare;
use super::{SMALL_RECEIVE_LIMIT, as_service};
use crate::{AppState, storage, worker_auth, worker_document};
use axum::body::{Body, BodyDataStream, Bytes};
use axum::extract::multipart::{Field, MultipartError};
use axum::extract::{FromRequest, Multipart, Request};
use axum::http::{StatusCode, header};
use futures_util::Stream;
use sqlx::{Postgres, Transaction};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll, Waker};
use uuid::Uuid;

/// The largest file, as both buckets' own limit.
pub(super) const MAX_FILE_BYTES: usize = worker_document::WORKER_DOCUMENT_MAX_BYTES;
/// The largest request: the file, and room for the form around it (its boundaries, part headers and text fields).
pub(crate) const MAX_REQUEST_BYTES: usize = MAX_FILE_BYTES + 64 * 1024;
/// How much of a form is taken in before the session has been checked: the text fields and the headers of the
/// file's part, with room to spare (a session token is 43 characters, a document's name at most 120).
const BEFORE_SESSION_BYTES: usize = 16 * 1024;
/// The longest text field read. Longer is not a form the phone sends.
const MAX_TEXT_BYTES: usize = 4 * 1024;
/// The most parts read before the file's.
pub(super) const MAX_PARTS_BEFORE_FILE: usize = 12;
/// The part the file is in.
const FILE_PART: &str = "file";
/// Uploads one worker may make, of either kind together: each may be 10 MB. Counted once the session has been
/// checked and before the file is read, so attempts that fail later count too.
pub(crate) const UPLOADS_PER_HOUR: i32 = 30;
pub(crate) const UPLOADS_PER_DAY: i32 = 60;
pub(crate) const HOUR_ENDPOINT: &str = "worker-mobile-upload";
pub(crate) const DAY_ENDPOINT: &str = "worker-mobile-upload:day";
/// The answer when no place for the file came free (503).
pub(super) const BUSY: &str = "Too many uploads right now — try again in a minute.";
/// The answer when the worker already has two uploads in progress (429).
pub(super) const WORKER_BUSY: &str = "Your other uploads are still going — try again when they finish.";

/// Why a form, or its file, was not read.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Unreadable {
    /// The request, or its file, is larger than allowed.
    TooLarge,
    /// It did not arrive in time.
    TooSlow,
    /// Not a form, or not one the phone sends.
    NotAForm,
}

/// How much of a form's body may be taken in so far: until the session has been checked, `BEFORE_SESSION_BYTES`;
/// then all of it. Past what is allowed nothing more is read from the sender until more is allowed. (The form
/// reader takes in whatever has arrived while it looks for the end of a part, so without this a sender could have a
/// whole file held in memory before anyone knew who was sending it.)
struct Allowance {
    open_to: AtomicUsize,
    /// The reader waiting for more to be allowed.
    waiting: Mutex<Option<Waker>>,
    /// Whether the body went past the request's limit.
    overflowed: AtomicBool,
}

impl Allowance {
    /// Let the rest of the body in (still never past the request's limit).
    fn open(&self) {
        self.open_to.store(usize::MAX, Ordering::SeqCst);
        if let Some(waker) = self.waiting.lock().unwrap_or_else(PoisonError::into_inner).take() {
            waker.wake();
        }
    }

    fn overflowed(&self) -> bool {
        self.overflowed.load(Ordering::SeqCst)
    }
}

/// A form's body, let through only as far as its `Allowance` says, and refused once it passes
/// `MAX_REQUEST_BYTES` (as the route's own body limit would refuse it).
struct Gated {
    body: BodyDataStream,
    taken: usize,
    allowance: Arc<Allowance>,
}

impl Stream for Gated {
    type Item = Result<Bytes, axum::Error>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        let allowed = || this.allowance.open_to.load(Ordering::SeqCst);
        if this.taken >= allowed() {
            *this.allowance.waiting.lock().unwrap_or_else(PoisonError::into_inner) = Some(cx.waker().clone());
            // (opened meanwhile: its wake-up may have gone to the waker this replaced)
            if this.taken >= allowed() {
                return Poll::Pending;
            }
        }
        let next = Pin::new(&mut this.body).poll_next(cx);
        if let Poll::Ready(Some(Ok(chunk))) = &next {
            this.taken = this.taken.saturating_add(chunk.len());
            if this.taken > MAX_REQUEST_BYTES {
                this.allowance.overflowed.store(true, Ordering::SeqCst);
                let e = std::io::Error::other("the form is larger than a request may be");
                return Poll::Ready(Some(Err(axum::Error::new(e))));
            }
        }
        next
    }
}

/// A form being read: its gate, and by when its text fields (and the headers of the file's part) must be in.
pub(super) struct Intake {
    allowance: Arc<Allowance>,
    fields_by: tokio::time::Instant,
}

/// Open the request as a form, behind its gate. Nothing of the body is read yet.
pub(super) async fn open(state: &AppState, request: Request) -> Result<(Multipart, Intake), Unreadable> {
    let announced = request
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<usize>().ok());
    if announced.is_some_and(|n| n > MAX_REQUEST_BYTES) {
        return Err(Unreadable::TooLarge);
    }
    let (parts, body) = request.into_parts();
    let allowance = Arc::new(Allowance {
        open_to: AtomicUsize::new(BEFORE_SESSION_BYTES),
        waiting: Mutex::default(),
        overflowed: AtomicBool::default(),
    });
    let gated = Gated {
        body: body.into_data_stream(),
        taken: 0,
        allowance: allowance.clone(),
    };
    let form = Multipart::from_request(Request::from_parts(parts, Body::from_stream(gated)), state)
        .await
        .map_err(|_| Unreadable::NotAForm)?;
    Ok((
        form,
        Intake {
            allowance,
            fields_by: tokio::time::Instant::now() + SMALL_RECEIVE_LIMIT,
        },
    ))
}

/// Whether a part is the file (`file`, with a file name, as `FormData.append` sends a `File`).
pub(super) fn is_file(field: &Field<'_>) -> bool {
    field.name() == Some(FILE_PART) && field.file_name().is_some()
}

impl Intake {
    fn problem(&self, e: &MultipartError) -> Unreadable {
        if self.allowance.overflowed() || e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            Unreadable::TooLarge
        } else {
            Unreadable::NotAForm
        }
    }

    /// The next part's headers, within the time the text fields have.
    pub(super) async fn next<'a>(&self, form: &'a mut Multipart) -> Result<Option<Field<'a>>, Unreadable> {
        match tokio::time::timeout_at(self.fields_by, form.next_field()).await {
            Ok(Ok(field)) => Ok(field),
            Ok(Err(e)) => Err(self.problem(&e)),
            Err(_) => Err(Unreadable::TooSlow),
        }
    }

    /// A text field's value, as the browser's `FormData` decodes it, within the time the text fields have. Longer
    /// than `MAX_TEXT_BYTES` is not a form the phone sends.
    pub(super) async fn text(&self, field: &mut Field<'_>) -> Result<String, Unreadable> {
        let read = async {
            let mut bytes = Vec::new();
            while let Some(chunk) = field.chunk().await.map_err(|e| self.problem(&e))? {
                if bytes.len() + chunk.len() > MAX_TEXT_BYTES {
                    return Err(Unreadable::NotAForm);
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        };
        tokio::time::timeout_at(self.fields_by, read)
            .await
            .map_err(|_| Unreadable::TooSlow)?
    }

    /// The file's bytes, once the session has been checked: the rest of the form is let in now. Refused the moment
    /// they pass `MAX_FILE_BYTES`, and if they take longer to arrive than an upload may (`storage::RECEIVE_LIMIT`).
    pub(super) async fn file(&self, field: &mut Field<'_>) -> Result<Vec<u8>, Unreadable> {
        self.allowance.open();
        let read = async {
            let mut bytes = Vec::new();
            while let Some(chunk) = field.chunk().await.map_err(|e| self.problem(&e))? {
                if bytes.len() + chunk.len() > MAX_FILE_BYTES {
                    return Err(Unreadable::TooLarge);
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(bytes)
        };
        tokio::time::timeout(storage::RECEIVE_LIMIT, read)
            .await
            .map_err(|_| Unreadable::TooSlow)?
    }
}

/// The text fields a function reads, each the first value given (`FormData.get`); any other field is read past.
pub(super) struct Values {
    wanted: &'static [&'static str],
    given: Vec<(&'static str, String)>,
}

impl Values {
    pub(super) fn new(wanted: &'static [&'static str]) -> Self {
        Self {
            wanted,
            given: Vec::new(),
        }
    }

    pub(super) fn keep(&mut self, name: Option<&str>, value: String) {
        let Some(name) = name.and_then(|n| self.wanted.iter().find(|w| **w == n)) else {
            return;
        };
        if !self.given.iter().any(|(n, _)| n == name) {
            self.given.push((name, value));
        }
    }

    /// The field's value, or `""` when it was not sent (`String(form.get(name) || '')`).
    pub(super) fn get(&self, name: &str) -> &str {
        self.given
            .iter()
            .find(|(n, _)| *n == name)
            .map_or("", |(_, v)| v.as_str())
    }
}

/// A transaction as the service (`service_role`), with the service's time limits: the phone has no login for the
/// policies to recognise, so these functions find the worker by their PIN session and scope every read and write to
/// that worker themselves.
pub(super) async fn service(state: &AppState) -> Result<Transaction<'static, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    as_service(&mut tx).await?;
    Ok(tx)
}

/// One more upload by this worker, counted (`check_rate_limit_window`, each window under a lock of its own) if they
/// have made fewer than the most an hour and a day allow. `false` when they have not; the transaction must then be
/// rolled back, so that nothing of the refused attempt is counted.
pub(super) async fn count_upload(tx: &mut Transaction<'_, Postgres>, employee: Uuid) -> Result<bool, sqlx::Error> {
    let id = employee.to_string();
    Ok(
        worker_auth::within_limit(tx, &id, HOUR_ENDPOINT, UPLOADS_PER_HOUR, 3600).await?
            && worker_auth::within_limit(tx, &id, DAY_ENDPOINT, UPLOADS_PER_DAY, 24 * 3600).await?,
    )
}

/// What an upload holds while its file is in memory, until the file is in the store: one of its worker's shares
/// (at most two at once, counted with `UserShare` by the worker's employee id) and one of the places for uploads
/// held in memory, shared with storage. Given back when dropped.
pub(super) struct Held {
    _share: UserShare,
    _place: tokio::sync::OwnedSemaphorePermit,
}

/// Why an upload could not hold its file in memory.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum NoPlace {
    /// The worker already has two uploads in progress.
    WorkersOwn,
    /// No place came free within `storage::upload_place`'s wait.
    AllTaken,
}

/// The worker's share and a place for the file, once the session has been checked and before the file is read.
pub(super) async fn hold(state: &AppState, employee: Uuid) -> Result<Held, NoPlace> {
    let share = UserShare::take(state, employee).ok_or(NoPlace::WorkersOwn)?;
    let place = storage::upload_place(state).await.ok_or(NoPlace::AllTaken)?;
    Ok(Held {
        _share: share,
        _place: place,
    })
}

/// A text field trimmed as JavaScript's `String.prototype.trim` trims it (its white space and line ends, and the
/// byte-order mark; not U+0085, which Rust counts as white space).
pub(super) fn js_trim(text: &str) -> &str {
    text.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{FEFF}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_value_of_a_wanted_field_is_kept() {
        let mut values = Values::new(&["session_token", "qualification_id"]);
        values.keep(Some("session_token"), "first".into());
        values.keep(Some("session_token"), "second".into());
        values.keep(Some("other"), "ignored".into());
        values.keep(None, "ignored".into());
        assert_eq!(values.get("session_token"), "first");
        assert_eq!(values.get("qualification_id"), "");
        assert_eq!(values.get("other"), "");
    }

    #[test]
    fn text_is_trimmed_as_the_browser_trims_it() {
        assert_eq!(js_trim("  Car insurance \t\n"), "Car insurance");
        assert_eq!(js_trim("\u{FEFF}\u{A0}Visa\u{3000}"), "Visa");
        assert_eq!(js_trim("\u{85}Visa\u{85}"), "\u{85}Visa\u{85}");
        assert_eq!(js_trim("   "), "");
    }
}
