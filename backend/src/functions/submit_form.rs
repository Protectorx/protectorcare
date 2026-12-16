//! `submit-form`: the platform's public front door. Every public intake, complaint, whistleblower, referral,
//! reimbursement, plan-review and careers application form posts here, anonymously: the forms built on
//! `IntakeForm` (`src/lib/submitForm.ts`: contact, feedback, complaints, privacy complaints, incidents,
//! whistleblower, referral, provider registration, provider invoice, careers applications) and the pages that post
//! themselves (`IntakePage`, `PlanReviewRequestPage`, `ReimbursementPage`).
//!
//! Ported from `supabase/functions/submit-form`. Same requests: JSON `{ formType, fields, hp, idempotencyKey,
//! sourceArticle }`, or a form (`multipart/form-data`) with that JSON in a part named `payload` and the document in
//! a part named `file`. Same answers: `{ ok: true, id, attachment }` (`attachment`: `stored`, `failed` or `none`),
//! `{ ok: true, id }` for a job application, `{ ok: true }` for feedback and for the honeypot, `{ ok: true,
//! deduped: true }` for a repeat, and refusals `{ error }` with the edge function's codes and statuses. Every one of
//! its twelve form types is taken: `enquiry`, `feedback`, `privacy_complaint`, `incident`, `whistleblower`,
//! `participant_referral`, `provider_registration`, `ndis_intake`, `reimbursement`, `provider_invoice`,
//! `plan_review` and `job_application`.
//!
//! What it does, as before: the honeypot (`hp` filled in) answers `{ ok: true }` and stores nothing; feedback goes
//! to `feedback_submissions`; everything else to `form_submissions` with a `received` event, in the platform
//! organisation (`tenants.is_platform`), except a job application, which goes to the organisation that published
//! the position (`svc_careers_position_tenant`, then `svc_careers_apply` makes the applicant and tells that
//! organisation's managers). An NDIS plan (`ndis_intake`) or claim document (`reimbursement`, `provider_invoice`,
//! `plan_review`; required for `provider_invoice`) is stored in the private `intake-uploads` bucket under
//! `ndis-intake/{submission}/{random}.{ext}` or `claims/{submission}/{random}.{ext}`, recorded as the service so
//! that the schema's quarantine trigger holds it for the upload scan, and attributed to the organisation and
//! submission in `upload_scans`. A reimbursement also makes its `reimbursements` row (`submitted`: no money moves).
//! A signed-in participant's own client record is linked (from one organisation, not only the receiving one: a
//! participant's record is usually their provider's, and the participant portal and the provider's participant
//! view read the link);
//! failing that, a reimbursement, plan review or provider invoice carrying an NDIS number is linked to the
//! participant with that number in the platform organisation (`svc_resolve_client_by_ndis`).
//!
//! Different from the edge function, on purpose:
//!
//! - **A page on another site cannot post a form.** A request that carries none of the headers the app's own
//!   client always sends (`apikey`, `authorization`, `x-client-info`) is 403 `forbidden` before anything is read.
//!   A page on another site can make a browser send a plain form or text post without asking, but not any of those
//!   headers: for them the browser asks this service first (a CORS preflight), and only `ALLOWED_ORIGINS` are told
//!   yes. The edge function took a post from anywhere.
//! - **The network is the one the hosting layer reports** (`net::ClientIp`, `CLIENT_IP_HEADER`, the last entry of
//!   the header), counted for IPv6 by its /64. The edge function believed the first `X-Forwarded-For` entry, which
//!   the sender writes, so a made-up header escaped the limit, and a request with no address had no limit at all.
//!   A request whose address cannot be told now counts under one shared `unknown` network.
//! - **The limit is counted atomically** (`check_rate_limit_window`, 10 an hour per network). The edge function
//!   counted the rows already stored and then stored, so a burst of requests all passed the count. Feedback has its
//!   own 10, under the edge function's own name for it, and as before is also refused once the network has used up
//!   the forms' 10 (without using any of them). As before, a request is counted only once it has passed the checks
//!   that need no database (a mistake in the form does not use the allowance up), and the organisation is found
//!   first (a closed position does not either); unlike before, a request is counted whether or not it is then
//!   stored (a repeat, or a document whose content is not its type, counts). If the count cannot be made the
//!   request is refused, 503 `rate_limit_unavailable` (the edge function let it through). At most
//!   `MAX_FORMS_BEING_CHECKED` (4) forms at once, across every network, are having their organisation found and
//!   being counted, the database work a request does before it has used any allowance; another waits up to 5
//!   seconds for a turn (then 503 `busy`, uncounted), so requests over their limit, or for a closed position, cannot
//!   keep the service's connections busy. Before that, counted in memory by each running service: a network that
//!   has asked for a turn more than 30 times this minute (an IPv4 address or IPv6 /64; an IPv6 /56 as a whole, 60;
//!   an IPv6 /48 as a whole, 240) is refused, 429 `rate_limited`, a /56 or /48 being charged only for attempts its
//!   narrower network was allowed, and a full one entering none of its networks in the count; and a network (an
//!   IPv4 address, an IPv6 /48) holds at most 2 of the turns, its other forms waiting up to 5 seconds for one of
//!   its own first (so up to 10 in all before 503 `busy`), so one network cannot keep taking the turns from
//!   everyone else. Counted submissions are also counted, in the same transaction as the network's own, for an IPv6
//!   network's /56 (60 an hour, `submit-form:ip56`: what an ISP commonly gives one household) and /48 (300 an hour,
//!   `submit-form:ip48`), so moving between /64s gets a household no more than 60 an hour, and it takes five
//!   households of an ISP's /48 between them to shut the rest of it out for the hour, much as people behind one
//!   IPv4 address share theirs.
//! - **Bodies are bounded before they are read in full.** JSON is at most 20,000 characters as before, read only
//!   up to 60 KB (three bytes a character) and within 10 seconds (413 `payload_too_large`, 408 `too_slow`); a stated
//!   length over that is refused before anything is read. A form is at most the 10 MB file, the payload and 64 KB
//!   besides (a stated length over that is 413 `file_too_large` before anything is read, and the request is cut
//!   off there whichever part is being read, also `file_too_large`: only a document can make a form that large);
//!   its `payload` part is read first (same limits; any other part before it counts towards them), and the file
//!   only once the payload has passed every check, the organisation is known and the request has been counted, and
//!   it is refused the moment it passes 10 MB, while it is still arriving (413 `file_too_large`). Until it has been
//!   counted, a form is taken in no further than its payload and the headers of the part after it
//!   (`BEFORE_COUNT_BYTES`), whatever the sender has sent, and those must arrive within 10 seconds (408
//!   `too_slow`). A form that may be large (over 64 KB, or of unstated length) takes one of its network's 2 shares
//!   of large requests (a third at once is 429 `too_many_uploads`); once it has been counted, and only if it carries
//!   a document, it waits up to 5 seconds for one of `MAX_FORM_DOCUMENTS_IN_PROGRESS` (4) places for forms'
//!   documents (503 `busy`). These are the forms' own: never any of storage's 8, which signed-in uploads,
//!   participant reports and price-guide imports wait for, so anonymous visitors, from however many networks,
//!   cannot keep those waiting. A form holds its place for as long as its document is in memory: while the document
//!   arrives (up to 2 minutes, then 408 `too_slow`), while the participant and the article are looked up (each
//!   lookup within the service's 15 seconds a statement), and until the document and the submission are saved.
//!   Forms that have not been counted never hold one. (Senders who between them keep 4 documents trickling in can
//!   still keep other forms' documents waiting, 503 `busy`, which the forms ask to try again; nothing else.) The
//!   edge function read the whole request into memory before looking at any size. The file is the part right after
//!   `payload`, as the browser sends them; a file part before `payload` is 400 `bad_form`.
//! - **All of it is saved or none of it.** The submission, its events, the file's row and its attribution in
//!   `upload_scans`, the reimbursement and the job applicant are one transaction; if any part fails nothing is
//!   kept, the stored bytes are removed, and the answer is 500 `server_error`. The edge function answered `ok` when
//!   the reimbursement, an event or the attribution had failed. A job application whose applicant could not be made
//!   leaves nothing (it left the submission with an `apply_failed` event and its idempotency key released). If the
//!   document cannot be stored the submission is still saved, with an `attachment_failed` event, and the answer
//!   says `attachment: "failed"`, as before (the form then asks for the file another way).
//! - **A repeat is recognised only from the same network, for the same form** (and for a job application the same
//!   position). The key the browser sends (`idempotencyKey`, a random id per form) is stored hashed together with
//!   those (`sf1:` and the SHA-256), so a reused or guessed key can no longer make someone else's submission be
//!   dropped as a repeat (the edge function's key was one global namespace). The same browser sending again from
//!   the same network still gets `{ ok: true, deduped: true }`; one that moved network in between is stored again.
//! - **A signed-in participant's record is taken from one organisation**: the one the submission goes to, if they
//!   have a current record there; otherwise the only organisation holding their current (`active` or `pending`)
//!   records, so a provider they left does not see what they send next; failing both, a record that is not current
//!   in the one the submission goes to. Within it, an active record first, then the oldest,
//!   never a deleted one. With current records in several other organisations and none in the one the submission
//!   goes to, none is linked. The edge function
//!   linked their only record whatever its status, none when it found two, and could take a deleted one. A token
//!   whose session has ended is treated as no token; a session check that fails, as before, as no token too.
//! - **A job application is linked to no participant.** The edge function linked the applicant's own client record,
//!   from any organisation, to their application, where the hiring organisation's managers could see it; nothing
//!   reads it.
//! - **The links are looked up before anything is written, each on its own**: the participant, and the article
//!   the visitor read. The NDIS-number lookup, which the database records in `audit_logs`, is its own transaction,
//!   so that record stays when the submission turns out to be a repeat or fails, as before. A lookup that fails
//!   links nothing and does not stop the submission, as before. The submission's own rows are then written under
//!   the service's time limits (15 seconds a statement), also when they go with a stored document (the store's own
//!   transaction has 5).
//! - **Only the fields each form sends are kept** (the fields of the screens that post that form type, and the
//!   ones the schema reads from it), long text to 5,000 characters and anything else to 1,000; a NUL character is
//!   removed, and a field that is a list or an object is left out. The edge function stored any field name the
//!   sender chose (up to 60 characters). A client-sent `claim_file` or `plan_file` is still never kept.
//! - **A privacy complaint's `what_happened` counts as its substance.** The privacy complaints page sends its text
//!   there (the schema's `tg_bridge_privacy_complaint` reads it), and the edge function, looking only for
//!   `description` and the like, refused every one of them as `empty_submission`.
//! - **A document's content is checked a little harder**: a `.docx` must be a ZIP whose directory has a `word/`
//!   entry (any ZIP passed), a `.doc` must have the whole 8-byte OLE signature, a `.png` the whole 8-byte PNG one.
//!   The upload scan, which every stored file waits for, remains the real check.
//! - A reimbursement's amount too large to be one (over 10^15 cents) is 400 `invalid_amount` before anything is
//!   stored (the edge function stored the submission and silently lost the reimbursement); a date on it that is
//!   shaped right but is not a date (`2026-02-30`) is left empty instead of losing the row.
//! - A job application whose name is a single character is 400 `name_and_email_required` before anything is
//!   counted (the database refused it after storing the submission, and the edge function answered 500).
//! - A body that is JSON but not an object is 400 `bad_json` (an array, a string or a number was 400
//!   `invalid_form_type`, and `null` 500). No answer carries the database's words.
//! - The scan is not asked for separately: the service's scanner looks for waiting files every 15 seconds (the edge
//!   function called `scan-upload` after each upload).
//!
//! Kept on purpose:
//!
//! - **Anonymous NDIS-number linking.** Anyone who knows a participant's NDIS number can file a reimbursement,
//!   plan review or provider invoice that is linked to that participant, and a reimbursement row is made against
//!   them (`submitted`: a coordinator must still approve it, and nothing is paid here). This is the product's
//!   behaviour and is the owner's to change. A lookup that fails leaves the submission unlinked, as before.
//! - **A signed-in participant's submission is linked to their record in another organisation** (see above): the
//!   schema's participant views are built on it. The owner's to change.
//! - **Every submission stores the visitor's address and user agent**, whistleblower and incident reports included,
//!   and a whistleblower report sent while signed in as a participant is linked to their record, although the
//!   whistleblower page tells people the form alone does not identify them. Platform managers and company
//!   administrators can read these columns. The limit no longer reads the stored address. The owner's to change.
//! - Inserting feedback fires `trg_laya_feedback`; for an organisation with Laya switched on that queues a call to
//!   the old `laya-engine` edge function in `net.http_request_queue`, which nothing on this stack sends. Unchanged.

use super::demo_request::email_ok;
use super::{
    FnError, RateLimiter, SMALL_RECEIVE_LIMIT, Unread, as_service, hyphenated_uuid, receive, session_live, signed_in,
};
use crate::auth::SignedIn;
use crate::net::{ClientIp, UNKNOWN_IP};
use crate::{AppState, auth::Caller, error::ApiError, storage};
use axum::Json;
use axum::body::{Body, BodyDataStream, Bytes};
use axum::extract::multipart::{Field, MultipartError};
use axum::extract::{FromRequest, Multipart, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use chrono::Datelike;
use futures_util::Stream;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use std::collections::HashMap;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::task::{Context, Poll, Waker};
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use uuid::Uuid;

const BUCKET: &str = "intake-uploads";
/// The largest document, as the bucket's own limit.
const MAX_FILE_BYTES: usize = 10 * 1024 * 1024;
/// The largest form JSON, as the edge function measured it: in the browser's characters (UTF-16 units).
const MAX_PAYLOAD_UNITS: usize = 20_000;
/// The most bytes that many characters can take.
const MAX_PAYLOAD_BYTES: usize = 3 * MAX_PAYLOAD_UNITS;
/// The largest request: the document, the form JSON, and room for the form's own framing.
pub(super) const MAX_REQUEST_BYTES: usize = MAX_FILE_BYTES + MAX_PAYLOAD_BYTES + 64 * 1024;
/// A form at most this large (by its stated length) is read without taking an upload place.
const SMALL_REQUEST_BYTES: usize = 64 * 1024;
/// How much of a form is taken in before the request has been counted: its payload, and room for the parts'
/// framing and the headers of the document's part after it.
const BEFORE_COUNT_BYTES: usize = MAX_PAYLOAD_BYTES + SMALL_REQUEST_BYTES;
/// Forms that may be large one network may have in progress at once.
const LARGE_REQUESTS_PER_NETWORK: usize = 2;
/// Parts of a form looked through for the payload.
const MAX_PARTS: usize = 8;
/// Forms whose organisation is being found and whose request is being counted at once, across every network: the
/// database work a request does before it has used any of its network's allowance (a request over its limit, or
/// for a position that has closed, never does). A form waits `TURN_WAIT` for a turn (503 `busy`).
pub(crate) const MAX_FORMS_BEING_CHECKED: usize = 4;
/// Times one network (an IPv4 address, an IPv6 /64) may ask for a turn to be checked in a minute
/// (`AppState::form_attempts`, a fixed window), counted in memory before the turn is taken, so a network over its
/// hourly allowance, or sending job applications for a closed position (never counted), cannot keep taking turns
/// from everyone else's forms. Generous: a network can only ever be stored 20 times an hour.
const CHECKS_PER_NETWORK_A_MINUTE: u32 = 30;
/// The same for an IPv6 /56 as a whole (`wider_networks`), what an ISP commonly gives one household: 256 /64s.
const CHECKS_PER_56_A_MINUTE: u32 = 60;
/// The same for an IPv6 /48 as a whole: one subscriber may be given a whole /48 (65,536 /64s), and an ISP may
/// number 256 households' /56s from one. Over time one /56 can use at most a quarter of it (each network's minute
/// starts at its own first attempt, so within any one minute of the /48's, about half).
const CHECKS_PER_48_A_MINUTE: u32 = 240;
/// Turns one network (an IPv4 address, an IPv6 /48) may hold at once (`AppState::checks_by_network`; a wait, not a
/// refusal, so the /48 rather than the /56): its other forms first wait `TURN_WAIT` for one of its own, then as
/// long again for one of the `MAX_FORMS_BEING_CHECKED` (503 `busy` after either), so when checks are slow, one
/// network cannot hold every turn.
const CHECKS_IN_FLIGHT_PER_NETWORK: usize = 2;
/// Documents of these forms held in memory at once, in places of their own (`AppState::form_documents`), never
/// among storage's (`storage::MAX_UPLOADS_IN_PROGRESS`), which signed-in uploads, participant reports and price-guide
/// imports wait for: anyone may send a form, from any number of networks.
pub(crate) const MAX_FORM_DOCUMENTS_IN_PROGRESS: usize = 4;
/// How long a form waits for a turn to be checked, or for a place for its document (then 503 `busy`).
const TURN_WAIT: Duration = Duration::from_secs(5);
/// The headers the app's own client sends with every call (`supabase.functions.invoke`). A page on another site
/// cannot set any of them without the browser first asking this service (a CORS preflight), which only
/// `ALLOWED_ORIGINS` pass.
const APP_HEADERS: [&str; 3] = ["apikey", "authorization", "x-client-info"];
/// Submissions one network may make in an hour, of the forms, and of feedback.
const SUBMISSIONS_PER_NETWORK: i32 = 10;
/// Submissions of any kind an IPv6 /56 as a whole (a household) may make in an hour, so moving from one of its
/// /64s to the next gets it no more than this.
const SUBMISSIONS_PER_56: i32 = 60;
/// The same for an IPv6 /48 as a whole: one /56 can use at most a fifth of it, so it takes five households of an
/// ISP's /48 between them to use it up.
const SUBMISSIONS_PER_48: i32 = 300;
const HOUR: i32 = 3600;
const FORM_ENDPOINT: &str = "submit-form:ip";
const ENDPOINT_56: &str = "submit-form:ip56";
const ENDPOINT_48: &str = "submit-form:ip48";
/// The edge function's own name for the feedback count.
const FEEDBACK_ENDPOINT: &str = "submit-form:feedback:ip";
/// The longest value kept of a long-text field, and of any other.
const LONG_TEXT: usize = 5000;
const SHORT_TEXT: usize = 1000;
const FILE_NAME_CHARS: usize = 120;
const USER_AGENT_CHARS: usize = 500;
/// No amount is larger than this many cents.
const MAX_CENTS: f64 = 1e15;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Attach {
    No,
    Optional,
    Required,
}

/// A form type: the fields kept from it and whether it takes a document.
struct Form {
    kind: &'static str,
    fields: &'static [&'static str],
    attach: Attach,
}

/// Every form type, with the fields the screens that post it send (and the ones the schema reads from it).
const FORMS: [Form; 12] = [
    Form {
        kind: "enquiry",
        // Contact, and the careers page's general "Apply" (`applicationForm`)
        fields: &["name", "email", "phone", "message", "applying_for", "resume_link"],
        attach: Attach::No,
    },
    Form {
        kind: "feedback",
        // the edge function read the text from `message`, `body` or `description`
        fields: &[
            "feedback_type",
            "involvement",
            "name",
            "email",
            "phone",
            "message",
            "body",
            "description",
            "confidential",
        ],
        attach: Attach::No,
    },
    Form {
        kind: "privacy_complaint",
        fields: &[
            "acting_for_individual",
            "name",
            "email",
            "phone",
            "what_happened",
            "information_involved",
            "occurred_on",
            "desired_outcome",
            "description",
        ],
        attach: Attach::No,
    },
    Form {
        kind: "incident",
        fields: &[
            "involvement",
            "reporter_name",
            "name",
            "email",
            "phone",
            "participant_name",
            "incident_date",
            "incident_time",
            "when",
            "location",
            "incident_type",
            "severity",
            "description",
            "immediate_action",
            "witnesses",
            "consent",
        ],
        attach: Attach::No,
    },
    Form {
        kind: "whistleblower",
        fields: &[
            "concern_type",
            "disclosure",
            "persons_involved",
            "when_occurred",
            "evidence_note",
            "name",
            "email",
            "phone",
            "confidential",
        ],
        attach: Attach::No,
    },
    Form {
        kind: "participant_referral",
        // `name`, `referrer_organisation`, `segment` and `note` are read by the intake conversion
        fields: &[
            "referrer_name",
            "organisation",
            "referrer_organisation",
            "email",
            "phone",
            "participant_name",
            "name",
            "support_needs",
            "consent",
            "segment",
            "note",
        ],
        attach: Attach::No,
    },
    Form {
        kind: "provider_registration",
        fields: &[
            "name",
            "email",
            "provider_name",
            "provider_abn",
            "provider_contact",
            "supports",
        ],
        attach: Attach::No,
    },
    Form {
        kind: "ndis_intake",
        // `preferred_name`, `segment`, `support_needs` and `consent` are read by the intake conversion
        fields: &[
            "completing_for",
            "first_name",
            "last_name",
            "preferred_name",
            "date_of_birth",
            "gender",
            "home_address",
            "phone",
            "email",
            "ndis_number",
            "has_guardian",
            "country_of_birth",
            "requires_interpreter",
            "cultural_considerations",
            "atsi_status",
            "primary_service",
            "hours_per_week",
            "secondary_service",
            "additional_service",
            "conditions",
            "appointment_info",
            "special_assessments",
            "practitioner_notes",
            "consultation_type",
            "contact_person",
            "reception_notes",
            "plan_type",
            "segment",
            "support_needs",
            "consent",
        ],
        attach: Attach::Optional,
    },
    Form {
        kind: "reimbursement",
        // the reimbursement page, and the older content-page form (`provider_paid`); the edge function also read
        // `payment_date`, `receipt`, `reason` and `ndis_number`
        fields: &[
            "name",
            "email",
            "participant_name",
            "supplier",
            "provider_paid",
            "amount",
            "service_date",
            "payment_date",
            "receipt_number",
            "receipt",
            "description",
            "reason",
            "ndis_number",
        ],
        attach: Attach::Optional,
    },
    Form {
        kind: "provider_invoice",
        fields: &[
            "provider_name",
            "abn",
            "email",
            "participant_name",
            "invoice_number",
            "service_date",
            "amount",
            "item_number",
            "notes",
            "ndis_number",
        ],
        attach: Attach::Required,
    },
    Form {
        kind: "plan_review",
        fields: &[
            "name",
            "email",
            "participant_name",
            "ndis_number",
            "plan_end_date",
            "review_type",
            "description",
        ],
        attach: Attach::Optional,
    },
    Form {
        kind: "job_application",
        fields: &[
            "position_id",
            "applying_for",
            "name",
            "email",
            "phone",
            "message",
            "resume_link",
        ],
        attach: Attach::No,
    },
];

/// Fields kept up to `LONG_TEXT`; every other to `SHORT_TEXT`.
const LONG_FIELDS: [&str; 18] = [
    "message",
    "body",
    "description",
    "disclosure",
    "supports",
    "support_needs",
    "notes",
    "reason",
    "note",
    "what_happened",
    "information_involved",
    "desired_outcome",
    "immediate_action",
    "evidence_note",
    "conditions",
    "appointment_info",
    "cultural_considerations",
    "reception_notes",
];
/// A submission must carry one of these (an NDIS intake instead its first name and phone).
const SUBSTANTIVE: [&str; 9] = [
    "message",
    "body",
    "description",
    "disclosure",
    "supports",
    "support_needs",
    "notes",
    "reason",
    "what_happened",
];
/// Forms linked to a participant by the NDIS number they carry.
const LINKED_BY_NDIS: [&str; 3] = ["reimbursement", "plan_review", "provider_invoice"];
const FEEDBACK_TYPES: [&str; 3] = ["compliment", "feedback", "complaint"];
const INVOLVEMENT: [&str; 6] = [
    "participant",
    "family_or_carer",
    "provider",
    "worker",
    "member_of_public",
    "other",
];
/// The document types taken, by the name's extension, with the type each is stored as.
const FILE_TYPES: [(&str, &str); 7] = [
    ("pdf", "application/pdf"),
    ("doc", "application/msword"),
    (
        "docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("png", "image/png"),
    ("webp", "image/webp"),
];

fn form_named(kind: &str) -> Option<&'static Form> {
    FORMS.iter().find(|f| f.kind == kind)
}

fn refuse(status: StatusCode, error: &str) -> FnError {
    FnError::new(status, error, None)
}
fn bad_request(error: &str) -> FnError {
    refuse(StatusCode::BAD_REQUEST, error)
}
fn payload_too_large() -> FnError {
    refuse(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large")
}
fn file_too_large() -> FnError {
    refuse(StatusCode::PAYLOAD_TOO_LARGE, "file_too_large")
}
fn too_slow() -> FnError {
    refuse(StatusCode::REQUEST_TIMEOUT, "too_slow")
}
/// A failure inside the service: the cause is logged, never told.
fn server_error(e: impl std::fmt::Display) -> FnError {
    tracing::error!(error = %e, "submit-form: failed");
    refuse(StatusCode::INTERNAL_SERVER_ERROR, "server_error")
}

/// `text` without NUL characters, trimmed as the browser trims, cut to `max` characters. `None` when empty.
fn clean(text: &str, max: usize) -> Option<String> {
    let kept: String = text.chars().filter(|c| *c != '\0').collect();
    let cut: String = kept
        .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        .chars()
        .take(max)
        .collect();
    (!cut.is_empty()).then_some(cut)
}

/// A value as the edge function read one (`String(v ?? "").trim()`): text, a number or true/false. A list or an
/// object is nothing.
fn value_text(value: Option<&Value>, max: usize) -> Option<String> {
    match value? {
        Value::String(s) => clean(s, max),
        Value::Number(n) => clean(&n.to_string(), max),
        Value::Bool(b) => clean(&b.to_string(), max),
        _ => None,
    }
}

/// The form's JSON. Measured as the edge function measured it, in the browser's characters; an empty body is
/// `{}`.
fn parse(raw: &[u8]) -> Result<Map<String, Value>, FnError> {
    let units = std::str::from_utf8(raw).map_or(raw.len(), |s| s.encode_utf16().count());
    if units > MAX_PAYLOAD_UNITS {
        return Err(payload_too_large());
    }
    if raw.is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_slice::<Value>(raw) {
        Ok(Value::Object(body)) => Ok(body),
        _ => Err(bad_request("bad_json")),
    }
}

/// Whether the honeypot (`hp`, a field people never see) was filled in, as `String(hp).trim()` judged it.
fn honeypot(body: &Map<String, Value>) -> bool {
    match body.get("hp") {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) => clean(s, 1).is_some(),
        Some(Value::Array(items)) => !items.is_empty(),
        Some(_) => true,
    }
}

/// A submission that has passed every check that needs no database.
struct Submission {
    form: &'static Form,
    /// The fields kept, each a string.
    fields: Map<String, Value>,
    /// The email field, in lower case.
    email: Option<String>,
    /// A job application's position.
    position: Option<Uuid>,
    /// The key the browser sent, as sent.
    idempotency: Option<String>,
    /// The Knowledge Hub article the visitor read, if it is shaped like one (once linked, if it is a published
    /// public one).
    article: Option<String>,
    /// A reimbursement's amount.
    cents: i64,
    /// The participant it is about, once linked.
    participant: Option<Uuid>,
}

impl Submission {
    fn field(&self, name: &str) -> Option<&str> {
        self.fields.get(name).and_then(Value::as_str)
    }

    fn is(&self, kind: &str) -> bool {
        self.form.kind == kind
    }
}

/// `^[a-z0-9][a-z0-9-]{0,159}$`
fn article_slug(slug: &str) -> bool {
    let b = slug.as_bytes();
    !b.is_empty()
        && b.len() <= 160
        && (b[0].is_ascii_lowercase() || b[0].is_ascii_digit())
        && b.iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// The checks that need no database, in the edge function's order.
fn check(body: &Map<String, Value>) -> Result<Submission, FnError> {
    let form = body
        .get("formType")
        .and_then(Value::as_str)
        .and_then(form_named)
        .ok_or_else(|| bad_request("invalid_form_type"))?;
    let mut fields = Map::new();
    if let Some(given) = body.get("fields").and_then(Value::as_object) {
        for name in form.fields {
            let max = if LONG_FIELDS.contains(name) {
                LONG_TEXT
            } else {
                SHORT_TEXT
            };
            if let Some(text) = value_text(given.get(*name), max) {
                fields.insert((*name).to_string(), Value::String(text));
            }
        }
    }
    let has = |name: &str| fields.contains_key(name);
    let substantive = if form.kind == "ndis_intake" {
        has("first_name") && has("phone")
    } else {
        SUBSTANTIVE.iter().any(|name| has(name))
    };
    if !substantive {
        return Err(bad_request("empty_submission"));
    }
    let text = |name: &str| fields.get(name).and_then(Value::as_str);
    let email = text("email").map(str::to_lowercase);
    if email.as_deref().is_some_and(|e| !email_ok(e)) {
        return Err(bad_request("invalid_email"));
    }
    let position = if form.kind == "job_application" {
        let position = text("position_id")
            .and_then(hyphenated_uuid)
            .ok_or_else(|| bad_request("invalid_position"))?;
        // the database's own rule for an applicant's name: at least 2 characters
        if !text("name").is_some_and(|n| n.chars().count() >= 2) || email.is_none() {
            return Err(bad_request("name_and_email_required"));
        }
        Some(position)
    } else {
        None
    };
    let cents = if form.kind == "reimbursement" {
        cents(text("amount")).ok_or_else(|| bad_request("invalid_amount"))?
    } else {
        0
    };
    Ok(Submission {
        form,
        email,
        position,
        cents,
        participant: None,
        idempotency: value_text(body.get("idempotencyKey"), LONG_TEXT),
        article: value_text(body.get("sourceArticle"), LONG_TEXT)
            .map(|a| a.to_lowercase())
            .filter(|a| article_slug(a)),
        fields,
    })
}

/// The amount in cents as the edge function read it: every character but digits and `.` dropped, the number at
/// the start of what is left, rounded half up; 0 when there is none. `None` when it is too large to be an amount.
fn cents(text: Option<&str>) -> Option<i64> {
    let kept: String = text
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let (mut end, mut dot, mut digit) = (0, false, false);
    for (i, c) in kept.char_indices() {
        if c == '.' {
            if dot {
                break;
            }
            dot = true;
        } else {
            digit = true;
        }
        end = i + 1;
    }
    if !digit {
        return Some(0);
    }
    let amount: f64 = kept[..end].parse().ok()?;
    let rounded = (amount * 100.0 + 0.5).floor();
    // (the comparison keeps it well inside an i64)
    (rounded.is_finite() && rounded <= MAX_CENTS).then_some(rounded as i64)
}

/// A date written `YYYY-MM-DD` that is a real date; anything else is no date.
fn iso_date(text: Option<&str>) -> Option<chrono::NaiveDate> {
    let text = text?;
    let shaped = text.len() == 10
        && text.bytes().enumerate().all(|(i, b)| {
            if i == 4 || i == 7 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        });
    if !shaped {
        return None;
    }
    chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d")
        .ok()
        .filter(|d| d.year() >= 1)
}

/// The key a repeat is recognised by: the browser's key, for this form (and position) from this network, hashed.
/// The same browser sending again gets the same key; anyone else using the same browser key does not.
fn namespaced_key(key: &str, kind: &str, position: Option<Uuid>, network: &str) -> String {
    let position = position.map(|p| p.to_string()).unwrap_or_default();
    let mut hash = Sha256::new();
    for part in ["submit-form", kind, position.as_str(), network, key] {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    format!("sf1:{}", hex::encode(hash.finalize()))
}

/// The document's type by its name, as the edge function read it (`.(pdf|docx?|jpe?g|png|webp)$`, any case):
/// the extension and the type it is stored as.
fn file_type(name: &str) -> Option<(&'static str, &'static str)> {
    let lower = name.to_lowercase();
    let (_, extension) = lower.rsplit_once('.')?;
    FILE_TYPES.iter().find(|(e, _)| *e == extension).copied()
}

/// Whether a document's first bytes are what its extension says.
fn content_matches(extension: &str, b: &[u8]) -> bool {
    match extension {
        "pdf" => b.starts_with(b"%PDF"),
        "jpg" | "jpeg" => b.starts_with(&[0xff, 0xd8, 0xff]),
        "png" => b.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
        "webp" => b.len() >= 12 && b.starts_with(b"RIFF") && &b[8..12] == b"WEBP",
        "doc" => b.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
        "docx" => word_document(b),
        _ => false,
    }
}

fn le16(b: &[u8], at: usize) -> usize {
    usize::from(u16::from_le_bytes([b[at], b[at + 1]]))
}

/// A `.docx`: a ZIP whose central directory lists something under `word/`.
fn word_document(b: &[u8]) -> bool {
    const END_RECORD: usize = 22;
    if b.len() < END_RECORD || !b.starts_with(b"PK\x03\x04") {
        return false;
    }
    // the end-of-directory record: the last one, within the longest comment from the end
    let earliest = b.len().saturating_sub(END_RECORD + usize::from(u16::MAX));
    let Some(end) = (earliest..=b.len() - END_RECORD)
        .rev()
        .find(|&i| &b[i..i + 4] == b"PK\x05\x06")
    else {
        return false;
    };
    let entries = le16(b, end + 10);
    let mut at = u32::from_le_bytes([b[end + 16], b[end + 17], b[end + 18], b[end + 19]]) as usize;
    for _ in 0..entries {
        if at + 46 > b.len() || &b[at..at + 4] != b"PK\x01\x02" {
            return false;
        }
        let name_end = at + 46 + le16(b, at + 28);
        if name_end > b.len() {
            return false;
        }
        if b[at + 46..name_end].starts_with(b"word/") {
            return true;
        }
        at = name_end + le16(b, at + 30) + le16(b, at + 32);
    }
    false
}

/// One of a network's forms in progress that may be large; given back when dropped.
struct NetworkShare {
    held: Arc<Mutex<HashMap<String, usize>>>,
    network: String,
}

impl NetworkShare {
    /// `None` when the network already has `LARGE_REQUESTS_PER_NETWORK` in progress.
    fn take(state: &AppState, network: &str) -> Option<Self> {
        let mut held = state.uploads_by_network.lock().unwrap_or_else(PoisonError::into_inner);
        let count = held.entry(network.to_string()).or_default();
        if *count >= LARGE_REQUESTS_PER_NETWORK {
            return None;
        }
        *count += 1;
        Some(Self {
            held: state.uploads_by_network.clone(),
            network: network.to_string(),
        })
    }
}

impl Drop for NetworkShare {
    fn drop(&mut self) {
        let mut held = self.held.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = held.get_mut(&self.network) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                held.remove(&self.network);
            }
        }
    }
}

/// Each network's own turns to be checked, `CHECKS_IN_FLIGHT_PER_NETWORK` of them: kept only while one is held or
/// waited for, so the table holds no more networks than there are forms in progress.
pub(crate) type NetworkTurns = Mutex<HashMap<String, NetworkEntry>>;

/// A network's turns, and how many of its forms are holding or waiting for one.
pub(crate) struct NetworkEntry {
    turns: Arc<Semaphore>,
    users: usize,
}

/// One of a network's own turns, held.
struct NetworkTurn {
    turns: Arc<NetworkTurns>,
    network: String,
    /// (taken out first when dropped, so the network's entry can go with its last user)
    held: Option<OwnedSemaphorePermit>,
}

impl NetworkTurn {
    /// Wait `TURN_WAIT` for one of `network`'s turns (then 503 `busy`).
    async fn take(turns: &Arc<NetworkTurns>, network: &str) -> Result<Self, FnError> {
        let semaphore = {
            let mut by_network = turns.lock().unwrap_or_else(PoisonError::into_inner);
            let entry = by_network.entry(network.to_string()).or_insert_with(|| NetworkEntry {
                turns: Arc::new(Semaphore::new(CHECKS_IN_FLIGHT_PER_NETWORK)),
                users: 0,
            });
            entry.users += 1;
            entry.turns.clone()
        };
        // (a user of the entry from here on, counted above: however this ends, a wait in vain or given up included,
        // dropping it counts it out)
        let mut taken = Self {
            turns: turns.clone(),
            network: network.to_string(),
            held: None,
        };
        taken.held = Some(turn(&semaphore).await?);
        Ok(taken)
    }
}

impl Drop for NetworkTurn {
    fn drop(&mut self) {
        drop(self.held.take());
        let mut by_network = self.turns.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(entry) = by_network.get_mut(&self.network) {
            entry.users = entry.users.saturating_sub(1);
            if entry.users == 0 {
                by_network.remove(&self.network);
            }
        }
    }
}

/// How much of a form's body may be taken in so far: until the request has passed its checks and been counted,
/// only `BEFORE_COUNT_BYTES`; then all of it. Past what is allowed nothing more is read from the sender until more
/// is allowed. (The form reader takes in whatever has arrived while it looks for the end of a part, so without
/// this a form of unstated length could be held in memory up to the request's limit before it was counted.)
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

/// A form's body, let through only as far as its `Allowance` says, and refused once it passes `MAX_REQUEST_BYTES`
/// (as the route's own body limit would refuse it).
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

/// A form's body behind its allowance, which starts at `BEFORE_COUNT_BYTES`.
fn gated(body: Body) -> (Body, Arc<Allowance>) {
    let allowance = Arc::new(Allowance {
        open_to: AtomicUsize::new(BEFORE_COUNT_BYTES),
        waiting: Mutex::default(),
        overflowed: AtomicBool::default(),
    });
    let stream = Gated {
        body: body.into_data_stream(),
        taken: 0,
        allowance: allowance.clone(),
    };
    (Body::from_stream(stream), allowance)
}

async fn within<T>(limit: Duration, work: impl Future<Output = T>) -> Result<T, FnError> {
    tokio::time::timeout(limit, work).await.map_err(|_| too_slow())
}

/// A part's bytes, refused with `too_large` the moment they pass `limit`.
async fn read_part(
    field: &mut Field<'_>,
    limit: usize,
    too_large: fn() -> FnError,
    allowance: &Allowance,
) -> Result<Vec<u8>, FnError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = field.chunk().await.map_err(|e| form_error(&e, allowance))? {
        if bytes.len() + chunk.len() > limit {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

/// A form that could not be read: larger than the request may be, or not a form. Only a document can make a form
/// that large (its other parts are at most a payload's worth), and the form reader takes in whatever has arrived,
/// so the request's limit may be met while any part is being read: it is the document that is too large.
fn form_error(e: &MultipartError, allowance: &Allowance) -> FnError {
    if allowance.overflowed() || e.status() == StatusCode::PAYLOAD_TOO_LARGE {
        file_too_large()
    } else {
        bad_request("bad_form")
    }
}

/// The `payload` part of a form; empty when there is none. Other parts before it are read past (together with it,
/// no more than a payload's worth); a file before it is refused.
async fn payload_part(form: &mut Multipart, allowance: &Allowance) -> Result<Vec<u8>, FnError> {
    let mut read = 0;
    for _ in 0..MAX_PARTS {
        let Some(mut field) = form.next_field().await.map_err(|e| form_error(&e, allowance))? else {
            return Ok(Vec::new());
        };
        let left = MAX_PAYLOAD_BYTES - read;
        if field.name() == Some("payload") {
            return read_part(&mut field, left, payload_too_large, allowance).await;
        }
        if field.file_name().is_some() {
            return Err(bad_request("bad_form"));
        }
        read += read_part(&mut field, left, payload_too_large, allowance).await?.len();
    }
    Err(bad_request("bad_form"))
}

/// The form's JSON, within the time a small request may take.
async fn read_payload(form: &mut Multipart, allowance: &Allowance) -> Result<Vec<u8>, FnError> {
    within(SMALL_RECEIVE_LIMIT, payload_part(form, allowance)).await?
}

/// The part after the payload if it is a document (`file`, with a file name), within the same time. Only its
/// headers are read.
async fn document_part<'a>(form: &'a mut Multipart, allowance: &Allowance) -> Result<Option<Field<'a>>, FnError> {
    let next = within(SMALL_RECEIVE_LIMIT, form.next_field())
        .await?
        .map_err(|e| form_error(&e, allowance))?;
    Ok(next.filter(|f| f.name() == Some("file") && f.file_name().is_some()))
}

/// The document's bytes. The rest of the form is let in now; they are refused the moment they pass 10 MB, and if
/// they take longer to arrive than an upload may.
async fn read_document(field: &mut Field<'_>, allowance: &Allowance) -> Result<Vec<u8>, FnError> {
    allowance.open();
    within(
        storage::RECEIVE_LIMIT,
        read_part(field, MAX_FILE_BYTES, file_too_large, allowance),
    )
    .await?
}

/// A turn among the forms being checked (`state.forms_being_checked`), or a place among the forms' documents held
/// in memory (`state.form_documents`), waiting `TURN_WAIT` for one.
async fn turn(among: &Arc<Semaphore>) -> Result<OwnedSemaphorePermit, FnError> {
    match tokio::time::timeout(TURN_WAIT, among.clone().acquire_owned()).await {
        Ok(Ok(turn)) => Ok(turn),
        _ => Err(refuse(StatusCode::SERVICE_UNAVAILABLE, "busy")),
    }
}

/// For an IPv6 network (`net::ClientIp::bucket`, `a:b:c:d::/64`), the /56 it is in (what an ISP commonly gives one
/// household) and the /48 (what one subscriber may be given whole, and an ISP may number 256 households' /56s
/// from). `None` for an IPv4 address or `unknown`, which are limited as they are.
fn wider_networks(bucket: &str) -> Option<[String; 2]> {
    let prefix = bucket.strip_suffix("::/64")?;
    let mut groups = prefix.split(':');
    let (a, b, c, d) = (groups.next()?, groups.next()?, groups.next()?, groups.next()?);
    let d = u16::from_str_radix(d, 16).ok()? & 0xff00;
    Some([format!("{a}:{b}:{c}:{d:x}::/56"), format!("{a}:{b}:{c}::/48")])
}

/// Whether a network may ask for a turn to be checked now, counting the attempt (`RateLimiter::hit_chain`): for an
/// IPv6 network, against its /56 and /48 (`wider`) too.
fn may_ask(attempts: &RateLimiter, network: &str, wider: Option<&[String; 2]>, now: std::time::Instant) -> bool {
    match wider {
        Some([at_56, at_48]) => attempts.hit_chain(
            &[
                (network, CHECKS_PER_NETWORK_A_MINUTE),
                (at_56.as_str(), CHECKS_PER_56_A_MINUTE),
                (at_48.as_str(), CHECKS_PER_48_A_MINUTE),
            ],
            now,
        ),
        None => attempts.hit_chain(&[(network, CHECKS_PER_NETWORK_A_MINUTE)], now),
    }
}

/// Whether the request carries one of the headers the app's own client always sends (`APP_HEADERS`).
fn from_the_app(headers: &HeaderMap) -> bool {
    APP_HEADERS.iter().any(|name| headers.contains_key(*name))
}

/// Count this submission against its network's hourly allowance, or refuse it when that is used up. Feedback has
/// its own allowance, and is also refused once the network has used up the forms' (without using it), as before.
/// An IPv6 network's /56 and /48 (`wider`) are counted too, in the same transaction: refused at either, nothing is
/// counted.
async fn count(state: &AppState, network: &str, wider: Option<&[String; 2]>, feedback: bool) -> Result<(), FnError> {
    let endpoint = if feedback { FEEDBACK_ENDPOINT } else { FORM_ENDPOINT };
    let counted = async {
        let mut tx = state.pool.begin().await?;
        as_service(&mut tx).await?;
        if feedback {
            let (forms,): (i64,) = sqlx::query_as(
                "select count(*) from public.rate_limit_log \
                  where identifier = $1 and endpoint = $2 and hit_at > now() - make_interval(secs => $3::float8)",
            )
            .bind(network)
            .bind(FORM_ENDPOINT)
            .bind(HOUR)
            .fetch_one(&mut *tx)
            .await?;
            if forms >= i64::from(SUBMISSIONS_PER_NETWORK) {
                return Ok(false);
            }
        }
        let (ok,): (Option<bool>,) = sqlx::query_as("select public.check_rate_limit_window($1, $2, $3, $4)")
            .bind(network)
            .bind(endpoint)
            .bind(SUBMISSIONS_PER_NETWORK)
            .bind(HOUR)
            .fetch_one(&mut *tx)
            .await?;
        if ok != Some(true) {
            return Ok(false);
        }
        if let Some([at_56, at_48]) = wider {
            for (identifier, endpoint, max) in [
                (at_56, ENDPOINT_56, SUBMISSIONS_PER_56),
                (at_48, ENDPOINT_48, SUBMISSIONS_PER_48),
            ] {
                let (ok,): (Option<bool>,) = sqlx::query_as("select public.check_rate_limit_window($1, $2, $3, $4)")
                    .bind(identifier)
                    .bind(endpoint)
                    .bind(max)
                    .bind(HOUR)
                    .fetch_one(&mut *tx)
                    .await?;
                // (dropping the transaction takes the narrower counts back too)
                if ok != Some(true) {
                    return Ok(false);
                }
            }
        }
        tx.commit().await?;
        Ok::<_, sqlx::Error>(true)
    };
    match counted.await {
        Ok(true) => Ok(()),
        Ok(false) => Err(refuse(StatusCode::TOO_MANY_REQUESTS, "rate_limited")),
        Err(e) => {
            tracing::error!(error = %e, endpoint, "submit-form: rate limit unavailable");
            Err(refuse(StatusCode::SERVICE_UNAVAILABLE, "rate_limit_unavailable"))
        }
    }
}

/// The organisation the submission goes to: the one that published the position, for a job application; the
/// platform's, for anything else.
async fn destination(state: &AppState, sub: &Submission) -> Result<Uuid, FnError> {
    let mut tx = state.pool.begin().await.map_err(server_error)?;
    as_service(&mut tx).await.map_err(server_error)?;
    let tenant = if let Some(position) = sub.position {
        let tenant: Option<Uuid> = sqlx::query_scalar("select public.svc_careers_position_tenant($1)")
            .bind(position)
            .fetch_one(&mut *tx)
            .await
            .map_err(server_error)?;
        tenant.ok_or_else(|| refuse(StatusCode::GONE, "position_closed"))?
    } else {
        let tenant: Option<Uuid> = sqlx::query_scalar("select id from public.tenants where is_platform")
            .fetch_optional(&mut *tx)
            .await
            .map_err(server_error)?;
        tenant.ok_or_else(|| server_error("no platform organisation is flagged"))?
    };
    tx.commit().await.map_err(server_error)?;
    Ok(tenant)
}

/// A document that has arrived and passed its checks.
struct Upload {
    bytes: Bytes,
    extension: &'static str,
    mimetype: &'static str,
    name: String,
}

/// Where a submission came from.
struct Origin {
    /// The visitor's address, if it could be told.
    address: Option<String>,
    network: String,
    user_agent: Option<String>,
}

/// What became of the document, for the submission's rows.
enum Attachment<'a> {
    None,
    Stored(&'a StoredUpload),
    Failed,
}

struct StoredUpload {
    path: String,
    name: String,
    extension: &'static str,
    sha256: String,
    size: i64,
}

/// `POST /functions/v1/submit-form`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    ip: ClientIp,
    caller: Result<Caller, ApiError>,
    request: Request,
) -> Result<Json<Value>, FnError> {
    let who = signed_in(caller);
    let headers = request.headers();
    // A page on another site may not post a form here (the browser would have had to ask first).
    if !from_the_app(headers) {
        return Err(refuse(StatusCode::FORBIDDEN, "forbidden"));
    }
    let multipart = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|t| t.to_ascii_lowercase().contains("multipart/form-data"));
    let announced = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<usize>().ok());
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| clean(v, USER_AGENT_CHARS));

    // The form's JSON, read within its limits. A form that may be large takes one of its network's shares first,
    // and is taken in no further than its payload until it has been counted.
    let mut share = None;
    let mut form = None;
    let mut allowance = None;
    let raw = if multipart {
        if announced.is_some_and(|n| n > MAX_REQUEST_BYTES) {
            return Err(file_too_large());
        }
        if !announced.is_some_and(|n| n <= SMALL_REQUEST_BYTES) {
            share = Some(
                NetworkShare::take(&state, &ip.bucket)
                    .ok_or_else(|| refuse(StatusCode::TOO_MANY_REQUESTS, "too_many_uploads"))?,
            );
        }
        let (parts, body) = request.into_parts();
        let (body, gate) = gated(body);
        let mut parts = Multipart::from_request(Request::from_parts(parts, body), &state)
            .await
            .map_err(|_| bad_request("bad_form"))?;
        let raw = read_payload(&mut parts, &gate).await?;
        form = Some(parts);
        allowance = Some(gate);
        raw
    } else {
        if announced.is_some_and(|n| n > MAX_PAYLOAD_BYTES) {
            return Err(payload_too_large());
        }
        match receive(request.into_body(), MAX_PAYLOAD_BYTES, SMALL_RECEIVE_LIMIT).await {
            Ok(raw) => raw.to_vec(),
            Err(Unread::TooLarge) => return Err(payload_too_large()),
            Err(Unread::TooSlow) => return Err(too_slow()),
        }
    };
    let body = parse(&raw)?;
    drop(raw);
    // Bots fill hidden fields: pretend success, store nothing.
    if honeypot(&body) {
        return Ok(Json(json!({ "ok": true })));
    }
    let mut sub = check(&body)?;
    drop(body);

    // The document, for a form that takes one: the part right after the payload. Only its name is read yet.
    let mut file_part = None;
    if sub.form.attach != Attach::No
        && let (Some(parts), Some(gate)) = (form.as_mut(), allowance.as_deref())
    {
        file_part = document_part(parts, gate).await?;
    }
    let typed = match &file_part {
        Some(field) => Some(file_type(field.file_name().unwrap_or("")).ok_or_else(|| bad_request("invalid_file"))?),
        None => None,
    };
    if file_part.is_none() && sub.form.attach == Attach::Required {
        return Err(bad_request("file_required"));
    }

    // The organisation, and the count, taking turns with the other forms being checked. A network that has asked
    // too often this minute is refused before it waits for a turn (429), and a network's forms first wait for one
    // of its own few turns, so no one network can keep the turns from everyone else.
    let wider = wider_networks(&ip.bucket);
    if !may_ask(
        &state.form_attempts,
        &ip.bucket,
        wider.as_ref(),
        std::time::Instant::now(),
    ) {
        return Err(refuse(StatusCode::TOO_MANY_REQUESTS, "rate_limited"));
    }
    let turns_of = wider.as_ref().map_or(ip.bucket.as_str(), |[_, at_48]| at_48.as_str());
    let in_flight = NetworkTurn::take(&state.checks_by_network, turns_of).await?;
    let checking = turn(&state.forms_being_checked).await?;
    let tenant = destination(&state, &sub).await?;
    count(&state, &ip.bucket, wider.as_ref(), sub.is("feedback")).await?;
    drop((checking, in_flight));

    // Only now the document itself, refused the moment it is too large. A form that may be large holds one of the
    // forms' own places for documents (never one of storage's) for as long as the document is in memory: while it
    // arrives, while the participant and the article are looked up, and until it and the submission are saved.
    let mut place = None;
    let upload = match (file_part, typed, allowance.as_deref()) {
        (Some(mut field), Some((extension, mimetype)), Some(gate)) => {
            if share.is_some() {
                place = Some(turn(&state.form_documents).await?);
            }
            let name = field
                .file_name()
                .and_then(|n| clean(n, FILE_NAME_CHARS))
                .unwrap_or_default();
            let bytes = read_document(&mut field, gate).await?;
            if bytes.is_empty() {
                None
            } else if !content_matches(extension, &bytes) {
                return Err(bad_request("invalid_file_content"));
            } else {
                Some(Upload {
                    bytes: Bytes::from(bytes),
                    extension,
                    mimetype,
                    name,
                })
            }
        }
        _ => None,
    };
    drop(form);
    if upload.is_none() && sub.form.attach == Attach::Required {
        return Err(bad_request("file_required"));
    }

    let origin = Origin {
        address: (ip.address != UNKNOWN_IP).then(|| ip.address.clone()),
        network: ip.bucket.clone(),
        user_agent,
    };
    // Once it has all arrived, saving is finished whether or not the visitor is still there.
    let task = tokio::spawn(async move {
        let _held = (share, place);
        if sub.is("feedback") {
            save_feedback(&state, &sub, tenant).await?;
            return Ok(json!({ "ok": true }));
        }
        let user = match who {
            Some(who) => live_user(&state, who).await,
            None => None,
        };
        link(&state, &mut sub, tenant, user).await;
        save(&state, sub, tenant, origin, upload).await
    });
    task.await.map_err(server_error)?.map(Json)
}

/// The signed-in user, if their session is live. A check that fails is no user, as before (the submission is
/// received as a public one).
async fn live_user(state: &AppState, who: SignedIn) -> Option<Uuid> {
    match session_live(state, who).await {
        Ok(live) => live.then_some(who.user_id),
        Err(e) => {
            tracing::warn!(error = %e, "submit-form: the session could not be checked; received as a public submission");
            None
        }
    }
}

/// Link the submission to the participant it is about, and keep the article it names only if that is published
/// and public. Each is looked up on its own, before anything is written, and a lookup that fails links nothing and
/// does not stop the submission, as before.
async fn link(state: &AppState, sub: &mut Submission, tenant: Uuid, user: Option<Uuid>) {
    sub.participant = participant(state, sub, tenant, user).await;
    if let Some(slug) = &sub.article
        && !published(state, slug).await
    {
        sub.article = None;
    }
}

/// Feedback, to `feedback_submissions`.
async fn save_feedback(state: &AppState, sub: &Submission, tenant: Uuid) -> Result<(), FnError> {
    let kind = sub
        .field("feedback_type")
        .filter(|t| FEEDBACK_TYPES.contains(t))
        .unwrap_or("feedback");
    let involvement = sub.field("involvement").filter(|i| INVOLVEMENT.contains(i));
    let confidential = sub
        .field("confidential")
        .is_some_and(|c| matches!(c.to_lowercase().as_str(), "true" | "on" | "yes" | "1"));
    let text = sub
        .field("message")
        .or_else(|| sub.field("body"))
        .or_else(|| sub.field("description"))
        .unwrap_or("");
    let mut tx = state.pool.begin().await.map_err(server_error)?;
    as_service(&mut tx).await.map_err(server_error)?;
    sqlx::query(
        "insert into public.feedback_submissions \
           (tenant_id, submission_type, name, email, phone, involvement, is_confidential, body) \
         values ($1, $2::public.feedback_submission_type, $3, $4, $5, $6::public.feedback_involvement, $7, $8)",
    )
    .bind(tenant)
    .bind(kind)
    .bind(sub.field("name"))
    .bind(sub.email.as_deref())
    .bind(sub.field("phone"))
    .bind(involvement)
    .bind(confidential)
    .bind(text)
    .execute(&mut *tx)
    .await
    .map_err(server_error)?;
    tx.commit().await.map_err(server_error)?;
    Ok(())
}

/// Store the document (if any) and the submission's rows, all together, and answer.
async fn save(
    state: &AppState,
    sub: Submission,
    tenant: Uuid,
    origin: Origin,
    upload: Option<Upload>,
) -> Result<Value, FnError> {
    let id = Uuid::new_v4();
    let key = sub
        .idempotency
        .as_deref()
        .map(|k| namespaced_key(k, sub.form.kind, sub.position, &origin.network));
    let deduped = json!({ "ok": true, "deduped": true });
    let mut failed = false;
    if let Some(upload) = upload {
        let folder = if sub.is("ndis_intake") { "ndis-intake" } else { "claims" };
        let file = StoredUpload {
            path: format!("{folder}/{id}/{}.{}", Uuid::new_v4(), upload.extension),
            name: upload.name,
            extension: upload.extension,
            sha256: hex::encode(Sha256::digest(&upload.bytes)),
            size: i64::try_from(upload.bytes.len()).unwrap_or(i64::MAX),
        };
        match storage::store_as_service(state, BUCKET, &file.path, upload.bytes, upload.mimetype, None).await {
            Ok(mut stored) => {
                let written = write(
                    stored.transaction(),
                    &sub,
                    tenant,
                    &origin,
                    id,
                    key.as_deref(),
                    &Attachment::Stored(&file),
                )
                .await?;
                // a repeat: dropping the file rolls its row back and takes its bytes out of the store
                if !written {
                    return Ok(deduped);
                }
                stored.commit().await.map_err(server_error)?;
                return Ok(json!({ "ok": true, "id": id, "attachment": "stored" }));
            }
            Err(e) => {
                // the submission stands without it, and the answer says so
                tracing::error!(error = %e, "submit-form: the document was not stored");
                failed = true;
            }
        }
    }
    // (`write` makes it the service's)
    let mut tx = state.pool.begin().await.map_err(server_error)?;
    let attachment = if failed { Attachment::Failed } else { Attachment::None };
    if !write(&mut tx, &sub, tenant, &origin, id, key.as_deref(), &attachment).await? {
        return Ok(deduped);
    }
    tx.commit().await.map_err(server_error)?;
    Ok(if sub.is("job_application") {
        json!({ "ok": true, "id": id })
    } else {
        json!({ "ok": true, "id": id, "attachment": if failed { "failed" } else { "none" } })
    })
}

/// The participant the submission is about: the signed-in user's own client record; failing that, for a claim
/// form, the participant with the NDIS number it carries. A job application is about no one's care and is linked
/// to no one.
async fn participant(state: &AppState, sub: &Submission, tenant: Uuid, user: Option<Uuid>) -> Option<Uuid> {
    if sub.position.is_some() {
        return None;
    }
    if let Some(user) = user {
        match own_record(state, user, tenant).await {
            Ok(Some(found)) => return Some(found),
            Ok(None) => {}
            Err(e) => tracing::warn!(error = %e, "submit-form: the participant's own record could not be looked up"),
        }
    }
    if LINKED_BY_NDIS.contains(&sub.form.kind)
        && let Some(ndis) = sub.field("ndis_number")
    {
        return by_ndis_number(state, tenant, ndis).await;
    }
    None
}

/// The client record a signed-in user has (a participant's record is usually their provider's, while the
/// submission goes to the platform's; the participant portal and the provider's participant view read the link
/// from there). Only from one organisation: the one the submission goes to, if the user has a record there;
/// otherwise the only organisation that holds their current (`active` or `pending`) records, so a provider they
/// have left (`inactive`) does not see what they send next, and one they moved to does. A user with current
/// records in several other organisations is linked to none, as the edge function linked none, since which
/// provider it is for cannot be told and linking one would show it to that provider. Within the organisation, an
/// active record first, then the oldest; never a deleted one. (A current record in that other organisation comes
/// before a receiving organisation's record that is not current: they moved from the platform's own care.)
async fn own_record(state: &AppState, user: Uuid, tenant: Uuid) -> Result<Option<Uuid>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    as_service(&mut tx).await?;
    let found = sqlx::query_scalar(
        "with mine as (select id, tenant_id, status in ('active', 'pending') as is_current, status, created_at \
                         from public.clients where user_id = $1 and deleted_at is null), \
              one_place as (select id from mine \
                             where is_current and (select count(distinct tenant_id) from mine where is_current) = 1) \
         select id from mine \
          where tenant_id = $2 or id in (select id from one_place) \
          order by (tenant_id = $2 and is_current) desc, (id in (select id from one_place)) desc, \
                   (status = 'active') desc, created_at, id \
          limit 1",
    )
    .bind(user)
    .bind(tenant)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(found)
}

/// The participant with this NDIS number in the organisation, if any. The lookup is recorded in `audit_logs` by
/// the database; it runs in a transaction of its own, so that record stays whatever becomes of the submission (a
/// repeat, a failure), as before. A lookup that fails links nothing and does not stop the submission.
async fn by_ndis_number(state: &AppState, tenant: Uuid, ndis: &str) -> Option<Uuid> {
    let looked_up = async {
        let mut tx = state.pool.begin().await?;
        as_service(&mut tx).await?;
        let found: Option<Uuid> = sqlx::query_scalar("select public.svc_resolve_client_by_ndis($1, $2)")
            .bind(tenant)
            .bind(ndis)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(found)
    };
    match looked_up.await {
        Ok(found) => found,
        Err(e) => {
            tracing::warn!(error = %e, "submit-form: NDIS number lookup failed; the submission is not linked");
            None
        }
    }
}

/// Whether a Knowledge Hub article is published and public. A lookup that fails says no, as before.
async fn published(state: &AppState, slug: &str) -> bool {
    let looked_up = async {
        let mut tx = state.pool.begin().await?;
        as_service(&mut tx).await?;
        let (published,): (bool,) = sqlx::query_as(
            "select exists (select 1 from public.knowledge_articles \
                             where slug = $1 and is_public and is_published and deleted_at is null)",
        )
        .bind(slug)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(published)
    };
    match looked_up.await {
        Ok(published) => published,
        Err(e) => {
            tracing::warn!(error = %e, "submit-form: article attribution lookup failed; not attributed");
            false
        }
    }
}

/// A refusal from `svc_careers_apply`, in the form's words.
fn apply_refusal(e: &sqlx::Error) -> FnError {
    let text = e
        .as_database_error()
        .map(|d| d.message().to_string())
        .unwrap_or_default();
    if text.contains("position_closed") {
        refuse(StatusCode::GONE, "position_closed")
    } else if text.contains("name_required") {
        bad_request("name_and_email_required")
    } else if text.contains("invalid_email") {
        bad_request("invalid_email")
    } else {
        server_error(e)
    }
}

/// The submission's rows, in `tx` (as the service, with the service's time limits, whoever opened it).
/// `false`: it is a repeat of one already received, and nothing was written.
async fn write(
    tx: &mut Transaction<'static, Postgres>,
    sub: &Submission,
    tenant: Uuid,
    origin: &Origin,
    id: Uuid,
    key: Option<&str>,
    attachment: &Attachment<'_>,
) -> Result<bool, FnError> {
    as_service(tx).await.map_err(server_error)?;
    let participant = sub.participant;
    let mut payload = sub.fields.clone();
    let file_key = if sub.is("ndis_intake") {
        "plan_file"
    } else {
        "claim_file"
    };
    if let Attachment::Stored(file) = attachment {
        payload.insert(file_key.into(), Value::String(file.path.clone()));
        payload.insert(format!("{file_key}_name"), Value::String(file.name.clone()));
    }
    let inserted: Option<Uuid> = sqlx::query_scalar(
        "insert into public.form_submissions \
           (id, tenant_id, form_type, participant_id, submitted_by_email, payload, status, idempotency_key, \
            source_article_slug, ip, user_agent) \
         values ($1, $2, $3::public.form_type, $4, $5, $6, 'received', $7, $8, $9::inet, $10) \
         on conflict (idempotency_key) where idempotency_key is not null do nothing \
         returning id",
    )
    .bind(id)
    .bind(tenant)
    .bind(sub.form.kind)
    .bind(participant)
    .bind(sub.email.as_deref())
    .bind(Value::Object(payload))
    .bind(key)
    .bind(sub.article.as_deref())
    .bind(origin.address.as_deref())
    .bind(origin.user_agent.as_deref())
    .fetch_optional(&mut **tx)
    .await
    .map_err(server_error)?;
    if inserted.is_none() {
        return Ok(false);
    }
    let event = |kind: &'static str, actor: &'static str, detail: Value| {
        sqlx::query(
            "insert into public.submission_events (tenant_id, submission_id, event_type, actor, detail) \
             values ($1, $2, $3, $4, $5)",
        )
        .bind(tenant)
        .bind(id)
        .bind(kind)
        .bind(actor)
        .bind(detail)
    };
    event("received", "public", json!({ "form_type": sub.form.kind }))
        .execute(&mut **tx)
        .await
        .map_err(server_error)?;
    if matches!(attachment, Attachment::Failed) {
        event(
            "attachment_failed",
            "system",
            json!({ "reason": "storage_upload_failed" }),
        )
        .execute(&mut **tx)
        .await
        .map_err(server_error)?;
    }

    // A job application: an applicant on the position, in that organisation's recruitment pipeline.
    if let Some(position) = sub.position {
        sqlx::query("select public.svc_careers_apply($1, $2, $3, $4, $5, $6, $7)")
            .bind(position)
            .bind(sub.field("name"))
            .bind(sub.email.as_deref())
            .bind(sub.field("phone"))
            .bind(sub.field("message"))
            .bind(sub.field("resume_link"))
            .bind(id)
            .execute(&mut **tx)
            .await
            .map_err(|e| apply_refusal(&e))?;
    }

    // The document is held for the upload scan by the schema's trigger; this names whose it is.
    if let Attachment::Stored(file) = attachment {
        sqlx::query(
            "insert into public.upload_scans (bucket, path, tenant_id, submission_id, sha256, declared_type, size_bytes) \
             values ($1, $2, $3, $4, $5, $6, $7) \
             on conflict (bucket, path) do update set tenant_id = excluded.tenant_id, \
                submission_id = excluded.submission_id, sha256 = excluded.sha256, \
                declared_type = excluded.declared_type, size_bytes = excluded.size_bytes",
        )
        .bind(BUCKET)
        .bind(&file.path)
        .bind(tenant)
        .bind(id)
        .bind(&file.sha256)
        .bind(file.extension)
        .bind(file.size)
        .execute(&mut **tx)
        .await
        .map_err(server_error)?;
    }

    // A reimbursement: the claim, awaiting a coordinator's approval. No payment is made here.
    if sub.is("reimbursement") {
        let evidence = match attachment {
            Attachment::Stored(file) => Some(file.path.as_str()),
            _ => None,
        };
        sqlx::query(
            "insert into public.reimbursements \
               (tenant_id, participant_id, submission_id, claimable_amount_cents, receipt_number, payment_date, \
                evidence_ref, reason, submitted_by_email, submitted_by_name, status) \
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'submitted')",
        )
        .bind(tenant)
        .bind(participant)
        .bind(id)
        .bind(sub.cents)
        .bind(sub.field("receipt_number").or_else(|| sub.field("receipt")))
        .bind(iso_date(
            sub.field("service_date").or_else(|| sub.field("payment_date")),
        ))
        .bind(evidence)
        .bind(sub.field("description").or_else(|| sub.field("reason")))
        .bind(sub.email.as_deref())
        .bind(sub.field("name"))
        .execute(&mut **tx)
        .await
        .map_err(server_error)?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_network_has_its_own_turns_and_they_go_with_their_last_user() {
        let turns: Arc<NetworkTurns> = Arc::default();
        let held = || turns.lock().unwrap().len();
        let a = NetworkTurn::take(&turns, "n").await.unwrap();
        let b = NetworkTurn::take(&turns, "n").await.unwrap();
        // A third waits for one of the network's two, then is asked to try again.
        let third = NetworkTurn::take(&turns, "n").await.err().unwrap();
        assert_eq!(third.status, StatusCode::SERVICE_UNAVAILABLE);
        // Another network's are its own.
        let c = NetworkTurn::take(&turns, "m").await.unwrap();
        assert_eq!(held(), 2);
        // One that waits gets a turn as soon as one is given back.
        let waiting = tokio::spawn({
            let turns = turns.clone();
            async move { NetworkTurn::take(&turns, "n").await.map(|_| ()) }
        });
        tokio::task::yield_now().await;
        drop(a);
        waiting.await.unwrap().unwrap();
        // Nothing is kept for a network nobody is using, even after a wait in vain.
        drop((b, c));
        assert_eq!(held(), 0);
        let alone = NetworkTurn::take(&turns, "n").await.unwrap();
        let x = NetworkTurn::take(&turns, "n").await.unwrap();
        let gave_up = NetworkTurn::take(&turns, "n").await;
        assert!(gave_up.is_err());
        // ...or after a wait cut short (the visitor went away).
        let cut_short = tokio::spawn({
            let turns = turns.clone();
            async move { NetworkTurn::take(&turns, "n").await.map(|_| ()) }
        });
        tokio::task::yield_now().await;
        assert_eq!(turns.lock().unwrap()["n"].users, 3);
        cut_short.abort();
        assert!(cut_short.await.unwrap_err().is_cancelled());
        drop((alone, x));
        assert_eq!(held(), 0);
    }

    #[test]
    fn a_network_uses_only_its_own_share_of_its_56_and_48() {
        let attempts = RateLimiter::default();
        let now = std::time::Instant::now();
        let network = |n: u16| format!("2001:db8:a:{n:x}::/64");
        let ask = |n: u16| may_ask(&attempts, &network(n), wider_networks(&network(n)).as_ref(), now);
        let allowed = |n: u16, times: usize| (0..times).filter(|_| ask(n)).count();
        // One network asking 200 times a minute uses only its own 30 of its /56's 60...
        assert_eq!(allowed(0x0001, 200), 30);
        // ...so another of the same /56 still has the other 30; then the /56 is full, and a third network of it
        // is refused without being entered (its own 30 are untouched).
        assert_eq!(allowed(0x0002, 40), 30);
        assert!(!ask(0x0003));
        let (within, left) = attempts.hit(network(0x0003), CHECKS_PER_NETWORK_A_MINUTE, now);
        assert_eq!((within, left), (true, CHECKS_PER_NETWORK_A_MINUTE - 1));
        // Four /56s fill the /48's 240; a network in a fifth is refused, entering neither itself nor its /56.
        for household in 1..4u16 {
            for n in 0..2u16 {
                assert_eq!(allowed((household << 8) | n, 30), 30);
            }
        }
        assert!(!ask(0x0400));
        let [at_56, _] = wider_networks(&network(0x0400)).unwrap();
        assert_eq!(
            attempts.hit(at_56, CHECKS_PER_56_A_MINUTE, now).1,
            CHECKS_PER_56_A_MINUTE - 1
        );
        // An IPv4 address has its own 30.
        assert_eq!(
            (0..40).filter(|_| may_ask(&attempts, "203.0.113.7", None, now)).count(),
            30
        );
    }

    #[test]
    fn an_ipv6_network_is_also_limited_by_its_56_and_48() {
        assert_eq!(
            wider_networks("2001:db8:a:b::/64").unwrap(),
            ["2001:db8:a:0::/56", "2001:db8:a::/48"]
        );
        assert_eq!(
            wider_networks("2001:db8:a:1ff::/64").unwrap(),
            ["2001:db8:a:100::/56", "2001:db8:a::/48"]
        );
        assert_eq!(
            wider_networks("2001:db8:a:ffff::/64").unwrap()[0],
            "2001:db8:a:ff00::/56"
        );
        assert_eq!(wider_networks("0:0:0:0::/64").unwrap(), ["0:0:0:0::/56", "0:0:0::/48"]);
        assert_eq!(wider_networks("2001:db8:a:zz::/64"), None);
        // as `net` writes them, zero groups and all
        let of = |address: &str| {
            wider_networks(&crate::net::bucket(
                address.parse::<std::net::IpAddr>().unwrap().to_canonical(),
            ))
        };
        assert_eq!(of("2001:db8::1").unwrap(), ["2001:db8:0:0::/56", "2001:db8:0::/48"]);
        assert_eq!(
            of("2001:DB8:A:1FF:0:0:0:1").unwrap(),
            ["2001:db8:a:100::/56", "2001:db8:a::/48"]
        );
        assert_eq!(of("::ffff:203.0.113.7"), None);
        assert_eq!(of("203.0.113.7"), None);
        assert_eq!(wider_networks("203.0.113.7"), None);
        assert_eq!(wider_networks(UNKNOWN_IP), None);
    }

    fn body(v: Value) -> Map<String, Value> {
        let Value::Object(m) = v else { unreachable!() };
        m
    }

    fn error_of(v: Value) -> String {
        let e = check(&body(v)).err().expect("refused");
        format!("{e:?}")
    }

    #[test]
    fn only_the_fields_a_form_sends_are_kept_trimmed_and_cut() {
        let sub = check(&body(json!({
            "formType": "enquiry",
            "fields": {
                "name": "  Ada ", "email": "Ada@Example.COM", "message": "m".repeat(6000), "phone": 61400111222u64,
                "resume_link": "r".repeat(1500), "claim_file": "claims/x/y.pdf", "plan_file": "x", "evil": "kept?",
                "applying_for": ["a", "list"], "nul": "a\0b",
            },
        })))
        .unwrap();
        let keys: Vec<&str> = sub.fields.keys().map(String::as_str).collect();
        assert_eq!(keys.len(), 5, "{keys:?}");
        assert_eq!(sub.field("name"), Some("Ada"));
        assert_eq!(sub.field("message").unwrap().chars().count(), LONG_TEXT);
        assert_eq!(sub.field("resume_link").unwrap().chars().count(), SHORT_TEXT);
        assert_eq!(sub.field("phone"), Some("61400111222"));
        assert_eq!(sub.email.as_deref(), Some("ada@example.com"));
        assert_eq!(
            sub.field("email"),
            Some("Ada@Example.COM"),
            "stored as typed, as before"
        );
        for dropped in ["claim_file", "plan_file", "evil", "applying_for", "nul"] {
            assert!(sub.field(dropped).is_none(), "{dropped}");
        }
        let sub = check(&body(
            json!({ "formType": "whistleblower", "fields": { "disclosure": " a\0b " } }),
        ))
        .unwrap();
        assert_eq!(sub.field("disclosure"), Some("ab"));
    }

    #[test]
    fn each_check_has_its_refusal() {
        for (v, code) in [
            (json!({}), "invalid_form_type"),
            (
                json!({ "formType": "Enquiry", "fields": { "message": "m" } }),
                "invalid_form_type",
            ),
            (
                json!({ "formType": "other", "fields": { "message": "m" } }),
                "invalid_form_type",
            ),
            (
                json!({ "formType": "enquiry", "fields": { "name": "n" } }),
                "empty_submission",
            ),
            (
                json!({ "formType": "enquiry", "fields": { "message": "  " } }),
                "empty_submission",
            ),
            (
                json!({ "formType": "enquiry", "fields": "message" }),
                "empty_submission",
            ),
            (
                json!({ "formType": "ndis_intake", "fields": { "first_name": "A", "message": "m" } }),
                "empty_submission",
            ),
            (
                json!({ "formType": "enquiry", "fields": { "message": "m", "email": "a@b" } }),
                "invalid_email",
            ),
            (
                json!({ "formType": "job_application", "fields": { "message": "m", "name": "Al", "email": "a@b.co", "position_id": "nope" } }),
                "invalid_position",
            ),
            (
                json!({ "formType": "job_application", "fields": { "message": "m", "name": "Al", "position_id": Uuid::new_v4() } }),
                "name_and_email_required",
            ),
            (
                json!({ "formType": "job_application", "fields": { "message": "m", "name": "A", "email": "a@b.co", "position_id": Uuid::new_v4() } }),
                "name_and_email_required",
            ),
            (
                json!({ "formType": "reimbursement", "fields": { "description": "d", "amount": "9".repeat(20) } }),
                "invalid_amount",
            ),
        ] {
            let got = error_of(v.clone());
            assert!(got.contains(&format!("\"{code}\"")), "{v}: {got}");
        }
        // what the privacy complaints page sends is substance; an NDIS intake's is its name and phone
        assert!(
            check(&body(
                json!({ "formType": "privacy_complaint", "fields": { "what_happened": "w" } })
            ))
            .is_ok()
        );
        assert!(
            check(&body(
                json!({ "formType": "ndis_intake", "fields": { "first_name": "A", "phone": "0400" } })
            ))
            .is_ok()
        );
    }

    #[test]
    fn the_body_is_measured_in_the_browser_s_characters() {
        assert!(parse(b"").unwrap().is_empty());
        let ok = format!("{{\"a\":\"{}\"}}", "é".repeat(MAX_PAYLOAD_UNITS - 8));
        assert!(ok.len() > MAX_PAYLOAD_UNITS, "more bytes than characters");
        assert!(parse(ok.as_bytes()).is_ok());
        let long = format!("{{\"a\":\"{}\"}}", "x".repeat(MAX_PAYLOAD_UNITS));
        assert!(format!("{:?}", parse(long.as_bytes()).unwrap_err()).contains("payload_too_large"));
        for bad in [&b"{"[..], b"null", b"[]", b"\"x\"", b"  "] {
            assert!(format!("{:?}", parse(bad).unwrap_err()).contains("bad_json"), "{bad:?}");
        }
    }

    #[test]
    fn the_honeypot_is_anything_filled_in() {
        for (hp, caught) in [
            (json!(null), false),
            (json!(""), false),
            (json!("  "), false),
            (json!("http://spam"), true),
            (json!(0), true),
            (json!(false), true),
            (json!([]), false),
            (json!({}), true),
        ] {
            assert_eq!(honeypot(&body(json!({ "hp": hp }))), caught, "{hp}");
        }
        assert!(!honeypot(&Map::new()));
    }

    #[test]
    fn an_amount_is_read_as_the_edge_function_read_it() {
        for (text, want) in [
            (None, Some(0)),
            (Some(""), Some(0)),
            (Some("abc"), Some(0)),
            (Some("."), Some(0)),
            (Some("$1,234.50"), Some(123_450)),
            (Some("1.2.3"), Some(120)),
            (Some(".5"), Some(50)),
            (Some("12."), Some(1200)),
            // as the browser's arithmetic has it: 1.005 * 100 is 100.49999999999999, 10.005 * 100 is 1000.5000000000001
            (Some("1.005"), Some(100)),
            (Some("10.005"), Some(1001)),
            (Some("0.125"), Some(13)),
            (Some("10000000000000"), Some(1_000_000_000_000_000)),
            (Some("10000000000001"), None),
            (Some("99999999999999999999"), None),
        ] {
            assert_eq!(cents(text), want, "{text:?}");
        }
    }

    #[test]
    fn only_a_real_date_is_a_date() {
        assert_eq!(
            iso_date(Some("2026-02-28")),
            chrono::NaiveDate::from_ymd_opt(2026, 2, 28)
        );
        for bad in [
            "2026-02-30",
            "2026-2-28",
            "28/02/2026",
            "0000-01-01",
            "2026-02-28T00:00",
            "",
        ] {
            assert_eq!(iso_date(Some(bad)), None, "{bad}");
        }
        assert_eq!(iso_date(None), None);
    }

    #[test]
    fn a_repeat_is_recognised_only_from_the_same_network_and_form() {
        let key = "4f6d1c1e-0000-4000-8000-000000000001";
        let first = namespaced_key(key, "enquiry", None, "203.0.113.9");
        assert_eq!(first, namespaced_key(key, "enquiry", None, "203.0.113.9"));
        assert!(first.starts_with("sf1:") && !first.contains(key));
        assert_ne!(first, namespaced_key(key, "enquiry", None, "203.0.113.10"));
        assert_ne!(first, namespaced_key(key, "incident", None, "203.0.113.9"));
        let position = Some(Uuid::new_v4());
        assert_ne!(
            namespaced_key(key, "job_application", position, "n"),
            namespaced_key(key, "job_application", Some(Uuid::new_v4()), "n")
        );
        // the parts cannot run into each other
        assert_ne!(namespaced_key("b", "a", None, "n"), namespaced_key("", "a", None, "nb"));
    }

    /// A ZIP holding these names (stored, no compression).
    fn zip(names: &[&str]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut directory = Vec::new();
        for name in names {
            let offset = out.len() as u32;
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&[20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            out.extend_from_slice(&[0; 12]);
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&[0, 0]);
            out.extend_from_slice(name.as_bytes());
            directory.extend_from_slice(b"PK\x01\x02");
            directory.extend_from_slice(&[20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            directory.extend_from_slice(&[0; 12]);
            directory.extend_from_slice(&(name.len() as u16).to_le_bytes());
            directory.extend_from_slice(&[0; 12]);
            directory.extend_from_slice(&offset.to_le_bytes());
            directory.extend_from_slice(name.as_bytes());
        }
        let at = out.len() as u32;
        out.extend_from_slice(&directory);
        out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
        out.extend_from_slice(&(names.len() as u16).to_le_bytes());
        out.extend_from_slice(&(names.len() as u16).to_le_bytes());
        out.extend_from_slice(&(directory.len() as u32).to_le_bytes());
        out.extend_from_slice(&at.to_le_bytes());
        out.extend_from_slice(&[0, 0]);
        out
    }

    #[test]
    fn a_document_s_bytes_must_be_what_its_name_says() {
        assert_eq!(file_type("Plan.PDF"), Some(("pdf", "application/pdf")));
        assert_eq!(file_type("a.tar.docx").map(|t| t.0), Some("docx"));
        for bad in ["plan", "plan.", "plan.exe", "plan.pdf.exe", "plan.svg", "plan.html"] {
            assert_eq!(file_type(bad), None, "{bad}");
        }
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0];
        assert!(content_matches("pdf", b"%PDF-1.7"));
        assert!(content_matches("jpg", &[0xff, 0xd8, 0xff, 0xe0]) && content_matches("jpeg", &[0xff, 0xd8, 0xff]));
        assert!(content_matches("png", &png));
        assert!(!content_matches("png", &png[..4]), "the whole signature");
        assert!(content_matches("webp", b"RIFF\0\0\0\0WEBPVP8 "));
        assert!(!content_matches("webp", b"RIFF\0\0\0\0WAVE"));
        assert!(content_matches(
            "doc",
            &[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]
        ));
        assert!(!content_matches("doc", &[0xd0, 0xcf, 0x11, 0xe0]));
        assert!(!content_matches("pdf", &png));
        assert!(content_matches(
            "docx",
            &zip(&["[Content_Types].xml", "_rels/.rels", "word/document.xml"])
        ));
        assert!(
            !content_matches("docx", &zip(&["[Content_Types].xml", "xl/workbook.xml"])),
            "a spreadsheet"
        );
        assert!(!content_matches("docx", &zip(&[])), "an empty archive");
        assert!(!content_matches("docx", b"PK\x05\x06"));
        let mut cut = zip(&["word/document.xml"]);
        cut.truncate(cut.len() - 3);
        assert!(!content_matches("docx", &cut));
        assert!(!content_matches("docx", b"%PDF-1.7"));
    }

    /// A body that sends `prefix`, then nothing more, ever.
    fn stalled(prefix: &'static [u8]) -> Body {
        use futures_util::StreamExt;
        let stream = futures_util::stream::iter([Ok::<_, std::io::Error>(Bytes::from_static(prefix))])
            .chain(futures_util::stream::pending());
        Body::from_stream(stream)
    }

    /// A form with the boundary `b`, behind its allowance.
    async fn form_of(body: Body) -> (Multipart, Arc<Allowance>) {
        let (body, allowance) = gated(body);
        let request = Request::builder()
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=b")
            .body(body)
            .unwrap();
        (Multipart::from_request(request, &()).await.unwrap(), allowance)
    }

    fn refusal<T>(r: Result<T, FnError>) -> String {
        format!("{:?}", r.err().expect("refused"))
    }

    /// Whether `elapsed` is `limit`, as a paused clock measures it.
    fn took(elapsed: Duration, limit: Duration) -> bool {
        elapsed >= limit && elapsed < limit + Duration::from_secs(1)
    }

    /// The payload, and the start of the part after it.
    const PAYLOAD: &[u8] = b"--b\r\nContent-Disposition: form-data; name=\"payload\"\r\n\r\n{}\r\n--b\r\n";

    #[tokio::test(start_paused = true)]
    async fn a_form_that_stops_arriving_is_refused_when_its_time_is_up() {
        // the payload stops part way: 10 seconds
        let (mut form, allowance) = form_of(stalled(
            b"--b\r\nContent-Disposition: form-data; name=\"payload\"\r\n\r\n{\"formType\"",
        ))
        .await;
        let start = tokio::time::Instant::now();
        let e = refusal(read_payload(&mut form, &allowance).await);
        assert!(e.contains("too_slow") && e.contains("408"), "{e}");
        assert!(took(start.elapsed(), SMALL_RECEIVE_LIMIT), "{:?}", start.elapsed());

        // the payload, and then nothing: the document's part is waited for as long
        let (mut form, allowance) = form_of(stalled(PAYLOAD)).await;
        assert_eq!(read_payload(&mut form, &allowance).await.unwrap(), b"{}");
        let start = tokio::time::Instant::now();
        let e = refusal(document_part(&mut form, &allowance).await);
        assert!(e.contains("too_slow"), "{e}");
        assert!(took(start.elapsed(), SMALL_RECEIVE_LIMIT), "{:?}", start.elapsed());

        // a document that stops arriving: as long as an upload may take
        const STARTED: &[u8] = b"--b\r\nContent-Disposition: form-data; name=\"payload\"\r\n\r\n{}\r\n\
            --b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.pdf\"\r\n\r\n%PDF-1.7 ";
        let (mut form, allowance) = form_of(stalled(STARTED)).await;
        read_payload(&mut form, &allowance).await.unwrap();
        let mut field = document_part(&mut form, &allowance)
            .await
            .unwrap()
            .expect("the document's part");
        let start = tokio::time::Instant::now();
        let e = refusal(read_document(&mut field, &allowance).await);
        assert!(e.contains("too_slow"), "{e}");
        assert!(took(start.elapsed(), storage::RECEIVE_LIMIT), "{:?}", start.elapsed());
    }

    /// A body of 64 KB chunks without end, all there at once, counting the bytes taken from it.
    fn flood() -> (Body, Arc<AtomicUsize>) {
        use futures_util::StreamExt;
        let taken = Arc::new(AtomicUsize::new(0));
        let counter = taken.clone();
        let stream = futures_util::stream::repeat(Bytes::from(vec![b'x'; 64 * 1024])).map(move |chunk| {
            counter.fetch_add(chunk.len(), Ordering::SeqCst);
            Ok::<_, std::io::Error>(chunk)
        });
        (Body::from_stream(stream), taken)
    }

    #[tokio::test(start_paused = true)]
    async fn a_form_is_taken_in_no_further_than_its_payload_until_it_is_let_in() {
        use futures_util::StreamExt;
        let chunk = 64 * 1024;
        let (body, taken) = flood();
        let (body, allowance) = gated(body);
        let mut data = body.into_data_stream();
        let mut read = 0;
        while let Ok(next) = tokio::time::timeout(Duration::from_secs(1), data.next()).await {
            read += next.expect("more").expect("a chunk").len();
        }
        // it waits there, reading nothing more from the sender
        assert!(
            (BEFORE_COUNT_BYTES..BEFORE_COUNT_BYTES + chunk).contains(&read),
            "{read}"
        );
        assert_eq!(taken.load(Ordering::SeqCst), read);

        // A reader waiting at the gate goes on once it is opened, to the request's limit and no further.
        let reader = tokio::spawn(async move {
            let mut read = read;
            // (stops well past the limit if nothing stops it there)
            while read <= 2 * MAX_REQUEST_BYTES {
                match data.next().await {
                    Some(Ok(c)) => read += c.len(),
                    Some(Err(_)) => break,
                    None => panic!("an endless body ended"),
                }
            }
            read
        });
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert!(!reader.is_finished(), "still waiting at the gate");
        assert!(!allowance.overflowed());
        allowance.open();
        let read = reader.await.unwrap();
        assert!(allowance.overflowed());
        assert!(read <= MAX_REQUEST_BYTES && read + chunk > MAX_REQUEST_BYTES, "{read}");
        assert!(taken.load(Ordering::SeqCst) <= MAX_REQUEST_BYTES + chunk);
    }

    #[test]
    fn a_form_comes_from_the_app_when_it_carries_one_of_the_app_s_headers() {
        let with = |name: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(name, "x".parse().unwrap());
            from_the_app(&headers)
        };
        assert!(with("apikey") && with("authorization") && with("x-client-info"));
        assert!(!with("content-type") && !with("origin") && !from_the_app(&HeaderMap::new()));
    }

    #[test]
    fn every_form_type_the_app_sends_is_known_once() {
        for kind in [
            "enquiry",
            "reimbursement",
            "provider_invoice",
            "provider_registration",
            "feedback",
            "privacy_complaint",
            "incident",
            "plan_review",
            "whistleblower",
            "participant_referral",
            "ndis_intake",
            "job_application",
        ] {
            assert_eq!(FORMS.iter().filter(|f| f.kind == kind).count(), 1, "{kind}");
        }
        for form in &FORMS {
            assert!(!form.fields.contains(&"claim_file") && !form.fields.contains(&"plan_file"));
            let takes = matches!(
                form.kind,
                "ndis_intake" | "reimbursement" | "provider_invoice" | "plan_review"
            );
            assert_eq!(form.attach != Attach::No, takes, "{}", form.kind);
        }
    }
}
