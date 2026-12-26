//! TOTP factors end to end against the database built by `db/build.sh`.

use crate::common;
use axum::http::StatusCode;
use base64::Engine;
use chrono::Utc;
use common::{Account, PASSWORD, account, admin, call, state};
use hmac::{Hmac, Mac};
use protectorcare_api::AppState;
use serde_json::{Value, json};
use sha1::Sha1;
use uuid::Uuid;

async fn sign_in(state: &AppState, account: &Account) -> Value {
    let (status, body) = call(
        state,
        "POST",
        "/auth/v1/token?grant_type=password",
        None,
        Some(json!({ "email": account.email, "password": PASSWORD })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

fn text(value: &Value, key: &str) -> String {
    value[key]
        .as_str()
        .unwrap_or_else(|| panic!("no {key} in {value}"))
        .to_string()
}

fn claims(access_token: &str) -> Value {
    let payload = access_token.split('.').nth(1).unwrap();
    serde_json::from_slice(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(payload)
            .unwrap(),
    )
    .unwrap()
}

fn decode_base32(text: &str) -> Vec<u8> {
    let mut output = Vec::new();
    let mut buffer = 0u32;
    let mut bits = 0u8;
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'2'..=b'7' => byte - b'2' + 26,
            _ => panic!("unexpected base32 in generated secret"),
        };
        buffer = (buffer << 5) | u32::from(value);
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            output.push(((buffer >> bits) & 255) as u8);
        }
    }
    output
}

fn totp(secret: &str) -> String {
    let counter = (Utc::now().timestamp() / 30) as u64;
    let mut mac = Hmac::<Sha1>::new_from_slice(&decode_base32(secret)).unwrap();
    mac.update(&counter.to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = usize::from(digest[19] & 15);
    let number = (u32::from(digest[offset] & 127) << 24)
        | (u32::from(digest[offset + 1]) << 16)
        | (u32::from(digest[offset + 2]) << 8)
        | u32::from(digest[offset + 3]);
    format!("{:06}", number % 1_000_000)
}

async fn enroll(state: &AppState, session: &Value, name: &str) -> Value {
    let (status, body) = call(
        state,
        "POST",
        "/auth/v1/factors",
        Some(&text(session, "access_token")),
        Some(json!({ "factor_type": "totp", "friendly_name": name })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

async fn challenge(state: &AppState, session: &Value, factor: &Value) -> Value {
    let (status, body) = call(
        state,
        "POST",
        &format!("/auth/v1/factors/{}/challenge", text(factor, "id")),
        Some(&text(session, "access_token")),
        Some(json!({ "factorId": text(factor, "id") })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

async fn verify(
    state: &AppState,
    session: &Value,
    factor_id: &str,
    challenge_id: &str,
    code: &str,
) -> (StatusCode, Value) {
    call(
        state,
        "POST",
        &format!("/auth/v1/factors/{factor_id}/verify"),
        Some(&text(session, "access_token")),
        Some(json!({ "challenge_id": challenge_id, "code": code })),
    )
    .await
}

async fn refresh(state: &AppState, refresh_token: &str) -> (StatusCode, Value) {
    call(
        state,
        "POST",
        "/auth/v1/token?grant_type=refresh_token",
        None,
        Some(json!({ "refresh_token": refresh_token })),
    )
    .await
}

async fn verified_factor(state: &AppState, session: &Value) -> (Value, Value) {
    let factor = enroll(state, session, "Phone").await;
    let challenge = challenge(state, session, &factor).await;
    let (status, upgraded) = verify(
        state,
        session,
        &text(&factor, "id"),
        &text(&challenge, "id"),
        &totp(&text(&factor["totp"], "secret")),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{upgraded}");
    (factor, upgraded)
}

#[tokio::test]
async fn enrol_verify_and_refresh_preserve_factor_metadata_aal_and_amr() {
    let (state, admin) = (state(4).await, admin().await);
    let a = account(&admin).await;
    let first = sign_in(&state, &a).await;
    assert_eq!(first["user"]["factors"], json!([]));

    let factor = enroll(&state, &first, "My phone").await;
    let factor_id = text(&factor, "id");
    let secret = text(&factor["totp"], "secret");
    assert_eq!(secret.len(), 32);
    assert!(text(&factor["totp"], "qr_code").starts_with("<svg"));
    let uri = text(&factor["totp"], "uri");
    assert!(uri.starts_with("otpauth://totp/"));
    assert!(uri.contains(&format!("secret={secret}")));

    let (_, user) = call(
        &state,
        "GET",
        "/auth/v1/user",
        Some(&text(&first, "access_token")),
        None,
    )
    .await;
    assert_eq!(user["factors"][0]["id"], factor_id);
    assert_eq!(user["factors"][0]["status"], "unverified");
    assert!(
        !user.to_string().contains(&secret),
        "the setup secret never leaves /user"
    );

    // A different signed-in account cannot verify, challenge or remove this factor.
    let other_account = account(&admin).await;
    let other = sign_in(&state, &other_account).await;
    let (status, body) = verify(
        &state,
        &other,
        &factor_id,
        &text(&challenge(&state, &first, &factor).await, "id"),
        &totp(&secret),
    )
    .await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("mfa_factor_not_found"))
    );
    let (status, _) = call(
        &state,
        "DELETE",
        &format!("/auth/v1/factors/{factor_id}"),
        Some(&text(&other, "access_token")),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let c = challenge(&state, &first, &factor).await;
    let before = Utc::now().timestamp();
    assert!((before + 295..=before + 305).contains(&c["expires_at"].as_i64().unwrap()));
    let (status, upgraded) = verify(&state, &first, &factor_id, &text(&c, "id"), &totp(&secret)).await;
    assert_eq!(status, StatusCode::OK, "{upgraded}");
    let token_claims = claims(&text(&upgraded, "access_token"));
    assert_eq!(token_claims["aal"], "aal2");
    assert!(
        token_claims["amr"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["method"] == "password")
    );
    assert!(
        token_claims["amr"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["method"] == "totp")
    );
    assert_ne!(upgraded["refresh_token"], first["refresh_token"]);
    assert_eq!(upgraded["user"]["factors"][0]["status"], "verified");
    assert!(!upgraded.to_string().contains(&secret));

    // The AAL1 refresh credential cannot be used after the upgrade. Its AAL2 successor preserves both
    // the level and the complete method history.
    assert_eq!(
        refresh(&state, &text(&first, "refresh_token")).await.0,
        StatusCode::BAD_REQUEST
    );
    let (status, refreshed) = refresh(&state, &text(&upgraded, "refresh_token")).await;
    assert_eq!(status, StatusCode::OK, "{refreshed}");
    let refreshed_claims = claims(&text(&refreshed, "access_token"));
    assert_eq!(refreshed_claims["aal"], "aal2");
    assert_eq!(refreshed_claims["amr"], token_claims["amr"]);
    assert_eq!(refreshed["user"]["factors"][0]["id"], factor_id);
}

#[tokio::test]
async fn wrong_codes_lock_the_factor_and_used_or_expired_challenges_cannot_be_replayed() {
    let (state, admin) = (state(4).await, admin().await);
    let a = account(&admin).await;
    let session = sign_in(&state, &a).await;
    let factor = enroll(&state, &session, "Phone").await;
    let factor_id = text(&factor, "id");
    let secret = text(&factor["totp"], "secret");
    let c = challenge(&state, &session, &factor).await;
    let challenge_id = text(&c, "id");

    let valid = totp(&secret);
    let wrong = if valid == "000000" { "000001" } else { "000000" };
    for attempt in 1..=10 {
        let (status, body) = verify(&state, &session, &factor_id, &challenge_id, wrong).await;
        assert_eq!(
            (status, body["error_code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some("mfa_verification_failed")),
            "attempt {attempt}"
        );
    }
    let (status, body) = verify(&state, &session, &factor_id, &challenge_id, &totp(&secret)).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::TOO_MANY_REQUESTS, Some("over_request_rate_limit"))
    );
    let (failures,): (i64,) = sqlx::query_as("select count(*) from auth.mfa_failures where factor_id = $1")
        .bind(Uuid::parse_str(&factor_id).unwrap())
        .fetch_one(&admin)
        .await
        .unwrap();
    assert_eq!(failures, 10, "refused attempts are not themselves counted");

    sqlx::query("update auth.mfa_failures set failed_at = now() - interval '16 minutes' where factor_id = $1")
        .bind(Uuid::parse_str(&factor_id).unwrap())
        .execute(&admin)
        .await
        .unwrap();
    let (status, upgraded) = verify(&state, &session, &factor_id, &challenge_id, &totp(&secret)).await;
    assert_eq!(status, StatusCode::OK, "{upgraded}");
    let (status, replay) = verify(&state, &session, &factor_id, &challenge_id, &totp(&secret)).await;
    assert_eq!(
        (status, replay["error_code"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("mfa_challenge_replayed"))
    );

    let expired = challenge(&state, &session, &factor).await;
    let expired_id = text(&expired, "id");
    sqlx::query("update auth.mfa_challenges set expires_at = now() - interval '1 second' where id = $1")
        .bind(Uuid::parse_str(&expired_id).unwrap())
        .execute(&admin)
        .await
        .unwrap();
    let (status, body) = verify(&state, &session, &factor_id, &expired_id, &totp(&secret)).await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("mfa_challenge_expired"))
    );
}

#[tokio::test]
async fn concurrent_verification_consumes_one_challenge_once() {
    let (state, admin) = (state(8).await, admin().await);
    let a = account(&admin).await;
    let session = sign_in(&state, &a).await;
    let factor = enroll(&state, &session, "Phone").await;
    let factor_id = text(&factor, "id");
    let c = challenge(&state, &session, &factor).await;
    let challenge_id = text(&c, "id");
    let code = totp(&text(&factor["totp"], "secret"));

    let mut tasks = Vec::new();
    for _ in 0..8 {
        let (state, session, factor_id, challenge_id, code) = (
            state.clone(),
            session.clone(),
            factor_id.clone(),
            challenge_id.clone(),
            code.clone(),
        );
        tasks.push(tokio::spawn(async move {
            verify(&state, &session, &factor_id, &challenge_id, &code).await
        }));
    }
    let mut succeeded = 0;
    let mut replayed = 0;
    for task in tasks {
        let (status, body) = task.await.unwrap();
        match status {
            StatusCode::OK => succeeded += 1,
            StatusCode::UNPROCESSABLE_ENTITY => {
                assert_eq!(body["error_code"], "mfa_challenge_replayed");
                replayed += 1;
            }
            other => panic!("unexpected {other}: {body}"),
        }
    }
    assert_eq!((succeeded, replayed), (1, 7));
    let (live_aal2, tokens): (i64, i64) = sqlx::query_as(
        "select count(*) filter (where s.aal = 'aal2' and s.ended_at is null), \
                (select count(*) from auth.refresh_tokens r where r.session_id = $1) \
           from auth.sessions s where s.id = $1 group by s.id",
    )
    .bind(Uuid::parse_str(claims(&text(&session, "access_token"))["session_id"].as_str().unwrap()).unwrap())
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!((live_aal2, tokens), (1, 1));
}

#[tokio::test]
async fn unenrol_requires_aal2_for_a_verified_factor_and_downgrades_without_revoking() {
    let (state, admin) = (state(4).await, admin().await);
    let a = account(&admin).await;
    let first = sign_in(&state, &a).await;
    let (factor, upgraded) = verified_factor(&state, &first).await;
    let factor_id = text(&factor, "id");

    // A later password-only session cannot remove the verified factor.
    let aal1 = sign_in(&state, &a).await;
    let (status, body) = call(
        &state,
        "DELETE",
        &format!("/auth/v1/factors/{factor_id}"),
        Some(&text(&aal1, "access_token")),
        None,
    )
    .await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("insufficient_aal"))
    );

    // An abandoned setup can still be removed from AAL1.
    let abandoned = enroll(&state, &aal1, "Abandoned setup").await;
    let (status, _) = call(
        &state,
        "DELETE",
        &format!("/auth/v1/factors/{}", text(&abandoned, "id")),
        Some(&text(&aal1, "access_token")),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, removed) = call(
        &state,
        "DELETE",
        &format!("/auth/v1/factors/{factor_id}"),
        Some(&text(&upgraded, "access_token")),
        None,
    )
    .await;
    assert_eq!(
        (status, removed["id"].as_str()),
        (StatusCode::OK, Some(factor_id.as_str()))
    );

    // Removing the last factor does not sign the session out; its next refresh is AAL1 and the TOTP
    // method is gone while the original password proof remains.
    let (_, user) = call(
        &state,
        "GET",
        "/auth/v1/user",
        Some(&text(&upgraded, "access_token")),
        None,
    )
    .await;
    assert_eq!(user["factors"], json!([]));
    let (status, refreshed) = refresh(&state, &text(&upgraded, "refresh_token")).await;
    assert_eq!(status, StatusCode::OK, "{refreshed}");
    let after = claims(&text(&refreshed, "access_token"));
    assert_eq!(after["aal"], "aal1");
    assert_eq!(after["amr"].as_array().unwrap().len(), 1);
    assert_eq!(after["amr"][0]["method"], "password");
}

#[tokio::test]
async fn factor_routes_require_a_live_session_and_validate_enrolment() {
    let (state, admin) = (state(2).await, admin().await);
    for (method, uri) in [
        ("POST", "/auth/v1/factors"),
        ("POST", &format!("/auth/v1/factors/{}/challenge", Uuid::new_v4())),
        ("DELETE", &format!("/auth/v1/factors/{}", Uuid::new_v4())),
    ] {
        assert_eq!(
            call(&state, method, uri, None, Some(json!({}))).await.0,
            StatusCode::UNAUTHORIZED
        );
    }
    let a = account(&admin).await;
    let session = sign_in(&state, &a).await;
    let (status, body) = call(
        &state,
        "POST",
        "/auth/v1/factors",
        Some(&text(&session, "access_token")),
        Some(json!({ "factor_type": "phone" })),
    )
    .await;
    assert_eq!(
        (status, body["error_code"].as_str()),
        (StatusCode::BAD_REQUEST, Some("validation_failed"))
    );
}
