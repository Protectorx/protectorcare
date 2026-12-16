//! The family contact behind a request, shared by the family portal's functions (`family-portal-data`,
//! `family-portal-chat`, `family-portal-feedback`), and the family access token and link (`send-family-access`).
//! `family-verify`, when it is ported, uses the same token and link.
//!
//! A family contact is one `family_portal_users` row. A request names it in one of two ways, tried in this order,
//! exactly as the edge functions did:
//!
//! 1. A signed-in family login: a token this service signed, whose session is still live, for a login linked
//!    (`user_id`) to an active, approved, unrevoked, unexpired row (the same validity as the phone portal's
//!    `_mportal_viewer`). A login linked to several such rows gets the newest, as before.
//! 2. Otherwise a legacy access token in the body (`access_token`), checked by `family_portal_user_from_token`
//!    (the stored hash, and the same validity rules), run as the service: the function is the service's only.
//!
//! The app's public key is anonymous. A login with no valid row, a session that has ended, or a token this service
//! did not sign falls through to the body's access token, as before (it was `auth.getUser`, then the token).
//!
//! An access token that names no contact is counted against the network it came from (the `ClientIp` bucket):
//! after `INVALID_TOKENS_PER_NETWORK` in a minute, that network's access tokens are not looked up until the minute
//! has passed (429). Tokens are random UUIDs, so a network sending that many wrong ones is guessing or flooding;
//! the edge functions looked up every one. Valid tokens and signed-in logins are not counted.
//!
//! What follows runs as the service (`service_role`), because a token holder has no login for the schema's
//! policies to recognise. Each function therefore scopes every read and write to the contact's own organisation
//! and participant itself.

use super::{FnError, as_service, service_transaction};
use crate::{AppState, auth::Caller, error::ApiError};
use axum::http::StatusCode;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

/// The columns every function reads about the contact, from `family_portal_users f`.
const CONTACT: &str = "f.id, f.tenant_id, f.client_id, f.name, f.relationship, f.access_scope, \
                       f.access_scope_set_at is not null";

/// A row a login may act through: active, approved, not withdrawn, not expired.
const VALID: &str = "f.is_active = true and f.revoked_at is null and f.approval_status = 'approved' \
                     and (f.expires_at is null or f.expires_at > now())";

/// An access token longer than this is not one the service issued (they are UUIDs); it is refused unread.
const MAX_TOKEN_CHARS: usize = 256;

/// Access tokens naming no contact that one network may send in `INVALID_TOKEN_WINDOW_SECONDS` before its tokens
/// are no longer looked up. Generous: a page left open on a withdrawn token polls the chat 12 times a minute.
const INVALID_TOKENS_PER_NETWORK: i32 = 60;
const INVALID_TOKEN_WINDOW_SECONDS: i32 = 60;
const INVALID_TOKEN_ENDPOINT: &str = "family-portal:invalid-token";

/// How long an issued access token works.
pub(crate) const TOKEN_DAYS: i32 = 90;

pub(crate) struct FamilyUser {
    pub id: Uuid,
    pub tenant_id: Uuid,
    /// The participant. A record with none (a guardian-only record) has nothing to show or rate.
    pub client_id: Option<Uuid>,
    pub name: String,
    pub relationship: Option<String>,
    pub access_scope: String,
    /// Whether the participant has made their sharing choice (`access_scope_set_at`).
    pub scope_decided: bool,
}

type Row = (Uuid, Uuid, Option<Uuid>, String, Option<String>, String, bool);

impl From<Row> for FamilyUser {
    fn from((id, tenant_id, client_id, name, relationship, access_scope, scope_decided): Row) -> Self {
        Self {
            id,
            tenant_id,
            client_id,
            name,
            relationship,
            access_scope,
            scope_decided,
        }
    }
}

/// Who a request comes from.
pub(crate) enum Family<'a> {
    /// The contact, with a transaction as the service to do the work in.
    Contact(FamilyUser, Transaction<'a, Postgres>),
    /// Neither a signed-in contact nor an access token: 400 `Missing authentication`.
    Missing,
    /// An access token that names no valid contact: 401 `Invalid or expired token`.
    Invalid,
    /// An access token from a network that has sent too many invalid ones lately: 429, not looked up.
    Limited,
}

impl<'a> Family<'a> {
    /// The contact and its transaction, or the edge functions' answer for a request that names none.
    pub(crate) fn contact(self) -> Result<(FamilyUser, Transaction<'a, Postgres>), FnError> {
        match self {
            Family::Contact(user, tx) => Ok((user, tx)),
            Family::Missing => Err(FnError::new(StatusCode::BAD_REQUEST, "Missing authentication", None)),
            Family::Invalid => Err(FnError::new(StatusCode::UNAUTHORIZED, "Invalid or expired token", None)),
            Family::Limited => Err(FnError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many attempts — please try again in a minute.",
                None,
            )),
        }
    }
}

/// The family contact a request comes from (see the module's notes). `network` is the caller's network
/// (`ClientIp::bucket`); `access_token` the body's field; `min_token_chars` the shortest the function accepts
/// (`family-portal-data` asked for at least 10).
pub(crate) async fn resolve<'a>(
    state: &'a AppState,
    caller: Result<Caller, ApiError>,
    network: &str,
    access_token: Option<&Value>,
    min_token_chars: usize,
) -> Result<Family<'a>, sqlx::Error> {
    // 1. A signed-in family login, while its session is live.
    if let Some(who) = caller.ok().and_then(|c| c.signed_in)
        && let Some(mut tx) = service_transaction(state, who).await?
    {
        let sql = format!(
            "select {CONTACT} from public.family_portal_users f where f.user_id = $1 and {VALID} \
              order by f.created_at desc limit 1"
        );
        let row: Option<Row> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
            .bind(who.user_id)
            .fetch_optional(&mut *tx)
            .await?;
        if let Some(row) = row {
            return Ok(Family::Contact(row.into(), tx));
        }
    }

    // 2. A legacy access token in the body.
    let token = match access_token {
        Some(Value::String(t)) if t.chars().count() >= min_token_chars.max(1) => t,
        _ => return Ok(Family::Missing),
    };
    if token.chars().count() > MAX_TOKEN_CHARS || token.contains('\0') {
        return Ok(Family::Invalid);
    }
    let mut tx = state.pool.begin().await?;
    as_service(&mut tx).await?;
    let blocked: bool = sqlx::query_scalar(
        "select count(*) >= $3 from public.rate_limit_log \
          where identifier = $1 and endpoint = $2 and hit_at > now() - make_interval(secs => $4)",
    )
    .bind(network)
    .bind(INVALID_TOKEN_ENDPOINT)
    .bind(i64::from(INVALID_TOKENS_PER_NETWORK))
    .bind(f64::from(INVALID_TOKEN_WINDOW_SECONDS))
    .fetch_one(&mut *tx)
    .await?;
    if blocked {
        return Ok(Family::Limited);
    }
    let sql = format!(
        "select {CONTACT} from public.family_portal_user_from_token($1) t \
           join public.family_portal_users f on f.id = t.user_id"
    );
    let row: Option<Row> = sqlx::query_as(sqlx::AssertSqlSafe(sql))
        .bind(token)
        .fetch_optional(&mut *tx)
        .await?;
    match row {
        Some(row) => Ok(Family::Contact(row.into(), tx)),
        None => {
            // Counted against the network (never past the allowance: `check_rate_limit_window` stops recording
            // there), and committed, since the request itself is refused.
            sqlx::query("select public.check_rate_limit_window($1, $2, $3, $4)")
                .bind(network)
                .bind(INVALID_TOKEN_ENDPOINT)
                .bind(INVALID_TOKENS_PER_NETWORK)
                .bind(INVALID_TOKEN_WINDOW_SECONDS)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Ok(Family::Invalid)
        }
    }
}

/// The stored form of an access token: its SHA-256, in hex (what `family_portal_hash_token` stores).
pub(crate) fn token_hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

/// Issue a new access token for a contact, in the caller's transaction: only its hash is stored, it works for
/// `TOKEN_DAYS`, and the previous token stops working. Returns the token, which is never stored.
pub(crate) async fn issue_token(tx: &mut Transaction<'_, Postgres>, contact: Uuid) -> Result<String, sqlx::Error> {
    let token = Uuid::new_v4().to_string();
    sqlx::query(
        "update public.family_portal_users \
            set access_token_hash = $2, access_token = null, expires_at = now() + make_interval(days => $3) \
          where id = $1",
    )
    .bind(contact)
    .bind(token_hash(&token))
    .bind(TOKEN_DAYS)
    .execute(&mut **tx)
    .await?;
    Ok(token)
}

/// The link that opens the family portal with a token: on the app's own address (`SITE_URL`, an origin with no
/// trailing slash). The token stays in the query string, as before: the portal page removes it from the address
/// bar and history as soon as it has read it.
pub(crate) fn access_link(site_url: &str, token: &str) -> String {
    let token: String = url::form_urlencoded::byte_serialize(token.as_bytes()).collect();
    format!("{site_url}/family-portal?token={token}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_is_stored_as_its_sha256() {
        assert_eq!(
            token_hash("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn the_link_is_on_the_apps_own_address() {
        assert_eq!(
            access_link("https://app.example.test", "0b6c-9f"),
            "https://app.example.test/family-portal?token=0b6c-9f"
        );
        assert_eq!(
            access_link("https://app.example.test", "a b&c"),
            "https://app.example.test/family-portal?token=a+b%26c"
        );
    }
}
