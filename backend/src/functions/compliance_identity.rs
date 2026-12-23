//! Who a compliance-template buyer is, for the functions that serve them (`compliance-business-profile` now,
//! `compliance-doc-download` once it is ported): a port of `supabase/functions/_shared/compliance-identity.ts`.
//!
//! A buyer is a verified, lower-case email, and only ever one found in one of these two ways, never an email the
//! request carries:
//!
//! 1. A compliance session token in the body (`token`, 32 characters or more), issued by `compliance-verify-email`
//!    once the buyer proved the email with an emailed code. Its SHA-256 is looked up in `compliance_sessions`; the
//!    session must be active, not revoked and not expired, and its use is recorded (`last_used_at`). A token that is
//!    there but not good is refused outright: it is never passed over for the sign-in.
//! 2. Otherwise a signed-in caller whose session is live (`auth.session_active`), by the email on their login
//!    (confirmed, and the login not deleted). The edge function's `getClaims` checked only a token's signature and
//!    expiry where the project signed with asymmetric keys, so a signed-out token kept working until it expired.
//!    An auditor login is never a buyer this way (`public._is_auditor_login`, asked as `service_role`, to which
//!    migration `20261223181600` grants it: the `auditor` role, an assignment or a mark in `auditor_accounts`; or
//!    `account_type` `external_auditor` on the login, which a login can remove from itself while sign-in is
//!    Supabase's: an owner question, see `compliance_business_profile`): `create-auditor` makes
//!    such logins already confirmed, for an address a company administrator types, so their email proves nothing
//!    about who holds the mailbox; and an auditor login is read-only everywhere (`trg_auditor_read_only`, on
//!    `compliance_business_profiles` too). An auditor who has bought templates proves the address with the
//!    emailed code, as a guest does. `compliance-doc-download`, once ported, must use this resolver for the same
//!    reason; until then the edge function's resolver applies the rule too (`resolveComplianceEmail`, through
//!    `supabase/functions/_shared/compliance-buyer-claims.ts`: `account_type` `external_auditor` in the token, or
//!    `_is_auditor_login` asked as the service), so it no longer stamps a buyer's business profile and logo into a
//!    PDF it returns to an auditor login made for the buyer's address. The data API applies the same rule to
//!    `compliance_business_profiles` and `compliance_doc_entitlements`: restrictive read policies refuse an auditor
//!    login by these four marks (`public._caller_is_auditor_login()`, migration
//!    `20261223181600_auditor_logins_do_not_read_buyer_profiles`; a purchase made under the auditor login's own id
//!    stays readable to it; see `compliance_business_profile`).
//!
//! Also here: the hashes of the access code and of the session token, exactly the edge functions', so the codes and
//! tokens they issued still verify (pinned to the hashing in `src/test/compliance-access-tokens.test.ts`).

use crate::auth::SignedIn;
use crate::{AppState, worker_auth};
use serde_json::Value;
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// PBKDF2 rounds of an access code's hash.
pub(crate) const OTP_ITERATIONS: u32 = 200_000;
/// A body token shorter than this is not looked at (the edge function's rule): the sign-in decides.
const MIN_TOKEN_UNITS: usize = 32;
/// The longest token looked up. Real ones are 64 characters.
const MAX_TOKEN_CHARS: usize = 256;

/// How an access code is stored: PBKDF2-HMAC-SHA256 of the code, 200,000 rounds, salted with
/// `pc-compliance-otp-v1:{email}` (the lower-case address), 32 bytes as lower-case hex.
pub(crate) fn otp_hash_for(code: &str, email: &str) -> String {
    let salt = format!("pc-compliance-otp-v1:{email}");
    hex::encode(worker_auth::pbkdf2_sha256(
        code.as_bytes(),
        salt.as_bytes(),
        OTP_ITERATIONS,
    ))
}

/// The SHA-256 of `text`, as lower-case hex: how a session token is stored.
pub(crate) fn sha256_hex(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

/// What an email is counted under in `rate_limit_log`: a hash, so the table holds no addresses.
pub(crate) fn email_key(email: &str) -> String {
    sha256_hex(&format!("pc-compliance-buyer-v1:{email}"))
}

/// Whitespace as JavaScript's `trim` and `\s` read it (which is not quite Unicode's: it includes U+FEFF and not
/// U+0085).
pub(crate) fn js_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// `text.trim()` as JavaScript does it.
pub(crate) fn js_trim(text: &str) -> &str {
    text.trim_matches(js_space)
}

/// How a buyer was recognised.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Via {
    /// A compliance session (its row's id).
    Session(Uuid),
    /// A signed-in login (the user's id).
    Login(Uuid),
}

/// A compliance-template buyer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Buyer {
    /// Lower case, trimmed.
    pub email: String,
    pub via: Via,
}

/// The buyer behind a request: the session token in its body, or else its signed-in caller (see the module's
/// notes). `None`: neither (the function answers 401).
pub(crate) async fn buyer(
    state: &AppState,
    signed_in: Option<SignedIn>,
    body: &Value,
) -> Result<Option<Buyer>, sqlx::Error> {
    if let Some(token) = body
        .get("token")
        .and_then(Value::as_str)
        .filter(|t| t.encode_utf16().count() >= MIN_TOKEN_UNITS)
    {
        if token.chars().count() > MAX_TOKEN_CHARS {
            return Ok(None);
        }
        let mut tx = state.pool.begin().await?;
        super::as_service(&mut tx).await?;
        let found: Option<(Uuid, String)> = sqlx::query_as(
            "update public.compliance_sessions set last_used_at = now() \
              where token_hash = $1 and is_active and revoked_at is null and expires_at > now() \
              returning id, lower(btrim(email))",
        )
        .bind(sha256_hex(token))
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(found.map(|(id, email)| Buyer {
            email,
            via: Via::Session(id),
        }));
    }
    let Some(who) = signed_in else {
        return Ok(None);
    };
    // the sign-in service's own connections: only they read the accounts
    let found: Option<(Option<String>, bool)> = sqlx::query_as(
        "select lower(btrim(u.email::text)), \
                coalesce(u.raw_user_meta_data ->> 'account_type', '') = 'external_auditor' \
           from auth.users u \
          where u.id = $1 and u.deleted_at is null and u.email_confirmed_at is not null \
            and auth.session_active($2, $1)",
    )
    .bind(who.user_id)
    .bind(who.session_id)
    .fetch_optional(&state.auth_pool)
    .await?;
    let Some((Some(email), made_as_auditor)) = found else {
        return Ok(None);
    };
    if email.is_empty() || made_as_auditor || auditor_login(state, who.user_id).await? {
        return Ok(None);
    }
    Ok(Some(Buyer {
        email,
        via: Via::Login(who.user_id),
    }))
}

/// Whether a login is an auditor's (`public._is_auditor_login`: the role, an assignment, or the lasting mark).
async fn auditor_login(state: &AppState, user: Uuid) -> Result<bool, sqlx::Error> {
    let mut tx = state.pool.begin().await?;
    super::as_service(&mut tx).await?;
    let auditor: Option<bool> = sqlx::query_scalar("select public._is_auditor_login($1)")
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(auditor == Some(true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn access_codes_are_hashed_as_the_edge_functions_hashed_them() {
        // The hashCode of src/test/compliance-access-tokens.test.ts (WebCrypto deriveBits), run under node, and
        // checked against node's crypto.pbkdf2Sync.
        for (code, email, stored) in [
            (
                "654321",
                "cmp-lock-1734400000000@example.test",
                "c0d7620a58ca7e57e2cc5c0163e7343bccb83af83bdda098a6bc6f7e12cfe5fb",
            ),
            (
                "000000",
                "buyer@example.com",
                "3634ce61d986eebbd7985f47fd0c9abd61dd2164a0630b2df80817defde901b7",
            ),
            (
                "123456",
                "j_smith+tag@outlook.com",
                "0ec01cb0a17b31859c8a9ce3902cb2271f0e533a6343aaa5aa5f9fcb246927a6",
            ),
            (
                "987001",
                "dana.o'neil@care.example.com.au",
                "588ea9a831a85d2642e654bd534102c10d4fa2ae6456571f991042c4204aba3a",
            ),
        ] {
            assert_eq!(otp_hash_for(code, email), stored, "{code} {email}");
        }
    }

    #[test]
    fn session_tokens_are_stored_as_their_sha256() {
        // the test file's sha256Hex, under node
        assert_eq!(
            sha256_hex("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
            "a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e"
        );
        assert_eq!(
            sha256_hex(""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn trimming_is_javascript_s() {
        // node: "x ".trim(), "﻿x".trim(), " x".trim() are "x"; "x​", "᠎x", "\u0085x" keep
        // their character
        assert_eq!(js_trim(" \t\nx\u{a0}\u{feff}\u{2028}\u{3000}"), "x");
        for kept in ["x\u{200b}", "\u{180e}x", "\u{85}x"] {
            assert_eq!(js_trim(kept), kept, "{kept:?}");
        }
    }

    #[test]
    fn email_keys_hold_no_address() {
        assert_eq!(email_key("a@example.com").len(), 64);
        assert!(!email_key("a@example.com").contains("example"));
        assert_ne!(email_key("a@example.com"), email_key("b@example.com"));
    }
}
