//! `compliance-business-profile`: a compliance-template buyer's business details (names, ABN, address, contact,
//! logo), which `compliance-doc-download` stamps into the documents it personalises. The buyer is the compliance
//! session token in the body, or else the signed-in login (`compliance_identity`); an email in the body is never
//! used. No buyer: 401 `{ error: "unauthorized" }`.
//!
//! `{ action, token?, ... }`:
//!
//! - `get` (also when there is no `action`): `{ profile }`, the buyer's row (every column), or `null`.
//! - `upsert` with any of the fields: `{ profile }` once saved. Each field is checked as the edge function's schema
//!   checked it: text, trimmed, at most its length (`business_name` 200, `abn` 20, ...), or `null` to clear it;
//!   `prefill_enabled` true or false. A field left out is left as it is; anything else in the body is passed over.
//!   Refused: 400 `{ error: { formErrors, fieldErrors } }`.
//! - `upload-logo` with `{ contentType, sizeBytes }`: `{ path, token, signedUrl, sizeBytes }`, a signed upload
//!   (`storage::sign_upload`) the browser `PUT`s the logo to.
//! - `attach-logo` with `{ path }`, a path `upload-logo` gave this buyer, once the logo is uploaded: `{ ok: true }`.
//!
//! Ported from `supabase/functions/compliance-business-profile`. Same requests and answers, except as listed.
//!
//! Different from the edge function, on purpose:
//!
//! - A signed-in caller's session must be live, and the email is the one on their login (see `compliance_identity`).
//!   An auditor login is no buyer (401): such logins are made already confirmed for any address, and are read-only
//!   (`trg_auditor_read_only` refuses their writes to this table; this function writes as the service, which the
//!   trigger lets through). The edge function served them. The data API refuses them the same way: migration
//!   `20261223181600_auditor_logins_do_not_read_buyer_profiles` adds a restrictive read policy (see below).
//! - `upsert` no longer checks the buyer's own (verified) email as an email address: the edge function's schema
//!   did (`z.string().email().max(255)`), so a buyer whose address passed `compliance-verify-email` but not zod's
//!   rule (a one-letter domain ending, `!` or `#` in the local part, a domain that is not ASCII) could never save.
//! - Logos are PNG or JPEG only, the two kinds `compliance-doc-download` embeds and the only ones the form's file
//!   picker offers (`image/png,image/jpeg`); the edge function also took SVG (which can carry script) and WebP,
//!   which were then never embedded. Anything else is 400 `Unsupported logo type`.
//! - The signed upload is bound to what `upload-logo` was told: the bucket and the file's name, the declared type,
//!   at most the declared size (2 MB at most), 10 minutes, one use; and the bytes must be the PNG or JPEG declared.
//!   The edge function's signed URL took any type and size the bucket allowed (2 MB of PNG, JPEG, SVG or WebP).
//!   A token is tried at most 5 times (a try refused for want of a place, 503 `busy`, is not one of them) and once
//!   at a time; the token's holder is the buyer's email key (the hash the limit below counts under, never the email;
//!   the token carries only a keyed hash of it, so whoever has the token cannot test guessed addresses against it),
//!   and one buyer's tokens are tried one at a time (409 `in_progress`, from any network), so one buyer holds at
//!   most one of the two places signed uploads share, as one network does; and a logo has 5 seconds and a second
//!   per 85 KB of its size to arrive (2 MB: 30 seconds; see `storage`). These are counted in each process's memory
//!   (with several replicas, each has its own two places). Open, an owner question (see `storage`): a person with
//!   two buyer logins on a dual-stack line (an IPv4 address and an IPv6 /48 are two networks) can still hold both
//!   places, and every other signed upload is then 503 `busy`; more places, or a wait for the network's share
//!   instead of 503 at once, would answer it.
//!   With no object store set up, `upload-logo` is 503 `Logo upload is unavailable`.
//! - At most 10 logo uploads an hour per buyer (429 `{ error }`); there was no limit.
//! - `attach-logo` takes only a path that `upload-logo` issued to this same buyer, and only once the logo is
//!   uploaded (else 400). The file's name carries a signature over the buyer's email
//!   (`{folder}/logo-{random}-{signature}.{png|jpg}`, 66 characters where the form shows "Current: <name>"; it was
//!   `logo-<milliseconds>.<ext>`). The edge function took any `logo-*` file in the buyer's folder, and the folder
//!   is not one-to-one with emails (`a+b@x.com` and `a_b@x.com` share `a_b_x.com`), so a buyer could attach (and
//!   have documents stamped with) another buyer's logo.
//! - A logo added before the details are first saved is kept for that save: `attach-logo` answers `ok` and
//!   creates nothing (so `get` is still `null` and the form keeps what the buyer has typed), and the first save
//!   attaches the newest logo the buyer uploaded within the day (`attach-logo` removes the buyer's other waiting
//!   ones). The edge function changed nothing and answered `ok`, so the logo was lost.
//! - Logos are not left behind. The logo `attach-logo` replaces is removed from storage, if it is in the buyer's
//!   folder and no other profile names it (the edge function left every replaced logo behind). Each `upload-logo`
//!   removes the buyer's own uploads no profile names but the newest before it answers, and asks for a batch (20)
//!   of any logo in the bucket no profile names that is more than a day old, whoever uploaded it, to be removed in
//!   the background: nobody waits for that, only one such sweep runs at a time in a process (each replica of the
//!   service runs its own, and their batches never overlap: each passes by the logos another has locked), one asked
//!   for while another runs follows it, none starts once the service is stopping, and the service waits for one in
//!   progress (up to 15 seconds) when it stops. A logo the sweep has locked is looked at again, in a statement of
//!   its own, before it goes: one a profile started naming while the sweep was choosing (`attach-logo`, or a first
//!   save, committed in between) stays.
//! - Requests about one buyer are decided one at a time, under a lock on their logo folder and then one on their
//!   email, always in that order: the buyers of one folder (see above) take turns, where two of them acting at once
//!   could each lock logos the other was waiting for, and one was refused with a database deadlock (500).
//! - The unused `logo-url` action is gone (400 `Unknown action`, as for any other).
//! - A failure never carries the database's or the store's own words (the edge function passed its error message
//!   on); a bad `contentType`, `sizeBytes` or `path` is a 400, not a 500, and so is text with a NUL character in it
//!   (which the database cannot store).
//! - Requests are at most 16 KB, arriving within 10 seconds (else 413 `Request too large` or 408 `Request too
//!   slow`).
//!
//! Kept: any signed-in login but an auditor's, of any role and whether or not it has bought anything, may keep a
//! profile under its own email, as before. `compliance_business_profiles` has no `tenant_id`: a profile belongs to
//! an email, not to an organisation. Rows are found by their lower-cased email, as they are written.
//!
//! The data API, too: the table's read policy (`Users view their own business profile`, `lower(email) =
//! lower(auth.jwt() ->> 'email')`) let an auditor login made for a buyer's address (`create-auditor`, not ported; the
//! logins it made stay) read that buyer's row, ABN, ACN, address, phone and contact person included, with `GET
//! /rest/v1/compliance_business_profiles` (their writes were already refused by `auditor_no_insert`,
//! `auditor_no_update`, `auditor_no_delete`); and `compliance_doc_entitlements`' (`Users see their own
//! entitlements`, by `user_id` or the same email) let it read the buyer's purchases, guest download token included.
//! Migration `20261223181600_auditor_logins_do_not_read_buyer_profiles` adds a restrictive `SELECT` policy for
//! `authenticated` on each, `using (not (select public._caller_is_auditor_login()))` (on the purchases, `user_id =
//! (select auth.uid()) or` that, so a purchase made under the auditor login's own id stays its own):
//! `_is_auditor_login`'s role, assignment and mark, and `account_type` `external_auditor` on the login, the rule
//! `compliance_identity` applies (`_is_auditor_login` itself is closed to clients, so a policy cannot call it).
//! Production needs that migration applied (the owner's step). The frontend's one direct read of the profiles
//! (`loadProviderProfile`, `src/lib/ndis-claim-repo.ts`) filters on `tenant_id`, which the table does not have; the
//! templates page (`ComplianceDocs.tsx`) no longer shows an auditor login the purchases of the address it was made
//! for. `compliance-doc-download` (an edge function, not ported) reads both tables as the service: its resolver
//! refuses a signed-in auditor login by the same rule (`supabase/functions/_shared/compliance-buyer-claims.ts`).
//!
//! Open, an owner question about `create-auditor` (not ported; the logins it made stay): it makes auditor logins
//! already confirmed, for any address a company administrator types, and the rule above knows them by the role, an
//! assignment, the `auditor_accounts` mark, or `account_type` `external_auditor` in the login's metadata. Only the
//! metadata marks a login whose role insert and clean-up delete both failed (the edge function ignores both
//! failures), and a user can change their own metadata with `auth.updateUser` while sign-in is Supabase's (GoTrue):
//! such a login can remove it and is then a buyer of the address it was made for, here, in the data API and in the
//! edge resolver. (This service's `PUT /auth/v1/user` changes only the password.) Closing it means giving every
//! login with that metadata the lasting mark (a backfill into `auditor_accounts`, and `create-auditor` writing the
//! mark with the login), or porting `create-auditor` so that a login is never made without its role.

use super::compliance_identity::{Buyer, buyer, email_key, js_trim};
use super::{FnError, SMALL_RECEIVE_LIMIT, Unread, constant_time_eq, receive, signed_in};
use crate::storage::{self, FileError, RemovedFile, UploadGrant};
use crate::storage_path::{compliance_logo_folder, compliance_logo_path_ok};
use crate::{AppState, auth::Caller, error::ApiError, worker_auth};
use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use hmac::{Hmac, KeyInit, Mac};
use serde_json::{Map, Value, json};
use sha2::Sha256;
use sqlx::{Postgres, Transaction};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use uuid::Uuid;

/// The largest request: the longest fields, escaped, with room to spare.
pub(crate) const MAX_BODY_BYTES: usize = 16 * 1024;
pub(crate) const LOGO_BUCKET: &str = "compliance-logos";
/// The largest logo (the bucket's own limit, and the form's).
pub(crate) const MAX_LOGO_BYTES: u64 = 2 * 1024 * 1024;
/// How long a logo upload may be made for.
const LOGO_UPLOAD_SECONDS: i64 = 600;
/// Logo uploads one buyer may start in an hour.
pub(crate) const LOGO_UPLOADS_PER_HOUR: i32 = 10;
pub(crate) const LOGO_UPLOAD_LIMIT: &str = "compliance-logo-upload";
/// The longest path `attach-logo` reads (the edge function's schema).
const MAX_PATH_UNITS: usize = 500;
/// How long a logo no profile names is kept: a logo added before the details are first saved waits this long for
/// that save.
const UNNAMED_LOGO_KEPT: &str = "1 day";
/// Logos no profile names that are older than that, removed per `upload-logo`.
const SWEEP_BATCH: i64 = 20;
/// The most of one buyer's logos read at once.
const OWN_LOGOS_READ: i64 = 50;

/// The text fields and their longest lengths (in UTF-16 units, as the schema counted).
const TEXT_FIELDS: [(&str, usize); 15] = [
    ("business_name", 200),
    ("trading_name", 200),
    ("abn", 20),
    ("acn", 20),
    ("ndis_provider_no", 40),
    ("address_line1", 200),
    ("address_line2", 200),
    ("suburb", 100),
    ("state", 20),
    ("postcode", 10),
    ("phone", 30),
    ("email_contact", 255),
    ("website", 255),
    ("contact_person", 150),
    ("contact_role", 150),
];

fn refuse(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

async fn service(state: &AppState) -> Result<Transaction<'_, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    super::as_service(&mut tx).await?;
    Ok(tx)
}

/// `POST /functions/v1/compliance-business-profile`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    caller: Result<Caller, ApiError>,
    body: Body,
) -> Result<Json<Value>, FnError> {
    let body = match receive(body, MAX_BODY_BYTES, SMALL_RECEIVE_LIMIT).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => return Err(refuse(StatusCode::PAYLOAD_TOO_LARGE, "Request too large")),
        Err(Unread::TooSlow) => return Err(refuse(StatusCode::REQUEST_TIMEOUT, "Request too slow")),
    };
    // a body that is not a JSON object is read as an empty one, as before
    let body = match serde_json::from_slice::<Value>(&body) {
        Ok(Value::Object(fields)) => fields,
        _ => Map::new(),
    };
    let Some(buyer) = buyer(&state, signed_in(caller), &Value::Object(body.clone())).await? else {
        return Err(refuse(StatusCode::UNAUTHORIZED, "unauthorized"));
    };
    match body.get("action") {
        None | Some(Value::Null) => get(&state, &buyer).await,
        Some(Value::String(action)) => match action.as_str() {
            "get" => get(&state, &buyer).await,
            "upsert" => upsert(&state, &buyer, &body).await,
            "upload-logo" => upload_logo(&state, &buyer, &body).await,
            "attach-logo" => attach_logo(&state, &buyer, &body).await,
            _ => Err(refuse(StatusCode::BAD_REQUEST, "Unknown action")),
        },
        Some(_) => Err(refuse(StatusCode::BAD_REQUEST, "Unknown action")),
    }
}

/// Requests about one buyer's profile and logos, decided one at a time: under a lock on their logo folder, then one
/// on their email (two first saves cannot make two rows). A folder is not one-to-one with emails (`a+b@x.com` and
/// `a_b@x.com` share `a_b_x.com`), and `unnamed_logos` locks every unnamed logo in it, so the buyers of one folder
/// take turns as well; and the two locks are always taken in this one order, folder then email, so that no two
/// requests can each hold what the other waits for.
async fn lock(tx: &mut Transaction<'_, Postgres>, email: &str) -> Result<(), sqlx::Error> {
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('compliance-logo-folder:' || $1, 0))")
        .bind(compliance_logo_folder(email))
        .execute(&mut **tx)
        .await?;
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('compliance-profile:' || $1, 0))")
        .bind(email)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// The buyer's row, if any: the one written under exactly the lower-cased email first.
const MINE: &str = "lower(p.email) = $1 order by (p.email = $1) desc, p.created_at limit 1";

async fn get(state: &AppState, buyer: &Buyer) -> Result<Json<Value>, FnError> {
    let mut tx = service(state).await?;
    let profile: Option<Value> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "select to_jsonb(p) from public.compliance_business_profiles p where {MINE}"
    )))
    .bind(&buyer.email)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "profile": profile })))
}

/// What JavaScript's `typeof` (and zod) calls a JSON value.
fn kind(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

/// The fields to save, checked as the edge function's schema (zod) checked them: the ones given (trimmed), or each
/// field's problem in the shape zod's `flatten()` gave.
fn fields_to_save(body: &Map<String, Value>) -> Result<Map<String, Value>, Value> {
    let mut fields = Map::new();
    let mut problems = Map::new();
    for (name, most) in TEXT_FIELDS {
        match body.get(name) {
            None => {}
            Some(Value::Null) => {
                fields.insert(name.into(), Value::Null);
            }
            Some(Value::String(text)) => {
                let text = js_trim(text);
                if text.encode_utf16().count() > most {
                    problems.insert(
                        name.into(),
                        json!([format!("Too big: expected string to have <={most} characters")]),
                    );
                } else if text.contains('\0') {
                    // the database cannot store it (the edge function failed with its error)
                    problems.insert(name.into(), json!(["Invalid input: text with a NUL character"]));
                } else {
                    fields.insert(name.into(), json!(text));
                }
            }
            Some(other) => {
                problems.insert(
                    name.into(),
                    json!([format!("Invalid input: expected string, received {}", kind(other))]),
                );
            }
        }
    }
    match body.get("prefill_enabled") {
        None => {}
        Some(Value::Bool(on)) => {
            fields.insert("prefill_enabled".into(), json!(on));
        }
        Some(other) => {
            problems.insert(
                "prefill_enabled".into(),
                json!([format!("Invalid input: expected boolean, received {}", kind(other))]),
            );
        }
    }
    if problems.is_empty() {
        Ok(fields)
    } else {
        Err(json!({ "formErrors": [], "fieldErrors": problems }))
    }
}

async fn upsert(state: &AppState, buyer: &Buyer, body: &Map<String, Value>) -> Result<Json<Value>, FnError> {
    let fields = match fields_to_save(body) {
        Ok(fields) => Value::Object(fields),
        Err(problems) => {
            return Err(FnError::with_body(
                StatusCode::BAD_REQUEST,
                json!({ "error": problems }),
            ));
        }
    };
    // Each column from the fields given ($2), the rest left as they are; the column names are this module's own.
    let given = |column: &str| format!("($2::jsonb ? '{column}')");
    let mut set: Vec<String> = TEXT_FIELDS
        .iter()
        .map(|(c, _)| format!("{c} = case when {} then $2::jsonb ->> '{c}' else p.{c} end", given(c)))
        .collect();
    set.push(format!(
        "prefill_enabled = case when {} then ($2::jsonb ->> 'prefill_enabled')::boolean else p.prefill_enabled end",
        given("prefill_enabled")
    ));
    let columns: Vec<&str> = TEXT_FIELDS.iter().map(|(c, _)| *c).collect();
    let values: Vec<String> = columns.iter().map(|c| format!("$2::jsonb ->> '{c}'")).collect();

    let mut tx = service(state).await?;
    lock(&mut tx, &buyer.email).await?;
    let existing: Option<Uuid> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "select p.id from public.compliance_business_profiles p where {MINE} for update"
    )))
    .bind(&buyer.email)
    .fetch_optional(&mut *tx)
    .await?;
    let profile: Value = match existing {
        Some(id) => {
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "update public.compliance_business_profiles p set {} where p.id = $1 returning to_jsonb(p)",
                set.join(", ")
            )))
            .bind(id)
            .bind(&fields)
            .fetch_one(&mut *tx)
            .await?
        }
        None => {
            // the first save: with the logo the buyer added before it, if one is waiting
            let waiting = unnamed_logos(&mut tx, &state.config.jwt_secret, &buyer.email)
                .await?
                .into_iter()
                .find_map(|(name, recent)| recent.then_some(name));
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "insert into public.compliance_business_profiles as p (email, {}, prefill_enabled, logo_path) \
                 values ($1, {}, coalesce(($2::jsonb ->> 'prefill_enabled')::boolean, true), $3) \
                 returning to_jsonb(p)",
                columns.join(", "),
                values.join(", ")
            )))
            .bind(&buyer.email)
            .bind(&fields)
            .bind(waiting)
            .fetch_one(&mut *tx)
            .await?
        }
    };
    tx.commit().await?;
    Ok(Json(json!({ "profile": profile })))
}

/// The signature a logo's file name carries: over the buyer's email, the name's random part and its extension,
/// with a key made from the token secret (not the token secret itself). 16 bytes, as hex.
fn logo_signature(secret: &str, email: &str, random: &str, extension: &str) -> String {
    let mut derive = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes a key of any length");
    derive.update(b"protectorcare compliance logo v1");
    let key = derive.finalize().into_bytes();
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).expect("HMAC takes a key of any length");
    // an email has no line break in it, so the parts cannot run into one another
    mac.update(format!("{email}\n{random}\n{extension}").as_bytes());
    hex::encode(&mac.finalize().into_bytes()[..16])
}

/// A new logo's path for this buyer: `{folder}/logo-{random}-{signature}.{extension}`.
fn new_logo_path(secret: &str, email: &str, extension: &str) -> String {
    let mut random = [0u8; 12];
    rand::fill(&mut random);
    let random = hex::encode(random);
    let signature = logo_signature(secret, email, &random, extension);
    format!(
        "{}/logo-{random}-{signature}.{extension}",
        compliance_logo_folder(email)
    )
}

/// Whether `path` is one `upload-logo` issued to the buyer with this email.
fn issued_to(secret: &str, path: &str, email: &str) -> bool {
    let lower_hex =
        |s: &str, len: usize| s.len() == len && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    let Some((folder, file)) = path.split_once('/') else {
        return false;
    };
    let Some((stem, extension)) = file.strip_prefix("logo-").and_then(|f| f.rsplit_once('.')) else {
        return false;
    };
    let Some((random, signature)) = stem.split_once('-') else {
        return false;
    };
    folder == compliance_logo_folder(email)
        && matches!(extension, "png" | "jpg")
        && lower_hex(random, 24)
        && lower_hex(signature, 32)
        && constant_time_eq(
            signature.as_bytes(),
            logo_signature(secret, email, random, extension).as_bytes(),
        )
        && compliance_logo_path_ok(path, email)
}

/// The logos `upload-logo` issued to this buyer that are uploaded and that no profile names, newest first, locked:
/// `(name, uploaded within the day)`. (The folder may be another buyer's too: their files are passed over.)
async fn unnamed_logos(
    tx: &mut Transaction<'_, Postgres>,
    secret: &str,
    email: &str,
) -> Result<Vec<(String, bool)>, sqlx::Error> {
    let found: Vec<(String, bool)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "select o.name, coalesce(o.created_at > now() - interval '{UNNAMED_LOGO_KEPT}', false) \
           from storage.objects o \
          where o.bucket_id = $1 and starts_with(o.name, $2) \
            and not exists (select 1 from public.compliance_business_profiles p where p.logo_path = o.name) \
          order by o.created_at desc nulls last, o.name limit {OWN_LOGOS_READ} for update of o"
    )))
    .bind(LOGO_BUCKET)
    .bind(format!("{}/", compliance_logo_folder(email)))
    .fetch_all(&mut **tx)
    .await?;
    Ok(found
        .into_iter()
        .filter(|(name, _)| issued_to(secret, name, email))
        .collect())
}

/// Logos in the bucket that no profile names and that are more than a day old, whoever uploaded them: uploads
/// never attached, and logos the edge function replaced and left behind. A batch, locked (rows locked by others,
/// a buyer's request among them, are passed by: so the batches of two sweeps, in this process or another replica's,
/// never overlap). Not yet to be removed: [`still_unnamed`] looks at them again first.
async fn old_unnamed_logos(tx: &mut Transaction<'_, Postgres>) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "select o.name from storage.objects o \
          where o.bucket_id = $1 and o.created_at < now() - interval '{UNNAMED_LOGO_KEPT}' \
            and not exists (select 1 from public.compliance_business_profiles p where p.logo_path = o.name) \
          order by o.created_at limit {SWEEP_BATCH} for update of o skip locked"
    )))
    .bind(LOGO_BUCKET)
    .fetch_all(&mut **tx)
    .await
}

/// Of the logos a sweep has chosen and locked (`old_unnamed_logos`), the ones no profile names now: looked at again,
/// in a statement of its own. The choosing statement decides "no profile names it" as of when it began, and locking
/// a row does not look again when the row was only locked meanwhile, not changed: a request that held the logo
/// (`attach-logo`'s `for share`, a first save's `for update`) and made a profile name it, and committed after the
/// choosing statement began but before it reached the row, would leave it chosen. This statement sees what was
/// committed before it began; and from then on no request can make a profile name one of these, since each locks
/// the logo first and these stay locked to the end of the sweep's transaction.
async fn still_unnamed(tx: &mut Transaction<'_, Postgres>, chosen: &[String]) -> Result<Vec<String>, sqlx::Error> {
    if chosen.is_empty() {
        return Ok(Vec::new());
    }
    sqlx::query_scalar(
        "select o.name from storage.objects o \
          where o.bucket_id = $1 and o.name = any($2) \
            and not exists (select 1 from public.compliance_business_profiles p where p.logo_path = o.name)",
    )
    .bind(LOGO_BUCKET)
    .bind(chosen)
    .fetch_all(&mut **tx)
    .await
}

/// Take these logos' rows out, in the transaction; their bytes go once it is committed ([`remove_bytes`]).
async fn remove_logos(
    tx: &mut Transaction<'_, Postgres>,
    names: impl IntoIterator<Item = String>,
) -> Result<Vec<RemovedFile>, sqlx::Error> {
    let mut removed = Vec::new();
    for name in names {
        let Some(logo) = storage::Removable::new(LOGO_BUCKET, &name) else {
            continue;
        };
        if let Some(file) = storage::remove_in(tx, &logo).await? {
            removed.push(file);
        }
    }
    Ok(removed)
}

async fn remove_bytes(state: &AppState, removed: Vec<RemovedFile>) {
    for file in removed {
        file.remove_bytes(state).await;
    }
}

/// The background removal of old logos nobody uses ([`sweep_old_logos`]): whether one is running, and whether it
/// has been asked for again meanwhile. Per process: each replica of the service runs its own sweeps, one at a time,
/// so with several replicas several run at once; their batches never overlap (`for update ... skip locked`).
#[derive(Default)]
pub(crate) struct LogoSweep {
    running: AtomicBool,
    again: AtomicBool,
    /// Batches this service has begun (each once it has taken up the asks made before it) and finished. Only this
    /// service's: other services sweep the same bucket, so the bucket alone cannot tell whether this one swept.
    begun: AtomicU64,
    finished: AtomicU64,
    /// Taken by each batch as it starts (never waited for, but by a test holding it).
    turn: Arc<tokio::sync::Mutex<()>>,
}

impl LogoSweep {
    /// `(begun, finished)`: see the fields.
    pub(crate) fn counts(&self) -> (u64, u64) {
        (self.begun.load(Ordering::SeqCst), self.finished.load(Ordering::SeqCst))
    }

    /// For tests: keep the next batch waiting at its start, once it has begun, until the guard is dropped.
    pub(crate) async fn hold(&self) -> tokio::sync::OwnedMutexGuard<()> {
        self.turn.clone().lock_owned().await
    }

    /// Whether a sweep is in progress.
    pub(crate) fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }
}

/// Puts `running` back if the sweep's task panics, so sweeps are not stopped for good.
struct SweepEnds(Arc<LogoSweep>);

impl Drop for SweepEnds {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.0.running.store(false, Ordering::SeqCst);
        }
    }
}

/// Ask for a batch of old logos nobody uses (`old_unnamed_logos`) to be removed, rows and bytes, in the background:
/// nobody waits for it, and only one runs at a time. Asked while one is running, that one runs once more when it
/// ends, so every ask is followed by a sweep that starts after it. Once the service is stopping, none is started.
fn sweep_old_logos(state: &AppState) {
    if state.is_stopping() {
        return;
    }
    let sweep = &state.logo_sweep;
    sweep.again.store(true, Ordering::SeqCst);
    if sweep.running.swap(true, Ordering::SeqCst) {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        let _ends = SweepEnds(state.logo_sweep.clone());
        loop {
            state.logo_sweep.again.store(false, Ordering::SeqCst);
            state.logo_sweep.begun.fetch_add(1, Ordering::SeqCst);
            {
                let _turn = state.logo_sweep.turn.lock().await;
                sweep_once(&state).await;
            }
            state.logo_sweep.finished.fetch_add(1, Ordering::SeqCst);
            state.logo_sweep.running.store(false, Ordering::SeqCst);
            // asked for again meanwhile, and not taken over by an ask that came after the line above: once more
            if state.is_stopping()
                || !state.logo_sweep.again.load(Ordering::SeqCst)
                || state.logo_sweep.running.swap(true, Ordering::SeqCst)
            {
                break;
            }
        }
    });
}

/// One batch of the sweep. A failure is logged and changes nothing.
async fn sweep_once(state: &AppState) {
    if let Err(e) = sweep_batch(state, |_| async {}).await {
        tracing::warn!(error = %e, "compliance-business-profile: old logos were not removed");
    }
}

/// A batch of the sweep: the logos `old_unnamed_logos` chooses and locks, of which those [`still_unnamed`] keeps
/// are removed, rows and bytes. `between` is given the names chosen, and awaited before they are looked at again:
/// it does nothing, but in a test (which makes a profile name one of them meanwhile, as a request committed while
/// the choosing statement ran could have). The names removed.
async fn sweep_batch<F, Fut>(state: &AppState, between: F) -> Result<Vec<String>, sqlx::Error>
where
    F: FnOnce(Vec<String>) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let mut tx = service(state).await?;
    let chosen = old_unnamed_logos(&mut tx).await?;
    between(chosen.clone()).await;
    let unnamed = still_unnamed(&mut tx, &chosen).await?;
    let removed = remove_logos(&mut tx, unnamed.clone()).await?;
    tx.commit().await?;
    remove_bytes(state, removed).await;
    Ok(unnamed)
}

/// For tests: one batch of the sweep, the background sweep's own code ([`sweep_batch`]), with `between` given the
/// logos it has chosen and locked and awaited before it looks at them again. The names removed.
pub(crate) async fn sweep_old_logos_between<F, Fut>(state: &AppState, between: F) -> Result<Vec<String>, sqlx::Error>
where
    F: FnOnce(Vec<String>) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    sweep_batch(state, between).await
}

async fn upload_logo(state: &AppState, buyer: &Buyer, body: &Map<String, Value>) -> Result<Json<Value>, FnError> {
    let content_type = body.get("contentType").and_then(Value::as_str).unwrap_or_default();
    let extension = match content_type {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        _ => return Err(refuse(StatusCode::BAD_REQUEST, "Unsupported logo type")),
    };
    // a whole number of bytes, as the schema required
    let size = body
        .get("sizeBytes")
        .and_then(Value::as_f64)
        .filter(|n| n.fract() == 0.0 && *n >= 1.0 && *n <= 9_007_199_254_740_991.0)
        .map(|n| n as u64);
    let Some(size) = size else {
        return Err(refuse(StatusCode::BAD_REQUEST, "Invalid logo size"));
    };
    if size > MAX_LOGO_BYTES {
        return Err(refuse(StatusCode::BAD_REQUEST, "Logo must be under 2MB"));
    }
    let mut tx = service(state).await?;
    let within = worker_auth::within_limit(
        &mut tx,
        &email_key(&buyer.email),
        LOGO_UPLOAD_LIMIT,
        LOGO_UPLOADS_PER_HOUR,
        3600,
    )
    .await?;
    tx.commit().await?;
    if !within {
        return Err(refuse(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many logo uploads. Please try again later.",
        ));
    }
    // Logos nobody will use: the buyer's own uploads no profile names but the newest (which may be waiting for
    // the first save), removed now (each upload-logo leaves only that one, so this is the one uploaded since, or the
    // few the buyer's last uploads left: never more than the 10 an hour they may make); and a batch of anyone's more
    // than a day old, in the background.
    let mut tx = service(state).await?;
    lock(&mut tx, &buyer.email).await?;
    let own = unnamed_logos(&mut tx, &state.config.jwt_secret, &buyer.email).await?;
    let keep = own.iter().position(|(_, recent)| *recent);
    let unused: Vec<String> = own
        .into_iter()
        .enumerate()
        .filter(|(i, _)| Some(*i) != keep)
        .map(|(_, (name, _))| name)
        .collect();
    let removed = remove_logos(&mut tx, unused).await?;
    tx.commit().await?;
    remove_bytes(state, removed).await;
    sweep_old_logos(state);

    let path = new_logo_path(&state.config.jwt_secret, &buyer.email, extension);
    // The buyer's tokens are tried one at a time, so one buyer holds at most one of the places signed uploads share.
    // The holder is the buyer's email key (what the limit above counts under), never the email; and the token carries
    // only a keyed hash of it (`storage::sign_upload`).
    let holder = email_key(&buyer.email);
    let grant = UploadGrant {
        bucket: LOGO_BUCKET,
        name: &path,
        types: &[content_type],
        max_bytes: usize::try_from(size).unwrap_or(usize::MAX),
        expires_in: LOGO_UPLOAD_SECONDS,
        holder: &holder,
    };
    match storage::sign_upload(state, &grant) {
        Ok(signed) => Ok(Json(json!({
            "path": path,
            "token": signed.token,
            "signedUrl": signed.signed_url,
            "sizeBytes": size,
        }))),
        Err(FileError::NotSetUp) => Err(refuse(StatusCode::SERVICE_UNAVAILABLE, "Logo upload is unavailable")),
        Err(e) => {
            tracing::error!(error = %e, "compliance-business-profile: logo upload not signed");
            Err(refuse(StatusCode::INTERNAL_SERVER_ERROR, "internal_error"))
        }
    }
}

async fn attach_logo(state: &AppState, buyer: &Buyer, body: &Map<String, Value>) -> Result<Json<Value>, FnError> {
    let path = body
        .get("path")
        .and_then(Value::as_str)
        .filter(|p| !p.is_empty() && p.encode_utf16().count() <= MAX_PATH_UNITS);
    let Some(path) = path else {
        return Err(refuse(StatusCode::BAD_REQUEST, "Invalid logo path"));
    };
    // only a logo upload-logo issued to this very buyer: never another buyer's file
    if !issued_to(&state.config.jwt_secret, path, &buyer.email) {
        return Err(refuse(StatusCode::BAD_REQUEST, "Logo path is not in your folder"));
    }
    let mut tx = service(state).await?;
    lock(&mut tx, &buyer.email).await?;
    // held until this is decided: a logo being removed as unused is not attached meanwhile
    let uploaded: Option<i32> =
        sqlx::query_scalar("select 1 from storage.objects where bucket_id = $1 and name = $2 collate \"C\" for share")
            .bind(LOGO_BUCKET)
            .bind(path)
            .fetch_optional(&mut *tx)
            .await?;
    if uploaded.is_none() {
        return Err(refuse(StatusCode::BAD_REQUEST, "The logo has not been uploaded"));
    }
    let existing: Option<(Uuid, Option<String>)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "select p.id, p.logo_path from public.compliance_business_profiles p where {MINE} for update"
    )))
    .bind(&buyer.email)
    .fetch_optional(&mut *tx)
    .await?;
    let unused: Vec<String> = match existing {
        Some((id, old)) => {
            sqlx::query("update public.compliance_business_profiles set logo_path = $2 where id = $1")
                .bind(id)
                .bind(path)
                .execute(&mut *tx)
                .await?;
            // The logo replaced goes from the store, if it is in this buyer's folder and no other profile names it.
            match old.filter(|old| old != path && compliance_logo_path_ok(old, &buyer.email)) {
                Some(old) => {
                    let named_elsewhere: bool = sqlx::query_scalar(
                        "select exists (select 1 from public.compliance_business_profiles \
                          where logo_path = $1 and lower(email) <> $2)",
                    )
                    .bind(&old)
                    .bind(&buyer.email)
                    .fetch_one(&mut *tx)
                    .await?;
                    if named_elsewhere { Vec::new() } else { vec![old] }
                }
                None => Vec::new(),
            }
        }
        // The details are not saved yet: no profile is made (the form would be emptied of what the buyer has typed
        // but not saved). The logo waits for the first save, which takes the newest; the buyer's other waiting
        // logos go.
        None => unnamed_logos(&mut tx, &state.config.jwt_secret, &buyer.email)
            .await?
            .into_iter()
            .map(|(name, _)| name)
            .filter(|name| name != path)
            .collect(),
    };
    let removed = remove_logos(&mut tx, unused).await?;
    tx.commit().await?;
    remove_bytes(state, removed).await;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn a_logo_path_is_good_only_for_the_buyer_it_was_issued_to() {
        let path = new_logo_path(SECRET, "a+b@x.com", "png");
        assert!(path.starts_with("a_b_x.com/logo-") && path.ends_with(".png"), "{path}");
        assert!(issued_to(SECRET, &path, "a+b@x.com"));
        // the other buyer whose folder is the same one
        assert!(!issued_to(SECRET, &path, "a_b@x.com"));
        assert!(!issued_to("another-secret-another-secret-00", &path, "a+b@x.com"));
        // its parts cannot be changed under its signature
        let (folder, file) = path.split_once('/').unwrap();
        let stem = file.strip_prefix("logo-").unwrap().strip_suffix(".png").unwrap();
        let (random, signature) = stem.split_once('-').unwrap();
        for changed in [
            format!("{folder}/logo-{random}-{signature}.jpg"),
            format!("{folder}/logo-{}-{signature}.png", "0".repeat(24)),
            format!("{folder}/logo-{random}-{}.png", "0".repeat(32)),
            format!("{folder}/logo-{random}-{}.png", signature.to_uppercase()),
            format!("{folder}/x/logo-{random}-{signature}.png"),
            format!("{folder}/logo-{random}-{signature}.png/x"),
            format!("{folder}/logo-{random}-{signature}.svg"),
            format!("other/logo-{random}-{signature}.png"),
            "a_b_x.com/logo-1734400000000.png".to_string(),
            String::new(),
        ] {
            assert!(!issued_to(SECRET, &changed, "a+b@x.com"), "{changed}");
        }
        // two paths for one buyer are different files
        assert_ne!(path, new_logo_path(SECRET, "a+b@x.com", "png"));
    }

    #[test]
    fn fields_are_checked_as_the_edge_function_s_schema_checked_them() {
        let body = json!({
            "action": "upsert", "token": "t", "email": "someone@else.com", "id": "x", "logo_path": "x/logo-1.png",
            "business_name": "  Acme Care Pty Ltd  ", "trading_name": "", "abn": null, "prefill_enabled": true,
        });
        let fields = fields_to_save(body.as_object().unwrap()).unwrap();
        assert_eq!(
            Value::Object(fields),
            json!({ "business_name": "Acme Care Pty Ltd", "trading_name": "", "abn": null, "prefill_enabled": true })
        );
        // lengths are counted after trimming, in UTF-16 units as JavaScript counts them
        let ok = json!({ "postcode": format!("  {}  ", "1".repeat(10)), "suburb": "😀".repeat(50) });
        assert!(fields_to_save(ok.as_object().unwrap()).is_ok());
        let bad = json!({
            "postcode": "1".repeat(11), "suburb": "😀".repeat(51), "abn": 12345678901u64,
            "prefill_enabled": null, "website": ["x"], "contact_role": "a\u{0}b",
        });
        assert_eq!(
            fields_to_save(bad.as_object().unwrap()).unwrap_err(),
            json!({ "formErrors": [], "fieldErrors": {
                "postcode": ["Too big: expected string to have <=10 characters"],
                "suburb": ["Too big: expected string to have <=100 characters"],
                "abn": ["Invalid input: expected string, received number"],
                "prefill_enabled": ["Invalid input: expected boolean, received null"],
                "website": ["Invalid input: expected string, received array"],
                "contact_role": ["Invalid input: text with a NUL character"],
            }})
        );
    }
}
