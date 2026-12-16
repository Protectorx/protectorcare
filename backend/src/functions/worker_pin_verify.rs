//! `worker-mobile-pin-verify`: a worker signs in to the phone app, or unlocks it, with their email and 4-digit PIN,
//! and gets a 30-day PIN session.
//!
//! Ported from `supabase/functions/worker-mobile-pin-verify`. Same request (`{ email, pin }`, anonymous) and the
//! same answers: `{ ok, reason, remaining_attempts, locked_until, session }`, where `reason` is `ok`, `wrong_pin`
//! or `locked`; 429 `rate_limited` past the per-network limit; 403 `suspended` when the PIN is right but the
//! worker's app access is suspended. The PIN is hashed as before (`worker_auth`), so stored PINs still verify, and
//! `worker_mobile_verify_pin` keeps its lockout (5 wrong PINs lock the worker for 15 minutes).
//!
//! Different from the edge function, on purpose:
//!
//! - The per-network limit (20 failed attempts in 15 minutes) counts the network the hosting layer reports
//!   (`CLIENT_IP_HEADER`), not the first `X-Forwarded-For` entry, which the sender writes. It is exact: the count
//!   and the record of the attempt are one step under a lock on the network, so a burst cannot get past it. It
//!   counts failed attempts only (a right PIN is not held against a facility's shared Wi-Fi), and rows over a day
//!   old are removed as it goes.
//! - An email with no worker behind it (none, a former or deleted employee, or one who has not set a PIN) answers
//!   in the same shape and sequence as a worker's wrong PINs, and costs the same work: `wrong_pin` with the
//!   attempts left, then `locked` with a time after five, counted per address (a hash of it in `rate_limit_log`).
//!   The edge function answered `invalid_credentials` at once, which told anyone which addresses were workers'.
//!   Not exactly as a worker: a worker's count is kept until their next right PIN, which the stand-in cannot know
//!   of, so it forgets its failures after a day, as for a worker who signs in daily. A first try at a worker who
//!   has mistyped since their last sign-in, or tries spread over days, can still tell the two apart.
//! - An email on more than one active employee's record with a PIN is answered as an email with no worker behind
//!   it, and no PIN is checked, unless the app names one of those records as the worker this phone last signed in
//!   as (`last_employee_id`, optional; then that record alone is checked). Emails are not unique: nothing in the
//!   schema stops two records, in one organisation or two, from holding the same address, and anyone can put an
//!   address on a record of their own: staff on their organisation's records, and any worker on their own
//!   (`worker_mobile_update_details` refuses only an address on another record of the worker's own organisation).
//!   The edge function took either record (`worker_mobile_lookup_by_email`, `LIMIT 1` with no order); any choice
//!   made from the records themselves could be steered by whoever wrote the other one, but what a worker's own
//!   phone remembers cannot be set by anyone else. Without it (another phone, or the app's storage cleared) the
//!   worker cannot sign in with a PIN until the other record goes or an invite sets the app up on that phone.
//!   Open: this rule lets a PIN-enrolled worker learn whether an address belongs to a PIN-enrolled worker
//!   anywhere on the platform (put it on their own record, then sign in without naming their record: their own
//!   PIN works only if no one else holds the address). Closing it needs worker emails with a PIN to be unique
//!   across organisations, or the app always to name its worker.
//! - Wrong PINs for one worker sent at the same moment are decided one after another (the worker's credential row
//!   is locked), so a burst cannot test more than the five PINs the lockout allows.
//! - An email is required. The `employee_id` form is gone: the app never used it, it salted the hash with the
//!   id exactly as typed (an uppercase id could never match and only used up the worker's attempts), and it let
//!   anyone holding an employee id lock that worker out or learn whether they had set a PIN. (`last_employee_id`
//!   only chooses between records that hold the email; the hash is salted with the record's own id.)
//! - PINs are hashed in a pool of their own, a bounded number at once; a sign-in that gets no turn within 3
//!   seconds is answered 503 `busy`, and is not counted against the network.
//! - One worker (or one address that is no worker's, counted the same way) gets at most 30 PIN checks in 15
//!   minutes, right or wrong, counted before the PIN is hashed; past that, 429 `rate_limited`, not counted against
//!   the network. The network's limit counts failures only, so without this one a single known PIN could keep the
//!   hashing pool full, and add a 30-day session each time, without end.
//!
//! Kept: `suspended` is said only once the PIN is right; each sign-in issues a new session and leaves the worker's
//! other sessions as they are.

use super::{FnError, SMALL_REQUEST_BYTES, raised, read_body};
use crate::net::ClientIp;
use crate::{AppState, worker_auth};
use axum::Json;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// Failed attempts one network may make in the window.
pub(crate) const MAX_FAILED_PER_NETWORK: i64 = 20;
const WINDOW: &str = "15 minutes";
/// How many wrong PINs lock a worker (`worker_mobile_verify_pin`), and for how long.
const LOCK_AFTER: i32 = 5;
const DECOY_ENDPOINT: &str = "worker-pin-decoy";
/// PIN checks one worker (or one address that is no worker's) may have in the window, right or wrong: a known PIN
/// cannot keep the hashing pool full or add sessions without end. Far above what a worker unlocking their phone
/// needs; wrong PINs lock the worker after five anyway.
const CHECKS_PER_SUBJECT: i32 = 30;
const CHECK_WINDOW_SECONDS: i32 = 15 * 60;
const CHECK_ENDPOINT: &str = "worker-pin-check";

fn error(status: StatusCode, message: &str) -> FnError {
    FnError::new(status, message, None)
}

fn db(e: sqlx::Error) -> FnError {
    tracing::error!(error = %e, "worker-mobile-pin-verify failed on a database error");
    error(StatusCode::INTERNAL_SERVER_ERROR, "verify failed")
}

/// An address of the shape the app itself requires (`x@y.z`, no spaces).
pub(crate) fn email_shaped(email: &str) -> bool {
    let mut parts = email.split('@');
    let (Some(local), Some(domain), None) = (parts.next(), parts.next(), parts.next()) else {
        return false;
    };
    let dot_inside = domain
        .char_indices()
        .any(|(i, c)| c == '.' && i > 0 && i + 1 < domain.len());
    !local.is_empty() && dot_inside && !email.chars().any(char::is_whitespace) && email.chars().count() <= 320
}

/// The key an address that is no worker's is counted under: a hash, so the table holds no addresses.
fn decoy_key(email: &str) -> String {
    hex::encode(Sha256::digest(
        format!("pc-worker-pin-decoy-v1:{}", email.to_lowercase()).as_bytes(),
    ))
}

/// `POST /functions/v1/worker-mobile-pin-verify` with `{ email, pin, last_employee_id? }`.
pub(crate) async fn handle(
    State(state): State<AppState>,
    ip: ClientIp,
    headers: HeaderMap,
    request: Request,
) -> Result<(StatusCode, Json<Value>), FnError> {
    let Some(body) = read_body(request, SMALL_REQUEST_BYTES).await else {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "Request too large"));
    };
    let Ok(body) = serde_json::from_slice::<Value>(&body) else {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid JSON"));
    };
    let pin = body.get("pin").and_then(Value::as_str).unwrap_or_default();
    if !worker_auth::valid_pin(pin) {
        return Err(error(StatusCode::BAD_REQUEST, "pin must be 4 digits"));
    }
    let email = body
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string();
    if email.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, "email required"));
    }
    if !email_shaped(&email) {
        return Err(error(StatusCode::BAD_REQUEST, "invalid email"));
    }
    // The worker this phone last signed in as, as the app remembers it. Only a choice between records that share
    // the address: it signs no one in by itself, so anything that is not an id is passed over.
    let last_employee = body
        .get("last_employee_id")
        .and_then(Value::as_str)
        .and_then(|id| Uuid::parse_str(id.trim()).ok());

    // 1. The network's allowance, counted and recorded in one step.
    let Some(attempt) = reserve_attempt(&state, &ip.bucket).await.map_err(db)? else {
        tracing::warn!(network = %ip.bucket, "worker PIN sign-in refused: too many failed attempts from this network");
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "reason": "rate_limited", "remaining_attempts": 0, "locked_until": null })),
        ));
    };

    // 2. The worker, and the PIN's hash: for an address that is no worker's, the same work against a stand-in.
    let decoy = decoy_key(&email);
    let (employee, within) = {
        let mut tx = state.pool.begin().await.map_err(db)?;
        super::as_service(&mut tx).await.map_err(db)?;
        // the phone's own worker first, if it is one of them
        let found: Vec<Uuid> = sqlx::query_scalar(
            "select e.id from public.employees e \
               join public.worker_mobile_credentials c on c.employee_id = e.id \
              where lower(e.email) = lower($1) and e.is_active and e.deleted_at is null \
              order by e.id = $2 desc nulls last, e.id limit 2",
        )
        .bind(&email)
        .bind(last_employee)
        .fetch_all(&mut *tx)
        .await
        .map_err(db)?;
        let employee = match found[..] {
            [one] => Some(one),
            [] => None,
            // Emails are not unique, and anyone can put an address on a record of their own and have it given a
            // PIN: no choice made from the records is safe from whoever wrote the other one. What the worker's own
            // phone remembers is.
            [first, ..] if Some(first) == last_employee => Some(first),
            _ => {
                tracing::warn!(
                    employees = ?found,
                    "worker PIN sign-in: the address is on more than one worker's record with a PIN, and the app named none of them; answered as no worker's"
                );
                None
            }
        };
        // this worker's (or this address's) checks in the window, right or wrong, counted before any hashing
        let subject = employee.map_or_else(|| decoy.clone(), |id| id.to_string());
        let within = worker_auth::within_limit(
            &mut tx,
            &subject,
            CHECK_ENDPOINT,
            CHECKS_PER_SUBJECT,
            CHECK_WINDOW_SECONDS,
        )
        .await
        .map_err(db)?;
        tx.commit().await.map_err(db)?;
        (employee, within)
    };
    if !within {
        // not an attempt: nothing was checked
        release_attempt(&state, attempt).await.map_err(db)?;
        tracing::warn!("worker PIN sign-in refused: too many PIN checks for one worker or address");
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "ok": false, "reason": "rate_limited", "remaining_attempts": 0, "locked_until": null })),
        ));
    }
    let salt_id = match employee {
        Some(id) => id.to_string(),
        None => decoy[..36].to_string(),
    };
    let Some(pin_hash) = worker_auth::pin_hash(&state, pin, &salt_id).await else {
        // not an attempt: nothing was checked
        release_attempt(&state, attempt).await.map_err(db)?;
        return Err(error(StatusCode::SERVICE_UNAVAILABLE, "busy"));
    };

    // 3. Checked, and on a right PIN a session issued, in one transaction.
    let mut tx = state.pool.begin().await.map_err(db)?;
    super::as_service(&mut tx).await.map_err(db)?;
    // wrong PINs for one worker are decided one after another, so the lockout counts every one
    let credential = match employee {
        Some(id) => sqlx::query_scalar::<_, Uuid>(
            "select employee_id from public.worker_mobile_credentials where employee_id = $1 for update",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db)?,
        None => None,
    };
    let outcome = match credential {
        Some(id) => {
            let (ok, reason, remaining, locked_until): (Option<bool>, Option<String>, Option<i32>, Option<Value>) =
                sqlx::query_as(
                    "select v.ok, v.reason, v.remaining_attempts, to_jsonb(v.locked_until) \
                       from public.worker_mobile_verify_pin($1, $2) v",
                )
                .bind(id)
                .bind(&pin_hash)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db)?
                .unwrap_or((None, None, None, None));
            let ok = ok == Some(true);
            Outcome {
                ok,
                reason: reason.unwrap_or_else(|| if ok { "ok" } else { "unknown" }.into()),
                remaining: json!(remaining.unwrap_or(0)),
                locked_until: locked_until.unwrap_or(Value::Null),
                employee: Some(id),
            }
        }
        None => decoy_outcome(&mut tx, &decoy).await.map_err(db)?,
    };
    // a right PIN is not a failure; anything else counts against the network
    sqlx::query("update public.worker_mobile_pin_ip_attempts set success = $2, employee_id = $3 where id = $1")
        .bind(attempt)
        .bind(outcome.ok)
        .bind(outcome.employee)
        .execute(&mut *tx)
        .await
        .map_err(db)?;

    let mut session = Value::Null;
    if let (true, Some(employee)) = (outcome.ok, outcome.employee) {
        let device = json!({ "ua": worker_auth::user_agent(&headers), "via": "pin" });
        // a savepoint: a suspended worker gets no session, but the right PIN still resets their attempts
        let mut issue = sqlx::Acquire::begin(&mut *tx).await.map_err(db)?;
        let issued: Result<(String, Value), sqlx::Error> = sqlx::query_as(
            "select session_token, to_jsonb(expires_at) from public.worker_mobile_issue_session($1, $2)",
        )
        .bind(employee)
        .bind(&device)
        .fetch_one(&mut *issue)
        .await;
        match issued {
            Ok((token, expires_at)) => {
                issue.commit().await.map_err(db)?;
                session = json!({ "token": token, "expires_at": expires_at, "employee_id": employee });
            }
            Err(e) if raised(&e, "worker_app_suspended") => {
                issue.rollback().await.map_err(db)?;
                tx.commit().await.map_err(db)?;
                // Portals -> Suspend; said only to someone who knows the PIN
                return Ok((
                    StatusCode::FORBIDDEN,
                    Json(
                        json!({ "ok": false, "reason": "suspended", "remaining_attempts": null, "locked_until": null }),
                    ),
                ));
            }
            Err(e) => {
                tracing::error!(error = %e, "worker-mobile-pin-verify: session not issued");
                return Err(error(StatusCode::INTERNAL_SERVER_ERROR, "session issue failed"));
            }
        }
    }
    tx.commit().await.map_err(db)?;
    Ok((
        StatusCode::OK,
        Json(json!({
            "ok": outcome.ok,
            "reason": outcome.reason,
            "remaining_attempts": outcome.remaining,
            "locked_until": outcome.locked_until,
            "session": session,
        })),
    ))
}

/// An attempt that was not checked after all (no turn to hash, or the worker's checks used up): not held against
/// the network.
async fn release_attempt(state: &AppState, attempt: i64) -> Result<(), sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    super::as_service(&mut tx).await?;
    sqlx::query("delete from public.worker_mobile_pin_ip_attempts where id = $1")
        .bind(attempt)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

struct Outcome {
    ok: bool,
    reason: String,
    remaining: Value,
    locked_until: Value,
    employee: Option<Uuid>,
}

/// One more attempt from this network, if it has failed fewer than `MAX_FAILED_PER_NETWORK` times in the window:
/// the attempt's row, recorded as failed until the PIN is found right. `None`: the network is over its limit.
/// Counted and recorded under a lock on the network, so attempts at the same moment are decided one at a time.
async fn reserve_attempt(state: &AppState, network: &str) -> Result<Option<i64>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    super::as_service(&mut tx).await?;
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('worker-pin-network:' || $1, 0))")
        .bind(network)
        .execute(&mut *tx)
        .await?;
    // rows the limit no longer looks at, a batch at a time (another request's batch is left to it)
    sqlx::query(
        "delete from public.worker_mobile_pin_ip_attempts where id in ( \
           select id from public.worker_mobile_pin_ip_attempts where attempted_at < now() - interval '1 day' \
            order by id limit 500 for update skip locked)",
    )
    .execute(&mut *tx)
    .await?;
    let failed: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "select count(*) from public.worker_mobile_pin_ip_attempts \
          where ip_address = $1 and not success and attempted_at > now() - interval '{WINDOW}'"
    )))
    .bind(network)
    .fetch_one(&mut *tx)
    .await?;
    if failed >= MAX_FAILED_PER_NETWORK {
        // a refused attempt is not counted, or the limit would never lift while someone keeps trying
        tx.commit().await?;
        return Ok(None);
    }
    let id: i64 = sqlx::query_scalar(
        "insert into public.worker_mobile_pin_ip_attempts (ip_address, success) values ($1, false) returning id",
    )
    .bind(network)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(id))
}

/// For an address that is no worker's: the answer a worker's wrong PIN would get, from a lockout kept for the
/// address as `worker_mobile_verify_pin` keeps one for a worker. Each counted failure is a row in `rate_limit_log`;
/// five lock the address for 15 minutes from the fifth, and while locked nothing more is counted. A worker's count
/// is cleared by their next right PIN; an address with no worker never has one, so its failures are forgotten
/// after a day instead (a worker who signs in daily; never forgetting would instead set it apart from every
/// worker who uses the app).
async fn decoy_outcome(tx: &mut Transaction<'_, Postgres>, key: &str) -> Result<Outcome, sqlx::Error> {
    sqlx::query("select pg_advisory_xact_lock(hashtextextended('worker-pin-decoy:' || $1, 0))")
        .bind(key)
        .execute(&mut **tx)
        .await?;
    sqlx::query("delete from public.rate_limit_log where endpoint = $1 and identifier = $2 and hit_at <= now() - interval '1 day'")
        .bind(DECOY_ENDPOINT)
        .bind(key)
        .execute(&mut **tx)
        .await?;
    let (failures, locked_until, still_locked): (i64, Option<Value>, bool) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "select count(*), to_jsonb(max(hit_at) + interval '{WINDOW}'), coalesce(max(hit_at) + interval '{WINDOW}' > now(), false) \
           from public.rate_limit_log where endpoint = $1 and identifier = $2"
    )))
    .bind(DECOY_ENDPOINT)
    .bind(key)
    .fetch_one(&mut **tx)
    .await?;
    let locked = |until: Value| Outcome {
        ok: false,
        reason: "locked".into(),
        remaining: json!(0),
        locked_until: until,
        employee: None,
    };
    if failures >= i64::from(LOCK_AFTER) && still_locked {
        return Ok(locked(locked_until.unwrap_or(Value::Null)));
    }
    // counted at the transaction's time, as the worker's own lockout is
    let until: Value = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "insert into public.rate_limit_log (identifier, endpoint, hit_at) values ($1, $2, now()) \
         returning to_jsonb(hit_at + interval '{WINDOW}')"
    )))
    .bind(key)
    .bind(DECOY_ENDPOINT)
    .fetch_one(&mut **tx)
    .await?;
    let failures = failures + 1;
    if failures >= i64::from(LOCK_AFTER) {
        return Ok(locked(until));
    }
    Ok(Outcome {
        ok: false,
        reason: "wrong_pin".into(),
        remaining: json!(i64::from(LOCK_AFTER) - failures),
        locked_until: Value::Null,
        employee: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn emails_are_shaped_as_the_app_requires() {
        for ok in ["a@b.co", "first.last+tag@example.com.au", "x@y.z"] {
            assert!(email_shaped(ok), "{ok}");
        }
        for bad in [
            "", "a", "a@b", "@b.co", "a@.co", "a@b.", "a@@b.co", "a@b@c.co", "a b@c.co", "a@b .co",
        ] {
            assert!(!email_shaped(bad), "{bad}");
        }
        assert!(!email_shaped(&format!("{}@example.com", "a".repeat(400))));
    }

    #[test]
    fn decoy_keys_do_not_depend_on_case_and_hold_no_address() {
        assert_eq!(decoy_key("Worker@Example.com"), decoy_key("worker@example.com"));
        assert_ne!(decoy_key("a@example.com"), decoy_key("b@example.com"));
        assert_eq!(decoy_key("a@example.com").len(), 64);
        assert!(!decoy_key("a@example.com").contains("example"));
    }
}
