//! `submit-super-batch`: records a superannuation clearing-house batch for one of the organisation's approved pay
//! runs, from the Finance and Payroll pages.
//!
//! Ported from `supabase/functions/submit-super-batch`. Same request (`{ provider, payrollRunId, records,
//! idempotency_key? }`; a `tenantId` in it is ignored, the organisation is the caller's own) and answers
//! (`{ batchId, providerReference, status, errors, replayed }`, refusals `{ error, detail? }`; an organisation that may not
//! use payroll now gets `{ error: "module_not_enabled", module: "payroll", detail }`, as the edge function's
//! `{ error, module }`). As before nothing is
//! lodged with a fund (the Beam clearing house is not built): the batch is recorded as `manual_pending` with a
//! `MANUAL-<milliseconds>` reference, once per pay run and provider (a repeat answers the same batch, `replayed`).
//!
//! Different from the edge function, on purpose:
//!
//! - It runs as the caller, so the schema's own rules on `super_batches` apply: managers and administrators only
//!   (`is_tenant_staff`, the restrictive `staff_write_*` policies), and never an auditor. The edge function wrote
//!   with the service key, so any member of the organisation who was not an auditor could record a batch. Both
//!   refusals are said plainly (403 `auditor_read_only` as before, 403 `forbidden`), before the request is read,
//!   in a transaction that is closed before the read (nothing is held while the request arrives, which must be
//!   within 30 seconds: 408 `too_slow`); the caller is checked again where the batch is written.
//! - The pay run must be approved (or processed or paid): a draft run is refused (409 `payroll_run_not_approved`).
//!   A batch on a draft run made `discard_payroll_run_draft` refuse with `super_already_batched`, so anyone could
//!   stop a draft from being discarded. The screen only offers approved, processed and paid runs.
//! - A batch holds the run's super records that are not yet lodged: not in a batch and not paid, the records
//!   `correct_payroll_entry` still changes. Its total and employee count are those
//!   records (`super_records`, each amount to the cent, as the edge function rounded them), not the figures in the
//!   request, and they are linked to it (`batch_id`) in the same transaction (the screen still links the run's
//!   records itself afterwards: a replay names the same batch). A run whose records are all lodged already is 409
//!   `super_already_batched` (the edge function recorded a second batch for the other provider or another key,
//!   with the same total, and the screen then moved every record to it, so the run's super was counted twice and
//!   the first batch kept none of its records). So is a run any of whose records is already in a batch, even if a
//!   record was added to it later (`correct_payroll_entry` adds one for an entry that had none): the screen links
//!   every one of the run's records to the batch it has just recorded, which would take the earlier batch's
//!   records from it. Batching such a late record needs the screen to link only the batch's own records.
//! - The pay run is locked while the batch is recorded: a correction of one of its entries under way
//!   (`correct_payroll_entry`, which locks the run) is waited for and its new amount counted, or comes after and
//!   finds the record batched, and two batches for one run are made one after the other.
//! - `provider` is `beam` (the default) or `manual`, the two the screen offers (400 `invalid_provider`); the edge
//!   function stored any text. A caller's own `idempotency_key` is at most 200 characters with no NUL (400
//!   `invalid_idempotency_key`), and one already used for another pay run is refused (409
//!   `idempotency_key_reused`) instead of answering that run's batch. The default key is `<run>:<provider>` with
//!   the run id written as the app writes it, however the request wrote it.
//! - A record's `superAmount` in the request may be 0 (a worker with no super for the period has a record of 0,
//!   and the edge function's `> 0` rule stopped the whole run from being batched); a negative one is still 400.
//! - A run with no super records is 409 `no_super_records` (the screen checks this first).
//! - A session that has ended is refused like no session; a pay run id that is not a UUID is 404 (was 500).
//! - The request may be at most 3 MB (413 `payload_too_large`), and is read without building what is not used:
//!   the records are checked one at a time as they are read and none is kept, and every field but the four read
//!   is skipped. So a request costs no more memory than its own size.

use super::{FnError, Unread, receive};
use crate::{AppState, auth::Caller, db, error::ApiError};
use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use serde::Deserialize;
use serde::de::{self, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use std::borrow::Cow;
use std::marker::PhantomData;
use std::time::Duration;
use uuid::Uuid;

const PROVIDERS: [&str; 2] = ["beam", "manual"];
const MAX_RECORDS: usize = 5000;
/// The largest request read. The screen sends each record with nine fields, two of them ids: about 300 to 350
/// bytes, so 5,000 records take about 1.5 to 1.8 MB; this leaves room for long names.
const MAX_BODY_BYTES: usize = 3 * 1024 * 1024;
/// How long the request may take to arrive.
const RECEIVE_LIMIT: Duration = Duration::from_secs(30);
const MAX_KEY_CHARS: usize = 200;
/// The pay run statuses a batch may be made for: approved and after.
const BATCHABLE: [&str; 3] = ["approved", "processed", "paid"];

fn refuse(status: StatusCode, error: &str) -> FnError {
    FnError::new(status, error, None)
}

fn internal(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "submit-super-batch failed on a database error");
    refuse(StatusCode::INTERNAL_SERVER_ERROR, "internal_error")
}

fn length(s: &str) -> usize {
    // as JavaScript counts a string's length
    s.encode_utf16().count()
}

// ---- reading the request ---------------------------------------------------------------------------------------
//
// The request is read as the edge function read it, without building what it does not use: the three other fields
// are kept only if they are text, every other field is skipped as it is read, and the records are checked one at a
// time as they are read, keeping none of them. (Built as JSON values, a request of 3 MB of list takes about 100 MB at
// once; many at a time, gigabytes.) A field written twice counts as JSON.parse counts it: the last one.

/// A value as this function looks at one: text (borrowed from the request where it can be), a number, or anything
/// else (a list or an object is skipped as it is read, never built).
enum Plain<'a> {
    Text(Cow<'a, str>),
    Number(f64),
    Other,
}

impl Plain<'_> {
    /// The text, if it is text (`typeof x === "string"`).
    fn text(self) -> Option<String> {
        match self {
            Plain::Text(text) => Some(text.into_owned()),
            _ => None,
        }
    }

    /// The edge function's check of a record's text field: text of 1 to 255 characters (as JavaScript counts them).
    fn is_record_text(&self) -> bool {
        matches!(self, Plain::Text(text) if (1..256).contains(&length(text)))
    }

    /// The edge function's `Number(x)` of what the screen sends as an amount: a number, or a numeric string.
    fn amount(&self) -> Option<f64> {
        match self {
            Plain::Number(n) => Some(*n),
            Plain::Text(text) if !text.trim().is_empty() => text.trim().parse().ok(),
            _ => None,
        }
    }
}

impl<'de: 'a, 'a> Deserialize<'de> for Plain<'a> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct PlainVisitor<'a>(PhantomData<&'a ()>);
        impl<'de: 'a, 'a> Visitor<'de> for PlainVisitor<'a> {
            type Value = Plain<'a>;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_borrowed_str<E: de::Error>(self, v: &'de str) -> Result<Plain<'a>, E> {
                Ok(Plain::Text(Cow::Borrowed(v)))
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Plain<'a>, E> {
                Ok(Plain::Text(Cow::Owned(v.to_owned())))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Plain<'a>, E> {
                Ok(Plain::Text(Cow::Owned(v)))
            }
            // as `Number::as_f64` reads them
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Plain<'a>, E> {
                Ok(Plain::Number(v as f64))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Plain<'a>, E> {
                Ok(Plain::Number(v as f64))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Plain<'a>, E> {
                Ok(Plain::Number(v))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Plain<'a>, E> {
                Ok(Plain::Other)
            }
            fn visit_unit<E: de::Error>(self) -> Result<Plain<'a>, E> {
                Ok(Plain::Other)
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Plain<'a>, A::Error> {
                while items.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Plain::Other)
            }
            fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Plain<'a>, A::Error> {
                while entries.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Plain::Other)
            }
        }
        deserializer.deserialize_any(PlainVisitor(PhantomData))
    }
}

/// A key of the request or of a record, matched however it is written (with a character as a JSON escape, too).
struct Key(Option<&'static str>);

const KEYS: [&str; 8] = [
    "provider",
    "payrollRunId",
    "records",
    "idempotency_key",
    "id",
    "employeeId",
    "employeeName",
    "superAmount",
];

impl<'de> Deserialize<'de> for Key {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct KeyVisitor;
        impl Visitor<'_> for KeyVisitor {
            type Value = Key;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a key")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Key, E> {
                Ok(Key(KEYS.iter().find(|k| **k == v).copied()))
            }
        }
        deserializer.deserialize_str(KeyVisitor)
    }
}

/// One element of `records`, checked as the edge function checked it: the first fault of the record, in the edge
/// function's order, with the record's place in the list still to be added.
struct Record(Result<(), RecordFault>);

#[derive(Debug, Clone, Copy, PartialEq)]
enum RecordFault {
    NotAnObject,
    Invalid(&'static str),
    AmountOutOfRange,
}

impl RecordFault {
    fn message(self, i: usize) -> String {
        match self {
            RecordFault::NotAnObject => format!("records[{i}] not an object"),
            RecordFault::Invalid(field) => format!("records[{i}].{field} invalid"),
            RecordFault::AmountOutOfRange => format!("records[{i}].superAmount out of range"),
        }
    }
}

impl<'de> Deserialize<'de> for Record {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct RecordVisitor;
        impl<'de> Visitor<'de> for RecordVisitor {
            type Value = Record;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Record, A::Error> {
                let (mut id, mut employee_id, mut employee_name, mut amount) = (false, false, false, None);
                while let Some(Key(key)) = entries.next_key()? {
                    match key {
                        Some("id") => id = entries.next_value::<Plain>()?.is_record_text(),
                        Some("employeeId") => employee_id = entries.next_value::<Plain>()?.is_record_text(),
                        Some("employeeName") => employee_name = entries.next_value::<Plain>()?.is_record_text(),
                        Some("superAmount") => amount = entries.next_value::<Plain>()?.amount(),
                        _ => {
                            entries.next_value::<IgnoredAny>()?;
                        }
                    }
                }
                let checked = [("id", id), ("employeeId", employee_id), ("employeeName", employee_name)];
                if let Some((field, _)) = checked.into_iter().find(|(_, ok)| !ok) {
                    return Ok(Record(Err(RecordFault::Invalid(field))));
                }
                if !amount.is_some_and(|a: f64| a.is_finite() && (0.0..=1_000_000.0).contains(&a)) {
                    return Ok(Record(Err(RecordFault::AmountOutOfRange)));
                }
                Ok(Record(Ok(())))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Record, A::Error> {
                while items.next_element::<IgnoredAny>()?.is_some() {}
                Ok(Record(Err(RecordFault::NotAnObject)))
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Record, E> {
                Ok(Record(Err(RecordFault::NotAnObject)))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Record, E> {
                Ok(Record(Err(RecordFault::NotAnObject)))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Record, E> {
                Ok(Record(Err(RecordFault::NotAnObject)))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Record, E> {
                Ok(Record(Err(RecordFault::NotAnObject)))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Record, E> {
                Ok(Record(Err(RecordFault::NotAnObject)))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Record, E> {
                Ok(Record(Err(RecordFault::NotAnObject)))
            }
        }
        deserializer.deserialize_any(RecordVisitor)
    }
}

/// What `records` held: not a list, or how many elements and the first record's fault. Records past
/// `MAX_RECORDS` are only counted (the edge function refused the list for its length before it looked at any
/// record).
#[derive(Debug, Default, PartialEq)]
enum Records {
    #[default]
    NotAList,
    Read {
        count: usize,
        first_fault: Option<(usize, RecordFault)>,
    },
}

impl<'de> Deserialize<'de> for Records {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct RecordsVisitor;
        impl<'de> Visitor<'de> for RecordsVisitor {
            type Value = Records;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<Records, A::Error> {
                let (mut count, mut first_fault) = (0, None);
                loop {
                    if count < MAX_RECORDS {
                        let Some(Record(checked)) = items.next_element::<Record>()? else {
                            break;
                        };
                        if let (Err(fault), None) = (checked, first_fault) {
                            first_fault = Some((count, fault));
                        }
                    } else if items.next_element::<IgnoredAny>()?.is_none() {
                        break;
                    }
                    count += 1;
                }
                Ok(Records::Read { count, first_fault })
            }
            fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Records, A::Error> {
                while entries.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(Records::NotAList)
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Records, E> {
                Ok(Records::NotAList)
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Records, E> {
                Ok(Records::NotAList)
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Records, E> {
                Ok(Records::NotAList)
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Records, E> {
                Ok(Records::NotAList)
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Records, E> {
                Ok(Records::NotAList)
            }
            fn visit_unit<E: de::Error>(self) -> Result<Records, E> {
                Ok(Records::NotAList)
            }
        }
        deserializer.deserialize_any(RecordsVisitor)
    }
}

impl Records {
    /// The edge function's check of the records, with its messages; an amount may be 0. The number of records.
    fn check(&self) -> Result<usize, String> {
        match *self {
            Records::NotAList => Err("records must be an array".into()),
            Records::Read { count: 0, .. } => Err("records is empty".into()),
            Records::Read { count, .. } if count > MAX_RECORDS => {
                Err(format!("records exceeds maximum batch size of {MAX_RECORDS}"))
            }
            Records::Read {
                first_fault: Some((i, fault)),
                ..
            } => Err(fault.message(i)),
            Records::Read { count, .. } => Ok(count),
        }
    }
}

/// The request, as far as it is read. Not a JSON object: an error here (`invalid_json`, as before).
#[derive(Default)]
struct Ask {
    provider: Option<String>,
    payroll_run_id: Option<String>,
    records: Records,
    idempotency_key: Option<String>,
}

impl<'de> Deserialize<'de> for Ask {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct AskVisitor;
        impl<'de> Visitor<'de> for AskVisitor {
            type Value = Ask;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Ask, A::Error> {
                let mut ask = Ask::default();
                while let Some(Key(key)) = entries.next_key()? {
                    match key {
                        Some("provider") => ask.provider = entries.next_value::<Plain>()?.text(),
                        Some("payrollRunId") => ask.payroll_run_id = entries.next_value::<Plain>()?.text(),
                        Some("records") => ask.records = entries.next_value()?,
                        Some("idempotency_key") => ask.idempotency_key = entries.next_value::<Plain>()?.text(),
                        _ => {
                            entries.next_value::<IgnoredAny>()?;
                        }
                    }
                }
                Ok(ask)
            }
        }
        deserializer.deserialize_map(AskVisitor)
    }
}

/// A batch already recorded: its id, pay run, reference and status.
type Batch = (Uuid, Option<Uuid>, Option<String>, String);

async fn recorded(tx: &mut Transaction<'_, Postgres>, tenant: Uuid, key: &str) -> Result<Option<Batch>, sqlx::Error> {
    sqlx::query_as(
        "select id, payroll_run_id, provider_reference_id, status from public.super_batches \
          where tenant_id = $1 and idempotency_key = $2",
    )
    .bind(tenant)
    .bind(key)
    .fetch_optional(&mut **tx)
    .await
}

/// The answer for a request whose key was already used: that batch, if it is for the same pay run.
fn replay(batch: Batch, run: Option<Uuid>) -> Result<Json<Value>, FnError> {
    let (id, batch_run, reference, status) = batch;
    if batch_run.is_none() || batch_run != run {
        return Err(FnError::new(
            StatusCode::CONFLICT,
            "idempotency_key_reused",
            Some("That idempotency key was used for another pay run."),
        ));
    }
    Ok(batch_answer(id, reference, status, true))
}

fn batch_answer(id: Uuid, reference: Option<String>, status: String, replayed: bool) -> Json<Value> {
    Json(json!({
        "batchId": id,
        "providerReference": reference,
        "status": status,
        "errors": [],
        "replayed": replayed,
    }))
}

/// A transaction as the caller, and the caller's organisation, if the caller is one of its managers or
/// administrators and not an auditor, and the organisation may use payroll now (SEC6B: switched on, in its plan,
/// not expired). Without payroll the module gate on the payroll tables hides the run, so the caller is told that,
/// in words, instead of "payroll_run_not_found".
async fn staff<'a>(state: &'a AppState, caller: &Caller) -> Result<(Transaction<'a, Postgres>, Uuid), FnError> {
    let mut tx = db::begin(&state.pool, caller).await.map_err(|e| match e {
        ApiError::Database(e) => internal(e),
        _ => refuse(StatusCode::UNAUTHORIZED, "unauthorized"),
    })?;
    let (tenant, auditor, staff, payroll): (Option<Uuid>, bool, bool, bool) = sqlx::query_as(
        "select public.get_user_tenant_id(auth.uid()), public.current_user_is_auditor(), \
                public.is_tenant_staff(auth.uid()), public.module_in_use(array['payroll'])",
    )
    .fetch_one(&mut *tx)
    .await
    .map_err(internal)?;
    let Some(tenant) = tenant else {
        return Err(refuse(StatusCode::FORBIDDEN, "no_tenant"));
    };
    if auditor {
        return Err(FnError::with_body(
            StatusCode::FORBIDDEN,
            json!({ "error": "auditor_read_only",
                    "message": "Tier 1 auditor access is read-only — this action cannot be performed." }),
        ));
    }
    if !staff {
        return Err(FnError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            Some("Only managers and administrators can record super batches."),
        ));
    }
    if !payroll {
        return Err(FnError::with_body(
            StatusCode::FORBIDDEN,
            json!({ "error": "module_not_enabled", "module": "payroll",
                    "detail": "Payroll isn't available to your organisation: it is switched off, its plan doesn't include it, or its trial or payment has lapsed." }),
        ));
    }
    Ok((tx, tenant))
}

/// `POST /functions/v1/submit-super-batch`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    body: Body,
) -> Result<Json<Value>, FnError> {
    let caller = caller.map_err(|_| refuse(StatusCode::UNAUTHORIZED, "unauthorized"))?;
    if caller.signed_in.is_none() {
        return Err(refuse(StatusCode::UNAUTHORIZED, "unauthorized"));
    }
    // Who is asking, before the request is read; nothing is kept open while it arrives.
    let (check, _) = staff(&state, &caller).await?;
    check.rollback().await.map_err(internal)?;

    // ---- the request ----
    let body = match receive(body, MAX_BODY_BYTES, RECEIVE_LIMIT).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => return Err(refuse(StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large")),
        Err(Unread::TooSlow) => {
            return Err(FnError::new(
                StatusCode::REQUEST_TIMEOUT,
                "too_slow",
                Some("The request took too long to arrive."),
            ));
        }
    };
    let Ok(ask) = serde_json::from_slice::<Ask>(&body) else {
        return Err(refuse(StatusCode::BAD_REQUEST, "invalid_json"));
    };
    drop(body);
    let provider = ask.provider.as_deref().unwrap_or("beam");
    if !PROVIDERS.contains(&provider) {
        return Err(refuse(StatusCode::BAD_REQUEST, "invalid_provider"));
    }
    let run_id = ask.payroll_run_id.as_deref().unwrap_or_default();
    if run_id.is_empty() {
        return Err(refuse(StatusCode::BAD_REQUEST, "missing_payroll_run_id"));
    }
    if let Err(detail) = ask.records.check() {
        return Err(FnError::new(StatusCode::BAD_REQUEST, "invalid_records", Some(&detail)));
    }
    let not_found = || refuse(StatusCode::NOT_FOUND, "payroll_run_not_found");
    let run: Option<Uuid> = Uuid::parse_str(run_id).ok();
    let key = match ask.idempotency_key.as_deref() {
        Some(k) if !k.is_empty() => {
            if k.chars().count() > MAX_KEY_CHARS || k.contains('\0') {
                return Err(refuse(StatusCode::BAD_REQUEST, "invalid_idempotency_key"));
            }
            k.to_string()
        }
        // the run as the app writes it (the request may have written it in capitals, or braced)
        _ => match run {
            Some(run) => format!("{run}:{provider}"),
            None => return Err(not_found()),
        },
    };

    let (mut tx, tenant) = staff(&state, &caller).await?;
    // ---- already recorded? ----
    if let Some(batch) = recorded(&mut tx, tenant, &key).await.map_err(internal)? {
        return replay(batch, run);
    }

    // ---- the pay run: the caller's organisation's, and approved ----
    // Locked until the batch is recorded: a correction of one of its entries (`correct_payroll_entry`, which
    // locks the run) then either comes first, and its super amount is counted here, or comes after and finds the
    // record batched; and a second batch for the run waits for this one, then finds its records batched.
    let Some(run) = run else {
        return Err(not_found());
    };
    // The caller holds no UPDATE on payroll_runs (the server writes the pay run, SEC7 part d), so it cannot take a row
    // lock on it: payroll_run_status_for_super_batch takes it for the caller's own organisation's run and says its
    // status (NULL: not found).
    let (status,): (Option<String>,) = sqlx::query_as("select public.payroll_run_status_for_super_batch($1)")
        .bind(run)
        .fetch_one(&mut *tx)
        .await
        .map_err(internal)?;
    let Some(status) = status else {
        return Err(not_found());
    };
    if !BATCHABLE.contains(&status.as_str()) {
        return Err(FnError::new(
            StatusCode::CONFLICT,
            "payroll_run_not_approved",
            Some("Approve the pay run before batching its super."),
        ));
    }
    // a request with this key that was recorded while this one waited for the run
    if let Some(batch) = recorded(&mut tx, tenant, &key).await.map_err(internal)? {
        return replay(batch, Some(run));
    }
    // the batch's figures are the run's super records not yet lodged (in no batch, not paid), locked
    let (all, batched, open, total): (i64, bool, Vec<Uuid>, String) = sqlx::query_as(
        "with open as ( \
           select id, super_amount from public.super_records \
            where tenant_id = $1 and payroll_run_id = $2 and batch_id is null and status <> 'paid' \
            for update) \
         select (select count(*) from public.super_records where tenant_id = $1 and payroll_run_id = $2), \
                exists (select 1 from public.super_records \
                         where tenant_id = $1 and payroll_run_id = $2 and batch_id is not null), \
                coalesce((select array_agg(id) from open), '{}'), \
                (select coalesce(sum(round(super_amount, 2)), 0)::text from open)",
    )
    .bind(tenant)
    .bind(run)
    .fetch_one(&mut *tx)
    .await
    .map_err(internal)?;
    if all == 0 {
        return Err(FnError::new(
            StatusCode::CONFLICT,
            "no_super_records",
            Some("This pay run has no super records."),
        ));
    }
    // A run with any record in a batch is not batched again: after recording a batch, the screen links every one
    // of the run's records to it (`super-provider-adapter.ts`), which would take the earlier batch's records from it.
    if batched || open.is_empty() {
        return Err(FnError::new(
            StatusCode::CONFLICT,
            "super_already_batched",
            Some("This pay run's super is already in a clearing-house batch, or paid."),
        ));
    }

    // ---- recorded ----
    // The Beam clearing house is not built: nothing is lodged with a fund, so the batch is never "submitted".
    let reference = format!("MANUAL-{}", chrono::Utc::now().timestamp_millis());
    let inserted: Option<(Uuid, Option<String>, String)> = sqlx::query_as(
        "insert into public.super_batches \
           (tenant_id, payroll_run_id, provider, provider_reference_id, total_amount, employee_count, status, \
            submitted_at, idempotency_key, created_by) \
         values ($1, $2, $3, $4, $5::numeric, $6, 'manual_pending', null, $7, auth.uid()) \
         on conflict (tenant_id, idempotency_key) where idempotency_key is not null do nothing \
         returning id, provider_reference_id, status",
    )
    .bind(tenant)
    .bind(run)
    .bind(provider)
    .bind(&reference)
    .bind(&total)
    .bind(i32::try_from(open.len()).unwrap_or(i32::MAX))
    .bind(&key)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| match e.as_database_error().and_then(|d| d.code()).as_deref() {
        Some("42501") => FnError::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            Some("Your access does not allow recording super batches."),
        ),
        _ => internal(e),
    })?;
    let Some((batch, reference, status)) = inserted else {
        // another request with the same key was recorded first: that one is the answer
        let Some(winner) = recorded(&mut tx, tenant, &key).await.map_err(internal)? else {
            return Err(refuse(StatusCode::INTERNAL_SERVER_ERROR, "internal_error"));
        };
        return replay(winner, Some(run));
    };
    sqlx::query("update public.super_records set batch_id = $2 where tenant_id = $1 and id = any($3)")
        .bind(tenant)
        .bind(batch)
        .bind(&open)
        .execute(&mut *tx)
        .await
        .map_err(internal)?;
    tx.commit().await.map_err(internal)?;
    Ok(batch_answer(batch, reference, status, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `key` with its first character written as a JSON unicode escape (backslash, `u`, four hex digits): the same key.
    fn escaped(key: &str) -> String {
        let mut chars = key.chars();
        let first = chars.next().unwrap();
        format!("{}u{:04x}{}", char::from(92u8), u32::from(first), chars.as_str())
    }

    fn read(body: &str) -> Ask {
        serde_json::from_str(body).unwrap()
    }

    /// The records as the request gives them (`None`: no `records` at all), checked.
    fn check_records(records: Option<&Value>) -> Result<usize, String> {
        let body = records.map_or(json!({}), |r| json!({ "records": r }));
        read(&body.to_string()).records.check()
    }

    #[test]
    fn the_records_are_checked_as_the_edge_function_checked_them() {
        let good = json!({ "id": "r1", "employeeId": "e1", "employeeName": "Ann", "superAmount": 12.5 });
        assert_eq!(check_records(Some(&json!([good.clone()]))), Ok(1));
        assert_eq!(
            check_records(Some(
                &json!([{ "id": "r1", "employeeId": "e1", "employeeName": "Ann", "superAmount": "7.25" }])
            )),
            Ok(1)
        );
        assert_eq!(check_records(None).unwrap_err(), "records must be an array");
        for not_a_list in [
            json!({}),
            json!({ "0": good.clone() }),
            json!("x"),
            json!(1),
            Value::Null,
        ] {
            assert_eq!(
                check_records(Some(&not_a_list)).unwrap_err(),
                "records must be an array",
                "{not_a_list}"
            );
        }
        assert_eq!(check_records(Some(&json!([]))).unwrap_err(), "records is empty");
        let many = Value::Array(vec![good.clone(); MAX_RECORDS + 1]);
        assert_eq!(
            check_records(Some(&many)).unwrap_err(),
            "records exceeds maximum batch size of 5000"
        );
        assert_eq!(
            check_records(Some(&Value::Array(vec![good.clone(); MAX_RECORDS]))),
            Ok(MAX_RECORDS)
        );
        // the length is checked before any record, as before
        let mut bad_first = vec![json!(1)];
        bad_first.extend(vec![good.clone(); MAX_RECORDS]);
        assert_eq!(
            check_records(Some(&Value::Array(bad_first))).unwrap_err(),
            "records exceeds maximum batch size of 5000"
        );
        // and every record up to the limit is checked
        let mut bad_last = vec![good.clone(); MAX_RECORDS - 1];
        bad_last.push(json!({}));
        assert_eq!(
            check_records(Some(&Value::Array(bad_last))).unwrap_err(),
            "records[4999].id invalid"
        );
        for not_an_object in [json!(1), json!("r1"), json!(true), Value::Null, json!([good.clone()])] {
            assert_eq!(
                check_records(Some(&json!([not_an_object]))).unwrap_err(),
                "records[0] not an object",
                "{not_an_object}"
            );
        }
        let with = |field: &str, value: Value| {
            let mut r = good.clone();
            r[field] = value;
            check_records(Some(&json!([good.clone(), r]))).unwrap_err()
        };
        assert_eq!(with("id", json!("")), "records[1].id invalid");
        assert_eq!(with("id", json!(["r1"])), "records[1].id invalid");
        assert_eq!(with("employeeId", json!(5)), "records[1].employeeId invalid");
        assert_eq!(
            with("employeeName", json!("x".repeat(256))),
            "records[1].employeeName invalid"
        );
        // characters as JavaScript counts them: 128 of these are 256
        assert_eq!(
            with("employeeName", json!("\u{1F600}".repeat(128))),
            "records[1].employeeName invalid"
        );
        assert_eq!(
            check_records(Some(
                &json!([{ "id": "r1", "employeeId": "e1", "employeeName": "\u{1F600}".repeat(127),
                                          "superAmount": 1 }])
            )),
            Ok(1)
        );
        // the first fault of a record, in the edge function's order
        assert_eq!(
            check_records(Some(&json!([{ "superAmount": -1, "employeeName": "", "id": "r1" }]))).unwrap_err(),
            "records[0].employeeId invalid"
        );
        // 0 is a record of a worker with no super for the period
        assert_eq!(
            check_records(Some(&json!([{ "id": "r1", "employeeId": "e1", "employeeName": "Ann",
                                               "superAmount": 0 }]))),
            Ok(1)
        );
        for amount in [json!(" 7.5 "), json!("1e3"), json!(1_000_000), json!(0.0)] {
            assert_eq!(
                check_records(Some(&json!([{ "id": "r1", "employeeId": "e1", "employeeName": "Ann",
                                              "superAmount": amount }]))),
                Ok(1),
                "{amount}"
            );
        }
        for amount in [
            json!(-0.01),
            json!(-1),
            json!(1_000_001),
            json!("abc"),
            json!(""),
            json!("  "),
            json!("Infinity"),
            json!(true),
            json!([1]),
            json!({ "n": 1 }),
            Value::Null,
        ] {
            assert_eq!(
                with("superAmount", amount.clone()),
                "records[1].superAmount out of range",
                "{amount}"
            );
        }
    }

    #[test]
    fn the_request_is_read_as_json_parse_reads_it_keeping_only_what_is_used() {
        let ask = read(
            r#"{"tenantId":"t","provider":"manual","payrollRunId":"run","idempotency_key":"k",
                "extra":[1,{"records":[]},[[null]]],"records":[{"id":"r","employeeId":"e","employeeName":"n",
                "superAmount":1,"fundName":{"x":[1]}}]}"#,
        );
        assert_eq!(
            (
                ask.provider.as_deref(),
                ask.payroll_run_id.as_deref(),
                ask.idempotency_key.as_deref(),
                ask.records.check()
            ),
            (Some("manual"), Some("run"), Some("k"), Ok(1))
        );
        // fields that are not text are none; the last of a field written twice counts; a key written with an
        // escape is the same key
        let ask = read(&format!(
            r#"{{"provider":5,"payrollRunId":"a","{}":"b","idempotency_key":["k"],
                "records":[],"records":"x"}}"#,
            escaped("payrollRunId")
        ));
        assert_eq!(
            (
                ask.provider,
                ask.payroll_run_id.as_deref(),
                ask.idempotency_key,
                ask.records
            ),
            (None, Some("b"), None, Records::NotAList)
        );
        let ask = read(r#"{"records":[{"id":"r","id":5}]}"#);
        assert_eq!(ask.records.check().unwrap_err(), "records[0].id invalid");
        assert_eq!(read("{}").records, Records::NotAList);
        // not a JSON object, or not JSON
        for body in [
            "null",
            "[]",
            r#"[{"provider":"beam"}]"#,
            r#""x""#,
            "{} x",
            r#"{"a":[1,}"#,
            "",
        ] {
            assert!(serde_json::from_str::<Ask>(body).is_err(), "{body}");
        }
    }
}
