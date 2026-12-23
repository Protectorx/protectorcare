//! The worker phone app's own credentials: the 4-digit PIN, how it is hashed, and the PIN session
//! (`worker_mobile_sessions`, a bearer token the phone sends with every `worker_mobile_*` call). Shared by every
//! function that signs a worker in or acts for one (`worker-mobile-pin-verify`, `worker-mobile-setup`, and the
//! worker upload and speech functions as they are ported).
//!
//! The PIN hash is the edge functions' exactly, so the hashes they stored still verify: PBKDF2-HMAC-SHA256,
//! 200,000 iterations, 32 bytes, salt `pc-worker-pin-v1:{employee id}` (the id lowercase and hyphenated, as
//! Postgres writes a uuid), stored as `pbkdf2$200000$<64 lowercase hex digits>`. A test pins it to values
//! computed with the edge function's own code.
//!
//! The same PBKDF2 (`pbkdf2_sha256`) and hashing pool (`in_hash_pool`) serve the compliance buyers' emailed access
//! codes (`functions::compliance_identity`).

use crate::AppState;
use crate::signin::PASSWORD_CHECK_WAIT;
use sha2::block_api::compress256;
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

pub(crate) const PIN_ITERATIONS: u32 = 200_000;
/// The longest session or invite token looked up. Real ones are 43 characters.
pub(crate) const MAX_TOKEN_CHARS: usize = 256;

/// Exactly four digits, as the app's keypad gives them.
pub(crate) fn valid_pin(pin: &str) -> bool {
    pin.len() == 4 && pin.bytes().all(|b| b.is_ascii_digit())
}

// ---- PBKDF2-HMAC-SHA256 --------------------------------------------------------------------------------------------

const H0: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

fn state_bytes(state: &[u32; 8]) -> [u8; 32] {
    let mut out = [0u8; 32];
    for (chunk, word) in out.as_chunks_mut::<4>().0.iter_mut().zip(state) {
        *chunk = word.to_be_bytes();
    }
    out
}

/// SHA-256 carried on from `state` (which has already taken `prefix_len` bytes, a whole number of blocks) over
/// `message`, to the end.
fn sha256_from(mut state: [u32; 8], prefix_len: u64, message: &[u8]) -> [u8; 32] {
    let mut data = message.to_vec();
    data.push(0x80);
    while data.len() % 64 != 56 {
        data.push(0);
    }
    data.extend_from_slice(&((prefix_len + message.len() as u64) * 8).to_be_bytes());
    // whole blocks by construction, so nothing is left over
    let (blocks, rest) = data.as_chunks::<64>();
    debug_assert!(rest.is_empty());
    compress256(&mut state, blocks);
    state_bytes(&state)
}

/// The same, for a 32-byte message after one block: a single block, without allocating (the inner loop).
fn sha256_from_32(state: &[u32; 8], message: &[u8; 32]) -> [u8; 32] {
    let mut block = [0u8; 64];
    block[..32].copy_from_slice(message);
    block[32] = 0x80;
    block[56..].copy_from_slice(&((64u64 + 32) * 8).to_be_bytes());
    let mut s = *state;
    compress256(&mut s, &[block]);
    state_bytes(&s)
}

/// PBKDF2-HMAC-SHA256 (RFC 8018) with a 32-byte output: one block. HMAC's two padded keys are compressed once,
/// so each iteration costs two SHA-256 compressions.
pub(crate) fn pbkdf2_sha256(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut key = [0u8; 64];
    if password.len() > 64 {
        key[..32].copy_from_slice(&Sha256::digest(password));
    } else {
        key[..password.len()].copy_from_slice(password);
    }
    let pad = |byte: u8| {
        let mut block = [0u8; 64];
        for (b, k) in block.iter_mut().zip(key) {
            *b = k ^ byte;
        }
        let mut state = H0;
        compress256(&mut state, &[block]);
        state
    };
    let (inner, outer) = (pad(0x36), pad(0x5c));
    let mut first = salt.to_vec();
    first.extend_from_slice(&1u32.to_be_bytes());
    let mut u = sha256_from(outer, 64, &sha256_from(inner, 64, &first));
    let mut out = u;
    for _ in 1..iterations {
        u = sha256_from_32(&outer, &sha256_from_32(&inner, &u));
        for (o, b) in out.iter_mut().zip(u) {
            *o ^= b;
        }
    }
    out
}

/// The stored form of a PIN for a salt id (the employee's id; anything of the same shape for a stand-in).
pub(crate) fn pin_hash_for(pin: &str, salt_id: &str) -> String {
    let salt = format!("pc-worker-pin-v1:{salt_id}");
    let bytes = pbkdf2_sha256(pin.as_bytes(), salt.as_bytes(), PIN_ITERATIONS);
    format!("pbkdf2${PIN_ITERATIONS}${}", hex::encode(bytes))
}

/// Hash a PIN off the request threads (`in_hash_pool`); `None` when no turn came in time (the caller answers 503
/// "busy").
pub(crate) async fn pin_hash(state: &AppState, pin: &str, salt_id: &str) -> Option<String> {
    let (pin, salt_id) = (pin.to_string(), salt_id.to_string());
    in_hash_pool(state, move || pin_hash_for(&pin, &salt_id)).await
}

/// Run a slow hash off the request threads. It is slow on purpose, so only a bounded number run at once, in the
/// pool kept for the hashes anonymous callers can ask for (worker PINs, compliance access codes; staff password
/// checks have their own); `None` when no turn came within `PASSWORD_CHECK_WAIT`.
pub(crate) async fn in_hash_pool<T: Send + 'static>(
    state: &AppState,
    hash: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let permit = tokio::time::timeout(PASSWORD_CHECK_WAIT, state.pin_checks.clone().acquire_owned())
        .await
        .ok()?
        .ok()?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        hash()
    })
    .await
    .ok()
}

/// The lock `check_rate_limit_window` takes on one `(endpoint, identifier)` pair: `$1` the endpoint, `$2` the
/// identifier. For the few places that count in `rate_limit_log` (or look for a row there) themselves, under that
/// same lock, so that they and the function take turns: `compliance-verify-email`'s all-or-nothing counting and a
/// signed upload's one use. Written as the function writes it, and pinned to its latest definition in the migrations
/// (`the_rate_limit_lock_is_the_one_check_rate_limit_window_takes`), so the two cannot drift apart.
pub(crate) const RATE_LIMIT_LOCK: &str = "select pg_advisory_xact_lock(hashtextextended($1 || '|' || $2, 0))";

/// One more use of `endpoint` by `identifier`, counted (`check_rate_limit_window`, under a lock on the pair) if
/// fewer than `most` were counted in the last `window_seconds`; `false` when the limit is reached (nothing is
/// counted). The count is part of the transaction, so it stands only if the transaction is committed.
pub(crate) async fn within_limit(
    tx: &mut Transaction<'_, Postgres>,
    identifier: &str,
    endpoint: &str,
    most: i32,
    window_seconds: i32,
) -> Result<bool, sqlx::Error> {
    let ok: Option<bool> = sqlx::query_scalar("select public.check_rate_limit_window($1, $2, $3, $4)")
        .bind(identifier)
        .bind(endpoint)
        .bind(most)
        .bind(window_seconds)
        .fetch_one(&mut **tx)
        .await?;
    Ok(ok == Some(true))
}

// ---- the onboarding text code ---------------------------------------------------------------------------------------

/// How a code texted for an invite is stored: the SHA-256 of the invite token and the code.
pub(crate) fn code_hash(token: &str, code: &str) -> String {
    hex::encode(Sha256::digest(format!("pc-invite-code-v1:{token}:{code}").as_bytes()))
}

/// An Australian phone number as written on an employee record, in the international form an SMS service takes:
/// `0412 336 902` and `+61 412 336 902` are `+61412336902`; so is `0061 412 336 902` (the edge function read that
/// leading 0 as the trunk prefix and made `+61061412336902`). `None` when there are no digits.
///
/// Nothing sends a text on this stack yet (`worker-mobile-setup/send-code` answers `sms_unavailable`); this is
/// ready for the SMS client when it is built.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn to_e164(phone: &str) -> Option<String> {
    let digits: String = phone.chars().filter(char::is_ascii_digit).collect();
    let number = if phone.trim_start().starts_with('+') || digits.starts_with("61") {
        digits
    } else if let Some(international) = digits.strip_prefix("00") {
        international.to_string()
    } else if let Some(national) = digits.strip_prefix('0') {
        format!("61{national}")
    } else {
        format!("61{digits}")
    };
    (number.len() > 2).then(|| format!("+{number}"))
}

// ---- the PIN session -----------------------------------------------------------------------------------------------

/// A live PIN session: one `worker_mobile_validate_session` accepts (not revoked, not expired, the worker's app
/// access not suspended) whose worker is still an active, undeleted employee.
///
/// How a session began is recorded in its `device_info.via` (`password` from `worker_mobile_session_from_login`,
/// `pin` from `worker-mobile-pin-verify`, `invite` from `worker-mobile-setup`) but nothing here decides by it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WorkerSession {
    pub session_id: Uuid,
    pub tenant_id: Uuid,
    pub employee_id: Uuid,
}

/// The session a token names, in a transaction run as the service. Its use is recorded (`last_seen_at`) as the
/// database function does, so the caller commits even when it goes no further.
///
/// The worker's employment is checked here as well as in `worker_mobile_validate_session` (migration
/// `20261216100000`), so a session of a former worker is refused even where that migration is not applied yet.
pub(crate) async fn session(
    tx: &mut Transaction<'_, Postgres>,
    token: &str,
) -> Result<Option<WorkerSession>, sqlx::Error> {
    if token.is_empty() || token.chars().count() > MAX_TOKEN_CHARS {
        return Ok(None);
    }
    let row: Option<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "select v.session_id, v.tenant_id, v.employee_id \
           from public.worker_mobile_validate_session($1) v \
           join public.employees e on e.id = v.employee_id and e.is_active and e.deleted_at is null",
    )
    .bind(token)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(row.map(|(session_id, tenant_id, employee_id)| WorkerSession {
        session_id,
        tenant_id,
        employee_id,
    }))
}

/// The `User-Agent` a request carries, cut to a length worth keeping.
pub(crate) fn user_agent(headers: &axum::http::HeaderMap) -> String {
    headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .chars()
        .take(500)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use hmac::{Hmac, KeyInit, Mac};

    /// The textbook construction on the `hmac` crate: what the fast one must equal.
    fn reference(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
        let keyed = Hmac::<Sha256>::new_from_slice(password).unwrap();
        let mut mac = keyed.clone();
        mac.update(salt);
        mac.update(&1u32.to_be_bytes());
        let mut u = [0u8; 32];
        u.copy_from_slice(&mac.finalize().into_bytes());
        let mut out = u;
        for _ in 1..iterations {
            let mut mac = keyed.clone();
            mac.update(&u);
            u.copy_from_slice(&mac.finalize().into_bytes());
            for (o, b) in out.iter_mut().zip(u) {
                *o ^= b;
            }
        }
        out
    }

    /// SQL as compared here: lower case, with no white space and no identifier quotes, so that however a definition
    /// is spaced or quoted (`"public"."check_rate_limit_window" (`, as `pg_dump` writes one) it reads the same.
    fn squeezed(text: &str) -> String {
        text.chars()
            .filter(|c| !c.is_whitespace() && *c != '"')
            .collect::<String>()
            .to_lowercase()
    }

    /// The last definition of `check_rate_limit_window` in a migration's text (squeezed), from `create` to the end of
    /// its dollar-quoted body, whatever the dollar quote's tag; `None` if the text defines none.
    fn last_definition(text: &str) -> Option<String> {
        let at = [
            "createorreplacefunctionpublic.check_rate_limit_window(",
            "createfunctionpublic.check_rate_limit_window(",
            "createorreplacefunctioncheck_rate_limit_window(",
            "createfunctioncheck_rate_limit_window(",
        ]
        .iter()
        .filter_map(|defines| text.rfind(defines))
        .max()?;
        let definition = &text[at..];
        let open = definition.find("as$").expect("a dollar-quoted body") + 2;
        let tag_end = open + 1 + definition[open + 1..].find('$').expect("a dollar quote's tag");
        let tag = &definition[open..=tag_end];
        let close = tag_end + 1 + definition[tag_end + 1..].find(tag).expect("the body's end");
        Some(definition[..close].to_string())
    }

    #[test]
    fn a_definition_is_found_however_it_is_spaced_or_quoted() {
        let dumped = "CREATE OR REPLACE FUNCTION \"public\".\"check_rate_limit_window\" (\n    \"p_identifier\" \"text\", \
                      \"p_endpoint\" \"text\", \"p_max\" integer, \"p_window_seconds\" integer\n) RETURNS boolean \
                      LANGUAGE plpgsql AS $_$\nBEGIN\n  PERFORM pg_advisory_xact_lock(hashtextextended(p_endpoint||'|'||p_identifier, 0));\n\
                      RETURN true;\nEND;\n$_$;\nselect 1;";
        let found = last_definition(&squeezed(dumped)).expect("found");
        assert!(found.starts_with("createorreplacefunctionpublic.check_rate_limit_window(p_identifiertext,"));
        assert!(found.ends_with("end;"), "{found}");
        assert!(found.contains("performpg_advisory_xact_lock(hashtextextended(p_endpoint||'|'||p_identifier,0));"));
        // the later of two in one text
        let two = squeezed(&format!(
            "create function check_rate_limit_window(a text) returns int as $$ select 1 $$;\n{dumped}"
        ));
        assert!(last_definition(&two).unwrap().contains("p_identifier"));
        assert_eq!(
            last_definition(&squeezed("create function other_function() as $$ $$;")),
            None
        );
    }

    #[test]
    fn the_rate_limit_lock_is_the_one_check_rate_limit_window_takes() {
        // The function as the migrations leave it: its last definition, in the last migration that defines it.
        let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../supabase/migrations");
        let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(&folder)
            .expect("the migrations folder")
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_some_and(|e| e == "sql"))
            .collect();
        files.sort();
        let mut latest = None;
        for file in files {
            if let Some(definition) = last_definition(&squeezed(&std::fs::read_to_string(&file).unwrap())) {
                latest = Some((file.clone(), definition));
            }
        }
        let (file, definition) = latest.expect("a migration defines check_rate_limit_window");
        // its parameters are (identifier, endpoint, ...), as `within_limit` binds them
        assert!(
            definition.contains("check_rate_limit_window(p_identifiertext,p_endpointtext,p_max"),
            "{}: {definition}",
            file.display()
        );
        // and the lock it takes is this one, with $1 the endpoint and $2 the identifier
        let expected = RATE_LIMIT_LOCK
            .replacen("select ", "perform ", 1)
            .replace("$1", "p_endpoint")
            .replace("$2", "p_identifier");
        assert!(
            definition.contains(&squeezed(&expected)),
            "{} no longer takes `{expected}`: {definition}",
            file.display()
        );
    }

    #[test]
    fn pbkdf2_matches_the_published_vectors_and_the_reference() {
        // RFC 7914 section 11 and the usual PBKDF2-HMAC-SHA256 vectors (node's crypto.pbkdf2Sync agrees)
        let hex = |p: &[u8], s: &[u8], n| hex::encode(pbkdf2_sha256(p, s, n));
        assert_eq!(
            hex(b"password", b"salt", 1),
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b"
        );
        assert_eq!(
            hex(b"password", b"salt", 2),
            "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43"
        );
        assert_eq!(
            hex(b"password", b"salt", 4096),
            "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a"
        );
        // a key longer than a block is hashed first
        assert_eq!(
            hex(&[b'k'; 100], b"pc-worker-pin-v1:x", 3),
            "6f16f3cfeb720ddd20c00e65fbcef9894fed97e80ed53482c4d9576841e0d869"
        );
        // salts either side of a block boundary, keys of every short length
        for salt_len in [0usize, 1, 50, 51, 52, 55, 56, 59, 60, 63, 64, 65, 119, 120, 200] {
            for key_len in [0usize, 1, 4, 32, 63, 64, 65, 129] {
                let (key, salt) = (vec![0xa5u8; key_len], vec![b's'; salt_len]);
                for n in [1, 2, 3] {
                    assert_eq!(
                        pbkdf2_sha256(&key, &salt, n),
                        reference(&key, &salt, n),
                        "key {key_len} salt {salt_len} rounds {n}"
                    );
                }
            }
        }
    }

    #[test]
    fn pin_hashes_are_the_edge_functions_own() {
        // Computed once with the edge function's hashPin (WebCrypto deriveBits, supabase/functions/
        // worker-mobile-pin-verify/index.ts) under node, and checked against node's crypto.pbkdf2Sync.
        for (pin, employee, stored) in [
            (
                "1234",
                "6f1c2a9e-3b4d-4c5e-8f70-123456789abc",
                "pbkdf2$200000$d1196158acbe7bd54b3dfa592fbd8338bcd6e4e684566886916aaa03ba80e122",
            ),
            (
                "0000",
                "00000000-0000-4000-8000-000000000000",
                "pbkdf2$200000$e44f181f041c2eef599b71f45926158b5c1f16c834f3069bf92fddb78db0062f",
            ),
            (
                "9071",
                "c3a8e5d2-7b14-4f9a-a0e6-5d2f8b1c9e47",
                "pbkdf2$200000$b729bb5ad5dbc123556b86e54616ccd860b2e83d4a79cea1a945bf518d1244b1",
            ),
        ] {
            // the salt is the id as Postgres writes it
            let id = Uuid::parse_str(employee).unwrap().to_string();
            assert_eq!(pin_hash_for(pin, &id), stored, "{pin} {employee}");
        }
    }

    #[test]
    fn pins_are_four_digits() {
        for ok in ["0000", "1234", "9999"] {
            assert!(valid_pin(ok), "{ok}");
        }
        for bad in ["", "123", "12345", "12a4", " 123", "١٢٣٤", "12.4"] {
            assert!(!valid_pin(bad), "{bad}");
        }
    }

    #[test]
    fn code_hashes_are_the_edge_functions_own() {
        // the edge function's codeHash, run under node
        assert_eq!(
            code_hash("tok-abc_DEF", "042137"),
            "b4c338e2272cc979c2699548f388c43bd1e5dfd5464731bf84518b930f4c2584"
        );
    }

    #[test]
    fn phone_numbers_become_international() {
        let e164 = |p: &str| to_e164(p);
        for (written, expected) in [
            ("0412 336 902", "+61412336902"),
            ("0412336902", "+61412336902"),
            ("+61 412 336 902", "+61412336902"),
            ("61412336902", "+61412336902"),
            ("(04) 1233-6902", "+61412336902"),
            ("412 336 902", "+61412336902"),
            // an international 00 prefix is not a trunk 0 (the edge function made +61061412336902)
            ("0061 412 336 902", "+61412336902"),
            ("0064 21 123 4567", "+64211234567"),
            ("+64 21 123 4567", "+64211234567"),
        ] {
            assert_eq!(e164(written).as_deref(), Some(expected), "{written}");
        }
        for nothing in ["", "   ", "n/a", "+", "0", "00", "61"] {
            assert_eq!(e164(nothing), None, "{nothing:?}");
        }
    }
}
