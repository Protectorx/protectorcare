//! `compliance-verify-email`: a compliance-template buyer proves they hold the email they bought with, and gets a
//! 24-hour session token for `compliance-doc-download` and `compliance-business-profile`. Anonymous: the success
//! page after checkout (`/compliance-docs/success`).
//!
//! - `{ action: "request", email }`: emails a 6-digit code (10 minutes, one use) when the email holds an active
//!   entitlement, and answers `{ ok: true, message }` whether or not it does, so the answer cannot be used to find
//!   out who is a customer.
//! - `{ action: "verify", email, code }`: checks the newest unused code for the email. Right: `{ ok: true, token,
//!   email, expires_at, documents }` (`documents`: the active documents the email's entitlements cover, `id`,
//!   `title`, `module`, `category`, by title). Otherwise `{ ok: false, reason, ... }`: `invalid_code` (400, not six
//!   digits), `no_code` (400), `locked` (429, with `locked_until`), `expired` (400), `wrong_code` (200, with
//!   `remaining_attempts` and `locked_until`). Five wrong codes lock the code for 15 minutes.
//!
//! An `action` other than `verify` is a request, as before; an email not shaped `x@y.z` (or with a `%`, a control
//! character, or more than 320 characters) is 400 `invalid email`.
//!
//! Ported from `supabase/functions/compliance-verify-email`. Same requests and answers, except as listed. Codes and
//! tokens are hashed exactly as before (`compliance_identity`), so the edge function's still verify.
//!
//! Different from the edge function, on purpose:
//!
//! - Emails are matched by equality on the lower-cased address, everywhere (entitlements, codes). The edge function
//!   matched with `ilike`, in which `_` stands for any one character: `j_mith@x.com` was sent a code for
//!   `jsmith@x.com`'s purchases, and verifying it returned that buyer's list of documents.
//! - Requests for a code are limited to 5 an hour per network, 3 an hour per email from one network, and 10 an
//!   hour per email from all networks together (any email, customer or not, so the limits say nothing about who is
//!   one). The edge function limited the network only, and believed the first `X-Forwarded-For` entry, which the
//!   sender writes, so anyone could flood an address with codes. The 3 an hour per email from one network is what
//!   keeps one network from using up an address's 10 and so keeping its owner from asking for a code for the hour:
//!   that takes four networks. Codes checked are limited to 20 an hour per network (there was no limit). The
//!   network is the one the hosting layer reports (`CLIENT_IP_HEADER`, an IPv6 /64 as one). An IPv6 network is also
//!   counted as part of its /56 and its /48 (`net::wider_networks`), since one subscriber may hold a /56 or a whole
//!   /48: requests 10 an hour per /56 and 40 per /48, checks 40 per /56 and 160 per /48 (a /56 gets two /64s'
//!   worth, and a /48 four /56s', so where an ISP gives each household its own /56 it takes four of them between
//!   them to use up a /48; where one subscriber can be given /64s in several /56s of one /48, as some mobile carriers
//!   and ISPs number per-device /64s, one subscriber can). All of a request's limits are looked at in one
//!   transaction, each under the lock `check_rate_limit_window` takes (the same key, `worker_auth::RATE_LIMIT_LOCK`,
//!   pinned to the function's definition; narrowest first: the network, its /56, its /48, then the email's), and the
//!   request is counted under all of them only when every one has room: a request refused by one is counted by
//!   none, so a household retrying while its /48 is used up does not use up its own /64's and /56's allowance as
//!   well, and is not held back past the /48's hour, and a request refused for the address (3 from this network, or
//!   10 in all) is counted against no network. It is answered 429: a request as before, `{ error }`; a check `{ ok:
//!   false, reason: "rate_limited" }`. The limits and the answers are the same for any address, customer or not.
//! - Every check is recorded in `compliance_access_attempts` with its real outcome (the edge function recorded
//!   every one as failed). The code's check, its count of wrong attempts, the session and that record are one
//!   transaction, and a code's checks are decided one at a time (its row is locked), so a burst cannot try more
//!   than five.
//! - Hashes are compared in constant time.
//! - A code is hashed for an email that is no customer's too, so the time an answer takes does not tell the two
//!   apart. Hashing runs in the pool kept for anonymous slow hashes; with no turn within 3 seconds the answer is
//!   503 `busy`.
//! - Old rows are removed as it runs, a bounded batch at a time: codes a day after they expired, sessions a week
//!   after they expired, attempt records after a week, of every action, so the `download` records
//!   `compliance-doc-download` writes as well (what migration `20260628030000` suggested; nothing pruned the three
//!   tables).
//! - The code is emailed in-process as tracked platform mail (`tracked_email`, `ref_type` `compliance_email_otp`,
//!   idempotency key `compliance-otp-<code id>`) with the template `compliance-access-code` (`templates`), which
//!   `send-transactional-email` does not send by name; not through another function with the service's key. It
//!   is queued once the answer has been given, so the time an answer takes does not depend on it either (the edge
//!   function answered a customer only after another function had queued the email). An address on the
//!   suppression list, or one the dispatcher could not send to, is not mailed.
//! - Requests are at most 4 KB, arriving within 10 seconds (413 `Request too large`, 408 `Request too slow`).
//!
//! Kept: a code that cannot be emailed is answered exactly as one that was (the failure is logged), so the answer
//! still says nothing about the address; a session is issued only together with the code's use.
//!
//! Open: the network limits count networks, not people. Whoever has many networks (IPv4 addresses from a pool, or
//! IPv6 space beyond one /48) gets each one's allowance; and the households of one /48 share its allowance, so four
//! busy ones can use it up for the hour, or one subscriber alone where it can be given /64s in four /56s of the /48
//! (reconnecting on some mobile carriers), and the others are refused until it frees (with the same answer for
//! everyone). The per-email limits hold whatever the network: an address is sent at most 10 codes an hour.
//!
//! Open, as before: anyone may still lock a buyer's newest code. Five wrong guesses at an address lock its newest
//! code for 15 minutes, from any network (the limits above make it cost a request and five checks, so a network
//! can do it four times an hour; the buyer may ask for a new code, which is not locked, unless four networks have
//! used up the address's requests for the hour). Closing it means counting a check against a code only when it
//! comes from the browser that asked for that code (a random id returned with the request and quoted with the
//! check), which changes what the page sends: an owner decision.
//!
//! Open, as before: a check still tells the two apart. After a request, a guess for a customer's address is
//! `wrong_code` (a code was issued) and for anyone else's `no_code`, so request-then-guess finds out who has bought,
//! within the limits above. Closing it means answering an address that is no customer's as a wrong code, with a
//! count and a lock of its own (as `worker-mobile-pin-verify` does for an address that is no worker's): a decoy
//! code row, which the edge function's test suite says is never written for a non-customer, or a decoy count; and a
//! real customer who mistypes their address would then read "Incorrect code" instead of "request a new one".

use super::compliance_identity::{email_key, js_space, js_trim, otp_hash_for, sha256_hex};
use super::{FnError, SMALL_RECEIVE_LIMIT, SMALL_REQUEST_BYTES, Unread, constant_time_eq, receive};
use crate::net::ClientIp;
use crate::tracked_email::{self, Sender, TrackedEmail};
use crate::{AppState, email_dispatch, templates, worker_auth};
use axum::Json;
use axum::body::Body;
use axum::extract::State;
use axum::http::StatusCode;
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{Map, Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// How long a code can be used, a session lasts, and a code stays locked after too many wrong tries.
const OTP_TTL_MINUTES: i64 = 10;
const SESSION_TTL: &str = "24 hours";
const LOCK: &str = "15 minutes";
/// Wrong codes that lock a code.
pub(crate) const MAX_VERIFY_ATTEMPTS: i32 = 5;
/// Requests for a code in an hour: from one network; for one email from one network; for one email in all.
pub(crate) const REQUESTS_PER_NETWORK: i32 = 5;
pub(crate) const REQUESTS_PER_EMAIL_PER_NETWORK: i32 = 3;
pub(crate) const REQUESTS_PER_EMAIL: i32 = 10;
/// Requests from an IPv6 /56 as a whole (what an ISP commonly gives one household: 256 /64s), so moving from one of
/// its /64s to the next gets it no more than two /64s' worth (a household with two networks in use is not held
/// back).
pub(crate) const REQUESTS_PER_56: i32 = 10;
/// The same for an IPv6 /48 as a whole (what one subscriber may be given whole, and what an ISP may number 256
/// households' /56s from): one /56 can use at most a quarter of it, so where each household has its own /56 it
/// takes four of them between them to use it up (one subscriber who can get /64s in several /56s can alone), and a
/// subscriber holding a whole /48 gets 40 an hour, not 65,536 /64s' worth.
pub(crate) const REQUESTS_PER_48: i32 = 40;
/// Codes one network may have checked in an hour; an IPv6 /56 and /48 as a whole, in the same proportions.
pub(crate) const VERIFIES_PER_NETWORK: i32 = 20;
pub(crate) const VERIFIES_PER_56: i32 = 40;
pub(crate) const VERIFIES_PER_48: i32 = 160;
const HOUR: i32 = 3600;
/// The names the limits are counted under in `rate_limit_log`.
pub(crate) const REQUEST_NETWORK: &str = "compliance-otp-request:network";
pub(crate) const REQUEST_56: &str = "compliance-otp-request:network56";
pub(crate) const REQUEST_48: &str = "compliance-otp-request:network48";
pub(crate) const REQUEST_EMAIL_NETWORK: &str = "compliance-otp-request:email-network";
pub(crate) const REQUEST_EMAIL: &str = "compliance-otp-request:email";
pub(crate) const VERIFY_NETWORK: &str = "compliance-otp-verify:network";
pub(crate) const VERIFY_56: &str = "compliance-otp-verify:network56";
pub(crate) const VERIFY_48: &str = "compliance-otp-verify:network48";
/// Old rows removed per table per call.
const PRUNE_BATCH: i64 = 500;
/// The longest address read (the dispatcher sends to none longer).
const MAX_EMAIL_CHARS: usize = 320;
const SENDER_DOMAIN: &str = "notify.prtcas.com.au";
const TEMPLATE: &str = "compliance-access-code";
const ON_ITS_WAY: &str = "If that email has compliance purchases, a 6-digit code is on its way.";

type Answer = (StatusCode, Json<Value>);

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

fn answer(status: StatusCode, body: Value) -> Answer {
    (status, Json(body))
}

async fn service(state: &AppState) -> Result<Transaction<'_, Postgres>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    super::as_service(&mut tx).await?;
    Ok(tx)
}

/// The edge function's address rule, `/^[^@\s%]+@[^@\s%]+\.[^@\s%]+$/` (JavaScript's `\s`), at most 320
/// characters, and with no control character (the database cannot store a NUL; the edge function failed on one).
pub(crate) fn email_shaped(email: &str) -> bool {
    if email.chars().count() > MAX_EMAIL_CHARS {
        return false;
    }
    let refused = |c: char| c == '@' || c == '%' || js_space(c) || c.is_control();
    let Some((local, domain)) = email.split_once('@') else {
        return false;
    };
    let domain: Vec<char> = domain.chars().collect();
    !local.is_empty()
        && !local.chars().any(refused)
        && !domain.iter().any(|c| refused(*c))
        // a dot with at least one character before and after it
        && domain.len() >= 3
        && domain[1..domain.len() - 1].contains(&'.')
}

fn time(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// `POST /functions/v1/compliance-verify-email`.
pub(crate) async fn handle(State(state): State<AppState>, ip: ClientIp, body: Body) -> Result<Answer, FnError> {
    let body = match receive(body, SMALL_REQUEST_BYTES, SMALL_RECEIVE_LIMIT).await {
        Ok(body) => body,
        Err(Unread::TooLarge) => return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "Request too large")),
        Err(Unread::TooSlow) => return Err(error(StatusCode::REQUEST_TIMEOUT, "Request too slow")),
    };
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid JSON"));
    };
    let email = js_trim(body.get("email").and_then(Value::as_str).unwrap_or_default()).to_lowercase();
    if !email_shaped(&email) {
        return Err(error(StatusCode::BAD_REQUEST, "invalid email"));
    }
    if body.get("action").and_then(Value::as_str) == Some("verify") {
        verify(&state, &ip, &email, &body).await
    } else {
        request(&state, &ip, &email).await
    }
}

fn db(e: sqlx::Error) -> FnError {
    FnError::from(e)
}

/// `(identifier, name, most)` for the network a request came from, narrowest first: the network itself (an IPv4
/// address, an IPv6 /64) under the first name and limit and, for IPv6, its /56 and /48 (`wider`) under the second
/// and third.
fn by_network<'a>(
    ip: &'a ClientIp,
    wider: Option<&'a [String; 2]>,
    limits: [(&'static str, i32); 3],
) -> Vec<(&'a str, &'static str, i32)> {
    let [own, at_56, at_48] = limits;
    let mut counted = vec![(ip.bucket.as_str(), own.0, own.1)];
    if let Some([network_56, network_48]) = wider {
        counted.push((network_56.as_str(), at_56.0, at_56.1));
        counted.push((network_48.as_str(), at_48.0, at_48.1));
    }
    counted
}

/// Whether a request is within every `(identifier, name, most)` for the past hour, all or nothing, in one
/// transaction: each is looked at under the lock `check_rate_limit_window` takes for it (`worker_auth::RATE_LIMIT_LOCK`,
/// the same key, so this and the function take turns on a limit; held to the end, so two requests cannot both take
/// a last place), in turn; only when all have room is the request counted, under every one of them. A request
/// refused by any limit is counted by none, so retrying while a wider network's allowance is used up does not use up
/// a narrower one's (or the address's), and does not hold its sender back once that frees.
async fn within(state: &AppState, limits: &[(&str, &str, i32)]) -> Result<bool, sqlx::Error> {
    let mut tx = service(state).await?;
    for (identifier, name, most) in limits {
        // a statement of its own before the count, so that the count sees what the lock's last holder committed
        sqlx::query(worker_auth::RATE_LIMIT_LOCK)
            .bind(name)
            .bind(identifier)
            .execute(&mut *tx)
            .await?;
        let hits: i64 = sqlx::query_scalar(
            "select count(*) from public.rate_limit_log \
              where identifier = $1 and endpoint = $2 and hit_at > now() - make_interval(secs => $3)",
        )
        .bind(identifier)
        .bind(name)
        .bind(HOUR)
        .fetch_one(&mut *tx)
        .await?;
        if hits >= i64::from(*most) {
            // nothing counted; the locks go with the transaction
            tx.rollback().await?;
            return Ok(false);
        }
    }
    let (identifiers, names): (Vec<&str>, Vec<&str>) = limits.iter().map(|(i, n, _)| (*i, *n)).unzip();
    sqlx::query(
        "insert into public.rate_limit_log (identifier, endpoint) select * from unnest($1::text[], $2::text[])",
    )
    .bind(&identifiers)
    .bind(&names)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

/// What an email asked for from one network is counted under: a hash of both, so the table holds no address.
pub(crate) fn email_network_key(email: &str, network: &str) -> String {
    email_key(&format!("{email}\n{network}"))
}

async fn request(state: &AppState, ip: &ClientIp, email: &str) -> Result<Answer, FnError> {
    let key = email_key(email);
    let pair = email_network_key(email, &ip.bucket);
    let wider = ip.wider();
    // A request refused by any of these is counted by none (`within`): what a network is refused uses up neither its
    // own nor its wider networks' allowance, nor the address's. The same for any address, customer or not.
    let mut limits = by_network(
        ip,
        wider.as_ref(),
        [
            (REQUEST_NETWORK, REQUESTS_PER_NETWORK),
            (REQUEST_56, REQUESTS_PER_56),
            (REQUEST_48, REQUESTS_PER_48),
        ],
    );
    limits.extend([
        (pair.as_str(), REQUEST_EMAIL_NETWORK, REQUESTS_PER_EMAIL_PER_NETWORK),
        (key.as_str(), REQUEST_EMAIL, REQUESTS_PER_EMAIL),
    ]);
    if !within(state, &limits).await.map_err(db)? {
        tracing::warn!(network = %ip.bucket, "compliance access code refused: too many requests");
        return Ok(answer(
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "Too many requests. Please try again later." }),
        ));
    }
    prune(state).await;

    // The code and its hash, for a customer or not: the same work either way.
    let code = format!("{:06}", rand::random_range(0..1_000_000u32));
    let hash = {
        let (code, email) = (code.clone(), email.to_string());
        worker_auth::in_hash_pool(state, move || otp_hash_for(&code, &email))
            .await
            .ok_or_else(|| error(StatusCode::SERVICE_UNAVAILABLE, "busy"))?
    };

    let mut tx = service(state).await.map_err(db)?;
    let entitled: bool = sqlx::query_scalar(
        "select exists (select 1 from public.compliance_doc_entitlements where status = 'active' and lower(email) = $1)",
    )
    .bind(email)
    .fetch_one(&mut *tx)
    .await
    .map_err(db)?;
    sqlx::query(
        "insert into public.compliance_access_attempts (ip_address, action, email, success) values ($1, 'otp_request', $2, $3)",
    )
    .bind(&ip.address)
    .bind(email)
    .bind(entitled)
    .execute(&mut *tx)
    .await
    .map_err(db)?;
    let mut issued = None;
    if entitled {
        let id: Result<Uuid, sqlx::Error> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "insert into public.compliance_email_otps (email, code_hash, expires_at, ip_address) \
             values ($1, $2, now() + interval '{OTP_TTL_MINUTES} minutes', $3) returning id"
        )))
        .bind(email)
        .bind(&hash)
        .bind(&ip.address)
        .fetch_one(&mut *tx)
        .await;
        match id {
            Ok(id) => issued = Some(id),
            Err(e) => {
                tracing::error!(error = %e, "compliance-verify-email: code not issued");
                return Err(error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Could not issue a code. Please try again.",
                ));
            }
        }
    }
    tx.commit().await.map_err(db)?;
    if let Some(id) = issued {
        // Queued after the answer is given (and whether or not the caller is still there), so neither the answer
        // nor the time it takes depends on it.
        let (state, email) = (state.clone(), email.to_string());
        tokio::spawn(async move { send_code(&state, &email, &code, id).await });
    }
    // the same answer whether or not a code was sent
    Ok(answer(StatusCode::OK, json!({ "ok": true, "message": ON_ITS_WAY })))
}

/// Email a code. Nobody waits for it: a failure is logged.
async fn send_code(state: &AppState, email: &str, code: &str, id: Uuid) {
    if !email_dispatch::single_address(email) {
        tracing::warn!(code = %id, "compliance access code not sent: the address is not one the dispatcher can send to");
        return;
    }
    let rendered = templates::compliance_access_code(code, OTP_TTL_MINUTES);
    let mail = TrackedEmail {
        to: email.to_string(),
        from: format!("ProtectorCare <noreply@{SENDER_DOMAIN}>"),
        sender_domain: SENDER_DOMAIN.into(),
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        label: TEMPLATE.into(),
        idempotency_key: format!("compliance-otp-{id}"),
        ref_type: "compliance_email_otp",
        ref_id: id,
        tenant_id: Uuid::nil(),
        resend: false,
        requested_by: Uuid::nil(),
        extra: Map::new(),
    };
    if let Err(why) = queue(state, &mail).await {
        tracing::error!(code = %id, why, "compliance access code NOT queued");
    }
}

/// Queue the code's email, unless the address is on the suppression list.
async fn queue(state: &AppState, mail: &TrackedEmail) -> Result<(), &'static str> {
    let attempt = async {
        let mut tx = service(state).await?;
        let suppressed: bool =
            sqlx::query_scalar("select exists (select 1 from public.suppressed_emails where email = lower($1))")
                .bind(&mail.to)
                .fetch_one(&mut *tx)
                .await?;
        if suppressed {
            sqlx::query(
                "insert into public.email_send_log (message_id, template_name, recipient_email, status, idempotency_key, metadata) \
                 values ($1, $2, $3, 'suppressed', $4, $5)",
            )
            .bind(Uuid::new_v4().to_string())
            .bind(&mail.label)
            .bind(&mail.to)
            .bind(&mail.idempotency_key)
            .bind(json!({ "ref_type": mail.ref_type, "ref_id": mail.ref_id }))
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            return Ok(false);
        }
        tracked_email::enqueue_from(&mut tx, mail, Sender::Platform).await?;
        tx.commit().await?;
        Ok::<_, sqlx::Error>(true)
    };
    match attempt.await {
        Ok(true) => Ok(()),
        Ok(false) => Err("the address is suppressed"),
        Err(e) => {
            tracing::error!(error = %e, "compliance access code: queueing failed");
            tracked_email::record_not_queued(state, mail, "the access code could not be queued").await;
            Err("queueing failed")
        }
    }
}

/// Rows the tables no longer need, a bounded batch of each (rows another call is removing are left to it). A
/// failure is logged and changes nothing else.
async fn prune(state: &AppState) {
    let pruned = async {
        let mut tx = service(state).await?;
        for statement in [
            "delete from public.compliance_email_otps where id in (select id from public.compliance_email_otps \
              where expires_at < now() - interval '1 day' order by expires_at limit $1 for update skip locked)",
            "delete from public.compliance_sessions where id in (select id from public.compliance_sessions \
              where expires_at < now() - interval '7 days' order by expires_at limit $1 for update skip locked)",
            "delete from public.compliance_access_attempts where id in (select id from public.compliance_access_attempts \
              where attempted_at < now() - interval '7 days' order by attempted_at limit $1 for update skip locked)",
        ] {
            sqlx::query(statement).bind(PRUNE_BATCH).execute(&mut *tx).await?;
        }
        tx.commit().await
    };
    if let Err(e) = pruned.await {
        tracing::warn!(error = %e, "compliance-verify-email: old rows were not removed");
    }
}

/// The code as the edge function read it (`String(code ?? '').trim()`), for a string or a whole number.
fn code_of(body: &Value) -> String {
    match body.get("code") {
        Some(Value::String(s)) => js_trim(s).to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

/// The newest unused code for an email, locked: `(id, hash, expired, wrong tries, locked until, still locked)`.
type Code = (Uuid, String, bool, i32, Option<DateTime<Utc>>, bool);

async fn verify(state: &AppState, ip: &ClientIp, email: &str, body: &Value) -> Result<Answer, FnError> {
    let code = code_of(body);
    if !(code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit())) {
        return Ok(answer(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "reason": "invalid_code" }),
        ));
    }
    let wider = ip.wider();
    let limits = by_network(
        ip,
        wider.as_ref(),
        [
            (VERIFY_NETWORK, VERIFIES_PER_NETWORK),
            (VERIFY_56, VERIFIES_PER_56),
            (VERIFY_48, VERIFIES_PER_48),
        ],
    );
    if !within(state, &limits).await.map_err(db)? {
        tracing::warn!(network = %ip.bucket, "compliance access code check refused: too many from this network");
        return Ok(answer(
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "ok": false, "reason": "rate_limited" }),
        ));
    }
    prune(state).await;
    // hashed before any lock is taken: it is slow on purpose
    let hash = {
        let (code, email) = (code.clone(), email.to_string());
        worker_auth::in_hash_pool(state, move || otp_hash_for(&code, &email))
            .await
            .ok_or_else(|| error(StatusCode::SERVICE_UNAVAILABLE, "busy"))?
    };

    let mut tx = service(state).await.map_err(db)?;
    // this code's checks, one at a time
    let found: Option<Code> = sqlx::query_as(
        "select id, code_hash, expires_at < now(), failed_attempts, locked_until, coalesce(locked_until > now(), false) \
           from public.compliance_email_otps where lower(email) = $1 and consumed_at is null \
          order by created_at desc limit 1 for update",
    )
    .bind(email)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db)?;
    let (outcome, success) = match found {
        None => (
            answer(StatusCode::BAD_REQUEST, json!({ "ok": false, "reason": "no_code" })),
            false,
        ),
        Some((_, _, _, _, locked_until, true)) => (
            answer(
                StatusCode::TOO_MANY_REQUESTS,
                json!({ "ok": false, "reason": "locked", "locked_until": locked_until.map(time) }),
            ),
            false,
        ),
        Some((_, _, true, _, _, _)) => (
            answer(StatusCode::BAD_REQUEST, json!({ "ok": false, "reason": "expired" })),
            false,
        ),
        Some((id, stored, _, failed, _, _)) if !constant_time_eq(hash.as_bytes(), stored.as_bytes()) => {
            let failed = failed.saturating_add(1);
            let locked_until: Option<DateTime<Utc>> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "update public.compliance_email_otps \
                    set failed_attempts = $2, \
                        locked_until = case when $2 >= {MAX_VERIFY_ATTEMPTS} then now() + interval '{LOCK}' end \
                  where id = $1 returning locked_until"
            )))
            .bind(id)
            .bind(failed)
            .fetch_one(&mut *tx)
            .await
            .map_err(db)?;
            (
                answer(
                    StatusCode::OK,
                    json!({
                        "ok": false,
                        "reason": "wrong_code",
                        "remaining_attempts": (MAX_VERIFY_ATTEMPTS - failed).max(0),
                        "locked_until": locked_until.map(time),
                    }),
                ),
                false,
            )
        }
        Some((id, ..)) => match open_session(&mut tx, ip, email, id).await {
            Ok(opened) => (answer(StatusCode::OK, opened), true),
            Err(e) => {
                tracing::error!(error = %e, "compliance-verify-email: session not issued");
                return Ok(answer(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "ok": false, "reason": "session_failed" }),
                ));
            }
        },
    };
    sqlx::query(
        "insert into public.compliance_access_attempts (ip_address, action, email, success) values ($1, 'otp_verify', $2, $3)",
    )
    .bind(&ip.address)
    .bind(email)
    .bind(success)
    .execute(&mut *tx)
    .await
    .map_err(db)?;
    tx.commit().await.map_err(db)?;
    Ok(outcome)
}

/// A right code: a 24-hour session (its token kept only as a hash), the code used, and the buyer's documents.
async fn open_session(
    tx: &mut Transaction<'_, Postgres>,
    ip: &ClientIp,
    email: &str,
    code: Uuid,
) -> Result<Value, sqlx::Error> {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes);
    let token = hex::encode(bytes);
    let expires_at: DateTime<Utc> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "insert into public.compliance_sessions (email, token_hash, expires_at, ip_address) \
         values ($1, $2, now() + interval '{SESSION_TTL}', $3) returning expires_at"
    )))
    .bind(email)
    .bind(sha256_hex(&token))
    .bind(&ip.address)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("update public.compliance_email_otps set consumed_at = now() where id = $1")
        .bind(code)
        .execute(&mut **tx)
        .await?;
    let documents: Value = sqlx::query_scalar(
        "select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'title', d.title, 'module', d.module, \
                                                      'category', d.category) order by d.title), '[]'::jsonb) \
           from public.compliance_documents d \
          where d.is_active and exists ( \
                select 1 from public.compliance_doc_entitlements e \
                 where e.status = 'active' and lower(e.email) = $1 \
                   and (e.scope = 'bundle_both' \
                        or (e.scope = 'bundle_core' and d.module in ('core', 'both')) \
                        or (e.scope = 'bundle_sda' and d.module in ('sda', 'both')) \
                        or (e.scope = 'document' and e.document_id = d.id)))",
    )
    .bind(email)
    .fetch_one(&mut **tx)
    .await?;
    Ok(json!({
        "ok": true,
        "token": token,
        "email": email,
        "expires_at": time(expires_at),
        "documents": documents,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails_are_shaped_as_the_edge_function_required() {
        for ok in [
            "a@b.co",
            "j_smith@outlook.com",
            "first.last+tag@example.com.au",
            "a@.b.c",
            "x@y.z",
            "dana.o'neil@care.example.com.au",
        ] {
            assert!(email_shaped(ok), "{ok}");
        }
        for bad in [
            "",
            "a",
            "a@b",
            "@b.co",
            "a@.co",
            "a@b.",
            "a@@b.co",
            "a@b@c.co",
            "a b@c.co",
            "a@b .co",
            "a%@b.co",
            "a@b%.co",
            "a\u{a0}b@c.co",
            "a@b.c\u{feff}o",
            "a\u{0}b@x.co",
            "a@x\u{1}.co",
            "a\u{7f}@x.co",
            "a@x.c\u{85}o",
        ] {
            assert!(!email_shaped(bad), "{bad:?}");
        }
        assert!(!email_shaped(&format!("{}@example.com", "a".repeat(400))));
    }

    #[test]
    fn an_email_from_a_network_is_counted_apart_and_holds_no_address() {
        let key = email_network_key("a@example.com", "10.0.0.1");
        assert_eq!(key.len(), 64);
        assert!(!key.contains("example") && !key.contains("10.0.0.1"));
        assert_ne!(key, email_network_key("a@example.com", "10.0.0.2"));
        assert_ne!(key, email_network_key("b@example.com", "10.0.0.1"));
        assert_ne!(key, email_key("a@example.com"));
    }

    #[test]
    fn an_ipv6_network_is_counted_with_its_56_and_48_narrowest_first() {
        let names = [("own", 1), ("56", 2), ("48", 3)];
        let ip = |address: &str, bucket: &str| ClientIp {
            address: address.into(),
            bucket: bucket.into(),
        };
        let v6 = ip("2001:db8:a:1ff::9", "2001:db8:a:1ff::/64");
        let wider = v6.wider();
        assert_eq!(
            by_network(&v6, wider.as_ref(), names),
            [
                ("2001:db8:a:1ff::/64", "own", 1),
                ("2001:db8:a:100::/56", "56", 2),
                ("2001:db8:a::/48", "48", 3)
            ]
        );
        let v4 = ip("203.0.113.7", "203.0.113.7");
        assert_eq!(by_network(&v4, v4.wider().as_ref(), names), [("203.0.113.7", "own", 1)]);
        // several households of a /48 are needed to use it up, and a /56 gets more than one /64
        for (own, at_56, at_48) in [
            (REQUESTS_PER_NETWORK, REQUESTS_PER_56, REQUESTS_PER_48),
            (VERIFIES_PER_NETWORK, VERIFIES_PER_56, VERIFIES_PER_48),
        ] {
            assert!(own < at_56 && at_48 >= 4 * at_56, "{own} {at_56} {at_48}");
        }
    }

    #[test]
    fn a_code_is_read_as_the_edge_function_read_it() {
        assert_eq!(code_of(&json!({ "code": " 042137 " })), "042137");
        assert_eq!(code_of(&json!({ "code": 123456 })), "123456");
        assert_eq!(code_of(&json!({ "code": null })), "");
        assert_eq!(code_of(&json!({})), "");
    }
}
